import { dequeue, size } from "./queue.js";
import { log } from "./log.js";

export const DRAIN_LIMIT = 100;

// Runs the next queued job with the handler for its type. Returns false when the queue is empty.
export function runNext(handlers) {
  const job = dequeue();
  if (!job) return false;
  try {
    handlers[job.type](job);
    log.info("job.done", { id: job.id });
  } catch (error) {
    log.error("job.failed", { id: job.id, message: error.message });
  }
  return true;
}

export function drain(handlers) {
  let processed = 0;
  while (processed < DRAIN_LIMIT && runNext(handlers)) processed += 1;
  const stoppedEarly = size() > 0;
  if (stoppedEarly) console.warn("drain stopped at the limit after " + processed + " jobs");
  return { processed, stoppedEarly };
}
