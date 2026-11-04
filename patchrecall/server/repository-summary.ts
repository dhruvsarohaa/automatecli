import path from "node:path";
import { z } from "zod";
import type { RepositoryAudit } from "./repository-audit";
import type { GithubIssues, ProjectIssue } from "./project-issues";

const sentence = z.string().trim().min(12).max(360).refine(value => !value.includes("\n") && /[.!?]$/.test(value) && [...new Intl.Segmenter("en", { granularity: "sentence" }).segment(value)].length === 1, "Use one complete plain-language sentence per item.");
const label = z.string().trim().min(1).max(120), description = z.string().trim().min(8).max(800);
const files = z.array(z.string().min(1).max(500)).max(12);
const ids = z.array(z.string().min(1).max(600)).max(8);
export const repositorySummarySchema = z.strictObject({
  whatItDoes: z.array(sentence).min(2).max(3),
  coreFeatures: z.array(z.strictObject({ name: label, description, files: files.min(1) })).max(10),
  mainWorkflows: z.array(z.strictObject({ name: label, input: description, steps: z.array(description).min(2).max(8), result: description, files: files.min(1) })).max(6),
  architecture: z.array(z.strictObject({ name: label, responsibility: description, files: files.min(1), connections: z.array(z.strictObject({ target: label, description })).max(8) })).max(12),
  gettingStarted: z.strictObject({ prerequisites: z.array(z.strictObject({ description, files: files.min(1) })).max(8), commands: z.array(z.strictObject({ id: z.string().min(1).max(600), reason: description })).max(16) }),
  contributionStartingPoints: z.array(z.strictObject({ title: label, description, files, issues: ids, checks: ids }).refine(point => point.files.length > 0 || point.issues.length > 0, "A contribution must reference inspected files or existing issues.")).max(10),
  unknowns: z.array(z.strictObject({ area: label, detail: description, files })).max(24),
});
export type OverviewDraft = z.infer<typeof repositorySummarySchema>;
export type DeclaredCommand = { id: string; label: string; purpose: "setup" | "run" | "validation" | "build" | "other"; command: string; directory: string; source: string; line?: number; verification: "not_run" };
export type SummaryIssue = Pick<ProjectIssue, "id" | "title" | "url" | "difficulty" | "assigned" | "locked">;
export type RepositorySummary = Omit<OverviewDraft, "gettingStarted" | "contributionStartingPoints"> & {
  gettingStarted: { prerequisites: OverviewDraft["gettingStarted"]["prerequisites"]; commands: (DeclaredCommand & { reason: string })[]; recordedChecks?: { id: string; text: string }[] };
  contributionStartingPoints: (Omit<OverviewDraft["contributionStartingPoints"][number], "issues" | "checks"> & { issues: SummaryIssue[]; checks: DeclaredCommand[] })[];
};
export const summaryContract = `Return JSON only with keys:
whatItDoes: two or three short, plain-language sentences as an array of strings, one complete sentence per item; explain the product and who uses it, without an inventory preamble or promotional claims.
coreFeatures: array of {name,description,files}, describing concrete things a user can do.
mainWorkflows: array of {name,input,steps,result,files}; steps is an ordered array of at least two concrete actions from input to outcome. Qualify static interpretations; do not describe import order as runtime call order.
architecture: array of {name,responsibility,files,connections:[{target,description}]}; target is another architecture name, supported by the supplied static connections.
gettingStarted: {prerequisites:[{description,files}],commands:[{id,reason}]}; select IDs from Declared commands. Never write or infer another command. Prerequisites must cite explicit repository evidence.
contributionStartingPoints: array of {title,description,files,issues,checks}; issues and checks are arrays of IDs from Existing issues and Declared commands. Checks must be validation/build commands. Cite relevant inspected files; when an issue has not been mapped to source, say so and leave files empty.
unknowns: array of {area,detail,files}, naming specific missing, conflicting or unverified evidence.
Every key is required. Empty arrays are allowed when evidence is insufficient, with the specific gap recorded in unknowns. File citations must be inspected paths. Use no other keys, invented issues, test outcomes or setup instructions.
Keep the complete JSON under 3,000 output tokens. Aim for 4-6 features, 2-3 workflows, 3-6 architecture areas, 3-5 commands and 2-4 contribution starting points when the evidence supports them. Use short descriptions, and list only specific product uncertainties; the server appends known inspection limits.`;

function purposeFor(name: string): DeclaredCommand["purpose"] {
  if (/(?:^|[: -])(?:test|lint|check|typecheck|validate|verify)(?:$|[: -])/i.test(name)) return "validation";
  if (/(?:^|[: -])(?:install|setup|bootstrap)(?:$|[: -])/i.test(name)) return "setup";
  if (/(?:^|[: -])(?:build|compile)(?:$|[: -])/i.test(name)) return "build";
  if (/^(?:dev|start|serve)(?:$|:)/i.test(name)) return "run";
  return "other";
}

export function declaredCommands(audit: RepositoryAudit, readme?: { path: string; text: string }): DeclaredCommand[] {
  const commands: DeclaredCommand[] = [];
  const inspected = new Set(audit.files.map(file => file.path));
  for (const module of audit.modules) {
    const source = path.posix.join(module.path, "package.json"); if (!inspected.has(source)) continue;
    for (const [name, command] of Object.entries(module.scripts)) {
      // The audit bounds manifest metadata. An exact command must not be
      // reconstructed from a value that may have been cut at that boundary.
      if (name.length >= 80 || command.length >= 400) continue;
      commands.push({ id: `script:${source}:${name}`, label: `Script: ${name}`, purpose: purposeFor(name), command, directory: module.path === "." ? "." : module.path.replace(/\/$/, ""), source, verification: "not_run" });
    }
  }
  if (readme) {
    let fence = "", shell = false, directory = ".", continued = false;
    readme.text.split(/\r?\n/).forEach((raw, index) => {
      const boundary = raw.match(/^\s*(`{3,}|~{3,})([\w-]*)\s*$/);
      if (boundary) {
        if (!fence) { fence = boundary[1]; shell = /^(?:|sh|shell|bash|zsh|console|powershell|ps1|cmd)$/i.test(boundary[2]); directory = "."; }
        else if (boundary[1][0] === fence[0] && boundary[1].length >= fence.length) { fence = ""; shell = false; continued = false; }
        return;
      }
      if (!fence || !shell) return;
      const command = raw.trim().replace(/^(?:\$ |PS> |>)\s*/, "");
      const multiline = /(?:\\|`|\^)\s*$/.test(command);
      if (continued || multiline) { continued = multiline; return; }
      const cd = command.match(/^cd\s+["']?([\w./-]+)["']?$/);
      if (cd) { const target = path.posix.normalize(path.posix.join(directory, cd[1])); directory = target === ".." || target.startsWith("../") || !audit.structure.some(root => target === root.replace(/\/$/, "") || target.startsWith(root)) ? "?" : target; return; }
      if (directory === "?" || !/^(?:npm|pnpm|yarn|bun|node|npx|uv|pip3?|python3?|poetry|pytest|cargo|go|mvn|gradle|\.\/gradlew|dotnet|docker|make)(?:\s|$)/.test(command) || command.length > 800) return;
      const inferred = /\b(?:install|ci|sync|venv)\b/.test(command) ? "setup" : /\b(?:pytest|test|lint|typecheck|check|validate|verify)\b/.test(command) ? "validation" : /\b(?:build|compile)\b/.test(command) ? "build" : /\b(?:dev|start|serve|run)\b/.test(command) ? "run" : "other";
      commands.push({ id: `readme:${readme.path}:${index + 1}`, label: "README command", command, purpose: inferred, directory, source: readme.path, line: index + 1, verification: "not_run" });
    });
  }
  return commands.slice(0, 48);
}

export function issueEvidence(issues: GithubIssues) {
  return { status: issues.status, checkedAt: issues.checkedAt, stale: issues.stale, truncated: issues.truncated, detail: issues.detail, count: issues.issues.length };
}

const summaryIssue = (issue: ProjectIssue): SummaryIssue => ({ id: issue.id, title: issue.title, url: issue.url, difficulty: issue.difficulty, assigned: issue.assigned, locked: issue.locked });
export function resolveRepositorySummary(draft: OverviewDraft, audit: RepositoryAudit, commands: DeclaredCommand[], issues: GithubIssues, readmePath?: string): RepositorySummary {
  const paths = new Set([...audit.files.map(file => file.path), ...(readmePath ? [readmePath] : [])]);
  const commandMap = new Map(commands.map(command => [command.id, command])), issueMap = new Map(issues.issues.map(issue => [issue.id, issue]));
  const cited = [...draft.coreFeatures, ...draft.mainWorkflows, ...draft.architecture, ...draft.gettingStarted.prerequisites, ...draft.contributionStartingPoints, ...draft.unknowns];
  if (cited.some(item => item.files.some(file => !paths.has(file)))) throw new Error("Generated overview cited a path outside inspected evidence. Retry analysis.");
  const components = new Map(draft.architecture.map(component => [component.name, component]));
  if (components.size !== draft.architecture.length) throw new Error("Generated architecture contains duplicate names.");
  const connectionGaps: OverviewDraft["unknowns"] = [];
  const architecture = draft.architecture.map(component => ({ ...component, connections: component.connections.filter(connection => {
    const target = components.get(connection.target);
    const supported = target && target !== component && audit.connections.some(edge => component.files.includes(edge.from) && target.files.includes(edge.to));
    if (!supported) connectionGaps.push({ area: "Architecture connection", detail: `A proposed connection from ${component.name} to ${connection.target} is not established by the supplied static references.`, files: component.files });
    return supported;
  }) }));
  // Preserve established cross-component references even if the model omitted
  // them. A speculative relationship becomes a gap instead of erasing the guide.
  for (const component of architecture) for (const target of architecture) {
    if (component === target || component.connections.some(connection => connection.target === target.name)) continue;
    const reference = audit.connections.find(edge => component.files.includes(edge.from) && target.files.includes(edge.to));
    if (reference && component.connections.length < 8) component.connections.push({ target: target.name, description: `Static ${reference.kind}: ${reference.from} references ${reference.to}; runtime behavior has not been verified.` });
  }
  const requireCommand = (id: string, check = false) => { const command = commandMap.get(id); if (!command || check && !["validation", "build"].includes(command.purpose)) throw new Error("Generated overview referenced an undeclared command or validation check."); return command; };
  const result: RepositorySummary = {
    ...draft,
    architecture,
    gettingStarted: { ...draft.gettingStarted, commands: draft.gettingStarted.commands.map(command => ({ ...requireCommand(command.id), reason: command.reason })) },
    contributionStartingPoints: draft.contributionStartingPoints.map(point => ({ ...point, checks: point.checks.map(id => requireCommand(id, true)), issues: point.issues.map(id => { const issue = issueMap.get(id); if (!issue) throw new Error("Generated overview referenced an issue outside the fetched evidence."); return summaryIssue(issue); }) })),
    unknowns: [...draft.unknowns, ...connectionGaps],
  };
  for (const purpose of ["setup", "run", "validation", "build"] as const) {
    const command = commands.find(command => command.purpose === purpose);
    if (command && !result.gettingStarted.commands.some(selected => selected.purpose === purpose)) result.gettingStarted.commands.push({ ...command, reason: `Declared ${purpose} command; review its source before running it.` });
  }
  if (issues.issues.length && !result.contributionStartingPoints.some(point => point.issues.length)) result.contributionStartingPoints.push({ title: issues.stale ? "Cached GitHub issues" : "Existing GitHub issues", description: "Review the issue discussion and assignment before choosing work; source mapping has not been established.", files: [], issues: issues.issues.slice(0, 3).map(summaryIssue), checks: [] });
  const addUnknown = (area: string, detail: string) => { if (!result.unknowns.some(unknown => unknown.detail === detail)) result.unknowns.push({ area, detail, files: [] }); };
  if (!draft.coreFeatures.length) addUnknown("Core features", "Concrete user capabilities are not established by the selected evidence.");
  if (!draft.mainWorkflows.length) addUnknown("Main workflows", "User actions from input to outcome have not been established by source interpretation.");
  if (!commands.some(command => command.purpose === "setup")) addUnknown("Setup", "No setup command was identified in the selected manifests or readable README command blocks.");
  if (!commands.some(command => command.purpose === "validation")) addUnknown("Validation", "No validation command was identified in the selected manifests or readable README command blocks.");
  if (issues.status !== "available" || issues.stale || issues.truncated) addUnknown("Existing issues", issues.status === "not_connected" ? "No supported GitHub origin is connected; open issues could not be checked." : issues.stale ? "GitHub could not be refreshed; cached issues may have changed or closed." : issues.truncated ? "The fetched GitHub issue list is partial; additional open issues may exist." : "GitHub issues could not be loaded; absence of issue references does not establish that no open work exists.");
  for (const limitation of audit.limitations) addUnknown("Inspection scope", limitation);
  return result;
}

export function documentedPurpose(readme: string): string[] {
  // Only take prose before the first substantive section; never execute or
  // reinterpret documentation, and make its status explicit to the reader.
  const lines = readme.split(/\r?\n/);
  const paragraphs: string[] = []; let paragraph: string[] = []; let inFence = false;
  const flush = () => { if (paragraph.length) paragraphs.push(paragraph.join(" ")); paragraph = []; };
  for (const raw of lines) {
    const line = raw.trim().replace(/\\([#*_\-])/g, "$1");
    if (/^(```|~~~)/.test(line)) { flush(); inFence = !inFence; continue; }
    if (inFence) continue;
    if (/^#{1,6}\s/.test(line)) { flush(); if (paragraphs.length) break; continue; }
    if (!line) { flush(); continue; }
    if (/^(?:[-*+>]\s|!\[|\[!|<|\||https?:\/\/)/.test(line)) { flush(); continue; }
    paragraph.push(line.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/[*_`]/g, ""));
  }
  flush();
  return paragraphs.flatMap(text => [...new Intl.Segmenter("en", { granularity: "sentence" }).segment(text)].map(part => part.segment.trim()))
    .filter(text => text.length >= 30 && text.length <= 300 && /[.!?]$/.test(text)).slice(0, 2);
}

export function localRepositorySummary(audit: RepositoryAudit, commands = declaredCommands(audit), issues: GithubIssues = { status: "not_connected", issues: [] }, readme?: { path: string; text: string }): RepositorySummary {
  const source = audit.files.filter(file => ["entrypoint", "source"].includes(file.kind));
  const configurations = audit.files.filter(file => ["manifest", "configuration"].includes(file.kind));
  const tests = audit.files.filter(file => file.kind === "test");
  const languages = audit.languages.map(language => language.name).slice(0, 3).join(" / ");
  const architecture = [
    { name: "Source and entry points", responsibility: "Committed source excerpts are available for inspection; their product behavior still needs source interpretation.", files: source.slice(0, 12).map(file => file.path), connections: [] },
    { name: "Build and configuration", responsibility: "Declared dependencies, scripts and configuration are inspected without executing them.", files: configurations.slice(0, 12).map(file => file.path), connections: [] },
    { name: "Tests", responsibility: "Test source is present; passing or failing execution has not been established by this inspection.", files: tests.slice(0, 12).map(file => file.path), connections: [] },
  ].filter(component => component.files.length);
  const documented = readme && audit.files.some(file => file.path === readme.path) ? documentedPurpose(readme.text) : [];
  const whatItDoes = documented.map(text => `README describes: ${text}`);
  if (whatItDoes.length < 2) whatItDoes.push(documented.length ? "The documentation describes intent; implementation and runtime behavior have not been verified by this overview." : audit.files.length ? `Static inspection of ${languages || "project"} source found ${source.slice(0, 3).map(file => file.path).join(", ") || "no selected source files"}.` : "No readable committed source was found within the permitted scope.");
  if (whatItDoes.length < 2) whatItDoes.push("The project purpose and user workflows are not established by the selected source excerpts alone.");
  const draft: OverviewDraft = {
    whatItDoes,
    coreFeatures: [], mainWorkflows: [], architecture,
    gettingStarted: { prerequisites: [], commands: commands.filter(command => command.purpose !== "other").slice(0, 16).map(command => ({ id: command.id, reason: `Declared ${command.purpose} command; it was not executed by this inspection.` })) },
    contributionStartingPoints: source.slice(0, 3).map(file => ({ title: `Inspect ${path.posix.basename(file.path)}`, description: `Start at ${file.path} and follow its dependencies before changing behavior.`, files: [file.path], issues: [], checks: commands.filter(command => command.purpose === "validation").slice(0, 3).map(command => command.id) })),
    unknowns: [{ area: "Product intent", detail: "User-facing purpose and runtime behavior are not established by the local inventory alone.", files: [] }],
  };
  return resolveRepositorySummary(draft, audit, commands, issues);
}
