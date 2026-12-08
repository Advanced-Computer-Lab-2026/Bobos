import assert from "node:assert/strict";
import test, { before, after, beforeEach } from "node:test";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import app from "../app.js";
import { generateToken } from "../middleware/auth.middleware.js";
import { createSmartSwapFixture } from "../seed/smart-swap-fixture.js";
import { reconcileSmartSwaps } from "./scheduling.controller.js";
import { startSmartSwapWorker } from "../services/smart-swap-worker.js";
import { AcademicTerm, CourseOffering } from "../models/catalogue.js";
import { ScheduleTemplate, StudentSchedule } from "../models/academics.js";
import { StudentProfile, User } from "../models/identity.js";
import { WholeScheduleSwapRequest } from "../models/requests.js";
import { Notification } from "../models/communications.js";

let database, server, base, fixture;
before(async () => {
  database = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(database.getUri());
  await Promise.all([WholeScheduleSwapRequest.init(), Notification.init()]);
  server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}/api/swaps`;
});
after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  await mongoose.disconnect();
  if (database) await database.stop();
});
async function reset(options) {
  for (const collection of Object.values(mongoose.connection.collections)) await collection.deleteMany({});
  fixture = await createSmartSwapFixture(options);
}
beforeEach(() => reset());
async function call(index, path, body, method = "POST") {
  const user = index === "staff" ? fixture.actor : fixture.participants[index].user;
  const response = await fetch(base + path, { method, headers: { Authorization: `Bearer ${generateToken(user)}`, "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: response.status, body: await response.json() };
}
const submit = (index, groups, smartSwitch = true) => call(index, "/requests", { desiredGroups: groups.map(String), smartSwitch });
async function queued(index, desiredGroups, extra = {}) {
  const p = fixture.participants[index];
  return WholeScheduleSwapRequest.create({ student: p.student._id, term: fixture.term._id, currentSchedule: p.schedule._id,
    currentGroup: p.group, desiredGroups: desiredGroups.map(String), courseCodesSnapshot: fixture.courses.map(c => c.code),
    smartSwitch: true, expiresAt: fixture.term.wholeScheduleSwapDeadline, ...extra });
}
async function occupancy() {
  const counts = {};
  for (const s of await StudentSchedule.find({ seatsReserved: true }).lean()) for (const c of s.courses) for (const slot of c.slots) {
    const key = String(slot.slotGroupId); counts[key] = (counts[key] || 0) + 1;
  }
  return counts;
}
async function assertGroups(expected) {
  for (const [index, group] of Object.entries(expected)) {
    const p = fixture.participants[index];
    const profile = await StudentProfile.findById(p.student._id);
    const schedule = await StudentSchedule.findById(p.schedule._id).populate("template");
    assert.equal(profile.studyGroup, String(group));
    assert.equal(schedule.template.studyGroup, String(group));
  }
}

test("unmatched requests wait durably and can be withdrawn", async () => {
  const seats = await occupancy();
  const submitted = await submit(0, [2]);
  assert.equal(submitted.status, 201);
  assert.equal(submitted.body.request.status, "open");
  assert.equal(await reconcileSmartSwaps(fixture.term._id), 0);
  await assertGroups({ 0: 1 });
  assert.deepEqual(await occupancy(), seats);
  const history = await call(0, "/requests/me", undefined, "GET");
  assert.equal(history.body.requests[0].smartSwitch, true);
  assert.equal((await call(1, `/requests/${submitted.body.request._id}/withdraw`)).status, 409);
  assert.equal((await call(0, `/requests/${submitted.body.request._id}/withdraw`)).status, 200);
  await submit(1, [1]);
  assert.equal(await WholeScheduleSwapRequest.countDocuments({ status: "completed" }), 0);
});

test("a new request immediately completes a consenting direct exchange at full capacity", async () => {
  const seats = await occupancy();
  assert.equal((await submit(0, [2])).body.request.status, "open");
  const result = await submit(1, [1]);
  assert.equal(result.status, 201);
  assert.equal(result.body.request.status, "completed");
  assert.equal(result.body.request.chainLength, 2);
  await assertGroups({ 0: 2, 1: 1 });
  assert.deepEqual(await occupancy(), seats);
  assert.equal(await Notification.countDocuments({ type: "scheduleSwapCompleted" }), 2);
});

test("three-way chains preserve course metadata, exact slot occupancy and private history", async () => {
  const p = fixture.participants[0];
  await StudentSchedule.updateOne({ _id: p.schedule._id }, { $set: { "courses.0.isMandatory": true, "courses.0.creditHoursSnapshot": 5 } });
  const seats = await occupancy();
  await submit(0, [2]); await submit(1, [3]);
  const response = await submit(2, [1]);
  assert.equal(response.body.request.status, "completed");
  assert.equal(response.body.request.chainLength, 3);
  await assertGroups({ 0: 2, 1: 3, 2: 1, 3: 4 });
  const schedule = await StudentSchedule.findById(p.schedule._id);
  assert.equal(schedule.courses[0].isMandatory, true);
  assert.equal(schedule.courses[0].creditHoursSnapshot, 5);
  assert.equal(schedule.version, 2);
  assert.deepEqual(await occupancy(), seats);
  const history = await call(0, "/requests/me", undefined, "GET");
  assert.equal(history.body.requests.length, 1);
  assert.equal(history.body.requests[0].toGroup, "2");
  assert.equal(history.body.requests[0].chainLength, 3);
  assert.equal(history.body.requests[0].student, undefined);
});

test("students can switch again in a later round", async () => {
  await submit(0, [2]); await submit(1, [1]);
  await submit(0, [3]); await submit(2, [2]);
  await assertGroups({ 0: 3, 1: 1, 2: 2 });
  assert.equal(await WholeScheduleSwapRequest.countDocuments({ student: fixture.participants[0].student._id, status: "completed" }), 2);
});

test("first-time students get priority over earlier repeat requests for the same exchange", async () => {
  await reset({ groupCount: 2, studentsPerGroup: 2 });
  await queued(0, [2], { status: "completed", completedFromGroup: "2", completedAt: new Date() });
  const repeat = await queued(0, [2], { createdAt: new Date(Date.now() - 60000) });
  const first = await queued(1, [2]);
  await queued(2, [1]);
  assert.equal(await reconcileSmartSwaps(fixture.term._id), 2);
  assert.equal((await WholeScheduleSwapRequest.findById(first._id)).status, "completed");
  assert.equal((await WholeScheduleSwapRequest.findById(repeat._id)).status, "open");
  await assertGroups({ 0: 1, 1: 2, 2: 1 });
  await queued(3, [1]);
  assert.equal(await reconcileSmartSwaps(fixture.term._id), 2);
  await assertGroups({ 0: 2, 3: 1 });
});

test("manual requests never authorize automatic chain matching", async () => {
  await submit(0, [2], false); await submit(1, [1]);
  assert.equal(await reconcileSmartSwaps(fixture.term._id), 0);
  await assertGroups({ 0: 1, 1: 2 });
});

test("matching a different term does not overwrite the active profile group", async () => {
  await AcademicTerm.updateOne({ _id: fixture.term._id }, { isActive: false });
  await queued(0, [2]); await queued(1, [1]);
  assert.equal(await reconcileSmartSwaps(fixture.term._id), 2);
  assert.equal((await StudentProfile.findById(fixture.participants[0].student._id)).studyGroup, "1");
  const schedule = await StudentSchedule.findById(fixture.participants[0].schedule._id).populate("template");
  assert.equal(schedule.template.studyGroup, "2");
});

for (const [name, corrupt] of [
  ["unpublished template", async () => ScheduleTemplate.updateOne({ _id: fixture.templates[1]._id }, { isPublished: false })],
  ["unpublished offering", async () => CourseOffering.updateOne({ _id: fixture.offerings[0]._id }, { isPublished: false })],
  ["stale group", async () => WholeScheduleSwapRequest.updateOne({ student: fixture.participants[1].student._id }, { currentGroup: "4" })],
  ["missing reserved seats", async () => StudentSchedule.updateOne({ _id: fixture.participants[1].schedule._id }, { seatsReserved: false })],
  ["unprocessed schedule", async () => StudentSchedule.updateOne({ _id: fixture.participants[1].schedule._id }, { status: "draft" })],
  ["changed subjects", async () => WholeScheduleSwapRequest.updateOne({ student: fixture.participants[1].student._id }, { courseCodesSnapshot: ["OTHER"] })],
  ["different major", async () => StudentProfile.updateOne({ _id: fixture.participants[1].student._id }, { major: "DMET" })],
  ["different semester", async () => StudentProfile.updateOne({ _id: fixture.participants[1].student._id }, { currentSemester: 6 })],
  ["inactive account", async () => User.updateOne({ _id: fixture.participants[1].user._id }, { isActive: false })],
  ["inactive enrollment", async () => StudentProfile.updateOne({ _id: fixture.participants[1].student._id }, { enrollmentStatus: "inactive" })],
  ["expired request", async () => WholeScheduleSwapRequest.updateOne({ student: fixture.participants[1].student._id }, { expiresAt: new Date(0) })],
  ["withdrawn consent", async () => WholeScheduleSwapRequest.updateOne({ student: fixture.participants[1].student._id }, { status: "withdrawn" })],
  ["changed template slots", async () => ScheduleTemplate.updateOne({ _id: fixture.templates[1]._id }, { "courses.0.slots.0.slotGroupId": fixture.offerings[0].slots[2]._id })],
]) test(`matching rejects ${name} without moving any student`, async () => {
  await queued(0, [2]); await queued(1, [1]);
  await corrupt();
  const seats = await occupancy();
  assert.equal(await reconcileSmartSwaps(fixture.term._id), 0);
  await assertGroups({ 0: 1, 1: 2 });
  assert.deepEqual(await occupancy(), seats);
});

test("deadline changes prevent matching and new submissions", async () => {
  await queued(0, [2]); await queued(1, [1]);
  await AcademicTerm.updateOne({ _id: fixture.term._id }, { wholeScheduleSwapDeadline: new Date(0) });
  assert.equal(await reconcileSmartSwaps(fixture.term._id), 0);
  assert.equal((await submit(2, [1])).status, 409);
  const history = await call(0, "/requests/me", undefined, "GET");
  assert.equal(history.body.requests[0].status, "expired");
  assert.equal(await WholeScheduleSwapRequest.countDocuments({ status: "expired" }), 2);
  await AcademicTerm.updateOne({ _id: fixture.term._id }, { wholeScheduleSwapDeadline: fixture.term.wholeScheduleSwapDeadline });
  assert.equal(await reconcileSmartSwaps(fixture.term._id), 0, "extending the deadline cannot revive expired consent");
  await assertGroups({ 0: 1, 1: 2 });
});

test("validates role, selected groups, and smart-switch consent", async () => {
  assert.equal((await call("staff", "/requests", { desiredGroups: ["2"], smartSwitch: true })).status, 403);
  assert.equal((await submit(0, [1])).status, 409);
  assert.equal((await submit(0, [999])).status, 409);
  assert.equal((await submit(0, [])).status, 400);
  assert.equal((await submit(0, [2], "yes")).status, 400);
  assert.equal(await WholeScheduleSwapRequest.countDocuments(), 0);
});

test("concurrent duplicate submissions create exactly one open request", async () => {
  const responses = await Promise.all(Array.from({ length: 8 }, () => submit(0, [2])));
  assert.equal(responses.filter(r => r.status === 201).length, 1);
  assert.ok(responses.every(r => [201, 409].includes(r.status)));
  assert.equal(await WholeScheduleSwapRequest.countDocuments({ status: "open" }), 1);
});

test("simultaneous arrivals find the chain without lost wakeups", async () => {
  const responses = await Promise.all([submit(0, [2]), submit(1, [3]), submit(2, [1])]);
  assert.ok(responses.every(r => r.status === 201), JSON.stringify(responses));
  assert.equal(await WholeScheduleSwapRequest.countDocuments({ status: "completed" }), 3);
  await assertGroups({ 0: 2, 1: 3, 2: 1 });
});

test("eight concurrent workers complete each student once", async () => {
  await queued(0, [2]); await queued(1, [3]); await queued(2, [1]);
  const results = await Promise.all(Array.from({ length: 8 }, () => reconcileSmartSwaps(fixture.term._id)));
  assert.equal(results.reduce((a, b) => a + b, 0), 3);
  assert.equal(await Notification.countDocuments({ type: "scheduleSwapCompleted" }), 3);
  assert.equal(await StudentSchedule.countDocuments({ version: 2 }), 3);
});

test("withdrawal racing matching either cancels first or completes the entire chain", async () => {
  const own = await queued(0, [2]); await queued(1, [1]);
  const seats = await occupancy();
  const [withdrawn] = await Promise.all([call(0, `/requests/${own._id}/withdraw`), reconcileSmartSwaps(fixture.term._id)]);
  assert.ok([200, 409].includes(withdrawn.status));
  const request = await WholeScheduleSwapRequest.findById(own._id);
  if (request.status === "withdrawn") await assertGroups({ 0: 1, 1: 2 });
  else { assert.equal(request.status, "completed"); await assertGroups({ 0: 2, 1: 1 }); }
  assert.deepEqual(await occupancy(), seats);
});

test("failure during notification delivery rolls back every schedule and request", async () => {
  await queued(0, [2]); await queued(1, [3]); await queued(2, [1]);
  const original = Notification.insertMany;
  Notification.insertMany = async () => { throw new Error("Injected delivery failure"); };
  try { await assert.rejects(reconcileSmartSwaps(fixture.term._id), /Injected delivery failure/); }
  finally { Notification.insertMany = original; }
  await assertGroups({ 0: 1, 1: 2, 2: 3 });
  assert.equal(await WholeScheduleSwapRequest.countDocuments({ status: "open" }), 3);
  assert.equal(await StudentSchedule.countDocuments({ version: 2 }), 0);
  assert.equal(await reconcileSmartSwaps(fixture.term._id), 3);
});

test("the background worker recovers queued chains after a restart", async () => {
  await queued(0, [2]); await queued(1, [1]);
  const stop = startSmartSwapWorker({ intervalMs: 20 });
  try {
    const deadline = Date.now() + 5000;
    while (await WholeScheduleSwapRequest.countDocuments({ status: "completed" }) < 2) {
      assert.ok(Date.now() < deadline, "background matching timed out");
      await new Promise(resolve => setTimeout(resolve, 25));
    }
  } finally { await stop(); }
  await assertGroups({ 0: 2, 1: 1 });
});

test("stress: 1,200 students in full groups and competing workers preserve capacity", async () => {
  await reset({ groupCount: 12, studentsPerGroup: 100 });
  const seats = await occupancy();
  await WholeScheduleSwapRequest.insertMany(fixture.participants.map(p => ({
    student: p.student._id, term: fixture.term._id, currentSchedule: p.schedule._id,
    currentGroup: p.group, desiredGroups: [String((Number(p.group) % 12) + 1)], smartSwitch: true,
    courseCodesSnapshot: fixture.courses.map(c => c.code), expiresAt: fixture.term.wholeScheduleSwapDeadline,
  })));
  const results = await Promise.all(Array.from({ length: 4 }, () => reconcileSmartSwaps(fixture.term._id)));
  assert.equal(results.reduce((a, b) => a + b, 0), 1200);
  assert.equal(await WholeScheduleSwapRequest.countDocuments({ status: "completed", chainLength: 12 }), 1200);
  assert.equal(await StudentSchedule.countDocuments({ version: 2 }), 1200);
  assert.deepEqual(await occupancy(), seats);
  for (const offering of await CourseOffering.find()) for (const slot of offering.slots) {
    assert.equal(seats[String(slot._id)], slot.assignedStudentCount);
    assert.equal(slot.assignedStudentCount, slot.capacity);
  }
});
