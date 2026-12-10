import { Router } from "express";
import { requireAuth } from "../middleware/auth.middleware.js";
import { requireRole } from "../middleware/require-role.js";
import { cancelBooking, createBooking, listMyBookings, listSpaces } from "../controllers/spaces.controller.js";

const router = Router();
router.use(requireAuth);
const students = requireRole("normalStudent", "advisingStudent");
router.get("/", students, listSpaces);
router.get("/bookings", students, listMyBookings);
router.post("/bookings/:id/cancel", students, cancelBooking);
router.post("/:id/bookings", students, createBooking);

export default router;
