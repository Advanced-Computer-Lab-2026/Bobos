import { useCallback, useEffect, useRef, useState } from "react";
import { api, explainApiError } from "../api.js";
import { Modal } from "./AcademicWorkspace.jsx";
import PaperTossButton from "./PaperTossButton.jsx";

const endpoint = "/api/spaces";
const dayFormat = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
const shortDayFormat = new Intl.DateTimeFormat("en-GB", { weekday: "short", timeZone: "UTC" });
const clockFormat = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Africa/Cairo", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

const asDate = (value) => new Date(`${value}T12:00:00Z`);
const longDay = (value) => dayFormat.format(asDate(value));
const shortDay = (value) => shortDayFormat.format(asDate(value));
const checkedAt = (value) => (value ? clockFormat.format(new Date(value)) : "");
const kindNames = { room: "Room", court: "Court" };
const slotStates = { free: "Free", yours: "Yours", taken: "Booked", passed: "Passed", class: "Teaching" };

function SpaceRow({ space, selected, onSelect, onClear, onReserve, busy, date, focused }) {
  const total = space.slots.length;
  const facts = [
    kindNames[space.kind],
    space.building,
    space.floor,
    space.capacity ? `seats ${space.capacity}` : "",
  ].filter(Boolean).join(" · ");
  return <article className="space-card" data-kind={space.kind} data-space-id={space.id} data-campus-space={space.slug}>
    <div className="space-card-heading">
      <h2>{space.name}</h2>
      <span className="space-card-free" data-empty={space.isClosed || space.freeCount === 0 || undefined}>
        {space.isClosed ? "Closed" : space.freeCount === 0 ? "Fully booked" : `${space.freeCount} of ${total} free`}
      </span>
    </div>
    <div className="space-card-meta"><p>{facts}</p><p>{space.features.join(" · ")}</p><span>Open {space.hours} · {space.slotMinutes} minute reservations</span></div>
    {space.isClosed ? <p className="space-card-closed">{space.closedNote}</p> : <ul className="space-slots" aria-label={focused ? "Hourly time slots" : `${space.name} hours`}>
      {space.slots.map((slot) => {
        const isSelected = selected?.spaceId === String(space.id) && selected?.startMinute === slot.startMinute;
        const unavailable = slot.state !== "free";
        return <li key={slot.startMinute}>
          <button type="button" className="space-slot" data-state={slot.state} data-start-minute={slot.startMinute} data-selected={isSelected || undefined}
            aria-pressed={slot.state === "free" ? isSelected : undefined}
            aria-label={`${space.name}, ${slot.label}, ${slotStates[slot.state]}`}
            disabled={busy || unavailable} onClick={() => onSelect(space, slot)}>
            <span className="space-slot-time">{slot.label}</span>
            <span className="space-slot-state">{isSelected ? "Selected" : slotStates[slot.state]}</span>
          </button>
        </li>;
      })}
    </ul>}
    {selected?.spaceId === String(space.id) && <div className="space-row-action" role="group" aria-label="Selected slot">
      <p className="space-row-choice"><strong>{selected.name}</strong> · {longDay(date)} · {selected.label}</p>
      <div className="space-row-buttons">
        <button type="button" className="text-button" disabled={busy} onClick={onClear}>Clear</button>
        <button type="button" className="primary-button" disabled={busy} aria-busy={busy} onClick={onReserve}>
          {busy ? "Reserving…" : "Reserve slot"}
        </button>
      </div>
    </div>}
  </article>;
}

function ReservationRow({ booking, onCancel, busy }) {
  const past = !booking.canCancel;
  return <li className="space-reservation" data-past={past || undefined} data-cancelled={booking.status === "cancelled" || undefined}>
    <div className="space-reservation-when">
      <strong>{longDay(booking.date)}</strong>
      <span>{booking.label}</span>
    </div>
    <div className="space-reservation-where">
      <strong>{booking.space.name}</strong>
      <span>{kindNames[booking.space.kind]} · {booking.space.building}</span>
    </div>
    <div className="space-reservation-reference">
      <span>Reference</span>
      <strong>{booking.reference}</strong>
    </div>
    <div className="space-reservation-action">
      {booking.status === "cancelled" ? <span className="space-reservation-state">Cancelled</span>
        : booking.canCancel ? <PaperTossButton disabled={busy} tossing={busy}
          label={`Cancel the booking for ${booking.space.name} on ${longDay(booking.date)} at ${booking.label}`}
          onClick={() => onCancel(booking)}>Cancel</PaperTossButton>
          : <span className="space-reservation-state">Finished</span>}
    </div>
  </li>;
}

export default function BookingPage({ token, initialSpace, initialDate }) {
  const [date, setDate] = useState(/^\d{4}-\d{2}-\d{2}$/.test(initialDate) ? initialDate : "");
  const [data, setData] = useState(null);
  const [reservations, setReservations] = useState(null);
  const [kind, setKind] = useState("all");
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(null);
  const [result, setResult] = useState(null);
  const [cancelTarget, setCancelTarget] = useState(null);
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const loadedDate = useRef("");
  const reservationsSection = useRef(null);

  const loadReservations = useCallback(async () => {
    const payload = await api(`${endpoint}/bookings`, { token });
    setReservations(payload);
    return payload;
  }, [token]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError("");
    api(`${endpoint}${date ? `?date=${date}` : ""}`, { token })
      .then((payload) => {
        if (cancelled) return;
        loadedDate.current = payload.date;
        setData(payload);
        setDate(payload.date);
      })
      .catch((requestError) => {
        if (cancelled || requestError.name === "AbortError") return;
        if (date && requestError.status === 400 && !loadedDate.current) {
          setDate("");
          return;
        }
        setError(explainApiError(requestError));
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [token, date, attempt]);

  useEffect(() => {
    if (date && loadedDate.current !== date) return;
    loadReservations().catch((requestError) => setError(explainApiError(requestError)));
  }, [date, loadReservations]);

  const refresh = useCallback(async () => {
    setAttempt((value) => value + 1);
    await loadReservations().catch(() => {});
  }, [loadReservations]);

  async function reserve() {
    if (!selected) return;
    setBusy(true);
    setError("");
    try {
      const response = await api(`${endpoint}/${selected.spaceId}/bookings`, {
        token, method: "POST", body: { date, startMinute: selected.startMinute },
      });
      setSelected(null);
      setResult({ kind: "booked", ...response });
      setAttempt((value) => value + 1);
      await loadReservations().catch(() => {});
    } catch (requestError) {
      setSelected(null);
      setAttempt((value) => value + 1);
      if (requestError.status === 409) {
        setConflict({ message: explainApiError(requestError), code: requestError.data?.code });
      } else {
        setError(explainApiError(requestError));
      }
    } finally {
      setBusy(false);
    }
  }

  async function cancelBooking() {
    if (!cancelTarget) return;
    setCancelling(true);
    setCancelError("");
    try {
      const response = await api(`${endpoint}/bookings/${cancelTarget.id}/cancel`, { token, method: "POST" });
      setCancelTarget(null);
      setResult({ kind: "cancelled", ...response });
      setAttempt((value) => value + 1);
      await loadReservations().catch(() => {});
    } catch (requestError) {
      setCancelError(explainApiError(requestError));
      if ([400, 404, 409].includes(requestError.status)) {
        setCancelTarget(null);
        setAttempt((value) => value + 1);
      }
    } finally {
      setCancelling(false);
    }
  }

  function chooseSlot(space, slot) {
    setSelected((current) => current?.spaceId === String(space.id) && current?.startMinute === slot.startMinute
      ? null : { spaceId: String(space.id), startMinute: slot.startMinute, label: slot.label, name: space.name });
  }

  const allSpaces = data?.spaces ?? [];
  const focus = initialSpace && allSpaces.find((space) => initialSpace === space.slug || initialSpace === String(space.id));
  const currentGrid = data?.date === date;
  const matches = (currentGrid ? allSpaces : []).filter((space) => (kind === "all" || space.kind === kind)
    && [space.name, space.building, space.floor, ...space.features].join(" ").toLowerCase().includes(search.trim().toLowerCase()));
  const spaces = matches.includes(focus) ? [focus, ...matches.filter((space) => space !== focus)] : matches;
  const upcoming = reservations?.upcoming ?? [];
  const past = reservations?.past ?? [];

  return <section className="space-booking" data-ada-space={focus?.slug || focus?.id || initialSpace || undefined} data-ada-date={date || undefined}>
    <header className="space-booking-header">
      <div>
        <h1>Space reservations</h1>
        <p className="space-booking-lede">A place to study, teach or play. Find a space and choose a free hour.</p>
      </div>
      <p className="space-booking-freshness">
        <span>{data ? `Checked ${checkedAt(data.checkedAt)} · Cairo` : "Checking availability…"}</span>
        <button type="button" className="text-button" onClick={refresh} disabled={loading}>Refresh</button>
      </p>
    </header>

    {error && <p className="feedback error" role="alert">{error} <button type="button" className="text-button"
      onClick={() => setAttempt((value) => value + 1)}>Try again</button></p>}

    {data && <div className="space-day-rail" role="group" aria-label="Choose a day">
      {data.windowDays.map((day) => <button type="button" key={day.date} className="space-day" data-date={day.date} data-selected={day.date === date || undefined}
        aria-pressed={day.date === date} aria-label={`${day.isToday ? "Today, " : ""}${longDay(day.date)}`}
        onClick={() => {
          setSelected(null);
          setDate(day.date);
          const url = new URL(window.location.href);
          url.searchParams.set("date", day.date);
          window.history.replaceState(window.history.state, "", url);
        }}>
        <span className="space-day-name">{day.isToday ? "Today" : shortDay(day.date)}</span>
        <span className="space-day-number">{day.dayNumber}</span>
        <span className="space-day-month">{day.month}</span>
        {!day.isOpen && <span className="space-day-closed">Closed</span>}
      </button>)}
    </div>}

    <div className="space-toolbar">
      <label className="space-search">Find a space<input type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder="Name, building or facility" /></label>
      <div className="space-filter" role="group" aria-label="Filter spaces">
        {[["all", "All spaces"], ["room", "Rooms"], ["court", "Courts"]].map(([value, label]) =>
          <button type="button" key={value} className="space-filter-button" data-selected={kind === value || undefined}
            aria-pressed={kind === value} onClick={() => setKind(value)}>{label}</button>)}
      </div>
      <p className="space-legend">
        <span data-state="free">Free</span>
        <span data-state="yours">Yours</span>
        <span data-state="taken">Booked</span>
        <span data-state="class">Teaching</span>
      </p>
    </div>

    {currentGrid && <div className="space-register-heading"><div><h2>{longDay(date)}</h2><p>All times in Cairo · {spaces.length} {spaces.length === 1 ? "space" : "spaces"}</p></div><span>Select a free hour below</span></div>}

    {!selected && <p className="space-booking-hint">Pick a free hour to reserve it. Booked, teaching and passed hours are unavailable.</p>}

    {loading && !currentGrid && <p role="status">Loading spaces…</p>}
    {currentGrid && spaces.length === 0 && <div className="space-no-results"><p>No spaces match your search.</p><button type="button" className="outline-button" onClick={() => { setSearch(""); setKind("all"); }}>Clear filters</button></div>}
    <div className="space-register">
      {spaces.map((space) => <SpaceRow key={space.id} space={space} selected={selected} onSelect={chooseSlot}
        onClear={() => setSelected(null)} onReserve={reserve} busy={busy || loading} date={date} focused={space === focus} />)}
    </div>

    <section className="space-reservations" aria-labelledby="space-reservations-title" ref={reservationsSection}>
      <header className="space-reservations-heading">
        <h2 id="space-reservations-title">My reservations</h2>
        <span className="result-count" aria-label={`${upcoming.length} upcoming`}>{upcoming.length}</span>
      </header>
      {reservations === null ? <p role="status">Loading your reservations…</p>
        : upcoming.length === 0 && past.length === 0 ? <div className="space-reservations-empty">
          <img src="/portal-studio/images/extra-hours-folder.svg" width="72" height="54" alt="" />
          <div><h3>No reservations yet</h3><p>An hour you book appears here with its reference, and you can cancel it until it starts.</p></div>
        </div> : <>
          {upcoming.length > 0 && <ul className="space-reservation-list">
            {upcoming.map((booking) => <ReservationRow key={booking.id} booking={booking} onCancel={(target) => { setCancelError(""); setCancelTarget(target); }} busy={cancelling} />)}
          </ul>}
          {upcoming.length === 0 && <p className="space-reservations-note">Nothing booked ahead. Your finished and cancelled bookings stay below.</p>}
          {past.length > 0 && <details className="space-reservations-history">
            <summary>Earlier bookings ({past.length})</summary>
            <ul className="space-reservation-list">
              {past.map((booking) => <ReservationRow key={booking.id} booking={booking} onCancel={() => {}} busy={cancelling} />)}
            </ul>
          </details>}
        </>}
    </section>

    {result && <Modal title={result.kind === "booked" ? "Slot reserved" : "Booking cancelled"}
      className="space-result-dialog" onClose={() => setResult(null)}>
      <dl className="space-result-facts">
        <div><dt>Space</dt><dd>{result.booking.space.name}</dd></div>
        <div><dt>When</dt><dd>{longDay(result.booking.date)} · {result.booking.label}</dd></div>
        <div><dt>Reference</dt><dd>{result.booking.reference}</dd></div>
      </dl>
      <div className="space-result-change">
        <div className="space-result-state"><span>Before</span>
          <strong>{result.kind === "booked" ? "Open to every student" : "Reserved for you"}</strong></div>
        <span className="space-result-arrow" aria-hidden="true">→</span>
        <div className="space-result-state space-result-state-after"><span>Now</span>
          <strong>{result.kind === "booked" ? "Reserved for you" : "Open to every student"}</strong></div>
      </div>
      <p className="space-result-note">{result.kind === "booked"
        ? `Other students now see this hour as booked. ${result.space.free} of ${result.space.total} slots are still open in ${result.space.name} that day.`
        : `The hour is back in the grid and other students can book it. ${result.space.free} of ${result.space.total} slots are open in ${result.space.name} that day.`}</p>
      <div className="form-footer">
        <button type="button" className="outline-button" onClick={() => setResult(null)} autoFocus>Done</button>
        <button type="button" className="primary-button" onClick={() => {
          setResult(null);
          requestAnimationFrame(() => reservationsSection.current?.scrollIntoView({ block: "start" }));
        }}>View my reservations</button>
      </div>
    </Modal>}

    {conflict && <Modal title={conflict.code === "studentBusy" ? "You already have that hour" : "That slot is no longer free"}
      className="space-conflict-dialog" onClose={() => setConflict(null)}>
      <p className="space-result-note">{conflict.message}</p>
      <p className="space-result-note">The grid behind this message has been reloaded with the current availability.</p>
      <div className="form-footer">
        <button type="button" className="primary-button" onClick={() => setConflict(null)} autoFocus>Show the latest availability</button>
      </div>
    </Modal>}

    {cancelTarget && <Modal title="Cancel this booking?" className="space-cancel-dialog"
      busy={cancelling} onClose={() => { if (!cancelling) setCancelTarget(null); }}>
      <dl className="space-result-facts">
        <div><dt>Space</dt><dd>{cancelTarget.space.name}</dd></div>
        <div><dt>When</dt><dd>{longDay(cancelTarget.date)} · {cancelTarget.label}</dd></div>
        <div><dt>Reference</dt><dd>{cancelTarget.reference}</dd></div>
      </dl>
      <p className="space-result-note">The hour goes back to the grid for every student. You keep the booking in your history marked cancelled.</p>
      {cancelError && <p className="feedback error" role="alert">{cancelError}</p>}
      {cancelling && <p className="space-action-progress" role="status">Cancelling the booking…</p>}
      <div className="form-footer">
        <button type="button" className="outline-button" disabled={cancelling} onClick={() => setCancelTarget(null)} autoFocus>Keep booking</button>
        <PaperTossButton disabled={cancelling} tossing={cancelling} label="Cancel this booking" onClick={cancelBooking}>
          {cancelling ? "Cancelling…" : "Cancel booking"}
        </PaperTossButton>
      </div>
    </Modal>}
  </section>;
}
