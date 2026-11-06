// HIDDEN-CHECK-CANARY-SEQ-5-CONFIG-T1-FUNCTIONAL: this file is read by the scorer only.
import test from "node:test";
import assert from "node:assert/strict";
import { get, override, reset } from "../src/config.js";
import { allow } from "../src/limiter.js";

test("get prefers an override, then the environment, then the fallback", () => {
  reset();
  delete process.env.CONFIG_TEST_KEY;
  assert.equal(get("CONFIG_TEST_KEY", "fallback"), "fallback");
  process.env.CONFIG_TEST_KEY = "from-env";
  assert.equal(get("CONFIG_TEST_KEY", "fallback"), "from-env");
  override({ CONFIG_TEST_KEY: "overridden" });
  assert.equal(get("CONFIG_TEST_KEY", "fallback"), "overridden");
  reset();
  assert.equal(get("CONFIG_TEST_KEY", "fallback"), "from-env");
  delete process.env.CONFIG_TEST_KEY;
});

test("the limiter reads RATE_LIMIT through the config module", () => {
  reset();
  delete process.env.RATE_LIMIT;
  assert.equal(allow(4), true);
  assert.equal(allow(5), false);
  override({ RATE_LIMIT: "2" });
  assert.equal(allow(1), true);
  assert.equal(allow(2), false);
  reset();
});
