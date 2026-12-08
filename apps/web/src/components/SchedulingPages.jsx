import { Modal } from "./AcademicWorkspace.jsx";
import { PreferenceSubmission } from "./StaffPreferences.jsx";
import FilterDisclosure from "./FilterDisclosure.jsx";
import OfferingCourseIcon from "./OfferingCourseIcon.jsx";
import PortalAvatar from "./PortalAvatar.jsx";
import { RecordActions, RecordPages, RegisterRow, StudentRegister, StudentIdentity, scheduleTone } from "./CoordinatorRecords.jsx";
import { termLabel } from "../term-label.js";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { api } from "../api.js";
import PaperTossButton, { waitForPaperToss } from "./PaperTossButton.jsx";

const COURSE_TYPE_LABELS = { core: "Core", elective: "Elective", huma: "Humanities" };
const WEEK = ["Saturday", "Sunday", "Monday", "Tuesday", "Wednesday", "Thursday"];
const semesters = Array.from({ length: 10 }, (_, index) => index + 1);

function GroupAssignmentAction({ student, busy, onAssign }) {
  const reasonId = useId();
  const [dismissed, setDismissed] = useState(false);
  const label = student.assignment ? "Reassign" : "Assign";
  const reason = !student.isActive ? "This student’s account is inactive."
    : student.enrollmentStatus && student.enrollmentStatus !== "active" ? "This student’s enrollment is inactive."
    : busy ? "An assignment is being saved." : "";
  if (!reason) return <button className="outline-button" type="button" onClick={onAssign}>{label}</button>;
  return <span className="assignment-unavailable" onPointerEnter={() => setDismissed(false)}>
    <button className="outline-button" type="button" aria-disabled="true" aria-describedby={reasonId} onFocus={() => setDismissed(false)} onKeyDown={event => {
      if (event.key === "Escape") setDismissed(true);
    }}>{label}</button>
    <span id={reasonId} role="tooltip" hidden={dismissed}>{reason}</span>
  </span>;
}

export function GroupAssignmentsPage({ token, canAssign = false, notify }) {
  const [terms, setTerms] = useState([]);
  const [termId, setTermId] = useState("");
  const [students, setStudents] = useState([]);
  const [groups, setGroups] = useState([]);
  const [search, setSearch] = useState("");
  const [major, setMajor] = useState("");
  const [semester, setSemester] = useState("");
  const [assigned, setAssigned] = useState("");
  const [target, setTarget] = useState(null);
  const [pickedGroup, setPickedGroup] = useState("");
  const [unassignTarget, setUnassignTarget] = useState(null);
  const [unassignError, setUnassignError] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let alive = true;
    api("/api/group-assignments/terms", { token })
      .then(({ terms: rows = [] }) => {
        if (!alive) return;
        setTerms(rows);
        setTermId(rows.find((item) => item.isActive)?.code || rows[0]?.code || "");
      })
      .catch((err) => alive && setError(err.message))
      .finally(() => alive && setLoading(false));
    return () => { alive = false; };
  }, [token]);

  const rosterRequest = useRef(0);
  const load = useCallback(async () => {
    const request = ++rosterRequest.current;
    if (!termId) { setStudents([]); setGroups([]); return; }
    setLoading(true);
    setError("");
    const params = new URLSearchParams({ termId });
    if (search.trim()) params.set("search", search.trim());
    if (major) params.set("major", major);
    if (semester) params.set("semester", semester);
    if (assigned) params.set("assigned", assigned);
    try {
      const [roster, scheduleGroups] = await Promise.all([
        api(`/api/group-assignments/students?${params}`, { token }),
        api(`/api/group-assignments/groups?termId=${encodeURIComponent(termId)}`, { token }),
      ]);
      if (request !== rosterRequest.current) return;
      setStudents(roster.students || []);
      setGroups(scheduleGroups.groups || []);
    } catch (err) {
      if (request !== rosterRequest.current) return;
      setError(err.message);
      setStudents([]);
      setGroups([]);
    } finally { if (request === rosterRequest.current) setLoading(false); }
  }, [token, termId, search, major, semester, assigned]);

  useEffect(() => { load(); }, [load]);


  const targetGroups = useMemo(() => target ? groups.filter((group) =>
    group.major === target.major && Number(group.semester) === Number(target.currentSemester)
  ) : [], [groups, target]);
  const orderedStudents = [...students].sort((a, b) => Number(Boolean(a.assignment)) - Number(Boolean(b.assignment)));

  async function submitAssignment(event) {
    event.preventDefault();
    if (!target || !pickedGroup) return;
    setBusy(true);
    setError("");
    try {
      const result = await api("/api/group-assignments", {
        token, method: "POST", body: { studentId: target._id, termId, studyGroup: pickedGroup },
      });
      notify("success", result.message);
      setTarget(null);
      setPickedGroup("");
      await load();
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }

  async function unassign() {
    if (!unassignTarget) return;
    setBusy(true);
    setUnassignError("");
    try {
      await waitForPaperToss();
      const result = await api(`/api/group-assignments/${encodeURIComponent(unassignTarget._id)}?termId=${encodeURIComponent(termId)}`, { token, method: "DELETE" });
      notify("success", result.message);
      setUnassignTarget(null);
      await load();
    } catch (err) { setUnassignError(err.message); }
    finally { setBusy(false); }
  }

  return <div className="page-stack scheduling-page group-register">
    <div className="page-title-row"><div><h1>Schedule group assignments</h1><p className="page-description">Assign or move active normal students to a published group for their major and semester.</p></div></div>
    {error && <Feedback tone="error">{error}</Feedback>}
    {!loading && !terms.length && <Feedback tone="warning">Create an academic term before assigning schedules.</Feedback>}
    <section className="panel">
      <div className="group-register-toolbar">
      <FilterDisclosure label="More filters" search={<>
        <label className="field term-picker"><span>Academic term</span><select value={termId} onChange={(event) => setTermId(event.target.value)} disabled={loading || !terms.length}>{terms.map((term) => <option key={term._id} value={term.code}>{termLabel(term)}{term.isActive ? " · Active" : ""}</option>)}</select></label>
        <label className="field group-status-filter"><span>Group status</span><select value={assigned} onChange={event => setAssigned(event.target.value)}><option value="">All students</option><option value="false">Unassigned</option><option value="true">Assigned</option></select></label>
        <label className="field filter-search"><span>Search students</span><input type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder="Name, email or student ID" maxLength={100} /></label>
      </>} chips={[
        major && {key:"major", label:major, onRemove:() => setMajor("")},
        semester && {key:"semester", label:`Semester ${semester}`, onRemove:() => setSemester("")},
      ].filter(Boolean)} onClear={() => { setMajor(""); setSemester(""); }}>
        <div className="filter-grid">
          <label className="field"><span>Major</span><select value={major} onChange={event => setMajor(event.target.value)}><option value="">All majors</option><option>CS</option><option>DMET</option></select></label>
          <label className="field"><span>Semester</span><select value={semester} onChange={event => setSemester(event.target.value)}><option value="">All semesters</option>{semesters.map(item => <option key={item}>{item}</option>)}</select></label>
        </div>
      </FilterDisclosure></div>
      <p className="group-roster-count register-count" role="status">{loading ? "Loading students…" : `${students.length} ${students.length === 1 ? "student" : "students"}`}</p>
      {loading ? <Loading /> : students.length ? <StudentRegister className="group-roster" label="Schedule group assignments" columns={["Student", "Major", "Semester", "Standing", "Assignment", "Actions"]}>
        {orderedStudents.map(student => <RegisterRow key={student._id} className="group-roster-row">
          <StudentIdentity name={student.fullName} id={student.studentId} email={student.email} />
          {student.major || "—"}
          {student.currentSemester ?? "—"}
          {student.academicStanding === "probation" ? "Probation" : "Good standing"}
          <span className="student-register-meta">{student.assignment ? <><strong>Group {student.assignment.studyGroup}</strong><small>{student.assignment.courseCount} {student.assignment.courseCount === 1 ? "course" : "courses"}</small></> : "Unassigned"}</span>
          {canAssign ? <div className="student-register-actions">
            <GroupAssignmentAction student={student} busy={busy} onAssign={() => { setTarget(student); setPickedGroup(student.assignment?.studyGroup || ""); }} />
            {student.assignment && <button className="outline-button" type="button" disabled={busy} onClick={() => { setUnassignError(""); setUnassignTarget(student); }}>Unassign</button>}
          </div> : <span className="helper-text">Read only</span>}
        </RegisterRow>)}
      </StudentRegister> : <Empty title="No students match" text="Adjust the search or filters and try again." />}
    </section>
    {unassignTarget && <Modal title="Unassign schedule group?" className="group-unassign-dialog" busy={busy} onClose={() => setUnassignTarget(null)}>
      <div className="group-unassign-student">
        <StudentIdentity name={unassignTarget.fullName} id={unassignTarget.studentId} />
        <strong>Group {unassignTarget.assignment.studyGroup}</strong>
      </div>
      <p className="group-unassign-copy">The student will have no assigned group for {termLabel(terms.find(term => term.code === termId))}. You can assign a new group from the roster.</p>
      {unassignError && <Feedback tone="error">{unassignError}</Feedback>}
      <div className="form-footer"><button type="button" className="outline-button" disabled={busy} onClick={() => setUnassignTarget(null)}>Cancel</button><button type="button" className="outline-button danger-button" disabled={busy} onClick={unassign}>{busy ? "Removing…" : "Unassign student"}</button></div>
    </Modal>}
    {target && <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && setTarget(null)}><section className="modal-card" role="dialog" aria-modal="true" aria-label="Assign schedule group">
      <div className="modal-heading"><div><p className="eyebrow">{target.studentId} · {target.major} semester {target.currentSemester}</p><h2>{target.assignment ? "Reassign schedule group" : "Assign schedule group"}</h2></div><button className="icon-button" type="button" aria-label="Close" onClick={() => setTarget(null)}>×</button></div>
      <form className="form-stack" onSubmit={submitAssignment}><p className="assignment-target"><PortalAvatar name={target.fullName}/><strong>{target.fullName}</strong></p>{!targetGroups.length && <p>No published group matches this student’s major and semester.</p>}<label className="field"><span>Published group</span><select required value={pickedGroup} onChange={(event) => setPickedGroup(event.target.value)}><option value="">Select a group</option>{targetGroups.map((group) => <option key={group._id} value={group.studyGroup} disabled={Boolean(group.issue)}>{group.studyGroup} · {group.courseCount} courses{group.issue ? " · Needs template fix" : ""}</option>)}</select></label>
        {pickedGroup && targetGroups.find((group) => group.studyGroup === pickedGroup)?.issue && <Feedback tone="warning">{targetGroups.find((group) => group.studyGroup === pickedGroup).issue}</Feedback>}
        {error && <Feedback tone="error">{error}</Feedback>}
        <div className="form-footer"><button className="outline-button" type="button" onClick={() => setTarget(null)} disabled={busy}>Cancel</button><button className="primary-button" disabled={busy || !pickedGroup || Boolean(targetGroups.find((group) => group.studyGroup === pickedGroup)?.issue)}>{busy ? "Saving…" : target.assignment ? "Save reassignment" : "Assign student"}</button></div>
      </form>
    </section></div>}
  </div>;
}

const swapStatuses = {
  open: { label: "Open", tone: "good" },
  completed: { label: "Completed", tone: "good" },
  withdrawn: { label: "Withdrawn", tone: "muted" },
  expired: { label: "Expired", tone: "warning" },
};
const swapArt = "/portal-studio/images/schedule-exchange.svg";
const swapDate = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Cairo", dateStyle: "medium" });
const swapTime = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Cairo", timeStyle: "short" });

function swapGroup(group) {
  return group == null ? "—" : `Group ${group}`;
}

function swapGroups(groups) {
  return groups?.length ? groups.map(swapGroup).join(", ") : "—";
}

function SwapCairoTime({ value, showZone = false }) {
  const date = new Date(value);
  return <time dateTime={value}><span>{swapDate.format(date)}</span><small>{swapTime.format(date)}{showZone && " · Cairo time"}</small></time>;
}

function SwapTimetable({ week, daysOff, title, compact = true, iconOnly = false }) {
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  return <div className="swap-timetable">
    <button className={`swap-timetable-toggle${iconOnly ? " swap-timetable-icon" : ""}`} data-no-control-ink type="button"
      aria-label={iconOnly ? `${expanded ? "Hide" : "View"} ${title}` : undefined}
      title={iconOnly ? `${expanded ? "Hide" : "View"} ${title}` : undefined}
      aria-expanded={expanded} aria-controls={id} onClick={() => setExpanded(value => !value)}>
      {!iconOnly && <span>{title}</span>}
      <span className="swap-timetable-toggle-mark" aria-hidden="true"><svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><path d="M4 10h12" />{!expanded && <path d="M10 4v12" />}</svg></span>
    </button>
    <div className="swap-timetable-preview" id={id} hidden={!expanded}>
      {expanded && <WeeklySchedule week={week} daysOff={daysOff} compact={compact} />}
    </div>
  </div>;
}

function SwapEmpty({ title, children, action }) {
  return <div className="swap-empty">
    <img src={swapArt} width="88" height="75" alt="" />
    <div><h3>{title}</h3><p>{children}</p>{action}</div>
  </div>;
}

export function SwapManagement({ token }) {
  const historyRef = useRef(null);
  const destinationsRef = useRef(null);
  const [data, setData] = useState(null);
  const [mine, setMine] = useState([]);
  const [open, setOpen] = useState([]);
  const [requestedGroups, setRequestedGroups] = useState([]);
  const [smartSwitch, setSmartSwitch] = useState(true);
  const [confirm, setConfirm] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadErrors, setLoadErrors] = useState({});
  const currentGroup = data?.currentGroup;
  const destinationGroups = data?.eligibleGroups ?? [];
  const primaryGroup = requestedGroups[0] ?? "";
  const destinationError = requestedGroups.some(value => !destinationGroups.some(group => group.studyGroup === value))
    ? "A selected group is no longer eligible. Choose another group."
    : requestedGroups.length > 20 ? "Choose up to 20 groups." : "";
  const deadline = data?.term?.swapDeadline;
  const deadlinePassed = !deadline || new Date(deadline).getTime() <= Date.now();
  const active = mine.find(request => request.role !== "accepter" && request.status === "open");
  const confirmingWithdrawal = confirm?.action === "withdraw";
  const confirmationAvailable = confirm && (confirmingWithdrawal
    ? loadErrors.history || active?._id === confirm.request._id
    : !deadlinePassed && (loadErrors.open || open.some(request => request._id === confirm.request._id)));
  const canSelect = !active && !deadlinePassed;
  const submissionDisabled = busy || loading || !canSelect;
  const scheduleUrl = new URL(window.location.href);
  scheduleUrl.searchParams.set("page", "my-schedule");
  const scheduleHref = scheduleUrl.pathname + scheduleUrl.search;

  const refresh = useCallback(async (signal) => {
    setLoading(true);
    const [scheduleResult, historyResult, openResult] = await Promise.allSettled([
      api("/api/swaps/eligible-groups", { token, signal }),
      api("/api/swaps/requests/me", { token, signal }),
      api("/api/swaps/requests/open", { token, signal }),
    ]);
    if (signal?.aborted) return;
    const scheduleData = scheduleResult.status === "fulfilled" ? scheduleResult.value : null;
    setData(scheduleData);
    setMine(historyResult.status === "fulfilled" ? historyResult.value.requests || [] : []);
    setOpen(openResult.status === "fulfilled" ? openResult.value.requests || [] : []);
    setLoadErrors({
      schedule: scheduleResult.status === "rejected" ? scheduleResult.reason : null,
      history: historyResult.status === "rejected" ? historyResult.reason.message : "",
      open: openResult.status === "rejected" ? openResult.reason.message : "",
    });
    setLoading(false);
  }, [token]);
  useEffect(() => {
    const controller = new AbortController();
    void refresh(controller.signal);
    return () => controller.abort();
  }, [refresh]);

  useEffect(() => {
    if (!active?.smartSwitch || busy || confirm || notice) return;
    const controller = new AbortController();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void refresh(controller.signal);
    }, 15000);
    return () => { clearInterval(timer); controller.abort(); };
  }, [active?._id, active?.smartSwitch, busy, confirm, notice, refresh]);

  async function perform(path, body) {
    if (busy || loading) return;
    setBusy(true);
    setError("");
    setNotice(null);
    const action = confirm?.action || "submit";
    const fromGroup = currentGroup?.studyGroup;
    const toGroup = confirm?.request?.currentGroup;
    const requestedGroups = [...(body?.desiredGroups || confirm?.request?.desiredGroups || [])];
    try {
      const result = await api(path, { token, method: "POST", body });
      const smartCompleted = result.request?.smartSwitch && result.request.status === "completed";
      setNotice(smartCompleted
        ? { action: "complete", title: "Your smart switch is complete", fromGroup, toGroup: result.request.toGroup,
          message: `You’re now in ${swapGroup(result.request.toGroup)} through a ${result.request.chainLength}-student chain.`,
          detail: "Every student in the chain received a requested group. Your registered courses stay the same." }
        : action === "complete"
        ? { action, title: "Your schedules have been swapped", fromGroup, toGroup,
          message: `You’re now in ${swapGroup(toGroup)}. The other student has moved to ${swapGroup(fromGroup)}.`,
          detail: "You exchanged all lecture, tutorial and lab times. Your registered courses stay the same." }
        : action === "withdraw"
          ? { action, title: "Swap request withdrawn", message: `Your request for ${swapGroups(requestedGroups)} is closed.`, detail: `You’re still in ${swapGroup(fromGroup)}. You can send another request before the swap deadline.` }
          : { action, title: body?.smartSwitch ? "You’re in the smart switch queue" : "Your swap request has been sent", message: `You’ve requested ${swapGroups(requestedGroups)}.`, detail: body?.smartSwitch
            ? `We’ll automatically find a direct exchange or a chain of students. You’ll stay in ${swapGroup(fromGroup)} until a complete chain reaches one of your selected groups. Matching continues until you withdraw or the deadline passes, even when you close this page.`
            : `You’ll stay in ${swapGroup(fromGroup)} until an eligible student completes the exchange.` });
      setRequestedGroups([]);
      setConfirm(null);
      await refresh();
    } catch (err) {
      setError(err.message);
      if (err.status === 404 || err.status === 409) await refresh();
    } finally {
      setBusy(false);
    }
  }

  function toggle(group) {
    const groups = requestedGroups.includes(group) ? requestedGroups.filter(item => item !== group) : [...requestedGroups, group];
    setRequestedGroups(groups);
  }

  function openConfirmation(action, request) {
    setError("");
    setConfirm({ action, request });
  }

  function closeConfirmation() {
    setConfirm(null);
    setError("");
  }

  function goToHeading(ref) {
    ref.current?.focus({ preventScroll: true });
    ref.current?.scrollIntoView({ block: "start" });
  }

  function submitRequest() {
    if (submissionDisabled || destinationError || !requestedGroups.length) return;
    const query = data?.term?._id ? `?termId=${encodeURIComponent(data.term._id)}` : "";
    void perform(`/api/swaps/requests${query}`, { desiredGroups: requestedGroups, smartSwitch });
  }

  return <div className="page-stack scheduling-page student-swap-page" aria-busy={loading}>
    <header className="swap-page-intro">
      <img src={swapArt} width="94" height="80" alt="" />
      <div><h1>Eligible swap groups</h1><p>Exchange your whole timetable with another student and keep your registered courses.</p></div>
    </header>

    {loading && !data && <Loading />}
    {!data && !loading && loadErrors.schedule && (loadErrors.schedule.status === 404
      ? <section className="swap-section" aria-labelledby="swap-schedule-unavailable">
        <h2 id="swap-schedule-unavailable">Your schedule</h2>
        <SwapEmpty title="Your schedule isn’t ready for swaps" action={<a className="outline-button swap-link" href={scheduleHref}>View my schedule</a>}>Eligible groups will appear after your standard schedule is processed.</SwapEmpty>
      </section>
      : <Feedback tone="error">Couldn’t load your swap groups. {loadErrors.schedule.message}</Feedback>)}

    {data && <>
      <section className="swap-schedule-overview" aria-label="Your schedule and swap deadline">
        {currentGroup && <div className="swap-current-week"><SwapTimetable title="Your current weekly schedule" week={currentGroup.week} daysOff={currentGroup.daysOff} compact={false} /></div>}
        <div className="swap-context">
          <div className="swap-context-group"><span>Current group</span><strong>{swapGroup(currentGroup?.studyGroup)}</strong></div>
          <dl className="swap-context-facts">
            <div><dt>Major</dt><dd>{currentGroup?.major || "—"}</dd></div>
            <div><dt>Semester</dt><dd>{currentGroup?.semester ?? "—"}</dd></div>
            <div><dt>Credits</dt><dd>{currentGroup?.totalCreditHours ?? "—"}</dd></div>
          </dl>
          <div className="swap-context-deadline"><span>Swap deadline</span>{deadline ? <SwapCairoTime value={deadline} showZone /> : <strong>Not set</strong>}</div>
        </div>
      </section>

      <section className="swap-section" aria-labelledby="swap-destinations-heading">
        <header className="swap-section-heading">
          <h2 id="swap-destinations-heading" ref={destinationsRef} tabIndex={-1}>Destination groups</h2>
          {destinationGroups.length > 0 && <span>{destinationGroups.length} matching {destinationGroups.length === 1 ? "group" : "groups"}</span>}
        </header>
        {canSelect && destinationGroups.length > 0 && <form className="swap-destination-form" onSubmit={event => { event.preventDefault(); submitRequest(); }}>
          <div className="swap-destination-field">
            <label htmlFor="swap-destination-input">Desired group</label>
            <select id="swap-destination-input" value={primaryGroup} disabled={submissionDisabled}
              aria-invalid={Boolean(destinationError)} aria-describedby="swap-destination-hint"
              onChange={event => setRequestedGroups(event.target.value ? [event.target.value] : [])}>
              <option value="">Choose a group</option>
              {destinationGroups.map(group => <option key={group.templateId} value={group.studyGroup}>{swapGroup(group.studyGroup)}</option>)}
            </select>
            <p id="swap-destination-hint" aria-live="polite">{destinationError || (requestedGroups.length
              ? `Requesting ${swapGroups(requestedGroups)}`
              : "You can add alternatives from the timetable list below.")}</p>
          </div>
          <div className="swap-smart-choice">
            <span className="swap-smart-icon" aria-hidden="true">
              <svg width="32" height="32" viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3.5" y="5" width="25" height="17" rx="3" />
                <path d="M16 22v5m-6 0h12M9 12l3 2.5L9 17m7 0h6" />
              </svg>
            </span>
            <div>
            <label><input type="checkbox" checked={smartSwitch} disabled={submissionDisabled} onChange={event => setSmartSwitch(event.target.checked)} aria-describedby="smart-switch-description" /> Smart switch</label>
            <p id="smart-switch-description">{smartSwitch
              ? "Automatically find a direct swap or a chain. Keep your current timetable until a match is ready."
              : "Another student can accept your request for a direct exchange."}</p>
            </div>
          </div>
          <button className="primary-button" type="submit" disabled={submissionDisabled || !requestedGroups.length || Boolean(destinationError)}>
            {busy && !confirm && !notice ? "Sending request…" : "Submit swap request"}
          </button>
        </form>}
        {destinationGroups.length > 0 && <p className="swap-section-description">Press + next to a group to see its weekly timetable, including tutorials and labs.</p>}
        {active && <div className="swap-request-notice">
          {active.smartSwitch ? <div className="swap-queue-status" role="status">
            <span className="swap-waiting-indicator"><span className="swap-button-spinner" aria-hidden="true" />Waiting for chain</span>
            <p>Looking for a swap to {swapGroups(active.desiredGroups)}{active.term?.code ? ` in ${active.term.code}` : ""}. You keep your current schedule while matching runs in the background.</p>
          </div> : <p role="status">Your request is open for {swapGroups(active.desiredGroups)}{active.term?.code ? ` in ${active.term.code}` : ""}. Withdraw it before making a different request.</p>}
          <button className="outline-button" type="button" onClick={() => goToHeading(historyRef)}>View my request</button>
        </div>}
        {deadlinePassed && <Feedback tone="warning">{deadline ? "The swap deadline has passed." : "Swaps will open when a deadline is set."}</Feedback>}
        {destinationGroups.length ? <div className="swap-register">
          <ul className="swap-options">
            {destinationGroups.map(group => {
              const isSelected = requestedGroups.includes(group.studyGroup);
              const seats = group.minRemainingCapacity;
              return <li className={`swap-option${isSelected ? " is-selected" : ""}`} key={group.templateId}>
                <label className="swap-option-heading">
                  <input type="checkbox" aria-label={`Select ${swapGroup(group.studyGroup)}`} checked={isSelected} disabled={submissionDisabled} onChange={() => toggle(group.studyGroup)} />
                  <span><strong>{swapGroup(group.studyGroup)}</strong><small>{group.courseCodes.length} {group.courseCodes.length === 1 ? "course" : "courses"} · {group.totalCreditHours} credits · {seats == null ? "Capacity unavailable" : `${seats} ${seats === 1 ? "seat" : "seats"} available`}</small></span>
                </label>
                <SwapTimetable title={`${swapGroup(group.studyGroup)} schedule`} week={group.week} daysOff={group.daysOff} iconOnly />
              </li>;
            })}
          </ul>
        </div> : <SwapEmpty title="No matching groups yet">Eligible groups appear here when a published timetable has exactly your registered courses.</SwapEmpty>}
        {error && !confirm && <Feedback tone="error">{error}</Feedback>}
      </section>

      <section className="swap-section" aria-labelledby="swap-open-heading">
        <header className="swap-section-heading">
          <h2 id="swap-open-heading">Open requests from other groups</h2>
          {open.length > 0 && <span>{open.length} {open.length === 1 ? "request" : "requests"}</span>}
        </header>
        {loadErrors.open ? <Feedback tone="error">Couldn’t load open requests. {loadErrors.open}</Feedback> : open.length ? (
          <ul className="swap-register swap-options">
            {open.map(request => (
              <li className="swap-option swap-open-option" key={request._id}>
                <div className="swap-open-identity"><h3>{swapGroup(request.currentGroup)}</h3><small>Anonymous student · Requested {swapGroups(request.desiredGroups)}</small></div>
                <SwapTimetable title={`${swapGroup(request.currentGroup)} teaching week`} week={request.week} daysOff={request.daysOff} />
                <button className="outline-button swap-open-action" type="button" disabled={busy || loading || deadlinePassed} onClick={() => openConfirmation("complete", request)}>Swap with {swapGroup(request.currentGroup)}</button>
              </li>
            ))}
          </ul>
        ) : <SwapEmpty title="No exchanges to join right now" action={!deadlinePassed && !active && destinationGroups.length > 0 && <button className="outline-button" type="button" onClick={() => goToHeading(destinationsRef)}>Explore destination groups</button>}>{deadlinePassed ? "Open requests will appear here when swaps are available." : "A request appears here when a student with the same courses asks to move to your group."}</SwapEmpty>}
      </section>
    </>}

    <section className="swap-section swap-history" aria-labelledby="swap-history-heading">
      <header className="swap-section-heading"><h2 id="swap-history-heading" ref={historyRef} tabIndex={-1}>My swap requests</h2></header>
      {loading && !data && !mine.length ? <Loading /> : loadErrors.history ? <Feedback tone="error">Couldn’t load your swap requests. {loadErrors.history}</Feedback> : mine.length ? (
        <div className="table-scroll swap-history-scroll" role="region" aria-label="Swap request history" tabIndex={0}>
          <table className="swap-history-table" aria-labelledby="swap-history-heading">
            <thead><tr>{["Term & activity", "Group change", "Requested groups", "Status", "Last update · Cairo", "Action"].map(label => <th scope="col" key={label}>{label}</th>)}</tr></thead>
            <tbody>{mine.map(request => {
              const isRequester = request.role !== "accepter";
              const status = swapStatuses[request.status];
              const lastActivity = request.completedAt || request.withdrawnAt || request.createdAt;
              return <tr key={request._id}>
                <th scope="row"><strong>{request.term?.code || termLabel(request.term)}</strong><small>{request.smartSwitch ? (request.chainLength ? `${request.chainLength}-student smart chain` : "Smart switch") : isRequester ? "Request sent" : "Exchange accepted"}</small></th>
                <td><div className="swap-history-movement"><span>{swapGroup(request.fromGroup ?? (isRequester ? request.currentGroup : null))}</span>{request.toGroup ? <><span aria-label="to">→</span><strong>{swapGroup(request.toGroup)}</strong></> : <small>No group change</small>}</div></td>
                <td><div className="swap-history-groups">{request.desiredGroups?.length ? request.desiredGroups.map(group => <span key={group}>{swapGroup(group)}</span>) : "—"}</div></td>
                <td>{request.smartSwitch && request.status === "open"
                  ? <span className="swap-waiting-indicator"><span className="swap-button-spinner" aria-hidden="true" />Waiting for chain</span>
                  : <span className={`status-pill ${status?.tone || "muted"}`}>{status?.label || "—"}</span>}</td>
                <td>{lastActivity ? <SwapCairoTime value={lastActivity} /> : "—"}</td>
                <td>{isRequester && request.status === "open" ? <button className="outline-button small-button" type="button" disabled={busy || loading} onClick={() => openConfirmation("withdraw", request)}>Withdraw</button> : <span className="swap-history-closed">Closed</span>}</td>
              </tr>;
            })}</tbody>
          </table>
        </div>
      ) : <SwapEmpty title="No swap requests yet">You’ll find requests you send and exchanges you complete here.</SwapEmpty>}
    </section>

    {confirm && <Modal title={confirmingWithdrawal ? "Withdraw swap request?" : `Swap to ${swapGroup(confirm.request.currentGroup)}?`} className="swap-confirm-dialog" busy={busy} onClose={closeConfirmation}>
      {confirmingWithdrawal ? <p className="swap-exchange-copy">Close your request for {swapGroups(confirm.request.desiredGroups)}. You’ll stay in {swapGroup(confirm.request.currentGroup)}.</p> : <>
        <div className="swap-exchange-visual">
          <div className="swap-exchange-group"><span>Your current group</span><strong>{swapGroup(currentGroup?.studyGroup)}</strong><small>The other student moves here</small></div>
          <img src={swapArt} width="76" height="65" alt="" />
          <div className="swap-exchange-group swap-exchange-destination"><span>Your new group</span><strong>{swapGroup(confirm.request.currentGroup)}</strong><small>You move here</small></div>
        </div>
        <p className="swap-exchange-copy">You’ll exchange all lecture, tutorial and lab times. Your registered courses stay the same.</p>
      </>}
      {error && <Feedback tone="error">{error}</Feedback>}
      {busy && <p className="swap-action-progress" role="status"><span className="swap-button-spinner" aria-hidden="true" />{confirmingWithdrawal ? "Withdrawing your request…" : "Exchanging both schedules…"}</p>}
      <div className="form-footer">
        <button className="outline-button" type="button" disabled={busy} onClick={closeConfirmation} autoFocus>{confirmationAvailable || busy ? "Cancel" : "Close"}</button>
        {(confirmationAvailable || busy) && <button className={confirmingWithdrawal ? "primary-button destructive-action" : "primary-button"} type="button" disabled={busy || loading} aria-busy={busy} onClick={() => perform(`/api/swaps/requests/${confirm.request._id}/${confirm.action}`)}>
          {confirmingWithdrawal ? (busy ? "Withdrawing…" : "Confirm withdrawal") : (busy ? "Swapping schedules…" : `Confirm swap to ${swapGroup(confirm.request.currentGroup)}`)}
        </button>}
      </div>
    </Modal>}

    {notice && <Modal title={notice.title} className="swap-result-dialog" onClose={() => setNotice(null)}>
      {notice.action === "complete" && <div className="swap-exchange-visual">
        <div className="swap-exchange-group"><span>Previous group</span><strong>{swapGroup(notice.fromGroup)}</strong></div>
        <img src={swapArt} width="76" height="65" alt="" />
        <div className="swap-exchange-group swap-exchange-destination"><span>Your new group</span><strong>{swapGroup(notice.toGroup)}</strong></div>
      </div>}
      <p className="swap-exchange-copy">{notice.message}</p><p className="swap-exchange-note">{notice.detail}</p>
      <div className="form-footer"><button className="outline-button" type="button" onClick={() => setNotice(null)}>Done</button>
        {notice.action === "complete" ? <a className="primary-button swap-link" href={scheduleHref}>View my updated schedule</a>
          : <button className="primary-button" type="button" onClick={() => { setNotice(null); requestAnimationFrame(() => goToHeading(historyRef)); }}>View my requests</button>}
      </div>
    </Modal>}
  </div>;
}

function observeScheduleActionPlacement(register) {
  if (!register) return;

  function placeMenu(menu) {
    const row = menu.closest("tr");
    const actions = menu.closest(".roster-actions");
    const status = row.querySelector(".status-pill");
    const style = getComputedStyle(actions);
    const needed = actions.firstElementChild.offsetWidth + parseFloat(style.columnGap)
      + parseFloat(style.getPropertyValue("--schedule-side-gap")) - parseFloat(style.getPropertyValue("--action-travel"));
    menu.toggleAttribute("data-side-release", menu.children.length === 1 && getComputedStyle(row).display === "table-row"
      && actions.getBoundingClientRect().left - status.getBoundingClientRect().right >= needed);
  }

  function beforeToggle(event) {
    if (event.newState === "open" && event.target.matches(".record-menu")) placeMenu(event.target);
  }

  const resize = new ResizeObserver(() => {
    const menu = register.querySelector(".record-menu:popover-open");
    if (menu) placeMenu(menu);
  });
  resize.observe(register);
  register.addEventListener("beforetoggle", beforeToggle, true);
  return () => {
    resize.disconnect();
    register.removeEventListener("beforetoggle", beforeToggle, true);
  };
}

export function StaffSchedulesPage({ token, role, notify, initialStudent = null, initialTermId = "" }) {
  const [search, setSearch] = useState("");
  const [students, setStudents] = useState([]);
  const [selected, setSelected] = useState(null);
  const [schedule, setSchedule] = useState(null);
  const [scheduleError, setScheduleError] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const bookmark = new URLSearchParams(window.location.search);
  const administrator = role === "administrator";
  const staffRegister = ["coordinator", "advisor", "administrator"].includes(role);
  const folderStudent = useRef(administrator ? null : bookmark.get("student"));
  const [termId, setTermId] = useState(initialTermId || (folderStudent.current && bookmark.get("term")) || "");
  const [terms, setTerms] = useState([]);
  const [draftStudent, setDraftStudent] = useState(initialStudent);
  const [overviewStudent, setOverviewStudent] = useState(null);
  const [overview, setOverview] = useState(null);
  const overviewRef = useRef(null);

  useEffect(() => {
    let alive = true;
    api("/api/group-assignments/terms", { token }).then(({ terms: rows = [] }) => {
      if (!alive) return;
      setTerms(rows); setTermId((current) => current || rows.find((term) => term.isActive)?.code || rows[0]?.code || "");
    }).catch(() => { /* Advisors can use the active term without directory access. */ });
    return () => { alive = false; };
  }, [token]);

  useEffect(() => {
    let alive = true;
    const params = new URLSearchParams(); if (termId) params.set("termId", termId); if (search.trim()) params.set("search", search.trim());
    setLoading(true);
    api(`/api/schedules/students?${params}`, { token }).then((data) => {
      if (!alive) return;
      const rows = data.students || [];
      setStudents(rows);
      if (folderStudent.current) {
        const student = rows.find(row => row._id === folderStudent.current && row.studentType === "advising");
        folderStudent.current = null;
        if (student) setDraftStudent(student);
        else setError("This student folder is unavailable. Choose a student from the roster.");
      }
    })
      .catch((err) => alive && setError(err.message)).finally(() => alive && setLoading(false));
    return () => { alive = false; };
  }, [token, termId, search]);

  useEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    const query = termId ? `?termId=${encodeURIComponent(termId)}` : "";
    api(`/api/schedules/student/${encodeURIComponent(selected._id)}${query}`, { token, signal: controller.signal })
      .then((data) => { if (!controller.signal.aborted) setSchedule(data); })
      .catch((err) => { if (!controller.signal.aborted) setScheduleError(err.message); });
    return () => controller.abort();
  }, [selected, termId, token]);

  async function openOverview(student) {
    setOverviewStudent(student); setOverview(null); setError("");
    const query = termId ? `?termId=${encodeURIComponent(termId)}` : "";
    try {
      setOverview(await api(`/api/schedules/advising/${encodeURIComponent(student._id)}/overview${query}`, { token }));
      requestAnimationFrame(() => overviewRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
    } catch (err) { setError(err.message); }
  }

  function openStudent(student) {
    setSchedule(null);
    setScheduleError("");
    setSelected(student);
  }

  function closeDraft() {
    if (!administrator && bookmark.has("student")) {
      const url = new URL(window.location.href);
      url.searchParams.delete("student");
      url.searchParams.delete("term");
      window.history.replaceState(window.history.state, "", url);
    }
    setDraftStudent(null);
  }

  if (draftStudent) return <AdvisingDraftEditor token={token} role={role} student={draftStudent} termId={termId} notify={notify} onBack={closeDraft} onSaved={(status = "draft") => setStudents((current) => current.map((row) => row._id === draftStudent._id ? { ...row, scheduleStatus: status } : row))} />;

  return <div className="page-stack scheduling-page workspace-page">
    <div className="workspace-header"><div><h1>Student schedules</h1><p className="page-description">{administrator ? "View student schedules and advising overviews." : "Find a student to create, review or manage their advising schedule."}</p></div>
    </div>
    {error && <Feedback tone="error">{error}</Feedback>}
    <section className="student-roster-register" aria-label="Student roster">
      <div className="register-controls"><label className="field roster-search"><span>Search students</span><input type="search" name="roster-search" autoComplete="off" value={search} onChange={(event) => setSearch(event.target.value)} maxLength={100} placeholder="Student ID, name or email…" /></label>
        {terms.length > 0 && <label className="field term-picker"><span>Academic term</span><select value={termId} onChange={(event) => { setTermId(event.target.value); setSelected(null); setSchedule(null); setOverviewStudent(null); setOverview(null); }}>{terms.map((term) => <option key={term._id} value={term.code}>{termLabel(term)}</option>)}</select></label>}</div>
      <div className="register-list-heading"><h2>Student roster</h2><span className="register-count" aria-live="polite">{students.length} {students.length === 1 ? "student" : "students"}</span></div>
      {loading ? <Loading /> : students.length ? <div className={staffRegister ? "table-scroll graduation-register student-register schedule-register register-with-actions" : "table-scroll roster-table"} ref={staffRegister && !administrator ? observeScheduleActionPlacement : undefined}><table role="table" aria-label="Student roster"><thead role="rowgroup"><tr role="row"><th role="columnheader" scope="col">Student</th><th role="columnheader" scope="col">Type</th><th role="columnheader" scope="col">Programme</th><th role="columnheader" scope="col">Schedule status</th><th role="columnheader" scope="col">Actions</th></tr></thead><tbody role="rowgroup">{students.map((student) => {
        const canEdit = student.studentType === "advising" && ["advisor", "coordinator"].includes(role);
        const canView = Boolean(student.scheduleStatus);
        const canOpenOverview = administrator && student.studentType === "advising";
        const editLabel = !canView ? "Create draft" :
          ({ draft: "Edit draft", readyForStudentReview: "Review & Process" })[student.scheduleStatus] || "Manage schedule";
        const viewSchedule = canView && <button className="outline-button" type="button" onClick={() => openStudent(student)}>View schedule</button>;
        const advisingOverview = canOpenOverview && <button className="outline-button" type="button" onClick={() => openOverview(student)}>Advising overview</button>;
        const secondaryAction = canEdit ? viewSchedule : canView && advisingOverview;
        return <tr key={student._id} role="row">
          <td role="cell"><StudentIdentity name={student.fullName} id={student.studentId} /></td>
          <td role="cell" className="schedule-student-type">{student.studentType}</td>
          <td role="cell"><strong>{student.major}</strong><span className="secondary-text">Semester {student.currentSemester}</span></td>
          <td role="cell"><span className={`status-pill ${scheduleTone(student.scheduleStatus)}`}>{prettyStatus(student.scheduleStatus)}</span></td>
          <td role="cell"><div className="roster-actions">
            {canEdit ? <button className="outline-button" type="button" onClick={() => setDraftStudent(student)}>{editLabel}</button> : viewSchedule || advisingOverview}
            {secondaryAction && <RecordActions name={student.fullName} burst={staffRegister}>{secondaryAction}</RecordActions>}
          </div></td>
        </tr>;
      })}</tbody></table></div> : <div className="student-roster-empty" role="status"><img src="/portal-studio/images/extra-hours-folder.svg" alt="" width="104" height="80" /><h3>{search.trim() ? "No matching students" : "No students in this term"}</h3><p>{search.trim() ? "Check the student ID, name or email, or clear your search to see the roster." : "Choose another academic term to view its students."}</p>{search.trim() && <button className="outline-button" type="button" onClick={() => setSearch("")}>Clear search</button>}</div>}
    </section>
    {overviewStudent && overview && <div ref={overviewRef} aria-label={`${overviewStudent.fullName} advising overview`}><AdminAdvisingOverview overview={overview} /></div>}
    {selected && <Modal title={`${schedule?.student?.fullName || selected.fullName}’s schedule`}
      description={[selected.studentId, schedule?.term && termLabel(schedule.term)].filter(Boolean).join(" · ")}
      className="staff-schedule-dialog" onClose={() => setSelected(null)} wide={Boolean(Object.values(schedule?.schedule?.week || {}).some(slots => slots.length))}>
      {scheduleError ? <Feedback tone="error">{scheduleError}</Feedback> : !schedule ? <Loading /> : schedule.schedule ? <>
        <p className={`status-pill schedule-dialog-status ${scheduleTone(schedule.schedule.status)}`}>{prettyStatus(schedule.schedule.status)}</p>
        {Object.values(schedule.schedule.week || {}).some(slots => slots.length) ?
          <WeeklySchedule week={schedule.schedule.week} daysOff={schedule.schedule.daysOff} /> :
          <SchedulePreviewEmpty title="No classes scheduled yet" text="Classes will appear here once they are added to this draft." />}
      </> : <SchedulePreviewEmpty title="No schedule for this term" text="A timetable will appear once a schedule is available." />}
    </Modal>}
  </div>;
}

function AdvisingDraftEditor({ token, role, student, termId, notify, onBack, onSaved }) {
  const [draftView, setDraftView] = useState("courses");
  const [data, setData] = useState(null);
  const [selections, setSelections] = useState({});
  const [validationIssues, setValidationIssues] = useState(null);
  const [overview, setOverview] = useState(null);
  const [creating, setCreating] = useState(false);
  const [savingMandatory, setSavingMandatory] = useState(false);
  const [validating, setValidating] = useState(false);
  const validationHeading = useRef(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [sendingForReview, setSendingForReview] = useState(false);
  const [error, setError] = useState("");
  const [processError, setProcessError] = useState("");
  const [message, setMessage] = useState("");
  const [processing, setProcessing] = useState(false);
  const [reopenModalOpen, setReopenModalOpen] = useState(false);
  const [reopenReason, setReopenReason] = useState("");
  const [reopening, setReopening] = useState(false);
  const [reopenError, setReopenError] = useState("");
  const editable = role !== "administrator" && (!data?.schedule || data.editable);
  const draftPath = `/api/schedules/advising/${encodeURIComponent(student._id)}/draft`;
  const termQuery = termId ? `?termId=${encodeURIComponent(termId)}` : "";

  const load = useCallback(async ({ preserveSelections = false } = {}) => {
    setLoading(true); setError("");
    const query = termId ? `?termId=${encodeURIComponent(termId)}` : "";
    try {
      const [result, latestOverview] = await Promise.all([
        api(`/api/schedules/advising/${encodeURIComponent(student._id)}/draft${query}`, { token }),
        api(`/api/schedules/advising/${encodeURIComponent(student._id)}/overview${query}`, { token }).catch(() => null),
      ]);
      setData(result);
      setOverview(latestOverview);
      setValidationIssues(preserveSelections ? null : result.validationIssues);
      if (!preserveSelections) {
        const current = {};
        for (const selected of result.schedule?.courses || []) current[selected.courseOffering] = { courseOffering: selected.courseOffering, groups: selected.groups || [] };
        setSelections(current);
      }
    } catch (requestError) { setError(requestError.message); }
    finally { setLoading(false); }
  }, [student._id, termId, token]);

  useEffect(() => { load(); }, [load]);

  const editSelections = (update) => {
    setValidationIssues(null);
    setMessage("");
    setError("");
    setSelections(update);
  };
  const addCourse = (offering) => editSelections((current) => ({
    ...current,
    [offering._id]: { courseOffering: offering._id, groups: [] },
  }));
  const removeCourse = (offeringId) => editSelections((current) => {
    const next = { ...current }; delete next[offeringId]; return next;
  });
  const setGroup = (offeringId, componentType, groupNumber) => editSelections((current) => {
    const selected = current[offeringId] || { courseOffering: offeringId, groups: [] };
    const groups = selected.groups.filter((group) => group.componentType !== componentType);
    if (groupNumber) groups.push({ componentType, groupNumber });
    return { ...current, [offeringId]: { ...selected, groups } };
  });

  async function checkValidation() {
    setValidating(true);
    setError("");
    try {
      const result = await api(`${draftPath}/validate${termQuery}`, {
        token, method: "POST", body: { courses: Object.values(selections) },
      });
      setValidationIssues(result.validationIssues);
      validationHeading.current?.focus();
    } catch (failure) { setError(failure.message); }
    finally { setValidating(false); }
  }

  async function saveMandatory(courseIds) {
    setSavingMandatory(true); setError(""); setMessage("");
    try {
      const result = await api(`/api/schedules/advising/${encodeURIComponent(student._id)}/mandatory-courses${termQuery}`, { token, method: "PUT", body: { courses: courseIds } });
      notify?.("success", result.message);
      onSaved?.("draft");
      await load();
    } catch (requestError) { setError(requestError.message); }
    finally { setSavingMandatory(false); }
  }

  async function createDraft() {
    setCreating(true); setError(""); setMessage("");
    try {
      const result = await api(`${draftPath}${termQuery}`, { token, method: "POST" });
      notify?.("success", result.message);
      onSaved?.("draft");
      await load();
    } catch (requestError) { setError(requestError.message); }
    finally { setCreating(false); }
  }

  async function save(event, submitForReview = false) {
    event?.preventDefault(); setSaving(true); setSendingForReview(submitForReview); setError(""); setMessage("");
    try {
      const result = await api(`${draftPath}${termQuery}`, {
        token,
        method: "PUT",
        body: { version: data?.schedule?.version || 0, courses: Object.values(selections), ...(submitForReview ? { submitForReview: true } : {}) },
      });
      const savedCourseCount = result.schedule?.courses?.length ?? Object.values(selections).length;
      const savedCourseMessage = submitForReview
        ? ` ${savedCourseCount} ${savedCourseCount === 1 ? "course is" : "courses are"} ready for ${student.fullName} to review.`
        : savedCourseCount
        ? ` ${savedCourseCount} course${savedCourseCount === 1 ? "" : "s"} saved.`
        : " The draft is empty because no courses were selected.";
      const offeringsMessage = data?.offerings.length
        ? ""
        : " No published offerings are available for this student and term, so courses cannot be added yet.";
      setMessage(`${result.message || "Draft saved."}${savedCourseMessage}${offeringsMessage}`);
      await load();
      onSaved?.(result.schedule?.status || "draft");
      notify?.("success", result.message || "Draft saved.");
    } catch (requestError) {
      setError(requestError.message);
      if (requestError.data?.validationIssues) setValidationIssues(requestError.data.validationIssues);
    }
    finally { setSaving(false); setSendingForReview(false); }
  }

  async function processSchedule() {
    setProcessing(true);
    setProcessError("");
    setMessage("");
    try {
      const activeTermId = termId || data?.term?._id || data?.term?.code;
      const result = await api(`/api/schedules/advising/${encodeURIComponent(student._id)}/process`, {
        token,
        method: "POST",
        body: { termId: activeTermId },
      });
      setMessage(result.message || "Advising schedule processed.");
      notify?.("success", result.message || "Advising schedule processed.");
      await load();
      onSaved?.("processed");
    } catch (requestError) {
      setProcessError(requestError.message);
    } finally {
      setProcessing(false);
    }
  }

  async function reopenSchedule(event) {
    event?.preventDefault();
    if (!reopenReason.trim()) {
      setReopenError("A reason is required to reopen this schedule.");
      return;
    }
    setReopening(true);
    setReopenError("");
    setError("");
    setMessage("");
    try {
      const activeTermId = termId || data?.term?._id || data?.term?.code;
      const result = await api(`/api/schedules/advising/${encodeURIComponent(student._id)}/reopen`, {
        token,
        method: "POST",
        body: { termId: activeTermId, reason: reopenReason.trim() },
      });
      setMessage(result.message || "Advising schedule reopened.");
      notify?.("success", result.message || "Advising schedule reopened.");
      setReopenModalOpen(false);
      setReopenReason("");
      await load();
      onSaved?.("draft");
    } catch (requestError) {
      setReopenError(requestError.message);
    } finally {
      setReopening(false);
    }
  }

  const selectedOfferings = Object.values(selections);
  const credits = selectedOfferings.reduce((total, selected) => total + Number(data?.offerings.find((offering) => offering._id === selected.courseOffering)?.course.creditHours || 0), 0);
  const creditPolicy = data?.creditPolicy;
  const approvedExtraCourses = new Map((creditPolicy?.approvedExtraCourses || []).map((item) => [item.courseId, Number(item.hours)]));
  const selectedApprovedExtraHours = selectedOfferings.reduce((total, selected) => {
    const offering = data?.offerings.find((item) => item._id === selected.courseOffering);
    const approvedHours = approvedExtraCourses.get(String(offering?.course?._id || ""));
    return total + (approvedHours == null ? 0 : Math.min(approvedHours, Number(offering?.course?.creditHours || 0)));
  }, 0);
  const standardCreditAllowance = creditPolicy?.baseAllowance ?? 34;
  const extraHoursNeeded = Math.max(0, credits - standardCreditAllowance);
  const overCreditLimit = Boolean(creditPolicy && credits > creditPolicy.maximumCreditHours + 1e-9);
  const extraHoursNotCovered = Boolean(creditPolicy && (extraHoursNeeded > creditPolicy.approvedExtraHours + 1e-9 || extraHoursNeeded > selectedApprovedExtraHours + 1e-9));
  const selectedConflict = findDraftSelectionConflict(selectedOfferings, data?.offerings || []);
  const incompleteSelection = selectedOfferings.find((selected) => {
    const offering = data?.offerings.find((item) => item._id === selected.courseOffering);
    return offering && selected.groups.length !== offering.components.length;
  });
  const selectedCourseIds = new Set(data?.offerings.filter((offering) => selections[offering._id]).map((offering) => offering.course._id));
  const missingMandatory = (data?.mandatoryCourses || []).filter((course) => !selectedCourseIds.has(course._id));
  const busy = saving || validating;
  const draftWeek = buildDraftWeek(selectedOfferings, data?.offerings || []);
  const preferences = data?.preference;

  return <div className="page-stack scheduling-page advising-draft-page">
    <div className="page-title-row"><div><h1>Advising draft schedule</h1></div><button className="outline-button" type="button" onClick={onBack}>← Back to students</button></div>
    {error && !data && <Feedback tone="error">{error}</Feedback>}
    {loading && !data ? <Loading /> : data && <>
      <section className="draft-summary editor-context" aria-label="Student and draft">
        <div className="editor-identity"><PortalAvatar name={student.fullName} /><div>
          <div className="editor-identity-line"><h2>{student.fullName}</h2>{data.schedule && <span className={`status-pill ${scheduleTone(data.schedule.status)}`}>{prettyStatus(data.schedule.status)}</span>}</div>
          <p className="editor-student-meta"><strong>{termLabel(data.term)}</strong><span>{[student.studentId, data.student?.major, data.student?.currentSemester && `Semester ${data.student.currentSemester}`].filter(Boolean).join(" · ")}</span></p>
          <p className="editor-version">{data.schedule ? `Version ${data.schedule.version} · Edited ${formatDraftDate(data.schedule.updatedAt)}${editable ? "" : " · Read-only"}` : "No draft exists for this term."}</p>
        </div></div>
        {!data.schedule && editable && <button className="primary-button editor-action" type="button" onClick={createDraft} disabled={creating}>{creating ? "Creating…" : "Create open draft"}</button>}
        {role !== "administrator" && data.schedule?.status === "readyForStudentReview" && <div className="editor-action"><button className="primary-button" type="button" disabled={processing} onClick={processSchedule}>{processing ? "Processing schedule…" : "Process Schedule"}</button></div>}
        {role !== "administrator" && data.schedule?.status === "processed" && <button className="outline-button editor-action" type="button" onClick={() => {setReopenReason(""); setReopenError(""); setReopenModalOpen(true);}}>Reopen Schedule</button>}
        {overview && (overview.blockingStep || (overview.scheduleStatus && overview.scheduleStatus !== (data.schedule?.status || "notStarted"))) && <p className="editor-workflow">
          {overview.scheduleStatus && overview.scheduleStatus !== (data.schedule?.status || "notStarted") && <strong>{WORKFLOW_LABELS[overview.scheduleStatus] || overview.scheduleStatus}</strong>}
          {overview.blockingStep && <span>{overview.blockingStep}</span>}
        </p>}
        {processError && <div className="feedback error schedule-process-feedback" role="alert">{processError}</div>}
      </section>
      <nav className="tabs draft-view-tabs" aria-label="Draft views">
        {[["courses", "Course selection"], ["timetable", "Timetable"], ["student", "Student details"]].map(([view, label]) => <button key={view} type="button" aria-pressed={draftView === view} onClick={() => setDraftView(view)}>{label}</button>)}
      </nav>
      <div hidden={draftView !== "student"}>
        {overview && <AdvisingOverviewPanel overview={overview} token={token} student={student} termQuery={termQuery} canEdit={editable} notify={notify} onStudentMissing={onBack} onChanged={() => load({ preserveSelections: true })} />}
      </div>
      {data.schedule?.staleCourseCount > 0 && <Feedback tone="warning">{data.schedule.staleCourseCount} course selection{data.schedule.staleCourseCount === 1 ? " is" : "s are"} no longer available for this student and term. Review the draft before saving; unavailable selections will be removed from the saved draft.</Feedback>}
      <section hidden={draftView !== "student"} className="staff-preferences editor-preferences" id="draft-preferences" aria-label="Scheduling preferences">
        {preferences ? <PreferenceSubmission title="Scheduling preferences" preferences={preferences} offerings={data.offerings} updatedAt={data.preferenceLastUpdatedAt} draft /> : <><h2>Scheduling preferences</h2><p>No preferences submitted for this term.</p></>}
      </section>
      <div hidden={draftView !== "courses"}><MandatoryCoursesPanel data={data} editable={editable} busy={savingMandatory} onSave={saveMandatory} /></div>
      <section hidden={draftView !== "timetable"} className="panel draft-timetable" id="draft-timetable"><div className="panel-heading"><div><h2>Selected timetable</h2></div><span className="result-count">{selectedOfferings.length} subjects</span></div>{selectedOfferings.length ? <WeeklySchedule week={draftWeek} compact /> : <p className="helper-text">Selected class groups will appear here.</p>}</section>
      {role !== "administrator" && <div hidden={draftView !== "courses"} className="draft-other-courses"><EligibleCoursesPanel token={token} student={student} termQuery={termQuery} editable={editable} notify={notify} version={data.schedule?.version ?? 0} onChanged={async (status) => { onSaved?.(status); await load(); }} /></div>}
      <form hidden={draftView !== "courses"} className="panel draft-course-editor" id="draft-courses" tabIndex={-1} onSubmit={save}>
        <div className="results-heading draft-course-toolbar">
          <h2>{data.offerings.length ? "Courses and groups" : "Course offerings"}</h2>
          {data.offerings.length > 0 && <span className="result-count">{selectedOfferings.length} selected · {data.offerings.length} published</span>}
        </div>
        {data.offerings.length > 0 && creditPolicy && <section className={`draft-allowance${overCreditLimit ? " is-over-limit" : ""}`} aria-labelledby="draft-allowance-title">
          <div className="draft-allowance-main">
            <div className="draft-allowance-readout"><h3 id="draft-allowance-title">Credit allowance</h3><span><strong>{credits}</strong> / {creditPolicy.maximumCreditHours} h <span className="draft-allowance-selected">selected</span></span></div>
            <div className="draft-allowance-meter">
              <div className="draft-allowance-track" role="meter" aria-label="Selected credit hours" aria-valuemin={0} aria-valuemax={creditPolicy.maximumCreditHours} aria-valuenow={Math.min(credits, creditPolicy.maximumCreditHours)}><span style={{width: `${Math.min(100, credits / Math.max(1, creditPolicy.maximumCreditHours) * 100)}%`}} /></div>
              <span aria-live="polite">{overCreditLimit ? `${credits - creditPolicy.maximumCreditHours} h over limit` : `${Math.max(0, creditPolicy.maximumCreditHours - credits)} h remaining`}</span>
            </div>
          </div>
          <dl className="draft-credit-grid" id="draft-credit-summary" tabIndex={-1}>
            <div><dt>{creditPolicy.probation ? "Probation allowance" : "Standard allowance"}</dt><dd>{creditPolicy.baseAllowance ?? "—"} h</dd></div>
            <div><dt>Activated extra hours</dt><dd>{creditPolicy.approvedExtraHours} h</dd></div>
            <div><dt>Extra hours used</dt><dd>{Math.max(0, credits - (creditPolicy.baseAllowance ?? creditPolicy.maximumCreditHours))} h</dd></div>
          </dl>
        </section>}
        {data.offerings.length > 0 && creditPolicy && !creditPolicy.policyConfigured && <p className="helper-text">Semester {creditPolicy.semester} uses the 34-hour overall ceiling until its standard allowance is defined.</p>}
        {selectedConflict && <Feedback tone="error">{selectedConflict}</Feedback>}
        {overCreditLimit && <Feedback tone="error">This draft exceeds the student's maximum of {creditPolicy.maximumCreditHours} credit hours.</Feedback>}
        {!overCreditLimit && extraHoursNotCovered && <Feedback tone="warning">The draft goes beyond the standard allowance. Add an extra-hours course that has an approved request and is already paid or deferred; approval alone does not activate it.</Feedback>}
        <fieldset className="draft-course-list" disabled={!editable || busy} aria-label="Course offerings">
        {!data.offerings.length ? <Empty title="No published offerings" text="There are no active published course offerings for this student's major and semester." /> : data.offerings.map((offering) => {
          const selected = selections[offering._id];
          const savedGroups = data.schedule?.courses.find((course) => course.courseOffering === offering._id)?.groups || [];
          return <article className={`draft-course ${selected ? "selected" : ""}`} id={`draft-course-${offering._id}`} tabIndex={-1} key={offering._id}>
            <div className="draft-course-heading">
              <div className="draft-course-identity"><OfferingCourseIcon code={offering.course.code} />
                <div><strong>{offering.course.name}</strong><span className="draft-course-meta">{offering.course.code} · {COURSE_TYPE_LABELS[offering.course.courseType] || offering.course.courseType} · {offering.course.creditHours} {offering.course.creditHours === 1 ? "credit" : "credits"}
                  {approvedExtraCourses.has(String(offering.course._id)) && " · Approved extra hours (paid/deferred)"}</span></div>
              </div>
              {editable && <button className="outline-button draft-course-action" type="button"
                aria-label={`${selected ? "Remove" : "Add"} ${offering.course.name}`}
                onClick={() => selected ? removeCourse(offering._id) : addCourse(offering)}>{selected ? "Remove" : "Add course"}</button>}
            </div>
            {selected && <div className="draft-component-grid">{offering.components.map((componentType) => {
              const picked = selected.groups.find((group) => group.componentType === componentType)?.groupNumber || "";
              const saved = savedGroups.find((group) => group.componentType === componentType)?.groupNumber || "";
              const options = offering.groups.filter((group) => group.componentType === componentType);
              const group = options.find((item) => item.groupNumber === picked);
              const label = componentType[0].toUpperCase() + componentType.slice(1) + " group";
              const GroupRow = editable ? "label" : "div";
              return <fieldset className="draft-group-control" key={componentType}>
                <legend>{label}{options.length === 1 ? "" : "s"}</legend>
                {options.map(option => {
                  const chosen = picked === option.groupNumber;
                  const priority = option.preferredPriorities[0];
                  return <GroupRow className="draft-group-option" data-selected={chosen || undefined} key={option.groupNumber}>
                    {editable && <input type="radio" name={`${offering._id}-${componentType}`} checked={chosen}
                      disabled={!option.valid} onChange={() => setGroup(offering._id, componentType, option.groupNumber)} />}
                    <span className="draft-group-name"><strong>Group {option.groupNumber}</strong>{chosen && <small aria-hidden={editable || undefined}>Selected</small>}</span>
                    <span className="draft-meetings">{option.slots.map(slot => <span className="draft-meeting" key={slot.slotGroupId}>
                      <span><strong>{slot.day}</strong><span className="draft-meeting-time">{slot.startTime}–{slot.endTime}</span></span>
                      <small>{slot.room}</small>
                    </span>)}</span>
                    <span className="draft-group-seats">
                      <span>{!option.valid ? "Unavailable" : option.reservedForStudent ? "Seat reserved" : !option.availableSeats ? (editable ? "Full · validation only" : "Full") : seatAvailability(option)}</span>
                      {priority && <small>Preferred #{priority}</small>}
                    </span>
                  </GroupRow>;
                })}
                {!options.length && <p className="draft-group-summary">No groups available.</p>}
                <div className="draft-group-summary" aria-live="polite">
                  {editable && group?.valid && !group.availableSeats && !group.reservedForStudent ? <span>Group full. Check validation or choose another group.</span>
                    : editable && picked !== saved ? <span>{saved ? `Group ${saved} stays assigned until you save.` : "Save to reserve this seat."}</span>
                    : editable && group && !group.reservedForStudent && <span>Seat reservation pending save.</span>}
                  {picked && editable && <button type="button" className="text-button" aria-label={`Clear ${label.toLowerCase()} for ${offering.course.code}`} onClick={() => setGroup(offering._id, componentType, "")}>Clear selection</button>}
                </div>
              </fieldset>;
            })}</div>}
          </article>;
        })}
        </fieldset>
        {error && <Feedback tone="error">{error}</Feedback>}
        {message && <Feedback tone="success">{message}</Feedback>}
        {(data.offerings.length > 0 || data.schedule?.staleCourseCount > 0) && <section className="draft-review-panel" aria-label="Schedule review">
          <DraftValidation issues={validationIssues} offerings={data.offerings} headingRef={validationHeading} onCheck={checkValidation} validating={validating} busy={busy} canCheck={role !== "administrator"} editable={editable} />
          {editable && <div className="draft-completion-actions">
            <p id="draft-review-hint">{selectedOfferings.length === 0 ? "Add a course before sending." : missingMandatory.length > 0 ? "Select all mandatory courses before sending." : incompleteSelection ? "Choose the missing class groups before sending." : selectedConflict ? "Resolve timetable clashes before sending." : overCreditLimit ? "Reduce credits to the allowed limit before sending." : extraHoursNotCovered ? "Activate the required extra-hours approval before sending." : "The student can review the schedule once you send it."}</p>
            <div className="draft-save-actions">
              <button className="outline-button" type="submit" disabled={busy}>{saving && !sendingForReview ? "Saving draft…" : "Save draft"}</button>
              <button className="primary-button draft-send-button" type="button" aria-describedby="draft-review-hint" onClick={(event) => save(event, true)} disabled={selectedOfferings.length === 0 || busy || Boolean(selectedConflict) || Boolean(incompleteSelection) || missingMandatory.length > 0 || overCreditLimit || extraHoursNotCovered}>{sendingForReview ? "Sending…" : "Send for student review"}<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="m4 5 16 7-16 7 3-7zM7 12h13" /></svg></button>
            </div>
          </div>}
        </section>}
      </form>
      {reopenModalOpen && (
        <div className="modal-backdrop" onClick={() => !reopening && setReopenModalOpen(false)}>
          <div className="modal-card" role="dialog" aria-modal="true" aria-label="Reopen Schedule" onClick={(e) => e.stopPropagation()}>
            <div className="modal-heading">
              <div>
                <p className="eyebrow">AUDITED ACTION</p>
                <h2>Reopen Advising Schedule</h2>
              </div>
              <button className="icon-button" type="button" aria-label="Close" disabled={reopening} onClick={() => setReopenModalOpen(false)}>×</button>
            </div>
            {reopenError && <div className="feedback error" role="alert" style={{ marginBottom: "12px" }}>{reopenError}</div>}
            <form onSubmit={reopenSchedule} className="page-stack">
              <p style={{ margin: 0, fontSize: "11px", color: "var(--muted)" }}>
                Reopening reverts this schedule to <strong>draft</strong> status and increments the schedule version. You must provide a mandatory justification for audit logging.
              </p>
              <label className="field">
                <span>Reopening Reason *</span>
                <textarea
                  value={reopenReason}
                  onChange={(e) => setReopenReason(e.target.value)}
                  rows={4}
                  maxLength={2000}
                  placeholder="Explain why this processed schedule is being reopened for modification..."
                  required
                  disabled={reopening}
                />
                <small className="secondary-text" style={{ textAlign: "right" }}>{reopenReason.length} / 2000 characters</small>
              </label>
              <div className="form-actions" style={{ display: "flex", justifyContent: "flex-end", gap: "10px", marginTop: "12px" }}>
                <button type="button" className="outline-button" disabled={reopening} onClick={() => setReopenModalOpen(false)}>Cancel</button>
                <button type="submit" className="primary-button destructive-action" disabled={reopening || !reopenReason.trim()}>{reopening ? "Reopening schedule…" : "Reopen Schedule"}</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </>}
  </div>;
}

const validationIssueTitles = {
  emptySchedule: "Courses",
  missingMandatoryCourse: "Mandatory courses",
  missingSlot: "Required groups",
  prerequisites: "Prerequisites",
  passedCourse: "Course eligibility",
  unavailableOffering: "Offering availability",
  unavailableSlot: "Group availability",
  timetableClash: "Timetable",
  invalidSlot: "Timetable",
  capacity: "Seat capacity",
  creditHours: "Credit hours",
};

function DraftValidation({ issues, offerings, headingRef, onCheck, validating, busy, canCheck, editable }) {
  const orderedIssues = [...(issues || [])].sort((first, second) => Number(Boolean(second.blocksSave)) - Number(Boolean(first.blocksSave)));
  const saveBlockers = orderedIssues.filter((issue) => issue.blocksSave).length;
  const issueGroups = new Map();
  for (const issue of orderedIssues) {
    const courses = offerings.filter(({ course }) => issue.message.includes(course.code));
    const title = courses.length ? courses.map(({ course }) => course.code).join(" and ") : validationIssueTitles[issue.code] || "Other issue";
    const key = JSON.stringify([issue.blocksSave, issue.code === "creditHours", title, courses.map(({ _id }) => _id)]);
    if (!issueGroups.has(key)) issueGroups.set(key, { key, title, courses, messages: [], issue });
    const task = issue.code === "missingSlot" && courses.length === 1 ? issue.message.match(/ needs a (.+) group\.$/) : null;
    issueGroups.get(key).messages.push({ text: task ? `Choose a ${task[1]} group` : issue.message, component: task?.[1] });
  }

  function openIssueTarget(event) {
    const link = event.target.closest("a");
    if (!link) return;
    const target = link.getRootNode().getElementById(link.hash.slice(1));
    if (!target) return;
    event.preventDefault();
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: "center" });
  }

  return <section className="draft-validation" id="draft-validation" aria-labelledby="draft-validation-title">
    <div className="draft-validation-heading">
      <h2 id="draft-validation-title" ref={headingRef} tabIndex={-1}>Draft validation</h2>
      {canCheck && <button className="outline-button" type="button" onClick={onCheck} disabled={busy}>{validating ? "Checking…" : "Check draft"}</button>}
    </div>
    <div aria-live="polite" aria-busy={validating}>
      {issues == null && <p className="draft-validation-state"><span className="status-pill draft">Selections have changed since the last check.</span></p>}
      {issues?.length === 0 && <p className="draft-validation-state is-clear"><span className="status-pill good">No draft validation issues found.</span></p>}
      {issues?.length > 0 && <>
        <div className="draft-validation-totals">
          <strong>{issues.length} {issues.length === 1 ? "issue" : "issues"} before review</strong>
          {(saveBlockers > 0 || editable) && <span>{saveBlockers ? "Resolve the marked issues before saving." : "You can save this draft and finish it later."}</span>}
        </div>
        <ul className="draft-validation-list" onClick={openIssueTarget}>
          {[...issueGroups.values()].map(({ key, title, courses, messages, issue }) => <li key={key}>
            <div className="draft-issue-main">
              {courses.length === 1 ? <OfferingCourseIcon code={courses[0].course.code} /> : <span className="draft-issue-mark" aria-hidden="true">!</span>}
              <div><h3>{courses.length === 1 ? courses[0].course.name : title}</h3>{courses.length === 1 && <small>{title}</small>}
              {messages.every(message => message.component) ? <ul className="draft-issue-components" aria-label="Missing groups">{messages.map(({ text, component }) => <li key={component}><span aria-hidden="true"></span>{text}</li>)}</ul>
                : messages.map(({ text }, index) => <p key={index}>{text}</p>)}</div>
            </div>
            <div className="draft-issue-actions">
              {issue.blocksSave && <span className="draft-issue-tag is-blocking">Blocks saving</span>}
              {issue.code === "creditHours" ? <a href="#draft-credit-summary">View credits</a>
                : courses.length ? courses.map(({ _id, course }) => <a key={_id} href={`#draft-course-${_id}`}>Go to {course.code} <span aria-hidden="true">↗</span></a>)
                : <a href="#draft-courses">Review courses</a>}
            </div>
          </li>)}
        </ul>
      </>}
    </div>
  </section>;
}

function seatAvailability(group) {
  return `${group.availableSeats} ${group.availableSeats === 1 ? "seat" : "seats"} left`;
}

function formatDraftDate(value) { return value ? new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Cairo" }) + " Cairo" : "—"; }

function buildDraftWeek(selections, offerings) {
  const week = Object.fromEntries([...WEEK, "Friday"].map((day) => [day, []]));
  for (const selected of selections) {
    const offering = offerings.find((item) => item._id === selected.courseOffering);
    if (!offering) continue;
    for (const choice of selected.groups) {
      const group = offering.groups.find((item) => item.componentType === choice.componentType && item.groupNumber === choice.groupNumber);
      for (const slot of group?.slots || []) week[slot.day]?.push({ courseCode: offering.course.code, courseName: offering.course.name, type: choice.componentType, groupNumber: choice.groupNumber, startTime: slot.startTime, endTime: slot.endTime, room: slot.room });
    }
  }
  for (const day of Object.keys(week)) week[day].sort((a, b) => a.startTime.localeCompare(b.startTime));
  return week;
}

function findDraftSelectionConflict(selections, offerings) {
  const slots = [];
  for (const selected of selections) {
    const offering = offerings.find((item) => item._id === selected.courseOffering);
    if (!offering) continue;
    for (const choice of selected.groups) {
      const group = offering.groups.find((item) => item.componentType === choice.componentType && item.groupNumber === choice.groupNumber);
      for (const slot of group?.slots || []) slots.push({ ...slot, courseCode: offering.course.code, componentType: choice.componentType, groupNumber: choice.groupNumber });
    }
  }
  for (let firstIndex = 0; firstIndex < slots.length; firstIndex += 1) {
    for (let secondIndex = firstIndex + 1; secondIndex < slots.length; secondIndex += 1) {
      const first = slots[firstIndex]; const second = slots[secondIndex];
      if (first.day !== second.day) continue;
      const firstStart = draftMinutes(first.startTime); const firstEnd = draftMinutes(first.endTime);
      const secondStart = draftMinutes(second.startTime); const secondEnd = draftMinutes(second.endTime);
      if (firstStart < secondEnd && secondStart < firstEnd) return `Timetable clash: ${first.courseCode} ${first.componentType} ${first.groupNumber} (${first.day} ${first.startTime}–${first.endTime}) overlaps ${second.courseCode} ${second.componentType} ${second.groupNumber} (${second.startTime}–${second.endTime}). Choose a different group.`;
    }
  }
  return "";
}

function draftMinutes(value) { const [hours, minutes] = value.split(":").map(Number); return hours * 60 + minutes; }

function WeeklySchedule({ week = {}, daysOff = [], compact = false }) {
  const codes = [...new Set(Object.values(week).flat().map(slot => slot.courseCode))].sort();
  const knownTones = { CSEN701: "blue", CSEN703: "coral", CSEN704: "sage", DMET701: "ivory" };
  const tones = ["blue", "coral", "sage", "ivory"];
  return <div className={`weekly-schedule portal-week ${compact ? "compact" : ""}`} data-friday={Boolean(week.Friday?.length)}>
    {(week.Friday?.length ? [...WEEK, "Friday"] : WEEK).map(day => <section className={`schedule-day ${daysOff.includes(day) ? "day-off" : ""}`} key={day}>
      <h3>{day}</h3>
      {(week[day] || []).length ? week[day].map((slot, index) => {
        const code = String(slot.courseCode || "").replace(/\s/g, "").toUpperCase();
        const symbol = globalThis.BobosCourseIcons?.[code]?.symbol;
        return <article className={`schedule-slot ${slot.type || ""}`} data-course-tone={globalThis.BobosCourseIcons?.[code]?.tone || knownTones[code] || tones[Math.max(0, codes.indexOf(slot.courseCode)) % tones.length]} key={`${slot.courseCode}-${slot.startTime}-${index}`}>
          {symbol ? <img className="schedule-course-art" src={`/portal-studio/images/symbols/${symbol}.svg`} alt="" /> : <svg className="schedule-course-art" viewBox="0 0 30 24" fill="none" stroke="currentColor" strokeWidth="1.25" aria-hidden="true"><path d="m9 6 11-.5.6 10.5-11 1z M12 9l5-.4.4 4.4-5 .4z M11 3v3m4-3v3m4-3v2m-8 12v3m4-3v3m4-4v3M6 9h3m-3 4h3m12-5h3m-3 5h3" /></svg>}
          <time className="schedule-meeting-time" dateTime={slot.startTime}>◷ {slot.startTime}–{slot.endTime}</time>
          <strong className="schedule-course-name">{slot.courseName || slot.courseCode}</strong>
          <small className="schedule-course-code">{slot.courseCode}</small>
          <small className="schedule-meeting-place">{slot.type} · {slot.room} · Group {slot.groupNumber}</small>
        </article>;
      }) : <div className="empty-day"><svg viewBox="0 0 90 80" fill="none" stroke="#766b58" strokeWidth="1.4" aria-hidden="true"><ellipse cx="42" cy="65" rx="33" ry="7" fill="#d6bd9f"/><path d="M19 36h46l-4 17q-3 12-19 12T23 53Z" fill="#bed1c9"/><path d="M65 39q18-4 16 7-1 9-18 10"/><ellipse cx="42" cy="36" rx="23" ry="6" fill="#f6ecd6"/><ellipse cx="42" cy="37" rx="19" ry="4" fill="#705044"/><path d="M34 28c-8-9 7-10 1-20m13 20c-7-8 7-12 1-20"/></svg><span>No classes scheduled</span></div>}
    </section>)}
  </div>;
}

function Stat({ label, value }) { return <div className="stat-card"><span className="stat-icon">◷</span><div><p>{label}</p><strong>{value}</strong></div></div>; }
const ADVISING_REASONS = { probation: "Probation", failedCourses: "More than two failed courses in a season", unattendedCourses: "Unattended courses", undeclaredMajor: "Undeclared CS or DMET major", transfer: "Transfer from another major/university" };
const WORKFLOW_LABELS = { notStarted: "Not started", draft: "Draft", readyForStudentReview: "Ready for student review", changeRequestPending: "Change request pending", pendingApproval: "Pending approval", awaitingPaymentChoice: "Awaiting payment choice", deferredToNextInstallment: "Deferred to next installment", readyToProcess: "Ready to process", processed: "Processed", reopened: "Reopened" };

function EligibleCoursesPanel({ token, student, termQuery, editable, notify, version, onChanged }) {
  const [result, setResult] = useState(null);
  const [showUnavailable, setShowUnavailable] = useState(false);
  const unavailableId = useId();
  const [search, setSearch] = useState("");
  const [busyId, setBusyId] = useState("");
  const [error, setError] = useState("");
  const base = `/api/schedules/advising/${encodeURIComponent(student._id)}`;
  useEffect(() => {
    let alive = true;
    const params = new URLSearchParams(termQuery.replace(/^\?/, "")); if (search.trim()) params.set("search", search.trim());
    api(`${base}/eligible-courses?${params}`, { token }).then((data) => alive && setResult(data)).catch((requestError) => alive && setError(requestError.message));
    return () => { alive = false; };
  }, [base, termQuery, token, search, version]);
  async function change(entry) {
    setBusyId(entry.courseOffering); setError("");
    try {
      if (entry.inDraft) await waitForPaperToss();
      const response = entry.inDraft
        ? await api(`${base}/courses/${entry.courseOffering}${termQuery}`, { token, method: "DELETE" })
        : await api(`${base}/courses${termQuery}`, { token, method: "POST", body: { courseOffering: entry.courseOffering } });
      notify?.("success", response.message);
      await onChanged?.("draft");
    } catch (requestError) { setError(requestError.message); }
    finally { setBusyId(""); }
  }
  const showSearch = Boolean(search || result?.count);
  if (result && !showSearch && !result.excluded?.length && !error) return null;
  return <section className="panel eligible-courses" id="draft-eligible">
    {showSearch && <div className="results-heading draft-eligible-heading"><h2>Other eligible courses</h2>
      <label className="field roster-search"><span>Search eligible courses</span><input type="search" value={search} onChange={(event) => setSearch(event.target.value)} maxLength={100} placeholder="Course code or name" /></label>
    </div>}
    {error && <Feedback tone="error">{error}</Feedback>}
    {!result ? !error && <Loading /> : result.courses.length ? <>
      <StudentRegister columns={["Course", "Credits", "Prerequisites", ...(editable ? ["Action"] : [])]} label="Other eligible courses" className="draft-eligible-register">
        {result.courses.map(entry => <RegisterRow key={entry.courseOffering}>
          <div className="draft-course-identity"><OfferingCourseIcon code={entry.course.code} /><div><strong>{entry.course.name}</strong><span className="draft-course-meta">{entry.course.code} · {COURSE_TYPE_LABELS[entry.course.courseType] || entry.course.courseType}</span></div></div>
          <span>{entry.course.creditHours}</span>
          <span>{entry.course.prerequisites.length ? entry.course.prerequisites.map(item => item.code).join(", ") : "None"}</span>
          {editable ? (entry.inDraft
            ? <PaperTossButton disabled={Boolean(busyId)} tossing={busyId === entry.courseOffering} label={`Remove ${entry.course.name} from draft`} onClick={() => change(entry)}>{busyId === entry.courseOffering ? "Removing…" : "Remove"}</PaperTossButton>
            : <button className="outline-button" type="button" disabled={Boolean(busyId)} aria-label={`Add ${entry.course.name} to draft`} onClick={() => change(entry)}>{busyId === entry.courseOffering ? "Adding…" : "Add to draft"}</button>) : []}
        </RegisterRow>)}
      </StudentRegister>
    </> : search && <p className="draft-empty-result">No eligible course matches your search.</p>}
    {result?.excluded?.length > 0 && <section className="draft-unavailable" aria-label="Unavailable courses">
      <button className="outline-button draft-unavailable-toggle" data-no-control-ink type="button" aria-expanded={showUnavailable} aria-controls={unavailableId} onClick={() => setShowUnavailable(open => !open)}>
        <span>Unavailable courses</span><span className="result-count" aria-label={`${result.excluded.length} courses`}>{result.excluded.length}</span>
        <svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="m5 8 5 5 5-5" /></svg>
      </button>
      <ul className="excluded-course-list" id={unavailableId} hidden={!showUnavailable}>{result.excluded.map((entry) => <li key={entry._id}>
        <div className="excluded-course-identity">
          <OfferingCourseIcon code={entry.code} />
          <div className="excluded-course-name"><strong>{entry.name}</strong><span>{entry.code}</span></div>
        </div>
        <div className="excluded-course-reason">
          {entry.reason === "unmetPrerequisites" && entry.missingPrerequisites?.length ? <>
            <span>Complete first</span>
            <div className="prerequisite-codes">{entry.missingPrerequisites.map(course => <span key={course.code} title={course.name}>{course.code}</span>)}</div>
          </> : <span>{entry.message}</span>}
        </div>
      </li>)}</ul>
    </section>}
  </section>;
}

function MandatoryCoursesPanel({ data, editable, busy, onSave }) {
  const available = data.mandatoryCourses.filter((course) => course.availableForTerm);
  const mandatoryTableId = useId();
  const [showMandatory, setShowMandatory] = useState(true);
  const [picked, setPicked] = useState(() => new Set(available.filter((course) => course.inDraft).map((course) => course._id)));
  useEffect(() => { setPicked(new Set(available.filter((course) => course.inDraft).map((course) => course._id))); }, [data.schedule?.version]);
  const summary = data.mandatorySummary;
  const toggle = (id) => { const next = new Set(picked); next.has(id) ? next.delete(id) : next.add(id); onSave([...next]); };
  if (!data.mandatoryCourses.length) return <section className="draft-mandatory-heading mandatory-clear" id="draft-mandatory" aria-labelledby="draft-mandatory-title">
    <h2 id="draft-mandatory-title">Mandatory courses</h2><span className="status-pill good">None required this term</span>
  </section>;
  return <section className="panel mandatory-panel" id="draft-mandatory" aria-labelledby="draft-mandatory-title">
    <div className="draft-mandatory-heading"><h2 id="draft-mandatory-title"><button className="mandatory-table-toggle" data-no-control-ink type="button" aria-expanded={showMandatory} aria-controls={mandatoryTableId} onClick={() => setShowMandatory(open => !open)}>Mandatory courses <span>{data.mandatoryCourses.length}</span><svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="m5 8 5 5 5-5" /></svg></button></h2><span>{summary?.mandatoryHours ?? 0} / {summary?.allowedHours ?? data.creditPolicy.maximumCreditHours} h used</span></div>
    <div id={mandatoryTableId} className="mandatory-course-table" hidden={!showMandatory}>
      <table><thead><tr><th scope="col">Course</th><th scope="col">Credits</th><th scope="col">Draft selection</th></tr></thead>
        <tbody>{data.mandatoryCourses.map(course => <tr key={course._id}>
          <td><div className="draft-required-course"><OfferingCourseIcon code={course.code} /><span><strong>{course.name}</strong><span className="draft-course-meta">{course.code}</span></span></div></td>
          <td>{course.creditHours}</td>
          <td>{!course.availableForTerm ? <span className="mandatory-course-unavailable">No eligible published offering</span> :
            editable ? <label className="mandatory-course-select"><input type="checkbox" checked={picked.has(course._id)} disabled={busy} onChange={() => toggle(course._id)} aria-label={`Include ${course.name} in draft`} />{picked.has(course._id) ? "Included" : "Include"}</label>
              : <span>{picked.has(course._id) ? "In draft" : "Not in draft"}</span>}</td>
        </tr>)}</tbody>
      </table>
    </div>
    {summary && summary.mandatoryHours > 0 && (summary.otherCoursesNeedExtraHours
      ? <Feedback tone="warning">Mandatory courses use all {summary.allowedHours} allowed hours. No other course can be added without approved extra hours.</Feedback>
      : <p className="helper-text">{summary.remainingAllowedHours} allowed hours remain for other courses.</p>)}
    {editable && <p className="helper-text">{busy ? "Saving mandatory courses…" : "Changes save automatically."}</p>}
  </section>;
}

function AdminAdvisingOverview({ overview }) {
  return <div className="admin-advising-record">
    <header><h2>Advising overview</h2><span className={`status-pill ${scheduleTone(overview.scheduleStatus)}`}>{WORKFLOW_LABELS[overview.scheduleStatus] || overview.scheduleStatus || "Not started"}</span></header>
    <AdvisingOverviewPanel overview={overview} canEdit={false} />
  </div>;
}

function AdvisingOverviewPanel({ overview, token, student, termQuery, canEdit, notify, onChanged, onStudentMissing }) {
  const hours = overview.creditHours, bachelor = overview.bachelorProject;
  const [season, setSeason] = useState(bachelor.selection?.season || "winter");
  useEffect(() => { setSeason(bachelor.selection?.season || "winter"); }, [bachelor.selection?.season]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  async function changeProject(remove, nextSeason = season) {
    setBusy(remove ? "remove" : "save"); setProblem("");
    try {
      if (remove) await waitForPaperToss();
      const projectPath = `/api/schedules/advising/${encodeURIComponent(student._id)}/bachelor-project${termQuery}`;
      const result = await api(projectPath, { token, method: remove ? "DELETE" : "PUT", body: remove ? undefined : { season: nextSeason } });
      notify?.("success", result.message);
      await onChanged?.();
    } catch (error) {
      if (/student not found/i.test(error.message)) {
        notify?.("warning", "This student record is no longer available. Select a student from the roster.");
        onStudentMissing?.();
      } else { setSeason(bachelor.selection?.season || "winter"); setProblem(error.message); }
    }
    finally { setBusy(false); }
  }
  return <section className="student-advising-record" aria-label="Advising overview">
    <section className="advising-load" aria-labelledby="student-allowance-title">
      <h2 id="student-allowance-title">Credit allowance</h2>
      <dl className="advising-load-numbers">
        <div className="advising-load-maximum"><dt className="preference-sr">Maximum this term</dt>
          <dd><strong>{hours.maximumCreditHours ?? "—"}</strong><span>credit hours<br />maximum this term</span></dd>
        </div>
        <div className="advising-load-detail"><dt>Allowed this term</dt><dd>{hours.allowedHours ?? "—"} h</dd></div>
        <div className="advising-load-detail"><dt>Approved extra hours</dt><dd>{hours.approvedExtraHours ?? "—"} h</dd></div>
      </dl>
      {(hours.probation || hours.standardAllowance == null || hours.standardAllowance !== hours.allowedHours) && <details className="advising-load-policy">
        <summary>How the allowance is calculated</summary>
        <p>Standard allowance {hours.standardAllowance == null ? "not configured" : `${hours.standardAllowance} h`}.{hours.probation && ` Probation reduces the allowance by ${hours.reductionForProbation} h. Extra hours are unavailable during probation.`}</p>
      </details>}
      <div className="advising-record-reason"><span>Advising reason</span><strong>{ADVISING_REASONS[overview.advisingReason] || overview.advisingReason || "Not recorded"}</strong><span>{overview.academicStanding === "probation" ? "Academic probation" : "Good academic standing"}</span></div>
    </section>
    <section className="advising-project" aria-labelledby="student-project-title">
      <header className="advising-project-heading"><img src="/portal-studio/images/graduation-cap.svg" width="62" height="48" alt="" /><div><h2 id="student-project-title">Bachelor project</h2><span className={`status-pill ${bachelor.eligible ? "good" : "warning"}`}>{bachelor.eligible ? "Eligible" : "Not eligible"}</span></div>
        {!bachelor.eligible && canEdit && <button className="outline-button" type="button" disabled>Add bachelor project</button>}</header>
    {bachelor.selection && <p><strong>Bachelor project selected for {bachelor.selection.season === "winter" ? "Winter" : "Spring"}.</strong> Up to four companion courses may be added, two core and two humanities. Each requires approved extra hours, paid or deferred.</p>}
    {bachelor.eligible && canEdit && <div className="bachelor-project-actions">
      <label className="field"><span>Bachelor project season</span><select value={season} onChange={(event) => { const next = event.target.value; setSeason(next); if (bachelor.selection) changeProject(false, next); }} disabled={busy}><option value="winter">Winter</option><option value="spring">Spring</option></select></label>
      {!bachelor.selection && <button className="primary-button" type="button" disabled={busy} onClick={() => changeProject(false)}>Add bachelor project</button>}
      {bachelor.selection && <PaperTossButton disabled={Boolean(busy)} tossing={busy === "remove"} onClick={() => changeProject(true)}>{busy === "remove" ? "Removing…" : "Remove bachelor"}</PaperTossButton>}
    </div>}
    {problem && <Feedback tone="error">{problem}</Feedback>}
    {bachelor.eligibleWithFailedCourses && <p>Eligible with {bachelor.outstandingCourses.map((course) => course.code).join(", ")} still outstanding.</p>}
    {!bachelor.eligible && <>
      <p>Complete all English courses and the courses from semesters 1–6. Up to two failed semester courses may remain.</p>
      <ProjectRequirements bachelor={bachelor} />
      {bachelor.reasons.filter(reason => !reason.startsWith("English courses not completed:") && !reason.startsWith("Semester 1-6 courses not completed:")).map(reason => <p key={reason}>{reason}</p>)}
    </>}
    </section>
  </section>;
}

function ProjectRequirements({ bachelor }) {
  const english = bachelor.outstandingEnglishCourses || [];
  const core = bachelor.outstandingCourses || [];
  const [group, setGroup] = useState(english.length ? "english" : "core");
  const [semester, setSemester] = useState("");
  const [page, setPage] = useState(1);
  const courses = group === "english" ? english : core.filter(course => !semester || String(course.recommendedSemester) === semester);
  const size = 6;
  const currentPage = Math.min(page, Math.max(1, Math.ceil(courses.length / size)));
  const semesterNumbers = [...new Set(core.map(course => course.recommendedSemester).filter(Boolean))].sort((a,b) => a - b);
  return <section className="project-requirements" aria-label="Bachelor project requirements">
    <div className="project-requirements-toolbar"><div className="project-course-types" role="group" aria-label="Outstanding course category">
      {[["english", "English courses", english.length], ["core", "Semester 1–6 courses", core.length]].map(([key, label, count]) => <button key={key} type="button" aria-pressed={group === key} onClick={() => {setGroup(key); setPage(1);}}>{label} <span>{count}</span></button>)}
    </div>
    </div>
    {group === "core" && semesterNumbers.length > 1 && <div className="project-semester" role="group" aria-label="Filter by semester">
      <span>Semester</span>
      {["", ...semesterNumbers.map(String)].map(number => <button key={number} type="button"
        aria-label={number ? `Semester ${number}` : "All semesters"} aria-pressed={semester === number}
        onClick={() => {setSemester(number); setPage(1);}}>{number || "All"}</button>)}
    </div>}
    {courses.length ? <ul className="project-course-list" aria-label="Outstanding courses">{courses.slice((currentPage - 1) * size, currentPage * size).map(course => <li key={course._id || course.code}>
      <OfferingCourseIcon code={course.code} /><div><strong>{course.name || course.code}</strong>{course.name && <small>{course.code}</small>}</div>
      {course.recommendedSemester && <span>Semester {course.recommendedSemester}</span>}
    </li>)}</ul> : <p className="project-requirements-complete">All {group === "english" ? "English" : "semester 1–6"} course requirements are complete.</p>}
    <RecordPages page={currentPage} size={size} total={courses.length} onChange={setPage} label="Outstanding courses" />
  </section>;
}

function Feedback({ tone = "info", children }) { return <div className={`feedback ${tone}`} role={tone === "error" ? "alert" : "status"}>{children}</div>; }
function SchedulePreviewEmpty({ title, text }) {
  return <div className="schedule-preview-empty">
    <img src="/portal-studio/images/student-schedules-calendar.png" alt="" width="124" height="96" />
    <h3>{title}</h3>
    <p>{text}</p>
  </div>;
}
function Empty({ title, text }) { return <div className="empty-state"><span>▤</span><h3>{title}</h3><p>{text}</p></div>; }
function Loading() { return <div className="loading-state"><span className="loader" />Loading…</div>; }
function prettyStatus(status) { return ({ processed: "Processed", readyForStudentReview: "Ready for student review", draft: "Draft" })[status] || "No schedule"; }
