import { AcademicTerm, Course, CourseOffering } from "../models/catalogue.js";
import { ScheduleTemplate, StudentSchedule } from "../models/academics.js";
import { StudentProfile, User } from "../models/identity.js";

// Only call against an empty, disposable database (tests and the demo launcher).
export async function createSmartSwapFixture({ groupCount = 4, studentsPerGroup = 1, passwordHash = "test-only-hash" } = {}) {
  const term = await AcademicTerm.create({ code: "SMART-DEMO", academicYear: "2098/2099", season: "winter",
    termStart: "2098-09-01", termEnd: "2099-02-01", teachingStart: "2098-09-05", teachingEnd: "2099-01-20",
    registrationStart: "2098-08-01", registrationEnd: "2098-09-15", advisingDeadline: "2098-09-20",
    wholeScheduleSwapDeadline: new Date(Date.now() + 30 * 86400000), isActive: true });
  const actor = await User.create({ email: "smart.coordinator@guc.edu.eg", fullName: "Smart Demo Coordinator", role: "coordinator", passwordHash });
  const courses = await Course.create([
    { code: "CSEN501", name: "Database I", creditHours: 6, courseType: "core", facultyMajors: ["CS"] },
    { code: "CSEN601", name: "Computer System Architecture", creditHours: 6, courseType: "core", facultyMajors: ["CS"] },
  ]);
  const offerings = [];
  for (let i = 0; i < courses.length; i++) offerings.push(await CourseOffering.create({
    course: courses[i]._id, term: term._id, isPublished: true, eligibleGroups: [{ major: "CS", semester: 5 }],
    instructors: [{ fullName: "Dr. Demo Instructor" }],
    slots: Array.from({ length: groupCount }, (_, index) => ({ componentType: "lecture", groupNumber: String(index + 1),
      day: i ? "Sunday" : "Saturday", startMinute: 510 + (index % 5) * 120, endMinute: 600 + (index % 5) * 120,
      room: `Demo ${index + 1}`, capacity: studentsPerGroup, assignedStudentCount: studentsPerGroup })),
  }));
  const templates = [], participants = [];
  for (let group = 1; group <= groupCount; group++) {
    const template = await ScheduleTemplate.create({ term: term._id, major: "CS", semester: 5, studyGroup: String(group), isPublished: true,
      courses: courses.map((course, i) => ({ course: course._id, courseOffering: offerings[i]._id,
        slots: [{ componentType: "lecture", courseOffering: offerings[i]._id, slotGroupId: offerings[i].slots[group - 1]._id }] })) });
    templates.push(template);
    for (let n = 0; n < studentsPerGroup; n++) {
      const index = participants.length + 1;
      const user = await User.create({ email: `smart${index}@student.guc.edu.eg`, fullName: `Smart Demo Student ${index}`, role: "normalStudent", passwordHash });
      const student = await StudentProfile.create({ user: user._id, studentId: `99-${String(index).padStart(5, "0")}`, studentType: "normal",
        major: "CS", currentSemester: 5, studyGroup: String(group), gpa: 3, academicStanding: "goodAcademicStanding" });
      const schedule = await StudentSchedule.create({ student: student._id, term: term._id, scheduleType: "normal", status: "processed",
        template: template._id, seatsReserved: true, createdBy: actor._id, processedBy: actor._id, processedAt: new Date(),
        courses: template.courses.map(c => ({ ...c.toObject(), creditHoursSnapshot: 6 })) });
      participants.push({ user, student, schedule, group: String(group) });
    }
  }
  return { term, actor, courses, offerings, templates, participants };
}
