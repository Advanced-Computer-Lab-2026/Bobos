import assert from "node:assert/strict";
import test from "node:test";
import { campusGeometry, campusWalkingRoute, geographicPoint, nextCampusTutorial, reservableCourtIds, resolveCampusPlace, searchCampus } from "./campus-map-data.js";

test("campus search preserves published offices and the precision of room and hall matches", () => {
  assert.equal(searchCampus("Abdullah Khodary", "office")[0].room, "B1.322");
  assert.equal(resolveCampusPlace("B1.21").floor, null);
  assert.equal(resolveCampusPlace("B1.21").building, "B1");
  assert.equal(resolveCampusPlace("b1 322").floor, "3");
  assert.equal(resolveCampusPlace("C1.117").precision, "building");
  assert.equal(resolveCampusPlace("Hall H12").building, "C4");
  assert.equal(resolveCampusPlace("H20").building, "N");
  assert.equal(resolveCampusPlace("Library").detail, "C1 · Basement");
  assert.equal(resolveCampusPlace("Z3.120"), null);
  assert.equal(searchCampus("football", "court").filter((item) => reservableCourtIds.has(item.id)).length, 2);
});

test("campus walking routes use mapped paths from gates or positions", () => {
  const gate = resolveCampusPlace("gate-1");
  const room = resolveCampusPlace("B1.21");
  const route = campusWalkingRoute(gate, room);
  assert.ok(route?.points.length > 2);
  assert.ok(route.meters >= 140 && route.meters <= 200);
  assert.ok(route.points.every((point) => campusGeometry.points.includes(point)));
  assert.equal(campusWalkingRoute(resolveCampusPlace("gate-2"), room), null);
  assert.equal(campusWalkingRoute([-300, -300], room), null);
  assert.equal(campusWalkingRoute(gate, gate).meters, 0);
  const [west, , , north] = campusGeometry.bounds;
  assert.deepEqual(geographicPoint(north, west), [0, 0]);
  assert.ok(campusWalkingRoute(gate.point, resolveCampusPlace("library")));
});

test("next tutorial uses Cairo time and the teaching dates of the processed schedule", () => {
  const slot = { type: "tutorial", courseCode: "CSEN401", startTime: "10:30", room: "B1.21" };
  const data = {
    term: { teachingStartsAt: "2030-09-07T00:00:00.000Z", teachingEndsAt: "2030-09-20T00:00:00.000Z" },
    schedule: { status: "processed", week: {
      Sunday: [{ ...slot, type: "lecture", startTime: "10:00" }, slot],
      Monday: [slot],
    } },
  };
  assert.equal(nextCampusTutorial(data, new Date("2030-09-08T06:00:00Z")).day, "Today");
  assert.equal(nextCampusTutorial(data, new Date("2030-09-08T10:00:00Z")).day, "Tomorrow");
  assert.equal(nextCampusTutorial(data, new Date("2030-09-25T10:00:00Z")), null);
  assert.equal(nextCampusTutorial({ ...data, schedule: { ...data.schedule, status: "readyForStudentReview" } }, new Date("2030-09-08T06:00:00Z")), null);
});
