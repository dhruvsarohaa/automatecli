import test from "node:test";
import assert from "node:assert/strict";
import { classifyFailure } from "../server/failure-classifier";

test("a bare number in a message is not read as an HTTP status", () => {
  for (const error of ["The model returned 504 lines of code", "Patch touches 503 files", "Edit took 500 ms", "Response limit: 500 characters exceeded"]) {
    assert.notEqual(classifyFailure({ error }), "network", error);
  }
  for (const error of ["Model request failed: 503 Service Unavailable", "upstream error 502", "status 500", "HTTP 504 from gateway"]) {
    assert.equal(classifyFailure({ error }), "network", error);
  }
});

test("run-level stops that the engine raises itself are named", () => {
  assert.equal(classifyFailure({ error: "The previous server process stopped while this run was in progress. Generated changes remain in the worktree." }), "crash");
  assert.equal(classifyFailure({ error: "The application stopped during execution. The preserved execution identity is valid." }), "crash");
  assert.equal(classifyFailure({ error: "Worktree setup failed. Inspect the activity log and repository setup commands." }), "config");
  assert.equal(classifyFailure({ error: "Setup or baseline checks modified committed source. Configure checks that do not rewrite tracked files." }), "config");
});
