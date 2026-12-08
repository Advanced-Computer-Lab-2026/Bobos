import { once } from "node:events";
import { fileURLToPath } from "node:url";
import express from "express";
import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import app from "../apps/api/src/app.js";
import { createSmartSwapFixture } from "../apps/api/src/seed/smart-swap-fixture.js";
import { WholeScheduleSwapRequest } from "../apps/api/src/models/requests.js";
import { Notification } from "../apps/api/src/models/communications.js";
import { startSmartSwapWorker } from "../apps/api/src/services/smart-swap-worker.js";

// Never uses MONGODB_URI or touches an existing database.
const database = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
await mongoose.connect(database.getUri());
const fixture = await createSmartSwapFixture({ groupCount: 11, passwordHash: await bcrypt.hash("SmartDemo123!", 10) });
await Promise.all([WholeScheduleSwapRequest.init(), Notification.init()]);
for (const [index, desiredGroups] of [[0, ["2"]], [1, ["3"]], [4, ["6"]], [5, ["7"]]]) {
  const p = fixture.participants[index];
  await WholeScheduleSwapRequest.create({ student: p.student._id, term: fixture.term._id, currentSchedule: p.schedule._id,
    currentGroup: p.group, desiredGroups, smartSwitch: true, courseCodesSnapshot: fixture.courses.map(c => c.code), expiresAt: fixture.term.wholeScheduleSwapDeadline });
}
const host = express();
host.use(app);
host.use(express.static(fileURLToPath(new URL("../apps/web/dist", import.meta.url))));
const port = Number(process.env.SMART_DEMO_PORT || 3100);
const server = host.listen(port, "127.0.0.1");
await once(server, "listening");
const stopWorker = startSmartSwapWorker();
console.log(`Smart-switch demo: http://127.0.0.1:${port}/`);
console.log("Password for all demo accounts: SmartDemo123!");
console.log("smart1@student.guc.edu.eg: Group 1, waiting for 2");
console.log("smart2@student.guc.edu.eg: Group 2, waiting for 3");
console.log("smart3@student.guc.edu.eg: Group 3; select Group 1 to complete the three-student chain");
console.log("smart4@student.guc.edu.eg: Group 4; select Group 1 to test waiting and withdrawal");
console.log("smart7@student.guc.edu.eg: Group 7; select Group 5 to complete the second chain (5 → 6 → 7 → 5)");
console.log("Groups 5 to 11 have accounts smart5 through smart11 with the same student email domain.");
console.log("All groups are full. Exchanges must preserve slot occupancy. Data resets on restart.");
let closing = false;
async function close() {
  if (closing) return;
  closing = true;
  await stopWorker();
  await new Promise(resolve => server.close(resolve));
  await mongoose.disconnect();
  await database.stop();
}
process.on("SIGINT", () => void close());
process.on("SIGTERM", () => void close());
