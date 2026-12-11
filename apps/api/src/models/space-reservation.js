import { ref, registerModel, Schema, withTimestamps } from "./shared.js";

const spaceSchema = new Schema({
  id: { type: String, required: true },
  name: { type: String, required: true },
  type: { type: String, enum: ["court", "study", "tutorial", "lecture"], required: true },
  location: { type: String, required: true },
}, { _id: false, id: false });

const schema = withTimestamps({
  owner: ref("User", { required: true }),
  space: { type: spaceSchema, required: true },
  startsAt: { type: Date, required: true },
  endsAt: { type: Date, required: true },
  status: { type: String, enum: ["confirmed", "cancelled"], default: "confirmed", required: true },
  cancelledAt: Date,
});

const activeOnly = { unique: true, partialFilterExpression: { status: "confirmed" } };
schema.index({ "space.id": 1, startsAt: 1 }, activeOnly);
schema.index({ owner: 1, startsAt: 1 }, activeOnly);
schema.index({ owner: 1, startsAt: -1 });

export const SpaceReservation = registerModel("SpaceReservation", schema);
