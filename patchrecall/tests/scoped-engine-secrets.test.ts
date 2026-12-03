import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { aiderEnvironment, greptileEnvironment, scopedAiderEnvironment, scopedGreptileEnvironment } from "../server/env";
import { loadCredentials } from "../server/credentials";
import { AiderRepairEngine } from "../server/engines/aider";
import { GreptileReviewEngine } from "../server/engines/greptile";
import { LocalSecretResolver } from "../server/adapters/local-secrets";
import { defaults } from "../server/store";
import { execute, git } from "../server/process";
import type { SecretResolver } from "../server/ports";
import type { Project, Run } from "../server/types";

const keyNames = ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GOOGLE_API_KEY", "GEMINI_API_KEY", "OPENROUTER_API_KEY", "GREPTILE_API_KEY", "OLLAMA_API_KEY"];
function scoped(values: Record<string, string | undefined>, seen: string[] = []): SecretResolver {
  return { resolve: async name => { seen.push(name); return values[name]; } };
}
async function withGlobalKeys(action: (directory: string) => Promise<void>) {
  const directory = await mkdtemp(path.join(tmpdir(), "scoped-engine-secrets-"));
  const original = Object.fromEntries(keyNames.map(name => [name, process.env[name]]));
  try {
    for (const name of keyNames) process.env[name] = `global-environment-${name}`;
    await writeFile(path.join(directory, "credentials.json"), JSON.stringify(Object.fromEntries(keyNames.filter(name => name !== "OLLAMA_API_KEY").map(name => [name, `global-cache-${name}`]))));
    await loadCredentials(directory); await action(directory);
  } finally {
    for (const name of keyNames) { if (original[name] === undefined) delete process.env[name]; else process.env[name] = original[name]; }
    await loadCredentials(path.join(directory, "absent-credentials")); await rm(directory, { recursive: true, force: true });
  }
}

test("scoped engine environments resolve only selected provider keys and never inherit missing cached keys", async () => {
  await withGlobalKeys(async () => {
    const seen: string[] = [], env = await scopedAiderEnvironment("openai/fixture", undefined, scoped({ OPENAI_API_KEY: "scope-alpha" }, seen));
    assert.deepEqual(seen, ["OPENAI_API_KEY"]); assert.equal(env.OPENAI_API_KEY, "scope-alpha");
    for (const name of keyNames.filter(name => name !== "OPENAI_API_KEY")) assert.equal(env[name], undefined, name);
    const missing = await scopedAiderEnvironment("openai/fixture", undefined, scoped({})); assert.equal(missing.OPENAI_API_KEY, undefined);
    assert.equal((await scopedGreptileEnvironment(scoped({}))).GREPTILE_API_KEY, undefined);
    assert.equal(aiderEnvironment("openai/fixture").OPENAI_API_KEY, "global-cache-OPENAI_API_KEY", "legacy direct callers retain their local behavior");
    assert.equal(greptileEnvironment().GREPTILE_API_KEY, "global-cache-GREPTILE_API_KEY");
    await assert.rejects(scopedAiderEnvironment("openai/fixture", undefined, { resolve: async () => { throw Error("Scoped resolver unavailable"); } }), /Scoped resolver unavailable/);
    await assert.rejects(scopedGreptileEnvironment({ resolve: async () => { throw Error("Scoped resolver unavailable"); } }), /Scoped resolver unavailable/);
  });
});

test("scoped Aider aliases Gemini credentials and includes only an explicitly selected architect editor provider", async () => {
  await withGlobalKeys(async () => {
    const seen: string[] = [], google = await scopedAiderEnvironment("gemini/fixture", undefined, scoped({ GOOGLE_API_KEY: "google-scope" }, seen));
    assert.deepEqual(seen.sort(), ["GEMINI_API_KEY", "GOOGLE_API_KEY"]); assert.equal(google.GOOGLE_API_KEY, "google-scope"); assert.equal(google.GEMINI_API_KEY, "google-scope");
    const gemini = await scopedAiderEnvironment("gemini/fixture", undefined, scoped({ GEMINI_API_KEY: "gemini-scope" }));
    assert.equal(gemini.GOOGLE_API_KEY, "gemini-scope"); assert.equal(gemini.GEMINI_API_KEY, "gemini-scope");
    const models: string[] = [], architect = await scopedAiderEnvironment("openai/fixture", { mode: "api", provider: "openai" }, scoped({ OPENAI_API_KEY: "main-scope", OPENROUTER_API_KEY: "editor-scope", ANTHROPIC_API_KEY: "unused" }, models), ["openrouter/fixture-editor"]);
    assert.deepEqual(models.sort(), ["OPENAI_API_KEY", "OPENROUTER_API_KEY"]); assert.equal(architect.OPENAI_API_KEY, "main-scope"); assert.equal(architect.OPENROUTER_API_KEY, "editor-scope"); assert.equal(architect.ANTHROPIC_API_KEY, undefined);
    const raw = await scopedAiderEnvironment("fixture-model", { mode: "api", provider: "anthropic" }, scoped({ ANTHROPIC_API_KEY: "configured-provider" }));
    assert.equal(raw.ANTHROPIC_API_KEY, "configured-provider");
  });
});

test("scoped local model routing excludes hosted keys and preserves canonical endpoints and local sentinels", async () => {
  await withGlobalKeys(async () => {
    const seen: string[] = [], local = await scopedAiderEnvironment("openai/fixture", { mode: "local", provider: "compatible", baseUrl: "http://127.0.0.1:1234/v1" }, scoped({ OPENAI_API_KEY: "must-not-read" }, seen));
    assert.deepEqual(seen, []); assert.equal(local.OPENAI_API_KEY, "local-not-required"); assert.equal(local.OPENAI_API_BASE, "http://127.0.0.1:1234/v1");
    for (const name of keyNames.filter(name => name !== "OPENAI_API_KEY")) assert.equal(local[name], undefined, name);
    const ollama = await scopedAiderEnvironment("ollama_chat/fixture", { mode: "local", provider: "ollama", baseUrl: "http://127.0.0.1:11434/v1" }, scoped({ OLLAMA_API_KEY: "local-ollama-scope" }));
    assert.equal(ollama.OLLAMA_API_BASE, "http://127.0.0.1:11434"); assert.equal(ollama.OLLAMA_API_KEY, "local-ollama-scope"); assert.equal(ollama.ANTHROPIC_API_KEY, undefined);
    const noOllama = await scopedAiderEnvironment("ollama_chat/fixture", "http://127.0.0.1:11434", scoped({})); assert.equal(noOllama.OLLAMA_API_KEY, undefined);
  });
});

test("default local Ollama keys use the allowlisted environment while explicit scopes suppress fallback", async () => {
  await withGlobalKeys(async directory => {
    const prior = process.env.AUTOMATECLI_UNRELATED_SECRET; process.env.AUTOMATECLI_UNRELATED_SECRET = "unrelated-env-must-not-escape";
    try {
      const local = new LocalSecretResolver(directory), explicit = new LocalSecretResolver(directory, {});
      assert.equal(await local.resolve("OLLAMA_API_KEY"), "global-environment-OLLAMA_API_KEY");
      assert.equal(await explicit.resolve("OLLAMA_API_KEY"), undefined);
      assert.equal(await new LocalSecretResolver(directory, undefined, false).resolve("OLLAMA_API_KEY"), undefined);
      assert.equal(await local.resolve("AUTOMATECLI_UNRELATED_SECRET"), undefined);
      const inherited = await scopedAiderEnvironment("ollama_chat/fixture", "http://127.0.0.1:11434", local);
      assert.equal(inherited.OLLAMA_API_KEY, "global-environment-OLLAMA_API_KEY");
      assert.equal(inherited.AUTOMATECLI_UNRELATED_SECRET, undefined);
      for (const name of keyNames.filter(name => name !== "OLLAMA_API_KEY")) assert.equal(inherited[name], undefined, name);
      const isolated = await scopedAiderEnvironment("ollama_chat/fixture", "http://127.0.0.1:11434", explicit);
      assert.equal(isolated.OLLAMA_API_KEY, undefined); assert.equal(isolated.AUTOMATECLI_UNRELATED_SECRET, undefined);
    } finally { if (prior === undefined) delete process.env.AUTOMATECLI_UNRELATED_SECRET; else process.env.AUTOMATECLI_UNRELATED_SECRET = prior; }
  });
});

const commandSource = `const fs = require("node:fs");
const args = process.argv.slice(2), snapshot = args[0], role = args[1];
const names = ${JSON.stringify(keyNames)};
fs.writeFileSync(snapshot, JSON.stringify({ keys: Object.fromEntries(names.filter(name => process.env[name] !== undefined).map(name => [name, process.env[name]])), telemetry: process.env.GREPTILE_TELEMETRY_DISABLED, ci: process.env.CI, args }));
if (role === "aider") process.stdout.write("Fixture coding command completed\\n");
else process.stdout.write(JSON.stringify({ status: "completed", headSha: args[2], findings: [] }));
`;
function project(repo: string): Project { return { id: "fixture-project", name: "Fixture", namespace: "fixture", path: repo, baseBranch: "main", language: "JavaScript", setup: [], checks: [], createdAt: "2026-11-16" }; }
function run(repo: string, id: string, command: string, snapshot: string, role: "aider" | "greptile", sha = ""): Run {
  return { id, projectId: "fixture-project", projectName: "Fixture", task: "Use the disposable command stand-in", kind: "change", status: "running", createdAt: "2026-11-16", updatedAt: "2026-11-16", phases: [], attempt: 0, branch: "fixture", worktree: repo, baseSha: sha, candidateSha: sha, reviewedSha: "", facts: [], findings: [], checks: [], diff: "", changedFiles: [], events: [],
    settings: { ...defaults(), model: "openai/fixture-model", timeoutSeconds: 30, codingConnection: { mode: "api", provider: "openai" }, [role]: { command: process.execPath, args: [command, snapshot, role, ...(role === "greptile" ? [sha] : [])] } } };
}

test("Aider command execution receives separate scoped keys, preserves output callbacks and supports legacy direct callers", async () => {
  await withGlobalKeys(async directory => {
    const repo = path.join(directory, "source"), command = path.join(directory, "engine.cjs"); await mkdir(repo); await writeFile(command, commandSource);
    const engine = new AiderRepairEngine(), contexts = [{ id: "alpha", values: { OPENAI_API_KEY: "aider-alpha" } }, { id: "beta", values: { OPENAI_API_KEY: "aider-beta" } }, { id: "missing", values: {} }];
    for (const context of contexts) {
      const snapshot = path.join(directory, `${context.id}.json`), fixture = run(repo, context.id, command, snapshot, "aider"); let output = "";
      const result = await engine.repair(fixture, project(repo), { artifactsFolder: path.join(directory, "artifacts", context.id), secrets: scoped(context.values), onOutput: text => { output += text; } });
      const observed = JSON.parse(await readFile(snapshot, "utf8"));
      assert.deepEqual(observed.keys, context.values); assert.equal(result.code, 0); assert.match(output, /Fixture coding command completed/); assert.ok(observed.args.includes("--analytics-disable")); assert.equal(observed.ci, "true");
    }
    const legacySnapshot = path.join(directory, "legacy.json");
    await engine.repair(run(repo, "legacy", command, legacySnapshot, "aider"), project(repo), { artifactsFolder: path.join(directory, "artifacts", "legacy") });
    assert.equal(JSON.parse(await readFile(legacySnapshot, "utf8")).keys.OPENAI_API_KEY, "global-cache-OPENAI_API_KEY");
  });
});

test("Greptile command execution receives only its scoped key and retains telemetry and candidate verification", async () => {
  await withGlobalKeys(async directory => {
    const repo = path.join(directory, "source"), command = path.join(directory, "engine.cjs"); await mkdir(repo); await writeFile(command, commandSource);
    assert.equal((await execute({ command: "git", args: ["init", "--initial-branch=main", "-q"] }, { cwd: repo })).code, 0);
    await writeFile(path.join(repo, "README.md"), "Disposable source\n"); await git(repo, ["add", "README.md"]);
    await git(repo, ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "Fixture"]); const sha = await git(repo, ["rev-parse", "HEAD"]);
    const contexts = [{ id: "alpha", values: { GREPTILE_API_KEY: "greptile-alpha" } }, { id: "beta", values: { GREPTILE_API_KEY: "greptile-beta" } }, { id: "missing", values: {} }];
    for (const context of contexts) {
      const snapshot = path.join(directory, `${context.id}.json`), seen: string[] = [];
      const result = await new GreptileReviewEngine().review(run(repo, context.id, command, snapshot, "greptile", sha), project(repo), { artifactsFolder: path.join(directory, "artifacts", context.id), secrets: scoped(context.values, seen) });
      const observed = JSON.parse(await readFile(snapshot, "utf8")); assert.deepEqual(observed.keys, context.values); assert.deepEqual(seen, ["GREPTILE_API_KEY"]);
      assert.equal(observed.telemetry, "1"); assert.equal(observed.ci, "true"); assert.equal(result.reviewedSha, sha); assert.deepEqual(result.findings, []);
    }
  });
});

const readinessCommandSource = `const fs = require("node:fs");
const args = process.argv.slice(2), snapshot = args.shift(), engine = args.shift();
const names = ${JSON.stringify(keyNames)};
const stage = engine === "aider" ? args.includes("--version") ? "version" : "probe" : args[0];
fs.appendFileSync(snapshot, JSON.stringify({ stage, keys: Object.fromEntries(names.filter(name => process.env[name] !== undefined).map(name => [name, process.env[name]])), telemetry: process.env.GREPTILE_TELEMETRY_DISABLED, ci: process.env.CI, args }) + "\\n");
if (stage === "version") process.stdout.write("aider 0.86.1\\n");
else if (stage === "probe") {
  const message = fs.readFileSync(args[args.indexOf("--message-file") + 1], "utf8");
  process.stdout.write([...message.matchAll(/"([^\"]*)"/g)].map(match => match[1]).join(""));
} else if (stage === "whoami") process.stdout.write("Disposable fixture organization\\n");
else if (stage === "config") process.stdout.write("{}\\n");
else process.exit(1);
`;

test("Aider and Greptile readiness commands use selected or explicitly missing scopes at every stage", async () => {
  await withGlobalKeys(async directory => {
    const repo = path.join(directory, "readiness-source"), command = path.join(directory, "readiness-engine.cjs");
    await mkdir(repo); await writeFile(command, readinessCommandSource);
    assert.equal((await execute({ command: "git", args: ["init", "--initial-branch=main", "-q"] }, { cwd: repo })).code, 0);
    await git(repo, ["remote", "add", "origin", "https://example.invalid/disposable/readiness.git"]);
    for (const role of ["aider", "greptile"] as const) {
      const name = role === "aider" ? "OPENAI_API_KEY" : "GREPTILE_API_KEY";
      for (const missing of [false, true]) {
        const id = `${role}-${missing ? "missing" : "selected"}`, snapshot = path.join(directory, `${id}.json`), seen: string[] = [];
        const fixture = run(repo, id, command, snapshot, role), values = missing ? {} : { [name]: `${role}-readiness-scope` };
        fixture.settings[role] = { command: process.execPath, args: [command, snapshot, role] };
        const options = { probeModel: true, secrets: scoped(values, seen) };
        if (role === "aider") assert.equal((await new AiderRepairEngine().checkReadiness(fixture.settings, undefined, options)).ready, true, "the disposable probe returns the nonce through the configured command");
        else assert.equal((await new GreptileReviewEngine().checkReadiness(project(repo), fixture.settings, undefined, options)).status, "warning");
        const observed = (await readFile(snapshot, "utf8")).trim().split("\n").map(line => JSON.parse(line));
        assert.deepEqual(observed.map(call => call.stage), role === "aider" ? ["version", "probe"] : ["whoami", "config"]);
        assert.deepEqual(seen, [name, name]);
        for (const call of observed) {
          assert.deepEqual(call.keys, values, `${id} ${call.stage} receives only the chosen key and never a global/cache key`);
          assert.equal(call.ci, "true");
          if (role === "greptile") assert.equal(call.telemetry, "1");
          else if (call.stage === "probe") assert.ok(call.args.includes("--analytics-disable"));
        }
      }
    }
  });
});
