import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { defaults } from "../server/store";
import { loadCredentials } from "../server/credentials";
import type { SecretResolver } from "../server/ports";
import { loadFixture, listFixtureIds, materializeAgentRepo } from "../eval/fixtures";
import { runEvaluation as runFixtureEvaluation } from "../eval/evaluate";
import { loadSequence, listSequenceIds } from "../eval/memory/sequences";
import { runMemoryEvaluation } from "../eval/memory/evaluate";
import { runEvaluation as runSwebenchEvaluation } from "../eval/swebench/evaluate";
import { StubCheckRunner } from "../eval/swebench/checks";
import type { AgentInstance } from "../eval/swebench/agent-view";

// The actual registry Aider launches this command. Every version, readiness
// probe and edit invocation records its child process keys in disposable files.
const commandSource = `const fs = require("node:fs");
const args = process.argv.slice(2), snapshot = args.shift();
const capture = role => fs.appendFileSync(snapshot, JSON.stringify({ role, key: process.env.OPENAI_API_KEY ?? null, otherKey: process.env.ANTHROPIC_API_KEY ?? null }) + "\\n");
if (args.includes("--version")) { capture("version"); process.stdout.write("aider 0.86.1\\n"); process.exit(0); }
const messageAt = args.indexOf("--message-file");
const prompt = messageAt < 0 ? "" : fs.readFileSync(args[messageAt + 1], "utf8");
if (prompt.includes("Reply with only the concatenation")) {
  capture("probe");
  process.stdout.write([...prompt.matchAll(/"([^\"]*)"/g)].map(match => match[1]).join("")); process.exit(0);
}
capture("edit");
process.stdout.write("Disposable Aider edit command finished without proposing changes\\n");
`;
const provenance = { automatecliSha: "fixture-sha", automatecliDirty: false, protocolSha256: "0".repeat(64), protocolCommitted: false };

async function artifactText(directory: string): Promise<string> {
  let text = "";
  for (const entry of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
    const file = path.join(directory, entry.name);
    text += entry.isDirectory() ? await artifactText(file) : await readFile(file, "utf8").catch(() => "");
  }
  return text;
}

for (const kind of ["fixtures", "memory", "swebench"] as const) test(`${kind} public evaluation API gives default Aider selected app credentials and honors an explicitly empty secret scope`, async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "eval-selected-secrets-")), appData = path.join(directory, "selected-app"), cached = path.join(directory, "other-app");
  const original = { openai: process.env.OPENAI_API_KEY, anthropic: process.env.ANTHROPIC_API_KEY };
  const selectedKey = "fixture-selected-profile-key", cachedKey = "fixture-unrelated-cache-key", environmentKey = "fixture-unrelated-environment-key";
  try {
    await mkdir(appData); await mkdir(cached);
    await writeFile(path.join(appData, "credentials.json"), JSON.stringify({ OPENAI_API_KEY: selectedKey }));
    await writeFile(path.join(cached, "credentials.json"), JSON.stringify({ OPENAI_API_KEY: cachedKey }));
    process.env.OPENAI_API_KEY = environmentKey; process.env.ANTHROPIC_API_KEY = "fixture-unrelated-anthropic-key";
    await loadCredentials(cached);
    const script = path.join(directory, "aider-stand-in.cjs"); await writeFile(script, commandSource);
    const fixture = await loadFixture((await listFixtureIds())[0]);
    const sequence = await loadSequence((await listSequenceIds())[0]);
    for (const explicitMissing of [false, true]) {
      const name = explicitMissing ? "explicit-missing" : "selected", outDirectory = path.join(directory, `result-${name}`), snapshot = path.join(directory, `${name}.json`);
      const settings = { ...defaults(), model: "openai/fixture-model", codingConnection: { mode: "api" as const, provider: "openai" as const },
        engineRegistry: { repair: "aider", review: "none", memory: "local" }, aider: { command: process.execPath, args: [script, snapshot] }, timeoutSeconds: 30 };
      const seen: string[] = [], secrets: SecretResolver = { resolve: async reference => { seen.push(reference); return undefined; } };
      const common = { outDirectory, maxConsecutiveInvalid: 5, pilot: true, maxAttempts: 1, appDataDirectory: appData, provenance, settings,
        ...(explicitMissing ? { secrets } : {}), temporaryRoot: directory };
      let result: { records: unknown[] };
      if (kind === "fixtures") result = await runFixtureEvaluation({ ...common, fixtureIds: [fixture.id], conditions: ["agent-alone"], repeats: 1, smartContext: false });
      else if (kind === "memory") {
        result = await runMemoryEvaluation({ ...common, sequenceIds: [sequence.id], arms: ["no-memory"], repeats: 1, reviewerName: "none" });
      } else {
        const instance: AgentInstance = { instanceId: "fixture__parser-1", repo: "fixture/parser", baseCommit: "a".repeat(40), environmentSetupCommit: "a".repeat(40), version: "1", problemStatement: fixture.task };
        result = await runSwebenchEvaluation({ ...common, instances: [instance], conditions: ["agent-alone"], datasetSha256: "0".repeat(64),
          checkRunner: new StubCheckRunner({ command: process.execPath, args: ["--test", "test/test.mjs"] }),
          repoProvider: { prepare: async (_instance, target) => materializeAgentRepo(fixture, target) } });
      }
      assert.equal(result.records.length, kind === "memory" ? sequence.tasks.length : 1, "the public wrapper executes the selected fixture/complete sequence/instance");
      const observed = (await readFile(snapshot, "utf8")).trim().split("\n").map(line => JSON.parse(line));
      for (const role of ["version", "probe", "edit"]) assert.ok(observed.some(call => call.role === role), `the actual engine executed its ${role} command`);
      for (const call of observed) {
        assert.equal(call.key, explicitMissing ? null : selectedKey, `the registry engine's ${call.role} process receives the selected scope`);
        assert.equal(call.otherKey, null, "unselected provider credentials do not reach the engine");
      }
      if (explicitMissing) assert.ok(seen.includes("OPENAI_API_KEY"));
      const persisted = JSON.stringify(result) + await artifactText(outDirectory);
      for (const key of [selectedKey, cachedKey, environmentKey]) assert.equal(persisted.includes(key), false, "run records and product artifacts never persist a credential value");
    }
  } finally {
    if (original.openai === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = original.openai;
    if (original.anthropic === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = original.anthropic;
    await loadCredentials(path.join(directory, "missing-cache")); await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
