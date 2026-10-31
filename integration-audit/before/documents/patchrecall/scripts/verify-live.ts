// Explicit live verification: consumes provider requests and uses disposable
// repositories/namespaces. No fixture engine can satisfy these checks.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { Api } from "../server/api";
import { Store, dataRoot, defaults } from "../server/store";
import { execute, git, redact } from "../server/process";
import { memoryEnvironment } from "../server/env";
import { Workflow } from "../server/workflow";
import type { Run } from "../server/types";

const id = randomUUID().replaceAll("-", "");
const directory = path.join(dataRoot, "live-verification-" + id);
await mkdir(directory, { recursive: true });
const store = new Store(path.join(directory, "state"));
await store.load();
store.data.settings = { ...defaults(),
  model: process.env.PATCHRECALL_CODING_MODEL || "gemini/gemini-3.5-flash-lite",
  memoryProvider: "gemini",
  memoryModel: process.env.PATCHRECALL_MEMORY_MODEL || "gemini-3.1-flash-lite",
  embeddingModel: process.env.PATCHRECALL_EMBEDDING_MODEL || "gemini-embedding-001",
  rerankerModel: process.env.PATCHRECALL_MEMORY_MODEL || "gemini-3.1-flash-lite",
  maxAttempts: 2, timeoutSeconds: 150, reviewPolicy: "best_effort",
};
const workflow = new Workflow(store);
let api: Api;
const server = createServer((req, res) => { void api.handle(req, res); });
await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
const origin = "http://127.0.0.1:" + (server.address() as { port: number }).port;
api = new Api(store, origin, workflow);
const post = async <T>(route: string, payload: unknown): Promise<T> => {
  const response = await fetch(origin + "/api/" + route, { method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "HTTP " + response.status);
  return result as T;
};
const namespaces: string[] = [];
const evidence: Record<string, unknown>[] = [];
const cases = [
  { name: "bug", source: "export const sum = (a,b) => a - b;\n", task: "Fix sum in math.mjs so it adds the two inputs. Preserve check.mjs unchanged.", check: "assert.equal(sum(2,3),5); assert.equal(sum(-2,3),1);" },
  { name: "feature", source: "export const sum = (a,b) => a + b;\n", task: "Add an exported multiply(a,b) function in math.mjs that multiplies numbers. Preserve sum behavior and check.mjs unchanged.", check: "assert.equal(sum(2,3),5);" },
  { name: "refactor", source: "export function sum(a,b) { const answer = a + b; return answer; }\n", task: "Refactor sum in math.mjs to directly return a + b without a temporary variable. Keep the named function export, behavior, and check.mjs unchanged.", check: "assert.equal(sum(2,3),5);" },
];
try {
  for (const item of cases) {
    const repo = path.join(directory, item.name);
    await mkdir(repo);
    await git(repo, ["init", "-b", "main"]);
    await writeFile(path.join(repo, "math.mjs"), item.source);
    await writeFile(path.join(repo, "check.mjs"), "import assert from 'node:assert/strict'; import {sum} from './math.mjs';\n" + item.check + "\n");
    await git(repo, ["add", "."]);
    await git(repo, ["-c", "user.name=AutomateCLI verification", "-c", "user.email=verification@localhost", "commit", "-m", "Disposable baseline"]);
    const base = await git(repo, ["rev-parse", "HEAD"]);
    const project = { id: randomUUID(), name: "Live " + item.name, path: repo,
      namespace: "automatecli_verify_" + id + "_" + item.name, baseBranch: "main", language: "JavaScript",
      setup: [], checks: [{ command: process.execPath, args: ["check.mjs"] }], createdAt: new Date().toISOString() };
    store.data.projects.push(project);
    namespaces.push(project.namespace, project.namespace + "__diagnostics");
    await store.save();
    if (item.name === "bug") {
      const created = await post<Run>("runs", { projectId: project.id, kind: "ask", task: "Explain what math.mjs exports and whether sum currently adds its inputs. Cite the file." });
      await workflow.activeTasks.get(created.id);
      const answer = store.data.runs.find(run => run.id === created.id)!;
      assert.equal(answer.status, "completed", answer.error);
      assert.match(answer.answer || "", /sum/);
      assert.equal(answer.checks.length, 0);
      assert.equal(await git(repo, ["rev-parse", "HEAD"]), base);
      assert.equal(await git(repo, ["status", "--porcelain"]), "");
      evidence.push({ case: "ask", status: answer.status, answerPresent: Boolean(answer.answer), originalUnchanged: true, checksClaimed: 0 });
      console.log("PASS ask: real answer; original unchanged; no checks claimed.");
    }
    const created = await post<Run>("runs", { projectId: project.id, kind: "change", task: item.task });
    await workflow.activeTasks.get(created.id);
    const run = store.data.runs.find(run => run.id === created.id)!;
    assert.equal(run.status, "awaiting_memory", run.error);
    assert.ok(run.diff);
    assert.ok(run.checks.every(check => check.code === 0 && !check.error));
    assert.equal(await git(repo, ["diff", base, run.candidateSha, "--", "check.mjs"]), "", "Verification test was changed");
    const candidate = await execute({ command: process.execPath, args: ["--input-type=module", "-e",
      item.name === "feature" ? "import assert from 'node:assert/strict'; import {sum,multiply} from './math.mjs'; assert.equal(sum(2,3),5); assert.equal(multiply(6,7),42); assert.equal(multiply(-2,3),-6);"
      : item.name === "refactor" ? "import assert from 'node:assert/strict'; import {readFileSync} from 'node:fs'; import {sum} from './math.mjs'; assert.equal(sum(-2,3),1); assert.ok(!readFileSync('math.mjs','utf8').includes('const answer'));"
      : "import assert from 'node:assert/strict'; import {sum} from './math.mjs'; assert.equal(sum(0,0),0); assert.equal(sum(-3,-4),-7);" ] },
      { cwd: run.worktree, inheritEnv: false, timeoutMs: 10_000 });
    assert.equal(candidate.code, 0, candidate.output);
    await post("runs/" + run.id + "/action", { action: "finish" });
    await workflow.activeTasks.get(run.id);
    assert.equal(run.status, "completed", run.error);
    assert.equal(await git(repo, ["rev-parse", "HEAD"]), base);
    assert.equal(await git(repo, ["status", "--porcelain"]), "");
    evidence.push({ case: item.name, status: run.status, baseline: run.baseline?.checks.map(c => c.code),
      candidate: run.checks.map(c => c.code), independentAssertionsPassed: true, originalUnchanged: true,
      reviewed: Boolean(run.reviewedSha), reviewError: run.reviewError && redact(run.reviewError),
      receipts: run.memoryReceipts?.map(r => ({ kind: r.kind, status: r.status })) });
    console.log("PASS " + item.name + ": real patch and independent assertions; review " + (run.reviewedSha ? "completed" : "unavailable (explicitly unreviewed)") + ".");
    await writeFile(path.join(directory, "evidence.json"), JSON.stringify(evidence, null, 2));
  }
} catch (error) {
  await writeFile(path.join(directory, "failure.txt"), redact((error as Error).message));
  console.error("Live verification failed: " + redact((error as Error).message).replace(/[A-Za-z]:[\\/][^\r\n]*/g, "<REDACTED>"));
  process.exitCode = 1;
} finally {
  await new Promise<void>(resolve => server.close(() => resolve()));
  // Remove only the fresh graph namespaces allocated by this invocation.
  const python = store.data.settings.python;
  const cleanup = "import asyncio,json,os,sys\nfrom neo4j import AsyncGraphDatabase\nasync def main():\n groups=json.load(sys.stdin)\n assert all(x.startswith('automatecli_verify_') for x in groups)\n async with AsyncGraphDatabase.driver(os.environ['NEO4J_URI'],auth=(os.getenv('NEO4J_USER','neo4j'),os.environ['NEO4J_PASSWORD'])) as d:\n  async with d.session(database=os.getenv('NEO4J_DATABASE') or None) as s:\n   r=await s.run('MATCH (n) WHERE n.group_id IN $groups DETACH DELETE n',groups=groups)\n   await r.consume()\nasyncio.run(main())";
  if (namespaces.length) {
    try {
      const cleaned = await execute({ command: python.command, args: [...python.args, "-B", "-c", cleanup] },
        { input: JSON.stringify(namespaces), inheritEnv: false, env: memoryEnvironment(store.data.settings), timeoutMs: 30_000 });
      console.log(cleaned.code === 0 ? "Disposable graph namespaces cleaned." : "Graph cleanup incomplete; private evidence retained.");
    } catch { console.log("Graph cleanup unavailable; private evidence retained."); }
  }
}
