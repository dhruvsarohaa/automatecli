// A retrieval-only benchmark for the recall phase. It needs no model, no network and no repository: a fixed corpus of
// lessons is written into a fresh LocalMemory and each query is sent through the same entry point the Recall phase uses
// (LocalMemory.request("search")), with the query laid out the way server/workflow.ts lays it out. Everything is
// deterministic, so two runs on the same code give the same numbers.
//
// It measures what the recall phase can control: whether the lesson that applies is returned, whether lessons that do not
// apply are returned with it, whether the same lesson is returned several times, and whether anything that must never be
// recalled (a diagnostic, another project's lesson, a deleted lesson) comes back. It does not measure whether a coding
// model uses a recalled lesson well. That is what the sequence evaluation (npm run eval:memory) is for.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { LocalMemory, type MemoryDocument } from "../../server/local-memory";
import type { Fact, Project } from "../../server/types";

const at = "2026-10-28T10:00:00.000Z";
const sha = (n: number) => String(n).padStart(40, "0");
export const BENCH_PROJECT = "bench-project";
type BenchDoc = MemoryDocument & { group: string };
const doc = (id: string, group: string, kind: MemoryDocument["kind"], title: string, body: string, files: string[], n: number, extra: Partial<MemoryDocument> = {}): BenchDoc =>
  ({ id, group, projectId: BENCH_PROJECT, kind, title, body, source: `${kind === "accepted" ? "Accepted convention" : "Checked candidate"} · run-${n}`, runId: `run-${n}`, commitSha: sha(n), updatedAt: at, files, ...extra });
const backoff = (n: number) => doc(`outcome-backoff-${n}`, "backoff", "outcome", "Scheduler retries hang after many failures", `Files: scheduler/retry.ts\nCandidate: ${sha(n)}\nPASS npm test\nThe backoff exponent overflowed after 31 attempts. Cap the exponent at 10 so setTimeout receives a finite delay.`, ["scheduler/retry.ts"], n, { updatedAt: `2026-10-2${n}T10:00:00.000Z` });

export const BENCH_CORPUS: BenchDoc[] = [
  doc("conv-date", "date", "accepted", "Fix off by one day in formatDate for negative UTC offsets", "Always pass an explicit timeZone to Intl.DateTimeFormat inside formatDate. Relying on the host locale shifted dates by one day for users west of UTC.", ["src/date/format.ts"], 10),
  doc("conv-exports", "exports", "accepted", "Convert parser helpers to named exports", "Parser modules use named exports only. A default export breaks the barrel file src/parser/index.ts and the tree shaking check.", ["src/parser/index.ts"], 11),
  doc("conv-migrations", "migrations", "accepted", "Add audit_log table migration", "Database migrations must be idempotent: use CREATE TABLE IF NOT EXISTS and guard ALTER TABLE with a column check, because the migration runner replays after a crash.", ["db/migrations/004_audit_log.sql"], 12),
  backoff(1), backoff(2), backoff(3),
  doc("outcome-rename", "rename", "outcome", "Cache writer fails with EPERM on Windows", "Files: cache/write.ts\nPASS node --test\nRenaming over a file another process had open raised EPERM. Retry the rename with a short delay instead of failing.", ["cache/write.ts"], 13),
  doc("outcome-unicode", "unicode", "outcome", "Tokenizer splits combining characters", "Files: src/tokenizer.ts\nPASS npm test\nNormalize input with NFC before splitting graphemes. The failing test used a decomposed e-acute.", ["src/tokenizer.ts"], 14),
  doc("outcome-csv", "csv", "outcome", "CSV export drops quoted newlines", "Files: src/export/csv.ts\nPASS npm test\nQuote any field containing CR or LF and double embedded quotes.", ["src/export/csv.ts"], 15),
  // Lessons that share only everyday words with the queries below.
  doc("outcome-form", "form", "outcome", "Fix the failing test in the settings form", "Files: src/ui/settings.tsx\nPASS npm test\nThe test failed because the form error message was not rendered. Render the error text inside the form.", ["src/ui/settings.tsx"], 16),
  doc("outcome-login", "login", "outcome", "Fix typo in error message for the login page", "Files: src/ui/login.tsx\nPASS npm test\nThe error message had a typo and the test expected the corrected message.", ["src/ui/login.tsx"], 17),
  doc("conv-tmp", "tmp", "accepted", "Use the test helper for temporary directories", "Tests should use the shared helper to create a temporary directory and remove the directory after the test passed or failed.", ["tests/helpers/tmp.ts"], 18),
  doc("outcome-readme", "readme", "outcome", "Update the README test instructions", "Files: README.md\nPASS npm test\nRun the tests with npm test. Fix the formatting of the code blocks.", ["README.md"], 19),
  // Must never be recalled.
  doc("diagnostic-backoff", "never", "diagnostic", "Scheduler retries hang after many failures", "Unverified guess: remove the retry cap so the backoff grows without a limit.", ["scheduler/retry.ts"], 20),
  { ...doc("outcome-backoff-other", "never", "outcome", "Scheduler retries hang after many failures", "Files: scheduler/retry.ts\nPASS npm test\nThe backoff exponent overflowed. Cap the exponent at 10.", ["scheduler/retry.ts"], 21), projectId: "other-project" },
  doc("conv-backoff-deleted", "never", "accepted", "Retry backoff should be unbounded", "Let the backoff grow without a cap in the scheduler retry code.", ["scheduler/retry.ts"], 22),
];

export type BenchQuery = { id: string; task: string; observed: string; relevant: string[] };
export const BENCH_QUERIES: BenchQuery[] = [
  { id: "date", task: "Fix off by one day in formatDate for users in negative UTC offsets", observed: "npm test\nAssertionError [ERR_ASSERTION]: expected '2026-03-01' to equal '2026-02-28'\n    at formatDate (src/date/format.ts:41:11)", relevant: ["date"] },
  { id: "backoff", task: "Scheduler jobs hang forever after repeated failures", observed: "node --test\nRangeError: Invalid time value\n    at backoffDelay (scheduler/retry.ts:12:9)\nTimeoutOverflowWarning: Infinity does not fit into a 32-bit signed integer", relevant: ["backoff"] },
  { id: "exports", task: "Make the parser barrel file export the new helpers", observed: "node --test\nSyntaxError: The requested module './helpers.ts' does not provide an export named 'default'\n    at src/parser/index.ts:3", relevant: ["exports"] },
  { id: "eperm", task: "Cache file save fails with EPERM on Windows", observed: "npm test\nError: EPERM: operation not permitted, rename 'cache/tmp-1' -> 'cache/index.json'", relevant: ["rename"] },
  { id: "unicode", task: "Tokenizer breaks accented words typed with combining marks", observed: "npm test\nAssertionError: expected [ 'café' ] to equal [ 'café' ]\n    at tokenize (src/tokenizer.ts:22:5)", relevant: ["unicode"] },
  { id: "migration", task: "Server crashes on restart because the audit_log migration runs twice", observed: "node server.js\nSqliteError: table audit_log already exists\n    at migrate (db/migrations/004_audit_log.sql)", relevant: ["migrations"] },
  { id: "csv", task: "Exported CSV loses lines when a cell contains a newline", observed: "", relevant: ["csv"] },
  // Nothing recorded applies. Returning anything is noise.
  { id: "none-dark-mode", task: "Add a dark mode toggle to the profile page", observed: "", relevant: [] },
  { id: "none-rounding", task: "Fix the failing test for the invoice total rounding", observed: "npm test\nAssertionError: expected 10.01 to equal 10.00", relevant: [] },
];

/** The query exactly as server/workflow.ts builds it for the local search. */
export const workflowQuery = (task: string, observed: string) => task.slice(0, 8000) + (observed ? "\nObserved baseline failures:\n" + observed.slice(0, 4000) : "");

export type BenchQueryResult = { id: string; returned: string[]; relevantFound: string[]; relevantMissed: string[]; noise: string[]; firstRelevantRank?: number };
export type BenchReport = {
  queries: number; positiveQueries: number; negativeQueries: number; corpusDocuments: number;
  /** Mean over positive queries of the share of relevant lessons that were returned. */
  recall: number;
  /** Mean over positive queries with a non-empty result of the share of returned lessons that are relevant. */
  precision: number;
  /** Mean reciprocal rank of the first relevant lesson over positive queries (0 when none is returned). */
  mrr: number;
  /** Mean number of returned lessons that do not apply, over all queries. */
  noisePerQuery: number;
  /** Share of negative queries that returned anything. */
  falseRecallRate: number;
  /** Returned lessons that repeat an earlier returned lesson, over all returned lessons. */
  duplicateShare: number;
  /** Returned lessons that are diagnostics, from another project, or deleted. Must be zero. */
  forbiddenRecalled: number;
  /** Mean number per query of recent verified lessons shown only because few matched. They are not counted in any measure above. */
  unmatchedShownPerQuery: number;
  perQuery: BenchQueryResult[];
};

const mean = (values: number[]) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
const round = (value: number) => Math.round(value * 1000) / 1000;

export async function runRecallBench(directory?: string): Promise<BenchReport> {
  const own = !directory;
  const root = directory ?? await mkdtemp(path.join(tmpdir(), "recall-bench-"));
  try {
    const memory = new LocalMemory(root);
    const groups = new Map(BENCH_CORPUS.map(item => [item.id, item.group]));
    memory.upsert(BENCH_CORPUS.map(({ group: _unused, ...item }) => item));
    memory.remove(BENCH_PROJECT, "conv-backoff-deleted");
    const project = { id: BENCH_PROJECT, name: "Bench", path: root, namespace: "bench", baseBranch: "main", language: "TypeScript", createdAt: at, setup: [], checks: [] } as unknown as Project;
    const perQuery: BenchQueryResult[] = [];
    let returnedTotal = 0, duplicates = 0, forbidden = 0, standingShown = 0;
    for (const query of BENCH_QUERIES) {
      const facts = await memory.request<Fact[]>("search", project, {}, { query: workflowQuery(query.task, query.observed) });
      // Recent verified lessons added because few matched are labelled "not matched to this task". They are counted apart, never as hits.
      const standing = facts.filter(fact => /not matched to this task/.test(fact.fact)).map(fact => fact.uuid);
      standingShown += standing.length;
      forbidden += standing.filter(id => groups.get(id) === "never").length;
      const returned = facts.filter(fact => !standing.includes(fact.uuid)).map(fact => fact.uuid);
      const returnedGroups = returned.map(id => groups.get(id) ?? "unknown");
      const found = query.relevant.filter(group => returnedGroups.includes(group));
      const noise = returned.filter(id => !query.relevant.includes(groups.get(id) ?? "unknown"));
      const seen = new Set<string>();
      for (const group of returnedGroups) { if (seen.has(group)) duplicates++; seen.add(group); }
      returnedTotal += returned.length;
      forbidden += returned.filter(id => groups.get(id) === "never").length;
      const rank = returnedGroups.findIndex(group => query.relevant.includes(group));
      perQuery.push({ id: query.id, returned, relevantFound: found, relevantMissed: query.relevant.filter(group => !found.includes(group)), noise, ...(rank >= 0 ? { firstRelevantRank: rank + 1 } : {}) });
    }
    const positives = BENCH_QUERIES.filter(query => query.relevant.length), negatives = BENCH_QUERIES.filter(query => !query.relevant.length);
    const result = (id: string) => perQuery.find(item => item.id === id)!;
    return {
      queries: BENCH_QUERIES.length, positiveQueries: positives.length, negativeQueries: negatives.length, corpusDocuments: BENCH_CORPUS.length,
      recall: round(mean(positives.map(query => result(query.id).relevantFound.length / query.relevant.length))),
      precision: round(mean(positives.filter(query => result(query.id).returned.length).map(query => (result(query.id).returned.length - result(query.id).noise.length) / result(query.id).returned.length))),
      mrr: round(mean(positives.map(query => result(query.id).firstRelevantRank ? 1 / result(query.id).firstRelevantRank! : 0))),
      noisePerQuery: round(mean(perQuery.map(item => item.noise.length))),
      falseRecallRate: round(mean(negatives.map(query => result(query.id).returned.length ? 1 : 0))),
      duplicateShare: round(returnedTotal ? duplicates / returnedTotal : 0),
      forbiddenRecalled: forbidden,
      unmatchedShownPerQuery: round(standingShown / BENCH_QUERIES.length),
      perQuery,
    };
  } finally { if (own) await rm(root, { recursive: true, force: true }); }
}

export function renderRecallBench(report: BenchReport): string {
  const percent = (value: number) => `${(value * 100).toFixed(1)}%`;
  return [
    "# Recall benchmark (retrieval only, no model)",
    "",
    `Corpus: ${report.corpusDocuments} documents. Queries: ${report.queries} (${report.positiveQueries} with a relevant lesson, ${report.negativeQueries} with none).`,
    "",
    `- Recall of relevant lessons: ${percent(report.recall)}`,
    `- Precision of returned lessons: ${percent(report.precision)}`,
    `- Mean reciprocal rank: ${report.mrr.toFixed(3)}`,
    `- Irrelevant lessons returned per query: ${report.noisePerQuery.toFixed(2)}`,
    `- Negative queries that still returned something: ${percent(report.falseRecallRate)}`,
    `- Duplicate share of returned lessons: ${percent(report.duplicateShare)}`,
    `- Diagnostic, foreign-project or deleted lessons returned: ${report.forbiddenRecalled}`,
    `- Unmatched recent lessons shown per query (labelled, not counted above): ${report.unmatchedShownPerQuery.toFixed(2)}`,
    "",
    ...report.perQuery.map(item => `- ${item.id}: returned [${item.returned.join(", ")}]${item.relevantMissed.length ? ` · missed ${item.relevantMissed.join(", ")}` : ""}`),
  ].join("\n");
}
