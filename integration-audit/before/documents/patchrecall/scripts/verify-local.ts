// Opt-in real model exercise. This script never registers fixture engines.
import "../server/env";
import assert from "node:assert/strict";
import path from "node:path";
import { mkdtemp, mkdir, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Store, defaults } from "../server/store";
import { Workflow } from "../server/workflow";
import { inspectProject } from "../server/projects";
import { git } from "../server/process";
import { AiderRepairEngine, ModelReviewEngine, getDefaultRegistry } from "../server/engines";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const output = path.join(root, "deck", "phase-1", "live-verification.json");
await mkdir(path.dirname(output), { recursive: true });
const editor = process.env.AUTOMATECLI_LIVE_EDITOR_MODEL || "";
const reviewer = process.env.AUTOMATECLI_LIVE_REVIEW_MODEL || "";
const reviewUrl = process.env.AUTOMATECLI_LIVE_REVIEW_URL || "http://127.0.0.1:11434/v1";
const codingUrl = process.env.AUTOMATECLI_LIVE_CODING_URL || "";
if (!editor || !reviewer) {
  const report = { status: "prerequisite_missing", realModelRunCompleted: false, detail: "Start a model server, load suitable models, and set AUTOMATECLI_LIVE_EDITOR_MODEL and AUTOMATECLI_LIVE_REVIEW_MODEL. Optionally set AUTOMATECLI_LIVE_REVIEW_URL and AUTOMATECLI_LIVE_CODING_URL. No fixture was substituted." };
  await writeFile(output, JSON.stringify(report, null, 2)); console.log(JSON.stringify(report)); process.exitCode = 2;
} else {
  const directory = await mkdtemp(path.join(tmpdir(), "automatecli-real-local-"));
  const repo = path.join(directory, "project"); await mkdir(repo);
  await git(repo, ["init", "-b", "main"]);
  const original = "export const sum=(a,b)=>a-b;\n";
  await writeFile(path.join(repo, "sum.mjs"), original);
  await writeFile(path.join(repo, "check.mjs"), "import {sum} from './sum.mjs'; if(sum(2,3)!==5)process.exit(1);\n");
  await git(repo, ["add", "."]); await git(repo, ["-c", "user.name=AutomateCLI verification", "-c", "user.email=verify@localhost", "commit", "-m", "Buggy arithmetic"]);
  const store = new Store(path.join(directory, "data")); await store.load();
  store.data.settings = { ...defaults(), model: editor, codingBaseUrl: codingUrl, modelReview: { baseUrl: reviewUrl, model: reviewer }, memoryPolicy: "local_only", reviewPolicy: "required", engineRegistry: { repair: "aider", review: "local-model", memory: "graphiti" } };
  const project = await inspectProject(repo); project.autoConfigure = false; project.setup = []; project.checks = [{ command: process.execPath, args: ["check.mjs"] }];
  store.data.projects = [project]; await store.save();
  assert.ok(getDefaultRegistry().getRepair("aider") instanceof AiderRepairEngine);
  assert.ok(getDefaultRegistry().getReview("local-model") instanceof ModelReviewEngine);
  const workflow = new Workflow(store);
  let run: Awaited<ReturnType<Workflow["create"]>> | undefined;
  try {
    assert.equal(await git(repo, ["remote"]), "");
    run = await workflow.create(project, "Fix sum in sum.mjs so it adds the inputs. Preserve check.mjs unchanged.");
    await workflow.activeTasks.get(run.id);
    assert.equal(run.status, "awaiting_memory", run.error || "Repair/review did not complete cleanly");
    assert.equal(run.reviewedSha, run.candidateSha);
    assert.equal(run.reviewEvidence?.coverage, "complete");
    const candidate = await import(pathToFileURL(path.join(run.worktree, "sum.mjs")).href);
    assert.equal(candidate.sum(2, 3), 5); assert.equal(candidate.sum(-2, 3), 1);
    assert.equal(await readFile(path.join(run.worktree, "check.mjs"), "utf8"), await readFile(path.join(repo, "check.mjs"), "utf8"));
    assert.equal(await readFile(path.join(repo, "sum.mjs"), "utf8"), original);
    assert.equal(await git(repo, ["status", "--porcelain"]), "");
    await workflow.action(run, "finish"); await workflow.activeTasks.get(run.id);
    assert.equal(run.status, "completed");
    const report = { status: "passed", realModelRunCompleted: true, offlineOperationProven: false, editor, reviewer, reviewUrl, directory, runId: run.id, baseline: run.baseSha, candidate: run.candidateSha, reviewed: run.reviewedSha, originalUnchanged: true, memory: "local journal only", patch: path.join(workflow.artifacts(run), "candidate.patch") };
    await writeFile(output, JSON.stringify(report, null, 2)); console.log(JSON.stringify(report));
  } catch (error) {
    const report = { status: "failed", realModelRunCompleted: false, detail: (error as Error).message, directory, runId: run?.id, evidence: run ? workflow.artifacts(run) : undefined };
    await writeFile(output, JSON.stringify(report, null, 2)); console.error(JSON.stringify(report)); process.exitCode = 1;
  } finally { await workflow.shutdown(); }
}
