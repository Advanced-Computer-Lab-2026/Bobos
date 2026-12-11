import mongoose from "mongoose";
import { seedSpaces } from "./spaces.js";

// Local demo fixtures for the space booking grid. Safe to run repeatedly.
const uri = process.env.MONGODB_URI;
if (process.env.NODE_ENV === "production" || !uri || !["localhost", "127.0.0.1", "[::1]"].includes(new URL(uri).hostname)) {
  throw new Error("Explicit local development database required.");
}
await mongoose.connect(uri);
try {
  const names = await seedSpaces();
  console.log(`Space booking fixtures ready: ${names.join(", ")}. Existing bookings retained.`);
} finally {
  await mongoose.disconnect();
}
