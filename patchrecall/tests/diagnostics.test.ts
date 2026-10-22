import test from "node:test";
import assert from "node:assert/strict";
import { extractObservations } from "../server/diagnostics";
import { CommandExecutionError, execute } from "../server/process";

test("diagnostic extraction retains exact output locations across common toolchains", () => {
  const samples = [
    { output: "src/main.ts(8,4): error TS2322: Type mismatch", file: "src/main.ts", line: 8, column: 4 },
    { output: "  File \"C:\\Project Files\\main.py\", line 19, in main", file: "C:\\Project Files\\main.py", line: 19, column: undefined },
    { output: "    at sum (file:///workspace/sum.mjs:2:7)", file: "file:///workspace/sum.mjs", line: 2, column: 7 },
    { output: "    at sum (C:\\work\\sum.mjs:2:7)", file: "C:\\work\\sum.mjs", line: 2, column: 7 },
    { output: "[ERROR] /workspace/src/Main.java:[12,6] cannot find symbol", file: "/workspace/src/Main.java", line: 12, column: 6 },
    { output: "main.go:9:3: undefined: missing", file: "main.go", line: 9, column: 3 },
    { output: " --> src/lib.rs:3:8", file: "src/lib.rs", line: 3, column: 8 },
  ];
  for (const sample of samples) {
    const observations = extractObservations(`Checking source\n${sample.output}\n`);
    if (!sample.file) { assert.equal(observations.length, 0); continue; }
    assert.equal(observations.length, 1); assert.equal(observations[0].file, sample.file);
    assert.equal(observations[0].line, sample.line); assert.equal(observations[0].column, sample.column);
    assert.equal(observations[0].outputLine, 2); assert.equal(observations[0].sourceText, sample.output.trim());
  }
});

test("diagnostic extraction does not invent messages, paths, or a cause for unstructured output", () => {
  assert.deepEqual(extractObservations("All checks passed\n12 tests complete"), []);
  assert.deepEqual(extractObservations("returned 4, expected 5"), []);
  const items = extractObservations("AssertionError: expected 5\nhttps://example.com/file.ts:42\n");
  assert.equal(items.length, 1); assert.equal(items[0].message, "AssertionError: expected 5"); assert.equal(items[0].file, undefined);
  assert.equal(extractObservations(Array(200).fill("Error: observed").join("\n")).length, 80);
});

test("interrupted subprocess checks expose captured output without inventing an exit code", async () => {
  await assert.rejects(execute({ command: process.execPath, args: ["-e", "console.error('main.js:3:2: Error: observed before timeout'); setInterval(()=>{},1000)"] }, { timeoutMs: 1200 }), error => {
    assert.ok(error instanceof CommandExecutionError); assert.match(error.message, /timed out/);
    assert.match(error.result.output, /observed before timeout/);
    assert.ok(error.result.code === null || typeof error.result.code === "number"); return true;
  });
  await assert.rejects(execute({ command: "automatecli-no-such-check-executable", args: [] }), error => {
    assert.ok(error instanceof CommandExecutionError); assert.equal(error.result.code, null); assert.equal(error.result.output, ""); return true;
  });
});
