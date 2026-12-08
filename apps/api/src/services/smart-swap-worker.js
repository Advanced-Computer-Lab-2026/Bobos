import { WholeScheduleSwapRequest } from "../models/requests.js";
import { reconcileSmartSwaps } from "../controllers/scheduling.controller.js";

// Durable requests are revisited after restart and without a student keeping
// their browser open. Each process may run this; transactions serialize matching.
export function startSmartSwapWorker({ intervalMs = 15000 } = {}) {
  let running, stopped = false;
  async function drain() {
    const now = new Date();
    await WholeScheduleSwapRequest.updateMany(
      { smartSwitch: true, status: "open", expiresAt: { $lte: now } },
      { $set: { status: "expired" } },
    );
    const terms = await WholeScheduleSwapRequest.distinct("term", { smartSwitch: true, status: "open" });
    for (const term of terms) {
      if (stopped) break;
      await reconcileSmartSwaps(term);
    }
  }
  function tick() {
    if (stopped || running) return;
    running = drain().catch(error => console.error("Smart-switch matching failed:", error.message))
      .finally(() => { running = undefined; });
  }
  tick();
  const timer = setInterval(tick, intervalMs);
  timer.unref();
  return async () => { stopped = true; clearInterval(timer); await running; };
}
