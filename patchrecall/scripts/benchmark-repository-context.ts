import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PreparedRepository } from "../server/prepared-repository";
import { LocalMemory } from "../server/local-memory";
import { buildTaskContext } from "../server/task-context";
import { git } from "../server/process";
import { defaults } from "../server/store";
import type { Project, Run, StoreData } from "../server/types";

// Measures local context preparation/retrieval, not provider generation or an
// entire repair. No credentials, model calls or connected user repos are used.
const directory = await mkdtemp(path.join(tmpdir(), "prepared-context-benchmark-"));
try {
  const repo = path.join(directory, "repo"), dataDir = path.join(directory, "data");
  await mkdir(repo); await git(repo, ["init", "-b", "main"]);
  const tasks = ["arithmeticPrecision", "invoiceSettlement", "sessionRefresh", "documentSearch"];
  for (let i = 0; i < 60; i++) {
    const name = tasks[i % tasks.length];
    await writeFile(path.join(repo, `module${String(i).padStart(2, "0")}.ts`), `export function ${name}${i}(input:number){ return input + ${i}; }\n` + "// fixture implementation\n".repeat(15));
  }
  await writeFile(path.join(repo, "main.ts"), "import { invoiceSettlement1 } from './module01'; export const main=()=>invoiceSettlement1(1);\n");
  await writeFile(path.join(repo, "settlement.test.ts"), "import { invoiceSettlement1 } from './module01'; if(invoiceSettlement1(1)!==2) throw Error('settlement');\n");
  await git(repo, ["add", "."]); await git(repo, ["-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-m", "Benchmark fixture"]);
  const sha = await git(repo, ["rev-parse", "HEAD"]);
  const project: Project = { id: "benchmark", name: "Context benchmark", path: repo, namespace: "benchmark", baseBranch: "main", contextPolicy: "local-only", language: "TypeScript", createdAt: new Date().toISOString(), setup: [], checks: [] };
  const index = new PreparedRepository(dataDir), coldStart = performance.now();
  let preparation; let initialReads = 0;
  do { preparation = await index.prepare(project, { batchSize: 32 }); initialReads += preparation.read; } while (preparation.pending);
  const coldPreparationMs = performance.now() - coldStart;
  const restarted = new PreparedRepository(dataDir), warmStart = performance.now();
  const reused = await restarted.prepare(project, { read: async () => { throw Error("Unexpected source re-read"); } });
  const warmRevisionCheckMs = performance.now() - warmStart;
  const memory = new LocalMemory(dataDir), data = { settings: defaults(), projects: [project], runs: [] } as StoreData;
  const samples: number[] = []; const selected = new Set<string>();
  for (let i = 0; i < 40; i++) {
    const run = { task: `Improve ${tasks[i % tasks.length]}${i % tasks.length} behavior`, baseSha: sha, settings: defaults(), checks: [] } as unknown as Run;
    const start = performance.now(); const packet = buildTaskContext(project, run, data, memory);
    samples.push(performance.now() - start); packet.files.forEach(file => selected.add(file));
  }
  const sorted = [...samples].sort((a, b) => a - b), q = (percent: number) => Math.round(sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * percent) - 1)] * 100) / 100;
  const navigation = restarted.retrieve(project, sha, "invoiceSettlement1");
  const expected = ["module01.ts", "main.ts", "settlement.test.ts"];
  const report = {
    measuredAt: new Date().toISOString(), node: process.version, repositoryFiles: preparation.eligible,
    fixtureOnly: true, modelCalls: 0, coldPreparationMs: Math.round(coldPreparationMs * 100) / 100, coldSourceReads: initialReads,
    restartedRevisionCheckMs: Math.round(warmRevisionCheckMs * 100) / 100, restartedSourceReads: reused.read,
    warmTaskPacket: { samples: samples.length, p50Ms: q(0.5), p95Ms: q(0.95), minMs: q(0.01), maxMs: q(1) },
    relevantPaths: { expected, retrieved: navigation.files.map(file => file.file), allExpectedRetrieved: expected.every(file => navigation.files.some(hit => hit.file === file)) },
    limitations: ["Small synthetic TypeScript repository on one machine", "Local context selection only; no model generation, editing, validation or review latency measured", "Cold preparation and warm retrieval perform different work; their ratio is not an end-to-end speedup", "No comparison with frontier coding products has been performed"],
  };
  const out = path.resolve(process.argv[2] || ".patchrecall/benchmarks/repository-context.json");
  await mkdir(path.dirname(out), { recursive: true }); await writeFile(out, JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(report, null, 2));
  if (!report.relevantPaths.allExpectedRetrieved) process.exitCode = 1;
} finally { await rm(directory, { recursive: true, force: true }); }
