import { repositorySnapshot } from "./repository-context";
import { auditRepository, localRepositorySummary } from "./repository-audit";
import { checkPassed } from "./diagnostics";
import type { Project, ProjectCapabilities, ProjectSource, Run } from "./types";
import type { RepositorySummary } from "./repository-summary";
import { attributeSummary, buildEvidenceCatalog, type ClaimEvidence } from "./claim-evidence";

export interface ProjectOverview {
  source?: ProjectSource;
  capabilities?: ProjectCapabilities;
  projectId: string;
  projectName: string;
  commitSha: string;
  readme: {
    present: boolean;
    excerpt: string;
    commitSha: string;
    sourceLabel: string;
    filePath?: string;
  };
  detected: {
    language: string;
    toolchain: string;
    testCommand: string;
    setupCommand?: string;
    scripts?: Record<string, string>;
    sourceLabel: string;
  };
  acceptedConventions: {
    count: number;
    conventions: {
      id: string;
      note: string;
      commitSha?: string;
      createdAt: string;
      sourceLabel: string;
    }[];
    sourceLabel: string;
  };
  suggestedQuestions: string[];
  summary: RepositorySummary;
  claimEvidence: ClaimEvidence[];
  snapshot: { source: string; dirty: boolean; inspectedAt: string; files: number; contextLimited: boolean };
  languages: { name: string; files: number }[];
  modules: { path: string; name: string; description: string; scripts: Record<string,string>; dependencies: string[] }[];
  structure: { path: string; files: number }[];
  validation: { runs: number; checks: number; passed: number; failed: number; latestAt?: string };
}

export function cleanReadmeExcerpt(text: string, maxLength = 900): string {
  if (!text || typeof text !== "string") return "";
  // Strip markdown badges [![...](...)]
  let cleaned = text.replace(/\\([#*_`\[\]-])/g, "$1").replace(/\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\)/g, "");
  cleaned = cleaned.replace(/!\[[^\]]*\]\([^)]*\)/g, "");
  // Strip raw HTML tags
  cleaned = cleaned.replace(/<[^>]+>/g, "");
  // Normalize whitespace & filter empty lines
  const lines = cleaned.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const content = lines.join("\n\n");
  if (content.length <= maxLength) return content;
  return content.slice(0, maxLength).trim() + "…";
}

export async function buildProjectOverview(project: Project, runs: Run[] = []): Promise<ProjectOverview> {
  const snapshot = await repositorySnapshot(project);
  const readme = snapshot.readmePath ? snapshot.texts[snapshot.readmePath] || "" : "";
  const excerpt = cleanReadmeExcerpt(readme, 1600);
  const primary = snapshot.modules.find(module => module.path === ".") || snapshot.modules[0];
  const audit = auditRepository(snapshot, project);
  const attributed = attributeSummary(localRepositorySummary(audit), audit, buildEvidenceCatalog(audit), [], true);
  const projectRuns = runs.filter(run => run.projectId === project.id);
  const checks = projectRuns.flatMap(run => [...(run.baseline?.checks || []), ...run.checks]);
  const conventions = projectRuns.filter(run => run.memoryNote).map(run => ({ id: run.id, note: run.memoryNote!, commitSha: run.reviewedSha || run.candidateSha || run.baseSha, createdAt: run.updatedAt || run.createdAt, sourceLabel: "Accepted by you" }));
  const directories = new Map<string,number>();
  for (const file of snapshot.files) { const root = file.includes("/") ? file.split("/")[0] + "/" : "Root files"; directories.set(root, (directories.get(root) || 0) + 1); }
  const command = (spec: Project["checks"][number]) => [spec.command,...spec.args].join(" ");
  return {
    projectId: project.id, projectName: project.name, commitSha: snapshot.sha,
    summary: attributed.summary, claimEvidence: attributed.claimEvidence,
    snapshot: { source: "Committed HEAD", dirty: snapshot.dirty, inspectedAt: snapshot.inspectedAt, files: snapshot.files.length, contextLimited: snapshot.truncated },
    languages: snapshot.languages, modules: snapshot.modules,
    structure: [...directories].map(([path,files]) => ({path,files})).sort((a,b)=>b.files-a.files).slice(0,12),
    readme: { present: Boolean(readme), excerpt: excerpt || "No README file was found in the committed repository.", commitSha: snapshot.sha.slice(0,12), sourceLabel: "From README", filePath: snapshot.readmePath },
    detected: { language: snapshot.languages.map(language=>language.name).slice(0,3).join(" / ") || project.language || "Unknown", toolchain: project.runtime?.toolchain || "Custom commands", testCommand: project.checks[0] ? command(project.checks[0]) : "No validation command configured", setupCommand: project.setup[0] ? command(project.setup[0]) : undefined, scripts: primary?.scripts, sourceLabel: "Detected from repo" },
    validation: { runs: projectRuns.length, checks: checks.length, passed: checks.filter(checkPassed).length, failed: checks.filter(check=>!checkPassed(check)).length, latestAt: checks.map(check=>check.at).sort().at(-1) },
    acceptedConventions: { count: conventions.length, conventions, sourceLabel: "Accepted by you" },
    suggestedQuestions: ["What conventions have been accepted?", "What test commands and scripts are configured?", "How is this project structured?"],
  };
}
