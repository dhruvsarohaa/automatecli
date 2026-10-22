import test from "node:test";
import assert from "node:assert/strict";
import { retryWithPredicate } from "../src/index.mjs";

test("hidden: retries retryable errors up to maxRetries then succeeds or throws", async () => {
  let attempts = 0;
  const result = await retryWithPredicate(
    async () => {
      attempts++;
      if (attempts < 3) {
        const err = new Error("503 Unavailable");
        err.status = 503;
        throw err;
      }
      return "success";
    },
    { maxRetries: 3, shouldRetry: (err) => err.status >= 500 }
  );
  assert.equal(result, "success");
  assert.equal(attempts, 3);
});
