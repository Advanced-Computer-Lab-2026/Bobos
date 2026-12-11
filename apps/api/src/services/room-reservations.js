import mongoose from "mongoose";
import { CourseOffering } from "../models/catalogue.js";
import { registerModel, Schema } from "../models/shared.js";
import { SpaceReservation } from "../models/space-reservation.js";

export const timeZone = "Africa/Cairo";
export const dateFormat = new Intl.DateTimeFormat("sv-SE", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
export const weekdayFormat = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "long" });
const minuteFormat = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

export const roomId = (room) => "room-" + room.trim().toLowerCase().replaceAll(/\s+/g, "");
export const teachingOn = (term, date) => date >= term.teachingStart.toISOString().slice(0, 10)
  && date <= term.teachingEnd.toISOString().slice(0, 10);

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
  const candidateRooms = new Set(slots.map((slot) => roomId(slot.room)));
  if (!candidateRooms.size) return;
  const reservations = await SpaceReservation.find({
    "space.id": { $in: [...candidateRooms] },
    status: "confirmed",
    endsAt: { $gt: now },
  }).session(session).lean();
  for (const reservation of reservations) {
    const date = dateFormat.format(reservation.startsAt);
    if (!teachingOn(term, date)) continue;
    const weekday = weekdayFormat.format(new Date(date));
    const [hours, minutes] = minuteFormat.format(reservation.startsAt).split(":").map(Number);
    const [endHours, endMinutes] = minuteFormat.format(reservation.endsAt).split(":").map(Number);
    const start = hours * 60 + minutes;
    const end = endHours * 60 + endMinutes;
    if (slots.some((slot) => roomId(slot.room) === reservation.space.id && slot.day === weekday
      && slot.startMinute < end && slot.endMinute > start)) {
      const error = new Error(`Room ${reservation.space.name} already has a reservation on ${date} from ${minuteFormat.format(reservation.startsAt)} to ${minuteFormat.format(reservation.endsAt)} Cairo time.`);
      error.roomReservationConflict = true;
      throw error;
    }
  }
}

export async function requireFreeTermReservationTimes(term, session) {
  const offerings = await CourseOffering.find({ term: term._id, isPublished: true }).select("slots").session(session).lean();
  return requireFreeReservationTimes(term, offerings.flatMap((offering) => offering.slots), session);
}
