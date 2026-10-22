export async function retryWithPredicate(fn, options = {}) {
  const maxRetries = options.maxRetries ?? 3;
  let lastError;
  // BUG: retries unconditionally without checking shouldRetry predicate
  for (let i = 0; i <= maxRetries; i++) {
    try {
      return await fn(i);
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError;
}
