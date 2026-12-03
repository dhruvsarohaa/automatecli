import { createHash } from "node:crypto";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import path from "node:path";
import { redact } from "./process";
import { recordedVerifyVerdict, verifyVerdict } from "./verification";
import { weakCheckReason } from "./check-strength";
import { endpointHost } from "./model-endpoint";
import type { CheckResult, IntegrityFlag, Run, ReviewerRecord, VerifyVerdict } from "./types";

export type EvidenceCheck = { index: number; command: string; args: string[]; exitCode: number | null; error: string | null; completedAt: string; outputSha256: string; logFile: string;
  /** Added without a schema bump. Why this check cannot fail on a bug (for example `git status`), or null when it may be a real test. */
  provesNothing?: string | null; runnerCapability?: import("./security-evidence").FindingCheckCapability };
export type Evidence = {
  schemaVersion: 1;
  tool: { name: string; version: string };
  createdAt: string;
  project: { name: string };
  runId: string;
  headRef: string; baseRef: string | null;
  baseSha: string; candidateSha: string; diffSha256: string | null;
  changedFiles: string[];
  baseline: { checks: EvidenceCheck[] };
  candidate: { checks: EvidenceCheck[] };
  review: {
    engine: string | null; policy: "required" | "best_effort"; reviewedSha: string | null; findings: { file: string; line: number | null; severity: string; body: string }[]; error: string | null;
    /** Added without a schema bump: readers of the earlier shape ignore it. Host only, never a URL path or a key. */
    reviewer: ReviewerRecord;
  };
  integrity: IntegrityFlag[];
  verdict: VerifyVerdict;
};
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

export function toolInfo(): { name: string; version: string } {
  try {
    const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    return { name: String(manifest.name), version: String(manifest.version) };
  } catch { return { name: "automatecli", version: "unknown" }; }
}

/** Pure: the same run data, tool and createdAt always give the same evidence. Raw check output is hashed, never embedded. */
export function buildEvidence(run: Run, options: { createdAt: string; tool: { name: string; version: string } }): Evidence {
  const checks = (results: CheckResult[], prefix: string): EvidenceCheck[] => results.map((check, index) => ({
    index: index + 1, command: check.command.command, args: check.command.args, exitCode: check.code, error: check.error ?? null,
    completedAt: check.at, outputSha256: sha256(check.output), logFile: `${prefix}-check-${index + 1}.log`,
    provesNothing: weakCheckReason(check.command) ?? null,
    ...(check.command.runnerCapability ? { runnerCapability: structuredClone(check.command.runnerCapability) } : {}),
  }));
  const verify = run.verify;
  return {
    schemaVersion: 1, tool: options.tool, createdAt: options.createdAt, project: { name: run.projectName }, runId: run.id,
    headRef: verify?.headRef ?? run.candidateSha, baseRef: verify?.baseRef ?? null,
    baseSha: run.baseSha, candidateSha: run.candidateSha, diffSha256: verify?.diffSha256 ?? null,
    changedFiles: [...run.changedFiles],
    baseline: { checks: checks(run.baseline?.checks ?? [], "baseline") },
    candidate: { checks: checks(run.checks, `candidate-${run.attempt}`) },
    review: {
      engine: verify?.reviewEngine ?? run.reviewEvidence?.engine ?? null, policy: run.settings.reviewPolicy === "best_effort" ? "best_effort" : "required",
      reviewedSha: run.reviewedSha || null, findings: run.findings.map(item => ({ file: item.file, line: item.line ?? null, severity: item.severity, body: item.body })), error: run.reviewError ?? null,
      reviewer: verify?.reviewer ?? { kind: verify?.reviewerKind ?? "saved-settings", engine: verify?.reviewEngine ?? run.reviewEvidence?.engine ?? null, model: run.reviewEvidence?.model ?? null, endpointHost: endpointHost(run.reviewEvidence?.endpoint) },
    },
    integrity: run.integrity?.flags ?? verify?.integrity ?? [], verdict: recordedVerifyVerdict(run) ?? verifyVerdict(run),
  };
}

const oneLine = (text: string, max = 300) => { const flat = text.replace(/\s+/g, " ").trim(); return flat.length > max ? flat.slice(0, max - 3) + "..." : flat; };
const code = (text: string) => { const flat = oneLine(text, 200), fence = "`".repeat((flat.match(/`+/g) ?? []).reduce((longest, run) => Math.max(longest, run.length), 0) + 1); return `${fence}${flat.startsWith("`") || flat.endsWith("`") ? ` ${flat} ` : flat}${fence}`; };
const cell = (text: string) => text.replace(/\|/g, "\\|");
const reviewerLabel = { local: "a model on this machine", hosted: "the hosted reviewer, by explicit opt-in", "saved-settings": "the reviewer in the app's saved settings" } as const;
const isLoopbackHost = (host: string) => /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host);
/** Says where the review went, in plain words, without ever implying a diff left the machine when it did not. */
function reviewerLines(review: Evidence["review"]): string[] {
  const { kind, engine, model, endpointHost: host } = review.reviewer;
  const details = [engine ? `engine ${code(engine)}` : "", model ? `model ${code(model)}` : "", host ? `host ${code(host)}` : ""].filter(Boolean).join(", ");
  const lines = [`Reviewer: ${kind}, ${reviewerLabel[kind]}${details ? ` (${details})` : ""}.`];
  const done = Boolean(review.reviewedSha);
  if (kind === "hosted") {
    const where = host ? `a hosted reviewer at ${code(host)}` : "a hosted reviewer (this engine does not report a host)";
    lines.push(done ? `The diff was sent to ${where}.` : `This run was set up to send the diff to ${where}, but the review did not complete.`);
  } else if (host && !isLoopbackHost(host)) {
    lines.push(done ? `The diff was sent to a hosted reviewer at ${code(host)}.` : `The configured reviewer is hosted at ${code(host)}; the review did not complete.`);
  } else if (kind === "local") lines.push("The diff stayed on this machine.");
  return [lines.join(" "), ""];
}
const title = { verified: "Verified", needs_attention: "Needs attention", blocked: "Blocked" } as const;

export function renderEvidenceMarkdown(evidence: Evidence): string {
  const outcome = (check?: EvidenceCheck) => !check ? "not run" : check.error ? "could not complete" : check.exitCode === 0 ? "pass" : `fail (exit ${check.exitCode ?? "none"})`;
  const rows = Math.max(evidence.baseline.checks.length, evidence.candidate.checks.length);
  const lines = [
    `## AutomateCLI verification: ${title[evidence.verdict.status]}`, "",
    ...evidence.verdict.reasons.map(reason => `- ${oneLine(reason, 600)}`), "",
    "### Checks", "",
    ...(rows ? ["| # | Command | Baseline | Candidate |", "| --- | --- | --- | --- |",
      ...Array.from({ length: rows }, (_, i) => {
        const shown = evidence.candidate.checks[i] ?? evidence.baseline.checks[i];
        return `| ${i + 1} | ${cell(code([shown.command, ...shown.args].join(" ")))}${shown.provesNothing ? " (proves nothing: cannot fail on a bug)" : ""} | ${outcome(evidence.baseline.checks[i])} | ${outcome(evidence.candidate.checks[i])} |`;
      })] : ["No checks were recorded."]), "",
    "### Review", "",
    evidence.review.error ? `Review did not complete: ${oneLine(evidence.review.error, 600)}`
      : evidence.review.reviewedSha ? `${evidence.review.engine ? `Engine ${code(evidence.review.engine)} reviewed` : "Reviewed"} commit ${code(evidence.review.reviewedSha)}. ${evidence.review.findings.length ? `${evidence.review.findings.length} finding(s):` : "No findings."}` : "Review did not run.",
    ...evidence.review.findings.map(item => `- ${code(item.file + (item.line ? `:${item.line}` : ""))} (${oneLine(item.severity, 40)}): ${oneLine(item.body)}`), "",
    ...reviewerLines(evidence.review),
    "### Test integrity", "",
    ...(evidence.integrity.length ? evidence.integrity.map(flag => `- ${code(flag.file)}: ${oneLine(flag.reason)}`) : ["No test files were deleted, renamed away or stripped of assertions."]), "",
    "### Provenance", "",
    `- Base: ${code(evidence.baseSha)}`,
    `- Candidate: ${code(evidence.candidateSha)} (from ${code(evidence.headRef)})`,
    `- Diff SHA-256: ${evidence.diffSha256 ? code(evidence.diffSha256) : "not recorded"} (of ${code("git diff --binary <base> <candidate>")})`,
    `- Changed files: ${evidence.changedFiles.length}`, "",
    `Generated by ${evidence.tool.name} ${evidence.tool.version} at ${evidence.createdAt}.`, "",
  ];
  return lines.join("\n");
}

/** Writes both files atomically so a reader never sees half of either. Secrets known to the process are redacted. */
export async function writeEvidence(directory: string, evidence: Evidence) {
  await mkdir(directory, { recursive: true });
  const files = { "evidence.json": JSON.stringify(JSON.parse(redact(JSON.stringify(evidence))), null, 2) + "\n", "evidence.md": redact(renderEvidenceMarkdown(evidence)) };
  for (const [name, text] of Object.entries(files)) {
    const temporary = path.join(directory, `${name}.tmp`);
    await writeFile(temporary, text, { mode: 0o600 });
    await rename(temporary, path.join(directory, name));
  }
  return { json: path.join(directory, "evidence.json"), markdown: path.join(directory, "evidence.md") };
}
