import assert from "node:assert/strict";
import test, { before, after } from "node:test";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import app from "../app.js";
import { AcademicTerm, Course, CourseOffering } from "../models/catalogue.js";
import { StudentProfile, User } from "../models/identity.js";
import { generateToken } from "../middleware/auth.middleware.js";

let database, server, base, student, ta, admin;
before(async () => {
  database = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(database.getUri());
  [student, ta, admin] = await User.create([
    { fullName: "Student", email: "student@student.guc.edu.eg", role: "normalStudent", passwordHash: "test" },
    { fullName: "Teaching Assistant", email: "ta@guc.edu.eg", role: "teachingAssistant", passwordHash: "test" },
    { fullName: "Admin", email: "admin@guc.edu.eg", role: "administrator", passwordHash: "test" },
  ]);
  await StudentProfile.create({ user: student._id, studentId: "98-56101", studentType: "normal", currentSemester: 5, gpa: 2.5, academicStanding: "goodAcademicStanding" });
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}/api`;
});
after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await mongoose.disconnect();
  if (database) await database.stop();
});

async function call(path, { method = "GET", body, actor } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (actor) headers.Authorization = `Bearer ${generateToken(actor)}`;
  const response = await fetch(base + path, { method, headers, body: JSON.stringify(body) });
  return { status: response.status, body: await response.json() };
}
const endpoint = "/space-reservations";
const availability = (actor, space, date) => call(endpoint + "/availability?" + new URLSearchParams({ space, date }), { actor });
const book = (actor, space, startsAt) => call(endpoint, { method: "POST", body: { space, startsAt }, actor });
const tomorrow = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Africa/Cairo" }).format(new Date(Date.now() + 86_400_000));

test("authenticated common slots serialize competing bookings and cancellation is owner-only", async () => {
  assert.equal((await call(endpoint)).status, 401);
  const space = "court-1006852334";
  const date = tomorrow();
  const result = await availability(student, space, date);
  assert.equal(result.body.space.name, "Football Court");
  assert.equal(result.body.space.canBook, true);
  const [slot] = result.body.slots;
  assert.equal(slot.status, "available");
  assert.equal(new Intl.DateTimeFormat("en-GB", { hour: "2-digit", timeZone: "Africa/Cairo" }).format(new Date(slot.startsAt)), "09");
  const competing = await Promise.all([book(student, space, slot.startsAt), book(ta, space, slot.startsAt)]);
  assert.deepEqual(competing.map(({ status }) => status).sort(), [201, 409]);
  const winner = competing[0].status === 201 ? student : ta;
  const outsider = winner === student ? ta : student;
  const { reservation } = competing.find(({ status }) => status === 201).body;
  const ownPath = endpoint + "/" + reservation.id;
  assert.equal((await availability(student, space, date)).body.slots[0].status, "booked");
  assert.equal((await call(ownPath, { method: "DELETE", actor: outsider })).status, 404);
  assert.equal((await call(endpoint + "/mine", { actor: outsider })).body.reservations.length, 0);
  assert.equal((await book(winner, "b-area-study-room", slot.startsAt)).status, 409);
  assert.equal((await call(ownPath, { method: "DELETE", actor: winner })).body.reservation.status, "cancelled");
  assert.equal((await availability(student, space, date)).body.slots[0].status, "available");
  assert.equal((await book(admin, "b-area-study-room", slot.startsAt)).status, 201);
  assert.equal((await availability(student, space, "2027-02-30")).status, 400);
});

test("published teaching blocks overlap, including concurrent publication and teaching-date edits", async () => {
  const date = tomorrow();
  const start = new Date(date);
  const previous = new Date(+start - 86_400_000);
  const after = new Date(+start + 86_400_000);
  const weekday = new Intl.DateTimeFormat("en-GB", { weekday: "long", timeZone: "UTC" }).format(start);
  const dates = {
    termStart: previous, termEnd: after, teachingStart: start, teachingEnd: after,
    registrationStart: previous, registrationEnd: start, advisingDeadline: start, wholeScheduleSwapDeadline: start,
  };
  const term = await AcademicTerm.create({ code: "ROOMS", academicYear: "2042/2043", season: "winter", ...dates, isActive: false });
  const next = await AcademicTerm.create({ code: "ROOMS-NEXT", academicYear: "2043/2044", season: "winter", ...dates, teachingStart: after, isActive: false });
  const courses = await Course.create(["ROOM101", "ROOM102", "ROOM103"].map((code) => ({ code, name: code, creditHours: 4, courseType: "core" })));
  const offering = (course, termId, isPublished, startMinute, endMinute) => ({
    course, term: termId, isPublished, instructors: [{ fullName: "Instructor" }],
    eligibleGroups: [{ major: "CS", semester: 4 }],
    slots: [{ componentType: "tutorial", groupNumber: "1", day: weekday, startMinute, endMinute, room: "B2.201", capacity: 25 }],
  });
  const first = await CourseOffering.create(offering(courses[0]._id, term._id, true, 550, 610));
  const room = "room-b2.201";
  assert.equal((await availability(student, room, date)).status, 404);
  const { slots } = (await availability(ta, room, date)).body;
  assert.deepEqual(slots.slice(0, 3).map(({ status }) => status), ["class", "class", "available"]);
  assert.equal((await book(student, room, slots[2].startsAt)).status, 403);
  assert.equal((await book(ta, room, slots[1].startsAt)).status, 409);
  assert.equal((await book(ta, room, slots[2].startsAt)).status, 201);
  const edited = await call(`/catalogue/offerings/${first._id}/slots/${first.slots[0]._id}`, {
    actor: admin, method: "PUT", body: { endMinute: 690 },
  });
  assert.equal(edited.status, 409);
  assert.match(edited.body.message, /already has a reservation/);
  const draft = await CourseOffering.create(offering(courses[2]._id, term._id, false, 670, 710));
  const publish = await call(`/catalogue/offerings/${draft._id}/publish`, { actor: admin, method: "PATCH", body: { isPublished: true } });
  assert.equal(publish.status, 409);
  assert.match(publish.body.message, /already has a reservation/);
  await CourseOffering.create(offering(courses[1]._id, next._id, true, 670, 710));
  const termChange = await call(`/academic-terms/academicTerm/${next._id}`, {
    actor: admin, method: "PUT", body: { teachingStart: start.toISOString() },
  });
  assert.equal(termChange.status, 409);
  assert.match(termChange.body.message, /already has a reservation/);
  assert.equal((await availability(ta, room, date)).body.slots[2].status, "booked");

  // First write wins between a reservation and publishing a class on its time.
  draft.slots[0].startMinute = 730;
  draft.slots[0].endMinute = 750;
  await draft.save();
  const [reservationResult, publishResult] = await Promise.all([
    book(ta, room, slots[3].startsAt),
    call(`/catalogue/offerings/${draft._id}/publish`, { actor: admin, method: "PATCH", body: { isPublished: true } }),
  ]);
  assert.ok((reservationResult.status === 201 && publishResult.status === 409)
    || (reservationResult.status === 409 && publishResult.status === 200), JSON.stringify({ reservationResult, publishResult }));
  assert.equal((await availability(ta, room, date)).body.slots[3].status, reservationResult.status === 201 ? "booked" : "class");
});

test("Ada, map availability and the Portal grid share the same mapped court bookings", async () => {
  const date = tomorrow();
  const slug = "court-1006852334";
  const { body: grid } = await call("/spaces?" + new URLSearchParams({ date }), { actor: ta });
  const court = grid.spaces.find((space) => space.slug === slug);
  assert.equal(court.name, "Football Court");

  const { slots } = (await availability(student, slug, date)).body;
  const booking = await call(`/spaces/${court.id}/bookings`, {
    method: "POST", body: { date, startMinute: court.slots[0].startMinute }, actor: ta,
  });
  assert.equal(booking.status, 201);
  assert.equal((await availability(student, slug, date)).body.slots[0].status, "booked");
  const { reservations } = (await call(endpoint + "/mine", { actor: ta })).body;
  assert.ok(reservations.some((entry) => entry.id === booking.body.booking.id));
  assert.equal((await book(student, slug, slots[0].startsAt)).status, 409);

  const adaBooking = await book(student, slug, slots[1].startsAt);
  assert.equal(adaBooking.status, 201);
  const { body: updatedGrid } = await call("/spaces?" + new URLSearchParams({ date }), { actor: ta });
  const updatedCourt = updatedGrid.spaces.find((space) => space.slug === slug);
  assert.deepEqual(updatedCourt.slots.slice(0, 2).map((slot) => slot.state), ["yours", "taken"]);
});
