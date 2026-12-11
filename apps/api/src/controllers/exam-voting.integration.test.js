import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import app from "../app.js";
import { AcademicTerm, Course, CourseOffering, StudentProfile, StudentSchedule, User } from "../models/index.js";
import { ExamDateBallot, ExamDatePoll } from "../models/exam-voting.js";
import { generateToken } from "../middleware/auth.middleware.js";

const voterCount = process.env.EXAM_VOTING_STRESS === "1" ? 256 : 32;
const cairoDate = new Intl.DateTimeFormat("en-CA", { dateStyle: "short", timeZone: "Africa/Cairo" });
const day = offset => cairoDate.format(new Date(Date.now() + offset * 86_400_000));
const dates = [day(3), day(4), day(5)];
let database;
let server;
let endpoint;
let staff;
let advisor;
let voters;
let offering;
let otherOffering;

before(async () => {
  database = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(database.getUri());
  await Promise.all([ExamDatePoll.init(), ExamDateBallot.init()]);
  server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  endpoint = `http://127.0.0.1:${server.address().port}/api/exam-voting`;

  [staff, advisor, ...voters] = await User.insertMany([
    { role: "coordinator", email: "voting.coordinator@guc.edu.eg" },
    { role: "advisor", email: "voting.advisor@guc.edu.eg" },
    ...Array.from({ length: voterCount + 3 }, (_, i) => ({
      role: i % 2 ? "advisingStudent" : "normalStudent",
      email: `voter${i}@student.guc.edu.eg`,
    })),
  ].map((user, i) => ({ ...user, fullName: `Poll test ${i}`, passwordHash: "unused-test-hash" })));
  const termDates = Object.fromEntries([
    "termStart", "termEnd", "teachingStart", "teachingEnd", "registrationStart",
    "registrationEnd", "advisingDeadline", "wholeScheduleSwapDeadline",
  ].map(key => [key, day(0)]));
  const term = await AcademicTerm.create({ code: "EXAM", academicYear: "2098/2099", season: "winter", isActive: true, ...termDates });
  const courses = await Course.insertMany(["EXM001", "EXM002"].map(code => ({
    code, name: code, creditHours: 3, courseType: "core",
  })));
  [offering, otherOffering] = await CourseOffering.insertMany(courses.map(course => ({
    course: course._id,
    term: term._id,
    isPublished: true,
    instructors: [{ fullName: "Test Instructor" }],
    eligibleGroups: [{ major: "CS", semester: 5 }],
    slots: [{ componentType: "lecture", groupNumber: "1", day: "Sunday", startMinute: 540, endMinute: 630, room: "R1", capacity: 100 }],
  })));
  const profiles = await StudentProfile.insertMany(voters.map((user, i) => ({
    user: user._id,
    studentId: `99-${10000 + i}`,
    studentType: i % 2 ? "advising" : "normal",
    advisingReason: i % 2 ? "failedCourses" : undefined,
    currentSemester: 5,
    gpa: 2,
    academicStanding: "goodAcademicStanding",
    enrollmentStatus: i === voterCount + 2 ? "inactive" : "active",
  })));
  await StudentSchedule.insertMany(profiles.map((profile, i) => {
    const registered = i === voterCount ? otherOffering : offering;
    return {
      student: profile._id, term: term._id, scheduleType: profile.studentType, createdBy: staff._id,
      status: i === voterCount + 1 ? "draft" : "processed",
      courses: [{ course: registered.course, courseOffering: registered._id, creditHoursSnapshot: 3 }],
    };
  }));
});

after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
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

const pollInput = (kind, overrides = {}) => ({ offering: offering.id, kind, closesOn: day(1), dates, ...overrides });
async function openPoll(kind, overrides) {
  const result = await request(staff, "", "POST", pollInput(kind, overrides));
  assert.equal(result.status, 201, JSON.stringify(result.data));
  return result.data.id;
}

test("midterm and final polls enforce roles, eligibility, valid dates and one poll per exam", async () => {
  assert.equal((await request(null)).status, 401);
  assert.equal((await request(advisor)).status, 403);
  assert.equal((await request(voters[0], "", "POST", pollInput("midterm"))).status, 403);
  for (const invalid of [
    { closesOn: day(-1) }, { dates: [dates[0], dates[0]] },
    { dates: ["2099-02-29", dates[0]] }, { dates: [day(1), dates[1]] },
  ]) assert.equal((await request(staff, "", "POST", pollInput("midterm", invalid))).status, 400);

  const created = await Promise.all(Array.from({ length: 10 }, () => request(staff, "", "POST", pollInput("midterm"))));
  assert.equal(created.filter(result => result.status === 201).length, 1);
  assert.equal(created.filter(result => result.status === 409).length, 9);
  const midterm = created.find(result => result.status === 201).data.id;
  await openPoll("final");

  const raw = await request(voters[0]);
  assert.deepEqual(raw.data.polls.map(poll => poll.kind).sort(), ["final", "midterm"]);
  assert.ok(raw.data.polls.every(poll => poll.options.every(option => !Object.hasOwn(option, "votes"))));
  for (const user of voters.slice(voterCount)) {
    assert.deepEqual((await request(user)).data.polls, []);
    assert.equal((await request(user, `/${midterm}/vote`, "PUT", { date: dates[0] })).status, 404);
  }
  assert.equal((await request(staff, `/${midterm}/vote`, "PUT", { date: dates[0] })).status, 403);
  assert.equal((await request(voters[0], `/${midterm}/vote`, "PUT", { date: day(10) })).status, 400);
  assert.equal((await request(staff, `/${midterm}/resolve`, "POST", { date: dates[0] })).status, 409);
});

test("parallel votes count once per student and a tied winner can be published only once", async () => {
  const final = await ExamDatePoll.findOne({ kind: "final" });
  const votePath = `/${final.id}/vote`;
  const resolvePath = `/${final.id}/resolve`;
  const tasks = [
    ...voters.slice(0, voterCount - 1).map((user, i) => () => request(user, votePath, "PUT", { date: dates[i % 2] })),
    ...Array.from({ length: 20 }, () => () => request(voters[0], votePath, "PUT", { date: dates[0] })),
  ];
  const choices = [];
  // Exercise 256 voters in overlapping waves without exhausting local sockets.
  for (let start = 0; start < tasks.length; start += 32) {
    choices.push(...await Promise.all(tasks.slice(start, start + 32).map(run => run())));
  }
  assert.ok(choices.every(result => result.status === 200), JSON.stringify(choices.filter(result => result.status !== 200)));
  const competing = await Promise.all(dates.slice(0, 2).map(date =>
    request(voters[voterCount - 1], votePath, "PUT", { date })));
  assert.deepEqual(competing.map(result => result.status).sort(), [200, 409]);
  assert.equal(await ExamDateBallot.countDocuments({ poll: final._id }), voterCount);
  const counted = await ExamDatePoll.findById(final.id).lean();
  assert.equal(counted.options.reduce((sum, option) => sum + option.votes, 0), voterCount);

  const open = await openPoll("final", { offering: otherOffering.id });
  await ExamDatePoll.updateOne({ _id: open }, { $set: { closesOn: day(-1) } });
  assert.equal((await request(voters[voterCount], `/${open}/vote`, "PUT", { date: dates[0] })).status, 409);
  assert.equal((await request(staff, `/${open}/resolve`, "POST", { date: dates[0] })).status, 409);

  const midterm = await ExamDatePoll.findOne({ kind: "midterm" });
  await Promise.all(voters.slice(0, 2).map(async (user, i) => {
    assert.equal((await request(user, `/${midterm.id}/vote`, "PUT", { date: dates[i] })).status, 200);
  }));
  await ExamDatePoll.updateOne({ _id: midterm._id }, { $set: { closesOn: day(-1) } });
  const midtermResolve = `/${midterm.id}/resolve`;
  assert.equal((await request(staff, midtermResolve, "POST", { date: dates[2] })).status, 400);
  assert.equal((await request(voters[0], midtermResolve, "POST", { date: dates[0] })).status, 403);
  const results = await Promise.all(dates.slice(0, 2).map(date => request(staff, midtermResolve, "POST", { date })));
  assert.deepEqual(results.map(result => result.status).sort(), [200, 409]);
  const listed = (await request(voters[0])).data.polls.find(poll => poll.id === midterm.id);
  assert.equal(listed.status, "published");
  assert.ok(dates.slice(0, 2).includes(listed.resultDate));
  assert.equal(listed.ownVote, dates[0]);
  assert.ok(listed.options.every(option => !Object.hasOwn(option, "votes")));
  assert.equal((await request(staff, resolvePath, "POST", { reason: "Testing rescheduling" })).status, 200);
  await openPoll("final");
});
