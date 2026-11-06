import { dequeue } from "./queue.js";
import { log } from "./log.js";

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
