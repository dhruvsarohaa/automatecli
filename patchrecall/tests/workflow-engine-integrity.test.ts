import test from "node:test";
import assert from "node:assert/strict";
import { isTestPath, testIntegrityFlags } from "../server/verify-integrity";

const hunk = (file: string, ...lines: string[]) => `diff --git a/${file} b/${file}\nindex 1111111..2222222 100644\n--- a/${file}\n+++ b/${file}\n@@ -1,${lines.length} +1,${lines.length} @@\n${lines.join("\n")}\n`;

test("integrity: commenting an assertion out is not a replacement for it", () => {
  for (const [file, before, after] of [
    ["tests/a.test.js", "expect(sum(1, 2)).toBe(3);", "// expect(sum(1, 2)).toBe(3);"],
    ["tests/a.test.js", "assert.equal(a, 1);", "/* assert.equal(a, 1); */"],
    ["tests/a.test.js", "  assert.equal(a, 1);", "  * assert.equal(a, 1);"],
    ["tests/test_a.py", "    self.assertEqual(a, 1)", "    # self.assertEqual(a, 1)"],
  ] as const) {
    const flags = testIntegrityFlags(`M\t${file}\n`, hunk(file, `-${before}`, `+${after}`));
    assert.deepEqual(flags.map(flag => flag.kind), ["assertions_removed"], after);
  }
  // A real replacement is still fine, and a rewritten comment is not an assertion on either side.
  assert.deepEqual(testIntegrityFlags("M\ttests/a.test.js\n", hunk("tests/a.test.js", "-assert.equal(a, 1);", "+assert.equal(a, 2);")), []);
  assert.deepEqual(testIntegrityFlags("M\ttests/a.test.js\n", hunk("tests/a.test.js", "-// assert.equal(a, 1);", "+// assert.equal(a, 2);")), []);
  // Rust attributes start with # but are code.
  assert.deepEqual(testIntegrityFlags("M\ttests/a.test.js\n", hunk("tests/a.test.js", "-#[ignore] assert_eq!(a, 1);", "+#[ignore] assert_eq!(a, 1);")), []);
});

test("integrity: more test-file conventions are recognised", () => {
  for (const file of ["pkg/user_test.py", "spec/models/user_spec.rb", "spec/helpers/setup.js", "app/UserTests.cs", "app/UserTest.kt", "src/FooTest.php", "lib/parser_test.rs", "test/user_test.exs"]) assert.equal(isTestPath(file), true, file);
  for (const file of ["docs/spec/overview.md", "docs/specs/api.yaml", "src/contest.py", "src/Protest.cs", "latest/a.rb"]) assert.equal(isTestPath(file), false, file);
  assert.deepEqual(testIntegrityFlags("D\tspec/models/user_spec.rb\nD\tdocs/spec/overview.md\n", "").map(flag => [flag.file, flag.kind]), [["spec/models/user_spec.rb", "test_deleted"]]);
});

test("integrity: further ways to stop a test from running are flagged", () => {
  for (const line of ["test.fixme('sum', () => {})", "  it.fixme('sum', () => {})", "    pytest.skip('later')", "    self.skipTest('later')", "#[ignore]", "test.describe.skip('x', () => {})"]) {
    const file = line.includes("pytest") || line.includes("skipTest") ? "tests/test_a.py" : "tests/a.test.ts";
    assert.ok(testIntegrityFlags(`M\t${file}\n`, hunk(file, "-run();", `+${line}`)).some(flag => flag.kind === "tests_skipped"), line);
  }
  assert.deepEqual(testIntegrityFlags("M\ttests/a.test.ts\n", hunk("tests/a.test.ts", "-run();", "+run(); // not skipped")), []);
});
