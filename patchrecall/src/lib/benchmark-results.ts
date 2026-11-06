/**
 * The one place a measured benchmark result enters the landing page.
 *
 * It is `null` because nothing has been measured yet: no model has been run on the SWE-bench Verified protocol
 * (evaluation/swebench/PROTOCOL.md). While it is `null` the landing page shows nothing from here.
 *
 * To publish a result, replace `null` with the numbers from the registered run's `summary.json`, copied exactly,
 * for example:
 *
 *   export const benchmarkResults: BenchmarkResults | null = {
 *     stats: [{ value: "<number from summary.json>", label: "<what it measures>", detail: "<instances, model, judge>" }],
 *   };
 *
 * Every field of every stat must be a non-empty string. A half-filled entry renders nothing rather than a blank cell.
 */
export type BenchmarkStat = { value: string; label: string; detail: string };
export type BenchmarkResults = { stats: BenchmarkStat[] };

export const benchmarkResults: BenchmarkResults | null = null;
