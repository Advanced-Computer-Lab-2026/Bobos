import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import bcrypt from "bcryptjs";
import express from "express";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import api from "../../apps/api/src/app.js";
import { StudentProfile, User } from "../../apps/api/src/models/identity.js";
import { SpaceBooking } from "../../apps/api/src/models/spaces.js";
import { seedSpaces } from "../../apps/api/src/seed/spaces.js";

const password = "BookingOnly123!";
let database;
let server;
let baseURL;
let booker;
let rival;

test.beforeAll(async () => {
  database = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(database.getUri());
  const passwordHash = await bcrypt.hash(password, 4);
  const users = await User.create([
    { fullName: "Booking Student", role: "normalStudent", email: "booking@student.guc.edu.eg", passwordHash },
    { fullName: "Rival Student", role: "advisingStudent", email: "rival@student.guc.edu.eg", passwordHash },
  ]);
  [booker, rival] = await StudentProfile.create([
    {
      user: users[0]._id, studentId: "27-81001", studentType: "normal",
      currentSemester: 5, gpa: 2.4, academicStanding: "goodAcademicStanding",
    },
    {
      user: users[1]._id, studentId: "27-81002", studentType: "advising", advisingReason: "failedCourses",
      currentSemester: 5, gpa: 2.1, academicStanding: "goodAcademicStanding",
    },
  ]);
  await seedSpaces();
  const app = express();
  app.use(api);
  app.use(express.static(fileURLToPath(new URL("../../apps/web/dist", import.meta.url))));
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  baseURL = `http://127.0.0.1:${server.address().port}`;
});

test.afterAll(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await mongoose.disconnect();
  if (database) await database.stop();
});

async function signIn(page, email) {
  await page.goto(baseURL);
  await page.getByLabel("University email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: /continue/i }).click();
  await page.getByRole("navigation", { name: "Main navigation" }).waitFor();
}

async function openBooking(page) {
  await page.getByRole("navigation", { name: "Main navigation" }).getByRole("link", { name: "Space reservations" }).click();
  await expect(page.getByRole("heading", { name: "Space reservations", level: 1 })).toBeVisible();
  await expect(page.getByRole("button", { name: "Reserve slot" }).or(page.locator(".space-booking-hint"))).toBeVisible();
}

const courtCard = (page) => page.locator(".space-card", { has: page.getByRole("heading", { name: "Court 1 · football" }) });
const freeSlot = (page) => courtCard(page).locator('.space-slot[data-state="free"]').first();

async function tokenOf(page) {
  return page.evaluate(() => localStorage.getItem("bobos.token"));
}

test("a student books a free court hour, sees the reservation, and the grid agrees", async ({ page }) => {
  await signIn(page, "booking@student.guc.edu.eg");
  await openBooking(page);

  // Tomorrow is always inside the booking window, so the grid has hours to pick.
  const days = page.locator(".space-day");
  await days.nth(1).click();
  await expect(days.nth(1)).toHaveAttribute("aria-pressed", "true");

  const slot = freeSlot(page);
  const label = await slot.locator(".space-slot-time").textContent();
  await slot.click();
  await expect(slot).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Reserve slot" }).click();

  const result = page.getByRole("dialog", { name: "Slot reserved" });
  await expect(result).toBeVisible();
  await expect(result.getByText("Open to every student")).toBeVisible();
  await expect(result.getByText("Reserved for you")).toBeVisible();
  const reference = (await result.locator(".space-result-facts dd").nth(2).textContent()).trim();
  expect(reference).toMatch(/^BK-[0-9A-F]{8}$/);

  await result.getByRole("button", { name: "View my reservations" }).click();
  const reservation = page.locator(".space-reservation").filter({ hasText: reference });
  await expect(reservation).toBeVisible();
  await expect(reservation).toContainText("Court 1 · football");
  await expect(reservation).toContainText(label.trim());

  await expect(courtCard(page).locator(".space-slot", { hasText: label.trim() }).first()).toHaveAttribute("data-state", "yours");
  const stored = await SpaceBooking.findOne({ student: booker._id, status: "confirmed" }).lean();
  expect(stored).not.toBeNull();
  expect(stored.reference).toBe(reference);
});

test("a slot taken by another student while the page is open is refused cleanly and the grid updates", async ({ page, browser }) => {
  await signIn(page, "booking@student.guc.edu.eg");
  await openBooking(page);
  await page.locator(".space-day").nth(1).click();

  const slot = freeSlot(page);
  const startMinute = await slot.getAttribute("data-start-minute");
  const label = (await slot.locator(".space-slot-time").textContent()).trim();
  const token = await tokenOf(page);
  const day = await page.locator(".space-day[aria-pressed='true']").getAttribute("data-date");
  const spaceId = await courtCard(page).getAttribute("data-space-id");
  expect(day).toBeTruthy();
  expect(spaceId).toBeTruthy();

  // The rival books the same hour in another browser while this page still shows it free.
  const rivalPage = await browser.newPage();
  try {
    await signIn(rivalPage, "rival@student.guc.edu.eg");
    const rivalToken = await tokenOf(rivalPage);
    const response = await page.request.post(`${baseURL}/api/spaces/${spaceId}/bookings`, {
      headers: { Authorization: `Bearer ${rivalToken}` },
      data: { date: day, startMinute: Number(startMinute) },
    });
    expect(response.status()).toBe(201);
  } finally {
    await rivalPage.close();
  }
  expect(token).toBeTruthy();

  await slot.click();
  await page.getByRole("button", { name: "Reserve slot" }).click();
  const conflict = page.getByRole("dialog", { name: "That slot is no longer free" });
  await expect(conflict).toBeVisible();
  await expect(conflict).toContainText("just booked by another student");
  await conflict.getByRole("button", { name: "Show the latest availability" }).click();
  await expect(conflict).toBeHidden();
  await expect(courtCard(page).locator(".space-slot", { hasText: label }).first()).toHaveAttribute("data-state", "taken");
});

test("cancelling returns the hour to the grid and keeps the record", async ({ page }) => {
  await signIn(page, "booking@student.guc.edu.eg");
  await openBooking(page);
  await page.locator(".space-day").nth(1).click();

  const reservation = page.locator(".space-reservation").filter({ hasText: "Court 1 · football" }).first();
  await expect(reservation).toBeVisible();
  const label = (await reservation.locator(".space-reservation-when span").textContent()).trim();
  await reservation.getByRole("button", { name: /^Cancel the booking/ }).click();

  const confirm = page.getByRole("dialog", { name: "Cancel this booking?" });
  await expect(confirm).toBeVisible();
  await expect(confirm).toContainText("The hour goes back to the grid");
  await confirm.locator(".paper-toss-button").click();

  const done = page.getByRole("dialog", { name: "Booking cancelled" });
  await expect(done).toBeVisible();
  await expect(done.getByText("Open to every student")).toBeVisible();
  await done.getByRole("button", { name: "Done" }).click();

  await expect(page.locator(".space-reservation").filter({ hasText: "Court 1 · football" }).first())
    .toContainText("Cancelled");
  await expect(courtCard(page).locator(".space-slot", { hasText: label }).first()).toHaveAttribute("data-state", "free");
  expect(await SpaceBooking.countDocuments({ student: booker._id, status: "confirmed" })).toBe(0);
});

test("unavailable hours cannot be selected and the closed day explains itself", async ({ page }) => {
  await signIn(page, "booking@student.guc.edu.eg");
  await openBooking(page);

  const disabled = courtCard(page).locator('.space-slot[data-state="taken"], .space-slot[data-state="passed"]');
  for (let index = 0; index < await disabled.count(); index += 1) {
    await expect(disabled.nth(index)).toBeDisabled();
  }

  const friday = page.locator(".space-day", { has: page.locator(".space-day-closed") }).first();
  if (await friday.count()) {
    await friday.click();
    await expect(page.locator(".space-card", { has: page.getByRole("heading", { name: "Room 2.14" }) }))
      .toContainText("closed on Fridays");
    await expect(page.locator(".space-card", { has: page.getByRole("heading", { name: "Court 1 · football" }) })
      .locator(".space-slot").first()).toBeVisible();
  }
});
