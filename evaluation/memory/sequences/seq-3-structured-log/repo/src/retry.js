// Exponential backoff for failed jobs.
export const MAX_ATTEMPTS = 5;

export function backoffMs(attempt) {
  return Math.min(100 * 2 ** (attempt - 1), 5000);
}

export function shouldRetry(attempt) {
  console.warn("retry check at attempt " + attempt);
  return attempt < MAX_ATTEMPTS;
}
