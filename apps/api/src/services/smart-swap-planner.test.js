import assert from "node:assert/strict";
import test from "node:test";
import { planSmartSwaps } from "./smart-swap-planner.js";

const request = (index, from, to, cohort = "CS5") => ({ _id: String(index), currentGroup: String(from), desiredGroups: to.map(String), cohort });

function verify(requests, cycles) {
  const used = new Set();
  for (const cycle of cycles) {
    assert.ok(cycle.length >= 2);
    for (let i = 0; i < cycle.length; i++) {
      const own = cycle[i], incoming = cycle[(i + 1) % cycle.length];
      assert.equal(own.cohort, incoming.cohort);
      assert.ok(own.desiredGroups.includes(incoming.currentGroup));
      assert.notEqual(own.currentGroup, incoming.currentGroup);
      assert.ok(!used.has(own._id), "a student is matched only once");
      used.add(own._id);
    }
  }
  const remaining = requests.filter(r => !used.has(r._id));
  // Independently check the remainder with Kahn's topological sort.
  const graph = new Map(), indegree = new Map();
  for (const r of remaining) for (const group of r.desiredGroups) {
    if (group === r.currentGroup) continue;
    const from = JSON.stringify([r.cohort, r.currentGroup]), to = JSON.stringify([r.cohort, group]);
    if (!graph.has(from)) graph.set(from, new Set());
    if (!indegree.has(from)) indegree.set(from, 0);
    if (!indegree.has(to)) indegree.set(to, 0);
    if (!graph.get(from).has(to)) { graph.get(from).add(to); indegree.set(to, indegree.get(to) + 1); }
  }
  const ready = [...indegree].filter(([, n]) => n === 0).map(([node]) => node);
  let visited = 0;
  for (let i = 0; i < ready.length; i++) {
    visited++;
    for (const to of graph.get(ready[i]) || []) {
      indegree.set(to, indegree.get(to) - 1);
      if (indegree.get(to) === 0) ready.push(to);
    }
  }
  assert.equal(visited, indegree.size, "no matchable cycle is left behind");
  return used.size;
}

test("plans direct exchanges, long chains, alternatives, and separate cohorts", () => {
  const requests = [request(1, 1, [2]), request(2, 2, [3]), request(3, 3, [1]),
    request(4, 4, [5, 6]), request(5, 6, [4]), request(6, 8, [9]),
    request(7, 9, [8], "other-major"), request(8, 20, [20])];
  const cycles = planSmartSwaps(requests);
  assert.deepEqual(cycles.map(c => c.length), [3, 2]);
  assert.equal(verify(requests, cycles), 5);
});

test("handles 10,000-student chains without recursion or intermediate moves", () => {
  const size = 10000;
  const requests = Array.from({ length: size }, (_, i) => request(i, i, [(i + 1) % size]));
  assert.equal(verify(requests, planSmartSwaps(requests)), size);
  requests[size - 1].desiredGroups = [String(size)];
  assert.deepEqual(planSmartSwaps(requests), []);
});

test("stress: 10,000 requests sharing 100 full groups conserve every group", () => {
  const requests = Array.from({ length: 10000 }, (_, i) => request(i, i % 100, [(i + 1) % 100]));
  const cycles = planSmartSwaps(requests);
  assert.equal(verify(requests, cycles), requests.length);
  const before = new Map(), after = new Map();
  for (const cycle of cycles) for (let i = 0; i < cycle.length; i++) {
    const from = cycle[i].currentGroup, to = cycle[(i + 1) % cycle.length].currentGroup;
    before.set(from, (before.get(from) || 0) + 1);
    after.set(to, (after.get(to) || 0) + 1);
  }
  assert.deepEqual(after, before);
});

test("stress: 300 reproducible random queues satisfy consent, uniqueness and capacity", () => {
  let seed = 20261208;
  const random = n => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % n; };
  for (let trial = 0; trial < 300; trial++) {
    const requests = Array.from({ length: 80 }, (_, i) => request(i, random(12), [random(12), random(12)], String(random(3))));
    const result = planSmartSwaps(requests);
    verify(requests, result);
    assert.deepEqual(planSmartSwaps(requests), result, "matching is deterministic");
  }
});
