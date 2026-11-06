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
