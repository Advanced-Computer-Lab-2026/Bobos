import { randomUUID } from "node:crypto";
import express from "express";
import mongoose from "mongoose";
import { rateLimit } from "express-rate-limit";
import { requireAuth } from "../middleware/auth.middleware.js";
import { AdaAction, AdaConversation } from "../models/ada.js";
import { askModel, initialMessages, modelConfig } from "../services/ada-model.js";
import { pageLink, parseToolArgs, summarizeToolData, toolSchemas, toolsFor } from "../services/ada-tools.js";

export const adaRouter = express.Router();
const MAX_TURN_MS = 75_000;
const PROPOSAL_LIFETIME_MS = 10 * 60_000;
const studyRoomHelp = /^(?:where|how) (?:can|do|should) (?:i|we) (?:book|reserve) (?:a |the )?study rooms?(?: on campus| in the portal)?\s*(?:\?|$)(?:\s*(?:answer|reply) in (?:two|2) (?:brief |short )?paragraphs[.!]?)?$/i;
const actionLabels = {
  create_catalogue_course: "Create catalogue course",
  mark_notification_read: "Mark notification as read",
  submit_slot_change: "Submit slot change request",
  withdraw_slot_change: "Withdraw slot change request",
  decide_slot_change: "Decide slot change request",
  request_extra_hours: "Request extra credit hours",
  decide_extra_hours: "Decide extra credit hours request",
  decide_course_removal: "Decide course removal request",
  withdraw_swap: "Withdraw schedule swap request",
  sync_calendar: "Sync Google Calendar",
  request_swap: "Submit schedule swap request",
  complete_swap: "Accept schedule swap",
  reserve_space: "Reserve campus space",
  cancel_reservation: "Cancel campus reservation",
};
const scope = req => ({ owner: req.user._id, role: req.user.role });
const validId = input => typeof input === "string" && /^[a-f\d]{24}$/i.test(input);
const label = name => Object.hasOwn(actionLabels, name) ? actionLabels[name] : name.replaceAll("_", " ").replace(/^./, letter => letter.toUpperCase());
const failure = (res, status, message) => res.status(status).json({ message });
const authorizedTurnLimit = rateLimit({
  windowMs: 60_000, limit: 12, keyGenerator: req => String(req.user._id),
  handler: (_req, res) => failure(res, 429, "Too many Ada requests. Try again in a minute."),
});

function viewAction(action) {
  const stale = Date.now() - +new Date(action.updatedAt) > 30_000;
  const expiresAt = new Date(+new Date(action.createdAt) + PROPOSAL_LIFETIME_MS);
  const status = action.status === "pending" && Date.now() >= +expiresAt ? "expired"
    : stale && ["executing", "undoing"].includes(action.status) ? "uncertain" : action.status;
  return {
    id: String(action._id), tool: action.tool, label: label(action.tool),
    preview: action.preview, link: action.link, status, result: action.result, record: action.record,
    ...(status === "pending" ? { expiresAt } : {}),
    canUndo: status === "done" && Boolean(action.undoRequest?.length),
  };
}

function pageContext(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { page: "ada" };
  return Object.fromEntries(["page", "term", "student", "place", "space", "course", "date"].flatMap(key => (
    typeof value[key] === "string" && /^[a-z\d_. -]{1,100}$/i.test(value[key]) ? [[key, value[key]]] : []
  )));
}

// Loop back to the actual API listener so all calls traverse the existing Portal auth,
// authorization and validation middleware. Neither model nor client can supply a URL.
function portalCaller(req, signal) {
  const server = `http://127.0.0.1:${req.socket.localPort}/api`;
  return async ([method, path, body]) => {
    const response = await fetch(server + path, {
      method, redirect: "error", signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(12_000)]) : AbortSignal.timeout(12_000),
      headers: { Authorization: req.get("authorization"), "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await response.json();
    if (!response.ok || data.success === false) {
      const error = new Error(response.status >= 500 ? "Portal could not complete the request." : data.message || "Portal declined the request.");
      error.status = response.status;
      throw error;
    }
    return data;
  };
}

async function executeAction(action, req, undo = false) {
  const tool = toolsFor(req.user.role)[action.tool];
  if (!tool?.write) throw new Error("This action is unavailable for your role.");
  const call = portalCaller(req);
  const status = undo ? "undone" : "done";
  try {
    const data = await call(undo ? action.undoRequest : await tool.request(action.args, req.user, call));
    const undoRequest = !undo && tool.undo?.(data);
    const record = tool.result?.(data) ?? data.request;
    const recordId = record?.id ?? record?._id ?? data._id;
    return await AdaAction.findByIdAndUpdate(action.id, {
      status, result: typeof data.message === "string" ? data.message : undo ? "Change undone." : "Portal completed the action.",
      ...(undoRequest ? { undoRequest } : {}),
      ...(recordId ? { record: { id: String(recordId), status: record?.status ?? data.status } } : {}),
    }, { returnDocument: "after" });
  } catch (error) {
    const known = error.status && error.status < 500;
    return AdaAction.findByIdAndUpdate(action.id, {
      status: known ? (undo ? "done" : "failed") : "uncertain",
      result: known ? error.message : "Portal could not verify the result. Check the underlying record before retrying.",
    }, { returnDocument: "after" });
  }
}

async function useTool(call, catalogue, req, conversation, turn, signal) {
  const name = call.function?.name;
  const tool = Object.hasOwn(catalogue, name) && catalogue[name];
  if (!tool) throw new Error("This tool is unavailable for your role.");
  const args = parseToolArgs(tool, call.function.arguments);
  const link = pageLink(tool.page, args);
  const portal = portalCaller(req, signal);
  if (!tool.write) {
    const data = tool.local ? await tool.local(args) : await portal(await tool.request(args, req.user, portal));
    const filtered = tool.filter ? tool.filter(data, args, req.user) : data;
    const matchedPlace = filtered.matches?.length === 1 && filtered.matches[0].id;
    return { outcome: "read", label: label(name), link: matchedPlace ? pageLink(tool.page, { place: matchedPlace }) : link,
      data: summarizeToolData(filtered) };
  }

  const signature = JSON.stringify([name, args]);
  const key = { conversation: conversation._id, turn, signature };
  const saved = await AdaAction.findOne({
    ...scope(req), conversation: conversation._id, signature,
    $or: [{ turn }, { status: "pending", createdAt: { $gt: new Date(Date.now() - PROPOSAL_LIFETIME_MS) } }],
  });
  if (saved) return { outcome: saved.status, label: label(name), link, action: viewAction(saved) };
  const detail = tool.preview ? await tool.preview(args, portal) : {};
  signal.throwIfAborted();
  const fields = Object.fromEntries(Object.entries(tool.preview ? detail : args).filter(([, value]) => value !== undefined));
  const automatic = tool.private && conversation.mode === "private";
  const action = await AdaAction.create({
    ...scope(req), ...key, tool: name, args, preview: fields, link,
    status: automatic ? "executing" : "pending",
  });
  const resolved = automatic ? await executeAction(action, req) : action;
  return { outcome: resolved.status, label: label(name), link, action: viewAction(resolved) };
}

adaRouter.use(requireAuth, (_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});

adaRouter.get("/conversations", async (req, res) => {
  const conversations = await AdaConversation.find(scope(req)).sort({ updatedAt: -1 }).limit(60)
    .select("title mode updatedAt").lean();
  res.json({ available: Boolean(modelConfig()), conversations });
});

adaRouter.post("/conversations", async (req, res) => {
  const conversation = await AdaConversation.create(scope(req));
  res.status(201).json({ _id: conversation.id, title: conversation.title, mode: conversation.mode });
});

adaRouter.get("/conversations/:id", async (req, res) => {
  if (!validId(req.params.id)) return failure(res, 404, "Conversation not found.");
  const conversation = await AdaConversation.findOne({ ...scope(req), _id: req.params.id }).lean();
  if (!conversation) return failure(res, 404, "Conversation not found.");
  const actions = await AdaAction.find({ ...scope(req), conversation: conversation._id }).sort({ updatedAt: -1 }).limit(100).lean();
  const busy = Date.now() < +new Date(conversation.activeUntil);
  res.json({
    title: conversation.title, mode: conversation.mode, messages: conversation.messages,
    actions: actions.map(viewAction), busy, interrupted: Boolean(conversation.activeTurn && !busy),
  });
});

adaRouter.patch("/conversations/:id", async (req, res) => {
  if (!validId(req.params.id)) return failure(res, 404, "Conversation not found.");
  if (!["confirm", "private"].includes(req.body?.mode)) return failure(res, 400, "Choose a permission mode.");
  const conversation = await AdaConversation.findOneAndUpdate(
    { ...scope(req), _id: req.params.id }, { mode: req.body.mode }, { returnDocument: "after" },
  );
  if (!conversation) return failure(res, 404, "Conversation not found.");
  res.json({ mode: conversation.mode });
});

adaRouter.post("/conversations/:id/turns", authorizedTurnLimit, async (req, res) => {
  const id = req.params.id;
  if (!validId(id)) return failure(res, 404, "Conversation not found.");
  const message = typeof req.body?.message === "string" ? req.body.message.trim() : "";
  if (!message || message.length > 4000) return failure(res, 400, "Enter a message of 1 to 4,000 characters.");
  const config = modelConfig();
  if (!config) return failure(res, 503, "Ada is offline. A model provider has not been configured.");
  const owner = { ...scope(req), _id: id };
  const turn = randomUUID();
  const now = new Date();
  const conversation = await AdaConversation.findOneAndUpdate({
    ...owner, $or: [{ activeUntil: null }, { activeUntil: { $lte: now } }],
  }, {
    $set: { activeTurn: turn, activeUntil: new Date(+now + MAX_TURN_MS + 20_000) },
    $push: { messages: { $each: [{ role: "user", content: message, at: now }], $slice: -120 } },
  }, { returnDocument: "after" });
  if (!conversation) {
    if (!await AdaConversation.exists(owner)) return failure(res, 404, "Conversation not found.");
    return failure(res, 409, "Ada is still working on this conversation.");
  }

  res.set({ "Content-Type": "application/x-ndjson; charset=utf-8", "X-Accel-Buffering": "no" });
  res.flushHeaders();
  const send = data => { if (!res.destroyed && !res.writableEnded) res.write(JSON.stringify(data) + "\n"); };
  const catalogue = toolsFor(req.user.role);
  const schemas = toolSchemas(catalogue);
  const receipts = [];
  let content = "";
  let status = "done";
  let roundText = false;
  const recent = [];
  const needsConfirmation = () => receipts.some(receipt => receipt.outcome === "pending");
  const connection = new AbortController();
  const signal = AbortSignal.any([connection.signal, AbortSignal.timeout(MAX_TURN_MS)]);
  res.once("close", () => connection.abort());
  if (res.destroyed) connection.abort();

  try {
    if (studyRoomHelp.test(message)) {
      content = "Open Space reservations under Campus in the Portal. Choose a study room from the Space menu.\n\nSelect a date, then choose Reserve next to an available time.";
      send({ type: "delta", text: content });
      return;
    }
    const actions = await AdaAction.find({ ...scope(req), conversation: conversation._id }).sort({ updatedAt: -1 }).limit(8).lean();
    const prior = (conversation.portalResults || []).filter(entry => Date.now() - +entry.at < PROPOSAL_LIFETIME_MS);
    const messages = initialMessages(conversation.messages.filter(entry => entry.status !== "interrupted").slice(-14),
      req.user, pageContext(req.body?.context), actions.map(viewAction), prior.map(entry => entry.result));
    for (let round = 0; round <= 6; round++) {
      roundText = false;
      const reply = await askModel(config, messages, round < 6 ? schemas : [], signal, delta => {
        if (needsConfirmation()) return;
        if (!roundText && content) {
          content += "\n\n";
          send({ type: "delta", text: "\n\n" });
        }
        roundText = true;
        content += delta;
        send({ type: "delta", text: delta });
      });
      if (!reply.tool_calls?.length) {
        if (!content.trim() && !needsConfirmation()) throw new Error("Ada received an empty answer.");
        break;
      }
      if (round === 6) throw new Error("Ada reached the tool call limit.");
      messages.push(reply);
      const resolveCall = async call => {
        try {
          signal.throwIfAborted();
          return await useTool(call, catalogue, req, conversation, turn, signal);
        } catch (error) {
          return { outcome: "error", label: label(call.function.name), message: error instanceof SyntaxError
            ? "Invalid tool arguments." : error.message };
        }
      };
      const reads = reply.tool_calls.map(call => Object.hasOwn(catalogue, call.function.name)
        && !catalogue[call.function.name].write ? resolveCall(call) : null);
      for (const [index, call] of reply.tool_calls.entries()) {
        signal.throwIfAborted();
        const result = await (reads[index] || resolveCall(call));
        signal.throwIfAborted();
        const { data, ...receipt } = result;
        if (!receipt.action || !receipts.some(item => item.action?.id === receipt.action.id)) {
          receipts.push(receipt);
          send({ type: "receipt", receipt });
        }
        if (data) recent.push({ at: new Date(), result: { tool: call.function.name, ...result } });
        messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(result) });
      }
    }
    if (needsConfirmation()) {
      const text = (content ? "\n\n" : "") + "Review the proposal in Activity and confirm it to make the change.";
      content += text;
      send({ type: "delta", text });
    }
  } catch {
    status = "interrupted";
    if (!content.trim()) content = "Ada couldn’t finish this response. You can try again.";
    send({ type: "error", message: "Ada couldn’t finish this response. Any completed actions appear in Activity." });
  } finally {
    try {
      await AdaConversation.updateOne({ ...owner, activeTurn: turn }, {
        $set: { activeTurn: null, activeUntil: null, title: conversation.title === "New conversation" ? message.slice(0, 80) : conversation.title },
        $push: {
          messages: { $each: [{ role: "assistant", content, at: new Date(), status, receipts }], $slice: -120 },
          portalResults: { $each: recent.slice(-6), $slice: -6 },
        },
      });
      send({ type: "done", status });
    } catch {
      send({ type: "error", message: "Ada couldn’t save this response. Review Activity before trying again." });
    } finally {
      res.end();
    }
  }
});

adaRouter.post("/actions/:id/:decision", authorizedTurnLimit, async (req, res) => {
  const { id, decision } = req.params;
  if (!validId(id) || !["confirm", "cancel", "undo"].includes(decision)) return failure(res, 404, "Action not found.");
  const owner = { ...scope(req), _id: new mongoose.Types.ObjectId(id) };
  const undo = decision === "undo";
  const next = decision === "cancel" ? "cancelled" : undo ? "undoing" : "executing";
  const action = await AdaAction.findOneAndUpdate({
    ...owner, status: undo ? "done" : "pending",
    ...(undo ? { "undoRequest.0": { $exists: true } } : { createdAt: { $gt: new Date(Date.now() - PROPOSAL_LIFETIME_MS) } }),
  }, { status: next }, { returnDocument: "after" });
  if (!action) {
    const current = await AdaAction.findOne(owner);
    if (!current) return failure(res, 404, "Action not found.");
    return res.json(viewAction(current));
  }
  res.json(viewAction(decision === "cancel" ? action : await executeAction(action, req, undo)));
});

export default adaRouter;
