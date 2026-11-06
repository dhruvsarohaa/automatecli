import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import HomePage from "../src/app/page";
import { BenchmarkProofCells, hasBenchmark } from "../src/components/benchmark-proof";
import { benchmarkResults, type BenchmarkResults } from "../src/lib/benchmark-results";

// Obviously synthetic values: these exist to exercise rendering and are never shipped as results.
const filled: BenchmarkResults = { stats: [{ value: "TEST-VALUE-A", label: "Test label A", detail: "Test detail A" }, { value: "TEST-VALUE-B", label: "Test label B", detail: "Test detail B" }] };
const cells = (results?: BenchmarkResults | null) => renderToStaticMarkup(createElement(BenchmarkProofCells, results === undefined ? {} : { results }));
const proofCells = (html: string) => (html.match(/<section class="landing-proof"[\s\S]*?<\/dl>/)?.[0].match(/<dt>/g) ?? []).length;

test("no benchmark has been measured, so the shipped data is null and the proof cells render nothing", () => {
  assert.equal(benchmarkResults, null, "benchmark-results.ts must stay null until a registered run has real numbers");
  assert.equal(cells(), "");
  assert.equal(cells(null), "");
});

test("a filled result renders one proof cell per stat, in the existing dt/dd structure", () => {
  assert.equal(cells(filled), "<div><dt>TEST-VALUE-A</dt><dd>Test label A. Test detail A</dd></div><div><dt>TEST-VALUE-B</dt><dd>Test label B. Test detail B</dd></div>");
});

test("an empty or half-filled result renders nothing rather than a blank cell", () => {
  assert.equal(cells({ stats: [] }), "");
  for (const field of ["value", "label", "detail"] as const) {
    for (const blank of ["", "   "]) {
      const stats = [{ ...filled.stats[0], [field]: blank }, filled.stats[1]];
      assert.equal(hasBenchmark({ stats }), false, `${field} ${JSON.stringify(blank)}`);
      assert.equal(cells({ stats }), "", `${field} ${JSON.stringify(blank)}`);
    }
  }
  assert.equal(hasBenchmark(null), false); assert.equal(hasBenchmark(undefined), false); assert.equal(hasBenchmark(filled), true);
});

test("the landing page shows its four existing proof cells and no benchmark claim while the data is null", () => {
  const html = renderToStaticMarkup(createElement(HomePage));
  assert.equal(proofCells(html), 4);
  assert.doesNotMatch(html, /benchmark|SWE-bench|false-verified/i);
  assert.match(html, /<dt>Commit-bound review<\/dt>/);
});
