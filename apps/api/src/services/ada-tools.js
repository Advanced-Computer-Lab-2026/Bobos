const students = ["normalStudent", "advisingStudent"];
const advising = ["advisor", "coordinator"];
const staff = [...advising, "administrator"];
const text = (description, maxLength = 140) => ({ type: "string", description, maxLength });
const id = description => ({ type: "string", description, pattern: "^[a-fA-F0-9]{24}$" });
const choice = (...values) => ({ type: "string", enum: values });
const query = (path, args) => {
  const params = new URLSearchParams(Object.entries(args));
  return params.size ? `${path}?${params}` : path;
};
const read = (description, page, roles, path, properties = {}, required = []) =>
  ({ description, page, roles, properties, required, request: (args, user) => ["GET", typeof path === "function" ? path(args, user) : query(path, args)] });
const write = (description, page, roles, properties, required, request, options = {}) =>
  ({ description, page, roles, properties, required, request, write: true, ...options });

const recordId = id("Exact record ID returned by a Portal tool.");
const termId = id("Exact academic term ID. Omit to use the active term where supported.");
const cairoTime = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Cairo", hour: "2-digit", minute: "2-digit" });
const cairoDate = { type: "string", pattern: "^[0-9]{4}-[0-9]{2}-[0-9]{2}$" };
const slotTime = slot => cairoTime.format(new Date(slot.startsAt));
async function availableReservation({ space, date, startsCairo }, call) {
  const available = await call(["GET", query("/space-reservations/availability", { space, date })]);
  const slot = available.slots.find(slot => slot.status === "available" && slotTime(slot) === startsCairo);
  if (!slot || available.space.canBook === false) throw Object.assign(new Error("This space and time are not available to reserve."), { status: 409 });
  return { name: available.space.name, slot };
}
const studentId = id("Exact student profile ID from Portal, unless marked optional.");
const decision = choice("approved", "rejected");
const note = text("Optional explanation in the user's own words.", 1000);
const advisorOwn = (record, user) => user.role !== "advisor" || String(record.advisor?._id ?? record.advisor) === String(user._id);
const ownStudent = async call => (await call(["GET", "/profile"])).profile?.studentProfileId;
const withOwnStudent = async (studentId, call) => {
  const profileId = studentId || await ownStudent(call);
  if (!profileId) throw new Error("Choose a student with a valid Portal profile.");
  return profileId;
};

const tools = {
  my_profile: read("Read the signed-in user's Portal profile.", "profile", null, "/profile"),
  academic_terms: read("List academic terms, teaching and registration dates, and deadlines.", "terms", null, "/academic-terms"),
  course_catalogue: {
    ...read("Find courses by code or name. Use a short search to reduce results.", "courses", null, "/catalogue/courses",
      { search: text("Course code or name to match locally.") }, ["search"]),
    filter: (courses, { search }) => courses.filter(course => `${course.code} ${course.name}`.toLowerCase()
      .replace(/\s/g, "").includes(search.toLowerCase().replace(/\s/g, ""))),
  },
  course_details: read("Read details and prerequisites for one course.", "courses", null, ({ id }) => `/catalogue/courses/${id}`, { id: recordId }, ["id"]),
  course_offerings: read("Read course offerings and their teaching slots.", "offerings", [...staff, "advisingStudent"], "/catalogue/offerings",
    { termId, publishedOnly: choice("true", "false") }, ["termId"]),
  my_schedule: {
    ...read("Read the student's weekly class timetable, including Cairo meeting times and rooms.", "my-schedule", students, "/schedules/me", { termId }),
    filter: ({ term, schedule, readOnly }) => ({
      term,
      status: schedule.status,
      studyGroup: schedule.studyGroup ?? null,
      assignedAt: schedule.assignedAt ?? null,
      readOnly,
      week: schedule.week,
      daysOff: schedule.daysOff,
      totalCreditHours: schedule.totalCreditHours,
    }),
  },
  my_registered_courses: read("Read my registered courses.", "my-courses", students, "/schedules/me/courses", { termId }),
  my_notifications: read("Read my Portal notifications and their unread status.", "notifications", null, "/notifications"),
  calendar_connection: read("Check whether my Portal schedule is connected to Google Calendar.", "calendar-sync", students, "/calendar/connection"),
  my_advisor: read("Read my assigned advisor's name and contact details.", "my-advisor", ["advisingStudent"], "/advisor/my-advisor"),
  my_graduation: read("Read my graduation plan and review status.", "graduation-plans", ["advisingStudent"], "/graduation/me"),
  student_directory: read("Find named students and their Portal profile IDs. Use a narrow search.", "directory", ["coordinator", "administrator"], "/admin/students",
    { search: text("Student name or university ID.", 100) }, ["search"]),
  advising_students: read("List students assigned to me as their advisor, or advising students I can access as coordinator.", "advising", advising, (args, user) => query("/advisor/students", { ...args, ...(user.role === "advisor" ? { advisorId: String(user._id) } : {}) }),
    { search: text("Student name or university ID.", 100) }),
  advising_student: {
    ...read("Read an advising student's details, subject to assignment.", "advising", advising,
      ({ studentId }) => `/advisor/students/${studentId}`, { studentId }, ["studentId"]),
    filter: (data, _args, user) => {
      if (user.role === "advisor" && String(data.profile?.assignedAdvisor?._id) !== String(user._id)) {
        throw new Error("This student is outside your advising assignments.");
      }
      return data;
    },
  },
  student_schedule: read("Read an advising student's schedule workspace, subject to existing access rules.", "student-schedules", staff,
    ({ studentId, termId }) => query(`/schedules/advising/${studentId}/overview`, termId ? { termId } : {}), { studentId, termId }, ["studentId"]),
  scheduling_preferences: {
    ...read("Read saved scheduling preferences. Advisors and coordinators supply the student's profile ID; advising students may omit it to read their own.",
      "preferences", [...advising, "advisingStudent"], "/identity", { studentId, term: termId }),
    request: async ({ studentId, term }, _role, call) => ["GET",
      query(`/identity/students/${await withOwnStudent(studentId, call)}/preferences`, term ? { term } : {})],
  },
  advising_academic_history: {
    ...read("Read an accessible advising student's academic history. Advising students may omit the ID to read their own.",
      "records", [...advising, "advisingStudent"], "/identity", { studentId }),
    request: async ({ studentId }, _role, call) => ["GET", `/identity/students/${await withOwnStudent(studentId, call)}/history`],
  },
  my_swap_groups: read("Read eligible whole-schedule swap groups and request deadline.", "schedule-swap", ["normalStudent"], "/swaps/eligible-groups", { termId }),
  my_swaps: read("List my schedule swap requests.", "schedule-swap", ["normalStudent"], "/swaps/requests/me", { termId }),
  open_swaps: read("List anonymous matching whole-schedule swap requests.", "schedule-swap", ["normalStudent"], "/swaps/requests/open", { termId }),
  my_slot_changes: read("Read my slot change requests and the slots that can be requested.", "slot-changes", ["advisingStudent"], "/slot-changes/me", { termId }),
  slot_change_details: read("Read an accessible slot change request and eligible replacement groups.", "slot-changes", advising,
    ({ id }) => `/slot-changes/${id}`, { id: recordId }, ["id"]),
  slot_change_inbox: read("Read the slot change requests accessible to me.", "slot-changes", advising, "/slot-changes", { termId }),
  course_removal_inbox: read("Read accessible mandatory course removal requests.", "mandatory-removals", staff,
    (args, user) => query("/mandatory-removals", { ...args, ...(user.role === "advisor" ? { advisor: String(user._id) } : {}) }),
    { search: text("Student or course to find."), status: choice("pending", "approved", "rejected") }),
  extra_hours_inbox: read("Read accessible extra credit hours requests.", "extra-hours", staff,
    (_args, user) => user.role === "advisor" ? "/extra-hours/advisor/mine" : "/extra-hours"),
  extra_hours_details: read("Read an accessible extra credit hours request, including its courses and amounts.", "extra-hours", [...staff, "advisingStudent"],
    ({ id }) => `/extra-hours/${id}`, { id: recordId }, ["id"]),
  course_removal_details: {
    ...read("Read an accessible course removal request.", "mandatory-removals", staff,
      ({ id }) => `/mandatory-removals/${id}`, { id: recordId }, ["id"]),
    filter: (data, _args, user) => {
      if (!advisorOwn(data, user)) throw new Error("This removal request is outside your queue.");
      return data;
    },
  },
  my_extra_hours: read("Read my extra credit hours requests.", "extra-hours", ["advisingStudent"], "/extra-hours/mine"),
  reservation_spaces: read("List campus spaces and which spaces this role can book.", "space-reservations", null, "/space-reservations"),
  reservation_availability: {
    ...read("Check a campus space on a Cairo calendar date. Use startsCairo and endsCairo when describing a slot.", "space-reservations", null,
      "/space-reservations/availability", { space: text("Exact space ID."), date: cairoDate }, ["space"]),
    filter: data => ({ ...data, slots: data.slots.map(slot => ({ ...slot,
      startsCairo: slotTime(slot), endsCairo: cairoTime.format(new Date(slot.endsAt)),
    })) }),
  },
  my_reservations: read("List my campus space reservations.", "space-reservations", null, "/space-reservations/mine"),
  campus_map: {
    description: "Find a campus building, room, service, or office by name or room code.",
    page: "campus-map",
    roles: null,
    properties: { search: text("Example: C1.117, library, or admissions office.") },
    required: ["search"],
    local: async ({ search }) => {
      const { searchCampus } = await import("../../../web/src/campus-map-data.js");
      return { matches: (await searchCampus(search)).slice(0, 8) };
    },
  },
  create_catalogue_course: write("Create an active course in the catalogue. Ask for the code, name, credit hours and category. Use real course IDs for any prerequisites.", "courses", ["administrator"], {
    code: { ...text("Course code, such as CSEN704.", 24), pattern: "^[A-Za-z0-9][A-Za-z0-9 ._-]*$" },
    name: text("Full course name.", 160),
    creditHours: { type: "number", minimum: 0, maximum: 30 },
    courseType: choice("core", "elective", "huma"),
    prerequisites: { type: "array", items: recordId, maxItems: 8 },
  }, ["code", "name", "creditHours", "courseType"], args => ["POST", "/catalogue/courses", args], {
    preview: async ({ code, name, creditHours, courseType, prerequisites = [] }, call) => {
      const courses = await call(["GET", "/catalogue/courses"]);
      if (courses.some(course => course.code === code.trim().toUpperCase())) throw new Error("This course code already exists.");
      const required = prerequisites.map(id => courses.find(course => course._id === id)?.code);
      if (required.some(code => !code) || new Set(required).size !== required.length) {
        throw new Error("Choose different prerequisites from the course catalogue.");
      }
      return { Course: `${code.trim().toUpperCase()} · ${name.trim()}`, "Credit hours": creditHours,
        Category: courseType === "huma" ? "Humanities" : courseType, Prerequisites: required.length ? required : "None", Visibility: "Active" };
    },
  }),
  mark_notification_read: write("Mark a specific notification in my inbox as read. Identify it by its live ID.", "notifications", null,
    { id: recordId }, ["id"], ({ id }) => ["PATCH", `/notifications/${id}/read`], {
      private: true,
      preview: async ({ id }, call) => {
        const inbox = await call(["GET", "/notifications"]);
        const item = inbox.notifications?.find(item => String(item._id ?? item.id) === id);
        if (!item) throw new Error("This notification was not found in your inbox.");
        return { Notification: item.title };
      },
    }),
  submit_slot_change: write("Submit a slot change request using IDs from my_slot_changes.", "slot-changes", ["advisingStudent"],
    { courseId: id("Course ID."), slotId: id("Assigned slot or slot-group ID."), preferenceNote: note }, ["courseId", "slotId"],
    args => ["POST", "/slot-changes", args], {
      preview: async ({ courseId, slotId, preferenceNote }, call) => {
        const data = await call(["GET", "/slot-changes/me"]);
        const slot = data.slots?.find(slot => slot && String(slot.courseId) === courseId && [slot.slotId, ...(slot.slotIds || [])].includes(slotId));
        if (!slot) throw new Error("The selected slot was not found in your current schedule.");
        return { Course: slot.courseCode, Slot: [slot.type, slot.groupNumber, slot.day, slot.startTime, slot.room].filter(Boolean).join(" "), "Preference note": preferenceNote };
      },
    }),
  withdraw_slot_change: write("Withdraw a slot change request I own using its exact ID.", "slot-changes", ["advisingStudent"],
    { id: recordId }, ["id"], ({ id }) => ["POST", `/slot-changes/${id}/withdraw`], {
      preview: async ({ id }, call) => {
        const { requests } = await call(["GET", "/slot-changes/me"]);
        const request = requests?.find(request => request._id === id && request.status === "pending");
        if (!request) throw new Error("This pending request was not found in your slot changes.");
        return { Course: request.course?.code, Component: request.componentType, "Preference note": request.preferenceNote };
      },
    }),
  decide_slot_change: write("Decide an accessible slot change. Read the request before proposing a decision.", "slot-changes", advising,
    { id: recordId, decision, replacementSlotId: id("Replacement slot group ID required for approval."), responseNote: note }, ["id", "decision"],
    ({ id, ...args }) => ["POST", `/slot-changes/${id}/decision`, args], {
      preview: async ({ id, decision, replacementSlotId, responseNote }, call) => {
        const { request, alternatives } = await call(["GET", `/slot-changes/${id}`]);
        const slot = alternatives?.find(slot => slot.slotId === replacementSlotId || slot.slotIds?.includes(replacementSlotId));
        if (request.status !== "pending") throw new Error("This request has already been decided.");
        if (decision === "approved" && !slot) throw new Error("Choose an available replacement group for approval.");
        return { Student: request.student?.user?.fullName ?? request.student?.studentId, Course: request.course?.code,
          Component: request.componentType, Decision: decision,
          ...(decision === "approved" ? { "Replacement group": slot.groupNumber } : {}), "Response note": responseNote };
      },
    }),
  request_extra_hours: write("Request extra credit hours for selected courses for a student I can advise.", "extra-hours", advising,
    { studentId, termId, courseIds: { type: "array", items: id("Course ID from the Portal."), maxItems: 12 } }, ["studentId", "termId", "courseIds"],
    args => ["POST", "/extra-hours", args], {
      preview: async ({ studentId, termId, courseIds }, call) => {
        const [student, term, courses] = await Promise.all([
          call(["GET", `/advisor/students/${studentId}`]),
          call(["GET", `/academic-terms/academicTerm/${termId}`]),
          call(["GET", "/catalogue/courses"]),
        ]);
        const codes = courseIds.map(id => courses.find(course => course._id === id)?.code);
        if (codes.some(code => !code) || new Set(codes).size !== codes.length) throw new Error("Choose distinct courses from the catalogue.");
        return { Student: student.profile?.user?.fullName ?? student.profile?.studentId, Term: term.code, Courses: codes };
      },
    }),
  decide_extra_hours: write("Approve or reject an extra credit hours request as coordinator.", "extra-hours", ["coordinator"],
    { id: recordId, decision, responseNote: note }, ["id", "decision", "responseNote"], ({ id, ...args }) => ["POST", `/extra-hours/${id}/decision`, args], {
      preview: async ({ id, decision, responseNote }, call) => {
        const request = await call(["GET", `/extra-hours/${id}`]);
        if (request.decisionStatus !== "pending") throw new Error("This request has already been decided.");
        return { Request: id, Student: request.student?.studentId, Term: request.term?.code,
          Courses: request.courses?.map(row => row.course?.code).filter(Boolean), Decision: decision, "Response note": responseNote };
      },
    }),
  decide_course_removal: write("Decide a mandatory course removal request after reviewing its details.", "mandatory-removals", ["coordinator", "administrator"],
    { id: recordId, decision, responseNote: note }, ["id", "decision", "responseNote"], ({ id, ...args }) => ["PATCH", `/mandatory-removals/${id}/decision`, args], {
      preview: async ({ id, decision, responseNote }, call) => {
        const request = await call(["GET", `/mandatory-removals/${id}`]);
        if (request.status !== "pending") throw new Error("This request has already been decided.");
        return { Student: request.student?.user?.fullName ?? request.student?.studentId, Course: request.course?.code,
          Term: request.term?.code, Decision: decision, "Response note": responseNote };
      },
    }),
  request_swap: write("Create an open whole-schedule swap with selected eligible destination groups.", "schedule-swap", ["normalStudent"],
    { desiredGroups: { type: "array", items: text("Exact eligible destination group."), maxItems: 20 } }, ["desiredGroups"],
    args => ["POST", "/swaps/requests", args], {
      preview: async ({ desiredGroups }, call) => {
        const data = await call(["GET", "/swaps/eligible-groups"]);
        if (!data.term?.swapDeadline || Date.parse(data.term.swapDeadline) <= Date.now()) {
          throw new Error("The whole-schedule swap deadline has passed.");
        }
        const groups = [...new Set(desiredGroups.map(group => group.trim()))];
        if (groups.some(group => !data.eligibleGroups?.some(candidate => candidate.studyGroup === group))) {
          throw new Error("Choose destinations from your current eligible groups.");
        }
        return { Term: data.term.code, "Current group": data.currentGroup?.studyGroup, "Requested groups": groups,
          Deadline: data.term.swapDeadline };
      },
    }),
  withdraw_swap: write("Withdraw a schedule swap request I own.", "schedule-swap", ["normalStudent"], { id: recordId }, ["id"],
    ({ id }) => ["POST", `/swaps/requests/${id}/withdraw`], {
      preview: async ({ id }, call) => {
        const { requests } = await call(["GET", "/swaps/requests/me"]);
        const request = requests?.find(request => request._id === id && request.status === "open" && request.role === "requester");
        if (!request) throw new Error("This open request was not found in your swaps.");
        return { Term: request.term?.code, "Current group": request.currentGroup, "Requested groups": request.desiredGroups };
      },
    }),
  complete_swap: write("Accept a matching anonymous schedule swap. Both students' schedules will change.", "schedule-swap", ["normalStudent"],
    { id: recordId }, ["id"], ({ id }) => ["POST", `/swaps/requests/${id}/complete`], {
      preview: async ({ id }, call) => {
        const { requests } = await call(["GET", "/swaps/requests/open"]);
        const request = requests?.find(request => String(request._id ?? request.id) === id);
        if (!request) throw new Error("This swap is no longer available in your matching requests.");
        return { "Destination group": request.currentGroup };
      },
    }),
  sync_calendar: write("Sync my schedule to my connected Google Calendar.", "calendar-sync", students, {}, [], () => ["POST", "/calendar/sync"]),
  reserve_space: write("Prepare a campus reservation when the user asks to book. Use the available space ID, Cairo date, and startsCairo from reservation_availability.", "space-reservations",
    null, { space: text("Exact space ID."), date: cairoDate, startsCairo: { type: "string", pattern: "^[0-9]{2}:[0-9]{2}$" } },
    ["space", "date", "startsCairo"], async (args, _user, call) => {
      const startsAt = args.startsAt ?? (await availableReservation(args, call)).slot.startsAt;
      return ["POST", "/space-reservations", { space: args.space, startsAt }];
    }, {
      preview: async (args, call) => {
        const { name, slot } = await availableReservation(args, call);
        return { Space: name, Starts: slot.startsAt, Ends: slot.endsAt };
      },
      result: data => data.reservation,
      undo: data => data.reservation?.id && [ "DELETE", `/space-reservations/${encodeURIComponent(data.reservation.id)}` ],
    }),
  cancel_reservation: write("Cancel a campus reservation I own.", "space-reservations", null,
    { id: recordId }, ["id"], ({ id }) => ["DELETE", `/space-reservations/${id}`], {
      result: data => data.reservation,
      preview: async ({ id }, call) => {
        const mine = await call(["GET", "/space-reservations/mine"]);
        const reservation = mine.reservations?.find(reservation => reservation.id === id);
        if (!reservation) throw new Error("This reservation was not found in your bookings.");
        return { Space: reservation.space?.name ?? reservation.space, Starts: reservation.startsAt, Ends: reservation.endsAt };
      },
    }),
};

export function toolsFor(role) {
  return Object.fromEntries(Object.entries(tools).filter(([, tool]) => !tool.roles || tool.roles.includes(role)));
}

function validValue(schema, value) {
  if (schema.type === "number") return Number.isFinite(value) && value >= schema.minimum && value <= schema.maximum;
  if (schema.type === "array") return Array.isArray(value) && value.length > 0 && value.length <= schema.maxItems
    && value.every(item => validValue(schema.items, item));
  return typeof value === "string" && value.trim().length > 0 && value.length <= (schema.maxLength || 200)
    && (!schema.enum || schema.enum.includes(value)) && (!schema.pattern || new RegExp(schema.pattern).test(value));
}

export function parseToolArgs(tool, input) {
  const args = JSON.parse(input || "{}");
  if (!args || typeof args !== "object" || Array.isArray(args)
      || tool.required.some(key => !Object.hasOwn(args, key))
      || Object.entries(args).some(([key, value]) => !Object.hasOwn(tool.properties, key) || !validValue(tool.properties[key], value))) {
    throw new Error("Check the tool parameters and use exact identifiers returned by Portal.");
  }
  return Object.fromEntries(Object.keys(tool.properties).filter(key => Object.hasOwn(args, key)).map(key => [key, args[key]]));
}

export function toolSchemas(catalogue) {
  return Object.entries(catalogue).map(([name, tool]) => ({
    type: "function",
    function: {
      name,
      description: tool.description,
      parameters: { type: "object", properties: tool.properties, required: tool.required, additionalProperties: false },
    },
  }));
}

// Limit the data and individual fields sent to the model; links and previews are built separately.
export function summarizeToolData(data) {
  let budget = 9_000;
  function visit(value, depth = 0) {
    if (budget < 160 || depth > 9) return undefined;
    if (typeof value === "string") {
      const clipped = value.slice(0, 1000);
      budget -= JSON.stringify(clipped).length + 1;
      return clipped;
    }
    if (Array.isArray(value)) {
      const items = [];
      for (const item of value.slice(0, 32)) {
        const next = visit(item, depth + 1);
        if (next === undefined) break;
        items.push(next);
      }
      return items;
    }
    if (value && typeof value === "object") {
      const fields = [];
      const entries = Object.entries(value);
      // Keep stable identifiers accessible even when a nested record is large.
      entries.sort(([a], [b]) => Number(/(^|_)id$|Id$/.test(b)) - Number(/(^|_)id$|Id$/.test(a)));
      for (const [key, field] of entries) {
        if (/password|token|secret|authversion|checkouturl/i.test(key)) continue;
        budget -= JSON.stringify(key).length + 4;
        const next = visit(field, depth + 1);
        if (next === undefined) break;
        fields.push([key, next]);
      }
      return Object.fromEntries(fields);
    }
    budget -= 24;
    return value;
  }
  return visit(data);
}

export function pageLink(page, args = {}) {
  if (page === "campus-map") return `/campus-map?${new URLSearchParams(args.place ? { place: args.place } : { q: args.search })}`;
  if (page === "space-reservations") return args.space ? `/space-reservations?${new URLSearchParams({ space: args.space })}` : "/space-reservations";
  const params = new URLSearchParams({ page });
  if (args.termId || args.term) params.set("term", args.termId || args.term);
  if (args.studentId) params.set("student", args.studentId);
  return `/portal-studio/index.html?${params}`;
}
