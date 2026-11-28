import assert from "node:assert/strict";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Pool } from "pg";
import { findExecutable, git } from "../../server/process";
import type { Run } from "../../server/types";
import type { installRunnerFixture } from "../helpers/runner-cli";

export async function readLiveBrowserModel() {
  const portValue = process.env.AUTOMATECLI_RUNNER_LIVE_OLLAMA_PORT;
  const name = process.env.AUTOMATECLI_RUNNER_LIVE_OLLAMA_MODEL;
  if (!portValue && !name) return;
  const port = Number(portValue);
  assert.ok(name && Number.isInteger(port) && port > 0 && port <= 65_535, "Set a loopback Ollama port and installed model tag together.");
  const origin = `http://127.0.0.1:${port}`;
  const tags = await fetch(`${origin}/api/tags`, { signal: AbortSignal.timeout(3_000), redirect: "error" });
  assert.equal(tags.status, 200);
  const tag = (await tags.json()).models.find((item: { name: string }) => item.name === name);
  assert.match(tag?.digest ?? "", /^[a-f0-9]{64}$/);
  return { name, port, digest: tag.digest as string, origin };
}

type FixtureRepair = {
  installed: Awaited<ReturnType<typeof installRunnerFixture>>;
  profile: string;
  vaultKey: string;
  bindingArgs: string[];
  ownerToken: string;
  tenantId: string;
  projectId: string;
  admin: Pool;
  model: NonNullable<Awaited<ReturnType<typeof readLiveBrowserModel>>>;
};

export async function qualifyBrowserRepair(fixture: FixtureRepair, browser: {
  queue: (runId: string) => Promise<void>;
  observe: (runId: string, status: string) => Promise<void>;
}) {
  const { installed, profile, vaultKey, bindingArgs, ownerToken, tenantId, projectId, admin, model } = fixture;
  const source = path.join(profile, "live-source"), policy = path.join(profile, "live-policy.json");
  await mkdir(source);
  const initial = "export const sum = (a,b) => a - b;\n";
  const sumFile = path.join(source, "sum.mjs");
  const task = "Fix sum.mjs so sum(a, b) adds two numbers. In the existing export, replace subtraction with addition. Change only sum.mjs.";
  await writeFile(sumFile, initial);
  await writeFile(path.join(source, "check.mjs"), "import assert from 'node:assert/strict'; import {sum} from './sum.mjs'; assert.equal(sum(2,3),5); assert.equal(sum(-4,2),-2);\n");
  await git(source, ["init", "-b", "main"]);
  await git(source, ["add", "."]);
  await git(source, ["-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-m", "Fixture baseline"]);
  const base = await git(source, ["rev-parse", "HEAD"]);
  await writeFile(policy, JSON.stringify({ version: 1, repositories: [{ alias: "browser-repair", projectId, root: source,
    git: findExecutable("git"), files: ["sum.mjs"], checks: [{ id: "sum-check", toolRef: "node", args: ["check.mjs"], cwd: ".", timeoutSeconds: 15, secretRefs: [] }],
    model: { id: "local-ollama", name: model.name, digest: model.digest, port: model.port }, deadlineSeconds: 180,
    contextTokens: 8_192, outputTokens: 768, modelCalls: 6 }] }));
  const call = async (command: string, args: string[], input = "", timeout?: number) => {
    const result = await installed([command, ...bindingArgs, "--policy", policy, ...args], input, timeout);
    assert.equal(result.code, 0, `${command} failed. ${result.stderr}`);
    return JSON.parse(result.stdout);
  };
  const { runId, baseSha } = await call("stage", ["--alias", "browser-repair"], `${task}\n`);
  assert.equal(baseSha, base);
  const draft = await call("draft", ["--run", runId], `${ownerToken}\n`);
  assert.equal(draft.id, runId);
  assert.match(draft.task, /^local-task-v1:/);
  assert.ok(!JSON.stringify(draft).includes(task));
  const { job, authority } = await call("template", ["--tenant", tenantId, "--run", runId]);
  await admin.query("UPDATE automatecli.project_execution_templates SET job_json=$2,authority_json=$3,revision=revision+1 WHERE project_id=$1", [projectId, job, authority]);
  await browser.queue(runId);
  const queued = await admin.query("SELECT id FROM automatecli.jobs WHERE run_id=$1 AND queue_status='queued'", [runId]);
  assert.equal(queued.rowCount, 1);
  const jobId = queued.rows[0].id;

  const warmed = await fetch(`${model.origin}/api/chat`, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model: model.name, messages: [], stream: false, keep_alive: "90s", options: { num_ctx: 8192 } }),
    signal: AbortSignal.timeout(30_000), redirect: "error" });
  assert.equal(warmed.status, 200, await warmed.text());
  const runtime = await fetch(`${model.origin}/api/ps`, { signal: AbortSignal.timeout(3_000), redirect: "error" });
  assert.equal(runtime.status, 200);
  assert.ok((await runtime.json()).models.some((item: { digest: string; context_length: number }) => item.digest === model.digest && item.context_length >= 8192));

  const result = await call("start", ["--once"], "", 165_000);
  const attemptsPath = path.join(profile, ".automatecli", "execution", vaultKey.slice(0, 32));
  const attempts = (await readdir(attemptsPath)).filter(file => file.startsWith("attempt-"));
  assert.equal(attempts.length, 1);
  const { runs: [run] } = JSON.parse(await readFile(path.join(attemptsPath, attempts[0], "work", "state.json"), "utf8")) as { runs: Run[] };
  assert.equal(result.state, "candidate-ready", JSON.stringify({ status: run.status, error: run.error, phases: run.phases,
    checks: run.checks.map(check => check.code), worktreePathLength: run.worktree.length }));
  assert.match(run.candidateSha, /^[a-f0-9]{40,64}$/);
  assert.equal(run.reviewedSha, run.candidateSha);
  assert.equal(run.checks[0].code, 0);
  assert.equal(run.checks[0].commitSha, run.candidateSha);
  assert.equal(await readFile(sumFile, "utf8"), initial);
  await browser.observe(runId, "Awaiting local approval");

  const hosted = (await admin.query("SELECT queue_status,job_json,state_json FROM automatecli.jobs WHERE id=$1", [jobId])).rows[0];
  assert.equal(hosted.queue_status, "completed");
  assert.equal(hosted.state_json.runnerOutcome, "awaiting-local-approval");
  assert.equal(hosted.state_json.verification.status, "pending");
  assert.deepEqual(hosted.state_json.artifacts, []);
  assert.ok(!JSON.stringify(hosted).includes(task) && !JSON.stringify(hosted).includes(run.candidateSha));
  const applied = await call("apply", ["--run", runId, "--job", jobId, "--attempt", result.attemptId, "--candidate", run.candidateSha], `${run.candidateSha}\n`);
  assert.equal(applied.candidateSha, run.candidateSha);
  assert.equal(await git(source, ["rev-parse", `refs/heads/${applied.branch}`]), run.candidateSha);
  assert.equal(await git(source, ["show", `${run.candidateSha}:sum.mjs`]), initial.replace("a - b", "a + b").trim());
  assert.equal(await git(source, ["rev-parse", "HEAD"]), base);
  assert.equal(await readFile(sumFile, "utf8"), initial);
  console.log(`Browser-issued runner completed a live repair with ${model.name}. Checked, reviewed and applied ${run.candidateSha}.`);
}
