import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { test, expect } from "@playwright/test";
import bcrypt from "bcryptjs";
import express from "express";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import api from "../../apps/api/src/app.js";
import { createSmartSwapFixture } from "../../apps/api/src/seed/smart-swap-fixture.js";
import { WholeScheduleSwapRequest } from "../../apps/api/src/models/requests.js";
import { Notification } from "../../apps/api/src/models/communications.js";

let database, server, baseURL, fixture;
test.beforeAll(async () => {
  database = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(database.getUri());
  await Promise.all([WholeScheduleSwapRequest.init(), Notification.init()]);
  const app = express();
  app.use(api);
  app.use(express.static(fileURLToPath(new URL("../../apps/web/dist", import.meta.url))));
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  baseURL = `http://127.0.0.1:${server.address().port}`;
});
test.beforeEach(async () => {
  for (const collection of Object.values(mongoose.connection.collections)) await collection.deleteMany({});
  fixture = await createSmartSwapFixture({ groupCount: 11, passwordHash: await bcrypt.hash("SmartDemo123!", 4) });
});
test.afterAll(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  await mongoose.disconnect();
  if (database) await database.stop();
});

async function openSwitching(page, number = 1) {
  await page.goto(baseURL);
  await page.getByLabel("University email").fill(`smart${number}@student.guc.edu.eg`);
  await page.getByLabel("Password", { exact: true }).fill("SmartDemo123!");
  await page.getByRole("button", { name: /continue/i }).click();
  await page.getByRole("navigation", { name: "Main navigation" }).getByText("Eligible swap groups", { exact: true }).click();
  await expect(page.getByRole("heading", { name: "Destination groups" })).toBeVisible();
}

test("students consent, queue, reload and withdraw a smart switch", async ({ page }) => {
  await openSwitching(page);
  await expect(page.getByRole("checkbox", { name: /Smart switch/ })).toBeChecked();
  await page.getByRole("combobox", { name: "Desired group" }).selectOption("2");
  await page.getByRole("button", { name: "Submit swap request" }).click();
  await expect(page.getByRole("dialog")).toContainText("You’re in the smart switch queue");
  await expect(page.getByRole("dialog")).toContainText("even when you close this page");
  await page.getByRole("dialog").getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Waiting for chain" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("status").filter({ hasText: "Waiting for chain" })).toBeVisible();
  const waitingCell = page.getByRole("cell", { name: "Waiting for chain", exact: true });
  await expect(waitingCell.locator(".swap-button-spinner")).toBeVisible();
  await page.getByRole("button", { name: "Withdraw", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Confirm withdrawal" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("cell", { name: "Withdrawn", exact: true })).toBeVisible();
  await expect.poll(() => WholeScheduleSwapRequest.countDocuments({ status: "withdrawn" })).toBe(1);
});

test("three-student chain completes in the student page and shows the new group", async ({ page }) => {
  for (const [index, desiredGroups] of [[0, ["2"]], [1, ["3"]]]) {
    const p = fixture.participants[index];
    await WholeScheduleSwapRequest.create({ student: p.student._id, term: fixture.term._id, currentSchedule: p.schedule._id,
      currentGroup: p.group, desiredGroups, smartSwitch: true, courseCodesSnapshot: fixture.courses.map(c => c.code), expiresAt: fixture.term.wholeScheduleSwapDeadline });
  }
  await openSwitching(page, 3);
  const preview = page.getByRole("button", { name: "View Group 1 schedule", exact: true });
  await preview.click();
  await expect(page.getByRole("button", { name: "Hide Group 1 schedule", exact: true })).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByText("Demo 1", { exact: false }).first()).toBeVisible();
  await page.getByRole("combobox", { name: "Desired group" }).selectOption("1");
  await page.getByRole("button", { name: "Submit swap request" }).click();
  await expect(page.getByRole("dialog")).toContainText("Your smart switch is complete");
  await expect(page.getByRole("dialog")).toContainText("Group 1 through a 3-student chain");
  await expect.poll(() => WholeScheduleSwapRequest.countDocuments({ status: "completed" })).toBe(3);
  await page.getByRole("dialog").getByRole("button", { name: "Done" }).click();
  await expect(page.locator(".swap-context-group")).toContainText("Group 1");
  await expect(page.getByText("3-student smart chain", { exact: true })).toBeVisible();
});

test("smart switch remains readable and operable on a narrow screen", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await openSwitching(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("checkbox", { name: /Smart switch/ })).toBeVisible();
  const destination = page.getByRole("combobox", { name: "Desired group" });
  await expect(destination.locator("option")).toHaveCount(11);
  await expect(page.getByRole("button", { name: "Submit swap request" })).toBeDisabled();
  await destination.selectOption("10");
  await page.getByRole("combobox", { name: "Desired group" }).selectOption("2");
  await expect(page.getByText("Requesting Group 2", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Submit swap request" })).toBeEnabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)).toBe(false);
});
