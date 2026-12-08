import { useEffect, useState } from "react";
import { api, explainApiError } from "../api.js";

const endpoint = "/api/exam-voting";
const dateFormat = new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeZone: "UTC" });
const formatDate = (date) => dateFormat.format(new Date(date));
const statusNames = { open: "Voting open", closed: "Awaiting result", published: "Result published", cancelled: "Cancelled" };

function PollEditor({ offerings, save, busy }) {
  const [optionCount, setOptionCount] = useState(2);
  function submit(event) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    save({
      offering: fields.get("offering"),
      kind: fields.get("kind"),
      closesOn: fields.get("closesOn"),
      dates: fields.getAll("date"),
    });
  }

  return <form className="panel exam-vote-form" onSubmit={submit}>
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
        <input name="closesOn" type="date" required />
      </label>
    </div>
    <fieldset className="exam-vote-options">
      <legend>Proposed exam dates</legend>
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
    <button className="primary-button" disabled={busy || !offerings.length}>Open voting</button>
    {!offerings.length && <p>Publish a course offering in an active term to create a poll.</p>}
  </form>;
}

function PollCard({ poll, coordinator, save, busy, voteError }) {
  const [selection, setSelection] = useState("");
  const [showCancel, setShowCancel] = useState(false);
  const total = poll.options.reduce((sum, option) => sum + (option.votes ?? 0), 0);
  const highest = Math.max(...poll.options.map(option => option.votes ?? 0));
  const showVote = !coordinator && poll.status === "open" && !poll.ownVote;
  const showPublish = coordinator && poll.status === "closed" && total > 0;
  const selectable = showVote || showPublish;
  const canCancel = coordinator && ["open", "closed"].includes(poll.status);

  function submit(event) {
    event.preventDefault();
    save(poll.id, showVote ? "vote" : "resolve", { date: selection });
  }

  return <article className="panel exam-vote-card">
    <div className="panel-heading">
      <div>
        <h2>{poll.courseName}</h2>
        <p>{poll.courseCode} · {poll.termCode} · {poll.kind === "midterm" ? "Midterm" : "Final"}</p>
      </div>
      <strong className="exam-vote-status">{statusNames[poll.status]}</strong>
    </div>
    {poll.resultDate && <p className="exam-vote-result">Selected date <strong>{formatDate(poll.resultDate)}</strong></p>}
    {poll.cancellationReason && <p>Cancellation reason: {poll.cancellationReason}</p>}
    {poll.status === "open" && <p>Vote through {formatDate(poll.closesOn)} (Cairo time).</p>}
    <div role="status">
      {poll.ownVote && <p className="feedback exam-vote-saved">
        <svg aria-hidden="true" viewBox="0 0 24 24" focusable="false">
          <path d="m5 12 4 4L19 6" />
        </svg>
        <span><strong>Vote saved.</strong> Your vote: <strong>{formatDate(poll.ownVote)}</strong></span>
      </p>}
    </div>
    {showPublish && poll.options.filter(option => option.votes === highest).length > 1 &&
      <p>The vote is tied. Choose one of the dates with the most votes.</p>}
    {coordinator && poll.status === "closed" && !total && <p>No votes were cast. Cancel this poll to open voting again.</p>}
    {voteError && <p className="feedback exam-vote-error" role="alert">{voteError}</p>}
    <form onSubmit={submit}>
      <fieldset className="exam-vote-options">
        <legend>{showVote ? "Choose one date" : showPublish ? "Choose the winning date" : "Proposed dates"}</legend>
        {poll.options.map(option => <label className="exam-vote-option" key={option.date}>
          {selectable && <input type="radio" name="exam-date" value={option.date}
            checked={selection === option.date} onChange={() => setSelection(option.date)}
            disabled={busy || (showPublish && option.votes !== highest)} required />}
          <span>{formatDate(option.date)}</span>
          {option.votes !== undefined && <span>{option.votes} {option.votes === 1 ? "vote" : "votes"}</span>}
        </label>)}
      </fieldset>
      {showVote && <p>You can vote once. Your choice is final once submitted.</p>}
      {selectable && <button className="primary-button" disabled={busy || !selection}>
        {showVote ? "Submit vote" : "Publish result"}
      </button>}
    </form>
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
  const [voteFailure, setVoteFailure] = useState(null);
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

  async function save(path, method, body, message, votedPollId) {
    setBusy(true);
    setError("");
    setFeedback("");
    setVoteFailure(null);
    try {
      const result = await api(path, { token, method, body });
      if (votedPollId) {
        setData(current => ({
          ...current,
          polls: current.polls.map(poll => poll.id === votedPollId
            ? { ...poll, ownVote: result.ownVote }
            : poll),
        }));
        return;
      }
      if (path === endpoint) {
        setEditor(false);
        setKind("all");
      }
      setFeedback(message);
      setData(await api(endpoint, { token }));
    } catch (error) {
      const detail = explainApiError(error);
      if (votedPollId) setVoteFailure({ id: votedPollId, message: `Vote not saved. ${detail}` });
      else setError(detail);
      if (error.status === 409) setAttempt(value => value + 1);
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
      {coordinator && data && <button type="button" className="outline-button" disabled={busy}
        onClick={() => { setError(""); setEditor(value => !value); }}>{editor ? "Close editor" : "Create poll"}</button>}
    </header>
    {error && <p className="feedback error" role="alert">{error} <button className="outline-button"
      onClick={() => { setError(""); setAttempt(value => value + 1); }}>Reload polls</button></p>}
    {feedback && <p className="feedback" role="status">{feedback}</p>}
    {editor && <PollEditor offerings={data.offerings} busy={busy}
      save={body => save(endpoint, "POST", body, "Poll opened.")} />}
    {data ? <>
      <label className="field exam-vote-filter">Exam type
        <select value={kind} onChange={event => setKind(event.target.value)}>
          <option value="all">All exams</option><option value="midterm">Midterms</option><option value="final">Finals</option>
        </select>
      </label>
      {polls.length ? polls.map(poll => <PollCard key={poll.id} poll={poll} coordinator={coordinator} busy={busy}
        voteError={voteFailure?.id === poll.id ? voteFailure.message : ""}
        save={(id, action, body) => save(`${endpoint}/${id}/${action}`, action === "vote" ? "PUT" : "POST", body,
          body.reason ? "Poll cancelled." : "Exam date published.", action === "vote" ? id : undefined)} />)
        : <p className="panel">No polls to show for this exam type.</p>}
    </> : !error && <p role="status">Loading exam polls…</p>}
  </section>;
}
