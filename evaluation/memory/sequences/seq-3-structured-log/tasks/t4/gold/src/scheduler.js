import { log } from "./log.js";

const scheduled = [];

export function schedule(job, runAt) {
  scheduled.push({ job, runAt });
  return scheduled.length;
}

export function due(now) {
  return scheduled.filter(entry => entry.runAt <= now).map(entry => entry.job);
}

export function pending() {
  return scheduled.length;
}

export function clearScheduled() {
  scheduled.length = 0;
}

export function cleanup(cutoff) {
  const before = scheduled.length;
  const kept = scheduled.filter(entry => entry.runAt >= cutoff);
  scheduled.length = 0;
  scheduled.push(...kept);
  const removed = before - kept.length;
  if (removed > 0) log.info("scheduler.cleanup", { removed });
  return removed;
}
