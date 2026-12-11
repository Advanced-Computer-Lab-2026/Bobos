import { Router } from "express";
import { requireAuth } from "../middleware/auth.middleware.js";
import { requireRole } from "../middleware/require-role.js";
import { castExamVote, createExamPoll, listExamPolls, resolveExamPoll } from "../controllers/exam-voting.controller.js";

const router = Router();
router.use(requireAuth);
router.get("/", requireRole("coordinator", "normalStudent", "advisingStudent"), listExamPolls);
router.post("/", requireRole("coordinator"), createExamPoll);
router.put("/:id/vote", requireRole("normalStudent", "advisingStudent"), castExamVote);
router.post("/:id/resolve", requireRole("coordinator"), resolveExamPoll);

export default router;
