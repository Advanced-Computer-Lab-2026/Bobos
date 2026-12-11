import mongoose from "mongoose";
import { AcademicTerm, CourseOffering } from "../models/catalogue.js";
import { StudentProfile } from "../models/identity.js";
import { registerModel, Schema } from "../models/shared.js";
import { SpaceBooking, StudySpace } from "../models/spaces.js";

export const bookingRoles = ["normalStudent", "advisingStudent", "administrator", "teachingAssistant"];

export async function getBookingOwner({ _id: owner, role }) {
  if (!bookingRoles.includes(role)) return null;
  if (["administrator", "teachingAssistant"].includes(role)) {
    return { ownership: { owner }, identity: { owner } };
  }
  const student = await StudentProfile.findOne({ user: owner, enrollmentStatus: "active" }).select("_id").lean();
  return student ? {
    ownership: { $or: [{ owner }, { student: student._id }] },
    identity: { owner, student: student._id },
  } : null;
}

export const timeZone = "Africa/Cairo";
export const dateFormat = new Intl.DateTimeFormat("sv-SE", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
export const weekdayFormat = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "long" });
export const minuteFormat = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

const day = 86_400_000;
export const lastDateFor = (date) => new Date(Date.parse(date) + 13 * day).toISOString().slice(0, 10);
const offsetFormat = new Intl.DateTimeFormat("en-GB", { timeZone, timeZoneName: "longOffset" });

export function slotInstant(date, minute) {
  const noon = new Date(`${date}T12:00:00Z`);
  const offset = offsetFormat.formatToParts(noon).find(({ type }) => type === "timeZoneName").value.slice(3);
  return new Date(Date.parse(`${date}T09:00:00${offset || "Z"}`) + (minute - 540) * 60_000);
}

export const roomId = (room) => "room-" + room.trim().toLowerCase().replaceAll(/\s+/g, "");
export const teachingOn = (term, date) => date >= term.teachingStart.toISOString().slice(0, 10)
  && date <= term.teachingEnd.toISOString().slice(0, 10);

const courts = [
  ["1006213142", "Large Football Court"],
  ["1006852334", "Football Court"],
  ["1006852332", "Handball Court"],
  ["1006852333", "Tennis Court"],
  ["1006852335", "Volleyball Court"],
  ["1006852336", "Sand Volleyball Court"],
  ["1006852338", "Basketball Court"],
].map(([id, name]) => ({ id: `court-${id}`, name, location: "Sports Area", type: "court" }));
const studySpaces = [{
  id: "b-area-study-room", name: "Group Study Room", type: "study", location: "B Area · third floor",
}];
export const publicSpaces = [...courts, ...studySpaces];

export async function teachingInventory(date, session = null) {
  const today = dateFormat.format();
  const relevantTerms = await AcademicTerm.find({
    $or: [
      { isActive: true },
      { teachingStart: { $lte: new Date(lastDateFor(today) + "T23:59:59.999Z") }, teachingEnd: { $gte: new Date(today) } },
    ],
  }).select("teachingStart teachingEnd").session(session).lean();
  const terms = new Map(relevantTerms.map((term) => [String(term._id), term]));
  const offerings = await CourseOffering.find({ term: { $in: [...terms.keys()] }, isPublished: true })
    .select("term slots.room slots.componentType slots.day slots.startMinute slots.endMinute").session(session).lean();
  const spaces = new Map();
  const classes = new Map();
  const weekday = date ? weekdayFormat.format(new Date(date)) : "";
  for (const offering of offerings) {
    const term = terms.get(String(offering.term));
    const teachingDay = date && teachingOn(term, date);
    for (const slot of offering.slots) {
      const id = roomId(slot.room);
      if (slot.componentType === "lecture" || (slot.componentType === "tutorial" && !spaces.has(id))) {
        spaces.set(id, {
          id, name: slot.room, type: slot.componentType === "lecture" ? "lecture" : "tutorial", location: "Teaching spaces",
        });
      }
      if (teachingDay && slot.day === weekday) {
        const intervals = classes.get(id) || [];
        intervals.push(slot);
        classes.set(id, intervals);
      }
    }
  }
  return { spaces, classes };
}

export async function saveCampusSpace(space, session = null) {
  const teachingOnly = ["lecture", "tutorial"].includes(space.type);
  return StudySpace.findOneAndUpdate({ slug: space.id }, {
    $setOnInsert: {
      slug: space.id, name: space.name, building: space.location, kind: space.type === "court" ? "court" : "room",
      teachingOnly, openMinute: 540, closeMinute: 1080, slotMinutes: 60, isActive: true,
      openDays: ["Saturday", "Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday"],
    },
  }, { upsert: true, returnDocument: "after", session }).lean();
}

const RoomCalendar = registerModel("RoomCalendar", new Schema({ _id: String, revision: Number }));
const lockId = "teaching-rooms";

export async function lockRoomCalendar(session) {
  await RoomCalendar.updateOne({ _id: lockId }, { $inc: { revision: 1 } }, { session });
}

export async function withRoomCalendar(work) {
  try {
    await RoomCalendar.updateOne({ _id: lockId }, { $setOnInsert: { revision: 0 } }, { upsert: true });
  } catch (error) {
    if (error.code !== 11000) throw error;
  }
  // ponytail: one lock covers published room slots and teaching-date edits.
  // Use room-scoped locks if writes to these workflows begin to contend.
  return mongoose.connection.transaction(async (session) => {
    await lockRoomCalendar(session);
    return work(session);
  });
}

export async function requireFreeReservationTimes(term, slots, session) {
  const now = new Date();
  const candidateRooms = [...new Set(slots.map((slot) => roomId(slot.room)))];
  if (!candidateRooms.length) return;
  const spaces = await StudySpace.find({ slug: { $in: candidateRooms }, teachingOnly: true }).session(session).lean();
  const byId = new Map(spaces.map((space) => [String(space._id), space]));
  const reservations = await SpaceBooking.find({
    space: { $in: spaces.map((space) => space._id) }, status: "confirmed", date: { $gte: dateFormat.format(now) },
  }).session(session).lean();
  for (const booking of reservations) {
    if (!teachingOn(term, booking.date) || slotInstant(booking.date, booking.endMinute) <= now) continue;
    const space = byId.get(String(booking.space));
    const weekday = weekdayFormat.format(new Date(booking.date));
    if (slots.some((slot) => roomId(slot.room) === space.slug && slot.day === weekday
      && slot.startMinute < booking.endMinute && slot.endMinute > booking.startMinute)) {
      const start = minuteFormat.format(slotInstant(booking.date, booking.startMinute));
      const end = minuteFormat.format(slotInstant(booking.date, booking.endMinute));
      const error = new Error(`Room ${space.name} already has a reservation on ${booking.date} from ${start} to ${end} Cairo time.`);
      error.roomReservationConflict = true;
      throw error;
    }
  }
}

export async function requireFreeTermReservationTimes(term, session) {
  const offerings = await CourseOffering.find({ term: term._id, isPublished: true }).select("slots").session(session).lean();
  return requireFreeReservationTimes(term, offerings.flatMap((offering) => offering.slots), session);
}
