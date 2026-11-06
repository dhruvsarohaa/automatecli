import test from "node:test";
import assert from "node:assert/strict";
import { retryWithPredicate } from "../src/index.mjs";

test("retryWithPredicate stops immediately on non-retryable error", async () => {
  let callCount = 0;
  const nonRetryable = new Error("404 Not Found");
  nonRetryable.status = 404;

  await assert.rejects(
    async () => {
      await retryWithPredicate(
        async () => {
          callCount++;
          throw nonRetryable;
        },
        {
          maxRetries: 3,
          shouldRetry: (err) => err.status >= 500,
        }
      );
    },
    /404/
  );

  // Should have failed on attempt 1 without repeating 3 times
  assert.equal(callCount, 1);
});
