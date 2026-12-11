import { randomBytes } from "node:crypto";
import mongoose from "mongoose";
import { SpaceBooking, StudySpace } from "../models/spaces.js";

import { getBookingOwner, publicSpaces as campusSpaces, saveCampusSpace, teachingInventory, withRoomCalendar } from "../services/room-reservations.js";

const TIME_ZONE = "Africa/Cairo";
// Students can book the next two weeks, counting today.
const BOOKING_WINDOW_DAYS = 14;
const HISTORY_LIMIT = 20;

const dayFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit",
});
const weekdayFormat = new Intl.DateTimeFormat("en-GB", { timeZone: TIME_ZONE, weekday: "long" });
const clockFormat = new Intl.DateTimeFormat("en-GB", {
  timeZone: TIME_ZONE, hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
const monthFormat = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", month: "short" });

const isId = (value) => typeof value === "string" && mongoose.isObjectIdOrHexString(value);
const shiftDays = (date, days) => {
  const shifted = new Date(`${date}T12:00:00Z`);
  shifted.setUTCDate(shifted.getUTCDate() + days);
  return shifted.toISOString().slice(0, 10);
};
const isDate = (value) => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T12:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};
const weekdayOf = (date) => weekdayFormat.format(new Date(`${date}T12:00:00Z`));

function cairoNow() {
  const now = new Date();
  const [hour, minute] = clockFormat.format(now).split(":").map(Number);
  return { date: dayFormat.format(now), minute: hour * 60 + minute };
}

function clock(minute) {
  return `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
}

const slotLabel = (startMinute, slotMinutes) => `${clock(startMinute)}–${clock(startMinute + slotMinutes)}`;

function slotStarts(space) {
  const starts = [];
  for (let minute = space.openMinute; minute + space.slotMinutes <= space.closeMinute; minute += space.slotMinutes) {
    starts.push(minute);
  }
  return starts;
}

class BookingError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

function handle(error, res, next) {
  if (error instanceof BookingError) return res.status(error.status).json({ message: error.message, ...error.extra });
  return next(error);
}

async function bookingOwner(req) {
  const owner = await getBookingOwner(req.user);
  if (!owner) throw new BookingError(403, "Only enrolled students can book a campus space.");
  return owner;
}

async function bookableSpaces(req, date) {
  const teaching = req.user.role === "teachingAssistant" ? await teachingInventory(date) : null;
  const campus = [...campusSpaces, ...(teaching?.spaces.values() ?? [])];
  const spaces = await StudySpace.find({ isActive: true }).sort({ kind: 1, name: 1 }).lean();
  const existing = new Set(spaces.map((space) => space.slug));
  const missing = campus.filter((space) => !existing.has(space.id));
  for (const space of missing) {
    try {
      spaces.push(await saveCampusSpace(space));
    } catch (error) {
      if (error.code !== 11000) throw error;
      const saved = await StudySpace.findOne({ slug: space.id, isActive: true }).lean();
      if (saved) spaces.push(saved);
    }
  }
  return { spaces: spaces.filter((space) => !space.teachingOnly || teaching?.spaces.has(space.slug)), classes: teaching?.classes };
}

function overlapsClass(classes, start, end) {
  return classes?.some((slot) => slot.startMinute < end && slot.endMinute > start);
}

function publicBooking(booking, space, now) {
  const upcoming = booking.date > now.date || (booking.date === now.date && booking.startMinute > now.minute);
  return {
    id: booking._id,
    date: booking.date,
    weekday: weekdayOf(booking.date),
    startMinute: booking.startMinute,
    endMinute: booking.endMinute,
    label: `${clock(booking.startMinute)}–${clock(booking.endMinute)}`,
    status: booking.status,
    reference: booking.reference,
    createdAt: booking.createdAt,
    space: space && {
      id: space._id, slug: space.slug, name: space.name, kind: space.kind, building: space.building, floor: space.floor,
    },
    canCancel: booking.status === "confirmed" && upcoming,
  };
}

async function freeSlotsFor(spaceIds, date, now, classes) {
  const spaces = await StudySpace.find({ _id: { $in: spaceIds } }).lean();
  const bookings = await SpaceBooking.find({ space: { $in: spaceIds }, date, status: "confirmed" })
    .select("space startMinute").lean();
  const taken = new Set(bookings.map((booking) => `${booking.space}:${booking.startMinute}`));
  return spaces.map((space) => {
    const open = space.openDays.includes(weekdayOf(date));
    const total = open ? slotStarts(space).length : 0;
    const free = open
      ? slotStarts(space).filter((start) => !taken.has(`${space._id}:${start}`)
        && !(date === now.date && start <= now.minute)
        && !overlapsClass(classes?.get(space.slug), start, start + space.slotMinutes)).length
      : 0;
    return { id: space._id, name: space.name, total, free };
  });
}

export async function listSpaces(req, res, next) {
  try {
    const now = cairoNow();
    const { ownership, identity } = await bookingOwner(req);
    const requested = req.query.date;
    const lastBookable = shiftDays(now.date, BOOKING_WINDOW_DAYS - 1);
    if (requested !== undefined && (!isDate(requested) || requested < now.date || requested > lastBookable)) {
      throw new BookingError(400, `Choose a day between today and ${lastBookable}.`);
    }
    const date = requested ?? now.date;
    const { spaces, classes } = await bookableSpaces(req, date);
    const bookings = await SpaceBooking.find({ date, status: "confirmed" }).select("space startMinute student owner").lean();
    const mine = new Map(bookings.filter((booking) => String(booking.owner) === String(identity.owner)
      || (identity.student && String(booking.student) === String(identity.student)))
      .map((booking) => [`${booking.space}:${booking.startMinute}`, booking]));
    const taken = new Set(bookings.map((booking) => `${booking.space}:${booking.startMinute}`));
    const weekday = weekdayOf(date);

    const publicSpaces = spaces.map((space) => {
      const open = space.openDays.includes(weekday);
      const slots = open ? slotStarts(space).map((start) => {
        const key = `${space._id}:${start}`;
        const own = mine.get(key);
        const state = own ? "yours" : taken.has(key) ? "taken"
          : date === now.date && start <= now.minute ? "passed"
            : overlapsClass(classes?.get(space.slug), start, start + space.slotMinutes) ? "class" : "free";
        return { startMinute: start, label: slotLabel(start, space.slotMinutes), state };
      }) : [];
      return {
        id: space._id,
        slug: space.slug,
        name: space.name,
        kind: space.kind,
        building: space.building,
        floor: space.floor,
        capacity: space.capacity,
        features: space.features,
        hours: `${clock(space.openMinute)}–${clock(space.closeMinute)}`,
        slotMinutes: space.slotMinutes,
        openDays: space.openDays,
        isClosed: !open,
        closedNote: open ? null : `${space.name} is closed on ${weekday}s.`,
        slots,
        freeCount: slots.filter((slot) => slot.state === "free").length,
      };
    });

    const myBookings = await SpaceBooking.find({ ...ownership, date, status: "confirmed" })
      .sort({ startMinute: 1 }).lean();
    const spaceById = new Map(spaces.map((space) => [String(space._id), space]));

    return res.json({
      date,
      today: now.date,
      weekday,
      windowDays: Array.from({ length: BOOKING_WINDOW_DAYS }, (_, offset) => {
        const day = shiftDays(now.date, offset);
        const dayWeekday = weekdayOf(day);
        return {
          date: day,
          weekday: dayWeekday,
          dayNumber: Number(day.slice(8, 10)),
          month: monthFormat.format(new Date(`${day}T12:00:00Z`)),
          isToday: day === now.date,
          isOpen: spaces.some((space) => space.openDays.includes(dayWeekday)),
        };
      }),
      spaces: publicSpaces,
      myBookings: myBookings.map((booking) => publicBooking(booking, spaceById.get(String(booking.space)), now)),
      checkedAt: new Date().toISOString(),
    });
  } catch (error) {
    return handle(error, res, next);
  }
}

export async function listMyBookings(req, res, next) {
  try {
    const now = cairoNow();
    const { ownership } = await bookingOwner(req);
    const bookings = await SpaceBooking.find(ownership)
      .sort({ date: -1, startMinute: -1 }).limit(HISTORY_LIMIT + 40).lean();
    const spaces = await StudySpace.find({ _id: { $in: bookings.map((booking) => booking.space) } }).lean();
    const spaceById = new Map(spaces.map((space) => [String(space._id), space]));
    const rows = bookings.map((booking) => publicBooking(booking, spaceById.get(String(booking.space)), now));
    const upcoming = rows.filter((row) => row.status === "confirmed" && row.canCancel)
      .sort((left, right) => `${left.date}${left.startMinute}`.localeCompare(`${right.date}${right.startMinute}`));
    const past = rows.filter((row) => !upcoming.includes(row)).slice(0, HISTORY_LIMIT);
    return res.json({ upcoming, past });
  } catch (error) {
    return handle(error, res, next);
  }
}

function reference() {
  return `BK-${randomBytes(4).toString("hex").toUpperCase()}`;
}

export async function createBooking(req, res, next) {
  try {
    const now = cairoNow();
    const { ownership, identity } = await bookingOwner(req);
    const { date, startMinute } = req.body ?? {};
    if (!isId(req.params.id)) throw new BookingError(404, "We couldn’t find that space.");
    const space = await StudySpace.findOne({ _id: req.params.id, isActive: true }).lean();
    if (!space) throw new BookingError(404, "We couldn’t find that space.");

    const lastBookable = shiftDays(now.date, BOOKING_WINDOW_DAYS - 1);
    if (!isDate(date)) throw new BookingError(400, "Choose a day for the booking.");
    if (date < now.date) throw new BookingError(400, "That day has already passed. Choose today or a later day.");
    if (date > lastBookable) throw new BookingError(400, `Bookings open ${BOOKING_WINDOW_DAYS} days ahead. Choose a day up to ${lastBookable}.`);
    const weekday = weekdayOf(date);
    if (!space.openDays.includes(weekday)) {
      throw new BookingError(400, `${space.name} is closed on ${weekday}s. Choose another day.`);
    }
    if (!Number.isInteger(startMinute) || !slotStarts(space).includes(startMinute)) {
      throw new BookingError(400, `Choose one of ${space.name}’s hourly slots between ${clock(space.openMinute)} and ${clock(space.closeMinute)}.`);
    }
    const endMinute = startMinute + space.slotMinutes;
    if (date === now.date && startMinute <= now.minute) {
      throw new BookingError(400, "That slot has already started. Choose a later slot.");
    }

    if (space.teachingOnly && req.user.role !== "teachingAssistant") {
      throw new BookingError(403, "Teaching rooms can be reserved by teaching assistants.");
    }

    await SpaceBooking.init();
    let booking;
    try {
      booking = await withRoomCalendar(async (session) => {
        const current = cairoNow();
        if (date < current.date || (date === current.date && startMinute <= current.minute)) {
          throw new BookingError(400, "That slot has already started. Choose a later slot.");
        }
        if (space.teachingOnly) {
          const teaching = await teachingInventory(date, session);
          if (!teaching.spaces.has(space.slug) || overlapsClass(teaching.classes.get(space.slug), startMinute, endMinute)) {
            throw new BookingError(409, "This room is reserved for teaching at that time.", { code: "slotTaken" });
          }
        }
        const clash = await SpaceBooking.findOne({
          ...ownership, date, status: "confirmed",
          startMinute: { $lt: endMinute }, endMinute: { $gt: startMinute },
        }).session(session).populate("space", "name").lean();
        if (clash) {
          throw new BookingError(409, `You already have ${clash.space?.name ?? "a space"} booked at that time.`,
            { code: "studentBusy" });
        }
        const [created] = await SpaceBooking.create([{
          ...identity, space: space._id, date, startMinute, endMinute, reference: reference(),
        }], { session });
        return created;
      });
    } catch (error) {
      if (error.code === 11000) {
        throw new BookingError(409, "That slot was just booked by another student. The grid below shows the latest availability.",
          { code: "slotTaken" });
      }
      throw error;
    }

    const classes = space.teachingOnly ? (await teachingInventory(date)).classes : undefined;
    const [free] = await freeSlotsFor([space._id], date, now, classes);
    return res.status(201).json({
      booking: publicBooking(booking.toObject(), space, now),
      space: { id: space._id, name: space.name, free: free.free, total: free.total },
    });
  } catch (error) {
    return handle(error, res, next);
  }
}

export async function cancelBooking(req, res, next) {
  try {
    const now = cairoNow();
    const { ownership } = await bookingOwner(req);
    if (!isId(req.params.id)) throw new BookingError(404, "We couldn’t find that booking.");
    const booking = await SpaceBooking.findOne({ _id: req.params.id, ...ownership });
    if (!booking) throw new BookingError(404, "We couldn’t find that booking.");
    if (booking.status === "cancelled") throw new BookingError(409, "This booking is already cancelled.");
    if (booking.date < now.date || (booking.date === now.date && booking.startMinute <= now.minute)) {
      throw new BookingError(400, "That booking has already passed and stays in your history.");
    }
    const cancelled = await SpaceBooking.findOneAndUpdate(
      { _id: booking._id, status: "confirmed" },
      { $set: { status: "cancelled", cancelledAt: new Date(), cancelledBy: req.user._id } },
      { returnDocument: "after" },
    ).lean();
    if (!cancelled) throw new BookingError(409, "This booking is already cancelled.");

    const space = await StudySpace.findById(booking.space).lean();
    const classes = space.teachingOnly ? (await teachingInventory(booking.date)).classes : undefined;
    const [free] = await freeSlotsFor([booking.space], booking.date, now, classes);
    return res.json({
      booking: publicBooking(cancelled, space, now),
      space: { id: space._id, name: space.name, free: free.free, total: free.total },
    });
  } catch (error) {
    return handle(error, res, next);
  }
}
