import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { Store, defaults } from "../../server/store";
import { Workflow } from "../../server/workflow";
import { FixtureMemoryEngine, FixtureRepairEngine, FixtureReviewEngine } from "../../server/engines";
import { inspectProject } from "../../server/projects";
import { git } from "../../server/process";
import { LocalArtifactStore } from "../../server/adapters/local-artifacts";
const config = JSON.parse(await readFile(process.argv[2], "utf8"));
const repo = path.join(config.directory, "repo"); await mkdir(repo);
await writeFile(path.join(repo, "sum.mjs"), "export const sum = (a,b) => a - b;\n");
await writeFile(path.join(repo, "check.mjs"), "import assert from 'node:assert/strict'; import {sum} from './sum.mjs'; assert.equal(sum(2,3),5);\n");
await git(repo, ["init", "-b", "main"]); await git(repo, ["add", "."]); await git(repo, ["-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-m", "Baseline"]);
const store = new Store(path.join(config.directory, "data")); await store.load();
const project = await inspectProject(repo); project.autoConfigure = false; project.smartContext = false; project.contextPolicy = "public"; project.visibility = "public";
project.setup = [{ command: process.execPath, args: ["-e", "process.stdout.write('setup completed')"], restartPolicy: config.restartPolicy }];
project.checks = [{ command: process.execPath, args: ["check.mjs"] }];
store.data.projects = [project]; store.data.settings = { ...defaults(), model: "fixture-model", maxAttempts: 1, memoryPolicy: "local_only", memoryMode: "local", learning: { enabled: false } };
const artifacts = new LocalArtifactStore(store.directory);
const wrapped = { root: (id: string) => artifacts.root(id), resolve: (id: string, file: string) => artifacts.resolve(id, file), read: (id: string, file: string) => artifacts.read(id, file), write: async (id: string, file: string, bytes: string | Uint8Array) => {
  await artifacts.write(id, file, bytes);
  if (file === "execution-journal.json") {
    const operation = JSON.parse(Buffer.from(bytes).toString("utf8")).operations.at(-1);
    if (operation.stage === config.stage && operation.status === config.status) { process.send?.({ runId: id, operation }); await new Promise(() => {}); }
  }
} };
const engine = new FixtureRepairEngine(async run => { await writeFile(path.join(run.worktree, "sum.mjs"), "export const sum = (a,b) => a + b;\n"); return { code: 0, output: "Deterministic repair fixture" }; });
const workflow = new Workflow(store, new FixtureMemoryEngine(), engine, new FixtureReviewEngine(), undefined, { artifacts: wrapped });
const run = await workflow.create(project, "Fix sum.mjs arithmetic"); await workflow.activeTasks.get(run.id);
throw Error("Workflow never reached requested boundary: " + run.error);
