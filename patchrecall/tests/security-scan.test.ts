import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, readFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { captureAdvisorySnapshot, findingCheck, isFindingCheck, parseNpmAudit, scanSummary, SecurityScanService, securityIssues, type AuditRunner } from "../server/security-scan";
import { findingBaselineProblem, findingCandidateProblem } from "../server/security-evidence";
import { prepareFindingCapability, findingCapabilityFiles } from "../server/security-runtime";
import { evaluateFinding } from "../scripts/audit-check.mjs";
import { execute } from "../server/process";
import { createHash } from "node:crypto";
import type { CheckResult } from "../server/types";
import { sortIssues, type ProjectIssue } from "../server/project-issues";
import type { Project } from "../server/types";

const report = JSON.stringify({
  auditReportVersion: 2,
  vulnerabilities: {
    "left-pad": { name: "left-pad", severity: "low", isDirect: true, via: [{ source: 1, name: "left-pad", title: "Padding overflow", url: "https://github.com/advisories/GHSA-aaaa-bbbb-cccc", severity: "low", range: "<1.3.0" }], range: "<1.3.0", fixAvailable: true },
    "shell-quote": { name: "shell-quote", severity: "critical", isDirect: false, via: [{ source: 2, name: "shell-quote", title: "Command injection", url: "https://evil.test/advisory", severity: "critical", range: "<=1.7.2" }], range: "<=1.7.2", fixAvailable: { name: "launcher", version: "3.0.0", isSemVerMajor: true } },
    "launcher": { name: "launcher", severity: "critical", isDirect: true, via: ["shell-quote"], range: "<3.0.0", fixAvailable: false },
  },
});
const project = (root: string): Project => ({ id: "scan-fixture", name: "Fixture", namespace: "scan_fixture", path: root, createdAt: "2026-11-10T10:00:00Z", baseBranch: "main", language: "TypeScript", setup: [], checks: [] });
const cleanReport = JSON.stringify({ auditReportVersion: 2, vulnerabilities: {} });
const lockfile = (version = "1.7.2") => JSON.stringify({ name: "fixture", lockfileVersion: 3, packages: { "": { name: "fixture", version: "1.0.0" }, "node_modules/shell-quote": { version }, "node_modules/left-pad": { version: "1.2.0" }, "node_modules/launcher": { version: "2.0.0" } } });
const manifest = JSON.stringify({ name: "fixture", version: "1.0.0" });
const writeSource = async (root: string, version = "1.7.2") => { await writeFile(path.join(root, "package.json"), manifest); await writeFile(path.join(root, "package-lock.json"), lockfile(version)); };
const auditRunner: AuditRunner = async () => ({ code: 1, stdout: report, output: report, scannerVersion: "11.20.0-fixture" });

test("an npm audit report becomes findings ordered by severity, with the fix npm reports and only trusted advisory links", () => {
  const findings = parseNpmAudit(report);
  assert.deepEqual(findings.map(finding => finding.package), ["launcher", "shell-quote", "left-pad"]);
  const [launcher, shellQuote, leftPad] = findings;
  assert.equal(launcher.fix, "none");
  assert.equal(launcher.title, "Vulnerable through shell-quote");
  assert.deepEqual(launcher.via, ["shell-quote"]);
  assert.equal(shellQuote.fix, "major");
  assert.equal(shellQuote.fixVersion, "3.0.0");
  assert.equal(shellQuote.advisoryUrl, undefined, "a link outside the known advisory hosts is dropped");
  assert.equal(leftPad.fix, "update");
  assert.equal(leftPad.advisoryUrl, "https://github.com/advisories/GHSA-aaaa-bbbb-cccc");
});

test("a registry error or a non-report is an error, never a clean result", () => {
  assert.throws(() => parseNpmAudit(JSON.stringify({ error: { code: "ENOLOCK", summary: "This command requires an existing lockfile." } })), /requires an existing lockfile/);
  assert.throws(() => parseNpmAudit("npm ERR! network"), /JSON report/);
  assert.throws(() => parseNpmAudit("{}"), /vulnerabilities section/);
  assert.deepEqual(parseNpmAudit(cleanReport), []);
  assert.throws(() => parseNpmAudit(JSON.stringify({ auditReportVersion: 2, vulnerabilities: [] })), /vulnerabilities section/);
  assert.throws(() => parseNpmAudit(JSON.stringify({ auditReportVersion: 1, vulnerabilities: {} })), /report version/);
  assert.throws(() => parseNpmAudit(JSON.stringify({ auditReportVersion: 2, vulnerabilities: { ignored: { severity: "unknown", via: [], range: "*" } } })), /malformed vulnerability/);
  assert.throws(() => parseNpmAudit(JSON.stringify({ auditReportVersion: 2, vulnerabilities: {}, metadata: { vulnerabilities: { critical: 1, high: 0, moderate: 0, low: 0, info: 0, total: 1 } } })), /inconsistent vulnerability totals/);
});

test("findings become open work whose difficulty follows the reported fix, and urgent ones sort first", () => {
  const issues = securityIssues({ status: "findings", scanner: "npm audit", scannedAt: "2026-11-10T10:00:00.000Z", findings: parseNpmAudit(report) });
  assert.deepEqual(issues.map(issue => [issue.source, issue.severity, issue.difficulty, issue.estimated]), [["security", "critical", "hard", false], ["security", "critical", "medium", false], ["security", "low", "easy", false]]);
  assert.match(issues[1].body, /npm suggests launcher@3\.0\.0/);
  assert.match(issues[1].body, /Scan again after the fix/);
  const typo: ProjectIssue = { id: "github-1", source: "github", title: "Typo", body: "", difficulty: "easy", reason: "", estimated: true, updatedAt: "2026-11-10T11:00:00Z" };
  assert.deepEqual(sortIssues([typo, ...issues]).map(issue => issue.id), ["security-npm-shell-quote", "security-npm-launcher", "github-1", "security-npm-left-pad"]);
});

test("a scan needs a lockfile, stores its result, and a failed rescan keeps the earlier findings", async () => {
  const data = await mkdtemp(path.join(tmpdir(), "scan-data-")), root = await mkdtemp(path.join(tmpdir(), "scan-repo-"));
  let calls = 0, fail = false;
  const runner: AuditRunner = async () => { calls++; if (fail) throw new Error("registry unreachable"); return { code: 1, stdout: report, output: report }; };
  try {
    const service = new SecurityScanService(data, runner);
    assert.equal((await service.latest(project(root))).status, "never");
    const missing = await service.scan(project(root));
    assert.equal(missing.status, "unavailable");
    assert.match(missing.detail || "", /package-lock\.json/);
    assert.equal(calls, 0, "the scanner does not run without a lockfile");

    await writeSource(root);
    const [first, second] = await Promise.all([service.scan(project(root)), service.scan(project(root))]);
    assert.equal(calls, 1, "concurrent requests share one scan");
    assert.equal(first, second);
    assert.equal(first.status, "findings", "exit code 1 with a report is a result, not a failure");
    assert.deepEqual(scanSummary(first).counts, { critical: 2, high: 0, moderate: 0, low: 1, info: 0 });
    assert.equal((await new SecurityScanService(data, runner).latest(project(root))).findings.length, 3, "the result survives a restart");

    fail = true;
    const failed = await service.scan(project(root));
    assert.equal(failed.status, "unavailable");
    assert.match(failed.detail || "", /registry unreachable/);
    assert.equal(failed.findings.length, 3);
    assert.equal(failed.scannedAt, first.scannedAt);
    assert.equal((await service.latest(project(root))).status, "unavailable", "a failed attempt remains unavailable after refresh");
    assert.equal((await new SecurityScanService(data).latest(project(root))).lastAttempt?.status, "failed", "the failed attempt survives restart");
    assert.equal(failed.lastSuccess?.advisorySnapshot.sha256, first.advisorySnapshot?.sha256, "successful findings and their provenance remain available");
  } finally { await rm(data, { recursive: true, force: true }); await rm(root, { recursive: true, force: true }); }
});

test("a source-bound finding gets a portable checker for host and container, while historical scans cannot authorize a repair", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "scan-capability-")), data = await mkdtemp(path.join(tmpdir(), "scan-capability-data-"));
  try {
    await writeSource(root);
    const host = project(root), scan = await new SecurityScanService(data, auditRunner).scan(host), check = findingCheck(scan, host, "shell-quote");
    assert.ok(check);
    assert.equal(check.command, "node");
    assert.deepEqual(check.args, ["{capabilities}/audit-check.mjs", "{capabilities}/evidence.json"]);
    assert.equal(isFindingCheck(check), true);
    assert.equal(isFindingCheck({ command: "npm", args: ["test"] }), false);
    assert.equal(findingCheck(scan, host, "not-in-the-scan"), null);
    assert.deepEqual(findingCheck(scan, { ...host, runtime: { mode: "container", toolchain: "node", requirements: [], notes: [] } }, "shell-quote"), check);
    assert.equal(findingCheck({ status: "findings", scanner: "npm audit", findings: parseNpmAudit(report) }, host, "shell-quote"), null);
    assert.equal(findingCheck({ ...scan, status: "stale" }, host, "shell-quote"), null);
    assert.equal(securityIssues(scan)[0].securityPackage, "launcher");
  } finally { await rm(root, { recursive: true, force: true }); await rm(data, { recursive: true, force: true }); }
});

test("lockfile and manifest changes make evidence stale across restart and unsupported sources persist unavailable attempts", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "scan-source-")), data = await mkdtemp(path.join(tmpdir(), "scan-source-data-"));
  try {
    await writeSource(root);
    const repo = project(root), service = new SecurityScanService(data, auditRunner), first = await service.scan(repo);
    assert.equal(first.source?.lockfileSha256, createHash("sha256").update(lockfile()).digest("hex"));
    assert.equal(first.scannerVersion, "11.20.0-fixture");
    await writeSource(root, "1.7.3");
    assert.equal((await new SecurityScanService(data).latest(repo)).status, "stale");
    await writeSource(root);
    await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "changed" }));
    assert.equal((await service.latest(repo)).status, "stale");
    await writeFile(path.join(root, "package-lock.json"), "{}");
    const failed = await service.scan(repo);
    assert.equal(failed.status, "unavailable");
    assert.match(failed.detail || "", /versions 2 and 3/);
    assert.equal(failed.lastSuccess?.source.lockfileSha256, first.source?.lockfileSha256);
    assert.equal((await new SecurityScanService(data).latest(repo)).status, "unavailable");
  } finally { await rm(root, { recursive: true, force: true }); await rm(data, { recursive: true, force: true }); }
});

test("failed process, source mutation during scan, and malformed saved evidence never become clean", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "scan-invalid-")), data = await mkdtemp(path.join(tmpdir(), "scan-invalid-data-"));
  try {
    await writeSource(root); const repo = project(root);
    const badExit = await new SecurityScanService(data, async () => ({ code: 2, stdout: cleanReport, output: "failed" })).scan(repo);
    assert.equal(badExit.status, "unavailable"); assert.match(badExit.detail || "", /exited 2/);
    const contradictory = await new SecurityScanService(data, async () => ({ code: 1, stdout: cleanReport, output: "failed" })).scan(repo);
    assert.equal(contradictory.status, "unavailable"); assert.match(contradictory.detail || "", /empty advisory report/);
    const race = await new SecurityScanService(data, async () => { await writeSource(root, "1.7.3"); return auditRunner(root); }).scan(repo);
    assert.equal(race.status, "unavailable"); assert.match(race.detail || "", /changed while/);
    const file = path.join(data, "security-scans", `${repo.id}.json`);
    const corrupt = '{"status":"clean","findings":[null]'; await writeFile(file, corrupt);
    assert.equal((await new SecurityScanService(data).latest(repo)).status, "unavailable");
    assert.equal(await readFile(file, "utf8"), corrupt, "read does not discard corrupt evidence");
    await writeSource(root); const valid = await new SecurityScanService(data, auditRunner).scan(repo);
    const malformedNested = JSON.parse(JSON.stringify(valid)); malformedNested.lastSuccess.findings[0] = null;
    await writeFile(file, JSON.stringify(malformedNested));
    assert.equal((await new SecurityScanService(data).latest(repo)).status, "unavailable", "malformed nested evidence cannot be used by a repair");
  } finally { await rm(root, { recursive: true, force: true }); await rm(data, { recursive: true, force: true }); }
});

test("a refreshed advisory feed can remove a finding without allowing the original pinned check to claim a fix", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "scan-feed-")), data = await mkdtemp(path.join(tmpdir(), "scan-feed-data-"));
  try {
    await writeSource(root); const repo = project(root), initial = await new SecurityScanService(data, auditRunner).scan(repo), check = findingCheck(initial, repo, "shell-quote")!;
    const refreshed = await new SecurityScanService(data, async () => ({ code: 0, stdout: cleanReport, output: cleanReport, scannerVersion: "11.20.0" })).scan(repo);
    assert.equal(refreshed.status, "clean"); assert.equal(refreshed.advisoryChanged, true); assert.equal(refreshed.sourceUnchangedSincePreviousSuccess, true);
    assert.match(refreshed.detail || "", /not evidence of a code fix/);
    assert.notEqual(refreshed.advisorySnapshot?.sha256, check.runnerCapability?.snapshot.sha256);
    const receipt = evaluateFinding(check.runnerCapability!, lockfile(), manifest);
    assert.equal(receipt.status, "affected");
    assert.equal(receipt.snapshotSha256, initial.advisorySnapshot?.sha256);
  } finally { await rm(root, { recursive: true, force: true }); await rm(data, { recursive: true, force: true }); }
});

test("portable checker executes offline without npm or host-library paths and proves baseline presence then candidate resolution", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "scan-offline-")), data = await mkdtemp(path.join(tmpdir(), "scan-offline-data-"));
  try {
    await writeSource(root); const repo = project(root), scan = await new SecurityScanService(data, auditRunner).scan(repo), check = findingCheck(scan, repo, "shell-quote")!;
    const files = await findingCapabilityFiles(check);
    assert.equal(files.semverVersion, "7.8.5"); assert.equal(files.files.length, 2);
    for (const file of files.files) assert.equal(createHash("sha256").update(file.content).digest("hex"), file.sha256);
    const prepared = await prepareFindingCapability(check);
    try {
      assert.equal(prepared.directory.startsWith(root), false, "capability is outside the customer checkout");
      const run = async (): Promise<CheckResult> => { const result = await execute(prepared.command, { cwd: root, inheritEnv: false, env: { PATH: "", npm_config_registry: "https://invalid.invalid" } }); return { command: check, code: result.code, output: result.output, at: new Date().toISOString() }; };
      const baseline = await run(); assert.equal(baseline.code, 1); assert.equal(findingBaselineProblem(baseline), undefined);
      await writeSource(root, "1.7.3"); const candidate = await run(); assert.equal(candidate.code, 0); assert.equal(findingCandidateProblem(candidate), undefined);
      assert.match(findingBaselineProblem(candidate) || "", /did not reproduce/);
      await writeFile(path.join(root, "package-lock.json"), "not JSON"); const unavailable = await run(); assert.equal(unavailable.code, 2); assert.match(findingCandidateProblem(unavailable) || "", /malformed/);
      assert.match(findingCandidateProblem({ ...candidate, output: "Everything passed" }) || "", /pinned advisory snapshot/);
      assert.match(findingCandidateProblem({ ...candidate, output: candidate.output + "\n" + candidate.output }) || "", /pinned advisory snapshot/);
    } finally { await prepared.cleanup(); await assert.rejects(readFile(prepared.command.args[0]), /ENOENT/); }
  } finally { await rm(root, { recursive: true, force: true }); await rm(data, { recursive: true, force: true }); }
});

test("a new Git revision invalidates unchanged dependency evidence and records the precise scanned revision", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "scan-revision-")), data = await mkdtemp(path.join(tmpdir(), "scan-revision-data-"));
  const git = async (args: string[]) => { const result = await execute({ command: "git", args }, { cwd: root }); assert.equal(result.code, 0, result.output); return result.stdout.trim(); };
  try {
    await writeSource(root); await git(["init", "-b", "main"]); await git(["config", "user.name", "Scan Fixture"]); await git(["config", "user.email", "scan@example.test"]);
    await git(["add", "."]); await git(["commit", "-m", "baseline"]);
    const service = new SecurityScanService(data, auditRunner), repo = project(root), scan = await service.scan(repo);
    assert.equal(scan.source?.revision, await git(["rev-parse", "HEAD"]));
    await git(["commit", "--allow-empty", "-m", "new revision"]);
    const changed = await new SecurityScanService(data).latest(repo);
    assert.equal(changed.status, "stale"); assert.equal(changed.source?.revision, scan.source?.revision);
  } finally { await rm(root, { recursive: true, force: true }); await rm(data, { recursive: true, force: true }); }
});

test("frozen checker refuses omitted dependencies or an unsynchronized manifest instead of claiming their vulnerabilities resolved", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "scan-graph-")), data = await mkdtemp(path.join(tmpdir(), "scan-graph-data-"));
  try {
    await writeSource(root); const repo = project(root), scan = await new SecurityScanService(data, auditRunner).scan(repo), capability = findingCheck(scan, repo, "shell-quote")!.runnerCapability!;
    const manifestGraph = JSON.stringify({ name: "fixture", dependencies: { launcher: "2.0.0" } });
    const brokenGraph = { name: "fixture", lockfileVersion: 3, packages: { "": { name: "fixture", dependencies: { launcher: "2.0.0" } }, "node_modules/launcher": { version: "2.0.0", dependencies: { "shell-quote": "^1.7.2" } } } };
    const missing = evaluateFinding(capability, JSON.stringify(brokenGraph), manifestGraph);
    assert.equal(missing.status, "unavailable"); assert.match(missing.detail || "", /omits the required dependency shell-quote/);
    const mismatch = evaluateFinding(capability, lockfile("1.7.3"), manifestGraph);
    assert.equal(mismatch.status, "unavailable"); assert.match(mismatch.detail || "", /differs from the lockfile root/);
    const linked = { name: "fixture", lockfileVersion: 3, packages: { "": { name: "fixture", dependencies: { launcher: "2.0.0" } }, "node_modules/launcher": { version: "2.0.0", dependencies: { "shell-quote": "^1.7.2" } }, "node_modules/shell-quote": { version: "1.7.3" } } };
    assert.equal(evaluateFinding(capability, JSON.stringify(linked), manifestGraph).status, "resolved");
  } finally { await rm(root, { recursive: true, force: true }); await rm(data, { recursive: true, force: true }); }
});

test("bundled npm semver evaluates disjoint, wildcard, hyphen, caret and prerelease ranges conservatively", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "scan-semver-")), data = await mkdtemp(path.join(tmpdir(), "scan-semver-data-"));
  try {
    await writeSource(root); const repo = project(root), scan = await new SecurityScanService(data, auditRunner).scan(repo), initial = findingCheck(scan, repo, "shell-quote")!.runnerCapability!;
    for (const [range, version, affected] of [["^1.2.0 || >=2.0.0 <2.3.4", "2.3.3", true], ["^1.2.0 || >=2.0.0 <2.3.4", "2.3.4", false], ["1.2.x", "1.2.9", true], ["1.2.0 - 1.7.2", "1.7.3", false], ["<1.7.3", "1.7.3-beta.1", true]] as const) {
      const raw = JSON.stringify({ auditReportVersion: 2, vulnerabilities: { "shell-quote": { name: "shell-quote", severity: "high", via: [{ source: 2, name: "shell-quote", title: "Fixture advisory", severity: "high", range }], range, fixAvailable: true } } });
      const capability = { ...initial, snapshot: captureAdvisorySnapshot(raw) };
      assert.equal(evaluateFinding(capability, lockfile(version), manifest).status, affected ? "affected" : "resolved", `${version} against ${range}`);
    }
    assert.throws(() => captureAdvisorySnapshot(JSON.stringify({ auditReportVersion: 2, vulnerabilities: { "shell-quote": { severity: "high", via: [], range: "arbitrary text" } } })), /malformed vulnerability/);
  } finally { await rm(root, { recursive: true, force: true }); await rm(data, { recursive: true, force: true }); }
});

test("transitive findings use underlying frozen advisory ranges and invalid capability checksums are rejected", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "scan-transitive-")), data = await mkdtemp(path.join(tmpdir(), "scan-transitive-data-"));
  try {
    await writeSource(root); const repo = project(root), scan = await new SecurityScanService(data, auditRunner).scan(repo), check = findingCheck(scan, repo, "launcher")!;
    assert.deepEqual(check.runnerCapability?.snapshot.packages.launcher, ["2"]);
    assert.equal(evaluateFinding(check.runnerCapability!, lockfile(), manifest).status, "affected");
    assert.equal(evaluateFinding(check.runnerCapability!, lockfile("1.7.3"), manifest).status, "resolved");
    const tampered = structuredClone(check); tampered.runnerCapability!.snapshot.advisories[0].range = "<0.0.0";
    await assert.rejects(findingCapabilityFiles(tampered), /checksum/);
    assert.equal(evaluateFinding(tampered.runnerCapability!, lockfile(), manifest).status, "unavailable");
  } finally { await rm(root, { recursive: true, force: true }); await rm(data, { recursive: true, force: true }); }
});
