import { useEffect, useId, useState } from "react";
import { api, explainApiError } from "../api.js";
import OfferingCourseIcon from "./OfferingCourseIcon.jsx";

const endpoint = "/api/exam-voting";
const dateFormat = new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeZone: "UTC" });
const formatDate = (date) => dateFormat.format(new Date(date));
const weekdayFormat = new Intl.DateTimeFormat("en-GB", { weekday: "long", timeZone: "UTC" });
const cairoDate = new Intl.DateTimeFormat("en-CA", { dateStyle: "short", timeZone: "Africa/Cairo" });
const statusNames = { open: "Voting open", closed: "Awaiting result", published: "Result published", cancelled: "Cancelled" };

function PollEditor({ offerings, polls, save, busy }) {
  const [optionCount, setOptionCount] = useState(2);
  const [errors, setErrors] = useState([]);
  const today = cairoDate.format(new Date());

  async function submit(event) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const offering = fields.get("offering");
    const kind = fields.get("kind");
    const closesOn = fields.get("closesOn");
    const dates = fields.getAll("date");
    const problems = [];
    if (!offering) problems.push("Choose a course offering.");
    if (!closesOn) problems.push("Choose the last day to vote.");
    else if (closesOn < cairoDate.format(new Date())) problems.push("The last day to vote must be today or later in Cairo.");
    if (dates.some(date => !date)) problems.push("Enter every proposed exam date.");
    if (new Set(dates.filter(Boolean)).size < dates.filter(Boolean).length) problems.push("Choose a different date for each option.");
    if (closesOn && dates.some(date => date && date <= closesOn)) problems.push("Each exam date must be after the last day to vote.");
    if (polls.some(poll => poll.offering === offering && poll.kind === kind && poll.status !== "cancelled")) {
      problems.push("A poll already exists for this course and exam type. Choose another offering or exam type.");
    }
    setErrors(problems);
    if (problems.length) return;
    const error = await save({ offering, kind, closesOn, dates });
    if (error) setErrors([error]);
  }

  return <form className="panel exam-vote-form" noValidate onSubmit={submit}>
    <h2>Create a poll</h2>
    <div className="exam-vote-fields">
      <label className="field">Course offering
        <select name="offering" required defaultValue="">
          <option value="" disabled>Select a course</option>
          {offerings.map(item => <option value={item.id} key={item.id}>
            {item.courseCode} · {item.courseName} · {item.termCode}
          </option>)}
        </select>
      </label>
      <label className="field">Exam type
        <select name="kind"><option value="midterm">Midterm</option><option value="final">Final</option></select>
      </label>
      <label className="field">Last day to vote (Cairo)
        <input name="closesOn" type="date" min={today} required />
      </label>
    </div>
    <fieldset className="exam-vote-options">
      <legend>Proposed exam dates</legend>
      <p className="exam-vote-help">Choose distinct dates after the last day to vote.</p>
      <div className="exam-vote-fields">
        {Array.from({ length: optionCount }, (_, index) => <label className="field" key={index}>
          Date {index + 1}<input name="date" type="date" required />
        </label>)}
      </div>
      <div className="exam-vote-actions">
        {optionCount < 6 && <button type="button" className="outline-button" onClick={() => setOptionCount(count => count + 1)}>Add date</button>}
        {optionCount > 2 && <button type="button" className="outline-button" onClick={() => setOptionCount(count => count - 1)}>Remove last date</button>}
      </div>
    </fieldset>
    {errors.length > 0 && <ul className="feedback error exam-vote-errors" role="alert">
      {errors.map(error => <li key={error}>{error}</li>)}
    </ul>}
    <button className="primary-button" disabled={busy || !offerings.length}>{busy ? "Opening voting…" : "Open voting"}</button>
    {!offerings.length && <p>Publish a course offering in an active term to create a poll.</p>}
  </form>;
}

function PollCard({ poll, coordinator, save, busy }) {
  const optionId = useId();
  const [selection, setSelection] = useState("");
  const [showCancel, setShowCancel] = useState(false);
  const total = poll.options.reduce((sum, option) => sum + (option.votes ?? 0), 0);
  const highest = Math.max(...poll.options.map(option => option.votes ?? 0));
  const showVote = !coordinator && poll.status === "open" && !poll.ownVote;
  const showPublish = coordinator && poll.status === "closed" && total > 0;
  const selectable = showVote || showPublish;
  const showTotals = poll.options.some(option => option.votes !== undefined);
  const confirmedForStudent = Boolean(poll.resultDate && !coordinator);
  const DatesPanel = confirmedForStudent ? "details" : "div";
  const canCancel = coordinator && ["open", "closed"].includes(poll.status);

  function submit(event) {
    event.preventDefault();
    save(poll.id, showVote ? "vote" : "resolve", { date: selection });
  }

  return <article className="panel exam-vote-card">
    <div className="panel-heading">
      <div className="exam-vote-course-title">
        <OfferingCourseIcon code={poll.courseCode} />
        <div>
          <h2>{poll.courseName}</h2>
          <p>{poll.courseCode} · {poll.termCode} · {poll.kind === "midterm" ? "Midterm" : "Final"}</p>
        </div>
      </div>
      <strong className="exam-vote-status" data-status={poll.status}>{statusNames[poll.status]}</strong>
    </div>
    {poll.resultDate && <div className="exam-vote-result">
      <span className="exam-vote-result-icon" aria-hidden="true">
        <svg width="25" height="25" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <rect x="3.5" y="5" width="17" height="16" rx="3" />
          <path d="M7.5 3.5v4m9-4v4M4 10h16m-11 5 2 2 4-4" />
        </svg>
      </span>
      <div><span className="exam-vote-result-label">Confirmed exam date</span>
        <time dateTime={poll.resultDate}>{formatDate(poll.resultDate)}</time>
        <span className="exam-vote-result-day">{weekdayFormat.format(new Date(poll.resultDate))}</span>
      </div>
    </div>}
    {poll.cancellationReason && <p>Cancellation reason: {poll.cancellationReason}</p>}
    {poll.status === "open" && <dl className="exam-vote-summary">
      {poll.status === "open" && <div className="exam-vote-deadline"><dt>Last day to vote · Cairo time</dt><dd><time dateTime={poll.closesOn}>{formatDate(poll.closesOn)}</time></dd></div>}
    </dl>}
    {poll.ownVote && <div className="exam-vote-receipt" role="status">
      <svg aria-hidden="true" width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="10" cy="10" r="7.5" /><path d="m6.75 10 2.1 2.1 4.4-4.4" />
      </svg>
      <strong>Vote recorded</strong>
    </div>}
    {showPublish && poll.options.filter(option => option.votes === highest).length > 1 &&
      <p>The vote is tied. Choose one of the dates with the most votes.</p>}
    {coordinator && poll.status === "closed" && !total && <p>No votes were cast. Cancel this poll to open voting again.</p>}
    <DatesPanel className={confirmedForStudent ? "exam-vote-date-history" : undefined}>
      {confirmedForStudent && <summary>View all proposed dates</summary>}
      <form onSubmit={submit}>
      <fieldset className="exam-vote-options">
        <legend>{showVote ? "Choose one date" : showPublish ? "Choose the winning date" : "Proposed dates"}</legend>
        <div className="exam-vote-table-wrap">
          <table className="exam-vote-table" aria-label={`Proposed dates for ${poll.courseCode}`}>
            <thead><tr>
              {selectable && <th scope="col" className="exam-vote-pick">Pick</th>}
              <th scope="col">Exam date</th>
              {showTotals && <th scope="col" className="exam-vote-tally">Votes</th>}
            </tr></thead>
            <tbody>{poll.options.map((option, index) => {
              const date = formatDate(option.date);
              const inputId = `${optionId}-${index}`;
              const selected = selection === option.date || poll.ownVote === option.date;
              return <tr key={option.date} data-highlight={selected || poll.resultDate === option.date || undefined}>
                {selectable && <td className="exam-vote-pick"><input id={inputId} type="radio" name="exam-date" value={option.date}
                  aria-label={date} checked={selection === option.date} onChange={() => setSelection(option.date)}
                  disabled={busy || (showPublish && option.votes !== highest)} required /></td>}
                <th scope="row">
                  {selectable ? <label htmlFor={inputId}><time dateTime={option.date}>{date}</time></label>
                    : <time dateTime={option.date}>{date}</time>}
                  <small>{weekdayFormat.format(new Date(option.date))}</small>
                  {poll.resultDate === option.date && <span className="exam-vote-confirmed">Confirmed</span>}
                </th>
                {showTotals && <td className="exam-vote-tally">
                  <span>{option.votes} {option.votes === 1 ? "vote" : "votes"}</span>
                  {total > 0 && <progress aria-hidden="true" value={option.votes} max={total} />}
                </td>}
              </tr>;
            })}</tbody>
          </table>
        </div>
      </fieldset>
      {showVote && <p className="exam-vote-help">You can vote once. You can’t change your vote after submitting.</p>}
      {selectable && <button className="primary-button" disabled={busy || !selection}>
        {showVote ? "Submit vote" : "Publish result"}
      </button>}
      </form>
    </DatesPanel>
    {canCancel && <button type="button" className="outline-button" disabled={busy} aria-expanded={showCancel}
      onClick={() => setShowCancel(value => !value)}>{showCancel ? "Keep poll" : "Cancel poll…"}</button>}
    {canCancel && showCancel && <form className="exam-vote-form" onSubmit={event => {
      event.preventDefault();
      save(poll.id, "resolve", { reason: new FormData(event.currentTarget).get("reason") });
    }}>
      <label className="field">Reason for cancelling<textarea name="reason" maxLength={300} required /></label>
      <button className="outline-button" disabled={busy}>Confirm cancellation</button>
    </form>}
  </article>;
}

export default function ExamVotingPage({ token, coordinator }) {
  const [data, setData] = useState(null);
  const [kind, setKind] = useState("all");
  const [editor, setEditor] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    api(endpoint, { token, signal: controller.signal })
      .then(setData)
      .catch(error => {
        if (error.name !== "AbortError") setError(explainApiError(error));
      });
    return () => controller.abort();
  }, [token, attempt]);

  async function save(path, method, body, message) {
    setBusy(true);
    setError("");
    setFeedback("");
    try {
      await api(path, { token, method, body });
      if (path === endpoint) {
        setEditor(false);
        setKind("all");
      }
      setData(await api(endpoint, { token }));
      if (message) setFeedback(message);
    } catch (error) {
      if (error.status === 409) setAttempt(value => value + 1);
      if (path === endpoint) return explainApiError(error);
      setError(explainApiError(error));
    } finally {
      setBusy(false);
    }
  }

  const polls = data?.polls.filter(poll => kind === "all" || poll.kind === kind) ?? [];

  return <section className="exam-voting">
    <header className="exam-vote-header">
      <div><h1>Exam date voting</h1>
        <p>{coordinator ? "Open voting and publish dates for midterms and finals." : "Vote on exam dates for your registered courses."}</p>
      </div>
      {coordinator && data && <button type="button" className={editor ? "outline-button" : "primary-button"} disabled={busy}
        onClick={() => { setError(""); setEditor(value => !value); }}>{editor ? "Close editor" : "Create poll"}</button>}
    </header>
    {error && <p className="feedback error" role="alert">{error} <button className="outline-button"
      onClick={() => { setError(""); setAttempt(value => value + 1); }}>Reload polls</button></p>}
    {feedback && <p className="feedback" role="status">{feedback}</p>}
    {editor && <PollEditor offerings={data.offerings} polls={data.polls} busy={busy}
      save={body => save(endpoint, "POST", body, "Poll opened.")} />}
    {data ? <>
      <label className="field exam-vote-filter">Exam type
        <select value={kind} onChange={event => setKind(event.target.value)}>
          <option value="all">All exams</option><option value="midterm">Midterms</option><option value="final">Finals</option>
        </select>
      </label>
      {polls.length ? polls.map(poll => <PollCard key={poll.id} poll={poll} coordinator={coordinator} busy={busy}
        save={(id, action, body) => save(`${endpoint}/${id}/${action}`, action === "vote" ? "PUT" : "POST", body,
          action === "vote" ? "" : body.reason ? "Poll cancelled." : "Exam date published.")} />)
        : <p className="panel">No polls to show for this exam type.</p>}
    </> : !error && <p role="status">Loading exam polls…</p>}
  </section>;
}
