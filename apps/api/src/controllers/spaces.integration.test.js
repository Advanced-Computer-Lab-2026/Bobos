import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import app from "../app.js";
import { StudentProfile, User } from "../models/identity.js";
import { SpaceBooking, StudySpace } from "../models/spaces.js";
import { generateToken } from "../middleware/auth.middleware.js";

const timeZone = "Africa/Cairo";
const dayFormat = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
const weekdayFormat = new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "long" });
const clockFormat = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const shift = (date, days) => {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
};
const weekdayOf = (date) => weekdayFormat.format(new Date(`${date}T12:00:00Z`));
const minuteOfDay = () => {
  const [hour, minute] = clockFormat.format(new Date()).split(":").map(Number);
  return hour * 60 + minute;
};

const today = dayFormat.format(new Date());
const tomorrow = shift(today, 1);
const roomDays = ["Saturday", "Sunday", "Monday", "Tuesday", "Wednesday", "Thursday"];
const firstOpenDay = (start = 1) => {
  for (let offset = start; offset < 14; offset += 1) {
    const date = shift(today, offset);
    if (roomDays.includes(weekdayOf(date))) return date;
  }
  throw new Error("No open day in the booking window");
};
const fridayInWindow = () => {
  for (let offset = 0; offset < 14; offset += 1) {
    const date = shift(today, offset);
    if (weekdayOf(date) === "Friday" && date >= today) return date;
  }
  throw new Error("No Friday in the booking window");
};

let database;
let server;
let endpoint;
let students;
let coordinator;
let inactiveStudent;
let court;
let room;
let allHours;

before(async () => {
  database = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(database.getUri());
  await Promise.all([StudySpace.init(), SpaceBooking.init()]);
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  endpoint = `http://127.0.0.1:${server.address().port}/api/spaces`;

  const users = await User.insertMany([
    ...Array.from({ length: 6 }, (_, index) => ({
      role: index % 2 ? "advisingStudent" : "normalStudent",
      email: `booker${index}@student.guc.edu.eg`,
      fullName: `Booking test ${index}`,
      passwordHash: "unused-test-hash",
    })),
    { role: "coordinator", email: "booking.coordinator@guc.edu.eg", fullName: "Booking coordinator", passwordHash: "unused-test-hash" },
    { role: "normalStudent", email: "inactive.booker@student.guc.edu.eg", fullName: "Inactive booker", passwordHash: "unused-test-hash" },
  ]);
  students = users.slice(0, 6);
  coordinator = users[6];
  inactiveStudent = users[7];
  await StudentProfile.insertMany(students.map((user, index) => ({
    user: user._id, studentId: `98-${20000 + index}`, studentType: index % 2 ? "advising" : "normal",
    advisingReason: index % 2 ? "failedCourses" : undefined,
    currentSemester: 5, gpa: 2.5, academicStanding: "goodAcademicStanding",
  })));
  await StudentProfile.create({
    user: inactiveStudent._id, studentId: "98-20099", studentType: "normal",
    currentSemester: 5, gpa: 2.5, academicStanding: "goodAcademicStanding", enrollmentStatus: "inactive",
  });

  [court, room, allHours] = await StudySpace.create([
    {
      name: "Court A", kind: "court", building: "Sports hall", floor: "Outdoor", capacity: 10,
      features: ["Floodlights"], openMinute: 480, closeMinute: 1200, slotMinutes: 60,
      openDays: ["Saturday", "Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday"],
    },
    {
      name: "Room A", kind: "room", building: "Main building", floor: "2nd floor", capacity: 8,
      features: ["Projector"], openMinute: 540, closeMinute: 1080, slotMinutes: 60, openDays: roomDays,
    },
    {
      name: "All-hours room", kind: "room", building: "Main building", floor: "Ground floor", capacity: 2,
      features: [], openMinute: 0, closeMinute: 1440, slotMinutes: 60,
      openDays: ["Saturday", "Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday"],
    },
  ]);
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await mongoose.disconnect();
  await database?.stop();
});

async function request(user, path = "", method = "GET", body) {
  const response = await fetch(endpoint + path, {
    method,
    headers: { "Content-Type": "application/json", ...(user && { Authorization: `Bearer ${generateToken(user)}` }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, data: await response.json() };
}

const book = (user, space, date, startMinute) => request(user, `/${space.id}/bookings`, "POST", { date, startMinute });
const grid = async (user, date) => (await request(user, `?date=${date}`)).data;
const slotOf = (payload, spaceId, startMinute) => payload.spaces
  .find((space) => String(space.id) === String(spaceId))
  ?.slots.find((slot) => slot.startMinute === startMinute);

// The grid, the free counts and the student's own reservations must describe the
// same world after every action.
async function assertAgreement(user, space, date) {
  const payload = await grid(user, date);
  const mine = (await request(user, "/bookings")).data;
  const reservations = [...mine.upcoming, ...mine.past]
    .filter((booking) => booking.date === date && booking.status === "confirmed" && String(booking.space.id) === String(space.id));
  const slots = payload.spaces.find((item) => String(item.id) === String(space.id)).slots;
  const own = slots.filter((slot) => slot.state === "yours").map((slot) => slot.startMinute).sort((a, b) => a - b);
  assert.deepEqual(own, reservations.map((booking) => booking.startMinute).sort((a, b) => a - b),
    "the grid marks exactly the slots the student holds");
  const free = slots.filter((slot) => slot.state === "free").length;
  assert.equal(payload.spaces.find((item) => String(item.id) === String(space.id)).freeCount, free,
    "the free count matches the grid");
  return payload;
}

test("students see which spaces are free and other students' bookings are hidden behind a taken slot", async () => {
  const first = await book(students[0], court, tomorrow, 600);
  assert.equal(first.status, 201, JSON.stringify(first.data));
  assert.equal(first.data.booking.label, "10:00–11:00");
  assert.match(first.data.booking.reference, /^BK-[0-9A-F]{8}$/);
  assert.equal(first.data.space.free, first.data.space.total - 1);

  const seen = await grid(students[1], tomorrow);
  assert.equal(slotOf(seen, court.id, 600).state, "taken");
  assert.equal(slotOf(seen, court.id, 660).state, "free");
  assert.equal(seen.spaces.find((space) => String(space.id) === String(court.id)).slots
    .some((slot) => slot.state === "yours"), false, "another student's booking is never shown as theirs");
  assert.equal(seen.windowDays.length, 14);
  assert.equal(seen.windowDays[0].date, today);
  assert.ok(seen.windowDays[0].isToday);
});

test("a slot that two students race for is booked exactly once", async () => {
  const attempts = await Promise.all(students.map((student) => book(student, court, tomorrow, 720)));
  assert.equal(attempts.filter((result) => result.status === 201).length, 1, JSON.stringify(attempts.map((r) => r.status)));
  assert.equal(attempts.filter((result) => result.status === 409).length, 5);
  assert.ok(attempts.filter((result) => result.status === 409)
    .every((result) => /just booked by another student/.test(result.data.message)));
  assert.equal(await SpaceBooking.countDocuments({ space: court._id, date: tomorrow, startMinute: 720, status: "confirmed" }), 1);

  const seen = await grid(students[2], tomorrow);
  assert.equal(slotOf(seen, court.id, 720).state, "taken");
});

test("the same student cannot hold two spaces at the same time", async () => {
  const day = firstOpenDay();
  const before = await grid(students[5], day);
  const courtSlots = before.spaces.find((space) => String(space.id) === String(court.id)).slots;
  const roomSlots = before.spaces.find((space) => String(space.id) === String(room.id)).slots;
  const start = courtSlots.find((slot) => slot.state === "free"
    && roomSlots.some((other) => other.startMinute === slot.startMinute && other.state === "free")).startMinute;

  assert.equal((await book(students[5], court, day, start)).status, 201);
  const clash = await book(students[5], room, day, start);
  assert.equal(clash.status, 409);
  assert.equal(clash.data.code, "studentBusy");
  assert.match(clash.data.message, /already have Court A booked at that time/);
  assert.equal(await SpaceBooking.countDocuments({ space: room._id, date: day, startMinute: start }), 0,
    "the refused booking leaves no row behind");
});

test("past days, started slots, closed days and off-grid times are refused", async () => {
  assert.equal((await book(students[1], court, shift(today, -1), 600)).status, 400);
  assert.equal((await book(students[1], court, shift(today, 14), 600)).status, 400);
  assert.equal((await book(students[1], room, fridayInWindow(), 600)).status, 400);
  assert.equal((await book(students[1], court, tomorrow, 610)).status, 400);
  assert.equal((await book(students[1], court, tomorrow, 1200)).status, 400);
  assert.equal((await book(students[1], court, tomorrow, -60)).status, 400);
  assert.equal((await book(students[1], court, "tomorrow", 600)).status, 400);
  assert.equal((await request(students[1], `/${new mongoose.Types.ObjectId()}/bookings`, "POST",
    { date: tomorrow, startMinute: 600 })).status, 404);

  const started = minuteOfDay();
  if (started > 0) {
    const passed = await book(students[1], allHours, today, Math.floor((started - 1) / 60) * 60);
    assert.equal(passed.status, 400, "a slot that already started is refused");
    assert.match(passed.data.message, /already started/);
    const seen = await grid(students[1], today);
    assert.equal(slotOf(seen, allHours.id, 0).state, "passed");
  }
});

test("a stale grid view loses the race cleanly and the refresh shows the truth", async () => {
  const viewed = await grid(students[2], tomorrow);
  const target = viewed.spaces.find((space) => String(space.id) === String(court.id))
    .slots.find((slot) => slot.state === "free");
  assert.ok(target, "the student has a free slot in view");
  const rival = await book(students[3], court, tomorrow, target.startMinute);
  assert.equal(rival.status, 201, JSON.stringify(rival.data));

  const stale = await book(students[2], court, tomorrow, target.startMinute);
  assert.equal(stale.status, 409);
  assert.equal(stale.data.code, "slotTaken");
  const refreshed = await grid(students[2], tomorrow);
  assert.equal(slotOf(refreshed, court.id, target.startMinute).state, "taken");
});

test("cancelling frees the slot again, keeps the record and cannot be repeated", async () => {
  const held = await book(students[4], room, firstOpenDay(), 660);
  assert.equal(held.status, 201, JSON.stringify(held.data));
  const bookingId = held.data.booking.id;

  const cancelled = await request(students[4], `/bookings/${bookingId}/cancel`, "POST");
  assert.equal(cancelled.status, 200, JSON.stringify(cancelled.data));
  assert.equal(cancelled.data.booking.status, "cancelled");
  assert.equal(cancelled.data.booking.canCancel, false);

  const seen = await grid(students[4], firstOpenDay());
  assert.equal(slotOf(seen, room.id, 660).state, "free", "the slot is open to everyone again");
  const mine = (await request(students[4], "/bookings")).data;
  assert.equal(mine.past.filter((booking) => booking.id === bookingId).length, 1, "the cancellation stays in history");

  assert.equal((await request(students[4], `/bookings/${bookingId}/cancel`, "POST")).status, 409);
  assert.equal((await request(students[5], `/bookings/${bookingId}/cancel`, "POST")).status, 404);
  assert.equal((await request(students[5], `/bookings/${new mongoose.Types.ObjectId()}/cancel`, "POST")).status, 404);
});

test("the grid and the reservation list agree after booking, racing and cancelling", async () => {
  await assertAgreement(students[0], court, tomorrow);
  await assertAgreement(students[1], court, tomorrow);
  await assertAgreement(students[3], court, tomorrow);
  await assertAgreement(students[4], room, firstOpenDay());

  const before = await grid(students[5], tomorrow);
  const space = before.spaces.find((item) => String(item.id) === String(court.id));
  const free = space.slots.find((slot) => slot.state === "free");
  const booked = await book(students[5], court, tomorrow, free.startMinute);
  assert.equal(booked.status, 201, JSON.stringify(booked.data));
  const after = await assertAgreement(students[5], court, tomorrow);
  const spaceAfter = after.spaces.find((item) => String(item.id) === String(court.id));
  assert.equal(spaceAfter.freeCount, space.freeCount - 1, "one fewer free slot after booking");
  assert.equal(slotOf(after, court.id, free.startMinute).state, "yours");
});

test("only enrolled students reach the booking endpoints", async () => {
  assert.equal((await request(null)).status, 401);
  assert.equal((await request(coordinator)).status, 403);
  assert.equal((await book(coordinator, court, tomorrow, 600)).status, 403);
  assert.equal((await request(inactiveStudent)).status, 403);
  assert.equal((await book(inactiveStudent, court, tomorrow, 600)).status, 403);
  assert.equal((await request(students[0], "?date=not-a-day")).status, 400);
  assert.equal((await request(students[0], `?date=${shift(today, -3)}`)).status, 400);
});
