import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Api } from "../server/api";
import { Store } from "../server/store";
import { SecurityScanService } from "../server/security-scan";
import type { Command, Project, Run } from "../server/types";

const origin = "http://127.0.0.1:3000";
const report = JSON.stringify({ auditReportVersion: 2, vulnerabilities: { vulnerable: { name: "vulnerable", severity: "high", range: "<2.0.0", via: [{ source: 1, name: "vulnerable", title: "Fixture vulnerability", severity: "high", range: "<2.0.0" }], fixAvailable: true } } });
async function post(api: Api, value: unknown) {
  const req = Object.assign(Readable.from([JSON.stringify(value)]), { method: "POST", url: "/api/runs", headers: { host: "127.0.0.1:3000", origin, "content-type": "application/json" } }) as unknown as IncomingMessage;
  let status = 0, data = "";
  const res = { setHeader() {}, writeHead(code: number) { status = code; }, end(value: string) { data = value; } } as unknown as ServerResponse;
  await api.handle(req, res); return { status, data: JSON.parse(data) };
}
test("run API refuses missing, stale and unavailable dependency evidence before any model admission", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "security-api-")), repo = path.join(directory, "repo"); await mkdir(repo);
  const manifest = JSON.stringify({ name: "fixture", dependencies: { vulnerable: "*" } });
  const lock = (version: string) => JSON.stringify({ name: "fixture", lockfileVersion: 3, packages: { "": { name: "fixture", dependencies: { vulnerable: "*" } }, "node_modules/vulnerable": { version } } });
  await writeFile(path.join(repo, "package.json"), manifest); await writeFile(path.join(repo, "package-lock.json"), lock("1.0.0"));
  const store = new Store(path.join(directory, "data")); await store.load();
  const project: Project = { id: "security-api-fixture", name: "Fixture", namespace: "fixture", path: repo, baseBranch: "main", createdAt: new Date().toISOString(), language: "TypeScript", setup: [], checks: [] };
  store.data.projects = [project]; await store.save();
  const api = new Api(store, origin); let admitted = 0, carried: Command[] = [];
  api.workflow.create = async (receivedProject, task, kind, extraChecks = []): Promise<Run> => {
    admitted++; carried = extraChecks;
    return { id: "synthetic-admission", projectId: receivedProject.id, projectName: receivedProject.name, kind, task, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), status: "blocked", phases: [], attempt: 0, branch: "", worktree: "", baseSha: "", candidateSha: "", reviewedSha: "", facts: [], findings: [], checks: [], diff: "", changedFiles: [], events: [], settings: structuredClone(store.data.settings) };
  };
  const service = new SecurityScanService(store.directory, async () => ({ code: 1, stdout: report, output: report, scannerVersion: "fixture" })); api.security = service;
  const input = { projectId: project.id, task: "Repair the reported vulnerability", kind: "change", securityPackage: "vulnerable" };
  try {
    let result = await post(api, input); assert.equal(result.status, 400); assert.match(result.data.error, /new dependency scan/); assert.equal(admitted, 0);
    await service.scan(project);
    result = await post(api, { ...input, securityPackage: "not-reported" }); assert.equal(result.status, 400); assert.equal(admitted, 0);
    await writeFile(path.join(repo, "package-lock.json"), lock("2.0.0"));
    result = await post(api, input); assert.equal(result.status, 400); assert.match(result.data.error, /source-bound/); assert.equal(admitted, 0);
    await writeFile(path.join(repo, "package-lock.json"), lock("1.0.0"));
    await new SecurityScanService(store.directory, async () => { throw new Error("offline fixture"); }).scan(project);
    result = await post(api, input); assert.equal(result.status, 400); assert.equal(admitted, 0);
    await service.scan(project);
    result = await post(api, input); assert.equal(result.status, 201); assert.equal(admitted, 1); assert.equal(carried.length, 1);
    assert.equal(carried[0].runnerCapability?.id, "npm-advisory-check"); assert.equal(carried[0].runnerCapability?.package, "vulnerable");
    assert.equal(await readFile(path.join(repo, "package-lock.json"), "utf8"), lock("1.0.0"));
  } finally { await api.shutdown(); assert.equal(path.dirname(directory), tmpdir()); await rm(directory, { recursive: true, force: true }); }
});
