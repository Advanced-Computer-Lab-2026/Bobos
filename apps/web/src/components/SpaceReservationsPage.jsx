import { useEffect, useState } from "react";
import { api } from "../api.js";
import { Modal } from "./AcademicWorkspace.jsx";
import { WorkspaceHeader } from "./WorkspaceUI.jsx";

const endpoint = "/api/space-reservations";
const cairo = "Africa/Cairo";
const time = new Intl.DateTimeFormat("en-GB", { timeZone: cairo, hour: "2-digit", minute: "2-digit" });
const day = new Intl.DateTimeFormat("en-GB", { timeZone: cairo, day: "numeric", month: "short", weekday: "short" });
const labels = {
  available: "Available", booked: "Reserved", class: "Scheduled class", closed: "Closed",
  past: "Ended", started: "Started", confirmed: "Confirmed", inProgress: "In progress",
  completed: "Completed", cancelled: "Cancelled",
};
const categories = { court: "Sports courts", study: "Study spaces", tutorial: "Tutorial rooms", lecture: "Lecture halls" };
const range = (slot) => time.format(Date.parse(slot.startsAt)) + "–" + time.format(Date.parse(slot.endsAt));
const fullWhen = (slot) => day.format(Date.parse(slot.startsAt)) + " · " + range(slot);
const validDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;

function ReservationRows({ reservations, onCancel }) {
  return <ul className="reservation-records">
    {reservations.map((item) => <li key={item.id}>
      <div><strong>{item.space.name}</strong><span>{fullWhen(item)}</span></div>
      <div className="reservation-record-actions">
        <span className="reservation-status" data-state={item.status}>{labels[item.status]}</span>
        {item.status === "confirmed" && <button type="button" className="outline-button"
          aria-label={`Cancel reservation for ${item.space.name}, ${fullWhen(item)}`} onClick={() => onCancel(item)}>Cancel</button>}
      </div>
    </li>)}
  </ul>;
}

export default function SpaceReservationsPage({ token, role }) {
  const [catalogue, setCatalogue] = useState(null);
  const [catalogueError, setCatalogueError] = useState("");
  const [spaceId, setSpaceId] = useState(() => new URLSearchParams(window.location.search).get("space") || "");
  const [date, setDate] = useState(() => new URLSearchParams(window.location.search).get("date") || "");
  const [daily, setDaily] = useState(null);
  const [dailyError, setDailyError] = useState("");
  const [bookings, setBookings] = useState(null);
  const [bookingsError, setBookingsError] = useState("");
  const [showHistory, setShowHistory] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [action, setAction] = useState(null);
  const [actionError, setActionError] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  const ta = role === "teachingAssistant";
  const activeSpace = catalogue?.spaces.find((item) => item.id === spaceId);
  const availability = daily?.space.id === spaceId && daily.date === date ? daily : null;
  const upcoming = bookings?.filter((item) => ["confirmed", "inProgress"].includes(item.status)).reverse();
  const history = bookings?.filter((item) => ["completed", "cancelled"].includes(item.status));

  useEffect(() => {
    const controller = new AbortController();
    api(endpoint, { token, signal: controller.signal }).then((data) => {
      setCatalogueError("");
      setCatalogue(data);
      setDate((current) => validDate(current) && current >= data.date && current <= data.lastDate ? current : data.date);
      setSpaceId((current) => data.spaces.some((item) => item.id === current) ? current
        : data.spaces.find((item) => item.canBook)?.id || "");
    }).catch((error) => { if (!controller.signal.aborted) setCatalogueError(error.message); });
    return () => controller.abort();
  }, [token, refresh]);

  useEffect(() => {
    const controller = new AbortController();
    api(endpoint + "/mine", { token, signal: controller.signal }).then(({ reservations }) => {
      setBookingsError("");
      setBookings(reservations);
    }).catch((error) => { if (!controller.signal.aborted) setBookingsError(error.message); });
    return () => controller.abort();
  }, [token, refresh]);

  useEffect(() => {
    if (!activeSpace || !date) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ space: activeSpace.id, date });
    api(endpoint + "/availability?" + query, { token, signal: controller.signal }).then((data) => {
      setDailyError("");
      setDaily(data);
    }).catch((error) => { if (!controller.signal.aborted) setDailyError(error.message); });
    return () => controller.abort();
  }, [token, activeSpace, date, refresh]);

  function prompt(kind, item) {
    setAction({ kind, item });
    setActionError("");
  }

  async function submitAction(event) {
    event.preventDefault();
    if (busy) return;
    const { kind, item } = action;
    setBusy(true);
    setActionError("");
    setMessage("");
    try {
      const { reservation } = await (kind === "reserve"
        ? api(endpoint, { token, method: "POST", body: { space: item.space.id, startsAt: item.startsAt } })
        : api(endpoint + "/" + item.id, { token, method: "DELETE" }));
      setBookings((current) => [...(current || []).filter((row) => row.id !== reservation.id), reservation]
        .sort((a, b) => b.startsAt.localeCompare(a.startsAt)));
      setAction(null);
      setMessage(kind === "reserve"
        ? `${reservation.space.name} reserved for ${fullWhen(reservation)}.`
        : `Reservation for ${reservation.space.name} cancelled.`);
      setRefresh((count) => count + 1);
    } catch (error) {
      setActionError(error.message);
      if ([400, 409].includes(error.status)) setRefresh((count) => count + 1);
    } finally {
      setBusy(false);
    }
  }

  function retry() {
    setRefresh((count) => count + 1);
  }

  function changeSpace(event) {
    const next = event.target.value;
    setSpaceId(next);
    setDailyError("");
    setDaily(null);
    const url = new URL(window.location.href);
    url.searchParams.set("space", next);
    window.history.replaceState(window.history.state, "", url);
  }

  function changeDate(next) {
    setDate(next);
    setDailyError("");
    setDaily(null);
    const url = new URL(window.location.href);
    url.searchParams.set("date", next);
    window.history.replaceState(window.history.state, "", url);
  }

  function stepDate(amount) {
    const next = new Date(date + "T00:00:00Z");
    next.setUTCDate(next.getUTCDate() + amount);
    changeDate(next.toISOString().slice(0, 10));
  }

  return <div className="space-reservations" data-ui data-ada-space={spaceId} data-ada-date={date}>
    <WorkspaceHeader title="Space reservations"
      description={ta ? "Reserve a teaching room, sports court or study room." : "Reserve a sports court or study room on campus."}
      action={<a className="outline-button" href="/campus-map" onClick={(event) => {
        if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
        event.preventDefault();
        document.dispatchEvent(new CustomEvent("portal:open-service", { detail: { screen: "campus-map" } }));
      }}>Campus map</a>} />

    <p className="reservation-message" role="status">{message}</p>
    <div className="reservation-layout">
      <section className="reservation-availability" aria-labelledby="reservation-availability">
        <div className="reservation-section-heading">
          <h2 id="reservation-availability">Availability</h2><span>Portal bookings · Cairo time</span>
        </div>
        {catalogueError && <p className="reservation-error" role="alert">{catalogueError} <button className="outline-button" onClick={retry}>Try again</button></p>}
        {!catalogue && !catalogueError && <p role="status">Loading spaces…</p>}
        {catalogue && <>
          {ta && !catalogue.spaces.some((item) => ["lecture", "tutorial"].includes(item.type)) && <p>Teaching rooms appear when course offerings with rooms are published.</p>}
          <div className="reservation-filters">
            <label className="reservation-space">Space
              <select value={spaceId} onChange={changeSpace}>
                {!spaceId && <option value="">Choose a space</option>}
                {Object.entries(categories).map(([type, label]) => {
                  const options = catalogue.spaces.filter((item) => item.type === type);
                  return options.length ? <optgroup key={type} label={label}>
                    {options.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                  </optgroup> : null;
                })}
              </select>
            </label>
            <div className="reservation-date">
              <label>Date
                <input type="date" value={date} min={catalogue.date} max={catalogue.lastDate}
                  onChange={(event) => { if (event.target.value) changeDate(event.target.value); }} />
              </label>
              <button type="button" className="outline-button" aria-label="Previous day" disabled={!date || date <= catalogue.date} onClick={() => stepDate(-1)}>‹</button>
              <button type="button" className="outline-button" aria-label="Next day" disabled={!date || date >= catalogue.lastDate} onClick={() => stepDate(1)}>›</button>
            </div>
          </div>
          {dailyError && <p className="reservation-error" role="alert">{dailyError} <button className="outline-button" onClick={retry}>Try again</button></p>}
          {!availability && !dailyError && activeSpace && date && <p role="status">Loading times…</p>}
          {availability && <>
            <div className="reservation-space-heading">
              <span>{availability.space.location}</span>
              <div className="reservation-status" data-state={availability.current.status}>
                {labels[availability.current.status]} now{availability.current.until && (availability.current.status === "closed"
                  ? ` · opens ${day.format(Date.parse(availability.current.until))} at ${time.format(Date.parse(availability.current.until))}`
                  : ` · until ${time.format(Date.parse(availability.current.until))}`)}
              </div>
            </div>
            <ul className="reservation-slots" aria-label="Hourly time slots">
              {availability.slots.map((slot) => <li key={slot.startsAt} data-state={slot.status}>
                <time dateTime={slot.startsAt}>{range(slot)}</time>
                {slot.status === "available" && availability.space.canBook
                  ? <button type="button" className="outline-button" aria-label={`Reserve ${range(slot)}`} onClick={() => prompt("reserve", { ...slot, space: availability.space })}>Reserve</button>
                  : <span>{labels[slot.status]}</span>}
              </li>)}
            </ul>
          </>}
        </>}
      </section>

      <section className="reservation-management" aria-labelledby="my-reservations">
        <div className="reservation-section-heading">
          <h2 id="my-reservations">My reservations</h2>
        </div>
        {bookingsError && <p className="reservation-error" role="alert">{bookingsError} <button className="outline-button" onClick={retry}>Try again</button></p>}
        {!bookings && !bookingsError && <p role="status">Loading your reservations…</p>}
        {upcoming?.length === 0 && <p className="reservation-empty">You have no upcoming reservations.</p>}
        {upcoming?.length > 0 && <ReservationRows reservations={upcoming} onCancel={(item) => prompt("cancel", item)} />}
        {history?.length > 0 && <div className="reservation-history">
          <button type="button" className="outline-button" aria-expanded={showHistory} aria-controls="reservation-history-list"
            onClick={() => setShowHistory(!showHistory)}>{showHistory ? "Hide booking history" : "Booking history"}</button>
          <div id="reservation-history-list" hidden={!showHistory}>
            <ReservationRows reservations={history} />
          </div>
        </div>}
      </section>
    </div>

    {action && <Modal title={action.kind === "reserve" ? "Confirm reservation" : "Cancel reservation"}
      description={`${action.item.space.name} · ${fullWhen(action.item)} Cairo time`} busy={busy} onClose={() => setAction(null)}>
      <form onSubmit={submitAction}>
        {action.kind === "cancel" && <p>This time slot will be available for someone else to reserve.</p>}
        {actionError && <p className="reservation-error" role="alert">{actionError}</p>}
        <div className="reservation-dialog-actions">
          <button type="button" className="outline-button" disabled={busy} onClick={() => setAction(null)}>{action.kind === "reserve" ? "Keep browsing" : "Keep reservation"}</button>
          <button type="submit" className="primary-button" disabled={busy}>{busy ? "Saving…" : action.kind === "reserve" ? "Confirm reservation" : "Cancel reservation"}</button>
        </div>
      </form>
    </Modal>}
  </div>;
}
