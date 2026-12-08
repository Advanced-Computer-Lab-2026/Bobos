import mongoose from "mongoose";
import { AcademicTerm, CourseOffering } from "../models/catalogue.js";
import { StudentSchedule, ScheduleTemplate } from "../models/academics.js";
import { StudentProfile, User } from "../models/identity.js";
import { WholeScheduleSwapRequest } from "../models/requests.js";
import { Notification } from "../models/communications.js";
import { inAppNotification } from "./in-app-notifications.js";
import { planSmartSwaps } from "./smart-swap-planner.js";
import { findFirstClash } from "../../../../server/src/utils/timetable.js";

const id = value => String(value?._id || value);
const signature = values => JSON.stringify([...values].map(String).sort());
const slotSignature = courses => signature(courses.flatMap(c => c.slots.map(s =>
  JSON.stringify([id(c.course), id(s.courseOffering || c.courseOffering), id(s.slotGroupId), s.componentType]))));

export async function matchSmartSwaps(termId, resolveSchedules, existingSession) {
  const run = async session => {
    // Serializes matchers and concurrent submissions for this term. MongoDB
    // retries conflicting transactions against a fresh snapshot.
    const term = await AcademicTerm.findOneAndUpdate(
      { _id: termId, wholeScheduleSwapDeadline: { $gt: new Date() } },
      { $inc: { __v: 1 } }, { session, returnDocument: "after", timestamps: false },
    ).lean();
    if (!term) {
      await WholeScheduleSwapRequest.updateMany(
        { term: termId, smartSwitch: true, status: "open" },
        { $set: { status: "expired" } }, { session },
      );
      return 0;
    }
    await WholeScheduleSwapRequest.updateMany(
      { term: termId, status: "open", expiresAt: { $lte: new Date() } },
      { $set: { status: "expired" } }, { session },
    );
    const requests = await WholeScheduleSwapRequest.find({
      term: termId, status: "open", smartSwitch: true, expiresAt: { $gt: new Date() },
    }).sort({ createdAt: 1, _id: 1 }).session(session).lean();
    if (requests.length < 2) return 0;
    const queuedStudentIds = requests.map(request => request.student);
    const previousSwaps = await WholeScheduleSwapRequest.find({
      term: termId, status: "completed",
      $or: [{ student: { $in: queuedStudentIds } }, { completedWith: { $in: queuedStudentIds } }],
    }).select("student completedWith").session(session).lean();
    const repeatStudents = new Set(previousSwaps.flatMap(request => [request.student, request.completedWith]).filter(Boolean).map(id));
    // Stable sort keeps creation order within each priority tier.
    requests.sort((left, right) => Number(repeatStudents.has(id(left.student))) - Number(repeatStudents.has(id(right.student))));
    const schedules = await StudentSchedule.find({
      _id: { $in: requests.map(r => r.currentSchedule) }, term: termId,
      scheduleType: "normal", status: "processed", seatsReserved: true,
    }).session(session).lean();
    const templates = await ScheduleTemplate.find({
      _id: { $in: schedules.map(s => s.template) }, term: termId, isPublished: true,
    }).session(session).lean();
    const students = await StudentProfile.find({ _id: { $in: requests.map(r => r.student) }, studentType: "normal", enrollmentStatus: "active" }).session(session).lean();
    const users = await User.find({ _id: { $in: students.map(s => s.user) }, role: "normalStudent", isActive: true }).session(session).lean();
    const activeUsers = new Set(users.map(id));
    const bySchedule = new Map(schedules.map(s => [id(s), s]));
    const byTemplate = new Map(templates.map(t => [id(t), t]));
    const byStudent = new Map(students.map(s => [id(s), s]));
    const resolved = await resolveSchedules(schedules, session);
    const offerings = await CourseOffering.find({
      _id: { $in: schedules.flatMap(s => s.courses.flatMap(c => [c.courseOffering, ...c.slots.map(slot => slot.courseOffering)]).filter(Boolean)) },
      term: termId, isPublished: true,
    }).session(session).lean();
    const byOffering = new Map(offerings.map(o => [id(o), o]));
    const candidates = [];
    for (const request of requests) {
      const schedule = bySchedule.get(id(request.currentSchedule));
      const template = byTemplate.get(id(schedule?.template));
      const student = byStudent.get(id(request.student));
      const view = resolved.get(id(schedule));
      if (!schedule || !template || !student || !activeUsers.has(id(student.user)) ||
          id(schedule.student) !== id(student) || template.studyGroup !== request.currentGroup ||
          template.major !== student.major || template.semester !== student.currentSemester ||
          view?.error || !view?.entries.length || view.entries.some(e => !e.slots.length) ||
          findFirstClash(view.entries.flatMap(e => e.slots)) ||
          slotSignature(schedule.courses) !== slotSignature(template.courses) ||
          schedule.courses.some(c => c.slots.some(slot => {
            const offering = byOffering.get(id(slot.courseOffering || c.courseOffering));
            return !offering || id(offering.course) !== id(c.course) || !offering.eligibleGroups.some(g =>
              g.major === student.major && (g.semester == null || g.semester === student.currentSemester) &&
              (!g.studyGroup || g.studyGroup === request.currentGroup));
          })) ||
          signature(view.entries.map(e => e.courseCode)) !== signature(request.courseCodesSnapshot) ||
          new Set(schedule.courses.map(c => id(c.course))).size !== schedule.courses.length) continue;
      candidates.push({ ...request, schedule, template, cohort: JSON.stringify([
        student.major, student.currentSemester, signature(schedule.courses.map(c => id(c.course))),
        signature(view.entries.map(e => e.courseCode)),
      ]) });
    }
    const cycles = planSmartSwaps(candidates);
    const scheduleUpdates = [], profileUpdates = [], requestUpdates = [], notifications = [];
    const now = new Date();
    for (const cycle of cycles) {
      for (let index = 0; index < cycle.length; index++) {
        const own = cycle[index], incoming = cycle[(index + 1) % cycle.length];
        const incomingCourses = new Map(incoming.schedule.courses.map(c => [id(c.course), c]));
        const courses = own.schedule.courses.map(course => {
          const source = incomingCourses.get(id(course.course));
          return { ...course, courseOffering: source.courseOffering, slots: source.slots };
        });
        scheduleUpdates.push({ updateOne: {
          filter: { _id: own.schedule._id, version: own.schedule.version, status: "processed", seatsReserved: true },
          update: { $set: { template: incoming.template._id, courses }, $inc: { version: 1 } },
        } });
        if (term.isActive) profileUpdates.push({ updateOne: {
          filter: { _id: own.student }, update: { $set: { studyGroup: incoming.currentGroup } },
        } });
        requestUpdates.push({ updateOne: {
          filter: { _id: own._id, status: "open", expiresAt: { $gt: now } },
          update: { $set: { status: "completed", completedFromGroup: incoming.currentGroup,
            chainLength: cycle.length, completedAt: now } },
        } });
        notifications.push(inAppNotification(byStudent.get(id(own.student)).user, {
          type: "scheduleSwapCompleted", title: "Smart switch completed",
          message: `You moved from Group ${own.currentGroup} to Group ${incoming.currentGroup} through a ${cycle.length}-student chain. Open My schedule to see your timetable.`,
          relatedModel: "WholeScheduleSwapRequest", relatedId: own._id,
        }, now));
      }
    }
    if (!scheduleUpdates.length) return 0;
    // Batch writes keep long chains inside the transaction lifetime. These calls
    // stay sequential because MongoDB sessions do not support parallel writes.
    const updated = await StudentSchedule.bulkWrite(scheduleUpdates, { session });
    if (updated.modifiedCount !== scheduleUpdates.length) throw new Error("A smart-switch schedule changed during matching.");
    if (profileUpdates.length) await StudentProfile.bulkWrite(profileUpdates, { session });
    const closed = await WholeScheduleSwapRequest.bulkWrite(requestUpdates, { session });
    if (closed.modifiedCount !== requestUpdates.length) throw new Error("A smart-switch request changed during matching.");
    await Notification.insertMany(notifications, { session });
    const finishedAt = new Date();
    if (term.wholeScheduleSwapDeadline <= finishedAt || cycles.some(c => c.some(r => r.expiresAt <= finishedAt))) {
      throw new Error("The smart-switch deadline passed during matching.");
    }
    return scheduleUpdates.length;
  };
  return existingSession ? run(existingSession) : mongoose.connection.transaction(run);
}
