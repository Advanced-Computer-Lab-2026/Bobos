import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { test, expect } from "@playwright/test";
import bcrypt from "bcryptjs";
import express from "express";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { SMTPServer } from "smtp-server";
import api from "../../apps/api/src/app.js";
import { FinancialReversalRequest, FinancialTransaction } from "../../apps/api/src/models/finance.js";
import { ScheduleTemplate, SchedulingPreference, StudentSchedule } from "../../apps/api/src/models/academics.js";
import { AcademicTerm, Course, CourseOffering } from "../../apps/api/src/models/catalogue.js";
import { Notification, ScheduleActivity } from "../../apps/api/src/models/communications.js";
import { StudentProfile, User } from "../../apps/api/src/models/identity.js";
import { ExtraHoursRequest, GraduationPlan, MandatoryCourseRemovalRequest } from "../../apps/api/src/models/requests.js";
import { ExamDateBallot, ExamDatePoll } from "../../apps/api/src/models/exam-voting.js";

let database, server, smtp, baseURL, regressionStudent;
const messages = [];
const email = "regression@student.guc.edu.eg";
const password = "RegressionOnly123!";
const nextPassword = "RegressionChanged456!";

test.beforeAll(async () => {
  database = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(database.getUri());
  const passwordHash = await bcrypt.hash(password, 4);
  const [student, administrator] = await User.create([
    { fullName: "Regression Student", role: "normalStudent", email, passwordHash },
    { fullName: "Regression Administrator", role: "administrator", email: "regression@guc.edu.eg", passwordHash },
  ]);
  regressionStudent = await StudentProfile.create({
    user: student._id, studentId: "28-90001", studentType: "normal", major: "CS",
    currentSemester: 5, gpa: 2, academicStanding: "goodAcademicStanding",
  });
  await Notification.create([
    { recipient: student._id, type: "scheduleProcessed", title: "Regression timetable", message: "Your schedule is available." },
    { recipient: student._id, type: "scheduleReopened", title: "Regression schedule review", message: "Review the latest changes." },
    { recipient: administrator._id, type: "scheduleProcessed", title: "Private administrator notice", message: "This belongs to a different user." },
  ]);
  smtp = new SMTPServer({
    authOptional: true,
    disabledCommands: ["AUTH", "STARTTLS"],
    disableReverseLookup: true,
    onData(stream, session, callback) {
      const chunks = [];
      stream.on("data", chunk => chunks.push(chunk));
      stream.on("end", () => {
        messages.push({ to: session.envelope.rcptTo[0].address, text: Buffer.concat(chunks).toString() });
        callback();
      });
    },
  });
  await new Promise((resolve, reject) => {
    smtp.once("error", reject);
    smtp.listen(0, "127.0.0.1", resolve);
  });
  Object.assign(process.env, {
    SMTP_HOST: "127.0.0.1",
    SMTP_PORT: String(smtp.server.address().port),
    SMTP_FROM: "regression@guc.edu.eg",
    SMTP_REQUIRE_TLS: "false",
    SMTP_SECURE: "false",
  });
  delete process.env.SMTP_USER;
  delete process.env.SMTP_PASS;
  const app = express();
  app.use(api);
  app.use(express.static(fileURLToPath(new URL("../../apps/web/dist", import.meta.url))));
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  baseURL = `http://127.0.0.1:${server.address().port}`;
});

test.afterAll(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  if (smtp) await new Promise(resolve => smtp.close(resolve));
  await mongoose.disconnect();
  if (database) await database.stop();
});

async function signIn(page, account, pass) {
  await page.getByLabel("University email").fill(account);
  await page.getByLabel("Password", { exact: true }).fill(pass);
  await page.getByRole("button", { name: /continue/i }).click();
}

async function mockAda(page, reply) {
  let turn;
  await page.route("**/api/ada/conversations", route => route.fulfill({
    json: route.request().method() === "POST" ? { _id: "assistant-test", mode: "confirm" } : { available: true, conversations: [] },
  }));
  await page.route("**/api/ada/conversations/assistant-test/turns", route => {
    turn = route.request().postDataJSON();
    return route.fulfill({
      contentType: "application/x-ndjson",
      body: [JSON.stringify({ type: "delta", text: reply }), JSON.stringify({ type: "done", status: "done" }), ""].join("\n"),
    });
  });
  return () => turn;
}

test("Ada opens above the campus map, gets the selected context and preserves the map", async ({ page }) => {
  const turn = await mockAda(page, "The Library is in C1.");
  await page.setViewportSize({width:390, height:844});
  await page.goto(baseURL + "/?page=campus-map");
  await signIn(page, email, password);
  const search = page.getByRole("searchbox", {name:"Find a room, place or TA"});
  await search.fill("Library");
  await page.getByRole("button", {name:/Library.*C1.*Basement/}).click();
  const destination = page.locator(".campus-destination");
  const place = await destination.locator("..").getAttribute("data-ada-place");
  expect(place).toBeTruthy();
  const url = page.url();
  await page.getByRole("button", {name:"Expand campus map"}).click();
  const expanded = page.getByRole("dialog", {name:"Expanded campus map"});
  const launcher = page.getByRole("button", {name:"Ask Ada", exact:true});
  await launcher.click();
  await expect(page.locator("#ada-panel")).toHaveAttribute("data-view", "compact");
  const composer = page.locator("#ada-message");
  await expect(composer).toBeEnabled();
  await composer.fill("How do I get here?");
  await composer.press("Enter");
  await expect(page.locator("#ada-panel")).toHaveAttribute("data-view", "full");
  await expect(page.getByText("The Library is in C1.")).toBeVisible();
  expect(turn()).toMatchObject({message:"How do I get here?", context:{page:"campus-map", place}});
  const panel = page.locator("#ada-panel");
  const closing = await panel.evaluate(node => {
    const close = node.querySelector('[aria-label="Close Ada"]');
    close.click();
    close.click();
    return node.isConnected && node.dataset.closing === "true";
  });
  expect(closing).toBe(true);
  await expect(panel).toHaveCount(0);
  await expect(launcher).toBeFocused();
  await page.emulateMedia({reducedMotion:"reduce"});
  await launcher.click();
  await expect(panel).toHaveAttribute("data-view", "compact");
  await expect(composer).toBeEnabled();
  const closed = await composer.evaluate(input => {
    const panel = input.closest("#ada-panel");
    input.dispatchEvent(new KeyboardEvent("keydown", {key:"Escape", bubbles:true, cancelable:true}));
    return !panel.isConnected;
  });
  expect(closed).toBe(true);
  await expect(launcher).toBeFocused();
  await expect(expanded).toBeVisible();
  await expanded.getByRole("button", {name:"Back to directory"}).click();
  await expect(page).toHaveURL(url);
  await expect(search).toHaveValue("Library");
  await expect(destination).toContainText("Library");
  await page.getByRole("button", {name:"Clear selection"}).click();
  await expect(destination).toHaveCount(0);
});

test("Ada direct and bookmarked URLs use the authenticated workspace and preserve the booking", async ({ page }) => {
  const turn = await mockAda(page, "I’m checking the slots for this date.");
  await page.goto(baseURL + "/ada");
  await expect(page.getByRole("button", {name:"Ask Ada", exact:true})).toHaveCount(0);
  await signIn(page, email, password);
  await expect(page.locator("#ada-panel")).toHaveAttribute("data-view", "full");
  const composer = page.locator("#ada-message");
  await composer.fill("An unfinished question");
  await page.getByRole("button", {name:"Where is the library?", exact:true}).click();
  await expect.poll(turn).toMatchObject({message:"Where is the library?"});
  await expect(composer).toHaveValue("An unfinished question");
  await page.getByRole("button", {name:"Close Ada"}).click();
  await expect(page).toHaveURL(/page=overview/);
  await page.goto(baseURL + "/portal-studio/index.html?page=ada&from=space-reservations&role=coordinator&space=court-1006852334");
  await expect(page.locator("#ada-panel")).toHaveAttribute("data-view", "full");
  await expect(page).toHaveURL(/role=normalStudent/);
  await page.getByRole("button", {name:"Close Ada"}).click();
  await expect(page).toHaveURL(/page=space-reservations.*space=court-1006852334/);
  await expect(page.getByRole("list", {name:"Hourly time slots"})).toBeVisible();
  await expect(page.locator("#ada-panel")).toHaveCount(0);
  const date = await page.locator(".space-day[data-selected]").getAttribute("data-date");
  expect(date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  await page.getByRole("button", {name:"Ask Ada", exact:true}).click();
  await expect(composer).toBeEnabled();
  await composer.fill("Is this court free?");
  await composer.press("Enter");
  await expect(page.getByText("I’m checking the slots for this date.")).toBeVisible();
  expect(turn()).toMatchObject({ context: { page: "space-reservations", space: "court-1006852334", date } });
});

test("Ada renders structured replies from streamed deltas and saved conversations", async ({ page }) => {
  const question = "Where can I study today?";
  const reply = [
    "### Rooms available today",
    "",
    "| Room | Time (Cairo) | Availability |",
    "| --- | --- | --- |",
    "| **C1.301** | 10:00–11:00 | Available for individual study |",
    "| **C1.302** | 11:00–12:00 | Available for group study |",
    "",
    "The library is on the basement level of C1. [View Library on the campus map](/?page=campus-map&place=library).",
  ].join("\n");
  const tableSplit = reply.indexOf("Time") + 2;
  const linkSplit = reply.indexOf("campus map") + 6;
  const deltas = [reply.slice(0, tableSplit), reply.slice(tableSplit, linkSplit), reply.slice(linkSplit)];
  const savedReply = `${reply}\n\n- [Library website](https://www.guc.edu.eg/)\n- [Unsafe link](javascript:alert%281%29)\n- <b>Literal HTML</b>`;
  const saved = Promise.withResolvers();
  await page.route("**/api/ada/conversations", route => route.fulfill({
    json: route.request().method() === "POST"
      ? { _id: "assistant-test", mode: "confirm" }
      : { available: true, conversations: [{ _id: "assistant-test", title: question }] },
  }));
  await page.route("**/api/ada/conversations/assistant-test", async route => {
    await saved.promise;
    await route.fulfill({
      json: { mode: "confirm", busy: false, actions: [], messages: [
        { role: "user", content: question },
        { role: "assistant", content: savedReply, status: "done" },
      ] },
    });
  });
  await page.route("**/api/ada/conversations/assistant-test/turns", route => route.fulfill({
    contentType: "application/x-ndjson",
    body: [
      ...deltas.map(text => ({ type: "delta", text })),
      { type: "done", status: "done" },
    ].map(event => JSON.stringify(event) + "\n").join(""),
  }));

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(baseURL + "/ada");
  await signIn(page, email, password);
  const composer = page.locator("#ada-message");
  const panel = page.locator("#ada-panel");
  await expect(composer).toBeEnabled();
  await composer.fill(question);
  await composer.press("Enter");

  const table = panel.getByRole("table");
  const assertReply = async () => {
    await expect(panel.getByRole("heading", { name: "Rooms available today" })).toBeVisible();
    await expect(table.getByRole("columnheader")).toHaveText(["Room", "Time (Cairo)", "Availability"]);
    await expect(table.getByRole("row")).toHaveCount(3);
    await expect(table.getByRole("cell", { name: "Available for individual study" })).toBeVisible();
    await expect(panel.getByRole("link", { name: "View Library on the campus map" })).toHaveAttribute("href", /page=campus-map&place=library$/);
    const replyWidth = await panel.locator(".ada-message-text").evaluate(node => node.clientWidth);
    expect(await table.evaluate(node => node.offsetWidth)).toBeLessThanOrEqual(replyWidth);
    for (const container of [page.locator("html"), panel.locator(".ada-scroll")]) {
      expect(await container.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
    }
  };
  try {
    await assertReply();
  } finally {
    saved.resolve();
  }
  const externalLink = panel.getByRole("link", { name: "Library website" });
  await expect(externalLink).toHaveAttribute("href", "https://www.guc.edu.eg/");
  await expect(externalLink).toHaveAttribute("rel", /\bnoopener\b/);
  await expect(panel.getByText("Unsafe link")).toBeVisible();
  await expect(panel.getByRole("link", { name: "Unsafe link" })).toHaveCount(0);
  await expect(panel.getByText("<b>Literal HTML</b>", { exact: true })).toBeVisible();
  await assertReply();

  await page.reload();
  await panel.getByRole("region", { name: "Ada conversation" }).getByRole("button", { name: "History", exact: true }).click();
  await panel.getByRole("button", { name: question, exact: true }).click();
  await assertReply();
});

for (const examKind of ["midterm", "final"]) test(`Exam date voting: coordinator opens and publishes ${examKind}; student sees and votes`, async ({ page, browser }) => {
  const cairo = new Intl.DateTimeFormat("en-CA", { dateStyle: "short", timeZone: "Africa/Cairo" });
  const day = offset => cairo.format(new Date(Date.now() + offset * 86_400_000));
  const term = await AcademicTerm.create({
    code: "VOTE", academicYear: "2098/2099", season: "winter", isActive: true,
    termStart: day(0), termEnd: day(6), teachingStart: day(0), teachingEnd: day(1),
    registrationStart: day(0), registrationEnd: day(0),
    advisingDeadline: day(0), wholeScheduleSwapDeadline: day(0),
  });
  const course = await Course.create({ code: "VOTE101", name: "Voting Algorithms", creditHours: 3, courseType: "core" });
  const offering = await CourseOffering.create({
    term: term._id, course: course._id, isPublished: true,
    instructors: [{ fullName: "Test Instructor" }], eligibleGroups: [{ major: "CS", semester: 5 }],
    slots: [{ componentType: "lecture", groupNumber: "1", day: "Sunday", startMinute: 540, endMinute: 630, room: "R1", capacity: 100 }],
  });
  const schedule = await StudentSchedule.create({
    student: regressionStudent._id, term: term._id, scheduleType: "normal", status: "processed",
    createdBy: regressionStudent.user,
    courses: [{ course: course._id, courseOffering: offering._id, creditHoursSnapshot: 3 }],
  });
  const coordinator = await User.create({
    role: "coordinator", email: "exam-review@guc.edu.eg", fullName: "Exam Coordinator",
    passwordHash: await bcrypt.hash(password, 4),
  });
  const staff = await browser.newPage();
  try {
    await staff.goto(baseURL);
    await signIn(staff, coordinator.email, password);
    await staff.getByRole("link", { name: "Exam date voting" }).click();
    await staff.getByRole("button", { name: "Create poll" }).click();
    await staff.getByLabel("Course offering").selectOption(offering.id);
    const editor = staff.locator("form.exam-vote-form");
    await editor.getByRole("combobox", { name: "Exam type" }).selectOption(examKind);
    if (examKind === "final") {
      await editor.locator('input[name="closesOn"]').fill(day(-1));
      await editor.locator('input[name="date"]').nth(0).fill(day(3));
      await editor.locator('input[name="date"]').nth(1).fill(day(3));
      await editor.getByRole("button", { name: "Open voting" }).click();
      await expect(editor.getByRole("alert")).toContainText("today or later in Cairo");
      await expect(editor.getByRole("alert")).toContainText("a different date for each option");
    }
    await editor.locator('input[name="closesOn"]').fill(day(1));
    await editor.locator('input[name="date"]').nth(0).fill(day(3));
    await editor.locator('input[name="date"]').nth(1).fill(day(4));
    await staff.getByRole("button", { name: "Open voting" }).click();
    await expect(staff.getByText("Poll opened.")).toBeVisible();
    if (examKind === "final") {
      await staff.getByRole("button", { name: "Create poll" }).click();
      await editor.getByLabel("Course offering").selectOption(offering.id);
      await editor.getByRole("combobox", { name: "Exam type" }).selectOption("final");
      await editor.locator('input[name="closesOn"]').fill(day(1));
      await editor.locator('input[name="date"]').nth(0).fill(day(3));
      await editor.locator('input[name="date"]').nth(1).fill(day(4));
      await editor.getByRole("button", { name: "Open voting" }).click();
      await expect(editor.getByRole("alert")).toContainText("A poll already exists");
      await staff.getByRole("button", { name: "Close editor" }).click();
    }

    await page.goto(baseURL);
    await signIn(page, email, password);
    await page.getByRole("link", { name: "Exam date voting" }).click();
    await expect(page.getByRole("heading", { name: "Exam date voting" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Create poll" })).toHaveCount(0);
    await expect(page.locator(".exam-vote-card")).toContainText(examKind === "midterm" ? "Midterm" : "Final");
    const proposedDates = page.getByRole("table", { name: "Proposed dates for VOTE101" });
    await expect(proposedDates.getByRole("row")).toHaveCount(3);
    await expect(proposedDates.getByRole("columnheader", { name: "Votes" })).toHaveCount(0);
    await page.getByRole("radio").first().check();
    await page.getByRole("button", { name: "Submit vote" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Vote recorded" })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("status").filter({ hasText: "Vote recorded" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Submit vote" })).toHaveCount(0);
    await page.getByLabel("Exam type").selectOption(examKind === "midterm" ? "final" : "midterm");
    await expect(page.getByText("No polls to show for this exam type.")).toBeVisible();

    await ExamDatePoll.updateOne({ offering: offering._id }, { $set: { closesOn: day(-1) } });
    await staff.reload();
    await staff.getByRole("radio").first().check();
    await staff.getByRole("button", { name: "Publish result" }).click();
    await expect(staff.getByText("Exam date published.")).toBeVisible();
    await page.reload();
    await expect(page.getByText("Result published", { exact: true })).toBeVisible();
    await expect(page.getByText("Confirmed exam date", { exact: true })).toBeVisible();
    await expect(proposedDates).toBeHidden();
    await page.getByText("View all proposed dates", { exact: true }).click();
    await expect(proposedDates.getByRole("columnheader", { name: "Votes" })).toHaveCount(0);
    await expect(proposedDates.getByText("Confirmed", { exact: true })).toBeVisible();
    await expect(staff.getByRole("table", { name: "Proposed dates for VOTE101" }).getByText("1 vote", { exact: true })).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    const tableFits = await proposedDates.evaluate(table => {
      const first = getComputedStyle(table.querySelector("thead th"));
      const last = getComputedStyle(table.querySelector("thead th:last-child"));
      return Number.parseFloat(first.paddingInlineStart) >= 8 &&
        Number.parseFloat(last.paddingInlineEnd) >= 8 &&
        table.getBoundingClientRect().width <= table.parentElement.clientWidth + 1;
    });
    expect(tableFits).toBe(true);
  } finally {
    await staff.close();
    const polls = await ExamDatePoll.find({ offering: offering._id }).select("_id").lean();
    await ExamDateBallot.deleteMany({ poll: { $in: polls.map(poll => poll._id) } });
    await Promise.all([
      ExamDatePoll.deleteMany({ offering: offering._id }), StudentSchedule.deleteOne({ _id: schedule._id }),
      CourseOffering.deleteOne({ _id: offering._id }), Course.deleteOne({ _id: course._id }),
      AcademicTerm.deleteOne({ _id: term._id }), User.deleteOne({ _id: coordinator._id }),
    ]);
  }
});

test("Sidebar keeps lower navigation links in place across page changes and history", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 300 });
  await page.goto(baseURL);
  await signIn(page, "regression@guc.edu.eg", password);
  const navigation = page.getByRole("navigation", { name: "Main navigation" });
  const sidebar = page.locator('.sidebar');
  await expect(navigation.locator('[data-page="group-assignments"]')).toBeVisible();
  const readPosition = () => sidebar.evaluate(side => ({
    sidebar: side.scrollTop, navigation: side.querySelector('nav').scrollTop,
  }));
  const expectPosition = position => expect.poll(readPosition).toEqual(position);
  const follow = async target => {
    const link = navigation.locator(`[data-page="${target}"]`);
    await link.scrollIntoViewIfNeeded();
    const position = await readPosition();
    expect(position.sidebar + position.navigation).toBeGreaterThan(0);
    await link.click();
    await expect(page).toHaveURL(new RegExp(`page=${target}`));
    await expectPosition(position);
    return position;
  };
  await follow('terms');
  const position = await follow('group-assignments');
  await page.goBack();
  await expect(page).toHaveURL(/page=terms/);
  await expectPosition(position);
  await page.goForward();
  await expect(page).toHaveURL(/page=group-assignments/);
  await expectPosition(position);
});

test("Req 1–5: reset through email, view your profile and inbox, and sign out", async ({ page }) => {
  await page.goto(baseURL);
  await expect(page.getByRole("group", { name: "Quick demo sign-in" })).toHaveCount(0);
  await expect(page.getByLabel("University email")).toBeEmpty();
  await expect(page.getByLabel("Password", { exact: true })).toBeEmpty();
  await page.getByRole("link", { name: /forgot password/i }).click();
  await page.getByLabel("University email").fill(email);
  await page.getByRole("button", { name: /send reset code/i }).click();
  await expect(page.getByRole("heading", { name: /choose a new password/i })).toBeVisible();
  const message = messages.find(entry => entry.to === email);
  const code = message?.text.match(/code is (\d{6})/)?.[1];
  expect(code).toBeTruthy();
  await page.getByLabel("University email").fill(email);
  await page.getByLabel("Reset code").fill(code);
  await page.getByLabel("New password", { exact: true }).fill(nextPassword);
  await page.getByLabel("Confirm new password").fill(nextPassword);
  await page.getByRole("button", { name: /update password/i }).click();
  await expect(page.getByRole("status").filter({ hasText: /password reset successfully/i })).toBeVisible();
  await signIn(page, email, nextPassword);
  await expect(page.getByRole("button", { name: /account menu for regression student/i })).toBeVisible();
  const navigation = page.getByRole("navigation", { name: "Main navigation" });
  await expect(navigation.getByRole("link", { name: "Home", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(navigation.getByText("Overview", { exact: true })).toHaveCount(0);
  const homeInbox = page.getByRole("region", { name: /Notifications/ });
  const timetable = homeInbox.getByRole("article").filter({ hasText: "Regression timetable" });
  await expect(homeInbox.getByRole("article")).toHaveCount(2);
  await expect(homeInbox.locator("details, summary")).toHaveCount(0);
  await expect(timetable.locator(".notice-symbol svg")).toBeVisible();
  await expect(timetable.getByText("Your schedule is available.")).toBeVisible();
  await expect(page.locator(".workspace")).toHaveCSS("overflow-y", "visible");
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  await page.getByRole("button", { name: /account/i }).click();
  await page.getByRole("link", { name: "My profile", exact: true }).click();
  await expect(page.getByRole("main")).toContainText(email);
  await expect(page.getByRole("main")).toContainText("28-90001");
  await page.reload();
  const bell = page.locator("[data-notification-bell]");
  await expect(bell).toHaveAccessibleName("Notifications, 2 unread");
  await bell.click();
  const notice = page.getByRole("article").filter({ hasText: "Regression timetable" });
  await expect(notice).toBeVisible();
  await expect(page.getByText("Private administrator notice")).toHaveCount(0);
  await notice.getByRole("button", { name: "Mark as read", exact: true }).click();
  await expect(notice.getByText("Read", { exact: true })).toBeVisible();
  await expect(bell).toHaveAccessibleName("Notifications, 1 unread");
  await page.reload();
  await expect(notice.getByText("Read", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Mark all as read" }).click();
  await expect(bell).toHaveAccessibleName("Notifications");
  await expect(bell.locator(".notification-count")).toHaveCount(0);
  await page.getByRole("tab", { name: /Unread/ }).click();
  await expect(page.locator("#notice-results [data-scene=coffee]")).toBeVisible();
  await expect(page.getByText("No unread notifications.")).toBeVisible();
  await navigation.getByRole("link", { name: "Home", exact: true }).click();
  await expect(page).toHaveTitle("Portal · Home");
  await expect(page.locator(".notification-home-empty [data-scene=coffee]")).toBeVisible();
  await page.getByRole("button", { name: /account/i }).click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("heading", { name: "Sign in", exact: true })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Sign in", exact: true })).toBeVisible();
});

test("Staff inbox shows the linked student and preserves the portrait after marking a notice read", async ({ page }) => {
  const { passwordHash } = await User.findOne({ email: "regression@guc.edu.eg" }).select("+passwordHash");
  const coordinator = await User.create({ role: "coordinator", email: "notice.coordinator@guc.edu.eg", fullName: "Inbox Coordinator", passwordHash });
  const request = await MandatoryCourseRemovalRequest.create({
    student: regressionStudent._id, advisor: coordinator._id, course: new mongoose.Types.ObjectId(),
    term: new mongoose.Types.ObjectId(), reason: "other", explanation: "Already credited.",
  });
  await Notification.create({ recipient: coordinator._id, type: "advisingDeadlineReminder", title: "Term deadline", message: "Review the calendar." });
  await page.goto(baseURL + "/?page=notifications");
  await signIn(page, coordinator.email, password);
  const notice = page.getByRole("article").filter({ hasText: "Mandatory course removal requested" });
  await expect(notice.locator(".notice-person")).toContainText("Regression Student");
  await expect(notice.locator(":scope > .avatar")).toHaveText("RS");
  await expect(notice.locator(".notice-person small")).toHaveText("28-90001");
  await expect(notice.getByText(/has a request for you to review/)).toHaveCount(0);
  const deadline = page.getByRole("article").filter({ hasText: "Term deadline" });
  await expect(deadline.locator('.notice-symbol[data-kind="advisingDeadlineReminder"] svg')).toBeVisible();
  await expect(deadline.locator(".avatar")).toHaveCount(0);
  await expect(page.getByText("Private administrator notice")).toHaveCount(0);
  await notice.getByRole("button", { name: "Mark as read" }).click();
  await expect(notice.getByText("Read", { exact: true })).toBeVisible();
  await expect(notice.locator(".notice-person")).toContainText("Regression Student");
  await expect(notice.locator(":scope > .avatar")).toHaveText("RS");
  await page.getByRole("tab", { name: /unread/i }).click();
  await expect(notice).toHaveCount(0);
  expect((await Notification.findOne({ recipient: coordinator._id, relatedId: String(request._id) })).readAt).toBeTruthy();
});

test("Req 6–10: student directory finds the matching profile and changes the account status", async ({ page }) => {
  await page.goto(baseURL);
  await signIn(page, "regression@guc.edu.eg", password);
  await page.getByRole("link", { name: "Student directory" }).click();
  await expect(page.getByRole("heading", { name: "Student directory" })).toBeVisible();
  const student = page.getByRole("button", { name: /^Open profile for 28-90001\b/i });
  await expect(student).toBeVisible();
  const filterSemester = async (semester) => {
    await page.getByRole("button", { name: /^Filters\b/i }).click();
    await page.getByRole("combobox", { name: /semester/i }).selectOption(semester);
    await page.getByRole("button", { name: "Apply filters" }).click();
  };
  await filterSemester("4");
  await expect(page.getByRole("heading", { name: "No students to show" })).toBeVisible();
  await filterSemester("5");
  await expect(student).toBeVisible();
  const search = page.getByLabel("Search students");
  await search.fill("does-not-exist");
  await search.press("Enter");
  await expect(page.getByRole("heading", { name: "No students to show" })).toBeVisible();
  await page.route(url => url.pathname === "/api/admin/students" && url.searchParams.get("search") === "invalid response",
    route => route.fulfill({ contentType: "application/json", body: "null" }));
  await search.fill("invalid response");
  await expect(page.getByRole("main").getByRole("alert")).toContainText("The student directory could not load.");
  await search.fill("28-90001");
  await search.press("Enter");
  await student.click();
  const details = page.getByRole("dialog", { name: "Student details" });
  await expect(details.getByText("28-90001", { exact: true })).toBeVisible();
  await expect(details).toContainText(email);
  await details.getByRole("button", { name: "Deactivate account" }).click();
  await expect(details.getByRole("button", { name: "Activate account" })).toBeVisible();
  await details.getByRole("button", { name: "Activate account" }).click();
  await expect(details.getByRole("button", { name: "Deactivate account" })).toBeVisible();
});

test("Academic terms group browsing and editing, validate fields and retain failed saves", async ({ page }) => {
  test.setTimeout(90_000);
  const response = await page.request.post(baseURL + '/api/identity/login', { data: { email: 'regression@guc.edu.eg', password } });
  const session = await response.json();
  await page.addInitScript(token => { localStorage.setItem('bobos.token', token); localStorage.setItem('portal-account-role', 'administrator'); }, session.token);
  await page.goto(baseURL + '/portal-studio/index.html?page=terms&role=administrator&preview=live');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('button', { name: 'Create term', exact: true }).first().click();
  const form = page.getByRole('dialog', { name: 'Create term', exact: true });
  await form.getByRole('button', { name: 'Create term', exact: true }).click();
  await expect(form.getByRole('alert')).toHaveText('Complete 8 highlighted fields before saving.');
  await expect(form.getByLabel('Term start', { exact: true })).toBeFocused();
  const values = { termStart: '2093-02-01', termEnd: '2093-07-01', teachingStart: '2093-02-07', teachingEnd: '2093-06-20', registrationStart: '2093-01-01', registrationEnd: '2093-01-25', advisingDeadline: '2093-02-06', wholeScheduleSwapDeadline: '2093-02-10' };
  await form.getByLabel('Academic year', { exact: true }).fill('2093/2094');
  for (const [name, value] of Object.entries(values)) await form.locator(`input[name="${name}"]`).fill(value);
  await form.getByLabel('Teaching end', { exact: true }).fill('2093-08-01');
  await form.getByRole('button', { name: 'Create term', exact: true }).click();
  await expect(form.getByText('Teaching must end on or before term end.', { exact: true })).toBeVisible();
  await form.getByLabel('Teaching end', { exact: true }).fill(values.teachingEnd);
  const endpoint = '**/api/academic-terms/academicTerm';
  await page.route(endpoint, route => route.request().method() === 'POST' ? route.fulfill({status:503,json:{message:'Unavailable'}}) : route.continue());
  await form.getByRole('button', { name: 'Create term', exact: true }).click();
  await expect(form.getByRole('alert')).toHaveText('Could not save the term. Your entries are kept. Please try again.');
  await expect(form.getByLabel('Term start', { exact: true })).toHaveValue(values.termStart);
  await page.unroute(endpoint);
  await page.route(endpoint, route => route.request().method() === 'POST' ? route.fulfill({status:409,json:{message:'Already exists'}}) : route.continue());
  await form.getByRole('button', { name: 'Create term', exact: true }).click();
  await expect(form.getByRole('alert')).toHaveText('This academic year and season already exist. Edit that term or choose a different season.');
  await page.unroute(endpoint);
  await form.getByRole('button', { name: 'Create term', exact: true }).click();
  await expect(form).toHaveCount(0);
  const register = page.getByRole('table', { name: 'Academic terms', exact: true });
  await expect(register.getByRole('row', { name: /Spring 2093\/2094/ })).toBeVisible();
  await page.getByLabel('Find a term').fill('no-such-term');
  await expect(page.getByRole('heading', { name: 'No matching terms' })).toBeVisible();
  await page.getByRole('button', { name: 'Clear filters', exact: true }).click();
  await page.getByLabel('Status', { exact: true }).selectOption('active');
  await expect(register.getByRole('row', { name: /Spring 2093\/2094/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Clear filters', exact: true }).click();
  await register.getByRole('button', { name: 'Edit Spring 2093/2094', exact: true }).click();
  const edit = page.getByRole('dialog', { name: 'Edit term', exact: true });
  await expect(edit.getByLabel('Term start', { exact: true })).toHaveValue(values.termStart);
  await edit.getByLabel('Academic year', { exact: true }).fill('2095/2096');
  await edit.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(edit).toHaveCount(0);
  await expect(register.getByRole('row', { name: /Spring 2095\/2096/ })).toBeVisible();
  await page.getByRole('button', { name: 'Record standing', exact: true }).click();
  const standing = page.getByRole('dialog', { name: 'Record semester standing' });
  await standing.getByRole('button', { name: /Save standing/ }).click();
  await expect(standing.getByText('Enter the student ID.', { exact: true })).toBeVisible();
  await expect(standing.getByText('Choose a standing.', { exact: true })).toBeVisible();
  await expect(standing.getByLabel('Student ID', { exact: true })).toBeFocused();
  await standing.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.setViewportSize({width:390,height:844});
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
  const dates = register.locator('td:nth-child(2)').first();
  expect((await dates.boundingBox()).height).toBeLessThan(50);
});

test("Calendar commits both controlled financial filters and Cancel preserves them", async ({ page }) => {
  const response = await page.request.post(baseURL + '/api/identity/login', {
    data: { email: 'regression@guc.edu.eg', password },
  });
  expect(response.ok()).toBeTruthy();
  const session = await response.json();
  await page.addInitScript(token => {
    localStorage.setItem('bobos.token', token);
    localStorage.setItem('portal-account-role', 'administrator');
  }, session.token);
  await page.goto(baseURL + '/portal-studio/index.html?page=financial-records&role=administrator&preview=live');
  await page.getByRole("button", { name: /^Filters\b/i }).click();
  const from = page.getByLabel("From date");
  const through = page.getByLabel("To date");
  await from.fill("2025-09-10");
  await from.click();
  const calendar = page.getByRole("dialog", { name: "Calendar" });
  await calendar.getByRole("gridcell", { name: "Monday, September 15, 2025", exact: true }).click();
  await calendar.getByRole("gridcell", { name: "Wednesday, September 17, 2025", exact: true }).click();
  const filtered = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === '/api/finance/records' && url.searchParams.get('startDate') === '2025-09-15' && url.searchParams.get('endDate') === '2025-09-17';
  });
  await calendar.getByRole("button", { name: "Apply", exact: true }).click();
  await filtered;
  await expect(from).toHaveValue("2025-09-15");
  await expect(through).toHaveValue("2025-09-17");
  await from.click();
  await calendar.getByRole("gridcell", { name: "Friday, September 19, 2025", exact: true }).click();
  await calendar.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(from).toHaveValue("2025-09-15");
  await expect(through).toHaveValue("2025-09-17");
});

test("Req 100 and 127: the Portal ledger and downloaded CSV use the same date and settlement filters", async ({ page }) => {
  await FinancialTransaction.create([
    { student: regressionStudent._id, settlementOption: "wallet", transactionReference: "AUDIT-MATCH", occurredAt: "2025-09-15T12:00:00Z" },
    { student: regressionStudent._id, settlementOption: "gateway", transactionReference: "AUDIT-OTHER-METHOD", occurredAt: "2025-09-15T12:00:00Z" },
    { student: regressionStudent._id, settlementOption: "wallet", transactionReference: "AUDIT-OTHER-DATE", occurredAt: "2025-09-16T12:00:00Z" },
  ].map(record => ({ kind: "extra_hours", status: "succeeded", amount: 800, ...record })));

  await page.goto(baseURL);
  await signIn(page, "regression@guc.edu.eg", password);
  await page.getByRole("link", { name: "Financial records", exact: true }).click();
  const matching = page.getByRole("row", { name: /AUDIT-MATCH/ });
  const otherMethod = page.getByRole("row", { name: /AUDIT-OTHER-METHOD/ });
  const otherDate = page.getByRole("row", { name: /AUDIT-OTHER-DATE/ });
  await expect(matching).toBeVisible();
  await expect(otherMethod).toBeVisible();
  await expect(otherDate).toBeVisible();
  await page.getByRole("button", { name: /^Filters\b/i }).click();
  await page.getByRole("combobox", { name: /settlement option/i }).selectOption("wallet");
  await page.getByLabel("From date").fill("2025-09-15");
  await page.getByLabel("To date").fill("2025-09-15");

  await expect(matching).toBeVisible();
  await expect(otherMethod).toHaveCount(0);
  await expect(otherDate).toHaveCount(0);
  const downloading = page.waitForEvent("download");
  await page.getByRole("button", { name: /export/i }).click();
  const download = await downloading;
  const csv = await readFile(await download.path(), "utf8");
  expect(csv).toContain("AUDIT-MATCH");
  expect(csv).not.toContain("AUDIT-OTHER-METHOD");
  expect(csv).not.toContain("AUDIT-OTHER-DATE");
});

test("Req 15: My advisor uses the illustrated page for navigation, bookmarks, and reload", async ({ page }) => {
  const passwordHash = await bcrypt.hash(password, 4);
  const [advisor, student] = await User.create([
    { fullName: "Dr. Regression Advisor", role: "advisor", email: "actual.advisor@guc.edu.eg", passwordHash },
    { fullName: "Advisor Regression Student", role: "advisingStudent", email: "advisor.regression@student.guc.edu.eg", passwordHash },
  ]);
  const profile = await StudentProfile.create({
    user: student._id, studentId: "28-90055", studentType: "advising", advisingReason: "failedCourses",
    major: "CS", currentSemester: 5, gpa: 2, academicStanding: "goodAcademicStanding", assignedAdvisor: advisor._id,
  });
  const main = page.getByRole("main");
  async function expectIllustratedAdvisor() {
    await expect(page).toHaveURL(/[?&]page=my-advisor(?:&|$)/);
    await expect(main.getByRole("heading", { name: advisor.fullName, exact: true })).toBeVisible();
    await expect(main.getByRole("link", { name: advisor.email })).toHaveAttribute("href", `mailto:${advisor.email}`);
    await expect(main.locator(".advisor-callout .student-desk-art")).toBeVisible();
    await expect(main.locator("[data-portal-service]")).toHaveCount(0);
  }

  await page.goto(baseURL);
  await signIn(page, student.email, password);
  await page.getByRole("navigation", { name: "Main navigation" }).getByRole("link", { name: "My advisor" }).click();
  await expectIllustratedAdvisor();
  await page.reload();
  await expectIllustratedAdvisor();
  for (const bookmark of ["/portal-studio/index.html?page=advisor-assignment", "/workspace.html?screen=my-advisor", "/portal-studio/index.html?page=my-advisor&role=coordinator"]) {
    await page.goto(baseURL + bookmark);
    await expectIllustratedAdvisor();
  }

  await StudentProfile.updateOne({ _id: profile._id }, { $unset: { assignedAdvisor: 1 } });
  await page.reload();
  await expect(main.getByRole("status")).toHaveText(/don’t have an assigned advisor/);
  await expect(main.getByRole("link", { name: advisor.email })).toHaveCount(0);
  await expect(main.locator(".advisor-callout .student-desk-art")).toBeVisible();

  await page.route("**/api/advisor/my-advisor", route => route.fulfill({ status: 503, json: {} }));
  await page.reload();
  await expect(main.getByRole("alert")).toHaveText(/could not load your advisor/i);
  await expect(main.locator(".advisor-callout .student-desk-art")).toBeVisible();

  await FinancialTransaction.create({ student: profile._id, kind: "walletTopUp", status: "succeeded", amount: 1234.56 });
  await page.getByRole("navigation", { name: "Main navigation" }).getByRole("link", { name: "Academic records" }).click();
  await expect(main.getByRole("heading", { name: "Academic history" })).toBeVisible();
  await page.getByRole("tab", { name: "Transcript" }).click();
  await expect(main.getByText(/Once a course attempt is recorded, its academic year will appear here/)).toBeVisible();
  await expect(main.getByRole("button", { name: "Download PDF" })).toHaveCount(0);
  await page.getByRole("tab", { name: "Wallet" }).click();
  await expect(main).toContainText("1,234.56");
  await page.goto(baseURL + "/workspace.html?screen=records");
  await expect(page).toHaveURL(/[?&]page=records(?:&|$)/);
  await page.getByRole("tab", { name: "Wallet" }).click();
  await expect(main).toContainText("1,234.56");
  await page.getByRole("navigation", { name: "Main navigation" }).getByRole("link", { name: "Extra-hours requests" }).click();
  await expect(main.getByRole("heading", { name: "No extra-hours requests" })).toBeVisible();
  await expect(main.getByRole("button", { name: /sample requests/i })).toHaveCount(0);
});

test("retired Portal paths cannot serve design studies or alternate workflow screens", async ({ page, request }) => {
  for (const path of ["/feedback-studies.html", "/portal-studio/logo-study.html", "/portal-studio/variants/01-front-desk/logos/comparison.html"]) {
    expect((await request.get(baseURL + path)).status()).toBe(404);
  }

  await page.goto(baseURL);
  await signIn(page, "regression@guc.edu.eg", password);
  const calendar = page.getByRole("region", { name: "Academic calendar" });
  await expect(calendar).toBeVisible();
  const firstMonth = await calendar.locator(".folio-month .sr-only").first().textContent();
  await calendar.getByRole("button", { name: "Next month" }).click();
  await expect(calendar.locator(".folio-paper:not(.binder-waiting-sheet) .folio-month .sr-only")).not.toHaveText(firstMonth);

  const nav = page.getByRole("navigation", { name: "Main navigation" });
  await nav.getByRole("link", { name: "Course catalogue", exact: true }).click();
  const file = {
    name: "portal-audit.csv", mimeType: "text/csv",
    buffer: Buffer.from("Course Code,Course Name,Credit Hours,Course Type,Faculty/Major,Recommended Semester,Offering Season,Prerequisites\nAUD910,Live Audit Course,3,core,CS,5,winter,"),
  };
  await page.getByRole("button", { name: "Import CSV", exact: true }).click();
  const importer = page.getByRole("dialog", { name: "Import courses from CSV" });
  await expect(importer.getByRole("link", { name: "Download template" })).toBeVisible();
  await importer.getByLabel("CSV file").setInputFiles({
    ...file, buffer: Buffer.from(file.buffer.toString().replace(",3,core,", ",invalid,core,")),
  });
  await importer.getByRole("button", { name: "Validate and import" }).click();
  await expect(importer.getByRole("alert")).toBeVisible();
  await importer.getByLabel("CSV file").setInputFiles(file);
  await importer.getByRole("button", { name: "Validate and import" }).click();
  await expect(importer).toHaveCount(0);
  await expect(page.getByRole("button", { name: /AUD910.*Live Audit Course/ })).toBeVisible();
  await page.goto(baseURL + "/portal-studio/index.html?page=manage-courses");
  await expect(page).toHaveURL(/[?&]page=courses(?:&|$)/);
  await expect(page.getByRole("button", { name: /AUD910.*Live Audit Course/ })).toBeVisible();

  await nav.getByRole("link", { name: "Academic terms", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Academic terms", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Create term", exact: true }).first().click();
  const termEditor = page.getByRole("dialog", { name: "Create term", exact: true });
  try {
    await termEditor.getByLabel("Academic year").fill("2041/2042");
    await termEditor.getByLabel("Season").selectOption("winter");
    for (const [label, date] of [
      ["Term start", "2041-09-01"], ["Term end", "2042-01-31"],
      ["Teaching start", "2041-09-10"], ["Teaching end", "2042-01-15"],
      ["Registration start", "2041-08-15"], ["Registration end", "2041-08-31"],
      ["Advising deadline", "2041-09-15"], ["Whole-schedule swap deadline", "2041-09-20"],
    ]) await termEditor.getByLabel(new RegExp(`^${label}$`, "i")).fill(date);
    await termEditor.getByRole("button", { name: "Create term" }).click();
    await expect(termEditor).toHaveCount(0);
    const termRow = page.getByRole("row", { name: /Winter 2041\/2042/ });
    await expect(termRow.getByText("Inactive", { exact: true })).toBeVisible();
    await termRow.getByRole("button", { name: "Edit Winter 2041/2042" }).click();
    const editTerm = page.getByRole("dialog", { name: "Edit term", exact: true });
    await expect(editTerm.getByLabel("Academic year")).toHaveValue("2041/2042");
    await editTerm.getByLabel("Advising deadline").fill("2041-09-16");
    await editTerm.getByRole("button", { name: "Save changes" }).click();
    await expect(editTerm).toHaveCount(0);
    expect((await AcademicTerm.findOne({ code: "winter-20412042" })).advisingDeadline.toISOString()).toContain("2041-09-16");
  } finally {
    await AcademicTerm.deleteOne({ code: "winter-20412042" });
  }
  await page.goto(baseURL + "/portal-studio/index.html?page=student-detail&student=0");
  await expect(page).toHaveURL(/[?&]page=directory(?:&|$)/);
  await expect(page.getByRole("heading", { name: "Student directory", exact: true })).toBeVisible();
});

test("Req 28–29: create, edit and publish templates from the live workspace", async ({ page }) => {
  const coordinator = await User.create({
    fullName: "Template Coordinator", role: "coordinator", email: "template.coordinator@guc.edu.eg",
    passwordHash: await bcrypt.hash(password, 4),
  });
  const historicalTerm = await AcademicTerm.create({
    code: "AUD27", academicYear: "2026/2027", season: "spring",
    termStart: "2027-03-01", termEnd: "2027-08-01", teachingStart: "2027-03-07", teachingEnd: "2027-07-01",
    registrationStart: "2027-02-01", registrationEnd: "2027-03-07",
    advisingDeadline: "2027-03-10", wholeScheduleSwapDeadline: "2027-03-20",
  });
  const term = await auditTerm();
  const course = await Course.create({ code: "CSEN992", name: "Template Audit Course", creditHours: 3, courseType: "core" });
  const offering = await CourseOffering.create({
    course: course._id, term: term._id, isPublished: true, instructors: [{ fullName: "Dr. Audit" }],
    eligibleGroups: [{ major: "CS", semester: 5 }, { major: "Systems Engineering", semester: 5 }],
    slots: [{ componentType: "lecture", groupNumber: "1", day: "Monday", room: "R1", startMinute: 540, endMinute: 600, capacity: 20 }],
  });
  const template = await ScheduleTemplate.create({
    term: term._id, major: "CS", semester: 5, studyGroup: "1",
    courses: [{ course: course._id, courseOffering: offering._id, slots: [
      { componentType: "lecture", courseOffering: offering._id, slotGroupId: offering.slots[0]._id },
    ] }],
  });
  await page.goto(baseURL + "/portal-studio/index.html?page=template-detail&group=1");
  await signIn(page, coordinator.email, password);
  await expect(page).toHaveURL(/[?&]page=templates(?:&|$)/);
  const termSelect = page.getByRole("combobox", { name: /academic term/i });
  const empty = page.getByRole("heading", { name: "No schedule templates" });
  await termSelect.selectOption(historicalTerm.code);
  await expect(empty).toBeVisible();
  await mainNavigation(page).getByRole("link", { name: "Academic terms", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Academic terms", exact: true })).toBeVisible();
  await page.evaluate(termCode => localStorage.setItem("bobos.lastTermId", termCode), historicalTerm.code);
  await mainNavigation(page).getByRole("link", { name: "Schedule templates", exact: true }).click();
  await expect(termSelect).toHaveValue(term.code);
  const templateIndex = page.getByRole("region", { name: "Templates for this term" });
  const selectedTemplate = page.getByRole("region", { name: "Selected schedule template" });
  await expect(templateIndex.getByRole("button", { name: "Group 1 CS · Semester 5", pressed: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Courses for Group 1" })).toContainText(course.name);
  await selectedTemplate.getByRole("button", { name: "Edit template", exact: true }).click();
  const updateEditor = page.getByRole("dialog", { name: "Update schedule template" });
  await expect(updateEditor.getByRole("combobox", { name: "Major" })).toHaveValue("CS");
  await page.getByLabel("Study group").fill("2");
  await page.getByRole("button", { name: /save changes/i }).click();
  await expect(templateIndex.getByRole("button", { name: "Group 2 CS · Semester 5", pressed: true })).toBeVisible();
  expect((await ScheduleTemplate.findById(template._id)).studyGroup).toBe("2");
  await selectedTemplate.getByRole("button", { name: "Publish template", exact: true }).click();
  await selectedTemplate.getByRole("button", { name: "Unpublish template", exact: true }).click();
  await selectedTemplate.getByRole("button", { name: "Publish template", exact: true }).waitFor();
  await selectedTemplate.getByRole("button", { name: /delete template for CS/i }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete template", exact: true }).click();
  await expect(empty).toBeVisible();
  expect(await ScheduleTemplate.exists({ _id: template._id })).toBeNull();

  await page.getByRole("button", { name: "Create template", exact: true }).first().click();
  const editor = page.getByRole("dialog", { name: "Create schedule template" });
  const major = editor.getByRole("combobox", { name: "Major" });
  await expect(major.getByRole("option", { name: "Systems Engineering" })).toBeAttached();
  await major.selectOption("CS");
  await editor.getByLabel("Semester").fill("5");
  await editor.getByLabel("Study group").fill("3");
  await editor.getByLabel("Add published offering").selectOption(String(offering._id));
  await editor.getByLabel("Lecture group").selectOption(String(offering.slots[0]._id));
  await editor.getByRole("radio", { name: "Published", exact: true }).check();
  await editor.getByRole("button", { name: "Create and publish" }).click();
  await expect(templateIndex.getByRole("button", { name: "Group 3 CS · Semester 5", pressed: true })).toBeVisible();
  const created = await ScheduleTemplate.findOne({ term: term._id, major: "CS", semester: 5, studyGroup: "3" });
  expect(created?.isPublished).toBe(true);
  expect(String(created?.courses[0]?.slots[0]?.slotGroupId)).toBe(String(offering.slots[0]._id));

  await page.getByLabel("Find a template").fill(course.code);
  const createdGroup = templateIndex.getByRole("button", { name: "Group 3 CS · Semester 5", pressed: true });
  await expect(createdGroup).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await createdGroup.click();
  await selectedTemplate.getByRole("button", { name: "Teaching week" }).click();
  await expect(selectedTemplate.getByRole("heading", { name: "Monday" })).toBeVisible();
  await expect(selectedTemplate).toContainText("09:00–10:00");
  await selectedTemplate.getByRole("button", { name: "Back to templates" }).click();
  await expect(createdGroup).toBeFocused();
  await page.setViewportSize({ width: 1280, height: 900 });

  const administratorTab = await page.context().newPage();
  await administratorTab.goto(baseURL + "/portal-studio/index.html?page=login&role=administrator");
  await signIn(administratorTab, "regression@guc.edu.eg", password);
  await expect(administratorTab.getByRole("button", { name: "Account menu for Regression Administrator" })).toBeVisible();
  await administratorTab.close();

  const reviewLink = baseURL + "/portal-studio/index.html?page=templates&role=coordinator&preview=live";
  await page.goto(reviewLink);
  await expect(page.getByText("Sign in as Coordinator to open Schedule templates.")).toBeVisible();
  await expect(page).toHaveURL(/[?&]next=templates(?:&|$)/);
  await signIn(page, coordinator.email, password);
  await expect(page).toHaveURL(reviewLink);
  await expect(page.getByRole("heading", { name: "Schedule templates", exact: true })).toBeVisible();
});

async function auditTerm() {
  return AcademicTerm.findOne({ code: "AUD31" }).then(existing => existing || AcademicTerm.create({
    code: "AUD31", academicYear: "2030/2031", season: "winter", isActive: true,
    termStart: "2030-09-01", termEnd: "2031-03-01", teachingStart: "2030-09-07", teachingEnd: "2031-02-01",
    registrationStart: "2030-08-20", registrationEnd: "2030-09-07", advisingDeadline: "2030-09-12", wholeScheduleSwapDeadline: "2030-09-18",
  }));
}

async function auditAdvisingStudent({ email, fullName, studentId, assignedAdvisor, passwordHash }) {
  const user = await User.create({ fullName, email, role: "advisingStudent", passwordHash });
  return StudentProfile.create({
    user: user._id, studentId, studentType: "advising", major: "CS", currentSemester: 5,
    gpa: 2.3, academicStanding: "goodAcademicStanding", advisingReason: "failedCourses", assignedAdvisor,
  });
}

function mainNavigation(page) {
  return page.getByRole("navigation", { name: "Main navigation" });
}

test("Req 31, 33, 81–82: student meeting details and read-only Administrator access", async ({ page }) => {
  const term = await auditTerm();
  const passwordHash = await bcrypt.hash(password, 4);
  const studentEmail = "schedule.audit@student.guc.edu.eg";
  const student = await auditAdvisingStudent({ email: studentEmail, fullName: "Timetable Audit Student", studentId: "46-00131", passwordHash });
  const admin = await User.findOne({ role: "administrator" });
  const course = await Course.create({ code: "CSEN931", name: "Timetable Audit Course", creditHours: 3, courseType: "core" });
  const offering = await CourseOffering.create({
    course: course._id, term: term._id, isPublished: true, instructors: [{ fullName: "Audit Instructor" }],
    eligibleGroups: [{ major: "CS", semester: 5 }],
    slots: [
      { componentType: "lecture", groupNumber: "L21", day: "Friday", room: "Hall 21", startMinute: 570, endMinute: 645, capacity: 20 },
      { componentType: "tutorial", groupNumber: "T11", day: "Wednesday", room: "Hall 22", startMinute: 700, endMinute: 780, capacity: 20 },
      { componentType: "lab", groupNumber: "B19", day: "Sunday", room: "Lab 19", startMinute: 800, endMinute: 860, capacity: 20 },
    ],
  });
  await StudentSchedule.create({
    student: student._id, term: term._id, scheduleType: "advising", status: "processed", createdBy: admin._id,
    courses: [{ course: course._id, courseOffering: offering._id, creditHoursSnapshot: 3,
      slots: offering.slots.map(slot => ({ componentType: slot.componentType, courseOffering: offering._id, slotGroupId: slot._id })) }],
  });
  await page.goto(baseURL);
  await signIn(page, studentEmail, password);
  await mainNavigation(page).getByRole("link", { name: "My schedule", exact: true }).click();
  await expect(page.getByRole("region", { name: "Friday", exact: true })).toContainText("09:30–10:45");
  await mainNavigation(page).getByRole("link", { name: "Registered courses", exact: true }).click();
  await page.getByRole("link", { name: "View sections" }).click();
  const sections = page.getByRole("region", { name: "Your sections" });
  for (const group of ["L21", "T11", "B19"]) await expect(sections).toContainText(`Group ${group}`);
  await expect(sections).toContainText("09:30–10:45");

  await page.getByRole("button", { name: /account/i }).click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await signIn(page, admin.email, password);
  await mainNavigation(page).getByRole("link", { name: "Student schedules", exact: true }).click();
  const row = page.getByRole("row", { name: /46-00131/ });
  await expect(row).toBeVisible();
  await expect(page.locator(".schedule-register").getByRole("row", { name: /46-00131/ })).toBeVisible();
  const moreActions = row.getByRole("button", { name: /More actions/ });
  await moreActions.click();
  await expect(row.getByRole("button", { name: "Advising overview" })).toBeVisible();
  await expect.poll(() => row.evaluate((studentRow) => {
    const reveal = studentRow.querySelector(".record-menu:popover-open").getBoundingClientRect();
    const bounds = studentRow.getBoundingClientRect();
    const register = studentRow.closest(".schedule-register");
    return reveal.top >= bounds.top && reveal.bottom <= bounds.bottom
      && register.scrollWidth === register.clientWidth && register.scrollHeight === register.clientHeight;
  })).toBe(true);
  await page.keyboard.press("Escape");
  await expect(row.getByRole("button", { name: /manage|process|reopen/i })).toHaveCount(0);
  const view = row.getByRole("button", { name: "View schedule", exact: true });
  await view.click();
  const scheduleDialog = page.getByRole("dialog", { name: /schedule$/ });
  await expect(scheduleDialog).toContainText("09:30–10:45");
  await page.keyboard.press("Escape");
  await expect(scheduleDialog).toHaveCount(0);
  await expect(view).toBeFocused();

  await moreActions.click();
  await row.getByRole("button", { name: "Advising overview" }).click();
  const overview = page.getByRole("region", { name: "Advising overview", exact: true });
  await expect(overview.getByRole("heading", { name: "Credit allowance" })).toBeVisible();
  await expect(overview.getByRole("heading", { name: "Bachelor project" })).toBeVisible();
});

test("Req 50, 52: browse beyond the first 20 students and filter by real payment status", async ({ page }) => {
  const term = await auditTerm();
  const passwordHash = await bcrypt.hash(password, 4);
  const advisor = await User.create({ fullName: "Roster Advisor", role: "advisor", email: "roster.audit@guc.edu.eg", passwordHash, isAdvisorInSystem: true });
  const profiles = await Promise.all(Array.from({ length: 21 }, (_, index) => auditAdvisingStudent({
    email: `roster${index}@student.guc.edu.eg`, fullName: `Roster Student ${index + 1}`,
    studentId: `47-${String(index + 1).padStart(5, "0")}`, assignedAdvisor: advisor._id, passwordHash,
  })));
  await StudentProfile.updateOne({ _id: profiles[20]._id }, { major: "undeclared" });
  const course = await Course.create({ code: "CSEN952", name: "Roster Audit Course", creditHours: 3, courseType: "core" });
  await ExtraHoursRequest.create({
    student: profiles[20]._id, advisor: advisor._id, term: term._id,
    courses: [{ course: course._id, hours: 3, isRepeated: false, pricePerHour: 800, subtotal: 2400 }],
    requestedHours: 3, totalCost: 2400, decisionStatus: "approved", settlementStatus: "awaitingChoice",
    eligibilitySnapshot: { standardAllowance: 30, hoursBeforeRequest: 30, hoursAfterRequest: 33, isProbation: false, graduatingWithinOneYear: false },
  });
  await page.goto(baseURL);
  await signIn(page, advisor.email, password);
  await mainNavigation(page).getByRole("link", { name: "Advising students", exact: true }).click();
  const rosterPages = page.getByRole("navigation", { name: "Advising students pages" });
  await expect(rosterPages).toContainText(/^1–20 of/);
  const finalStudent = page.getByRole("row", { name: /47-00021/ });
  await expect(finalStudent).toHaveCount(0);
  await rosterPages.getByRole("button", { name: "Next", exact: true }).click();
  await expect(finalStudent).toBeVisible();
  await expect(rosterPages).toContainText(/^21–/);
  await page.getByRole("button", { name: /^Filters\b/i }).click();
  await page.getByRole("combobox", { name: "Schedule status" }).selectOption("awaitingPaymentChoice");
  await page.getByRole("combobox", { name: "Major", exact: true }).selectOption("undeclared");
  await expect(page.getByText("1 student", { exact: true })).toBeVisible();
  await expect(finalStudent).toContainText(/awaiting payment choice/i);
  await expect(rosterPages.getByRole("button", { name: "Next", exact: true })).toHaveCount(0);
});

test("Extra-hours staff open, decide and withdraw requests in the review dialog", async ({ page }) => {
  const term = await auditTerm();
  const passwordHash = await bcrypt.hash(password, 4);
  const [advisor, coordinator] = await User.create([
    { fullName: "Study Load Advisor", role: "advisor", email: "study.load.advisor@guc.edu.eg", passwordHash },
    { fullName: "Study Load Coordinator", role: "coordinator", email: "study.load.coordinator@guc.edu.eg", passwordHash },
  ]);
  const student = await auditAdvisingStudent({
    email: "study.load@student.guc.edu.eg", fullName: "Study Load Student", studentId: "46-00883", passwordHash, assignedAdvisor: advisor._id,
  });
  const courses = await Course.create([
    { code: "CSEN905", name: "Machine Learning", creditHours: 3, courseType: "core" },
    { code: "DMET501", name: "Media Engineering", creditHours: 3, courseType: "core" },
  ]);
  const submittedAt = new Date("2030-09-07T09:30:00Z");
  const [decisionRequest, withdrawalRequest] = await ExtraHoursRequest.create(courses.map(course => ({
    student: student._id, advisor: advisor._id, term: term._id, createdAt: submittedAt,
    courses: [{ course: course._id, hours: 3, isRepeated: false, pricePerHour: 800, subtotal: 2400 }],
    requestedHours: 3, totalCost: 2400,
    eligibilitySnapshot: { standardAllowance: 30, hoursBeforeRequest: 30, hoursAfterRequest: 33, isProbation: false, graduatingWithinOneYear: false },
    history: [{ action: "submitted", actor: advisor._id, occurredAt: submittedAt }],
  })));

  await page.goto(baseURL);
  await signIn(page, coordinator.email, password);
  await mainNavigation(page).getByRole("link", { name: "Extra-hours requests", exact: true }).click();
  await expect(page.getByRole("button", { name: "Refresh", exact: true })).toHaveCount(0);
  const search = page.getByRole("textbox", { name: "Student ID" });
  const waitForRequests = (studentId) => page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === "/api/extra-hours" && url.searchParams.get("studentId") === studentId && response.ok();
  });
  await Promise.all([waitForRequests(student.studentId), search.fill(student.studentId)]);
  const clear = page.getByRole("button", { name: "Clear", exact: true });
  await expect(clear).toHaveCSS("border-top-style", "solid");
  await Promise.all([waitForRequests(null), clear.click()]);
  await expect(search).toBeEmpty();

  const coordinatorRow = page.getByRole("row").filter({ hasText: "Machine Learning" });
  const review = coordinatorRow.getByRole("button", { name: "Review request" });
  await review.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Extra-hours request", exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText(student.studentId, { exact: true })).toBeVisible();
  await expect(dialog.getByText(advisor.fullName, { exact: true })).toBeVisible();
  await expect(dialog.locator(".extra-review-meta time")).toHaveAttribute("datetime", submittedAt.toISOString());
  await expect(dialog.getByText(String(decisionRequest._id), { exact: true })).toBeVisible();
  await expect(dialog.getByRole("heading", { name: "Request history" })).toBeVisible();
  await expect(dialog.locator(".extra-sheet-courses .offering-course-emblem img")).toBeVisible();
  await expect(dialog.locator("details")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(review).toBeFocused();

  await review.click();
  await page.route(`**/api/extra-hours/${decisionRequest._id}/decision`, route =>
    route.fulfill({ status: 409, json: { message: "Try the decision again." } }), { times: 1 });
  const responseNote = dialog.getByLabel("Response note (required)");
  await responseNote.fill("The course is already scheduled for another term.");
  await dialog.getByRole("button", { name: "Reject", exact: true }).click();
  await expect(dialog.getByRole("alert")).toHaveText("Try the decision again.");
  await expect(responseNote).toHaveValue("The course is already scheduled for another term.");
  await dialog.getByRole("button", { name: "Reject", exact: true }).click();
  await expect(dialog.getByRole("heading", { name: "Coordinator response" })).toBeVisible();
  await expect(dialog.locator(".extra-sheet-history")).toContainText("Rejected");
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(coordinatorRow.getByRole("button", { name: "View request" })).toBeFocused();

  await page.getByRole("button", { name: /account/i }).click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await signIn(page, advisor.email, password);
  await mainNavigation(page).getByRole("link", { name: "Extra-hours requests", exact: true }).click();
  await page.getByRole("button", { name: /^Filters\b/ }).click();
  await page.getByRole("combobox", { name: "Decision", exact: true }).selectOption("pending");
  const view = page.getByRole("row").filter({ hasText: "Media Engineering" }).getByRole("button", { name: "View request" });
  await view.click();
  await expect(dialog.getByText(String(withdrawalRequest._id), { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Withdraw request", exact: true }).click();
  await expect(dialog.locator(".extra-sheet-history")).toContainText("Withdrawn");
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(view).toHaveCount(0);
  await expect(search).toBeFocused();

  const newRequest = page.getByRole("button", { name: "New request", exact: true });
  await newRequest.click();
  const composer = page.getByRole("dialog", { name: "New extra-hours request" });
  const findCourses = composer.getByRole("searchbox", { name: "Find courses" });
  await findCourses.fill("Machine Learning");
  await composer.getByRole("checkbox", { name: /Machine Learning/ }).check();
  await expect(composer.getByText("3 credit hours across 1 course")).toBeVisible();
  await findCourses.fill("Media Engineering");
  await expect(composer.getByRole("button", { name: "Remove Machine Learning" })).toBeVisible();
  await composer.getByRole("button", { name: "Remove Machine Learning" }).click();
  await expect(composer.getByRole("button", { name: "Submit for review" })).toBeDisabled();
  await expect(findCourses).toBeFocused();
  await composer.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(composer).toHaveCount(0);
  await expect(newRequest).toBeFocused();
});

test("My submitted plans shows every course in a multi-term submission", async ({ page }) => {
  const winter = await auditTerm();
  const passwordHash = await bcrypt.hash(password, 4);
  const [spring, advisor, courses] = await Promise.all([
    AcademicTerm.create({
      code: "PLAN32", academicYear: "2031/2032", season: "spring",
      termStart: "2032-03-01", termEnd: "2032-07-30", teachingStart: "2032-03-07", teachingEnd: "2032-07-01",
      registrationStart: "2032-02-15", registrationEnd: "2032-03-06", advisingDeadline: "2032-03-12", wholeScheduleSwapDeadline: "2032-03-18",
    }),
    User.create({ fullName: "Plan Advisor", role: "advisor", email: "plan.advisor@guc.edu.eg", passwordHash }),
    Course.create([
      { code: "PLAN301", name: "Digital Design", creditHours: 3, courseType: "core" },
      { code: "PLAN401", name: "Software Design", creditHours: 4, courseType: "core" },
    ]),
  ]);
  const student = await auditAdvisingStudent({
    fullName: "Plan Student", email: "plan.student@student.guc.edu.eg", studentId: "46-00889",
    assignedAdvisor: advisor._id, passwordHash,
  });
  await GraduationPlan.create({
    student: student._id, advisor: advisor._id, status: "submitted", submittedAt: new Date("2030-09-07T09:30:00Z"),
    termPlans: [{ term: winter._id, courses: [courses[0]._id] }, { term: spring._id, courses: [courses[1]._id] }],
  });
  await page.goto(baseURL);
  await signIn(page, advisor.email, password);
  await mainNavigation(page).getByRole("link", { name: "My submitted plans", exact: true }).click();
  const plan = page.getByRole("region", { name: "Submitted plan" });
  await expect(plan.getByRole("heading", { name: "Winter 2030/2031" })).toBeVisible();
  await expect(plan.getByText("Digital Design", { exact: true })).toBeVisible();
  await expect(plan.getByRole("heading", { name: "Spring 2031/2032" })).toBeVisible();
  await expect(plan.getByText("Software Design", { exact: true })).toBeVisible();
  await expect(page.locator('time[datetime="2030-09-07T09:30:00.000Z"]')).toBeVisible();
});

test("Req 92, 94, 102, 120: confirm, download and cancel an installment charge through the Portal", async ({ page }) => {
  const term = await auditTerm();
  const passwordHash = await bcrypt.hash(password, 4);
  const [advisor, coordinator] = await User.create([
    { fullName: "Reversal Advisor", role: "advisor", email: "reversal.advisor@guc.edu.eg", passwordHash },
    { fullName: "Reversal Coordinator", role: "coordinator", email: "reversal.coordinator@guc.edu.eg", passwordHash },
  ]);
  const studentEmail = "reversal.audit@student.guc.edu.eg";
  const student = await auditAdvisingStudent({
    email: studentEmail, fullName: "Reversal Student", studentId: "46-00102", passwordHash, assignedAdvisor: advisor._id,
  });
  const course = await Course.create({ code: "CSEN902", name: "Reversal Audit Course", creditHours: 3, courseType: "core" });
  await CourseOffering.create({
    course: course._id, term: term._id, isPublished: true,
    instructors: [{ fullName: "Reversal Test Instructor" }], eligibleGroups: [{ major: student.major }],
    slots: [{ componentType: "lecture", groupNumber: "1", day: "Monday", startMinute: 480, endMinute: 540, room: "Audit", capacity: 20 }],
  });
  const request = await ExtraHoursRequest.create({
    student: student._id, advisor: advisor._id, term: term._id,
    courses: [{ course: course._id, hours: 3, isRepeated: false, pricePerHour: 800, subtotal: 2400 }],
    requestedHours: 3, totalCost: 2400, decisionStatus: "approved", settlementStatus: "awaitingChoice",
    eligibilitySnapshot: { standardAllowance: 30, hoursBeforeRequest: 30, hoursAfterRequest: 33, isProbation: false, graduatingWithinOneYear: false },
  });
  await page.goto(baseURL);
  await signIn(page, studentEmail, password);
  await mainNavigation(page).getByRole("link", { name: "Extra-hours requests", exact: true }).click();
  await page.getByRole("button", { name: "Add to next installment", exact: true }).click();
  const history = page.getByRole("region", { name: "Payments and deferred charges" });
  await expect(history).toContainText(/Installment INST-/);
  const charge = await FinancialTransaction.findOne({ extraHoursRequest: request._id, kind: "deferredCharge" });
  expect(charge.installmentId).toBeTruthy();
  const installmentRef = `INST-${charge.installmentId}`;
  await expect(history).toContainText(installmentRef);
  const downloading = page.waitForEvent("download");
  await history.getByRole("button", { name: "Download PDF" }).click();
  expect((await downloading).suggestedFilename()).toMatch(/^deferred-payment-confirmation/);

  await page.getByRole("button", { name: /account/i }).click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await signIn(page, coordinator.email, password);
  await mainNavigation(page).getByRole("link", { name: "Financial records", exact: true }).click();
  const row = page.getByRole("row", { name: new RegExp(charge.deferredChargeReference) })
    .filter({ has: page.getByRole("button", { name: /^View$/ }) });
  await row.getByRole("button", { name: "View", exact: true }).click();
  const details = page.getByRole("dialog");
  await expect(details).toContainText(installmentRef);
  await details.getByRole("button", { name: "Close", exact: true }).last().click();
  await row.getByRole("button", { name: "Request cancellation" }).click();
  let dialog = page.getByRole("dialog", { name: "Request charge cancellation" });
  await dialog.getByLabel(/reason/i).fill("Course no longer needed");
  await dialog.getByRole("button", { name: "Submit request" }).click();
  await row.getByRole("button", { name: "Cancel charge" }).click();
  dialog = page.getByRole("dialog", { name: "Cancel deferred charge" });
  await expect(dialog.getByLabel(/reason/i)).toHaveValue("Course no longer needed");
  await dialog.getByRole("button", { name: "Confirm cancellation" }).click();
  await expect.poll(async () => (await FinancialTransaction.findById(charge._id)).status).toBe("cancelled");
  const reversal = await FinancialReversalRequest.findOne({ originalTransaction: charge._id });
  expect(reversal.status).toBe("completed");
  await expect(row.getByRole("button", { name: "Cancel charge" })).toHaveCount(0);
  await page.getByRole("link", { name: /^Notifications(?:, \d+ unread)?$/ }).click();
  await expect(page.getByRole("main")).toContainText("Financial reversal requested");
});

test("Coordinator schedule folders open the selected student and term across reloads", async ({ page }) => {
  const term = await auditTerm();
  const passwordHash = await bcrypt.hash(password, 4);
  const coordinator = await User.create({ role: "coordinator", email: "folders.coordinator@guc.edu.eg", fullName: "Folder Coordinator", passwordHash });
  const student = await auditAdvisingStudent({ fullName: "Folder Student", email: "folders.student@student.guc.edu.eg", studentId: "45-00019", passwordHash });
  await StudentSchedule.create({ student: student._id, term: term._id, scheduleType: "advising", status: "draft", createdBy: coordinator._id });
  const prerequisite = await Course.create({ code: "FDR101", name: "Draft Prerequisite", creditHours: 3, courseType: "core" });
  const unavailable = await Course.create({ code: "FDR201", name: "Draft Follow-on Course", creditHours: 3, courseType: "core", prerequisites: [prerequisite._id] });
  await CourseOffering.create({
    course: unavailable._id, term: term._id, isPublished: true, instructors: [{ fullName: "Draft Audit Instructor" }],
    eligibleGroups: [{ major: "CS", semester: 5 }],
    slots: [{ componentType: "lecture", groupNumber: "1", day: "Sunday", room: "Hall 1", startMinute: 540, endMinute: 630, capacity: 20 }],
  });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.addInitScript(() => {
    window.folderArrivals = [];
    document.addEventListener("animationstart", event => {
      if (event.animationName === "folder-shelve") {
        window.folderArrivals.push(event.target.closest(".draft-file").href);
      }
    });
  });
  // Hold the roster until the shell has finished loading its independent account data.
  let releaseRoster;
  const rosterGate = new Promise(resolve => { releaseRoster = resolve; });
  await page.route("**/api/schedules/students", async route => {
    const response = await route.fetch();
    await rosterGate;
    await route.fulfill({ response });
  });
  await page.goto(baseURL);
  await signIn(page, coordinator.email, password);
  await expect(page.locator("[data-sidebar-term]")).toHaveText("Winter 2030/2031");
  await expect(page.locator(".module-intro .workspace-term")).toHaveText("Winter 2030/2031");
  releaseRoster();
  const folder = page.getByRole("link", { name: /Folder Student.*Draft.*45-00019/ });
  await expect(folder).toBeVisible();
  const folderUrl = await folder.evaluate(element => element.href);
  await expect.poll(() => page.evaluate(() => window.folderArrivals)).toContain(folderUrl);
  await folder.click();
  expect(new URL(page.url()).searchParams.get("student")).toBe(String(student._id));
  expect(new URL(page.url()).searchParams.get("term")).toBe(term.code);
  await page.reload();
  const editorContext = page.getByRole("region", { name: "Student and draft" });
  await expect(editorContext.getByRole("heading", { name: "Folder Student", exact: true })).toBeVisible();
  await expect(editorContext).toContainText("45-00019");
  await expect(editorContext).toContainText("Winter 2030/2031");
  const unavailableCourses = page.getByRole("region", { name: "Unavailable courses", exact: true });
  await unavailableCourses.getByRole("button", { name: /Unavailable courses/ }).click();
  await expect(unavailableCourses.getByRole("listitem").filter({ hasText: unavailable.name })).toContainText(/Draft Follow-on Course\s*FDR201\s*Complete first\s*FDR101/);
  await page.getByRole("button", { name: /Back to students/ }).click();
  await expect(page.getByRole("heading", { name: "Student schedules", exact: true })).toBeVisible();
  expect(new URL(page.url()).searchParams.has("student")).toBe(false);
  const row = page.getByRole("row", { name: /Folder Student/ });
  await page.setViewportSize({ width: 1440, height: 900 });
  await row.getByRole("button", { name: /More actions/ }).click();
  await expect(row.getByRole("button", { name: "View schedule" })).toBeVisible();
  const placement = () => row.evaluate((studentRow) => {
    const secondary = studentRow.querySelector(".record-menu:popover-open > button");
    if (!secondary) return null;
    const reveal = secondary.getBoundingClientRect();
    const primary = studentRow.querySelector(".roster-actions > .outline-button").getBoundingClientRect();
    const status = studentRow.querySelector(".status-pill").getBoundingClientRect();
    const register = studentRow.closest(".schedule-register");
    if (Math.abs(reveal.width - primary.width) >= 1 || Math.abs(reveal.height - primary.height) >= 1
      || reveal.bottom > studentRow.getBoundingClientRect().bottom
      || register.scrollWidth !== register.clientWidth || register.scrollHeight !== register.clientHeight) return null;
    if (Math.abs(reveal.top - primary.top) < 1 && reveal.left > status.right && reveal.right < primary.left) return "side";
    if (reveal.top > primary.bottom && Math.abs(reveal.left - primary.left) < 1) return "stacked";
    return null;
  });
  await expect.poll(placement).toBe("side");
  await page.setViewportSize({ width: 1060, height: 900 });
  await expect.poll(placement).toBe("stacked");
  await page.setViewportSize({ width: 390, height: 900 });
  await expect.poll(placement).toBe("stacked");
});

test("Catalogue editing preserves filtered prerequisites, seasons and legacy major lines", async ({ page }) => {
  const first = await Course.create({ code: "PRQ801", name: "First prerequisite", creditHours: 3, courseType: "core" });
  const second = await Course.create({ code: "PRQ802", name: "Second prerequisite", creditHours: 3, courseType: "core" });
  const course = await Course.create({
    code: "CAT803", name: "Course for catalogue editing", creditHours: 5, courseType: "core",
    facultyMajors: ["CS\\nDMET"], prerequisites: [first._id], offeringSeasons: ["winter"],
  });
  await page.goto(baseURL + "/portal-studio/index.html?page=courses");
  await signIn(page, "regression@guc.edu.eg", password);
  await page.getByRole("searchbox", {name:"Search courses"}).fill(course.code);
  await page.getByRole("button", {name:`View course ${course.code} · ${course.name}`}).click();
  const sheet = page.getByRole("dialog");
  await expect(sheet).toContainText(first.name);
  await sheet.getByRole("button", {name:"Edit course"}).click();
  await sheet.getByRole("button", {name:"Curriculum placement"}).click();
  const selectedMajors = sheet.getByRole("list", { name: "Selected majors" });
  await expect(selectedMajors.getByRole("listitem")).toHaveCount(2);
  await selectedMajors.getByRole("button", { name: "Remove DMET" }).click();
  await sheet.getByRole("combobox", { name: "Majors" }).selectOption("DMET");
  await expect(selectedMajors.getByRole("listitem")).toHaveCount(2);
  await expect(sheet.getByRole("searchbox", {name:"Find a prerequisite"})).toBeHidden();
  await sheet.getByRole("button", {name:/^Prerequisites/}).click();
  await sheet.getByRole("searchbox", {name:"Find a prerequisite"}).fill(second.code);
  const prerequisite = page.getByRole("checkbox", {name:/PRQ802/});
  await prerequisite.focus();
  await page.keyboard.press("Space");
  await sheet.getByRole("button", {name:"Teaching and availability"}).click();
  await sheet.getByRole("checkbox", {name:"Spring", exact:true}).check();
  await page.getByRole("button", {name:"Save changes"}).click();
  await expect(sheet).toHaveCount(0);
  const saved = await Course.findById(course._id);
  expect(saved.prerequisites.map(String)).toEqual([String(first._id), String(second._id)]);
  expect(saved.facultyMajors).toEqual(["CS", "DMET"]);
  expect(saved.offeringSeasons).toEqual(["winter", "spring"]);
  const deleteCourse = page.getByRole("button", { name: "Delete course CAT803" });
  await deleteCourse.click();
  await expect(sheet).toContainText(course.name);
  await sheet.getByRole("button", { name: "Cancel" }).click();
  await expect(deleteCourse).toBeFocused();
  const dependent = await Course.create({
    code: "CAT804", name: "Dependent course", creditHours: 4, courseType: "core", prerequisites: [course._id],
  });
  await deleteCourse.click();
  const confirm = sheet.getByRole("button", { name: "Delete course", exact: true });
  try {
    await confirm.click();
    await expect(sheet.getByRole("alert")).toContainText(/prerequisite/i);
    expect(await Course.exists({ _id: course._id })).toBeTruthy();
  } finally {
    await Course.deleteOne({ _id: dependent._id });
  }
  await confirm.click();
  await expect(sheet).toHaveCount(0);
  expect(await Course.findById(course._id)).toBeNull();
});

test("Course offering major dropdowns preserve multiple eligibility rows", async ({ page }) => {
  const term = await auditTerm();
  const course = await Course.create({
    code: "MAJ801", name: "Eligible groups course", creditHours: 3, courseType: "core",
    facultyMajors: ["Systems Engineering"],
  });
  await page.goto(baseURL + "/portal-studio/index.html?page=offerings");
  await signIn(page, "regression@guc.edu.eg", password);
  await page.getByRole("button", { name: "Create offering", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Create course offering" });
  const courses = editor.getByRole("combobox", { name: "Course", exact: true });
  await courses.selectOption(String(course._id));
  const groups = editor.getByRole("group", { name: "Eligible student groups" });
  await groups.getByRole("button", { name: "Add eligible group" }).click();
  await groups.getByRole("combobox", { name: "Major" }).selectOption("Systems Engineering");
  await groups.getByRole("spinbutton", { name: "Semester" }).fill("5");
  await groups.getByRole("textbox", { name: "Study group" }).fill("G3");
  await editor.getByLabel("Start", { exact: true }).fill("16:00");
  await editor.getByLabel("End", { exact: true }).fill("17:00");
  await editor.getByLabel("Room", { exact: true }).fill("MAJ801");
  await editor.getByRole("button", { name: /^Create offering/ }).click();
  await expect(editor).toHaveCount(0);

  const offeringRow = page.getByRole("row").filter({ hasText: course.code });
  await offeringRow.getByRole("button", { name: "Manage", exact: true }).click();
  const manage = page.getByRole("dialog", { name: `${course.code} · Manage` });
  const editGroups = manage.getByRole("group", { name: "Eligible student groups" });
  await expect(editGroups.getByRole("combobox", { name: "Major" })).toHaveValue("Systems Engineering");
  await editGroups.getByRole("button", { name: "Add eligible group" }).click();
  await editGroups.getByRole("combobox", { name: "Major" }).last().selectOption("DMET");
  await manage.getByRole("button", { name: "Save offering details" }).click();
  await expect(manage).toHaveCount(0);
  const saved = await CourseOffering.findOne({ course: course._id, term: term._id }).lean();
  expect(saved.eligibleGroups).toEqual([
    { major: "Systems Engineering", semester: 5, studyGroup: "G3" },
    { major: "DMET" },
  ]);
});

test("Coordinator can read ranked preferences, change term and review a removal request", async ({page, browser}) => {
  const passwordHash = await bcrypt.hash(password, 4);
  const [coordinator, advisor] = await User.create([
    {fullName:"Schedule Review Coordinator", email:"schedule.review@guc.edu.eg", role:"coordinator", passwordHash},
    {fullName:"Schedule Review Advisor", email:"schedule.advisor@guc.edu.eg", role:"advisor", passwordHash},
  ]);
  const student = await auditAdvisingStudent({fullName:"Schedule Review Student", email:"schedule.review@student.guc.edu.eg", studentId:"49-00805", assignedAdvisor:advisor._id, passwordHash});
  const anotherStudent = await auditAdvisingStudent({fullName:"Schedule Preferences Student", email:"schedule.preferences@student.guc.edu.eg", studentId:"49-00825", passwordHash});
  const term = await auditTerm();
  const alternate = await AcademicTerm.create({ ...term.toObject(), _id:new mongoose.Types.ObjectId(), code:"CATALT", season:"spring", isActive:false });
  const submission = await SchedulingPreference.create({student:student._id, term:term._id, preferredDays:[{day:"Thursday",priority:4},{day:"Monday",priority:1}], preferredTimes:[{startMinute:390,endMinute:465,priority:3}], note:"Please keep the morning lab."});
  const course = await Course.create({code:"CAT805", name:"Research Methods", creditHours:3, courseType:"core"});
  const removal = await MandatoryCourseRemovalRequest.create({student:student._id, advisor:advisor._id, term:term._id, course:course._id, reason:"other", explanation:"Review this requirement against the transfer record."});
  let releasePreferences;
  const preferencesReady = new Promise(resolve => { releasePreferences = resolve; });
  await page.route(`**/api/identity/students/${student._id}/preferences?*`, async route => {
    await preferencesReady;
    await route.continue();
  }, { times: 1 });
  await page.goto(baseURL + `/portal-studio/index.html?page=preferences&student=${student.studentId}&term=${term.code}`);
  await signIn(page, coordinator.email, password);
  try {
    await expect(page.getByRole("status", { name: "", exact: true }).filter({ hasText: "Loading saved preferences" })).toBeVisible();
    await expect(page.getByRole("heading", { name: /find a student to review|choose an academic term|no preferences submitted/i })).toHaveCount(0);
  } finally {
    releasePreferences();
  }
  await expect(page.locator(".preference-reading")).toContainText("Please keep the morning lab.");
  await expect(page.locator(".preference-reading time")).toHaveAttribute("datetime", submission.updatedAt.toISOString());
  await page.getByRole("button", {name:"Change student",exact:true}).click();
  const studentSearch = page.getByLabel("Find advising student");
  await expect(studentSearch).toBeFocused();
  await expect(studentSearch).toBeEmpty();
  const roster = page.getByRole("list", {name:"Advising students"});
  await expect(roster).toHaveCount(0);
  const searchEntry = await studentSearch.boundingBox();
  await page.getByRole("button", {name:"Find student"}).click();
  await expect(roster.getByRole("listitem").filter({hasText:student.studentId})).toBeVisible();
  await expect(roster.getByRole("listitem").filter({hasText:anotherStudent.studentId})).toBeVisible();
  await expect.poll(async () => (await studentSearch.boundingBox()).y).toBeLessThan(searchEntry.y - 60);
  await studentSearch.fill("Schedule Review");
  await studentSearch.press("Enter");
  const matches = page.getByRole("list", { name: "Matching students" });
  await expect(matches.getByRole("listitem").filter({ hasText: student.studentId })).toHaveCSS("animation-name", "preference-card-land");
  await studentSearch.fill(student.studentId);
  await page.getByRole("button", {name:"Find student"}).click();
  const selection = page.locator(".preference-student-selected");
  await expect(selection).toContainText(student.studentId);
  await expect(selection).toContainText("schedule.review@student.guc.edu.eg");
  await expect(selection.getByRole("button", {name:"Change student",exact:true})).toBeVisible();
  await page.getByLabel("Academic term").selectOption(String(term._id));
  await expect(page.locator(".preference-reading")).toContainText("Please keep the morning lab.");
  const teachingWeek = page.getByRole("list", {name:"Teaching week"});
  const monday = teachingWeek.getByRole("listitem").filter({hasText:"Monday"});
  const thursday = teachingWeek.getByRole("listitem").filter({hasText:"Thursday"});
  await expect(monday).toContainText("Preferred");
  await expect(monday).toContainText("Priority #1");
  await expect(thursday).toContainText("Preferred");
  await expect(thursday).toContainText("Priority #4");
  const thursdayButton = thursday.getByRole("button");
  await thursdayButton.press("Enter");
  await expect(thursdayButton).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".preference-day-reading")).toContainText("Priority #4");
  const teachingTimes = page.getByRole("list", {name:"Preferred times, highest priority first"});
  await expect(teachingTimes).toContainText("06:30–07:45");
  await expect(teachingTimes.getByRole("listitem")).toContainText("Priority #3");
  await page.getByLabel("Academic term").selectOption(String(alternate._id));
  await expect(page.getByRole("heading", {name:"No preferences submitted"})).toBeVisible();
  await expect(page.locator(".preference-reading time")).toHaveCount(0);
  await page.getByRole("button", {name:"Create or update draft schedule"}).click();
  await expect(page.getByRole("heading", {name:"Advising draft schedule"})).toBeVisible();
  await expect(page.locator(".draft-summary")).toContainText("No draft exists for this term");
  await mainNavigation(page).getByRole("link", {name:"Schedule preferences"}).click();
  await expect(page).toHaveURL(url => !url.searchParams.has("student") && !url.searchParams.has("term"));
  await expect(page.getByLabel("Find advising student")).toBeVisible();
  await mainNavigation(page).getByRole("link", {name:"Course removals"}).click();
  const removalSearch = page.getByRole("searchbox", {name:"Search student, ID, course, or advisor"});
  await removalSearch.fill(student.studentId);
  const courseButton = page.getByRole("button", {name:"View course Research Methods"});
  await courseButton.click();
  await expect(page.getByRole("dialog", {name:"Research Methods"}).getByRole("heading", {name:"Prerequisites"})).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(courseButton).toBeFocused();
  const studentButton = page.getByRole("button", {name:"Open profile for Schedule Review Student"});
  await studentButton.click();
  await expect(page.getByRole("dialog", {name:"Schedule Review Student"})).toContainText("schedule.review@student.guc.edu.eg");
  await page.getByRole("dialog").getByRole("button", {name:"Close",exact:true}).click();
  await expect(studentButton).toBeFocused();
  await expect(removalSearch).toHaveValue(student.studentId);
  const viewRemoval = page.getByRole("button", {name:"View Details"});
  await viewRemoval.click();
  await expect(page.getByRole("dialog").getByRole("heading", {name:"Advisor explanation"})).toBeVisible();
  await expect(page.getByRole("dialog")).toContainText(removal.explanation);
  await page.getByRole("dialog").getByRole("button", {name:"Make decision"}).click();
  const decision = page.getByRole("dialog", {name:"Decide course removal"});
  await expect(decision).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(viewRemoval).toBeFocused();
  const makeDecision = page.getByRole("button", {name:"Make decision"});
  await makeDecision.click();
  await decision.getByRole("button", {name:"Cancel", exact:true}).click();
  await expect(makeDecision).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(decision.getByRole("button", {name:"Save decision"})).toBeDisabled();
  const approve = decision.getByRole("radio", {name:"Approve", exact:true});
  await approve.check();
  await expect(decision.getByRole("button", {name:"Approve removal"})).toBeDisabled();
  await approve.press("ArrowDown");
  await expect(decision.getByRole("radio", {name:"Reject", exact:true})).toBeChecked();
  const reject = decision.getByRole("button", {name:"Reject request"});
  await expect(reject).toBeDisabled();
  await decision.getByRole("textbox", {name:"Decision note (required)"}).fill("The transfer record does not cover this course.");
  await reject.click();
  await expect(decision).toHaveCount(0);
  await expect(makeDecision).toHaveCount(0);
  expect((await MandatoryCourseRemovalRequest.findById(removal._id)).status).toBe("rejected");

  const advisorPage = await browser.newPage();
  try {
    await advisorPage.goto(baseURL + "/portal-studio/index.html?page=advising");
    await signIn(advisorPage, advisor.email, password);
    await advisorPage.getByRole("searchbox", {name:"Search students"}).fill(student.studentId);
    const advisorRow = advisorPage.getByRole("row").filter({ hasText: student.studentId });
    await expect(advisorRow.getByRole("button", { name: "Academic records", exact: true })).toBeVisible();
    const more = advisorRow.getByRole("button", { name: /More actions for/ });
    await more.press("Enter");
    for (const name of ["Advising details", "Request course removal", "Graduation plan", "Schedule preferences"]) {
      await expect(advisorRow.getByRole("button", { name, exact: true })).toBeVisible();
    }
    await expect(advisorRow.getByRole("button", { name: /assign advisor/i })).toHaveCount(0);
    await advisorRow.getByRole("button", { name: "Advising details", exact: true }).click();
    await expect(advisorPage.getByRole("dialog", { name: "Advising details" })).toContainText(student.studentId);
    await advisorPage.keyboard.press("Escape");
    await more.click();
    await advisorRow.getByRole("button", { name: "Schedule preferences", exact: true }).click();
    await expect(advisorPage.locator(".preference-student-selected")).toContainText(student.studentId);
    await advisorPage.getByLabel("Academic term").selectOption(String(term._id));
    await expect(advisorPage.locator(".preference-reading blockquote")).toHaveText(submission.note);
    await expect(advisorPage.getByRole("button", {name:"Save preferences"})).toHaveCount(0);
    await advisorPage.getByRole("button", {name:"Change student",exact:true}).click();
    await advisorPage.getByLabel("Find advising student").press("Enter");
    const assigned = advisorPage.getByRole("list", {name:"Assigned students"});
    await expect(assigned.getByRole("listitem").filter({hasText:student.studentId})).toBeVisible();
    await expect(assigned.getByRole("listitem").filter({hasText:anotherStudent.studentId})).toHaveCount(0);
  } finally {
    await advisorPage.close();
  }
});

test("Populated schedule activity survives a temporary profile outage, sidebar navigation and reload", async ({page}) => {
  const coordinator = await User.create({fullName:"Activity Coordinator",role:"coordinator",email:"activity.reader@guc.edu.eg",passwordHash:await bcrypt.hash(password,4)});
  const term = await auditTerm();
  const student = await auditAdvisingStudent({fullName:"Activity Student",studentId:"49-00806",email:"activity.row@student.guc.edu.eg",passwordHash:coordinator.passwordHash});
  await ScheduleActivity.create({
    student:student._id, term:term._id, schedule:new mongoose.Types.ObjectId(), action:"processed", scheduleVersion:4,
    actor:coordinator._id, actorName:coordinator.fullName, actorEmail:coordinator.email, actorRole:coordinator.role,
  });
  await page.goto(baseURL);
  await signIn(page, coordinator.email, password);
  const nav = mainNavigation(page);
  await nav.getByRole("link", { name:"Student schedules", exact:true }).click();
  await expect(page.getByRole("heading", { name:"Student schedules",exact:true })).toBeVisible();
  await page.route("**/api/identity/profile", route => route.fulfill({status:503,json:{message:"Service temporarily unavailable"}}), {times:1});
  await nav.getByRole("link", { name:"Schedule activity", exact:true }).click();
  await expect(page.locator(".activity-entry")).toContainText(coordinator.fullName);
  await page.route("**/api/identity/profile", route => route.fulfill({status:503,json:{}}), {times:2});
  await page.reload();
  await page.getByRole("button", { name:"Try again" }).click();
  await expect(page.locator(".activity-entry")).toContainText("Version 4");
  await page.reload();
  await expect(page.locator(".activity-entry")).toContainText("Schedule processed");
});

test("Req 122: group student workflows and open individual requests without expanding a row", async ({ page }) => {
  const coordinator = await User.create({
    fullName: "Inbox Coordinator", role: "coordinator", email: "inbox.coordinator@guc.edu.eg", passwordHash: await bcrypt.hash(password, 4),
  });
  const requests = Array.from({ length: 9 }, (_, index) => ({
    id: String(index), type: "extraHours", requestedHours: index + 1, status: "pending", updatedAt: "2026-05-20T12:00:00Z",
  }));
  const student = {
    id: "sample", fullName: "Nour Adel", studentId: "27-00041", studentType: "advising", workflowStatus: "pendingApproval",
    blockingStep: "Resolve pending coordinator approval", lastUpdatedAt: requests[0].updatedAt,
    assignedAdvisor: { id: "advisor", fullName: "Dr. Amal Ali", email: "amal@guc.edu.eg" }, requests,
  };
  const normal = {
    id: "normal", fullName: "Salma Adel", studentId: "27-00042", studentType: "normal", workflowStatus: "swapCompleted",
    requests: [{ id: "swap", type: "wholeScheduleSwap", status: "completed" }],
  };
  let pendingLoads = 0;
  await page.route("**/api/admin/pending-work", route => {
    pendingLoads += 1;
    return route.fulfill({ json: {
      students: [student, normal, { ...normal, id: "other", studentId: "27-00043", fullName: "Alya Ali", workflowStatus: "notStarted", requests: [] }],
      groups: { requestType: { extraHours: 9, wholeScheduleSwap: 1, financialReversal: 0 } },
    } });
  });
  await page.route("**/api/admin/pending-work", route => route.fulfill({ status: 503, json: { message: "Pending work is temporarily unavailable" } }), { times: 1 });
  await page.goto(baseURL + "/?page=pending-work&role=coordinator");
  await signIn(page, coordinator.email, password);
  await page.getByRole("button", { name: "Try again" }).click();
  for (const groupName of ["Advising students", "Normal students"]) {
    const register = page.locator(".workflow-group").filter({ has: page.getByRole("heading", { name: groupName, exact: true }) });
    await expect(register.getByRole("table", { name: `Student scheduling workflow · ${groupName}` }).getByRole("columnheader"))
      .toHaveText(["Student", "Schedule status", "Blocking step", "Requests"]);
  }
  await expect(page.getByRole("button", { name: "Refresh", exact: true })).toHaveCount(0);
  await expect(page.locator(".workflow-record")).toHaveCount(3);
  await expect(page.locator(".workflow-record").filter({hasText:"Alya Ali"})).toContainText("Not started");

  const grouping = page.getByRole("group", { name: "Group by" });
  await grouping.getByRole("button", { name: "Advisor" }).click();
  const advisorGroups = page.locator(".workflow-advisor");
  await expect(advisorGroups).toHaveCount(2);
  await expect(page.getByRole("table")).toHaveCount(0);
  const search = page.getByLabel("Search students or advisors");
  await search.fill(student.assignedAdvisor.email);
  const advisorRegister = advisorGroups.filter({ hasText: student.assignedAdvisor.fullName });
  const advisorBar = advisorRegister.locator("summary");
  await expect(advisorBar).toContainText("1 student");
  await advisorBar.focus();
  await page.keyboard.press("Enter");
  await expect(advisorRegister.getByRole("table")).toBeVisible();
  expect(await advisorBar.evaluate(heading => heading.getBoundingClientRect().bottom))
    .toBeLessThan(await advisorRegister.getByRole("columnheader", { name: "Student", exact: true }).evaluate(header => header.getBoundingClientRect().top));
  await expect(page.locator(".workflow-record")).toHaveCount(1);
  const openRequests = page.getByRole("button", {name:"View 9 requests for Nour Adel"});
  await openRequests.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("link", {name:"Review queue"})).toHaveCount(4);
  await dialog.getByRole("button", {name:"Next"}).click();
  await dialog.getByRole("button", {name:"Next"}).click();
  await expect(dialog).toContainText("9 extra credit hours");
  await expect(dialog.getByRole("link", {name:"Review queue"})).toHaveAttribute("href", /page=extra-hours/);
  await page.keyboard.press("Escape");
  await expect(openRequests).toBeFocused();
  await page.getByRole("button", {name:"View workflow for Nour Adel"}).click();
  await expect(dialog.getByText("Last workflow update")).toBeVisible();
  await dialog.getByRole("button", {name:"Close"}).click();

  await search.fill("");
  await grouping.getByRole("button", {name:"Request type"}).click();
  const requestType = page.getByLabel("Request type", {exact:true});
  await requestType.selectOption("wholeScheduleSwap");
  await page.getByRole("button", {name:"View whole-schedule swap for Salma Adel"}).click();
  await expect(dialog.getByText("Completed", {exact:true})).toBeVisible();
  await expect(dialog.getByRole("link")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await requestType.selectOption("financialReversal");
  await expect(page.getByRole("heading", {name:"No financial reversal requests"})).toBeVisible();
  await page.getByRole("button", {name:"Clear filters"}).click();
  await expect(page.getByRole("heading", {name:"No requests"})).toBeVisible();

  const nav = mainNavigation(page);
  await nav.getByRole("link", { name: "Course removals", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Course removals", exact: true })).toBeVisible();
  const loadsBeforeReturn = pendingLoads;
  await nav.getByRole("link", { name: "Pending work", exact: true }).click();
  await expect(page.locator(".workflow-record")).toHaveCount(3);
  expect(pendingLoads).toBeGreaterThan(loadsBeforeReturn);
});

test("Campus map opens directly, routes a scheduled tutorial and opens the exact court", async ({ page, context }) => {
  const term = await auditTerm();
  const admin = await User.findOne({ role: "administrator" });
  const student = await auditAdvisingStudent({
    email: "map.student@student.guc.edu.eg", fullName: "Campus Map Student", studentId: "46-00601",
    passwordHash: await bcrypt.hash(password, 4),
  });
  const course = await Course.create({ code: "MAP601", name: "Campus Map Tutorial", creditHours: 3, courseType: "core" });
  const offering = await CourseOffering.create({
    course: course._id, term: term._id, isPublished: true, instructors: [{ fullName: "Map Instructor" }],
    eligibleGroups: [{ major: "CS", semester: 5 }],
    slots: [{ componentType: "tutorial", groupNumber: "T1", day: "Sunday", room: "B1.21", startMinute: 750, endMinute: 825, capacity: 20 }],
  });
  await StudentSchedule.create({
    student: student._id, term: term._id, scheduleType: "advising", status: "processed", createdBy: admin._id,
    courses: [{ course: course._id, courseOffering: offering._id, creditHoursSnapshot: 3,
      slots: [{ componentType: "tutorial", courseOffering: offering._id, slotGroupId: offering.slots[0]._id }] }],
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(baseURL + "/portal-studio/index.html?page=campus-map");
  await signIn(page, "map.student@student.guc.edu.eg", password);
  const drawing = page.locator(".campus-drawing");
  await expect(drawing).toBeVisible();
  await page.clock.setFixedTime(new Date("2030-09-08T06:00:00Z"));
  await page.reload();

  await expect(drawing).toBeVisible();
  await expect(page.locator(".campus-next")).toContainText("MAP601 · B1.21");
  await expect(page.locator(".campus-next")).toContainText("Today at 12:30 Cairo time");
  await page.getByRole("button", { name: "3D", exact: true }).click();
  await expect(drawing).toHaveAttribute("data-perspective", "3D");
  expect(await drawing.locator(".campus-wall").count()).toBeGreaterThan(20);
  const previousView = await drawing.getAttribute("viewBox");
  await page.getByRole("button", { name: "Rotate left" }).click();
  await expect(drawing).not.toHaveAttribute("viewBox", previousView);

  await page.getByRole("button", { name: "Directions to tutorial" }).click();
  await expect(page.getByLabel("Start from")).toBeFocused();
  await expect(page.locator(".campus-route-panel")).toContainText("To B1.21");
  await expect(page.locator(".campus-destination")).toContainText("Floor unverified");
  await page.getByLabel("Start from").selectOption("gate-1");
  await expect(drawing.locator(".campus-route")).toBeVisible();
  await expect(page.locator(".campus-route-result")).toContainText("mapped building entrance");
  await page.getByRole("button", { name: "Show full route" }).click();
  await page.screenshot({ path: test.info().outputPath("tutorial-directions.png"), fullPage: true });

  // A denied position must still leave a usable manual start, with no stale error.
  await page.evaluate(() => {
    const original = navigator.geolocation.getCurrentPosition;
    navigator.geolocation.getCurrentPosition = (_success, error) => {
      navigator.geolocation.getCurrentPosition = original;
      error({ code: 1 });
    };
  });
  await page.locator(".campus-route-panel").getByRole("button", { name: "Use my location" }).click();
  await expect(page.getByText(/Location access was denied/)).toBeVisible();
  await page.getByRole("button", { name: "Pick on map" }).click();
  await expect(page.getByText(/Location access was denied/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Pick on map" })).toHaveAttribute("aria-pressed", "true");
  const routeStart = await drawing.locator(".campus-route").evaluate(path => {
    const point = path.getPointAtLength(0);
    const screen = new DOMPoint(point.x, point.y).matrixTransform(path.getScreenCTM());
    return { x: screen.x, y: screen.y };
  });
  await page.mouse.click(routeStart.x, routeStart.y);
  await expect(page.getByLabel("Start from")).toHaveValue("position");
  await expect(page.getByLabel("Start from")).toContainText("Dropped pin");
  await expect(drawing.locator(".campus-route")).toBeVisible();

  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: 29.98438, longitude: 31.43988, accuracy: 8 });
  await drawing.locator("..").getByRole("button", { name: "Use my location" }).click();
  await expect(page.getByLabel("Start from")).toHaveValue("position");
  await expect(drawing.locator(".campus-position")).toBeVisible();
  await expect(drawing.locator(".campus-route")).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  const search = page.getByRole("searchbox", { name: "Find a room, place or TA" });
  await search.fill("Abdullah Khodary");
  await expect(search).toHaveCSS("outline-style", "none");
  await expect(page.getByRole("search")).toHaveCSS("outline-width", "2px");
  await expect(page.locator('body > [data-service-ink="focus"]')).toHaveCount(0);
  await expect(page.getByText("1 place shown", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /Abdullah Khodary.*B1\.322/i })).toBeInViewport();
  await page.getByRole("button", { name: "Clear search" }).click();
  await expect(search).toHaveValue("");
  await expect(search).toBeFocused();
  await page.getByRole("button", { name: "Halls", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Halls", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "All", exact: true }).click();
  await search.fill("Library");
  await expect(page.getByRole("button", { name: /Library.*C1.*Basement/ })).toBeInViewport();
  const expand = page.getByRole("button", { name: "Expand campus map" });
  const expandedMap = page.getByRole("dialog", { name: "Expanded campus map" });
  await expand.click();
  await expect(expandedMap).toBeVisible();
  await expect(expandedMap.getByRole("button", { name: "Back to directory" })).toBeFocused();
  expect((await drawing.boundingBox()).height).toBeGreaterThan(640);
  await page.keyboard.press("Tab");
  await expect(expandedMap.getByRole("searchbox")).toBeFocused();
  await expect(expandedMap.getByRole("search")).toHaveCSS("outline-width", "2px");
  await expandedMap.getByRole("searchbox").fill("Library");
  await expandedMap.getByRole("button", { name: /Library.*C1.*Basement/ }).click();
  await expect(drawing.locator(".campus-marker")).toBeVisible();
  await expect(expandedMap.getByRole("button", { name: /Library.*C1.*Basement/ })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(expandedMap).toHaveCount(0);
  await expect(expand).toBeFocused();
  await expect(page.locator(".campus-destination")).toContainText("Library");
  await expand.click();
  await expandedMap.getByRole("button", { name: "Back to directory" }).click();
  await search.clear();
  await page.getByRole("button", { name: "Clear selection" }).click();
  await page.getByRole("button", { name: "Reset map view" }).click();
  const mapAvailability = page.waitForResponse((response) => response.url().endsWith("/availability?space=court-1006852334") && response.ok());
  await drawing.getByRole("button", { name: "Football Court", exact: true }).click();
  expect((await (await mapAvailability).json()).space.id).toBe("court-1006852334");
  await page.getByRole("link", { name: "Reserve this court" }).click();
  await expect(page).toHaveURL(/space=court-1006852334/);
  await expect(page.getByRole("list", { name: "Hourly time slots" })).toBeVisible();
});

test("Production portal loads the campus map on demand and removes its styles when leaving", async ({ page }) => {
  const mapRequests = [];
  page.on("request", (request) => {
    if (/\/assets\/CampusMapPage-[^/]+\.js$/.test(request.url())) mapRequests.push(request.url());
  });
  await page.goto(baseURL + "/?page=space-reservations");
  await signIn(page, "regression@guc.edu.eg", password);
  await expect(page.getByRole("heading", { name: "Space reservations", exact: true })).toBeVisible();
  expect(mapRequests).toHaveLength(0);
  const nav = mainNavigation(page);
  await nav.getByRole("link", { name: "Campus map" }).click();
  await expect(page.locator(".campus-drawing")).toBeVisible();
  expect(mapRequests).toHaveLength(1);
  await expect(page.locator(".campus-page style")).toHaveCount(1);
  await nav.getByRole("link", { name: "Space reservations" }).click();
  await expect(page.getByRole("heading", { name: "Space reservations", exact: true })).toBeVisible();
  await expect(page.locator(".campus-page style")).toHaveCount(0);
});
