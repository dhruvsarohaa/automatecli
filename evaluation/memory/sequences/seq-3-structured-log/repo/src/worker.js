import { dequeue } from "./queue.js";

// Runs the next queued job with the handler for its type. Returns false when the queue is empty.
export function runNext(handlers) {
  const job = dequeue();
  if (!job) return false;
  try {
    handlers[job.type](job);
    console.log("job done " + job.id);
  } catch (error) {
    console.error("job failed " + job.id + ": " + error.message);
  }
  return true;
}
