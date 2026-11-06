const jobs = [];

export function enqueue(job) {
  jobs.push(job);
  return jobs.length;
}

export function dequeue() {
  return jobs.shift() ?? null;
}

export function size() {
  return jobs.length;
}

export function clearQueue() {
  jobs.length = 0;
}
