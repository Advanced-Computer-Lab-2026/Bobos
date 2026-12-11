import { Router } from "express";
import mongoose from "mongoose";
import { requireAuth } from "../middleware/auth.middleware.js";
import { SpaceBooking, StudySpace } from "../models/spaces.js";
import { randomBytes } from "node:crypto";
import { dateFormat, getBookingOwner, lastDateFor, minuteFormat, publicSpaces, saveCampusSpace, slotInstant, teachingInventory, timeZone, withRoomCalendar } from "../services/room-reservations.js";

const router = Router();
router.use(requireAuth, (_req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  next();
});

const hour = 3_600_000;
const day = 24 * hour;
const openingHour = 9;
const closingHour = 18;
const calendarDay = (date) => /^\d{4}-\d{2}-\d{2}$/.test(date) && Date.parse(date) >= 0
  && new Date(date).toISOString().slice(0, 10) === date;

const openingTime = (date) => +slotInstant(date, 540);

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
  const record = await StudySpace.findOne({ slug: spaceId }).session(session).lean();
  const dates = includeCurrent && today !== date ? [date, today] : [date];
  const stored = record ? await SpaceBooking.find({ space: record._id, status: "confirmed", date: { $in: dates } })
    .select("date startMinute endMinute").session(session).lean() : [];
  const bookings = stored.map((booking) => ({
    startsAt: slotInstant(booking.date, booking.startMinute), endsAt: slotInstant(booking.date, booking.endMinute),
  }));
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
  const startsAt = slotInstant(doc.date, doc.startMinute);
  const endsAt = slotInstant(doc.date, doc.endMinute);
  const status = doc.status === "cancelled" ? "cancelled"
    : +endsAt <= now ? "completed" : +startsAt <= now ? "inProgress" : "confirmed";
  const { _id, name, kind, building, slug, teachingOnly } = doc.space;
  const space = { id: slug || String(_id), name, type: teachingOnly ? "tutorial" : kind === "room" ? "study" : kind, location: building };
  return { id: String(doc._id), space, startsAt, endsAt, status };
}

router.get("/", async (req, res) => {
  const { role } = req.user;
  const date = dateFormat.format();
  const rooms = role === "teachingAssistant"
    ? [...(await teachingInventory()).spaces.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
    : [];
  const owner = await getBookingOwner(req.user);
  const spaces = [...rooms, ...publicSpaces].map((space) => ({ ...publicView(space, role), canBook: Boolean(owner) }));
  res.json({ spaces, date, lastDate: lastDateFor(date), timeZone });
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
  result.space.canBook = Boolean(await getBookingOwner(req.user));
  res.json(result);
});

router.get("/mine", async (req, res) => {
  const now = Date.now();
  const reservations = await SpaceBooking.find({ owner: req.user._id }).sort({ date: -1, startMinute: -1 }).populate("space").lean();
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
  const owner = await getBookingOwner(req.user);
  if (!owner) return res.status(403).json({ message: "Your account cannot reserve campus spaces." });
  await SpaceBooking.init();
  const [hour, minute] = minuteFormat.format(start).split(":").map(Number);
  const startMinute = hour * 60 + minute;
  const endMinute = startMinute + 60;
  const reserve = async (session = null) => {
    const result = await availability(space, req.user.role, date, now, false, session);
    if (!result) return { status: 404, message: "This space could not be found." };
    const slot = result.slots.find((entry) => entry.startsAt === startsAt);
    if (!slot) return { status: 400, message: "Choose an hourly slot during campus opening hours." };
    if (slot.status !== "available" || start <= Date.now()) {
      return { status: 409, message: "This time is no longer available. Choose another slot." };
    }
    const clash = await SpaceBooking.exists({
      ...owner.ownership,
      date, status: "confirmed", startMinute: { $lt: endMinute }, endMinute: { $gt: startMinute },
    }).session(session);
    if (clash) return { status: 409, message: "You already have a reservation at this time." };
    const room = await saveCampusSpace(result.space, session);
    const [doc] = await SpaceBooking.create([{
      ...owner.identity, space: room._id, date, startMinute, endMinute,
      reference: `BK-${randomBytes(4).toString("hex").toUpperCase()}`,
    }], { session });
    return { status: 201, reservation: reservationView({ ...doc.toObject(), space: room }, Date.now()) };
  };

  try {
    const { status, ...body } = await withRoomCalendar(reserve);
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
  const owner = await getBookingOwner(req.user);
  if (!owner) return res.status(403).json({ message: "Your account cannot reserve campus spaces." });
  const ownership = { _id: req.params.id, ...owner.ownership };
  const existing = await SpaceBooking.findOne(ownership).populate("space").lean();
  if (!existing) return res.status(404).json({ message: "Reservation not found." });
  if (existing.status === "cancelled") return res.json({ reservation: reservationView(existing, +now) });
  if (slotInstant(existing.date, existing.startMinute) <= now) {
    return res.status(409).json({ message: "You can only cancel before a reservation starts." });
  }
  const doc = await SpaceBooking.findOneAndUpdate(
    { ...ownership, status: "confirmed" },
    { $set: { status: "cancelled", cancelledAt: now, cancelledBy: req.user._id } },
    { returnDocument: "after" },
  ).populate("space").lean();
  return res.json({ reservation: reservationView(doc || { ...existing, status: "cancelled" }, +now) });
});

export default router;
