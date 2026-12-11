import { DAYS_OF_WEEK, ref, registerModel, withTimestamps } from "./shared.js";

// Space booking: a student reserves one hour of a campus room or court.
// Slots are counted from the space's opening minute in whole `slotMinutes` steps,
// so a booking is always exactly one slot and two bookings can never share one.
const spaceSchema = withTimestamps({
  name: { type: String, required: true, trim: true, unique: true },
  slug: { type: String, unique: true, sparse: true },
  teachingOnly: { type: Boolean, default: false },
  kind: { type: String, required: true, enum: ["room", "court"] },
  building: { type: String, required: true, trim: true },
  floor: { type: String, trim: true },
  capacity: { type: Number, min: 1 },
  features: { type: [String], default: [] },
  openMinute: { type: Number, required: true, min: 0, max: 1439 },
  closeMinute: { type: Number, required: true, min: 1, max: 1440 },
  slotMinutes: { type: Number, required: true, default: 60, min: 15, max: 240 },
  openDays: { type: [String], required: true, enum: DAYS_OF_WEEK },
  isActive: { type: Boolean, default: true, index: true },
});
spaceSchema.index({ kind: 1, name: 1 });

const bookingSchema = withTimestamps({
  space: ref("StudySpace", { required: true }),
  student: ref("StudentProfile"),
  owner: ref("User"),
  date: { type: String, required: true },
  startMinute: { type: Number, required: true, min: 0, max: 1439 },
  endMinute: { type: Number, required: true, min: 1, max: 1440 },
  status: { type: String, required: true, enum: ["confirmed", "cancelled"], default: "confirmed" },
  reference: { type: String, required: true },
  cancelledAt: Date,
  cancelledBy: ref("User"),
});
// One confirmed booking per space, day and starting slot. A cancelled booking
// keeps its row for the student's history and no longer reserves the slot.
bookingSchema.index(
  { space: 1, date: 1, startMinute: 1 },
  { unique: true, partialFilterExpression: { status: "confirmed" } },
);
bookingSchema.index({ owner: 1, date: 1, startMinute: 1 }, {
  unique: true, partialFilterExpression: { status: "confirmed", owner: { $exists: true } },
});
bookingSchema.index({ student: 1, date: -1 });
bookingSchema.index({ date: 1, status: 1 });

export const StudySpace = registerModel("StudySpace", spaceSchema);
export const SpaceBooking = registerModel("SpaceBooking", bookingSchema);
