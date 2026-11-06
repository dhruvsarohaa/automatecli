import { createHash } from "node:crypto";
import { z } from "zod";
import { repositorySummarySchema, type DeclaredCommand, type RepositorySummary } from "./repository-summary";
import type { RepositoryAudit } from "./repository-audit";
import type { SourceDeclaration } from "./repository-symbols";
import type { TestRecord } from "./local-memory";

export type EvidenceBasis = "documented_intent" | "code_visible" | "configured_infrastructure" | "recorded_test" | "inspection";
export type ClaimReference = {
  id: string; basis: EvidenceBasis; commitSha: string; file?: string; startLine?: number; endLine?: number;
  symbol?: SourceDeclaration; quote?: string; qualification: string;
  test?: { recordId: string; runId: string; command: string; outcome: "passed" | "failed" | "incomplete"; at: string; stage: string; attempt: number };
};
export type ClaimEvidence = { path: string; text: string; status: "referenced" | "unverified"; basis: EvidenceBasis[]; references: ClaimReference[] };
export type ClaimAnnotation = { path: string; refs: string[] };
export const attributedSummarySchema = repositorySummarySchema.extend({ claimEvidence: z.array(z.strictObject({ path: z.string().min(1).max(250), refs: z.array(z.string().min(1).max(180)).max(4) })).max(140).optional() });
const id = (parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 20);
const recordedPrefix = "/gettingStarted/recordedChecks/";

function fileBasis(file: RepositoryAudit["files"][number]): EvidenceBasis {
  if (file.kind === "documentation") return "documented_intent";
  if (["manifest", "configuration"].includes(file.kind) || file.roles.includes("configuration") || /(?:^|\/)(?:infra|infrastructure|terraform|cdk|pulumi)(?:\/|\.)/i.test(file.path)) return "configured_infrastructure";
  return "code_visible";
}

export function buildEvidenceCatalog(audit: RepositoryAudit, readme?: { path: string; text: string }): ClaimReference[] {
  const catalog: ClaimReference[] = [];
  for (const file of audit.files) {
    if (!file.excerpt.trim()) continue;
    const basis = fileBasis(file);
    const qualification = basis === "documented_intent" ? "Documented intent; implementation and runtime behavior may differ." : basis === "configured_infrastructure" ? "Configuration is declared; provisioning, deployment and runtime availability are not established." : file.kind === "test" ? "Test source is visible; its presence is not a recorded execution result." : "Visible in committed code; runtime execution has not been established by this citation.";
    catalog.push({ id: `file-${id([audit.sha, file.path])}`, basis, commitSha: audit.sha, file: file.path, qualification: `${qualification} File-level citation; no specific symbol or section was selected.` });
    for (const section of file.sections) {
      if (!section.text.trim()) continue;
      const center = (section.startLine + section.endLine) / 2;
      const rank = { method: 0, function: 1, variable: 2, class: 3, type: 4 };
      const symbol = file.symbols?.filter(symbol => symbol.startLine <= section.endLine && symbol.endLine >= section.startLine).sort((a, b) => Number(!(a.startLine <= center && a.endLine >= center)) - Number(!(b.startLine <= center && b.endLine >= center)) || (a.endLine - a.startLine) - (b.endLine - b.startLine) || rank[a.kind] - rank[b.kind])[0];
      catalog.push({ id: `source-${id([audit.sha, file.path, section.startLine, section.startColumn, section.endLine, section.endColumn])}`, basis, commitSha: audit.sha, file: file.path, startLine: section.startLine, endLine: section.endLine, ...(symbol ? { symbol } : {}), quote: section.text.slice(0, 180), qualification });
    }
  }
  if (readme && audit.files.some(file => file.path === readme.path) && !readme.text.includes("\0") && !/-----BEGIN [\w ]*PRIVATE KEY-----/.test(readme.text)) {
    const lines = readme.text.split(/\r?\n/);
    const starts = [0, ...lines.flatMap((line, index) => /^#{1,3}\s/.test(line) && /overview|features|purpose|about|usage|getting started|install|setup|test/i.test(line) ? [index] : [])];
    for (const start of [...new Set(starts)].slice(0, 6)) {
      const next = lines.findIndex((line, index) => index > start && /^#{1,3}\s/.test(line));
      const end = Math.min(next < 0 ? lines.length : next, start + 100);
      if (!lines.slice(start, end).join("\n").trim()) continue;
      catalog.push({ id: `doc-${id([audit.sha, readme.path, start, end])}`, basis: "documented_intent", commitSha: audit.sha, file: readme.path, startLine: start + 1, endLine: Math.max(start + 1, end), quote: lines.slice(start, end).join("\n").slice(0, 180), qualification: "Documented intent from committed README text; not proof of implemented behavior." });
    }
  }
  return catalog;
}

type ClaimSpec = { path: string; text: string; files: string[]; forced?: ClaimReference[] };
function claimSpecs(summary: RepositorySummary, catalog: ClaimReference[], inspection?: ClaimReference): ClaimSpec[] {
  const specs: ClaimSpec[] = [];
  const add = (path: string, text: string, files: string[] = [], forced?: ClaimReference[]) => specs.push({ path, text, files, forced });
  summary.whatItDoes.forEach((text, i) => {
    const documented = inspection && text.startsWith("README describes: ") ? catalog.find(reference => reference.basis === "documented_intent") : undefined;
    add(`/whatItDoes/${i}`, text, [], documented ? [documented] : inspection ? [inspection] : undefined);
  });
  summary.coreFeatures.forEach((feature, i) => add(`/coreFeatures/${i}/description`, feature.description, feature.files));
  summary.mainWorkflows.forEach((flow, i) => {
    add(`/mainWorkflows/${i}/input`, flow.input, flow.files);
    flow.steps.forEach((step, j) => add(`/mainWorkflows/${i}/steps/${j}`, step, flow.files));
    add(`/mainWorkflows/${i}/result`, flow.result, flow.files);
  });
  summary.architecture.forEach((part, i) => {
    add(`/architecture/${i}/responsibility`, part.responsibility, part.files);
    part.connections.forEach((connection, j) => add(`/architecture/${i}/connections/${j}/description`, connection.description, [...part.files, ...(summary.architecture.find(part => part.name === connection.target)?.files || [])]));
  });
  summary.gettingStarted.prerequisites.forEach((prerequisite, i) => add(`/gettingStarted/prerequisites/${i}/description`, prerequisite.description, prerequisite.files));
  const command = (value: DeclaredCommand, path: string) => {
    const known = catalog.find(reference => reference.file === value.source && (value.line === undefined || reference.startLine !== undefined && reference.startLine <= value.line && (reference.endLine || 0) >= value.line));
    const reference: ClaimReference | undefined = known && { ...known, id: `command-${id([value.id, known.commitSha])}`, symbol: undefined, startLine: value.line ?? known.startLine, endLine: value.line ?? known.endLine, quote: value.command, qualification: "Declared command only; this declaration is not evidence of execution or a passing result." };
    add(path, value.command, [value.source], reference ? [reference] : undefined);
  };
  summary.gettingStarted.commands.forEach((value, i) => { command(value, `/gettingStarted/commands/${i}`); add(`/gettingStarted/commands/${i}/reason`, value.reason, [value.source]); });
  summary.contributionStartingPoints.forEach((point, i) => {
    add(`/contributionStartingPoints/${i}/description`, point.description, point.files);
    point.checks.forEach((value, j) => command(value, `/contributionStartingPoints/${i}/checks/${j}`));
  });
  return specs;
}

export function attributeSummary(summary: RepositorySummary, audit: RepositoryAudit, catalog: ClaimReference[], annotations: ClaimAnnotation[] = [], localInventory = false, requireExplicitCitations = false) {
  const allowedPaths = new Set(audit.files.map(file => file.path));
  const safeCatalog = catalog.filter(reference => reference.commitSha === audit.sha && reference.file && allowedPaths.has(reference.file) && reference.basis !== "recorded_test");
  const byId = new Map(safeCatalog.map(reference => [reference.id, reference]));
  const annotationMap = new Map(annotations.map(annotation => [annotation.path, annotation.refs]));
  const inspection: ClaimReference | undefined = localInventory ? { id: `inspection-${audit.sha}`, basis: "inspection", commitSha: audit.sha, qualification: `Local inventory: ${audit.coverage.selected} selected files out of ${audit.coverage.read} read files. Product intent and runtime behavior remain unestablished.` } : undefined;
  const claimEvidence: ClaimEvidence[] = claimSpecs(summary, safeCatalog, inspection).map(claim => {
    const requested = annotationMap.get(claim.path);
    // An explicitly invalid citation never silently turns into another source.
    const references = claim.forced || (requested ? requested.map(ref => byId.get(ref)).filter((ref): ref is ClaimReference => Boolean(ref)) : requireExplicitCitations ? [] : claim.files.map(file => safeCatalog.find(ref => ref.file === file && ref.startLine === undefined)).filter((ref): ref is ClaimReference => Boolean(ref)));
    const invalid = requested?.some(ref => !byId.has(ref));
    const valid = invalid ? [] : [...new Map(references.map(ref => [ref.id, ref])).values()].slice(0, 4);
    return { path: claim.path, text: claim.text, status: valid.length ? "referenced" : "unverified", basis: [...new Set(valid.map(reference => reference.basis))], references: valid };
  });
  const missing = claimEvidence.filter(claim => claim.status === "unverified");
  const unknowns = summary.unknowns.filter(unknown => unknown.area !== "Claim evidence");
  if (missing.length) unknowns.push({ area: "Claim evidence", detail: `${missing.length} important statement(s) lack usable citations. Examples: ${missing.slice(0, 3).map(claim => `“${claim.text.slice(0, 120)}${claim.text.length > 120 ? "…" : ""}”`).join("; ")}${missing.length > 3 ? "; and others" : ""}. They are marked unverified; missing sources and test results have not been inferred.`, files: [] });
  return { summary: { ...summary, unknowns }, claimEvidence };
}

export function recordedEvidenceRevision(records: TestRecord[]) {
  return id(records.map(record => [record.id, record.commitSha, record.code, record.error, record.at]));
}

export function unchangedClaimAnnotations(input: unknown, output: unknown, annotations: ClaimAnnotation[] = []) {
  const textAt = (value: unknown, pointer: string): unknown => {
    if (!pointer.startsWith("/")) return;
    for (const key of pointer.slice(1).split("/")) {
      if (!value || typeof value !== "object" || !Object.hasOwn(value, key)) return;
      value = (value as Record<string, unknown>)[key];
    }
    return value;
  };
  return annotations.filter(annotation => typeof textAt(input, annotation.path) === "string" && textAt(input, annotation.path) === textAt(output, annotation.path));
}

export function attachRecordedChecks(summary: RepositorySummary, claims: ClaimEvidence[], records: TestRecord[], sha: string) {
  const selected = records.filter(record => record.commitSha === sha).slice(0, 8);
  const checks = selected.map((record, i) => {
    const outcome = record.error || record.code === null ? "incomplete" : record.code === 0 ? "passed" : "failed";
    const text = `Recorded check ${outcome}: ${record.command}`;
    const reference: ClaimReference = { id: record.id, basis: "recorded_test", commitSha: sha, qualification: "Saved command outcome for the attributed commit. This record does not establish a feature's coverage or verify the current working-tree contents.", test: { recordId: record.id, runId: record.runId, command: record.command, outcome, at: record.at, stage: record.stage, attempt: record.attempt } };
    const claim: ClaimEvidence = { path: `${recordedPrefix}${i}`, text, status: "referenced", basis: ["recorded_test"], references: [reference] };
    return { item: { id: record.id, text }, claim };
  });
  return { summary: { ...summary, gettingStarted: { ...summary.gettingStarted, recordedChecks: checks.map(check => check.item) } }, claimEvidence: [...claims.filter(claim => !claim.path.startsWith(recordedPrefix)), ...checks.map(check => check.claim)] };
}

export const claimEvidenceContract = `Include an additional claimEvidence metadata array alongside the seven overview sections: [{path,refs}]. It is stored separately from the overview. Every important claim needs references from the supplied Evidence catalog: /whatItDoes/0, /coreFeatures/0/description, /mainWorkflows/0/input, /mainWorkflows/0/steps/0, /mainWorkflows/0/result, /architecture/0/responsibility, /architecture/0/connections/0/description, /gettingStarted/prerequisites/0/description, /contributionStartingPoints/0/description (use the actual indexes). Prefer precise sections and symbols. Use only catalog IDs, never invented file paths, symbols or test IDs. Labels describe the evidence's origin, not proof that an inference is correct. Documentation states intent; code shows static implementation; configuration does not prove deployment. Recorded outcomes are added locally by the server; never claim test execution from a test file or a declared command.`;
