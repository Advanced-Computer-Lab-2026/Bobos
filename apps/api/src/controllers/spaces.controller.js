import { randomBytes } from "node:crypto";
import mongoose from "mongoose";
import { StudentProfile } from "../models/identity.js";
import { SpaceBooking, StudySpace } from "../models/spaces.js";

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

async function activeStudent(req) {
  const student = await StudentProfile.findOne({ user: req.user._id, enrollmentStatus: "active" }).select("_id").lean();
  if (!student) throw new BookingError(403, "Only enrolled students can book a campus space.");
  return student;
}

function publicBooking(booking, space, now) {
  const upcoming = booking.date > now.date || (booking.date === now.date && booking.endMinute > now.minute);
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
      id: space._id, name: space.name, kind: space.kind, building: space.building, floor: space.floor,
    },
    canCancel: booking.status === "confirmed" && upcoming,
  };
}

async function freeSlotsFor(spaceIds, date, now) {
  const spaces = await StudySpace.find({ _id: { $in: spaceIds } }).lean();
  const bookings = await SpaceBooking.find({ space: { $in: spaceIds }, date, status: "confirmed" })
    .select("space startMinute").lean();
  const taken = new Set(bookings.map((booking) => `${booking.space}:${booking.startMinute}`));
  return spaces.map((space) => {
    const open = space.openDays.includes(weekdayOf(date));
    const total = open ? slotStarts(space).length : 0;
    const free = open
      ? slotStarts(space).filter((start) => !taken.has(`${space._id}:${start}`)
        && !(date === now.date && start <= now.minute)).length
      : 0;
    return { id: space._id, name: space.name, total, free };
  });
}

export async function listSpaces(req, res, next) {
  try {
    const now = cairoNow();
    const student = await activeStudent(req);
    const requested = req.query.date;
    const lastBookable = shiftDays(now.date, BOOKING_WINDOW_DAYS - 1);
    if (requested !== undefined && (!isDate(requested) || requested < now.date || requested > lastBookable)) {
      throw new BookingError(400, `Choose a day between today and ${lastBookable}.`);
    }
    const date = requested ?? now.date;
    const spaces = await StudySpace.find({ isActive: true }).sort({ kind: 1, name: 1 }).lean();
    const bookings = await SpaceBooking.find({ date, status: "confirmed" }).select("space startMinute student").lean();
    const mine = new Map(bookings.filter((booking) => String(booking.student) === String(student._id))
      .map((booking) => [`${booking.space}:${booking.startMinute}`, booking]));
    const taken = new Set(bookings.map((booking) => `${booking.space}:${booking.startMinute}`));
    const weekday = weekdayOf(date);

    const publicSpaces = spaces.map((space) => {
      const open = space.openDays.includes(weekday);
      const slots = open ? slotStarts(space).map((start) => {
        const key = `${space._id}:${start}`;
        const own = mine.get(key);
        const state = own ? "yours" : taken.has(key) ? "taken"
          : date === now.date && start <= now.minute ? "passed" : "free";
        return { startMinute: start, label: slotLabel(start, space.slotMinutes), state };
      }) : [];
      return {
        id: space._id,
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

    const myBookings = await SpaceBooking.find({ student: student._id, date, status: "confirmed" })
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
    const student = await activeStudent(req);
    const bookings = await SpaceBooking.find({ student: student._id })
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
    const student = await activeStudent(req);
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

    const clash = await SpaceBooking.findOne({
      student: student._id, date, status: "confirmed",
      startMinute: { $lt: endMinute }, endMinute: { $gt: startMinute },
    }).populate("space", "name").lean();
    if (clash) {
      throw new BookingError(409, `You already have ${clash.space?.name ?? "a space"} booked at that time.`,
        { code: "studentBusy" });
    }

    let booking;
    try {
      booking = await SpaceBooking.create({
        space: space._id, student: student._id, date, startMinute, endMinute, reference: reference(),
      });
    } catch (error) {
      if (error.code === 11000) {
        throw new BookingError(409, "That slot was just booked by another student. The grid below shows the latest availability.",
          { code: "slotTaken" });
      }
      throw error;
    }

    const [free] = await freeSlotsFor([space._id], date, now);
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
    const student = await activeStudent(req);
    if (!isId(req.params.id)) throw new BookingError(404, "We couldn’t find that booking.");
    const booking = await SpaceBooking.findOne({ _id: req.params.id, student: student._id });
    if (!booking) throw new BookingError(404, "We couldn’t find that booking.");
    if (booking.status === "cancelled") throw new BookingError(409, "This booking is already cancelled.");
    if (booking.date < now.date || (booking.date === now.date && booking.endMinute <= now.minute)) {
      throw new BookingError(400, "That booking has already passed and stays in your history.");
    }
    booking.status = "cancelled";
    booking.cancelledAt = new Date();
    booking.cancelledBy = req.user._id;
    await booking.save();

    const space = await StudySpace.findById(booking.space).lean();
    const [free] = await freeSlotsFor([booking.space], booking.date, now);
    return res.json({
      booking: publicBooking(booking.toObject(), space, now),
      space: { id: space._id, name: space.name, free: free.free, total: free.total },
    });
  } catch (error) {
    return handle(error, res, next);
  }
}
