import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { git } from "./process";
import { credentialValue } from "./credentials";
import { checkPassed } from "./diagnostics";
import type { Project, Run } from "./types";
import type { RepositorySnapshot } from "./repository-context";

export type ProjectIssue = { id: string; source: "github" | "review" | "check" | "annotation" | "setup" | "security"; severity?: "critical" | "high" | "moderate" | "low" | "info"; securityPackage?: string; title: string; body: string; difficulty: "easy" | "medium" | "hard"; reason: string; estimated: boolean; url?: string; file?: string; line?: number; runId?: string; updatedAt: string; assigned?: boolean; locked?: boolean; labels?: string[] };
export type GithubIssues = { status: "available" | "unavailable" | "not_connected"; issues: ProjectIssue[]; checkedAt?: string; stale?: boolean; truncated?: boolean; detail?: string; url?: string };
export function estimateDifficulty(title: string, labels: string[] = []): Pick<ProjectIssue, "difficulty" | "reason" | "estimated"> {
  const names = labels.join(" ").toLowerCase();
  if (/good first issue|difficulty[: /_-]*easy|complexity[: /_-]*low|\beasy\b|\bbeginner\b/.test(names)) return { difficulty: "easy", reason: "The repository labels this as a beginner or low-complexity issue.", estimated: false };
  if (/difficulty[: /_-]*hard|complexity[: /_-]*high|\bhard\b|\bepic\b/.test(names)) return { difficulty: "hard", reason: "The repository labels this as high complexity or an epic.", estimated: false };
  if (/migration|architecture|concurren|deadlock|data loss|security|authenticat|distributed/i.test(title)) return { difficulty: "hard", reason: "Estimated: the title suggests cross-cutting behavior or a sensitive subsystem; implementation scope is unverified.", estimated: true };
  if (/typo|spelling|\bdocument\b|documentation|readme|broken link|wording/i.test(title)) return { difficulty: "easy", reason: "Estimated: the title suggests a narrow documentation or wording change; confirm its scope before editing.", estimated: true };
  return { difficulty: "medium", reason: "Estimated: no explicit complexity label or clear narrow scope was found. Code investigation is still needed.", estimated: true };
}
export function githubRepository(remote: string) {
  const match = remote.match(/^(?:https:\/\/github\.com\/|git@github\.com:)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i);
  return match ? { owner: match[1], repo: match[2] } : null;
}
export function localIssues(project: Project, runs: Run[], snapshot: RepositorySnapshot): ProjectIssue[] {
  const issues: ProjectIssue[] = [];
  const latest = runs.filter(run => run.projectId === project.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const seenChecks = new Set<string>();
  for (const run of latest) for (const check of [...run.checks, ...(run.baseline?.checks || [])]) {
    const command = [check.command.command, ...check.command.args].join(" ");
    if (seenChecks.has(command)) continue; seenChecks.add(command);
    if (!checkPassed(check)) issues.push({ id: `check-${run.id}-${seenChecks.size}`, source: "check", title: `${command} ${check.error ? "could not run" : "failed"}`, body: `${check.error || check.output.slice(-1600)}\nRecorded for ${check.commitSha || run.candidateSha || run.baseSha}; this does not prove the current checkout fails.`, ...estimateDifficulty(check.error ? "toolchain setup" : command), runId: run.id, updatedAt: check.at });
  }
  const reviewed = latest.find(run => run.reviewedSha);
  for (const finding of reviewed?.findings || []) issues.push({ id: `review-${reviewed!.id}-${finding.id}`, source: "review", title: finding.body.slice(0, 160), body: finding.body, file: finding.file, line: finding.line, runId: reviewed!.id, updatedAt: reviewed!.updatedAt, ...estimateDifficulty(finding.body) });
  if (!project.checks.length) issues.push({ id: "setup-checks", source: "setup", title: "No validation commands configured", body: "Configure repository checks before running a coding task. No tests have been inferred as passing.", difficulty: "easy", reason: "Estimated: configuration work; the actual test coverage still needs review.", estimated: true, updatedAt: snapshot.inspectedAt });
  for (const [file, body] of Object.entries(snapshot.texts)) body.split(/\r?\n/).forEach((line, index) => {
    const match = line.match(/(?:\/\/|#|\/\*|\*)\s*(TODO|FIXME|BUG)\b[:\s-]*(.{3,180})/i);
    if (match && issues.filter(issue => issue.source === "annotation").length < 80) issues.push({ id: `annotation-${file}-${index + 1}`, source: "annotation", title: match[2].trim(), body: "Source annotation in the committed snapshot. This is a recorded task, not an independently verified bug.", file, line: index + 1, updatedAt: snapshot.inspectedAt, ...estimateDifficulty(match[2]) });
  });
  return issues;
}
/** Critical and high security findings lead; everything else stays easy first. */
export function sortIssues(issues: ProjectIssue[]) { const rank = { easy: 0, medium: 1, hard: 2 }; const urgent = (issue: ProjectIssue) => issue.severity === "critical" ? 0 : issue.severity === "high" ? 1 : 2; return [...issues].sort((a, b) => urgent(a) - urgent(b) || rank[a.difficulty] - rank[b.difficulty] || b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id)); }

export class IssueService {
  private cache = new Map<string, GithubIssues>();
  private pending = new Map<string, Promise<GithubIssues>>();
  private failures = new Map<string, { value: GithubIssues; until: number }>();
  constructor(private directory: string, private fetcher: typeof fetch = fetch) {}
  async github(project: Project, refresh = false): Promise<GithubIssues> {
    const remote = project.sourceUrl || await git(project.path, ["remote", "get-url", "origin"]).catch(() => "");
    const repo = githubRepository(remote);
    if (!repo) return { status: "not_connected", issues: [], detail: "No supported GitHub origin is connected. Local findings are still shown." };
    const key = `${repo.owner}/${repo.repo}`;
    const failed = this.failures.get(key);
    if (!refresh && failed && failed.until > Date.now()) return failed.value;
    if (this.cache.size > 32) this.cache.delete(this.cache.keys().next().value!);
    if (this.failures.size > 32) this.failures.delete(this.failures.keys().next().value!);
    const file = path.join(this.directory, "github-issues", createHash("sha256").update(key).digest("hex").slice(0, 20) + ".json");
    if (!this.cache.has(key)) try { this.cache.set(key, JSON.parse(await readFile(file, "utf8"))); } catch { /* Missing cache is normal. */ }
    const previous = this.cache.get(key);
    if (!refresh && previous?.status === "available" && Date.now() - Date.parse(previous.checkedAt || "") < 60_000) return previous;
    if (this.pending.has(key)) return this.pending.get(key)!;
    const task = (async (): Promise<GithubIssues> => {
      const issues: ProjectIssue[] = [];
      const signal = AbortSignal.timeout(12_000);
      const token = credentialValue("GITHUB_TOKEN") || process.env.GH_TOKEN;
      const url = `https://github.com/${repo.owner}/${repo.repo}/issues`;
      try {
        let more = true;
        for (let page = 1; more && page <= 20; page++) {
          const response = await this.fetcher(`https://api.github.com/repos/${repo.owner}/${repo.repo}/issues?state=open&per_page=100&page=${page}`, { headers: { Accept: "application/vnd.github+json", "User-Agent": "AutomateCLI", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, signal });
          if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status}. Check repository access, rate limits or a GitHub read token in Connections.`);
          const rows = await response.json();
          if (!Array.isArray(rows)) throw new Error("GitHub returned an unrecognized issue list.");
          for (const row of rows) if (!row.pull_request && row.state === "open" && typeof row.title === "string") {
            const labels = (row.labels || []).map((label: any) => typeof label === "string" ? label : label.name).filter((label: unknown): label is string => typeof label === "string");
            const safeUrl = typeof row.html_url === "string" && row.html_url.startsWith(url + "/") ? row.html_url : `${url}/${Number(row.number)}`;
            issues.push({ id: `github-${row.number}`, source: "github", title: row.title.slice(0, 500), body: String(row.body || "").slice(0, 6000), url: safeUrl, labels, assigned: Array.isArray(row.assignees) && row.assignees.length > 0, locked: Boolean(row.locked), updatedAt: typeof row.updated_at === "string" ? row.updated_at : new Date().toISOString(), ...estimateDifficulty(row.title, labels) });
          }
          more = /rel="next"/.test(response.headers.get("link") || "");
        }
        const result: GithubIssues = { status: "available", issues: sortIssues(issues), checkedAt: new Date().toISOString(), truncated: more, url, detail: more ? "The first 2,000 API entries are loaded. Use GitHub to view the remaining issues." : undefined };
        await mkdir(path.dirname(file), { recursive: true }); await writeFile(file + ".tmp", JSON.stringify(result), { mode: 0o600 }); await rename(file + ".tmp", file);
        this.failures.delete(key); this.cache.set(key, result); return result;
      } catch (error) {
        const result: GithubIssues = { status: "unavailable", issues: previous?.issues || [], checkedAt: previous?.checkedAt, stale: Boolean(previous), url, detail: signal.aborted ? "GitHub issue loading timed out. Retry later; cached issues are shown when available." : (error as Error).message };
        this.failures.set(key, { value: result, until: Date.now() + 30_000 });
        return result;
      }
    })();
    this.pending.set(key, task);
    try { return await task; } finally { this.pending.delete(key); }
  }
}
