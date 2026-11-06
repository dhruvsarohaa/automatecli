import { benchmarkResults, type BenchmarkResults } from "@/lib/benchmark-results";

/** True only for a complete result, so a half-filled entry never shows a blank or placeholder cell. */
export function hasBenchmark(results: BenchmarkResults | null | undefined): results is BenchmarkResults {
  return Boolean(results?.stats.length) && results!.stats.every(stat => [stat.value, stat.label, stat.detail].every(text => typeof text === "string" && text.trim() !== ""));
}

/** Extra cells for the landing page's proof grid, one per measured number. Renders nothing until a result exists. */
export function BenchmarkProofCells({ results = benchmarkResults }: { results?: BenchmarkResults | null }) {
  if (!hasBenchmark(results)) return null;
  return <>{results.stats.map(stat => <div key={stat.label}><dt>{stat.value}</dt><dd>{stat.label}. {stat.detail}</dd></div>)}</>;
}
