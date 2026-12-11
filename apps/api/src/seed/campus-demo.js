import { AcademicTerm, Course, CourseOffering } from '../models/catalogue.js';
import { StudentSchedule } from '../models/academics.js';
import { StudentProfile, User } from '../models/identity.js';

// Synthetic classroom assignments at mapped buildings, not surveyed classroom doors.
export const tutorialDemoRooms = ['B1.101', 'B2.101', 'B3.101', 'B4.101', 'B5.101', 'C1.101', 'C2.101', 'C3.101', 'C4.101', 'D1.101'];

export async function createCampusDemo({ passwordHash = 'test-only', now = new Date() } = {}) {
  if (await User.exists({})) throw new Error('Campus demo requires an empty disposable database.');
  const day = offset => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Africa/Cairo' }).format(new Date(+now + offset * 86400000));
  const date = day(1);
  const weekday = new Intl.DateTimeFormat('en-GB', { weekday: 'long', timeZone: 'UTC' }).format(new Date(date));
  const term = await AcademicTerm.create({ code: 'CAMPUS-DEMO', academicYear: '2026/2027', season: 'winter', isActive: true,
    termStart: day(-7), termEnd: day(30), teachingStart: day(-7), teachingEnd: day(30),
    registrationStart: day(-14), registrationEnd: day(-8), advisingDeadline: day(14), wholeScheduleSwapDeadline: day(14) });
  const [coordinator, ta] = await User.create([
    { role: 'coordinator', email: 'campus.coordinator@guc.edu.eg', fullName: 'Campus Demo Coordinator', passwordHash },
    { role: 'teachingAssistant', email: 'campus.ta@guc.edu.eg', fullName: 'Campus Demo TA', passwordHash },
  ]);
  const course = await Course.create({ code: 'CSEN501', name: 'Database I', creditHours: 6, courseType: 'core', facultyMajors: ['CS'] });
  const offering = await CourseOffering.create({ course: course._id, term: term._id, isPublished: true,
    instructors: [{ fullName: 'Demo Instructor' }], eligibleGroups: [{ major: 'CS', semester: 5 }],
    slots: tutorialDemoRooms.map((room, i) => ({ componentType: 'tutorial', groupNumber: String(i + 1), day: weekday,
      startMinute: 630, endMinute: 720, room, capacity: 25, assignedStudentCount: 1 })) });
  const students = [];
  for (const [index, room] of tutorialDemoRooms.entries()) {
    const user = await User.create({ role: 'normalStudent', email: `map${index + 1}@student.guc.edu.eg`, fullName: `Map Demo ${index + 1}`, passwordHash });
    const profile = await StudentProfile.create({ user: user._id, studentId: `99-${81001 + index}`, studentType: 'normal',
      major: 'CS', currentSemester: 5, gpa: 2, academicStanding: 'goodAcademicStanding' });
    await StudentSchedule.create({ student: profile._id, term: term._id, scheduleType: 'normal', status: 'processed', seatsReserved: true,
      createdBy: coordinator._id, processedBy: coordinator._id, processedAt: now,
      courses: [{ course: course._id, courseOffering: offering._id, creditHoursSnapshot: 6,
        slots: [{ componentType: 'tutorial', courseOffering: offering._id, slotGroupId: offering.slots[index]._id }] }] });
    students.push({ user, profile, room });
  }
  return { term, offering, students, coordinator, ta, date };
}
