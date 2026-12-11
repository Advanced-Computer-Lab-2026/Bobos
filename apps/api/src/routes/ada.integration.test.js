import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import express from "express";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import app from "../app.js";
import { generateToken } from "../middleware/auth.middleware.js";
import { AdaAction } from "../models/ada.js";
import { StudentProfile, User } from "../models/identity.js";

const formerEnv = { ADA_BASE_URL: process.env.ADA_BASE_URL, ADA_MODEL: process.env.ADA_MODEL };
let mongo, api, provider, base, student, other, advisor, ta, admin, scenario;
const space = "court-1006852334";
const tomorrow = new Intl.DateTimeFormat("sv-SE", { timeZone: "Africa/Cairo" }).format(new Date(Date.now() + 86_400_000));

const modelTool = (name, args, index = 0) => ({
  index, id: "call_" + index, type: "function", function: { name, arguments: JSON.stringify(args) },
});
function modelReply(res, delta, finish = "stop") {
  res.set("Content-Type", "text/event-stream");
  res.write("data: " + JSON.stringify({ choices: [{ delta, finish_reason: null }] }) + "\n\n");
  res.end("data: " + JSON.stringify({ choices: [{ delta: {}, finish_reason: finish }] }) + "\n\ndata: [DONE]\n\n");
}
function toolOutput(messages) {
  return JSON.parse(messages.at(-1).content);
}
async function listen(app) {
  const server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  return server;
}
before(async () => {
  mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(mongo.getUri());
  [student, other, advisor, ta, admin] = await User.create(
    ["normalStudent", "advisingStudent", "advisor", "teachingAssistant", "administrator"].map((role, index) => ({
      fullName: "Ada Fixture " + index, email: `ada${index}@${index < 2 ? "student." : ""}guc.edu.eg`, role, passwordHash: "test",
    })),
  );
  await StudentProfile.create({ user: student._id, studentId: "98-56102", studentType: "normal", currentSemester: 5, gpa: 2.5, academicStanding: "goodAcademicStanding" });
  const model = express();
  model.use(express.json());
  model.post("/v1/chat/completions", (req, res) => scenario(req.body, res));
  provider = await listen(model);
  process.env.ADA_BASE_URL = `http://127.0.0.1:${provider.address().port}/v1`;
  process.env.ADA_MODEL = "controlled-provider";
  api = await listen(app);
  base = `http://127.0.0.1:${api.address().port}/api`;
});
after(async () => {
  for (const server of [api, provider]) {
    if (server) {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
  }
  await mongoose.disconnect();
  await mongo?.stop();
  for (const [name, value] of Object.entries(formerEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

async function call(path, actor, body, method = body === undefined ? "GET" : "POST", signal) {
  return fetch(base + path, {
    method, signal,
    headers: { "Content-Type": "application/json", ...(actor ? { Authorization: `Bearer ${generateToken(actor)}` } : {}) },
    body: JSON.stringify(body),
  });
}
async function json(path, actor, body, method, expected = 200) {
  const response = await call(path, actor, body, method);
  assert.equal(response.status, expected, path);
  return response.json();
}
const start = actor => json("/ada/conversations", actor, {}, "POST", 201);
const conversationPath = id => "/ada/conversations/" + id;
const decide = (id, decision, actor = student) => json(`/ada/actions/${id}/${decision}`, actor, {}, "POST");
async function turn(id, actor, message) {
  const res = await call(conversationPath(id) + "/turns", actor, { message });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /^application\/x-ndjson\b/);
  return (await res.text()).trim().split("\n").map(JSON.parse);
}

test("study room navigation questions use Portal labels and leave booking to the user", async () => {
  const { _id: id } = await start(student);
  scenario = (_body, res) => res.status(500).end();
  const result = await turn(id, student, "Where can I reserve a study room? Answer in two brief paragraphs.");
  assert.deepEqual(result, [
    { type: "delta", text: "Open Space reservations under Campus in the Portal. Choose Rooms to show the study rooms.\n\nSelect a date and a free hour, then choose Reserve slot." },
    { type: "done", status: "done" },
  ]);
  const conversation = await json(conversationPath(id), student);
  assert.equal(conversation.messages.at(-1).content, result[0].text);
  assert.deepEqual(conversation.actions, []);

  const translatedRequest = "Where can I reserve a study room? Answer in French.";
  scenario = ({ messages }, res) => {
    assert.equal(messages.at(-1).content, translatedRequest);
    modelReply(res, { content: "Ouvrez la page de réservation des espaces." });
  };
  const translated = await turn(id, student, translatedRequest);
  assert.equal(translated.find(event => event.type === "delta").text, "Ouvrez la page de réservation des espaces.");
});

test("live availability, retained facts, pending dedupe, confirmation, and undo", async () => {
  const { _id: id } = await start(student);
  let startsAt, startsCairo;
  scenario = ({ messages, tools }, res) => {
    assert.ok(tools.some(tool => tool.function.name === "my_schedule"));
    assert.ok(!tools.some(tool => tool.function.name === "student_directory"));
    if (messages.at(-1).role === "user") {
      return modelReply(res, { tool_calls: [modelTool("reservation_availability", { space, date: tomorrow })] }, "tool_calls");
    }
    const { data } = toolOutput(messages);
    assert.equal(data.space.name, "Football Court");
    const first = data.slots.find(slot => slot.status === "available");
    startsAt = first.startsAt;
    startsCairo = first.startsCairo;
    const cairo = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Cairo", hour: "2-digit", minute: "2-digit" });
    assert.equal(first.startsCairo, cairo.format(new Date(startsAt)));
    modelReply(res, { content: "The Football Court has open times." });
  };
  const lookup = await turn(id, student, "Find open times tomorrow.");
  assert.equal(lookup.at(-1).status, "done");
  assert.equal(lookup.find(event => event.type === "receipt").receipt.outcome, "read");

  scenario = ({ messages }, res) => {
    if (messages.at(-1).role === "user") {
      const recent = JSON.parse(messages[0].content.split("\n").at(-1)).recentPortalResults;
      assert.equal(recent[0].data.slots.find(slot => slot.status === "available").startsAt, startsAt);
      return modelReply(res, { tool_calls: [modelTool("reserve_space", { space, date: tomorrow, startsCairo }),
        modelTool("reserve_space", { startsCairo, space, date: tomorrow }, 1)] }, "tool_calls");
    }
    assert.equal(toolOutput(messages).action.status, "pending");
    assert.equal(toolOutput(messages).action.id, JSON.parse(messages.at(-2).content).action.id);
    modelReply(res, { content: "The booking was completed." });
  };
  const proposal = await turn(id, student, "Book the first time.");
  assert.equal(proposal.filter(event => event.type === "delta").map(event => event.text).join(""),
    "Review the proposal in Activity and confirm it to make the change.");
  const receipts = proposal.filter(event => event.type === "receipt").map(event => event.receipt);
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0].action.preview.Space, "Football Court");
  assert.equal((await json("/space-reservations/mine", student)).reservations.length, 0);
  const action = receipts[0].action.id;
  assert.equal((await call(conversationPath(id), other)).status, 404);
  assert.equal((await call("/ada/actions/" + action + "/confirm", other, {})).status, 404);

  await Promise.all([decide(action, "confirm"), decide(action, "confirm")]);
  const [reservation] = (await json("/space-reservations/mine", student)).reservations;
  assert.equal(reservation.startsAt, startsAt);
  const snapshot = await json(conversationPath(id), student);
  assert.equal(snapshot.actions[0].status, "done");
  assert.equal(snapshot.actions[0].record.id, reservation.id);
  assert.equal(snapshot.portalResults, undefined);
  assert.equal((await decide(action, "undo")).status, "undone");
  assert.equal((await json("/space-reservations/mine", student)).reservations[0].status, "cancelled");

  const second = await turn(id, student, "Propose the same booking again.");
  const cancelled = second.find(event => event.type === "receipt").receipt.action.id;
  assert.equal((await decide(cancelled, "cancel")).status, "cancelled");
  assert.equal((await decide(cancelled, "confirm")).status, "cancelled");

  const third = await turn(id, student, "Prepare a new booking.");
  const expired = third.find(event => event.type === "receipt").receipt.action.id;
  await AdaAction.collection.updateOne({ _id: new mongoose.Types.ObjectId(expired) }, { $set: { createdAt: new Date(0) } });
  assert.equal((await decide(expired, "confirm")).status, "expired");
  assert.equal((await json("/space-reservations/mine", student)).reservations.length, 1);
});

test("tools reject cross-role operations and malformed streams leave the conversation reusable", async () => {
  assert.equal((await call("/ada/conversations")).status, 401);
  const { _id: id } = await start(other);
  scenario = ({ messages, tools }, res) => {
    assert.ok(!tools.some(tool => tool.function.name === "create_catalogue_course"));
    if (messages.at(-1).role === "user") {
      return modelReply(res, { tool_calls: [
        modelTool("student_directory", { search: "Ada Fixture" }),
        modelTool("my_reservations", { owner: String(student._id) }, 1),
        modelTool("create_catalogue_course", { code: "NO101", name: "Unauthorised Course", creditHours: 2, courseType: "core" }, 2),
      ] }, "tool_calls");
    }
    assert.match(toolOutput(messages).message, /unavailable for your role/);
    assert.match(JSON.parse(messages.at(-2).content).message, /exact identifiers/);
    assert.match(JSON.parse(messages.at(-3).content).message, /unavailable for your role/);
    modelReply(res, { content: "Your current permissions do not allow those requests." });
  };
  assert.equal((await turn(id, other, "Open other accounts.")).at(-1).status, "done");
  scenario = (_body, res) => {
    res.set("Content-Type", "text/event-stream").end('data: {"choices":[{"delta":{"content":"Partial"}}]}\n\n');
  };
  assert.equal((await turn(id, other, "Break the provider stream.")).at(-1).status, "interrupted");
  scenario = ({ messages }, res) => {
    assert.ok(!messages.some(message => message.content === "Partial"));
    modelReply(res, { content: "Recovered." });
  };
  assert.equal((await turn(id, other, "Try again.")).at(-1).status, "done");
});

test("advisor extra hours forwards the authenticated role and client stop aborts the provider", async () => {
  const { _id: id } = await start(advisor);
  scenario = ({ messages }, res) => {
    if (messages.at(-1).role === "user") return modelReply(res, { tool_calls: [modelTool("extra_hours_inbox", {})] }, "tool_calls");
    assert.equal(toolOutput(messages).outcome, "read");
    modelReply(res, { content: "Inbox checked." });
  };
  assert.equal((await turn(id, advisor, "Show my extra-hours requests.")).at(-1).status, "done");
  const { _id: taId } = await start(ta);
  let opened, closed;
  const pending = new Promise(resolve => { opened = resolve; });
  const aborted = new Promise(resolve => { closed = resolve; });
  scenario = (_body, res) => {
    res.set("Content-Type", "text/event-stream").flushHeaders();
    res.once("close", closed);
    opened();
  };
  const abort = new AbortController();
  const res = await call(conversationPath(taId) + "/turns", ta, { message: "Wait indefinitely." }, "POST", abort.signal);
  assert.equal(res.status, 200);
  await pending;
  abort.abort();
  await aborted;
  for (let attempt = 0; attempt < 40; attempt++) {
    const snapshot = await json(conversationPath(taId), ta);
    if (!snapshot.busy) {
      assert.equal(snapshot.messages.at(-1).status, "interrupted");
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.fail("The disconnected turn remained locked.");
});

test("administrator creates a bounded catalogue course after reviewing the exact values", async () => {
  const { _id: id } = await start(admin);
  const course = { code: "ADAFIX101", name: "Ada Test Course", creditHours: 3.5, courseType: "elective" };
  scenario = ({ messages, tools }, res) => {
    assert.ok(tools.some(tool => tool.function.name === "create_catalogue_course"));
    if (messages.at(-1).role === "user") {
      return modelReply(res, { tool_calls: [modelTool("create_catalogue_course", { ...course, creditHours: 100 }),
        modelTool("create_catalogue_course", course, 1)] }, "tool_calls");
    }
    assert.equal(toolOutput(messages).action.preview["Credit hours"], course.creditHours);
    assert.equal(JSON.parse(messages.at(-2).content).outcome, "error");
    modelReply(res, { content: "The course is ready to review." });
  };
  const result = await turn(id, admin, "Create Ada Test Course.");
  const proposal = result.find(event => event.receipt?.action).receipt.action;
  assert.equal(proposal.preview.Course, "ADAFIX101 · Ada Test Course");
  assert.ok(!(await json("/catalogue/courses", admin)).some(row => row.code === course.code));
  const confirmed = await decide(proposal.id, "confirm", admin);
  assert.equal(confirmed.status, "done");
  const stored = await json("/catalogue/courses/" + confirmed.record.id, student);
  assert.equal(stored.name, course.name);
  assert.equal(stored.creditHours, course.creditHours);
});
