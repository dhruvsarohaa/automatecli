import test from "node:test";
import assert from "node:assert/strict";
import { parseImplementationPhases } from "../server/implementation-plan";

const phase = (id: string, files: string[], dependencies: string[] = []) => ({ id, title: id, description: `Do ${id}`, dependencies, permittedFiles: files, acceptanceCriteria: ["It works"] });

test("phases that name no files (run the tests, review) are dropped instead of rejecting the plan", () => {
  // The shape qwen2.5-coder:7b returned for tiny-slug: two edit phases, then test and review phases with no files.
  const text = JSON.stringify({ phases: [phase("edit-slug", ["slug.mjs"]), phase("add-test", ["tests/slug.test.mjs"], ["edit-slug"]), phase("run-tests", [], ["add-test"]), phase("review", [], ["run-tests"])] });
  const phases = parseImplementationPhases(text);
  assert.deepEqual(phases.map(item => item.id), ["edit-slug", "add-test"]);
  assert.deepEqual(phases.map(item => item.number), [1, 2]);
});

test("a dependency on a dropped phase is removed, so the remaining order stays valid", () => {
  const phases = parseImplementationPhases(JSON.stringify({ phases: [phase("inspect", []), phase("edit", ["a.ts"], ["inspect"])] }));
  assert.deepEqual(phases.map(item => [item.id, item.dependencies]), [["edit", []]]);
});

test("a plan where no phase names a file is still rejected", () => {
  assert.throws(() => parseImplementationPhases(JSON.stringify({ phases: [phase("think", []), phase("test", [])] })), /permittedFiles/);
});

test("a 'no change needed' evidence item written as { path, content } is read as text; an empty one is still not evidence", async () => {
  const { evidenceText } = await import("../server/workflow");
  // qwen2.5-coder:7b's second reply for tiny-slug.
  assert.equal(evidenceText({ path: "package.json", baseHash: "d24185b", content: "The package.json file is up-to-date." }), "package.json: The package.json file is up-to-date.");
  assert.equal(evidenceText("slug.mjs already handles it"), "slug.mjs already handles it");
  // Its first reply carried no sentence at all; it stays an object, and the schema rejects it.
  const empty = { path: "package.json", baseHash: null, excerpts: [{ search: "", replace: "" }] };
  assert.equal(evidenceText(empty), empty);
  // Its shop-cart "fix total" reply quoted the already-correct source as excerpts.
  assert.equal(evidenceText({ path: "src/cart.js", baseHash: "d0f8", excerpts: [{ startLine: 18, text: "export function total(items) {\r\n  return 1;\r\n}\r\n" }] }), "src/cart.js: export function total(items) {\n  return 1;\n}");
  const long = evidenceText({ path: "a.js", excerpts: [{ text: "x".repeat(2000) }] }) as string;
  assert.ok(long.length < 1000);
});
