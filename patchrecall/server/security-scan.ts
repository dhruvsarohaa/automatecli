import { mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { execute } from "./process";
import { gitEnvironment, networkEnvironment } from "./env";
import type { Command, Project } from "./types";
import type { ProjectIssue } from "./project-issues";
import type { AdvisorySnapshot, DependencySource, FindingCheckCapability, PinnedAdvisory } from "./security-evidence";
import { inspectLockfile, snapshotHash, validSemverRange, validateDependencyGraph } from "../scripts/audit-check.mjs";
export { isFindingCheck } from "./security-evidence";
export type { AdvisorySnapshot, DependencySource, FindingCheckCapability } from "./security-evidence";

/** Scans are explicit because npm audit sends dependency metadata to the configured registry. Reading evidence never does. */
export type Severity = "critical" | "high" | "moderate" | "low" | "info";
export type SecurityFinding = {
  id: string; package: string; severity: Severity; title: string; range: string; direct: boolean;
  fix: "update" | "major" | "none"; fixPackage?: string; fixVersion?: string; advisoryUrl?: string; via: string[];
  advisoryIds?: string[];
};
export type ScanAttempt = { at: string; completedAt: string; status: "succeeded" | "failed"; source?: DependencySource; scannerVersion?: string; detail?: string };
export type SuccessfulScan = { at: string; source: DependencySource; scannerVersion: string; findings: SecurityFinding[]; advisorySnapshot: AdvisorySnapshot };
export type SecurityScan = {
  schemaVersion?: 2; status: "never" | "clean" | "findings" | "stale" | "unavailable";
  scanner: "npm audit"; scannerVersion?: string; scannedAt?: string; detail?: string; findings: SecurityFinding[];
  source?: DependencySource; advisorySnapshot?: AdvisorySnapshot; lastAttempt?: ScanAttempt; lastSuccess?: SuccessfulScan;
  advisoryChanged?: boolean; previousAdvisorySha256?: string; sourceUnchangedSincePreviousSuccess?: boolean;
};
export type AuditRunner = (cwd: string) => Promise<{ code: number; stdout: string; output: string; scannerVersion?: string }>;
const severities: Severity[] = ["critical", "high", "moderate", "low", "info"];
const severityRank = (severity: Severity) => severities.indexOf(severity);
const never = (): SecurityScan => ({ status: "never", scanner: "npm audit", findings: [] });
const text = (value: unknown, limit: number) => typeof value === "string" ? value.slice(0, limit) : "";
const object = (value: unknown): value is Record<string, any> => value !== null && typeof value === "object" && !Array.isArray(value);
const hash = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const advisoryUrl = (value: unknown) => typeof value === "string" && /^https:\/\/(?:github\.com\/advisories|npmjs\.com\/advisories|www\.npmjs\.com\/advisories)\//.test(value) ? value.slice(0, 300) : undefined;
const validName = (value: unknown): value is string => typeof value === "string" && /^(?:@[a-zA-Z0-9._-]+\/)?[a-zA-Z0-9._-]+$/.test(value) && value.length <= 200;

function auditReport(raw: string) {
  let report: any;
  try { report = JSON.parse(raw); } catch { throw new Error("npm audit did not return a JSON report."); }
  if (report?.error) throw new Error(text(report.error.summary, 300) || text(report.error.code, 80) || "npm audit reported an error.");
  if (!object(report) || !object(report.vulnerabilities)) throw new Error("npm audit returned a report without a vulnerabilities section.");
  if (report.auditReportVersion !== 2) throw new Error("Only npm audit report version 2 is supported.");
  if (Object.keys(report.vulnerabilities).length > 10_000) throw new Error("The advisory report exceeds the supported finding limit.");
  if (report.metadata?.vulnerabilities !== undefined) {
    const counts = report.metadata.vulnerabilities;
    if (!object(counts) || !severities.every(severity => Number.isInteger(counts[severity]) && counts[severity] >= 0)
      || counts.total !== severities.reduce((sum, severity) => sum + counts[severity], 0)
      || counts.total !== Object.keys(report.vulnerabilities).length) throw new Error("npm audit returned inconsistent vulnerability totals.");
  }
  for (const [name, entry] of Object.entries<any>(report.vulnerabilities)) {
    if (!validName(name) || !object(entry) || !severities.includes(entry.severity) || !Array.isArray(entry.via) || !validSemverRange(entry.range))
      throw new Error(`npm audit returned a malformed vulnerability entry for ${name}.`);
    for (const item of entry.via) {
      if (typeof item === "string" && validName(item)) continue;
      if (!object(item) || !validName(item.name || item.dependency) || typeof item.title !== "string" || !severities.includes(item.severity) || !validSemverRange(item.range))
        throw new Error(`npm audit returned a malformed advisory for ${name}.`);
    }
    if (entry.fixAvailable !== undefined && typeof entry.fixAvailable !== "boolean" && (!object(entry.fixAvailable)
      || !validName(entry.fixAvailable.name) || typeof entry.fixAvailable.version !== "string" || typeof entry.fixAvailable.isSemVerMajor !== "boolean"))
      throw new Error(`npm audit returned malformed fix information for ${name}.`);
  }
  return report;
}

/** npm 7+ report version 2. Any malformed entry fails the complete scan rather than silently disappearing. */
export function parseNpmAudit(raw: string): SecurityFinding[] {
  const report = auditReport(raw);
  const findings: SecurityFinding[] = [];
  for (const [name, entry] of Object.entries<any>(report.vulnerabilities)) {
    const advisories = entry.via.filter((item: any) => object(item)).sort((a: any, b: any) => severityRank(a.severity) - severityRank(b.severity));
    const through = entry.via.filter((item: unknown) => typeof item === "string");
    const fixAvailable = entry.fixAvailable;
    const fix = fixAvailable === true ? "update" : object(fixAvailable) ? (fixAvailable.isSemVerMajor ? "major" : "update") : "none";
    findings.push({ id: `npm-${name}`, package: name, severity: entry.severity,
      title: advisories.length ? text(advisories[0].title, 300) : `Vulnerable through ${through.slice(0, 3).join(", ") || "a dependency"}`,
      range: text(entry.range, 120), direct: entry.isDirect === true, fix,
      fixPackage: fix !== "none" && object(fixAvailable) ? text(fixAvailable.name, 200) || undefined : undefined,
      fixVersion: fix !== "none" && object(fixAvailable) ? text(fixAvailable.version, 60) || undefined : undefined,
      advisoryUrl: advisories.map((item: any) => advisoryUrl(item.url)).find(Boolean), via: through.slice(0, 8) });
  }
  return findings.sort((a, b) => severityRank(a.severity) - severityRank(b.severity) || Number(b.direct) - Number(a.direct) || a.package.localeCompare(b.package));
}

export function captureAdvisorySnapshot(raw: string, at = new Date().toISOString()): AdvisorySnapshot {
  const report = auditReport(raw);
  const entries = Object.entries<any>(report.vulnerabilities).sort(([a], [b]) => a.localeCompare(b));
  const advisoryMap = new Map<string, PinnedAdvisory>();
  const direct = new Map<string, string[]>();
  for (const [name, entry] of entries) {
    const ids: string[] = [];
    for (const item of entry.via.filter((item: any) => object(item))) {
      const advisory: PinnedAdvisory = { id: String(item.source || item.url || hash(JSON.stringify(item))), package: item.name || item.dependency,
        range: item.range, severity: item.severity, title: text(item.title, 300), ...(advisoryUrl(item.url) ? { url: advisoryUrl(item.url) } : {}) };
      const old = advisoryMap.get(advisory.id);
      if (old && JSON.stringify(old) !== JSON.stringify(advisory)) throw new Error("An advisory identity refers to conflicting report data.");
      advisoryMap.set(advisory.id, advisory); ids.push(advisory.id);
    }
    direct.set(name, ids);
  }
  const resolve = (name: string, seen = new Set<string>()): string[] => {
    if (seen.has(name)) return [];
    seen.add(name);
    const entry = report.vulnerabilities[name];
    if (!entry) throw new Error(`The report references a missing transitive vulnerability: ${name}.`);
    return [...new Set([...(direct.get(name) || []), ...entry.via.filter((item: unknown) => typeof item === "string").flatMap((item: string) => resolve(item, new Set(seen)))])].sort();
  };
  const packages = Object.fromEntries(entries.map(([name]) => [name, resolve(name)]));
  const snapshot: AdvisorySnapshot = { sha256: "", reportSha256: hash(raw), capturedAt: at, reportVersion: 2,
    advisories: [...advisoryMap.values()].sort((a, b) => a.id.localeCompare(b.id)), packages };
  snapshot.sha256 = snapshotHash(snapshot);
  return snapshot;
}

function npmCli(): string | null {
  const beside = path.dirname(process.execPath);
  const candidates = [process.env.npm_execpath, path.join(beside, "node_modules", "npm", "bin", "npm-cli.js"), path.join(beside, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js")];
  return candidates.find((candidate): candidate is string => Boolean(candidate) && /npm-cli\.js$/.test(candidate!) && existsSync(candidate!)) || null;
}
/**
 * npm runs in the connected repository, where a .npmrc can interpolate ${NAME} from the environment into a registry address or token.
 * It therefore gets only the scoped network environment, never the process's provider keys or tokens. A private registry is
 * reached through the user's own ~/.npmrc.
 */
export function createNpmAuditRunner(run: typeof execute = execute): AuditRunner {
  return async cwd => {
    const cli = npmCli(), invoke = (args: string[]) => run(cli ? { command: process.execPath, args: [cli, ...args] } : { command: "npm", args }, { cwd, timeoutMs: 90_000, inheritEnv: false, env: networkEnvironment() });
    const version = await invoke(["--version"]);
    if (version.code !== 0 || !/^\d+\.\d+\.\d+/.test(version.stdout.trim())) throw new Error("The npm scanner version could not be established.");
    const result = await invoke(["audit", "--json", "--package-lock-only", "--ignore-scripts"]);
    return { ...result, scannerVersion: version.stdout.trim() };
  };
}
const runNpmAudit = createNpmAuditRunner();

async function source(project: Project): Promise<DependencySource> {
  const [lock, manifest] = await Promise.all([readFile(path.join(project.path, "package-lock.json")), readFile(path.join(project.path, "package.json"))])
    .catch(error => { throw new Error(`Readable package-lock.json and package.json are required at the repository root: ${(error as Error).message}`); });
  const inspected = inspectLockfile(lock.toString("utf8")), parsedManifest = JSON.parse(manifest.toString("utf8"));
  if (!object(parsedManifest)) throw new Error("package.json is malformed.");
  validateDependencyGraph(inspected.lock, parsedManifest);
  const revision = await execute({ command: "git", args: ["-c", "core.fsmonitor=false", "rev-parse", "--verify", "HEAD"] }, { cwd: project.path, timeoutMs: 10_000, inheritEnv: false, env: gitEnvironment() }).then(result => result.code === 0 && /^[a-f0-9]{40,64}$/.test(result.stdout.trim()) ? result.stdout.trim() : undefined).catch(() => undefined);
  return { lockfile: "package-lock.json", lockfileSha256: hash(lock), manifestSha256: hash(manifest), capturedAt: new Date().toISOString(), ...(revision ? { revision } : {}) };
}
const sameSource = (a?: DependencySource, b?: DependencySource) => Boolean(a && b && a.lockfileSha256 === b.lockfileSha256 && a.manifestSha256 === b.manifestSha256 && a.revision === b.revision);
function validStored(value: unknown): value is SecurityScan {
  if (!object(value) || value.scanner !== "npm audit" || !["never", "clean", "findings", "stale", "unavailable"].includes(value.status) || !Array.isArray(value.findings)) return false;
  if (!value.findings.every(validFinding)) return false;
  if (value.schemaVersion !== undefined && value.schemaVersion !== 2) return false;
  if (value.schemaVersion === 2 && value.lastAttempt && (!object(value.lastAttempt) || typeof value.lastAttempt.at !== "string"
    || typeof value.lastAttempt.completedAt !== "string" || !["succeeded", "failed"].includes(value.lastAttempt.status)
    || (value.lastAttempt.source !== undefined && !validSource(value.lastAttempt.source)))) return false;
  if (value.schemaVersion === 2 && ["clean", "findings", "stale"].includes(value.status) && !value.lastSuccess) return false;
  if (value.schemaVersion === 2 && value.lastSuccess) {
    const success = value.lastSuccess;
    if (!object(success) || typeof success.at !== "string" || typeof success.scannerVersion !== "string" || !validSource(success.source)
      || !validSnapshot(success.advisorySnapshot) || !Array.isArray(success.findings) || !success.findings.every(validFinding)
      || JSON.stringify(value.findings) !== JSON.stringify(success.findings) || JSON.stringify(value.source) !== JSON.stringify(success.source)
      || JSON.stringify(value.advisorySnapshot) !== JSON.stringify(success.advisorySnapshot) || value.scannedAt !== success.at) return false;
    if ((value.status === "clean" && success.findings.length) || (value.status === "findings" && !success.findings.length)) return false;
  }
  return true;
}
function validFinding(item: unknown): item is SecurityFinding {
  return object(item) && validName(item.package) && typeof item.id === "string" && typeof item.title === "string" && typeof item.range === "string"
    && severities.includes(item.severity) && ["update", "major", "none"].includes(item.fix) && typeof item.direct === "boolean"
    && Array.isArray(item.via) && item.via.every((name: unknown) => typeof name === "string")
    && (item.advisoryIds === undefined || (Array.isArray(item.advisoryIds) && item.advisoryIds.every((id: unknown) => typeof id === "string")));
}
function validSource(value: unknown): value is DependencySource {
  return object(value) && value.lockfile === "package-lock.json" && /^[a-f0-9]{64}$/.test(value.lockfileSha256)
    && /^[a-f0-9]{64}$/.test(value.manifestSha256) && typeof value.capturedAt === "string"
    && (value.revision === undefined || /^[a-f0-9]{40,64}$/.test(value.revision));
}
function validSnapshot(value: unknown): value is AdvisorySnapshot {
  if (!object(value) || value.reportVersion !== 2 || typeof value.capturedAt !== "string" || !/^[a-f0-9]{64}$/.test(value.sha256)
    || !/^[a-f0-9]{64}$/.test(value.reportSha256) || !Array.isArray(value.advisories) || !object(value.packages)) return false;
  if (!value.advisories.every((item: any) => object(item) && typeof item.id === "string" && validName(item.package) && typeof item.title === "string"
    && severities.includes(item.severity) && validSemverRange(item.range) && (item.url === undefined || advisoryUrl(item.url) === item.url))) return false;
  const ids = new Set(value.advisories.map((item: any) => item.id));
  if (ids.size !== value.advisories.length || !Object.entries(value.packages).every(([name, items]) => validName(name)
    && Array.isArray(items) && items.every(item => typeof item === "string" && ids.has(item)))) return false;
  return snapshotHash(value as AdvisorySnapshot) === value.sha256;
}

export class SecurityScanService {
  private pending = new Map<string, Promise<SecurityScan>>();
  constructor(private directory: string, private runner: AuditRunner = runNpmAudit) {}
  private file(project: Project) { return path.join(this.directory, "security-scans", `${project.id.replace(/[^\w-]/g, "_")}.json`); }
  private async stored(project: Project): Promise<SecurityScan> {
    try {
      const value = JSON.parse(await readFile(this.file(project), "utf8"));
      if (!validStored(value)) return { status: "unavailable", scanner: "npm audit", findings: [], detail: "The saved dependency evidence is malformed or uses an unsupported version. Its file was preserved; scan again with a compatible app." };
      if (!value.schemaVersion && value.status !== "never") return { ...value, status: "stale", detail: "This historical scan has no source or advisory provenance. Scan again before requesting a security repair." };
      return value;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return never();
      return { status: "unavailable", scanner: "npm audit", findings: [], detail: "The saved dependency evidence could not be read. Its file was preserved." };
    }
  }
  /** Reads only; source differences immediately make the successful evidence stale, including after restart. */
  async latest(project: Project): Promise<SecurityScan> {
    const scan = await this.stored(project);
    if (!scan.lastSuccess) return scan;
    try {
      if (!sameSource(scan.lastSuccess.source, await source(project))) return { ...scan, status: scan.status === "unavailable" ? "unavailable" : "stale",
        detail: "The lockfile, manifest or source revision changed since the last successful scan. Earlier findings remain visible; scan again." };
    } catch (error) { return { ...scan, status: "unavailable", detail: `The current dependency source is unavailable: ${(error as Error).message.slice(0, 250)}. Earlier findings remain visible.` }; }
    return scan;
  }
  scan(project: Project): Promise<SecurityScan> {
    const running = this.pending.get(project.id);
    if (running) return running;
    const task = this.run(project).finally(() => this.pending.delete(project.id));
    this.pending.set(project.id, task); return task;
  }
  private async save(project: Project, scan: SecurityScan) {
    const file = this.file(project), temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
    await mkdir(path.dirname(file), { recursive: true });
    try {
      const handle = await open(temporary, "wx", 0o600);
      try { await handle.writeFile(JSON.stringify(scan)); await handle.sync(); } finally { await handle.close(); }
      await rename(temporary, file);
    } finally { await unlink(temporary).catch(error => { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }); }
  }
  private async run(project: Project): Promise<SecurityScan> {
    const previous = await this.stored(project), at = new Date().toISOString();
    let captured: DependencySource | undefined, scannerVersion: string | undefined;
    let scan: SecurityScan;
    try {
      captured = await source(project);
      const result = await this.runner(project.path); scannerVersion = result.scannerVersion || "unreported custom scanner";
      if (![0, 1].includes(result.code)) throw new Error(`npm audit exited ${result.code}; its report is not usable evidence.`);
      const findings = parseNpmAudit(result.stdout), advisorySnapshot = captureAdvisorySnapshot(result.stdout, at);
      if (result.code === 1 && !findings.length) throw new Error("npm audit failed despite an empty advisory report; no clean result is recorded.");
      if (!sameSource(captured, await source(project))) throw new Error("The dependency source changed while npm audit was running. Scan the stable source again.");
      for (const finding of findings) finding.advisoryIds = advisorySnapshot.packages[finding.package];
      const success: SuccessfulScan = { at, source: captured, scannerVersion, findings, advisorySnapshot };
      const advisoryChanged = Boolean(previous.lastSuccess && previous.lastSuccess.advisorySnapshot.sha256 !== advisorySnapshot.sha256);
      const unchanged = sameSource(previous.lastSuccess?.source, captured);
      scan = { schemaVersion: 2, status: findings.length ? "findings" : "clean", scanner: "npm audit", scannerVersion, scannedAt: at, findings,
        source: captured, advisorySnapshot, lastSuccess: success, lastAttempt: { at, completedAt: new Date().toISOString(), status: "succeeded", source: captured, scannerVersion },
        ...(previous.lastSuccess ? { advisoryChanged, previousAdvisorySha256: previous.lastSuccess.advisorySnapshot.sha256, sourceUnchangedSincePreviousSuccess: unchanged } : {}),
        ...(advisoryChanged && unchanged ? { detail: "The advisory database changed while the source stayed the same. Disappearance from this refreshed feed is not evidence of a code fix." } : {}) };
    } catch (error) {
      const detail = `The scan could not finish: ${(error as Error).message.slice(0, 350)}`;
      scan = { ...previous, schemaVersion: 2, status: "unavailable", scanner: "npm audit", detail,
        lastAttempt: { at, completedAt: new Date().toISOString(), status: "failed", source: captured, scannerVersion, detail } };
    }
    await this.save(project, scan); return scan;
  }
}

/** A concise logical command; executeProject provisions the trusted capability outside the customer checkout. */
export function findingCheck(scan: SecurityScan, _project: Project, packageName: string): Command | null {
  const success = scan.lastSuccess;
  if (scan.status !== "findings" || !success || !success.findings.some(item => item.package === packageName) || !success.advisorySnapshot.packages[packageName]?.length) return null;
  const capability: FindingCheckCapability = { id: "npm-advisory-check", version: 1, package: packageName, source: success.source, snapshot: success.advisorySnapshot };
  return { command: "node", args: ["{capabilities}/audit-check.mjs", "{capabilities}/evidence.json"], runnerCapability: structuredClone(capability) };
}
export function scanSummary(scan: SecurityScan) {
  const counts = Object.fromEntries(severities.map(level => [level, scan.findings.filter(finding => finding.severity === level).length])) as Record<Severity, number>;
  return { status: scan.status, scanner: scan.scanner, scannerVersion: scan.scannerVersion, scannedAt: scan.scannedAt, detail: scan.detail, total: scan.findings.length, counts,
    source: scan.source, advisorySha256: scan.advisorySnapshot?.sha256, lastAttempt: scan.lastAttempt,
    lastSuccessfulAt: scan.lastSuccess?.at, advisoryChanged: scan.advisoryChanged, sourceUnchangedSincePreviousSuccess: scan.sourceUnchangedSincePreviousSuccess };
}
export function securityIssues(scan: SecurityScan): ProjectIssue[] {
  return scan.findings.map(finding => {
    const target = finding.fixPackage && finding.fixVersion ? `${finding.fixPackage}@${finding.fixVersion}` : "";
    const effort = finding.fix === "update" ? { difficulty: "easy" as const, reason: "npm reports a fix within the declared version range." }
      : finding.fix === "major" ? { difficulty: "medium" as const, reason: `npm reports a fix that needs a breaking upgrade${target ? ` to ${target}` : ""}.` }
      : { difficulty: "hard" as const, reason: "npm reports no fixed release. The dependency may need to be replaced or the risk accepted." };
    const how = finding.fix === "none" ? "No fixed release is reported. Consider replacing the dependency."
      : `Update ${finding.direct ? "the dependency" : "the dependency that brings it in"}${target ? ` (npm suggests ${target})` : ""} so no installed version is in the affected range.`;
    return { id: `security-${finding.id}`, source: "security", severity: finding.severity, securityPackage: finding.package,
      title: `${finding.package}: ${finding.title}`.slice(0, 500),
      body: [`Affected versions: ${finding.range}.`, finding.direct ? "Declared directly in package.json." : `Installed as a transitive dependency${finding.via.length ? ` through ${finding.via.join(", ")}` : ""}.`, how,
        `Reported by ${scan.scanner}${scan.scannerVersion ? ` ${scan.scannerVersion}` : ""}${scan.scannedAt ? ` on ${scan.scannedAt}` : ""}. The repair check uses this frozen advisory snapshot. Scan again after the fix for current advisory data.`,
        ...(scan.status === "stale" || scan.status === "unavailable" ? ["Earlier evidence is stale or unavailable; rescan before starting this security repair."] : [])].join("\n"),
      url: finding.advisoryUrl, file: "package-lock.json", updatedAt: scan.scannedAt || new Date(0).toISOString(), estimated: false, ...effort };
  });
}
