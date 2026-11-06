import test from "node:test";
import assert from "node:assert/strict";
import { allow } from "../src/limiter.js";
import { subjectLine } from "../src/mailer.js";

test("requests are allowed below the limit", () => {
  delete process.env.RATE_LIMIT;
  assert.equal(allow(4), true);
  assert.equal(allow(5), false);
});

test("the subject carries a prefix", () => {
  delete process.env.MAIL_PREFIX;
  assert.equal(subjectLine("Hello"), "[app] Hello");
});
