import { once } from 'node:events';
import express from 'express';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { test, expect } from '@playwright/test';
import api from '../../apps/api/src/app.js';
import { createCampusDemo, tutorialDemoRooms } from '../../apps/api/src/seed/campus-demo.js';
import { resolveCampusPlace, campusWalkingRoute } from '../../apps/web/src/campus-map-data.js';
let db, server, base;
test.beforeAll(async () => {
  db = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(db.getUri());
  await createCampusDemo({ passwordHash: await bcrypt.hash('CampusDemo123!', 4) });
  const host = express(); host.use(api); host.use(express.static('apps/web/dist'));
  server = host.listen(0, '127.0.0.1'); await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}`;
});
test.afterAll(async () => {
  server?.closeAllConnections(); if (server) await new Promise(resolve => server.close(resolve));
  await mongoose.disconnect(); await db?.stop();
});
async function login(page, email, target) {
  await page.goto(base + '/portal-studio/index.html?page=' + target);
  await page.getByLabel('University email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill('CampusDemo123!');
  await page.getByRole('button', { name: /continue/i }).click();
}
for (const [index, room] of tutorialDemoRooms.entries()) test(`demo tutorial ${index + 1}: ${room} resolves and routes to its building`, async ({ page }) => {
  await page.setViewportSize({ width: index % 2 ? 390 : 1440, height: 900 });
  await login(page, `map${index + 1}@student.guc.edu.eg`, 'campus-map');
  await expect(page.locator('.campus-next')).toContainText(room);
  await page.getByRole('button', { name: 'Directions to tutorial' }).click();
  await expect(page.locator('.campus-destination')).toContainText(room.split('.')[0] + ' · Floor 1');
  await page.getByLabel('Start from').selectOption('gate-1');
  await expect(page.locator('.campus-route')).toBeVisible();
  const place = resolveCampusPlace(room);
  const route = campusWalkingRoute(resolveCampusPlace('gate-1'), place);
  await expect(page.locator('.campus-route-result')).toContainText(route.approximate ? 'nearest mapped path' : 'mapped building entrance');
  const transform = await page.locator('.campus-marker').getAttribute('transform');
  const coordinates = transform.match(/translate\(([^)]+)\)/)[1].split(' ').map(Number);
  expect(coordinates[0]).toBeCloseTo(place.point[0], 6);
  expect(coordinates[1]).toBeCloseTo(place.point[1], 6);
  await page.getByRole('button', { name: 'Show full route' }).click();
  if (index === 0) await page.screenshot({ path: test.info().outputPath('demo-tutorial.png'), fullPage: true });
});
test('booking search, clear filters, keyboard selection and mobile layout', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await login(page, 'campus.ta@guc.edu.eg', 'space-reservations');
  await expect(page.getByRole('heading', { name: 'Space reservations', exact: true })).toBeVisible();
  await page.locator('.space-day').nth(1).click();
  await page.getByRole('searchbox', { name: 'Find a space' }).fill('B1.101');
  await expect(page.locator('.space-card')).toHaveCount(1);
  await expect(page.locator('.space-card')).toContainText('B1.101');
  await expect(page.locator('.space-slot[data-state="class"]').first()).toBeDisabled();
  const colours = await page.locator('.space-card').evaluate(card => {
    const rgb = selector => getComputedStyle(card.querySelector(selector)).color.match(/\d+/g).slice(0, 3).map(Number);
    return { free: rgb('[data-state="free"]'), busy: rgb('[data-state="class"]') };
  });
  expect(colours.free[1]).toBeGreaterThan(colours.free[0]);
  expect(colours.busy[0]).toBeGreaterThan(colours.busy[1]);
  const free = page.locator('.space-slot[data-state="free"]').first();
  await free.focus(); await page.keyboard.press('Enter');
  await expect(free).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: 'Reserve slot', exact: true })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('booking-desktop.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: test.info().outputPath('booking-mobile.png'), fullPage: true });
  await page.getByRole('button', { name: 'Switch to light mode' }).click();
  await expect(page.getByRole('button', { name: 'Switch to dark mode' })).toBeVisible();
  await expect(page.locator('.space-slot[data-state="class"]').first()).toBeDisabled();
  await page.screenshot({ path: test.info().outputPath('booking-light.png'), fullPage: true });
  await page.getByRole('searchbox', { name: 'Find a space' }).fill('unmatched space');
  await expect(page.getByText('No spaces match your search.')).toBeVisible();
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(page.getByRole('searchbox', { name: 'Find a space' })).toHaveValue('');
  expect(await page.locator('.space-card').count()).toBeGreaterThan(10);
});
test('a fully reserved court has a red Fully booked label and no free hours', async ({ page }) => {
  await login(page, 'campus.ta@guc.edu.eg', 'space-reservations');
  await page.locator('.space-day').nth(1).click();
  const date = await page.locator('.space-day[aria-pressed="true"]').getAttribute('data-date');
  const token = await page.evaluate(() => localStorage.getItem('bobos.token'));
  const headers = { Authorization: `Bearer ${token}` };
  const grid = await (await page.request.get(base + '/api/spaces?date=' + date, { headers })).json();
  const court = grid.spaces.find(s => s.slug === 'court-1006852333');
  for (const slot of court.slots) {
    const response = await page.request.post(`${base}/api/spaces/${court.id}/bookings`, { headers, data: { date, startMinute: slot.startMinute } });
    expect(response.status()).toBe(201);
  }
  await page.reload();
  await page.getByRole('searchbox', { name: 'Find a space' }).fill('Tennis Court');
  const row = page.locator('.space-card');
  await expect(row).toHaveCount(1);
  await expect(row.locator('.space-card-free')).toHaveText('Fully booked');
  const colour = await row.locator('.space-card-free').evaluate(el => getComputedStyle(el).color.match(/\d+/g).slice(0, 3).map(Number));
  expect(colour[0]).toBeGreaterThan(colour[1]);
  await expect(row.locator('[data-state="free"]')).toHaveCount(0);
});
