import assert from "node:assert/strict";
import { test } from "node:test";
import { memoryRecordPreview } from "../src/lib/memory-preview";

test("engineering preview preserves responsibility and the explorer qualification", () => {
  const qualification = "Engineering interpretation, segment 2. Not verified behavior.";
  const responsibility = "Owns the retry budget.\nLeaves exhausted requests available for inspection.";
  const body = qualification + "\r\n" + JSON.stringify({ responsibility, symbols: ["retry"], questions: ["Is cancellation checked?"] });
  assert.deepEqual(memoryRecordPreview(body), { text: responsibility, structured: true, qualification });
  assert.ok(body.includes('"questions"')); // The record is not rewritten.
});

test("plain structured notes retain their complete responsibility for CSS line clamping", () => {
  const responsibility = "Long responsibility. ".repeat(90);
  assert.deepEqual(memoryRecordPreview(JSON.stringify({ responsibility })), { text: responsibility, structured: true });
});

test("malformed and legacy records keep the original preview", () => {
  for (const body of ['{"responsibility":', '{"responsibility":42}', '{"responsibility":"  "}', '[{"responsibility":"x"}]', 'null', 'const data = {"responsibility":"code"}', 'Notes\n{"responsibility":"embedded JSON"}', 'Engineering interpretation, segment 1. Not verified behavior.\n{broken}', "旧记录 — retain exact text 🙂".repeat(40)]) {
    assert.deepEqual(memoryRecordPreview(body), { text: body.slice(0, 340) + (body.length > 340 ? "…" : ""), structured: false });
  }
});
