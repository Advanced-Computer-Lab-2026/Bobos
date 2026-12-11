import mongoose from "mongoose";

const { ObjectId, Mixed } = mongoose.Schema.Types;
const conversationSchema = new mongoose.Schema({
  owner: { type: ObjectId, required: true },
  role: { type: String, required: true },
  title: { type: String, default: "New conversation" },
  mode: { type: String, enum: ["confirm", "private"], default: "confirm" },
  messages: [{
    _id: false,
    role: { type: String, enum: ["user", "assistant"], required: true },
    content: String,
    at: Date,
    status: String,
    receipts: [Mixed],
  }],
  portalResults: [{ _id: false, at: Date, result: Mixed }],
  activeTurn: { type: String, default: null },
  activeUntil: { type: Date, default: null },
}, { timestamps: true });
conversationSchema.index({ owner: 1, role: 1, updatedAt: -1 });

const actionSchema = new mongoose.Schema({
  owner: { type: ObjectId, required: true },
  role: { type: String, required: true },
  conversation: { type: ObjectId, required: true },
  turn: { type: String, required: true },
  tool: { type: String, required: true },
  args: { type: Mixed, required: true },
  signature: { type: String, required: true },
  preview: Mixed,
  link: String,
  result: String,
  record: Mixed,
  undoRequest: [String],
  status: {
    type: String,
    enum: ["pending", "executing", "done", "cancelled", "failed", "undoing", "undone", "uncertain"],
    default: "pending",
  },
}, { timestamps: true });
actionSchema.index({ conversation: 1, turn: 1, signature: 1 }, { unique: true });
actionSchema.index({ owner: 1, role: 1, conversation: 1, updatedAt: -1 });

export const AdaConversation = mongoose.model("AdaConversation", conversationSchema);
export const AdaAction = mongoose.model("AdaAction", actionSchema);
