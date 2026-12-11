import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import campusMapStyles from "../campus-map.css?inline";
import { api, explainApiError } from "../api.js";
import {
  campusGeometry, campusMapSource, officialCampusMap, campusPlaces, campusWalkingRoute,
  geographicPoint, nextCampusTutorial, reservableCourtIds, resolveCampusPlace, searchCampus,
} from "../campus-map-data.js";

const { boundary, features, ground, paths, trees } = campusGeometry;
const center = [400, 378];
const perspective = .68;
const filters = [
  ["all", "All"], ["room", "Halls"], ["office", "Offices"], ["court", "Courts"], ["gate", "Gates"],
];
const quickPlaces = ["B", "C", "D", "library", "court-1006852334", "gate-1"].map(resolveCampusPlace);
const campusGates = campusPlaces.filter((place) => place.kind === "gate" && !place.closed)
  .sort((a, b) => Number(a.id.slice(5)) - Number(b.id.slice(5)));
const courtStatus = { available: "Available", booked: "Booked", class: "Class in session", closed: "Closed" };
const courtLabels = {
  "court-1006213142": "Large football", "court-1006852334": "Football", "court-1006852332": "Handball",
  "court-1006852333": "Tennis", "court-1006852335": "Volleyball", "court-1006852338": "Basketball",
};
const iconPaths = {
  search: <><circle cx="10.8" cy="10.8" r="5.8" /><path d="m15 15 4.4 4.4" /></>,
  locate: <><circle cx="12" cy="12" r="6.3" /><circle cx="12" cy="12" r="2" /><path d="M12 2v3.7M12 18.3V22M2 12h3.7M18.3 12H22" /></>,
  directions: <path d="m4 10 16-6-6 16-2.7-7.3L4 10Z" />,
  plus: <path d="M12 5v14M5 12h14" />,
  minus: <path d="M5 12h14" />,
  reset: <><path d="M5 11a7 7 0 1 1 2 6.4M5 11V5m0 6h6" /></>,
  left: <path d="m14 6-6 6 6 6" />,
  right: <path d="m10 6 6 6-6 6" />,
  expand: <path d="M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5" />,
  close: <path d="m6 6 12 12M18 6 6 18" />,
  room: <><path d="M5 20h14M7 20V5h10v15m-6-6h.1" /></>,
  office: <><rect x="4.5" y="7" width="15" height="12" rx="1.5" /><path d="M9 7V5h6v2M5 12h14" /></>,
  court: <><rect x="3.5" y="6" width="17" height="12" rx="1" /><path d="M12 6v12" /><circle cx="12" cy="12" r="2.3" /></>,
  gate: <path d="M4 20V9l8-5 8 5v11M4 11h16M9 11v9m6-9v9" />,
  building: <path d="M4 20h16M6 20V6h12v14M9 9h1m4 0h1m-6 4h1m4 0h1m-6 4h1m4 0h1" />,
  landmark: <><path d="M12 21s6-6 6-11a6 6 0 1 0-12 0c0 5 6 11 6 11Z" /><circle cx="12" cy="10" r="2" /></>,
  clock: <><circle cx="12" cy="12" r="8" /><path d="M12 7v5l3 2" /></>,
};
function Icon({ name }) {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{iconPaths[name]}</svg>;
}

function project(point, tilted, angle, height = 0) {
  const x = point[0] - center[0];
  const y = point[1] - center[1];
  return [
    center[0] + x * Math.cos(angle) - y * Math.sin(angle),
    center[1] + (x * Math.sin(angle) + y * Math.cos(angle)) * (tilted ? perspective : 1) - height * (tilted ? 1.26 : 0),
  ];
}

function line(points, projection, height = 0) {
  return points.map((point, i) => {
    const [x, y] = projection(point, height);
    return `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`;
  }).join("");
}
const outline = (rings, projection, height) => rings.map((ring) => line(ring, projection, height) + "Z").join("");
const tone = (item) => item.kind === "court" ? "court"
  : item.id === "Building A" ? "A" : /^[BCD]\d$|^[NG]$/.test(item.id) ? item.id[0] : "stone";

const mapArea = features.filter(({ rings }) => rings);
const areaIds = new Set(mapArea.map(({ id }) => id));
const placeById = new Map(campusPlaces.map((place) => [place.id, place]));
const pointPlaces = features.filter(({ id, kind }) => !areaIds.has(id) && ["hall", "gate", "office", "landmark", "parking"].includes(kind));
const buildingClusters = ["B", "C", "D"];
const prominent = new Set(["Building A", ...buildingClusters, "Admissions Office"]);
const namesAtOverview = new Set([...prominent, "N", "G", "gate-1", "gate-4", "gate-5", "court-1006852334", "court-1006213142"]);

function mapLabel(item) {
  if (item.name === "Admissions Office") return "Admissions";
  if (buildingClusters.includes(item.id)) return item.id;
  return courtLabels[item.id] || (item.id === "Building A" ? "A" : item.kind === "gate" ? `Gate ${item.id.slice(5)}`
    : item.kind === "hall" ? item.id : item.kind === "parking" ? "P" : item.name);
}
function onMapKey(event, action) {
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    action();
  }
}

function viewSize(tilted, angle, aspect) {
  const projection = (point) => project(point, tilted, angle);
  const points = boundary.map(projection);
  const step = (axis, middle) => Math.max(...points.map((point) => Math.abs(point[axis] - middle))) * 2;
  const height = Math.max(step(1, center[1]) + 60, (step(0, center[0]) + 45) / aspect);
  return [height * aspect, height];
}

function CampusDrawing({ mode, angle, view, setView, selected, select, route, location, onPickStart, picking }) {
  const ref = useRef(null);
  const drag = useRef(null);
  const suppressClick = useRef(false);
  const [{ width: pixelWidth, height: pixelHeight }, setSize] = useState({ width: 765, height: 560 });
  const aspect = pixelWidth / pixelHeight;
  const tilted = mode === "3D";
  const drawn = useMemo(() => {
    const projection = (point, height = 0) => project(point, tilted, angle, height);
    return {
      projection,
      boundary: outline([boundary], projection),
      ground: ground.map((area) => ({ ...area, drawing: outline([area.ring], projection) })),
      paths: paths.map(([type, points]) => [type, line(points, projection)]),
      trees: trees.map((point) => projection(point)),
      areas: mapArea.map((item) => ({
        ...item,
        top: outline(item.rings, projection, item.height),
        side: tilted && item.height > 0 ? item.rings.map((ring) => ring.slice(1).map((b, i) => {
          const a = ring[i];
          const lower = [projection(a), projection(b)];
          const upper = [projection(b, item.height), projection(a, item.height)];
          return line([...lower, ...upper], (point) => point) + "Z";
        }).join("")).join("") : "",
        screenPoint: projection(item.point, item.height),
      })).sort((a, b) => a.screenPoint[1] - b.screenPoint[1]),
    };
  }, [tilted, angle]);
  useEffect(() => {
    const observer = new ResizeObserver(([{ contentRect }]) => {
      if (contentRect.width && contentRect.height) setSize({ width: contentRect.width, height: contentRect.height });
    });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  const [fullWidth, fullHeight] = useMemo(() => viewSize(tilted, angle, aspect), [tilted, angle, aspect]);
  const width = fullWidth / view.zoom;
  const height = fullHeight / view.zoom;
  const boxX = view.x - width / 2;
  const boxY = view.y - height / 2;
  const labelScale = width / pixelWidth;
  const detail = view.zoom >= 1.65;
  const getPoint = (event) => {
    const area = ref.current;
    return new DOMPoint(event.clientX, event.clientY).matrixTransform(area.getScreenCTM().inverse());
  };
  function onPointerDown(event) {
    if (event.button !== 0) return;
    suppressClick.current = false;
    const rect = ref.current.getBoundingClientRect();
    drag.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, view, units: Math.max(width / rect.width, height / rect.height) };
  }
  function onPointerMove(event) {
    const start = drag.current;
    if (start?.pointer !== event.pointerId) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (Math.hypot(dx, dy) < 4 && !suppressClick.current) return;
    suppressClick.current = true;
    ref.current.setPointerCapture(event.pointerId);
    setView({ ...start.view, x: start.view.x - dx * start.units, y: start.view.y - dy * start.units });
  }
  function onSurfaceClick(event) {
    if (suppressClick.current || !picking) return;
    const { x, y } = getPoint(event);
    const dx = x - center[0];
    const dy = (y - center[1]) / (tilted ? perspective : 1);
    onPickStart([
      center[0] + dx * Math.cos(angle) + dy * Math.sin(angle),
      center[1] - dx * Math.sin(angle) + dy * Math.cos(angle),
    ]);
  }
  function itemProps(item) {
    const place = placeById.get(item.id);
    if (!place) return {};
    return {
      role: "button", tabIndex: 0, "aria-label": place.name, "aria-pressed": selected?.id === item.id,
      onClick: (event) => { if (!picking) { event.stopPropagation(); if (!suppressClick.current) select(place); } },
      onKeyDown: (event) => onMapKey(event, () => select(place)),
    };
  }
  const shownPoints = pointPlaces.filter((item) => detail || namesAtOverview.has(item.id)).map((item) => ({
    ...item, screenPoint: drawn.projection(item.point, item.building ? features.find(({ id }) => id === item.building)?.height : 0),
  }));
  const overviewClusters = detail ? [] : buildingClusters.map((id) => {
    const place = placeById.get(id);
    return { ...place, screenPoint: drawn.projection(place.point, place.height) };
  });
  const labelCandidates = [
    ...overviewClusters,
    ...drawn.areas.filter((item) => item.name && (detail || namesAtOverview.has(item.id) || prominent.has(item.name))),
    ...shownPoints,
  ];
  const labelBoxes = [];
  const labels = labelCandidates.sort((a, b) =>
    Number(prominent.has(b.id) || prominent.has(b.name)) - Number(prominent.has(a.id) || prominent.has(a.name)),
  ).flatMap((item) => {
    const label = mapLabel(item);
    const primary = prominent.has(item.id) || prominent.has(item.name);
    const size = (primary ? (pixelWidth < 450 ? 13 : 16) : 11) * labelScale;
    const x = item.screenPoint[0];
    const y = item.screenPoint[1] + (item.kind === "gate" ? -10 : item.rings || primary ? 3 : 13) * labelScale;
    const half = label.length * size * .31 + 4 * labelScale;
    const rect = [x - half, y - size, x + half, y + size * .35];
    if (rect[0] < boxX || rect[2] > boxX + width || rect[1] < boxY || rect[3] > boxY + height) return [];
    if (labelBoxes.some(([l, t, r, b]) => rect[0] < r && rect[2] > l && rect[1] < b && rect[3] > t)) return [];
    labelBoxes.push(rect);
    return [<text key={item.id} x={x} y={y} style={{ fontSize: size }} className="campus-label" data-prominent={primary}>{label}</text>];
  });
  const marker = selected && drawn.projection(selected.point, selected.height || 0);
  const pos = location && drawn.projection(location.point);
  const routeCss = route && line(route.points, drawn.projection);
  return <svg ref={ref} className="campus-drawing" aria-label="Interactive map of the German University in Cairo" viewBox={`${boxX} ${boxY} ${width} ${height}`} preserveAspectRatio="xMidYMid slice"
    data-picking={picking} data-perspective={mode} onPointerDown={onPointerDown} onPointerMove={onPointerMove}
    onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }} onClick={onSurfaceClick}>
    <path className="campus-boundary" d={drawn.boundary} />
    {drawn.ground.map((area, index) => <path key={index} className={`campus-ground-${area.kind}`} d={area.drawing} />)}
    {drawn.paths.filter(([type]) => type !== "indoor").map(([type, path], index) => <path key={index} className={`campus-path campus-path-${type}`} d={path} />)}
    {drawn.trees.map(([x, y], index) => <circle key={index} cx={x} cy={y} r={1.75} className="campus-tree" />)}
    {drawn.areas.map((item) => <g key={item.id} className={`campus-footprint campus-tone-${tone(item)}`} data-highlighted={selected?.id === item.id || selected?.building === item.id} {...itemProps(item)}>
      {item.side && <path className="campus-wall" d={item.side} />}
      <path className="campus-roof" d={item.top} fillRule="evenodd" />
      {item.kind === "court" && <path className="campus-pitch-mark" d={line([item.rings[0][0], item.rings[0][1]].map((p, i) => p.map((v, j) => (v + item.rings[0][i === 0 ? 3 : 2][j]) / 2)), drawn.projection)} />}
    </g>)}
    {detail && !tilted && drawn.paths.filter(([type]) => type === "indoor").map(([type, path], index) => <path key={index} className={`campus-path campus-path-${type}`} d={path} />)}
    {routeCss && <g pointerEvents="none"><path className="campus-route-outline" d={routeCss} /><path className="campus-route" d={routeCss} /></g>}
    {shownPoints.map((item) => <g className={`campus-feature campus-feature-${item.kind}`} key={item.id} {...itemProps(item)}>
      <circle cx={item.screenPoint[0]} cy={item.screenPoint[1]} r={(item.kind === "gate" ? 4 : 3) * labelScale} />
    </g>)}
    <g pointerEvents="none">{labels}</g>
    {pos && <g pointerEvents="none"><circle className="campus-position-area" cx={pos[0]} cy={pos[1]} r={Math.min(Math.max(location.accuracy || 6, 8), 90)} />
      <circle className="campus-position" cx={pos[0]} cy={pos[1]} r={5 * labelScale} /></g>}
    {marker && <g pointerEvents="none" transform={`translate(${marker.join(" ")}) scale(${labelScale})`} className="campus-marker">
      <path d="M0 1C-1-2-8-7-8-13a8 8 0 0 1 16 0c0 6-7 11-8 14Z" /><circle cy="-13" r="2.5" />
    </g>}
  </svg>;
}

const initialView = { x: center[0], y: center[1], zoom: 1 };
const cairoClock = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Cairo", hour: "numeric", minute: "2-digit" });
const initialParams = () => new URLSearchParams(window.location.search);
const rowIcon = (place) => ["hall", "room"].includes(place.kind) ? "room" : place.kind === "parking" ? "landmark" : place.kind;

export default function CampusMapPage({ session }) {
  const [expanded, setExpanded] = useState(false);
  const [showExpandedResults, setShowExpandedResults] = useState(false);
  const dialogRef = useRef(null);
  const expandRef = useRef(null);
  const restoreFocus = useRef(false);
  const [mode, setMode] = useState("2D");
  const [angle, setAngle] = useState(0);
  const [view, setView] = useState(initialView);
  const [query, setQuery] = useState(() => initialParams().get("q") || "");
  const [filter, setFilter] = useState("all");
  const [selected, setSelected] = useState(() => resolveCampusPlace(initialParams().get("place")));
  const [schedule, setSchedule] = useState({ loading: true });
  const [availability, setAvailability] = useState({});
  const [locating, setLocating] = useState(false);
  const [location, setLocation] = useState(null);
  const [routeOpen, setRouteOpen] = useState(false);
  const [start, setStart] = useState("");
  const [picking, setPicking] = useState(false);
  const [locationMessage, setLocationMessage] = useState("");
  const student = ["normalStudent", "advisingStudent"].includes(session?.role);
  const token = session?.token;
  const mapRef = useRef(null);
  const directoryRef = useRef(null);
  const reserveId = selected?.kind === "court" && reservableCourtIds.has(selected.id) ? selected.id : null;
  const results = useMemo(() => query.trim() || filter !== "all" ? searchCampus(query, filter) : quickPlaces, [query, filter]);

  useLayoutEffect(() => {
    if (expanded) {
      const dialog = dialogRef.current;
      dialog.dispatchEvent(new CustomEvent("campus-map-expanded", { bubbles: true, composed: true, detail: { expanded: true } }));
      dialog.showModal();
    } else if (restoreFocus.current) {
      expandRef.current?.focus();
      restoreFocus.current = false;
    }
  }, [expanded]);

  function closeExpandedMap() {
    dialogRef.current.dispatchEvent(new CustomEvent("campus-map-expanded", { bubbles: true, composed: true, detail: { expanded: false } }));
    restoreFocus.current = true;
    setExpanded(false);
  }

  useEffect(() => {
    if (!student || !token) return;
    const controller = new AbortController();
    api("/api/schedules/me", { token, signal: controller.signal }).then((data) => {
      setSchedule({ tutorial: nextCampusTutorial(data) });
    }).catch((error) => {
      if (error.name !== "AbortError") setSchedule(error.status === 404 ? {} : { error: explainApiError(error) });
    });
    return () => controller.abort();
  }, [student, token]);

  useEffect(() => {
    if (!reserveId || !token) return;
    let controller;
    function refresh() {
      controller?.abort();
      controller = new AbortController();
      api(`/api/space-reservations/availability?space=${encodeURIComponent(reserveId)}`, { token, signal: controller.signal }).then((data) => {
        setAvailability({ id: reserveId, data });
      }).catch((error) => {
        if (error.name !== "AbortError") setAvailability({ id: reserveId, error: explainApiError(error) });
      });
    }
    refresh();
    const timer = setInterval(refresh, 45000);
    window.addEventListener("focus", refresh);
    return () => {
      controller?.abort();
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [reserveId, token]);

  function focusPlace(place) {
    const screenPoint = project(place.point, mode === "3D", angle, place.height);
    setView({ x: screenPoint[0], y: screenPoint[1], zoom: 2 });
  }
  function choose(place, zoom = false) {
    setSelected(place);
    if (zoom) focusPlace(place);
    if (expanded) setShowExpandedResults(false);
    else if (window.matchMedia("(max-width: 1000px)").matches) {
      requestAnimationFrame(() => directoryRef.current?.querySelector(".campus-destination")?.scrollIntoView({ block: "nearest" }));
    }
  }

  function locate() {
    if (!navigator.geolocation) {
      setLocationMessage("Location is unavailable. Choose a gate or set your starting point on the map.");
      setRouteOpen(true);
      return;
    }
    setLocating(true);
    setLocationMessage("");
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      const point = geographicPoint(coords.latitude, coords.longitude);
      setLocating(false);
      if (point[0] < -45 || point[0] > 845 || point[1] < -45 || point[1] > 801) {
        setLocationMessage("You’re outside the campus map. Choose an entrance to start walking from.");
        setRouteOpen(true);
        return;
      }
      setLocation({ point, accuracy: coords.accuracy, label: "My location" });
      setStart("position");
      if (selected) setRouteOpen(true);
      if (!selected) focusPlace({ point });
    }, (error) => {
      setLocating(false);
      setLocationMessage(error.code === 1 ? "Location access was denied. Choose a gate or set your starting point on the map."
        : "We couldn’t get your location. Choose a gate or set your starting point on the map.");
      setRouteOpen(true);
    }, { enableHighAccuracy: true, timeout: 9000, maximumAge: 30000 });
  }

  function zoom(amount) {
    setView((previous) => ({ ...previous, zoom: Math.min(6, Math.max(.8, previous.zoom * amount)) }));
  }

  function changeProjection(nextMode, nextAngle, reset = false) {
    if (reset) {
      setView(initialView);
    } else {
      const dx = view.x - center[0];
      const dy = (view.y - center[1]) / (mode === "3D" ? perspective : 1);
      const currentCenter = [center[0] + dx * Math.cos(angle) + dy * Math.sin(angle), center[1] - dx * Math.sin(angle) + dy * Math.cos(angle)];
      const [x, y] = project(currentCenter, nextMode === "3D", nextAngle);
      setView({ ...view, x, y });
    }
    setMode(nextMode);
    setAngle(nextAngle);
  }

  function pickStart(point) {
    setLocation({ point, label: "Dropped pin" });
    setStart("position");
    setLocationMessage("");
    setPicking(false);
  }

  const origin = start === "position" ? location?.point : resolveCampusPlace(start);
  const route = useMemo(() => routeOpen && campusWalkingRoute(origin, selected), [routeOpen, origin, selected]);
  const tutorial = schedule.tutorial;
  const tutorialPlace = tutorial && resolveCampusPlace(tutorial.room);
  const shownAvailability = availability.id === reserveId ? availability : {};
  const openBooking = (event) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    document.dispatchEvent(new CustomEvent("portal:open-service", { detail: { screen: "space-reservations", context: { space: reserveId } } }));
  };

  function zoomToRoute() {
    if (!route?.points?.length) return;
    const positions = route.points.map((point) => project(point, mode === "3D", angle));
    const xs = positions.map(([x]) => x);
    const ys = positions.map(([, y]) => y);
    const rect = mapRef.current.getBoundingClientRect();
    const [fullWidth, fullHeight] = viewSize(mode === "3D", angle, rect.width / rect.height);
    setView({
      x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2,
      zoom: Math.min(5, fullWidth / Math.max(100, Math.max(...xs) - Math.min(...xs) + 90), fullHeight / Math.max(100, Math.max(...ys) - Math.min(...ys) + 110)),
    });
  }

  const searching = Boolean(query.trim() || filter !== "all");
  const workspace = <div className="campus-workspace" data-searching={searching} data-show-results={!expanded || (showExpandedResults && searching)}>
      <div className="campus-search">
        <form role="search" onSubmit={(event) => { event.preventDefault(); if (results[0]) choose(results[0], true); }}>
          <Icon name="search" />
          <input type="search" name="destinationSearch" value={query} data-no-control-ink=""
            onFocus={() => { if (expanded) setShowExpandedResults(true); }}
            onChange={(event) => { setQuery(event.target.value); if (expanded) setShowExpandedResults(true); }} aria-label="Find a room, place or TA" placeholder="Find a room, place or TA" />
          {query && <button type="button" className="campus-search-clear" onClick={(event) => {
            setQuery("");
            event.currentTarget.form.elements.namedItem("destinationSearch")?.focus();
          }}>Clear search</button>}
        </form>
        <div className="campus-filters" aria-label="Filter destinations">
          {filters.map(([id, label]) => <button type="button" key={id} aria-pressed={filter === id} onClick={() => { setFilter(id); if (expanded) setShowExpandedResults(true); }}>{label}</button>)}
        </div>
      </div>
      <section className="campus-places">
          <h2>{query.trim() ? "Search results" : filter === "all" ? "Campus places" : filters.find(([id]) => id === filter)?.[1]}</h2>
          {searching && results.length > 0 && <p role="status">{results.length} {results.length === 1 ? "place" : "places"} shown</p>}
          {results.length ? <ul aria-label="Destinations">
            {results.map((place) => <li key={place.id}>
              <button type="button" className="campus-place" aria-pressed={selected?.id === place.id} onClick={() => choose(place, true)}>
                <span className="campus-place-icon" data-kind={place.kind}><Icon name={rowIcon(place)} /></span>
                <span><strong>{place.name}</strong><small>{place.detail}</small></span>
                <Icon name="right" />
              </button>
            </li>)}
          </ul> : <p role="status">No places found. Try a room code like H12 or a staff name.</p>}
          {!query.trim() && filter === "all" && <a className="campus-source" href={campusMapSource} target="_blank" rel="noreferrer">Campus coverage ↗</a>}
      </section>
      <div className="campus-map" ref={mapRef}>
        <CampusDrawing mode={mode} angle={angle} view={view} setView={setView} selected={selected} select={choose} route={route} location={location} picking={picking} onPickStart={pickStart} />
        <div className="campus-map-toolbar">
          <div className="campus-mode" aria-label="Map perspective">
            {["2D", "3D"].map((item) => <button type="button" key={item} aria-pressed={mode === item} onClick={() => changeProjection(item, item === "3D" ? -.27 : 0)}>{item}</button>)}
          </div>
          <button type="button" className="campus-map-square" aria-label="Use my location" title="Use my location" disabled={locating} onClick={locate}><Icon name="locate" /></button>
        </div>
        <div className="campus-map-tools">
          {!expanded && <div className="campus-expand"><button type="button" ref={expandRef} aria-label="Expand campus map" title="Expand campus map"
            onClick={() => { setExpanded(true); setShowExpandedResults(false); }}><Icon name="expand" /></button></div>}
          {mode === "3D" && <div>
            <button type="button" aria-label="Rotate left" title="Rotate left" onClick={() => changeProjection(mode, angle - Math.PI / 8)}><Icon name="left" /></button>
            <button type="button" aria-label="Rotate right" title="Rotate right" onClick={() => changeProjection(mode, angle + Math.PI / 8)}><Icon name="right" /></button>
          </div>}
          <div><button type="button" aria-label="Zoom in" title="Zoom in" onClick={() => zoom(1.35)}><Icon name="plus" /></button>
            <button type="button" aria-label="Zoom out" title="Zoom out" onClick={() => zoom(1 / 1.35)}><Icon name="minus" /></button></div>
          <div><button type="button" aria-label="Reset map view" title="Reset map view" onClick={() => changeProjection(mode, mode === "3D" ? -.27 : 0, true)}><Icon name="reset" /></button></div>
        </div>
        <div className="campus-map-footer">
          <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap contributors</a>
          <span className="campus-north" title="North"><span style={{ transform: `rotate(${angle}rad)` }}>↑</span> N</span>
        </div>
        {expanded && locationMessage && <div className="campus-map-message" role="status">{locationMessage}</div>}
        {picking && <div className="campus-map-message" role="status">Tap a starting point <button type="button" onClick={() => setPicking(false)}>Cancel</button></div>}
      </div>
      <aside ref={directoryRef} className="campus-directory" aria-label="Campus destinations" data-ada-place={selected?.id || ""}>
        {student && <section className="campus-next">
          <div className="campus-next-icon"><Icon name="clock" /></div>
          <div><h2>Next tutorial</h2>
            {schedule.loading ? <p role="status">Loading your timetable…</p>
              : schedule.error ? <p role="status">{schedule.error}</p>
                : tutorial ? <p><strong>{tutorial.courseCode}</strong> · {tutorial.room}<br />{tutorial.day} at {tutorial.startTime} Cairo time</p>
                  : <p>No scheduled tutorial in the next seven days.</p>}
            {tutorial && !tutorialPlace && <p>This room is outside the mapped directory.</p>}
            {tutorialPlace && <button type="button" className="campus-action campus-action-primary" onClick={() => { choose(tutorialPlace, true); setRouteOpen(true); requestAnimationFrame(() => directoryRef.current?.querySelector(".campus-route-panel select")?.focus()); }}><Icon name="directions" /> Directions to tutorial</button>}
          </div>
        </section>}
        {selected && <section className="campus-destination">
          <div className="campus-detail-title">
            <div><h2>{selected.name}</h2><p>{selected.detail}</p></div>
            <button type="button" aria-label="Clear selection" title="Clear selection" className="campus-close" onClick={() => { setSelected(null); setRouteOpen(false); setPicking(false); }}><Icon name="close" /></button>
          </div>
          {selected.precision === "building" && <p className="campus-detail-note">{selected.inferred
            ? "The pin shows the building inferred from the room code."
            : "The pin shows the building. Room-level position is unavailable."}</p>}
          {reserveId && <div className="campus-availability" aria-live="polite">
            {shownAvailability.error ? <p>{shownAvailability.error}</p> : shownAvailability.data ? <>
              <p className="campus-court-status" data-status={shownAvailability.data.current?.status}>
                <span />{courtStatus[shownAvailability.data.current?.status] || "Status unavailable"}{shownAvailability.data.current?.until ? ` until ${cairoClock.format(new Date(shownAvailability.data.current.until))}` : ""}
              </p>
              {shownAvailability.data.space?.canBook && <a className="campus-link" href={`/space-reservations?space=${encodeURIComponent(reserveId)}`} onClick={openBooking}>Reserve this court <Icon name="right" /></a>}
            </> : <p role="status">Checking court availability…</p>}
          </div>}
          {selected.kind === "court" && !reserveId && <p className="campus-detail-note">Online reservations are unavailable for this court.</p>}
          {!routeOpen && !selected.closed && <button className="campus-directions" type="button" onClick={() => setRouteOpen(true)}><Icon name="directions" /> Walking directions</button>}
          {selected.source && <a className="campus-source" href={selected.source} target="_blank" rel="noreferrer">Location source ↗</a>}
        </section>}
        {routeOpen && <section className="campus-route-panel">
          <div className="campus-detail-title"><div><h2>Walking directions</h2><p>To {selected?.name}</p></div><button type="button" className="campus-close" title="Close directions" aria-label="Close directions" onClick={() => { setRouteOpen(false); setPicking(false); }}><Icon name="close" /></button></div>
          <label>Start from<select value={start} onChange={(event) => { setStart(event.target.value); setLocationMessage(""); }}>
            <option value="">Choose a starting point</option>
            {location && <option value="position">{location.label}</option>}
            {campusGates.map((place) => <option key={place.id} value={place.id}>{place.name}</option>)}
          </select></label>
          <div className="campus-route-actions">
            <button className="campus-action" type="button" onClick={locate} disabled={locating}><Icon name="locate" />{locating ? "Locating…" : "Use my location"}</button>
            <button className="campus-action" type="button" onClick={() => {
              setLocationMessage("");
              setPicking(true);
              mapRef.current.scrollIntoView({ block: "nearest" });
            }} aria-pressed={picking}><Icon name="directions" /> Pick on map</button>
          </div>
          {locationMessage && <p role="status">{locationMessage}</p>}
          {route ? <div className="campus-route-result" role="status">
            <strong>{route.meters ? `About ${route.minutes} min · ${route.meters} m` : "You’re at the mapped arrival point"}</strong>
            <p>{route.approximate ? "The route ends on the nearest mapped path." : selected.precision === "building" ? "Follow the route to a mapped building entrance." : "Follow the highlighted paths."}
              {route.usesSteps && " Includes stairs."}{route.usesIndoor && " Includes mapped ground-floor corridors."}</p>
            <button type="button" className="campus-action campus-action-primary" onClick={() => { zoomToRoute(); mapRef.current.scrollIntoView({ block: "nearest" }); }}><Icon name="expand" /> Show full route</button>
          </div> : selected && origin && <p role="status">No connected walking path was found. Try a nearby entrance or starting point.</p>}
        </section>}
      </aside>
    </div>;
  return <section className="campus-page" data-ui>
    <style>{campusMapStyles}</style>
    <header className="campus-title">
      <div><h1>Campus map</h1><p>German University in Cairo · New Cairo</p></div>
      <a href={officialCampusMap} target="_blank" rel="noreferrer">GUC campus guide ↗</a>
    </header>
    {expanded ? <dialog className="campus-expanded" aria-label="Expanded campus map" ref={dialogRef}
      onCancel={(event) => { event.preventDefault(); closeExpandedMap(); }}>
      <header className="campus-expanded-header">
        <button type="button" autoFocus onClick={closeExpandedMap}><Icon name="left" /> Back to directory</button>
      </header>
      {workspace}
      <slot name="ada" />
    </dialog> : workspace}
  </section>;
}
