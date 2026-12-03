import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { defaultProbes, formatReport, main, runDoctor, type DoctorCheck, type Probes } from "../cli/doctor";
import { defaults } from "../server/store";
import type { Settings } from "../server/types";

const AIDER = path.join("C:", "engines", "aider", "Scripts", "python.exe");
const configured = (extra: Partial<Settings> = {}): Settings => ({ ...defaults(), model: "gemini/gemini-test", codingConnection: { mode: "api", provider: "gemini" }, aider: { command: AIDER, args: ["-m", "aider"] }, engineRegistry: { repair: "aider", review: "local-model", memory: "graphiti" }, modelReview: { baseUrl: "http://127.0.0.1:11434/v1", model: "qwen-test" }, ...extra });

/** Probes for a machine where everything is in order. Each test breaks one thing. */
function healthy(overrides: Partial<Probes> = {}): Probes {
  const present = new Set([path.join("app", "node_modules", "tsx"), path.join("app", "node_modules", "next"), path.join("app", "node_modules", "zod"), path.join("app", ".next", "BUILD_ID"), AIDER]);
  return {
    platform: "win32", nodeVersion: "24.1.0", nodeRange: ">=24", appRoot: "app", dataDirectory: "data", port: 3000,
    exists: file => present.has(file),
    findExecutable: () => null,
    run: async (command, args) => {
      if (command === "git" && args[0] === "--version") return { ok: true, output: "git version 2.50.0\n" };
      if (command === "git" && args[0] === "config") return { ok: true, output: args[1] === "user.name" ? "Dev\n" : "dev@example.com\n" };
      if (command === "uv") return { ok: true, output: "uv 0.8.0\n" };
      if (command === "python" || command === "python3") return { ok: true, output: "Python 3.12.4\n" };
      if (command === "docker") return { ok: true, output: "27.0.1\n" };
      if (command === "wsl.exe") return { ok: true, output: "" };
      return { ok: false, output: "" };
    },
    dataDirectoryWritable: async () => true,
    portFree: async () => true,
    savedSettings: async () => configured(),
    credentialPresent: name => name === "GOOGLE_API_KEY",
    installedCommands: () => ({ aider: { command: AIDER } }),
    ...overrides,
  };
}
const byId = (checks: DoctorCheck[], id: string) => checks.find(item => item.id === id)!;

test("a healthy machine passes every check and exits 0", async () => {
  const report = await runDoctor(healthy());
  assert.deepEqual(report.checks.map(item => item.id), ["node", "git", "dependencies", "build", "data-dir", "port", "python", "aider", "coding", "reviewer", "credentials", "docker", "wsl"]);
  assert.deepEqual(report.summary, { pass: 13, warn: 0, fail: 0 }); assert.equal(report.ok, true);
  const lines: string[] = [];
  assert.equal(await main([], { probes: healthy(), stdout: text => lines.push(text) }), 0);
  assert.match(lines.join(""), /13 passed, 0 warnings, 0 failures/);
});

test("fail means something blocks a first run, and the exit code says so", async () => {
  const cases: [string, Partial<Probes>][] = [
    ["node", { nodeVersion: "22.4.0" }],
    ["git", { run: async (command, args) => command === "git" && args[0] === "--version" ? { ok: false, output: "" } : healthy().run(command, args) }],
    ["dependencies", { exists: file => file === AIDER }],
    ["data-dir", { dataDirectoryWritable: async () => false }],
  ];
  for (const [id, overrides] of cases) {
    const report = await runDoctor(healthy(overrides));
    assert.equal(byId(report.checks, id).status, "fail", id); assert.equal(report.ok, false);
    assert.ok(byId(report.checks, id).fix, `${id} gives a fix`);
    assert.equal(await main([], { probes: healthy(overrides), stdout: () => {} }), 1);
  }
});

test("warnings do not fail the run: missing identity, no build, busy port, no Docker, no WSL", async () => {
  const report = await runDoctor(healthy({
    exists: file => file === AIDER || file.includes("node_modules"),
    portFree: async () => false,
    run: async (command, args) => command === "docker" || command === "wsl.exe" ? { ok: false, output: "" } : command === "git" && args[0] === "config" ? { ok: false, output: "" } : healthy().run(command, args),
  }));
  for (const id of ["git", "build", "port", "docker", "wsl"]) { assert.equal(byId(report.checks, id).status, "warn", id); assert.ok(byId(report.checks, id).fix, id); }
  assert.match(byId(report.checks, "git").detail, /user\.name and user\.email/);
  assert.equal(report.ok, true); assert.equal(report.summary.fail, 0);
  const lines: string[] = [];
  assert.equal(await main([], { probes: healthy({ portFree: async () => false }), stdout: text => lines.push(text) }), 0);
});

test("WSL is only checked on Windows", async () => {
  const report = await runDoctor(healthy({ platform: "linux", run: async (command, args) => command === "wsl.exe" ? { ok: false, output: "" } : healthy().run(command, args) }));
  assert.equal(byId(report.checks, "wsl").status, "pass"); assert.match(byId(report.checks, "wsl").detail, /Not needed/);
});

test("Python and Aider: uv or an installed Aider is enough; a missing Aider fails once a model needs it", async () => {
  const none = healthy({ exists: file => file.includes("node_modules"), installedCommands: () => undefined, run: async (command, args) => command === "uv" || command === "python" ? { ok: false, output: "" } : healthy().run(command, args) });
  const report = await runDoctor(none);
  assert.equal(byId(report.checks, "python").status, "warn"); assert.match(byId(report.checks, "python").fix!, /uv/);
  assert.equal(byId(report.checks, "aider").status, "fail"); assert.match(byId(report.checks, "aider").fix!, /npm run setup:engines/);
  // Nothing configured yet: Aider is a warning, because setting it up is a later step.
  const fresh = await runDoctor(healthy({ ...none, savedSettings: async () => undefined }));
  assert.equal(byId(fresh.checks, "aider").status, "warn"); assert.equal(fresh.ok, true);
  // An account CLI does not use Aider.
  const account = await runDoctor(healthy({ ...none, savedSettings: async () => configured({ model: "", codingConnection: { mode: "account", provider: "openai", tool: "codex" }, engineRegistry: { repair: "account-cli", review: "local-model" } }), findExecutable: name => name === "codex" ? "codex" : null }));
  assert.equal(byId(account.checks, "aider").status, "warn"); assert.equal(byId(account.checks, "coding").status, "pass"); assert.equal(account.ok, true);
});

test("a coding model or an account CLI must be configured in the saved settings, read-only", async () => {
  const unset = await runDoctor(healthy({ savedSettings: async () => configured({ model: "", codingConnection: undefined }) }));
  assert.equal(byId(unset.checks, "coding").status, "warn"); assert.match(byId(unset.checks, "coding").fix!, /Connections/);
  const missingCli = await runDoctor(healthy({ savedSettings: async () => configured({ model: "", codingConnection: { mode: "account", provider: "openai", tool: "claude" } }), findExecutable: () => null }));
  assert.equal(byId(missingCli.checks, "coding").status, "warn");
  const unreadable = await runDoctor(healthy({ savedSettings: async () => new Error("Saved settings could not be read.") }));
  for (const id of ["coding", "reviewer", "credentials"]) assert.equal(byId(unreadable.checks, id).status, "warn", id);
  assert.equal(unreadable.ok, true);
});

test("the reviewer check understands each reviewer", async () => {
  const check = async (settings: Settings | undefined, overrides: Partial<Probes> = {}) => byId((await runDoctor(healthy({ savedSettings: async () => settings, ...overrides }))).checks, "reviewer");
  assert.equal((await check(configured())).status, "pass");
  assert.equal((await check(configured({ modelReview: { baseUrl: "http://127.0.0.1:11434/v1", model: "" } }))).status, "warn");
  assert.equal((await check(configured({ modelReview: { baseUrl: "not a url", model: "m" } }))).status, "warn");
  assert.equal((await check(configured({ engineRegistry: { repair: "aider", review: "none" } }))).status, "warn");
  assert.equal((await check(configured({ engineRegistry: { repair: "aider", review: "greptile" } }))).status, "warn");
  assert.equal((await check(configured({ engineRegistry: { repair: "aider", review: "greptile" } }), { credentialPresent: name => name === "GREPTILE_API_KEY" || name === "GOOGLE_API_KEY" })).status, "pass");
  assert.equal((await check(undefined)).status, "warn");
});

test("credentials are checked for presence for the configured provider, and never printed", async () => {
  const providers: [Settings, string][] = [
    [configured({ model: "gemini/x", codingConnection: { mode: "api", provider: "gemini" } }), "GOOGLE_API_KEY"],
    [configured({ model: "claude-x", codingConnection: { mode: "api", provider: "anthropic" } }), "ANTHROPIC_API_KEY"],
    [configured({ model: "gpt-x", codingConnection: { mode: "api", provider: "openai" } }), "OPENAI_API_KEY"],
    [configured({ model: "x", codingConnection: { mode: "api", provider: "openrouter" } }), "OPENROUTER_API_KEY"],
  ];
  for (const [settings, name] of providers) {
    const missing = byId((await runDoctor(healthy({ savedSettings: async () => settings, credentialPresent: () => false }))).checks, "credentials");
    assert.equal(missing.status, "fail", name); assert.ok(missing.detail.includes(name) || missing.detail.includes("GEMINI_API_KEY"), name);
    const present = byId((await runDoctor(healthy({ savedSettings: async () => settings, credentialPresent: probe => probe === name || (name === "GOOGLE_API_KEY" && probe === "GEMINI_API_KEY") }))).checks, "credentials");
    assert.equal(present.status, "pass", name);
  }
  const local = byId((await runDoctor(healthy({ savedSettings: async () => configured({ model: "qwen", codingConnection: { mode: "local", provider: "ollama", baseUrl: "http://127.0.0.1:11434" } }), credentialPresent: () => false }))).checks, "credentials");
  assert.equal(local.status, "pass"); assert.match(local.detail, /No key needed/);

  // The real credential lookup is used here, and its value must appear nowhere in the output.
  const secret = "sk-doctor-test-secret-0123456789";
  // Either Gemini name may be found first (a machine can already hold one), so both are set to the secret and either may be named.
  const previous = { GOOGLE_API_KEY: process.env.GOOGLE_API_KEY, GEMINI_API_KEY: process.env.GEMINI_API_KEY };
  process.env.GOOGLE_API_KEY = secret; process.env.GEMINI_API_KEY = secret;
  try {
    const probes = healthy({ credentialPresent: defaultProbes().credentialPresent });
    const text: string[] = [];
    await main(["--json"], { probes, stdout: chunk => text.push(chunk) });
    await main([], { probes, stdout: chunk => text.push(chunk) });
    assert.ok(!text.join("").includes(secret));
    assert.match(text.join(""), /(GOOGLE|GEMINI)_API_KEY is present/);
  } finally {
    for (const [name, value] of Object.entries(previous)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
});

test("--json prints the report, --help and bad options behave", async () => {
  const out: string[] = [], err: string[] = [];
  assert.equal(await main(["--json"], { probes: healthy(), stdout: text => out.push(text), stderr: text => err.push(text) }), 0);
  const parsed = JSON.parse(out.join(""));
  assert.equal(parsed.ok, true); assert.equal(parsed.checks.length, 13); assert.deepEqual(Object.keys(parsed.summary).sort(), ["fail", "pass", "warn"]);
  for (const item of parsed.checks) assert.ok(["pass", "warn", "fail"].includes(item.status));
  assert.equal(await main(["--json"], { probes: healthy({ nodeVersion: "20.0.0" }), stdout: () => {} }), 1);
  assert.equal(await main(["--help"], { stdout: text => out.push(text) }), 0);
  assert.equal(await main(["--nope"], { stderr: text => err.push(text) }), 2); assert.match(err.join(""), /Unknown option "--nope"/);
});

test("the text report shows a one-line fix under each warning and failure, in plain sentences", async () => {
  const report = await runDoctor(healthy({ nodeVersion: "20.0.0", exists: file => file === AIDER }));
  const text = formatReport(report);
  assert.match(text, /fail {2}Node\.js/); assert.match(text, /Fix: Install Node\.js 24 or newer/);
  assert.doesNotMatch(text, /!|\p{Extended_Pictographic}/u);
  for (const line of text.split("\n")) assert.ok(line.length < 400);
});

test("with the real probes the doctor finishes in under five seconds, offline and without writing the data directory", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "automatecli-doctor-"));
  try {
    const started = Date.now();
    const report = await runDoctor(defaultProbes({ dataDirectory: path.join(dir, "not-created-yet"), port: 0 + 3000 }));
    assert.ok(Date.now() - started < 5_000, `took ${Date.now() - started} ms`);
    assert.equal(report.checks.length, 13);
    assert.equal(byId(report.checks, "node").status, "pass");
    assert.equal(byId(report.checks, "data-dir").status, "pass");
    assert.equal(await import("node:fs").then(fs => fs.existsSync(path.join(dir, "not-created-yet"))), false);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
