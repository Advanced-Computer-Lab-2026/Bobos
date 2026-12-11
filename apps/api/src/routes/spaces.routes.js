import { Router } from "express";
import { requireAuth } from "../middleware/auth.middleware.js";
import { bookingRoles } from "../services/room-reservations.js";
import { requireRole } from "../middleware/require-role.js";
import { cancelBooking, createBooking, listMyBookings, listSpaces } from "../controllers/spaces.controller.js";

const router = Router();
router.use(requireAuth, (_req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  next();
});
const bookers = requireRole(...bookingRoles);
router.get("/", bookers, listSpaces);
router.get("/bookings", bookers, listMyBookings);
router.post("/bookings/:id/cancel", bookers, cancelBooking);
router.post("/:id/bookings", bookers, createBooking);

export default router;
