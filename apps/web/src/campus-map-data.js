import osm from "./campus-map-osm.json" with { type: "json" };
import directory from "./campus-map-directory.json" with { type: "json" };

export const campusGeometry = osm;
export const campusMapSource = "https://www.openstreetmap.org/way/1006213155";
export const officialCampusMap = "https://www.guc.edu.eg/en/maps/";
export const campusBounds = { x: 0, y: 0, width: 800, height: 756 };

const guide = "https://www.scribd.com/document/917031696/Newcomer-Guidance";
const normalize = (value) => String(value ?? "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const compact = (value) => normalize(value).replaceAll(" ", "");
const buildingNames = { A: "Dentistry", B: "B Building", C: "C Building", D: "D Building", G: "G Building", N: "N Building" };
const floorName = (floor) => floor === "0" ? "Ground floor" : floor === "-1" ? "Basement" : `Floor ${floor}`;

export const reservableCourtIds = new Set([
  "court-1006213142", "court-1006852334", "court-1006852332", "court-1006852333",
  "court-1006852335", "court-1006852336", "court-1006852338",
]);

const grouped = [
  { id: "B", building: "B1", name: "B Building", detail: "B1–B7 · H1–H7" },
  { id: "C", building: "C1", name: "C Building", detail: "C1–C7 · H8–H15" },
  { id: "D", building: "D1", name: "D Building", detail: "D1–D7 · H16–H19" },
];
const buildings = new Map(osm.features.filter((item) => item.rings && item.name).map((item) => [item.id, item]));
const inferRoom = (value) => {
  const match = String(value).trim().toUpperCase().match(/^([A-Z](?:\d)?)[\s.-]*(\d{2,4}[A-Z]?)$/);
  const building = match && buildings.get(match[1] === "A" ? "Building A" : match[1]);
  if (!building) return null;
  const id = `${match[1]}.${match[2]}`;
  const floor = match[2].match(/^\d+/)[0].slice(0, -2);
  return {
    id, name: id, kind: "room", point: building.point, building: building.id, height: building.height, floor: floor || null,
    detail: `${building.name} · ${floor ? floorName(floor) : "Floor unverified"}`, precision: "building", inferred: true,
  };
};

const landmarks = [
  { id: "student-activities", name: "Student Activities Office", room: "B1.206", alias: "SAO", source: guide },
  { id: "german-center", name: "German Center", room: "C1.117", source: guide },
  { id: "berlin-office", name: "Berlin Office", room: "C4.103", source: guide },
  { id: "library", name: "Library", building: "C1", floor: "-1", source: "https://www.guc.edu.eg/en/facilities_services/library.aspx" },
  { id: "scad", name: "Student Career and Alumni Development", alias: "SCAD career office", building: "C6", floor: "0", source: "https://jobfair.guc.edu.eg/en/about-scad" },
  { id: "it-office", name: "IT Office", building: "D1", floor: "0", source: guide },
  { id: "english-center", name: "English Center", building: "B5", floor: "2", source: guide },
  { id: "clinic", name: "Campus Clinic", building: "B1", floor: "0", source: guide },
].map((record) => {
  const room = record.room && inferRoom(record.room);
  const building = room?.building || record.building;
  return {
    ...room, ...record, building, point: buildings.get(building).point, height: buildings.get(building).height, kind: "office",
    detail: room?.detail ? `${room.id} · ${floorName(room.floor)}` : `${building} · ${floorName(record.floor)}`,
    precision: "building", inferred: false,
  };
});
const offices = directory.offices.flatMap(([name, code, role, index]) => {
  const room = inferRoom(code);
  if (!room) return [];
  return [{
    ...room, id: `office-${normalize(name).replaceAll(" ", "-")}-${compact(code)}`, name, room: room.id, role,
    kind: "office", detail: `${room.id} · ${role}`, source: directory.sources[index], inferred: false,
  }];
});

export const campusPlaces = [
  ...osm.features.filter((item) => item.name).map((item) => ({
    ...item,
    name: item.kind === "hall" ? `Hall ${item.id}` : item.name,
    alias: buildingNames[item.id] ?? (item.kind === "building" && /^([BCD])\d$/.test(item.id) ? `${item.id[0]} Building` : ""),
    detail: item.closed ? "No mapped pedestrian access"
      : item.kind === "hall" ? [item.building, item.floor && floorName(item.floor)].filter(Boolean).join(" · ") || "Lecture hall"
      : { building: "Building", court: "Sports court", gate: "Campus gate", landmark: "Campus place", office: "Campus office", parking: "Parking" }[item.kind],
    precision: item.kind === "hall" && item.building ? "building" : "feature",
    source: item.sourceId && `https://www.openstreetmap.org/${item.sourceId}`,
  })),
  ...grouped.map((record) => ({
    ...record, kind: "building", point: buildings.get(record.building).point, height: buildings.get(record.building).height, precision: "building", source: officialCampusMap,
  })),
  ...landmarks,
  ...offices,
];
const indexed = new Map(campusPlaces.map((place) => [place.id.toLowerCase(), place]));
const searchable = campusPlaces.map((place) => ({
  place, name: normalize(place.name), value: normalize([place.name, place.id, place.alias, place.detail, place.room].join(" ")),
}));

export function resolveCampusPlace(query) {
  const text = String(query ?? "").trim();
  if (!text) return null;
  const hall = normalize(text).match(/^hall h? ?(\d{1,2})$/);
  return indexed.get(hall ? `h${hall[1]}` : text.toLowerCase())
    || campusPlaces.find((place) => normalize(place.name) === normalize(text))
    || inferRoom(text);
}

export function searchCampus(query, kind = "all", limit = 30) {
  const text = normalize(query);
  const words = text.split(" ");
  const exact = resolveCampusPlace(query);
  const accepts = (place) => kind === "all" || (kind === "room" ? ["hall", "room"].includes(place.kind) : kind === place.kind);
  const results = searchable.filter(({ place, value }) => accepts(place) && words.every((word) => value.includes(word)));
  if (text) results.sort((a, b) => (Number(b.name.startsWith(text)) - Number(a.name.startsWith(text))) || a.name.localeCompare(b.name, undefined, { numeric: true }));
  else results.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const places = results.map(({ place }) => place).filter((place) => place.id !== exact?.id);
  if (exact && accepts(exact)) places.unshift(exact);
  return places.slice(0, limit);
}

export function geographicPoint(latitude, longitude) {
  return [(longitude - osm.bounds[0]) * 96400, (osm.bounds[3] - latitude) * 111195];
}

const fullDistance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

function projectToSegment(point, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const factor = Math.max(0, Math.min(1, ((point[0] - a[0]) * dx + (point[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
  return [a[0] + factor * dx, a[1] + factor * dy];
}

const distancesToEdge = (point, rings) => Math.min(...rings.flatMap((ring) => ring.slice(1).map((b, i) => {
  const a = ring[i];
  return fullDistance(point, projectToSegment(point, a, b));
})));

const adjacency = osm.points.map(() => []);
for (const [a, b, type] of osm.edges) {
  const length = fullDistance(osm.points[a], osm.points[b]);
  adjacency[a].push([b, length, type]);
  adjacency[b].push([a, length, type]);
}

function snap(point, tolerance, includeIndoor) {
  const candidates = osm.edges.flatMap(([a, b, type]) => {
    if (type === "indoor" && !includeIndoor) return [];
    const projected = projectToSegment(point, osm.points[a], osm.points[b]);
    const distance = fullDistance(point, projected);
    return distance <= tolerance ? [{ a, b, point: projected, distance, type }] : [];
  });
  const edge = candidates.reduce((best, candidate) => !best || candidate.distance < best.distance ? candidate : best, null);
  return edge ? [edge.a, edge.b].map((node) => ({
    node, point: edge.point, meters: fullDistance(osm.points[node], edge.point), type: edge.type,
  })) : [];
}

function anchors(target) {
  const shape = target.building ? buildings.get(target.building) : target;
  if (shape.doors?.length) return shape.doors.map((node) => ({ node, point: osm.points[node], meters: 0 }));
  if (!shape.rings) return snap(shape.point, 32, Boolean(target.building)).map((point) => ({ ...point, approximate: true }));
  // Where there is no mapped doorway, end on a mapped path near the perimeter.
  const nearest = osm.points.map((point, node) => ({
    node, point, meters: distancesToEdge(point, shape.rings),
  })).filter(({ node, meters }) => meters <= 30 && adjacency[node].some(([, , type]) => type !== "indoor"))
    .sort((a, b) => a.meters - b.meters)[0];
  return nearest ? [{ ...nearest, meters: 0, approximate: true }] : [];
}

export function campusWalkingRoute(origin, target) {
  if (!origin || !target || origin.closed || target.closed) return null;
  if (target.id === origin.id) return { points: [origin.point], meters: 0, minutes: 0 };
  const starts = Array.isArray(origin) ? snap(origin, 45, false) : anchors(origin);
  const ends = anchors(target);
  if (!starts.length || !ends.length) return null;
  const startByNode = new Map(starts.map((start) => [start.node, start]));
  const endByNode = new Map(ends.map((end) => [end.node, end]));
  const distances = new Float64Array(osm.points.length).fill(Infinity);
  const previous = new Int32Array(osm.points.length).fill(-1);
  const edgeTypes = [];
  const active = new Set();
  for (const { node, meters } of starts) {
    distances[node] = meters;
    active.add(node);
  }
  let destination = null;
  let best = Infinity;
  while (active.size) {
    let current = -1;
    for (const node of active) {
      if (current === -1 || distances[node] < distances[current]) current = node;
    }
    active.delete(current);
    const distance = distances[current];
    if (distance >= best) break;
    const end = endByNode.get(current);
    if (end && distance + end.meters < best) {
      destination = end;
      best = distance + end.meters;
    }
    for (const [node, length, type] of adjacency[current]) {
      if (distances[node] <= distance + length) continue;
      distances[node] = distance + length;
      previous[node] = current;
      edgeTypes[node] = type;
      active.add(node);
    }
  }
  if (!destination) return null;
  const sequence = [];
  const types = [];
  let start = destination.node;
  for (let node = destination.node; node !== -1; node = previous[node]) {
    start = node;
    sequence.push(osm.points[node]);
    if (edgeTypes[node]) types.push(edgeTypes[node]);
  }
  const first = startByNode.get(start);
  const points = [first.point, ...sequence.reverse(), destination.point].filter((point, index, list) => index === 0 || fullDistance(point, list[index - 1]) > 0.1);
  return {
    points, meters: Math.round(best), minutes: Math.max(1, Math.ceil(best / 75)),
    approximate: Boolean(destination.approximate),
    usesSteps: types.includes("steps"), usesIndoor: types.includes("indoor"),
  };
}

const cairo = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

export function nextCampusTutorial(data, now = new Date()) {
  const parts = Object.fromEntries(cairo.formatToParts(now).map(({ type, value }) => [type, value]));
  const clock = `${parts.hour}:${parts.minute}`;
  const status = data?.schedule?.status;
  if (status && status !== "processed") return null;
  const base = Date.UTC(+parts.year, +parts.month - 1, +parts.day);
  for (let offset = 0; offset <= 7; offset++) {
    const date = new Date(base + offset * 86400000);
    const key = date.toISOString().slice(0, 10);
    if (data?.term?.teachingStartsAt && key < data.term.teachingStartsAt.slice(0, 10)) continue;
    if (data?.term?.teachingEndsAt && key > data.term.teachingEndsAt.slice(0, 10)) break;
    const day = date.toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" });
    const matching = (data?.schedule?.week?.[day] || [])
      .filter((slot) => slot.type === "tutorial" && (offset > 0 || slot.startTime >= clock))
      .sort((a, b) => a.startTime.localeCompare(b.startTime));
    if (matching.length) return { ...matching[0], day: offset === 0 ? "Today" : offset === 1 ? "Tomorrow" : day, date: key };
  }
  return null;
}
