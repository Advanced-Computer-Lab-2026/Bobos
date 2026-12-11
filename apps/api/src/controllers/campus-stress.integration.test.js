import assert from 'node:assert/strict';
import test, { before, after } from 'node:test';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import app from '../app.js';
import { createCampusDemo } from '../seed/campus-demo.js';
import { SpaceBooking } from '../models/spaces.js';
import { generateToken } from '../middleware/auth.middleware.js';
import { campusGeometry, campusPlaces, resolveCampusPlace, campusWalkingRoute, nextCampusTutorial } from '../../../web/src/campus-map-data.js';
let db, server, base, fixture;
before(async () => {
  db = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(db.getUri()); await SpaceBooking.init();
  fixture = await createCampusDemo();
  server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}/api`;
});
after(async () => {
  server?.closeAllConnections(); if (server) await new Promise(resolve => server.close(resolve));
  await mongoose.disconnect(); await db?.stop();
});
async function call(user, path, method = 'GET', body) {
  const res = await fetch(base + path, { method, headers: { Authorization: `Bearer ${generateToken(user)}`, 'Content-Type': 'application/json', Connection: 'close' }, body: body && JSON.stringify(body) });
  return { status: res.status, data: await res.json() };
}
test('ten real schedule API responses identify the correct mapped tutorial building', async () => {
  for (const { user, room } of fixture.students) {
    const result = await call(user, '/schedules/me'); assert.equal(result.status, 200);
    const tutorial = nextCampusTutorial(result.data); assert.equal(tutorial.room, room);
    const place = resolveCampusPlace(tutorial.room);
    assert.equal(place.building, room.split('.')[0]);
    assert.deepEqual(place.point, campusGeometry.features.find(p => p.id === place.building).point);
    assert.ok(campusWalkingRoute(resolveCampusPlace('gate-1'), place)?.points.length > 2);
  }
});
test('map stress: 100 rounds across ten tutorial locations and every connected gate', () => {
  let routed = 0;
  for (let round = 0; round < 100; round++) for (const { room } of fixture.students) {
    const place = resolveCampusPlace(room);
    for (const gate of campusPlaces.filter(p => p.kind === 'gate')) {
      const route = campusWalkingRoute(gate, place);
      if (gate.closed) { assert.equal(route, null); continue; }
      if (!route) continue;
      assert.ok(Number.isFinite(route.meters) && route.meters > 0 && route.meters < 3000);
      assert.ok(route.points.every(p => p.length === 2 && p.every(Number.isFinite)));
      routed++;
    }
  }
  assert.ok(routed >= 1000); console.log(`Validated ${routed} tutorial routes.`);
});
test('booking stress: eight waves of ten simultaneous rivals reserve exactly one slot', async () => {
  const first = fixture.students[0].user;
  const grid = (await call(first, '/spaces?date=' + fixture.date)).data;
  const court = grid.spaces.find(s => s.slug === 'court-1006852334');
  for (const slot of court.slots.slice(0, 8)) {
    const results = await Promise.all(fixture.students.map(({ user }) => call(user, `/spaces/${court.id}/bookings`, 'POST', { date: fixture.date, startMinute: slot.startMinute })));
    assert.equal(results.filter(r => r.status === 201).length, 1);
    assert.equal(results.filter(r => r.status === 409).length, 9);
    assert.equal(await SpaceBooking.countDocuments({ space: court.id, date: fixture.date, startMinute: slot.startMinute, status: 'confirmed' }), 1);
    const index = results.findIndex(r => r.status === 201);
    assert.equal((await call(fixture.students[index].user, `/spaces/bookings/${results[index].data.booking.id}/cancel`, 'POST', {})).status, 200);
    const updated = (await call(first, '/spaces?date=' + fixture.date)).data.spaces.find(s => s.id === court.id);
    assert.equal(updated.slots.find(s => s.startMinute === slot.startMinute).state, 'free');
  }
});
