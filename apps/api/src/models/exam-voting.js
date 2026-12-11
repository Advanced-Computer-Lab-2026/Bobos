import { ref, registerModel, withTimestamps } from "./shared.js";

const pollSchema = withTimestamps({
  offering: ref("CourseOffering", { required: true }),
  term: ref("AcademicTerm", { required: true }),
  courseCode: { type: String, required: true },
  courseName: { type: String, required: true },
  termCode: { type: String, required: true },
  kind: { type: String, enum: ["midterm", "final"], required: true },
  closesOn: { type: String, required: true },
  options: [{ _id: false, date: String, votes: Number }],
  state: { type: String, enum: ["open", "published", "cancelled"], default: "open" },
  // A cancelled poll can be replaced. A published result stays on record.
  current: { type: Boolean, default: true },
  resultDate: String,
  cancellationReason: String,
  createdBy: ref("User", { required: true }),
  resolvedBy: ref("User"),
  resolvedAt: Date,
});
pollSchema.index({ offering: 1, kind: 1 }, {
  unique: true,
  partialFilterExpression: { current: true },
});
pollSchema.index({ offering: 1, createdAt: -1 });

const ballotSchema = withTimestamps({
  poll: ref("ExamDatePoll", { required: true }),
  student: ref("StudentProfile", { required: true }),
  date: { type: String, required: true },
});
ballotSchema.index({ poll: 1, student: 1 }, { unique: true });
ballotSchema.index({ student: 1, poll: 1 });

export const ExamDatePoll = registerModel("ExamDatePoll", pollSchema);
export const ExamDateBallot = registerModel("ExamDateBallot", ballotSchema);
