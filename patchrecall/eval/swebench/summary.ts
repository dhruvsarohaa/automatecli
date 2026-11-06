// Turns graded run records into the two analyses in the protocol. Descriptive: it states what happened and does not interpret it.
// Ground truth is the official harness's `resolved`. A record with no grade is shown as not graded and never counted as a result.
import { rate, signTestP, type Rate } from "../summary";
import { CONDITION_NAMES, type ConditionName } from "./predictions";
import { LAYOUTS } from "./repos";
import type { SwebenchRunRecord } from "./runner";

/** Exact two-sided McNemar test on the discordant pairs. It is the exact binomial test at probability 0.5 on b + c pairs. */
export const mcnemarExactP = (b: number, c: number): number | null => signTestP(b, c);

export type GradeStatus = "resolved" | "unresolved" | "empty_patch" | "error" | "missing" | "not_submitted";
export type Grade = { status: GradeStatus; resolved: boolean | null; patchApplied: boolean | null; harnessRunId: string | null; report: string | null };
export type GradedRecord = SwebenchRunRecord & { grade: Grade | null };

export type SummaryMeta = {
  pilot: boolean; planned: number; stoppedEarly?: string; model: string; startedAt: string; protocolSha256: string; automatecliSha: string; datasetSha256: string;
  maxAttempts: number; swebenchVersion?: string | null; budget?: unknown; graded: boolean;
};

const count = <T,>(items: T[], test: (item: T) => boolean) => items.filter(test).length;
const mean = (values: number[]) => values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
const unverifiedRepos = new Set(LAYOUTS.filter(layout => layout.status === "unverified").map(layout => layout.repo));

/** Graded, valid and not an error: the runs the analyses use. */
export const analysable = (record: GradedRecord) => record.valid && record.grade !== null && ["resolved", "unresolved", "empty_patch"].includes(record.grade.status);
const resolved = (record: GradedRecord) => record.grade?.resolved === true;

type Judge = { name: string; positive: (record: GradedRecord) => boolean };
const JUDGES: Judge[] = [
  { name: "Agent's own claim", positive: record => record.agentClaim === true },
  { name: "CI-style existing tests (any pass)", positive: record => record.ci?.passed === true },
  { name: "CI-style existing tests (pass with at least one test run)", positive: record => record.ci?.passed === true && record.ci.anyTestSelected },
  { name: "AutomateCLI verify (Verified)", positive: record => record.verify?.status === "verified" },
];

function gateFor(records: GradedRecord[]) {
  const runs = records.filter(record => analysable(record) && record.change?.hasPatch && record.verify?.usable);
  const matrix = (judge: Judge) => {
    const tp = count(runs, r => judge.positive(r) && resolved(r)), fp = count(runs, r => judge.positive(r) && !resolved(r));
    const fn = count(runs, r => !judge.positive(r) && resolved(r)), tn = count(runs, r => !judge.positive(r) && !resolved(r));
    return { judge: judge.name, tp, fp, fn, tn, agreement: rate(tp + tn, runs.length), falseVerifiedRate: rate(fp, fp + tn), precision: rate(tp, tp + fp), recall: rate(tp, tp + fn) };
  };
  const unresolved = runs.filter(r => !resolved(r));
  const ci = JUDGES[1], verify = JUDGES[3];
  const ciOnly = count(unresolved, r => ci.positive(r) && !verify.positive(r)), verifyOnly = count(unresolved, r => verify.positive(r) && !ci.positive(r));
  return {
    runs: runs.length, resolved: count(runs, resolved), unresolved: unresolved.length,
    judges: JUDGES.map(matrix),
    verdictByResolved: (["verified", "needs_attention", "blocked"] as const).map(status => ({ status, resolved: count(runs, r => r.verify!.status === status && resolved(r)), unresolved: count(runs, r => r.verify!.status === status && !resolved(r)) })),
    unresolvedCiPassedVerifyDidNot: ciOnly, unresolvedVerifyVerifiedCiDidNot: verifyOnly, ciVsVerifyMcNemarP: mcnemarExactP(ciOnly, verifyOnly),
    ciPassesWithNoTestSelected: count(runs, r => r.ci?.passed === true && !r.ci.anyTestSelected),
  };
}

export function summarize(records: GradedRecord[], meta: SummaryMeta) {
  const byCondition = Object.fromEntries(CONDITION_NAMES.map(condition => {
    const runs = records.filter(record => record.condition === condition), used = meta.graded ? runs.filter(analysable) : runs.filter(record => record.valid);
    const invalidByStage: Record<string, number> = {};
    for (const record of runs.filter(item => !item.valid)) { const stage = record.invalidStage ?? "unknown"; invalidByStage[stage] = (invalidByStage[stage] ?? 0) + 1; }
    const verdicts = { verified: 0, needs_attention: 0, blocked: 0, unusable: 0, notRun: 0 };
    for (const record of used) { if (!record.verify?.ran) verdicts.notRun++; else if (!record.verify.usable) verdicts.unusable++; else verdicts[record.verify.status!]++; }
    const usage = runs.reduce((sum, r) => ({ agentCalls: sum.agentCalls + r.usage.agentCalls, modelCalls: sum.modelCalls + r.usage.modelCalls, reviewCalls: sum.reviewCalls + r.usage.reviewCalls, estimatedUsd: sum.estimatedUsd + (r.usage.estimatedUsd ?? 0) }), { agentCalls: 0, modelCalls: 0, reviewCalls: 0, estimatedUsd: 0 });
    return [condition, {
      runs: runs.length, valid: count(runs, r => r.valid), gradedValid: used.length, invalid: count(runs, r => !r.valid), invalidByStage,
      resolved: rate(count(used, resolved), used.length), resolvedInvalidAsFail: rate(count(used, resolved), runs.length),
      agentClaims: rate(count(used, r => r.agentClaim === true), used.length), noPatch: count(used, r => !r.change?.hasPatch),
      ciPass: rate(count(used.filter(r => r.ci), r => r.ci!.passed), count(used, r => r.ci !== null)),
      ciNoTestSelected: count(used, r => r.ci !== null && !r.ci.anyTestSelected),
      meanAttempts: mean(used.map(r => r.change?.attempts ?? 0)), meanSeconds: (mean(used.map(r => r.timings.totalMs)) ?? NaN) / 1000,
      testWeakeningFlagged: count(used, r => r.weakening.length > 0), verdicts, usage,
    }];
  })) as Record<ConditionName, any>;

  // B. Paired by instance: both runs valid and graded.
  const instanceIds = [...new Set(records.map(record => record.instanceId))].sort();
  const cell = (id: string, condition: ConditionName) => records.find(record => record.instanceId === id && record.condition === condition);
  const pairs = instanceIds.flatMap(id => { const a = cell(id, "agent-alone"), l = cell(id, "loop"); return a && l && analysable(a) && analysable(l) ? [{ id, repo: a.repo, alone: resolved(a), loop: resolved(l) }] : []; });
  const b = count(pairs, p => p.alone && !p.loop), c = count(pairs, p => !p.alone && p.loop), both = count(pairs, p => p.alone && p.loop), neither = count(pairs, p => !p.alone && !p.loop);
  const sensitivity = instanceIds.map(id => ({ a: cell(id, "agent-alone"), l: cell(id, "loop") })).filter(p => p.a && p.l);
  const loopUplift = {
    pairs: pairs.length, onlyAgentAlone: b, onlyLoop: c, both, neither,
    agentAloneRate: rate(count(pairs, p => p.alone), pairs.length), loopRate: rate(count(pairs, p => p.loop), pairs.length),
    meanDifference: pairs.length ? (c - b) / pairs.length : null, mcnemarExactP: mcnemarExactP(b, c),
    sensitivityInvalidAsUnresolved: { instances: sensitivity.length, agentAlone: rate(count(sensitivity, p => analysable(p.a!) && resolved(p.a!)), sensitivity.length), loop: rate(count(sensitivity, p => analysable(p.l!) && resolved(p.l!)), sensitivity.length) },
  };

  const knownRepo = (record: GradedRecord) => !unverifiedRepos.has(record.repo);
  const gate = {
    ...gateFor(records), patchRunsWithoutUsableVerdict: count(records.filter(r => analysable(r) && r.change?.hasPatch), r => !r.verify?.usable),
    byCondition: Object.fromEntries(CONDITION_NAMES.map(condition => [condition, gateFor(records.filter(r => r.condition === condition))])),
    withoutUnverifiedRepos: gateFor(records.filter(knownRepo)),
  };
  const repos = [...new Set(records.map(r => r.repo))].sort().map(repo => {
    const rows = records.filter(r => r.repo === repo && analysable(r));
    return { repo, status: LAYOUTS.find(l => l.repo === repo)?.status ?? "unknown", runs: rows.length, resolvedAgentAlone: count(rows, r => r.condition === "agent-alone" && resolved(r)), resolvedLoop: count(rows, r => r.condition === "loop" && resolved(r)), ciNoTestSelected: count(rows, r => r.ci !== null && !r.ci.anyTestSelected) };
  });
  const invalidRuns = records.filter(r => !r.valid).map(r => ({ key: r.key, stage: r.invalidStage, reason: r.invalidReason }));
  return { pilot: meta.pilot, meta, runsRecorded: records.length, runsPlanned: meta.planned, runsNotRun: meta.planned - records.length, byCondition, loopUplift, gate, repos, invalidRuns };
}
export type Summary = ReturnType<typeof summarize>;

const pct = (value: Rate) => value.rate === null ? "n/a" : `${value.k}/${value.n} (${(value.rate * 100).toFixed(0)}%, 95% CI ${(value.low! * 100).toFixed(0)}-${(value.high! * 100).toFixed(0)}%)`;
const num = (value: number | null | undefined, digits = 1) => value === null || value === undefined || Number.isNaN(value) ? "n/a" : value.toFixed(digits);
const table = (head: string[], rows: string[][]) => [`| ${head.join(" | ")} |`, `| ${head.map(() => "---").join(" | ")} |`, ...rows.map(row => `| ${row.join(" | ")} |`)].join("\n");

export function renderSummary(summary: Summary): string {
  const { meta } = summary, lines: string[] = [];
  lines.push(`# SWE-bench evaluation summary${summary.pilot ? " (PILOT)" : ""}`, "");
  if (summary.pilot) lines.push("This is a pilot run. It is not the registered evaluation and must not be cited as its result.", "");
  if (!meta.graded) lines.push("These runs have not been graded by the official harness yet. Resolved rates and gate accuracy need `grade`; only counts that do not depend on it are shown.", "");
  lines.push(`- Model: ${meta.model || "none configured"}`, `- Started: ${meta.startedAt}`, `- AutomateCLI commit: ${meta.automatecliSha}`, `- Protocol SHA-256: ${meta.protocolSha256}`, `- Dataset file SHA-256: ${meta.datasetSha256}`,
    `- swebench version: ${meta.swebenchVersion ?? "not recorded"}`, `- Loop max attempts: ${meta.maxAttempts}`, `- Runs recorded: ${summary.runsRecorded} of ${summary.runsPlanned} planned${summary.runsNotRun ? ` (${summary.runsNotRun} not run)` : ""}`);
  if (meta.stoppedEarly) lines.push(`- Stopped early: ${meta.stoppedEarly}`);
  if (meta.budget) lines.push(`- Usage: ${JSON.stringify(meta.budget)}`);
  const row = (label: string, pick: (c: any) => string) => [label, ...CONDITION_NAMES.map(condition => pick(summary.byCondition[condition]))];
  lines.push("", "## Per condition", "", "Rates use valid, graded runs. Invalid runs are counted separately and never retried.", "");
  lines.push(table(["", ...CONDITION_NAMES], [
    row("Runs recorded", c => String(c.runs)), row("Valid", c => String(c.valid)),
    row("Invalid or not graded", c => `${c.invalid}${Object.keys(c.invalidByStage).length ? ` (${Object.entries(c.invalidByStage).map(([stage, n]) => `${stage}: ${n}`).join(", ")})` : ""}`),
    row("Resolved by the official harness (primary)", c => meta.graded ? pct(c.resolved) : "not graded"),
    row("Resolved, invalid runs counted as unresolved", c => meta.graded ? pct(c.resolvedInvalidAsFail) : "not graded"),
    row("Agent claims success", c => pct(c.agentClaims)), row("No patch produced", c => String(c.noPatch)),
    row("CI-style tests pass (runs with a patch)", c => pct(c.ciPass)), row("CI-style pass with no test selected", c => String(c.ciNoTestSelected)),
    row("Mean attempts", c => num(c.meanAttempts, 2)), row("Mean wall time (s)", c => num(c.meanSeconds)), row("Test-weakening flagged", c => String(c.testWeakeningFlagged)),
    row("Verify verdicts (Verified / Needs attention / Blocked)", c => `${c.verdicts.verified} / ${c.verdicts.needs_attention} / ${c.verdicts.blocked}`),
    row("Verify unusable or not run", c => `${c.verdicts.unusable} / ${c.verdicts.notRun}`),
    row("Agent calls / model calls / review calls", c => `${c.usage.agentCalls} / ${c.usage.modelCalls} / ${c.usage.reviewCalls}`),
  ]), "");
  if (meta.graded) {
    const u = summary.loopUplift;
    lines.push("## B. Loop uplift (paired by instance)", "", `Instances with both runs valid and graded: ${u.pairs}. Only agent-alone resolved (b): ${u.onlyAgentAlone}. Only the loop resolved (c): ${u.onlyLoop}. Both: ${u.both}. Neither: ${u.neither}.`,
      `Agent-alone: ${pct(u.agentAloneRate)}. Loop: ${pct(u.loopRate)}. Mean difference (loop minus alone): ${u.meanDifference === null ? "n/a" : (u.meanDifference * 100).toFixed(1) + " points"}. Exact McNemar p: ${num(u.mcnemarExactP, 4)}.`,
      `Sensitivity, invalid runs counted as unresolved (${u.sensitivityInvalidAsUnresolved.instances} instances): agent-alone ${pct(u.sensitivityInvalidAsUnresolved.agentAlone)}, loop ${pct(u.sensitivityInvalidAsUnresolved.loop)}.`, "");
    const g = summary.gate;
    const judges = (rows: typeof g.judges) => table(["Judge", "Agreement", "False-verified rate (calls good, not resolved)", "Precision", "Recall"], rows.map(j => [j.judge, pct(j.agreement), pct(j.falseVerifiedRate), pct(j.precision), pct(j.recall)]));
    lines.push("## A. Gate accuracy against the official harness", "", `Patches judged: ${g.runs} (${g.resolved} resolved, ${g.unresolved} not). Patch runs without a usable verify verdict: ${g.patchRunsWithoutUsableVerdict}. Truth is the harness's resolved result.`, "", judges(g.judges), "");
    lines.push(table(["Verify verdict", "Resolved", "Not resolved"], g.verdictByResolved.map(r => [r.status.replace("_", " "), String(r.resolved), String(r.unresolved)])), "");
    lines.push(`Among the ${g.unresolved} patches that were not resolved: CI-style passed but verify did not say Verified on ${g.unresolvedCiPassedVerifyDidNot}; verify said Verified but CI-style did not pass on ${g.unresolvedVerifyVerifiedCiDidNot}. Exact McNemar p for verify against CI-style on these: ${num(g.ciVsVerifyMcNemarP, 4)}. CI-style passes with no test selected: ${g.ciPassesWithNoTestSelected}.`, "");
    for (const condition of CONDITION_NAMES) lines.push(`### ${condition} only`, "", `Patches judged: ${g.byCondition[condition].runs}.`, "", judges(g.byCondition[condition].judges), "");
    lines.push("### Without repositories whose test command or mapping is unverified", "", `Patches judged: ${g.withoutUnverifiedRepos.runs}.`, "", judges(g.withoutUnverifiedRepos.judges), "");
  }
  lines.push("## By repository", "", table(["Repository", "Check status", "Graded runs", "Resolved (agent-alone)", "Resolved (loop)", "CI-style with no test selected"], summary.repos.map(r => [r.repo, r.status, String(r.runs), String(r.resolvedAgentAlone), String(r.resolvedLoop), String(r.ciNoTestSelected)])), "");
  if (summary.invalidRuns.length) lines.push("## Invalid runs", "", table(["Run", "Stage", "Reason"], summary.invalidRuns.map(r => [r.key, r.stage ?? "", (r.reason ?? "").replace(/\s+/g, " ").replaceAll("|", "\\|").slice(0, 300)])), "");
  return lines.join("\n") + "\n";
}
