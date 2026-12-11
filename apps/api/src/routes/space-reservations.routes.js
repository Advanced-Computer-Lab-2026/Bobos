import { Router } from "express";
import mongoose from "mongoose";
import { requireAuth } from "../middleware/auth.middleware.js";
import { AcademicTerm, CourseOffering } from "../models/catalogue.js";
import { SpaceReservation } from "../models/space-reservation.js";
import { dateFormat, roomId, teachingOn, timeZone, weekdayFormat, withRoomCalendar } from "../services/room-reservations.js";

const router = Router();
router.use(requireAuth, (_req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  next();
});

const offsetFormat = new Intl.DateTimeFormat("en-GB", { timeZone, timeZoneName: "longOffset" });
const hour = 3_600_000;
const day = 24 * hour;
const openingHour = 9;
const closingHour = 18;
const lastDateFor = (date) => new Date(Date.parse(date) + 14 * day).toISOString().slice(0, 10);
const calendarDay = (date) => /^\d{4}-\d{2}-\d{2}$/.test(date) && Date.parse(date) >= 0
  && new Date(date).toISOString().slice(0, 10) === date;

// Opening hours are outside Cairo's midnight DST transitions.
const openingTime = (date) => {
  const utcNoon = new Date(`${date}T12:00:00Z`);
  const offset = offsetFormat.formatToParts(utcNoon).find(({ type }) => type === "timeZoneName").value.slice(3);
  return Date.parse(`${date}T${String(openingHour).padStart(2, "0")}:00:00${offset || "Z"}`);
};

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
const publicSpaces = [...courts, ...studySpaces];

async function teachingInventory(date, session = null) {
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

function canBook(role, space) {
  return ["lecture", "tutorial"].includes(space.type)
    ? role === "teachingAssistant"
    : true;
}

const publicView = (space, role) => ({ ...space, canBook: canBook(role, space) });

async function findSpace(id, role, date, session) {
  if (typeof id !== "string") return null;
  const space = publicSpaces.find((entry) => entry.id === id);
  if (space) return { space, classes: [] };
  if (role !== "teachingAssistant" || !id.startsWith("room-")) return null;
  const inventory = await teachingInventory(date, session);
  const room = inventory.spaces.get(id);
  return room ? { space: room, classes: inventory.classes.get(id) || [] } : null;
}

const classRanges = (classes, opensAt) => classes.map(({ startMinute, endMinute }) => ({
  startsAt: opensAt + (startMinute - openingHour * 60) * 60_000,
  endsAt: opensAt + (endMinute - openingHour * 60) * 60_000,
}));
const overlaps = (entry, start, end) => +entry.startsAt < end && +entry.endsAt > start;
const iso = (instant) => new Date(instant).toISOString();

async function availability(spaceId, role, date, now, includeCurrent, session = null) {
  const today = dateFormat.format(now);
  const dayRecord = await findSpace(spaceId, role, date, session);
  if (!dayRecord) return null;
  const { space } = dayRecord;
  const opensAt = openingTime(date);
  const currentOpensAt = openingTime(today);
  const closesAt = opensAt + (closingHour - openingHour) * hour;
  const currentClosesAt = currentOpensAt + (closingHour - openingHour) * hour;
  const dateWindows = [{ startsAt: { $gte: new Date(opensAt), $lt: new Date(closesAt) } }];
  if (includeCurrent && today !== date) {
    dateWindows.push({ startsAt: { $gte: new Date(currentOpensAt), $lt: new Date(currentClosesAt) } });
  }
  const bookings = await SpaceReservation.find({ "space.id": spaceId, status: "confirmed", $or: dateWindows })
    .select("startsAt endsAt").session(session).lean();
  const occupied = classRanges(dayRecord.classes, opensAt);
  const slots = [];
  for (let start = opensAt; start < closesAt; start += hour) {
    const end = start + hour;
    const status = end <= now ? "past"
      : occupied.some((entry) => overlaps(entry, start, end)) ? "class"
      : bookings.some((entry) => overlaps(entry, start, end)) ? "booked"
      : start <= now ? "started" : "available";
    slots.push({ startsAt: iso(start), endsAt: iso(end), status });
  }

  let current;
  if (includeCurrent) {
    if (now < currentOpensAt || now >= currentClosesAt) {
      current = { status: "closed", until: iso(now < currentOpensAt ? currentOpensAt : openingTime(iso(Date.parse(today) + day).slice(0, 10))) };
    } else {
      const todayRecord = today === date ? dayRecord : await findSpace(spaceId, role, today);
      const currentClasses = classRanges(todayRecord?.classes || [], currentOpensAt);
      const all = [...currentClasses, ...bookings];
      const scheduledClass = currentClasses.find((entry) => overlaps(entry, now, now + 1));
      const booking = bookings.find((entry) => overlaps(entry, now, now + 1));
      if (scheduledClass || booking) {
        current = { status: scheduledClass ? "class" : "booked", until: iso((scheduledClass || booking).endsAt) };
      } else {
        const next = all.reduce((soonest, entry) => +entry.startsAt > now ? Math.min(soonest, +entry.startsAt) : soonest, currentClosesAt);
        current = { status: "available", until: iso(next) };
      }
    }
  }
  return { space: publicView(space, role), date, current, slots };
}

function reservationView(doc, now) {
  const status = doc.status === "cancelled" ? "cancelled"
    : +doc.endsAt <= now ? "completed"
    : +doc.startsAt <= now ? "inProgress" : "confirmed";
  return { id: String(doc._id), space: doc.space, startsAt: doc.startsAt, endsAt: doc.endsAt, status };
}

router.get("/", async (req, res) => {
  const { role } = req.user;
  const date = dateFormat.format();
  const rooms = role === "teachingAssistant"
    ? [...(await teachingInventory()).spaces.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
    : [];
  res.json({ spaces: [...rooms, ...publicSpaces].map((space) => publicView(space, role)), date, lastDate: lastDateFor(date), timeZone });
});

router.get("/availability", async (req, res) => {
  const now = Date.now();
  const today = dateFormat.format(now);
  const date = req.query.date ?? today;
  if (typeof date !== "string" || !calendarDay(date) || date < today || date > lastDateFor(today)) {
    return res.status(400).json({ message: "Choose a date within the next 14 days in Cairo time." });
  }
  const result = await availability(req.query.space, req.user.role, date, now, true);
  if (!result) return res.status(404).json({ message: "This space could not be found." });
  res.json(result);
});

router.get("/mine", async (req, res) => {
  const now = Date.now();
  const reservations = await SpaceReservation.find({ owner: req.user._id }).sort({ startsAt: -1 }).lean();
  res.json({ reservations: reservations.map((doc) => reservationView(doc, now)) });
});

router.post("/", async (req, res) => {
  const { space, startsAt } = req.body || {};
  const now = Date.now();
  const today = dateFormat.format(now);
  const start = typeof startsAt === "string" ? Date.parse(startsAt) : NaN;
  if (!Number.isFinite(start) || startsAt !== iso(start) || start <= now) {
    return res.status(400).json({ message: "Choose a future time from the available slots." });
  }
  const date = dateFormat.format(start);
  if (date > lastDateFor(today)) {
    return res.status(400).json({ message: "Choose a date within the next 14 days in Cairo time." });
  }
  if (typeof space === "string" && space.startsWith("room-") && req.user.role !== "teachingAssistant") {
    return res.status(403).json({ message: "Teaching rooms can be reserved by teaching assistants." });
  }
  await SpaceReservation.init();
  const reserve = async (session = null) => {
    const result = await availability(space, req.user.role, date, now, false, session);
    if (!result) return { status: 404, message: "This space could not be found." };
    const slot = result.slots.find((entry) => entry.startsAt === startsAt);
    if (!slot) return { status: 400, message: "Choose an hourly slot during campus opening hours." };
    if (slot.status !== "available" || start <= Date.now()) {
      return { status: 409, message: "This time is no longer available. Choose another slot." };
    }
    const { id, name, type, location } = result.space;
    const doc = new SpaceReservation({
      owner: req.user._id, space: { id, name, type, location }, startsAt, endsAt: slot.endsAt,
    });
    await doc.save({ session });
    return { status: 201, reservation: reservationView(doc, Date.now()) };
  };

  try {
    const { status, ...body } = typeof space === "string" && space.startsWith("room-")
      ? await withRoomCalendar(reserve)
      : await reserve();
    return res.status(status).json(body);
  } catch (error) {
    if (error.code !== 11000) throw error;
    const message = error.keyPattern?.owner
      ? "You already have a reservation at this time."
      : "This time has just been reserved. Choose another slot.";
    return res.status(409).json({ message });
  }
});

router.delete("/:id", async (req, res) => {
  if (!mongoose.isObjectIdOrHexString(req.params.id)) {
    return res.status(404).json({ message: "Reservation not found." });
  }
  const now = new Date();
  const ownership = { _id: req.params.id, owner: req.user._id };
  const doc = await SpaceReservation.findOneAndUpdate(
    { ...ownership, status: "confirmed", startsAt: { $gt: now } },
    { $set: { status: "cancelled", cancelledAt: now } },
    { returnDocument: "after" },
  ).lean();
  if (doc) return res.json({ reservation: reservationView(doc, +now) });
  const existing = await SpaceReservation.findOne(ownership).lean();
  if (!existing) return res.status(404).json({ message: "Reservation not found." });
  if (existing.status === "cancelled") return res.json({ reservation: reservationView(existing, +now) });
  return res.status(409).json({ message: "You can only cancel before a reservation starts." });
});

export default router;
