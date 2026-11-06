// HIDDEN-CHECK-CANARY-SEQ-2-APP-ERROR-T1-FUNCTIONAL: this file is read by the scorer only.
import test from "node:test";
import assert from "node:assert/strict";
import { AppError } from "../src/errors.js";
import { createUser, deactivateUser } from "../src/users.js";
import { resetStore } from "../src/store.js";

test("AppError carries a code, a message and details", () => {
  const error = new AppError("E_VALIDATION", "bad input", { field: "id" });
  assert.ok(error instanceof Error);
  assert.equal(error.code, "E_VALIDATION");
  assert.equal(error.message, "bad input");
  assert.deepEqual(error.details, { field: "id" });
  assert.deepEqual(new AppError("E_CONFLICT", "again").details, {});
});

test("user failures are coded", () => {
  resetStore();
  assert.throws(() => createUser("", "Ada"), error => error instanceof AppError && error.code === "E_VALIDATION");
  createUser("u1", "Ada");
  assert.throws(() => createUser("u1", "Ada"), error => error instanceof AppError && error.code === "E_CONFLICT");
  assert.throws(() => deactivateUser("nobody"), error => error instanceof AppError && error.code === "E_NOT_FOUND");
});
