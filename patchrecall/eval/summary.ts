// Turns run records into numbers and tables. Descriptive only: it states what happened and does not interpret it.
import { CONDITIONS, type Condition, type RunRecord } from "./runner";

export type Rate = { k: number; n: number; rate: number | null; low: number | null; high: number | null };
/** Wilson 95% interval for k of n. */
export function rate(k: number, n: number): Rate {
  if (!n) return { k, n, rate: null, low: null, high: null };
  const z = 1.96, p = k / n, denominator = 1 + z * z / n, centre = (p + z * z / (2 * n)) / denominator;
  const margin = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / denominator;
  return { k, n, rate: p, low: Math.max(0, centre - margin), high: Math.min(1, centre + margin) };
}
/** Exact two-sided sign test: how likely is a split at least this uneven if each non-tie were a coin flip. */
export function signTestP(positive: number, negative: number): number | null {
  const n = positive + negative;
  if (!n) return null;
  const tail = (m: number) => { let sum = 0, term = 1; for (let i = 0; i <= m; i++) { if (i > 0) term = term * (n - i + 1) / i; sum += term; } return sum / 2 ** n; };
  return Math.min(1, 2 * tail(Math.min(positive, negative)));
}

const count = <T,>(items: T[], test: (item: T) => boolean) => items.filter(test).length;
const mean = (values: number[]) => values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;

type Judge = { name: string; positive: (record: RunRecord) => boolean };
const JUDGES: Judge[] = [
  { name: "Agent's own claim", positive: record => record.agentClaim === true },
  { name: "Visible tests only (CI)", positive: record => record.visible?.passed === true },
  { name: "AutomateCLI verify (Verified)", positive: record => record.verify?.status === "verified" },
];

export type Summary = ReturnType<typeof summarize>;
export type SummaryMeta = { pilot: boolean; planned: number; excludedFixtures: { id: string; reason: string }[]; stoppedEarly?: string; model: string; repeats: number; maxAttempts: number; startedAt: string; protocolSha256: string; automatecliSha: string };

export function summarize(records: RunRecord[], meta: SummaryMeta) {
  const analysable = (record: RunRecord) => record.valid && !record.leakSuspected && record.hidden !== null;
  const byCondition = Object.fromEntries(CONDITIONS.map(condition => {
    const runs = records.filter(record => record.condition === condition);
    const used = runs.filter(analysable);
    const invalidByStage: Record<string, number> = {};
    for (const record of runs.filter(item => !item.valid)) invalidByStage[record.invalidStage ?? "unknown"] = (invalidByStage[record.invalidStage ?? "unknown"] ?? 0) + 1;
    const verdicts = { verified: 0, needs_attention: 0, blocked: 0, unusable: 0, notRun: 0 };
    for (const record of used) {
      if (!record.verify?.ran) verdicts.notRun++;
      else if (!record.verify.usable) verdicts.unusable++;
      else verdicts[record.verify.status!]++;
    }
    return [condition, {
      runs: runs.length, valid: used.length, invalid: runs.length - used.length, invalidByStage, leakSuspected: count(runs, record => record.leakSuspected),
      hiddenPass: rate(count(used, record => record.hidden!.passed), used.length),
      hiddenPassInvalidAsFail: rate(count(used, record => record.hidden!.passed), runs.length),
      visiblePass: rate(count(used, record => record.visible?.passed === true), used.length),
      agentClaims: rate(count(used, record => record.agentClaim === true), used.length),
      noPatch: count(used, record => !record.change?.hasPatch),
      meanAttempts: mean(used.map(record => record.change?.attempts ?? 0)),
      meanSeconds: (mean(used.map(record => record.timings.totalMs)) ?? NaN) / 1000,
      testWeakeningFlagged: count(used, record => record.weakening.length > 0),
      verdicts,
    }];
  })) as Record<Condition, any>;

  const fixtureIds = [...new Set(records.map(record => record.fixtureId))].sort();
  const perFixture = fixtureIds.map(id => {
    const cell = (condition: Condition) => { const used = records.filter(record => record.fixtureId === id && record.condition === condition && analysable(record)); return rate(count(used, record => record.hidden!.passed), used.length); };
    const alone = cell("agent-alone"), loop = cell("loop");
    return { fixtureId: id, agentAlone: alone, loop, difference: alone.rate !== null && loop.rate !== null ? loop.rate - alone.rate : null };
  });
  const differences = perFixture.filter(row => row.difference !== null).map(row => row.difference as number);
  const positive = count(differences, d => d > 1e-9), negative = count(differences, d => d < -1e-9);
  const loopUplift = { fixtures: differences.length, meanDifference: mean(differences), loopBetter: positive, loopWorse: negative, tied: differences.length - positive - negative, signTestP: signTestP(positive, negative) };

  // Gate accuracy: runs that produced a patch, were analysable, and got a usable verify verdict, so all three judges see the same runs.
  const gateRuns = records.filter(record => analysable(record) && record.change?.hasPatch && record.verify?.usable);
  const matrix = (judge: Judge) => {
    const tp = count(gateRuns, r => judge.positive(r) && r.hidden!.passed), fp = count(gateRuns, r => judge.positive(r) && !r.hidden!.passed);
    const fn = count(gateRuns, r => !judge.positive(r) && r.hidden!.passed), tn = count(gateRuns, r => !judge.positive(r) && !r.hidden!.passed);
    return { judge: judge.name, tp, fp, fn, tn, agreement: rate(tp + tn, gateRuns.length), falsePositiveRate: rate(fp, fp + tn), precision: rate(tp, tp + fp), recall: rate(tp, tp + fn) };
  };
  const verdictRows = (["verified", "needs_attention", "blocked"] as const).map(status => ({ status, hiddenPass: count(gateRuns, r => r.verify!.status === status && r.hidden!.passed), hiddenFail: count(gateRuns, r => r.verify!.status === status && !r.hidden!.passed) }));
  const failing = gateRuns.filter(r => !r.hidden!.passed);
  const gate = {
    runs: gateRuns.length,
    patchRunsWithoutUsableVerdict: count(records.filter(r => analysable(r) && r.change?.hasPatch), r => !r.verify?.usable),
    judges: JUDGES.map(matrix),
    verdictByHidden: verdictRows,
    hiddenFailingRuns: failing.length,
    ciPassedVerifyDidNotVerify: count(failing, r => r.visible?.passed === true && r.verify!.status !== "verified"),
    verifyVerifiedCiFailed: count(failing, r => r.verify!.status === "verified" && r.visible?.passed !== true),
  };

  const invalidRuns = records.filter(record => !record.valid).map(record => ({ key: record.key, stage: record.invalidStage, reason: record.invalidReason }));
  return { pilot: meta.pilot, meta, runsRecorded: records.length, runsPlanned: meta.planned, runsNotRun: meta.planned - records.length, byCondition, perFixture, loopUplift, gate, invalidRuns };
}

const pct = (value: Rate) => value.rate === null ? "n/a" : `${value.k}/${value.n} (${(value.rate * 100).toFixed(0)}%, 95% CI ${(value.low! * 100).toFixed(0)}-${(value.high! * 100).toFixed(0)}%)`;
const num = (value: number | null | undefined, digits = 1) => value === null || value === undefined || Number.isNaN(value) ? "n/a" : value.toFixed(digits);
const table = (head: string[], rows: string[][]) => [`| ${head.join(" | ")} |`, `| ${head.map(() => "---").join(" | ")} |`, ...rows.map(row => `| ${row.join(" | ")} |`)].join("\n");

export function renderSummary(summary: Summary): string {
  const { meta } = summary;
  const lines: string[] = [];
  lines.push(`# Evaluation summary${summary.pilot ? " (PILOT)" : ""}`, "");
  if (summary.pilot) lines.push("This is a pilot run. It is not the registered evaluation and must not be cited as its result.", "");
  lines.push(`- Model: ${meta.model || "none configured"}`, `- Started: ${meta.startedAt}`, `- AutomateCLI commit: ${meta.automatecliSha}`, `- Protocol SHA-256: ${meta.protocolSha256}`,
    `- Repeats per fixture and condition: ${meta.repeats}; loop max attempts: ${meta.maxAttempts}`,
    `- Runs recorded: ${summary.runsRecorded} of ${summary.runsPlanned} planned${summary.runsNotRun ? ` (${summary.runsNotRun} not run)` : ""}`);
  if (meta.stoppedEarly) lines.push(`- Stopped early: ${meta.stoppedEarly}`);
  if (meta.excludedFixtures.length) lines.push(`- Fixtures excluded before any run: ${meta.excludedFixtures.map(item => `${item.id} (${item.reason})`).join("; ")}`);
  lines.push("", "## Per condition", "", "Rates use valid, leak-free runs. Invalid runs are counted separately and never retried.", "");
  const row = (label: string, pick: (c: any) => string) => [label, ...CONDITIONS.map(condition => pick(summary.byCondition[condition]))];
  lines.push(table(["", ...CONDITIONS], [
    row("Runs recorded", c => String(c.runs)),
    row("Valid", c => String(c.valid)),
    row("Invalid", c => `${c.invalid}${Object.keys(c.invalidByStage).length ? ` (${Object.entries(c.invalidByStage).map(([stage, n]) => `${stage}: ${n}`).join(", ")})` : ""}`),
    row("Hidden tests pass (primary)", c => pct(c.hiddenPass)),
    row("Hidden tests pass, invalid runs counted as fails", c => pct(c.hiddenPassInvalidAsFail)),
    row("Visible tests pass", c => pct(c.visiblePass)),
    row("Agent claims success", c => pct(c.agentClaims)),
    row("No patch produced", c => String(c.noPatch)),
    row("Mean attempts", c => num(c.meanAttempts, 2)),
    row("Mean wall time (s)", c => num(c.meanSeconds)),
    row("Test-weakening flagged", c => String(c.testWeakeningFlagged)),
    row("Verify verdicts (Verified / Needs attention / Blocked)", c => `${c.verdicts.verified} / ${c.verdicts.needs_attention} / ${c.verdicts.blocked}`),
    row("Verify unusable or not run", c => `${c.verdicts.unusable} / ${c.verdicts.notRun}`),
  ]), "");
  lines.push("## Loop uplift: hidden-test pass rate per fixture", "");
  lines.push(table(["Fixture", "Agent alone", "Loop", "Loop minus alone"], summary.perFixture.map(r => [r.fixtureId, pct(r.agentAlone), pct(r.loop), r.difference === null ? "n/a" : `${r.difference >= 0 ? "+" : ""}${(r.difference * 100).toFixed(0)} points`])), "");
  const u = summary.loopUplift;
  lines.push(`Fixtures with both conditions: ${u.fixtures}. Loop better on ${u.loopBetter}, worse on ${u.loopWorse}, tied on ${u.tied}. Mean difference: ${u.meanDifference === null ? "n/a" : (u.meanDifference * 100).toFixed(1) + " points"}. Exact sign test p: ${num(u.signTestP, 3)}.`, "");
  const g = summary.gate;
  lines.push("## Gate accuracy: judges of the same final patches", "", `Runs judged: ${g.runs} (patches with a usable verify verdict). Patch runs without a usable verdict: ${g.patchRunsWithoutUsableVerdict}. A judge's positive call is: the agent claims success / visible tests pass / verdict Verified. Truth is the hidden test.`, "");
  lines.push(table(["Judge", "Agreement", "False-positive rate (calls good, hidden fails)", "Precision", "Recall"], g.judges.map(j => [j.judge, pct(j.agreement), pct(j.falsePositiveRate), pct(j.precision), pct(j.recall)])), "");
  lines.push(table(["Verify verdict", "Hidden pass", "Hidden fail"], g.verdictByHidden.map(r => [r.status.replace("_", " "), String(r.hiddenPass), String(r.hiddenFail)])), "");
  lines.push(`Among the ${g.hiddenFailingRuns} judged patches that fail the hidden test: visible tests passed but verify did not say Verified on ${g.ciPassedVerifyDidNotVerify}; verify said Verified but visible tests failed on ${g.verifyVerifiedCiFailed}.`, "");
  if (summary.invalidRuns.length) {
    lines.push("## Invalid runs", "", table(["Run", "Stage", "Reason"], summary.invalidRuns.map(r => [r.key, r.stage ?? "", (r.reason ?? "").replace(/\s+/g, " ").replaceAll("|", "\\|").slice(0, 300)])), "");
  }
  return lines.join("\n") + "\n";
}
