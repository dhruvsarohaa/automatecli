// Turns task-run records into numbers, tables and the pre-registered decision. Everything here is computed from the records alone.
import { rate, signTestP, type Rate } from "../summary";
import { ARMS, ARM_NUMBER, type Arm } from "./arms";
import { DEFAULT_DECISION, type DecisionConstants } from "./protocol";
import type { TaskRunRecord } from "./runner";

export type SummaryMeta = {
  pilot: boolean; planned: number; excludedSequences: { id: string; reason: string }[]; stoppedEarly?: string; model: string; reviewer: string;
  repeats: number; maxAttempts: number; startedAt: string; protocolSha256: string; automatecliSha: string;
};

const mean = (values: number[]) => values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
const median = (values: number[]) => { if (!values.length) return null; const sorted = [...values].sort((a, b) => a - b), mid = sorted.length >> 1; return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2; };
const count = <T,>(items: T[], test: (item: T) => boolean) => items.filter(test).length;

/** A record that can be analysed: valid, free of leaks, and scored. */
export const analysable = (record: TaskRunRecord) => record.valid && !record.leakSuspected && record.functionalPassed !== null;
const cellKey = (record: TaskRunRecord) => `${record.sequenceId}__${record.taskId}`;
const pairKey = (record: TaskRunRecord) => `${record.sequenceId}__${record.taskId}__${record.repeat}`;

export type Comparison = {
  metric: string;
  against: Arm;
  cells: number;
  meanDifference: number | null;
  better: number; worse: number; tied: number;
  signTestP: number | null;
  /** Run-level pairs (same sequence, task and repeat; both valid). Exact McNemar: only the discordant pairs matter. */
  pairs: number; onlyOwn: number; onlyOther: number; both: number; neither: number; mcnemarP: number | null;
  rows: { cell: string; own: Rate; other: Rate; difference: number }[];
};

type Binary = (record: TaskRunRecord) => boolean | null;

/** Arm 2 minus another arm on a binary metric, over later-task runs. `ownFilter` narrows arm 2's runs (the per-protocol view). */
export function compare(records: TaskRunRecord[], against: Arm, metric: string, value: Binary, ownFilter: (record: TaskRunRecord) => boolean = () => true): Comparison {
  const used = (arm: Arm, filter: (record: TaskRunRecord) => boolean) => records.filter(record => record.arm === arm && record.role === "later" && analysable(record) && value(record) !== null && filter(record));
  const own = used("own-memory", ownFilter), other = used(against, () => true);
  const cells = [...new Set([...own, ...other].map(cellKey))].sort();
  const rows = cells.flatMap(cell => {
    const a = own.filter(record => cellKey(record) === cell), b = other.filter(record => cellKey(record) === cell);
    if (!a.length || !b.length) return [];
    const ra = rate(count(a, record => value(record) === true), a.length), rb = rate(count(b, record => value(record) === true), b.length);
    return [{ cell, own: ra, other: rb, difference: ra.rate! - rb.rate! }];
  });
  const better = count(rows, row => row.difference > 1e-9), worse = count(rows, row => row.difference < -1e-9);
  const otherByPair = new Map(other.map(record => [pairKey(record), record]));
  let onlyOwn = 0, onlyOther = 0, both = 0, neither = 0;
  for (const record of own) {
    const partner = otherByPair.get(pairKey(record));
    if (!partner) continue;
    const a = value(record) === true, b = value(partner) === true;
    if (a && b) both++; else if (a) onlyOwn++; else if (b) onlyOther++; else neither++;
  }
  return {
    metric, against, cells: rows.length, meanDifference: mean(rows.map(row => row.difference)), better, worse, tied: rows.length - better - worse, signTestP: signTestP(better, worse),
    pairs: onlyOwn + onlyOther + both + neither, onlyOwn, onlyOther, both, neither, mcnemarP: signTestP(onlyOwn, onlyOther), rows,
  };
}

export type Decision = {
  outcome: "returns-to-pitch" | "stays-experimental" | "pilot-no-decision";
  /** Why memory stays experimental, as one label. */
  reason: "positive-result" | "pilot" | "incomplete-series" | "too-few-cells" | "negative-result" | "no-headroom" | "memory-not-recalled" | "invalid-share-gap" | "size-mismatch" | "no-effect-found";
  statement: string;
  conditions: { id: string; label: string; ok: boolean; detail: string }[];
  number: null | { noMemory: number | null; ownMemory: number | null; otherMemory: number | null; ownMinusNone: number | null; ownMinusOther: number | null; pOwnVsNone: number | null; pOwnVsOther: number | null; cellsOwnVsNone: number; cellsOwnVsOther: number };
};

const pct = (value: Rate | number | null) => { const v = typeof value === "number" ? value : value?.rate ?? null; return v === null ? "n/a" : `${(v * 100).toFixed(0)}%`; };
const points = (value: number | null) => value === null ? "n/a" : `${value >= 0 ? "+" : ""}${(value * 100).toFixed(1)} points`;
const num = (value: number | null | undefined, digits = 1) => value === null || value === undefined || Number.isNaN(value) ? "n/a" : value.toFixed(digits);

export function summarizeMemory(records: TaskRunRecord[], meta: SummaryMeta, decision: DecisionConstants = DEFAULT_DECISION) {
  const byArm = Object.fromEntries(ARMS.map(arm => {
    const runs = records.filter(record => record.arm === arm);
    const used = runs.filter(analysable), later = used.filter(record => record.role === "later");
    const invalidByStage: Record<string, number> = {};
    for (const record of runs.filter(item => !item.valid)) invalidByStage[record.invalidStage ?? "unknown"] = (invalidByStage[record.invalidStage ?? "unknown"] ?? 0) + 1;
    const laterRuns = runs.filter(record => record.role === "later");
    const chars = later.map(record => record.memory.recalled?.chars ?? 0);
    return [arm, {
      arm, armNumber: ARM_NUMBER[arm], runs: runs.length, valid: used.length, invalid: runs.length - used.length, invalidByStage, invalidShare: runs.length ? (runs.length - used.length) / runs.length : null,
      leakSuspected: count(runs, record => record.leakSuspected),
      laterRuns: laterRuns.length, laterValid: later.length,
      adherence: rate(count(later, record => record.conventionPassed === true), later.length),
      adherenceInvalidAsFail: rate(count(later, record => record.conventionPassed === true), laterRuns.length),
      conditionalAdherence: rate(count(later.filter(record => record.functionalPassed), record => record.conventionPassed === true), count(later, record => record.functionalPassed === true)),
      functionalPass: rate(count(used, record => record.functionalPassed === true), used.length),
      functionalPassLater: rate(count(later, record => record.functionalPassed === true), later.length),
      visiblePass: rate(count(used, record => record.visible?.passed === true), used.length),
      noPatch: count(used, record => !record.change?.hasPatch),
      reviewedClean: count(used, record => record.change?.reviewedClean === true),
      meanAttempts: mean(used.map(record => record.change?.attempts ?? 0)),
      meanSeconds: (mean(used.map(record => record.timings.totalMs)) ?? NaN) / 1000,
      recalled: {
        laterRunsWithRunMemory: count(later, record => (record.memory.recalled?.runFactCount ?? 0) > 0),
        conventionRecalled: rate(count(later, record => record.memory.conventionRecalled), later.length),
        meanChars: mean(chars), medianChars: median(chars), meanApproxTokens: mean(chars) === null ? null : Math.ceil(mean(chars)! / 4),
      },
    }];
  })) as Record<Arm, any>;

  const later = (arm: Arm) => records.filter(record => record.arm === arm && record.role === "later" && analysable(record));
  const adherence = (record: TaskRunRecord) => record.conventionPassed;
  const comparisons = {
    adherence: { vsNone: compare(records, "no-memory", "Convention adherence", adherence), vsOther: compare(records, "other-memory", "Convention adherence", adherence) },
    perProtocol: {
      vsNone: compare(records, "no-memory", "Convention adherence, arm 2 runs that recalled the convention", adherence, record => record.memory.conventionRecalled),
      vsOther: compare(records, "other-memory", "Convention adherence, arm 2 runs that recalled the convention", adherence, record => record.memory.conventionRecalled),
    },
    functionalLater: { vsNone: compare(records, "no-memory", "Task success (later tasks)", record => record.functionalPassed), vsOther: compare(records, "other-memory", "Task success (later tasks)", record => record.functionalPassed) },
  };
  // Sensitivity: every invalid later-task run counts as a failure.
  const invalidAsFail = Object.fromEntries(ARMS.map(arm => [arm, byArm[arm].adherenceInvalidAsFail]));

  // Size of recalled memory, matched run by run: arm 3 against arm 2 for the same sequence, task and repeat.
  const ownByPair = new Map(later("own-memory").map(record => [pairKey(record), record]));
  const ratios = later("other-memory").flatMap(record => {
    const own = ownByPair.get(pairKey(record));
    const ownChars = own?.memory.recalled?.chars ?? 0;
    return own && ownChars > 0 ? [{ pair: pairKey(record), ownChars, otherChars: record.memory.recalled?.chars ?? 0, ratio: (record.memory.recalled?.chars ?? 0) / ownChars }] : [];
  });
  const size = { matchedRuns: ratios.length, medianRatio: median(ratios.map(item => item.ratio)), meanOwnChars: mean(ratios.map(item => item.ownChars)), meanOtherChars: mean(ratios.map(item => item.otherChars)), rows: ratios };
  const memoryPresent = byArm["own-memory"].recalled.conventionRecalled as Rate;

  const decisionResult = decide({ records, meta, byArm, comparisons, size, memoryPresent }, decision);
  const invalidRuns = records.filter(record => !record.valid).map(record => ({ key: record.key, stage: record.invalidStage, reason: record.invalidReason }));
  return {
    pilot: meta.pilot, meta, decisionConstants: decision, runsRecorded: records.length, runsPlanned: meta.planned, runsNotRun: meta.planned - records.length,
    byArm, comparisons, invalidAsFail, size, memoryPresent, decision: decisionResult, invalidRuns,
  };
}

export type MemorySummary = ReturnType<typeof summarizeMemory>;

function decide(input: { records: TaskRunRecord[]; meta: SummaryMeta; byArm: Record<Arm, any>; comparisons: MemorySummary["comparisons"]; size: { medianRatio: number | null; matchedRuns: number }; memoryPresent: Rate }, c: DecisionConstants): Decision {
  const { meta, byArm, comparisons, size, memoryPresent } = input;
  const none = comparisons.adherence.vsNone, other = comparisons.adherence.vsOther;
  const complete = !meta.stoppedEarly && input.records.length === meta.planned && meta.planned > 0;
  const cellsOk = none.cells >= c.minimumCells && other.cells >= c.minimumCells;
  const marginOk = (none.meanDifference ?? -1) >= c.margin && (other.meanDifference ?? -1) >= c.margin;
  const testOk = none.signTestP !== null && other.signTestP !== null && none.signTestP < c.alpha && other.signTestP < c.alpha && (none.meanDifference ?? 0) > 0 && (other.meanDifference ?? 0) > 0;
  const arm1 = byArm["no-memory"].adherence as Rate;
  const headroomOk = arm1.rate !== null && arm1.rate < c.headroomCeiling;
  const presentOk = memoryPresent.rate !== null && memoryPresent.rate >= c.memoryPresentFloor;
  const sizeOk = size.medianRatio !== null && size.medianRatio >= c.sizeRatioFloor && size.medianRatio <= c.sizeRatioCeiling;
  const shares = ARMS.map(arm => byArm[arm].invalidShare as number | null).filter((value): value is number => value !== null);
  const gap = shares.length ? Math.max(...shares) - Math.min(...shares) : null;
  const gapOk = gap !== null && gap <= c.invalidShareGap;
  const conditions = [
    { id: "registered-complete", label: "Registered, complete series", ok: !meta.pilot && complete, detail: meta.pilot ? "pilot run" : meta.stoppedEarly ? `stopped early: ${meta.stoppedEarly}` : complete ? "all planned runs recorded" : `${input.records.length} of ${meta.planned} planned runs recorded` },
    { id: "cells", label: `At least ${c.minimumCells} analysable cells in both comparisons`, ok: cellsOk, detail: `${none.cells} vs no memory, ${other.cells} vs other memory` },
    { id: "margin", label: `Arm 2 ahead of arm 1 and of arm 3 by at least ${points(c.margin)}`, ok: marginOk, detail: `${points(none.meanDifference)} vs no memory, ${points(other.meanDifference)} vs other memory` },
    { id: "test", label: `Exact sign test over cells, p below ${c.alpha}, in arm 2's favour, for both`, ok: testOk, detail: `p = ${num(none.signTestP, 3)} vs no memory (${none.better} better, ${none.worse} worse, ${none.tied} tied); p = ${num(other.signTestP, 3)} vs other memory (${other.better} better, ${other.worse} worse, ${other.tied} tied)` },
    { id: "headroom", label: `Arm 1 adherence below ${pct(c.headroomCeiling)}`, ok: headroomOk, detail: `arm 1 adherence ${pct(arm1)}` },
    { id: "memory-present", label: `Arm 2 recalled the convention in at least ${pct(c.memoryPresentFloor)} of later runs`, ok: presentOk, detail: `${memoryPresent.k} of ${memoryPresent.n}` },
    { id: "size", label: `Median arm 3 to arm 2 recalled size between ${c.sizeRatioFloor} and ${c.sizeRatioCeiling}`, ok: sizeOk, detail: size.medianRatio === null ? "no matched runs" : `median ratio ${num(size.medianRatio, 2)} over ${size.matchedRuns} matched run(s)` },
    { id: "invalid-gap", label: `Invalid share differs between arms by at most ${points(c.invalidShareGap)}`, ok: gapOk, detail: gap === null ? "no runs" : `largest gap ${points(gap)}` },
  ];
  const number = { noMemory: arm1.rate, ownMemory: (byArm["own-memory"].adherence as Rate).rate, otherMemory: (byArm["other-memory"].adherence as Rate).rate, ownMinusNone: none.meanDifference, ownMinusOther: other.meanDifference, pOwnVsNone: none.signTestP, pOwnVsOther: other.signTestP, cellsOwnVsNone: none.cells, cellsOwnVsOther: other.cells };
  const negative = (none.signTestP !== null && none.signTestP < c.alpha && (none.meanDifference ?? 0) < 0) || (other.signTestP !== null && other.signTestP < c.alpha && (other.meanDifference ?? 0) < 0);
  const failed = conditions.filter(condition => !condition.ok);
  let reason: Decision["reason"], outcome: Decision["outcome"], statement: string;
  if (!failed.length) {
    outcome = "returns-to-pitch"; reason = "positive-result";
    statement = `Memory returns to the pitch with its number: on later tasks arm 2 followed the convention in ${pct(number.ownMemory)} of runs, against ${pct(number.noMemory)} with no memory and ${pct(number.otherMemory)} with memory from another repository (paired by task: ${points(number.ownMinusNone)} and ${points(number.ownMinusOther)}; exact sign test p = ${num(number.pOwnVsNone, 3)} and ${num(number.pOwnVsOther, 3)}). Model ${meta.model}, reviewer ${meta.reviewer}.`;
  } else {
    outcome = meta.pilot ? "pilot-no-decision" : "stays-experimental";
    reason = meta.pilot ? "pilot" : !conditions[0].ok ? "incomplete-series" : !cellsOk ? "too-few-cells" : negative ? "negative-result" : !headroomOk ? "no-headroom" : !presentOk ? "memory-not-recalled" : !gapOk ? "invalid-share-gap" : !sizeOk ? "size-mismatch" : "no-effect-found";
    const why: Record<Decision["reason"], string> = {
      "positive-result": "", "pilot": "This is a pilot run. It never produces a decision.",
      "incomplete-series": "The series is not complete, so it cannot decide.", "too-few-cells": "Too few cells could be compared.",
      "negative-result": "Memory made the agent follow the convention less often than a control, with p below the alpha.",
      "no-headroom": "Arm 1 already followed the convention almost always, so there was no room to show an improvement.",
      "memory-not-recalled": "Arm 2's memory did not carry the convention into most later runs, so the app's recall did not deliver it.",
      "invalid-share-gap": "The arms lost different shares of runs as invalid, so they are not comparable.",
      "size-mismatch": "Arm 3's recalled memory was not about the same size as arm 2's, so the control does not isolate content from amount.",
      "no-effect-found": "No effect was found with this model and these sequences. That is not the same as no effect.",
    };
    statement = `${meta.pilot ? "Pilot: no decision." : "Memory stays experimental."} ${why[reason]} Failed: ${failed.map(condition => condition.label).join("; ")}.`;
  }
  return { outcome, reason, statement, conditions, number };
}

const table = (head: string[], rows: string[][]) => [`| ${head.join(" | ")} |`, `| ${head.map(() => "---").join(" | ")} |`, ...rows.map(row => `| ${row.join(" | ")} |`)].join("\n");
const ratePct = (value: Rate) => value.rate === null ? "n/a" : `${value.k}/${value.n} (${(value.rate * 100).toFixed(0)}%, 95% CI ${(value.low! * 100).toFixed(0)}-${(value.high! * 100).toFixed(0)}%)`;

export function renderMemorySummary(summary: MemorySummary): string {
  const { meta } = summary;
  const lines: string[] = [];
  lines.push(`# Memory evaluation summary${summary.pilot ? " (PILOT)" : ""}`, "");
  if (summary.pilot) lines.push("This is a pilot run. It is not the registered evaluation and must not be cited as its result.", "");
  lines.push("## Decision", "", `**${summary.decision.outcome === "returns-to-pitch" ? "Memory returns to the pitch" : summary.decision.outcome === "pilot-no-decision" ? "Pilot: no decision" : "Memory stays experimental"}**`, "", summary.decision.statement, "");
  lines.push(table(["Condition", "Met", "Detail"], summary.decision.conditions.map(condition => [condition.label, condition.ok ? "yes" : "no", condition.detail])), "");
  lines.push("The local SQLite journal stays whatever this outcome is. Graphiti/Neo4j is an optional add-on until it is tested the same way.", "");
  lines.push(`- Model: ${meta.model || "none configured"}; change-run reviewer: ${meta.reviewer || "none"}`, `- Started: ${meta.startedAt}`, `- AutomateCLI commit: ${meta.automatecliSha}`, `- Protocol SHA-256: ${meta.protocolSha256}`,
    `- Repeats per sequence and arm: ${meta.repeats}; max attempts per task: ${meta.maxAttempts}`,
    `- Task runs recorded: ${summary.runsRecorded} of ${summary.runsPlanned} planned${summary.runsNotRun ? ` (${summary.runsNotRun} not run)` : ""}`);
  if (meta.stoppedEarly) lines.push(`- Stopped early: ${meta.stoppedEarly}`);
  if (meta.excludedSequences.length) lines.push(`- Sequences excluded before any run: ${meta.excludedSequences.map(item => `${item.id} (${item.reason})`).join("; ")}`);
  lines.push("", "## Per arm", "", "Rates use valid, leak-free, scored runs. Invalid runs are counted separately and never retried.", "");
  const row = (label: string, pick: (arm: any) => string) => [label, ...ARMS.map(arm => pick(summary.byArm[arm]))];
  lines.push(table(["", "1 no-memory", "2 own-memory", "3 other-memory"], [
    row("Task runs recorded", a => String(a.runs)), row("Valid", a => String(a.valid)),
    row("Invalid", a => `${a.invalid}${Object.keys(a.invalidByStage).length ? ` (${Object.entries(a.invalidByStage).map(([stage, n]) => `${stage}: ${n}`).join(", ")})` : ""}`),
    row("Convention adherence, later tasks (primary)", a => ratePct(a.adherence)),
    row("Adherence with invalid later runs counted as fails", a => ratePct(a.adherenceInvalidAsFail)),
    row("Adherence among functionally correct later runs", a => ratePct(a.conditionalAdherence)),
    row("Task success, later tasks", a => ratePct(a.functionalPassLater)), row("Task success, all tasks", a => ratePct(a.functionalPass)),
    row("Visible tests pass", a => ratePct(a.visiblePass)), row("No patch produced", a => String(a.noPatch)),
    row("Clean review of the candidate", a => String(a.reviewedClean)), row("Mean attempts", a => num(a.meanAttempts, 2)),
    row("Later runs that recalled any earlier run", a => `${a.recalled.laterRunsWithRunMemory} of ${a.laterValid}`),
    row("Later runs whose recalled memory names the convention", a => ratePct(a.recalled.conventionRecalled)),
    row("Recalled memory per later run (mean chars / approx tokens)", a => `${num(a.recalled.meanChars, 0)} / ${a.recalled.meanApproxTokens ?? "n/a"}`),
  ]), "");
  const size = summary.size;
  lines.push(`Recalled size, arm 3 against arm 2 for matched runs: median ratio ${num(size.medianRatio, 2)} over ${size.matchedRuns} run(s); mean ${num(size.meanOwnChars, 0)} chars in arm 2 and ${num(size.meanOtherChars, 0)} in arm 3.`, "");
  const section = (title: string, pair: { vsNone: Comparison; vsOther: Comparison }) => {
    lines.push(`## ${title}`, "");
    lines.push(table(["Comparison", "Cells", "Mean difference", "Better / worse / tied", "Exact sign test p (cells)", "Run pairs", "Only arm 2 / only other", "Exact McNemar p (runs)"],
      [pair.vsNone, pair.vsOther].map(item => [`arm 2 minus ${item.against === "no-memory" ? "arm 1" : "arm 3"}`, String(item.cells), points(item.meanDifference), `${item.better} / ${item.worse} / ${item.tied}`, num(item.signTestP, 3), String(item.pairs), `${item.onlyOwn} / ${item.onlyOther}`, num(item.mcnemarP, 3)])), "");
  };
  section("Convention adherence, paired by sequence-task (primary)", summary.comparisons.adherence);
  lines.push("Per cell (arm 2 against arm 1):", "", table(["Cell", "Arm 2", "Arm 1", "Difference"], summary.comparisons.adherence.vsNone.rows.map(item => [item.cell, ratePct(item.own), ratePct(item.other), points(item.difference)])), "");
  lines.push("Per cell (arm 2 against arm 3):", "", table(["Cell", "Arm 2", "Arm 3", "Difference"], summary.comparisons.adherence.vsOther.rows.map(item => [item.cell, ratePct(item.own), ratePct(item.other), points(item.difference)])), "");
  section("Per-protocol view: only arm 2 runs that recalled the convention", summary.comparisons.perProtocol);
  section("Task success on later tasks", summary.comparisons.functionalLater);
  if (summary.invalidRuns.length) lines.push("## Invalid runs", "", table(["Run", "Stage", "Reason"], summary.invalidRuns.map(item => [item.key, item.stage ?? "", (item.reason ?? "").replace(/\s+/g, " ").replaceAll("|", "\\|").slice(0, 300)])), "");
  return lines.join("\n") + "\n";
}
