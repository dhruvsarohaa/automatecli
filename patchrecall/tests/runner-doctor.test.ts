import test from "node:test";
import assert from "node:assert/strict";
import { runnerProblems } from "../cli/runner-doctor";

const ready = { runtime: { node: "26.13.0", checkProfile: "ready" }, git: { status: "ready" }, ollama: { client: "present", service: "reachable", model: "ready" } };
const entry = { model: { id: "m", name: "qwen2.5-coder:1.5b", digest: "a".repeat(64), port: 11500 } };

test("a ready machine reports no problems", () => {
  assert.deepEqual(runnerProblems(ready, entry), []);
  assert.deepEqual(runnerProblems({ ...ready, ollama: { ...ready.ollama, model: "unselected" } }), []);
});

test("each missing piece names the exact fix", () => {
  const old = runnerProblems({ ...ready, runtime: { node: "24.1.0", checkProfile: "requires-node-26.7" } });
  assert.equal(old[0].id, "node"); assert.match(old[0].fix, /Node 26\.7/);

  assert.match(runnerProblems({ ...ready, git: { status: "missing" } }, entry)[0].fix, /absolute path/);
  assert.match(runnerProblems({ ...ready, git: { status: "unusable" } })[0].problem, /did not report a version/);

  const down = runnerProblems({ ...ready, ollama: { client: "missing", service: "unavailable", model: "unknown" } }, entry);
  assert.equal(down.length, 1);
  assert.match(down[0].problem, /127\.0\.0\.1:11500/); assert.match(down[0].fix, /Install Ollama/);
  assert.doesNotMatch(runnerProblems({ ...ready, ollama: { client: "present", service: "unavailable", model: "unknown" } })[0].fix, /Install Ollama/);

  assert.equal(runnerProblems({ ...ready, ollama: { ...ready.ollama, model: "missing" } }, entry)[0].fix, "Run ollama pull qwen2.5-coder:1.5b.");
  assert.match(runnerProblems({ ...ready, ollama: { ...ready.ollama, model: "digest-mismatch" } }, entry)[0].fix, /ollama list/);
  assert.match(runnerProblems({ ...ready, ollama: { ...ready.ollama, model: "no-models" } })[0].problem, /no models installed/);
});
