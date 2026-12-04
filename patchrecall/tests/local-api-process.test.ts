import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { execute, git, redact, windowsBatchArguments } from "../server/process";
import { projectEnvironment } from "../server/env";

const node = process.execPath;

test("redact removes recognisable secret shapes that were never configured", () => {
  const github = "ghp_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8";
  const pat = "github_pat_" + "11ABCDEFG0abcdefghijkl_mnopqrstuvwxyz0123456789";
  const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1gFWFOEjXk";
  const text = [
    `token ${github} and ${pat}`,
    `jwt ${jwt}`,
    "fetching https://alice:hunter2password@example.com/repo.git failed",
    "Authorization: Bearer abcdef0123456789abcdef",
    "curl -H 'authorization: Basic dXNlcjpwYXNzd29yZA=='",
    "neo4j://neo4j:s3cretpass@localhost:7687",
  ].join("\n");
  const clean = redact(text);
  for (const secret of [github, pat, jwt, "hunter2password", "abcdef0123456789abcdef", "dXNlcjpwYXNzd29yZA==", "s3cretpass"]) assert.ok(!clean.includes(secret), `${secret} survived redaction`);
  assert.match(clean, /https:\/\/\[redacted\]@example\.com\/repo\.git/);
});

test("redact leaves ordinary prose and URLs without credentials alone", () => {
  const text = "Bearer authentication and Basic configuration are described at https://example.com/docs?x=1 (user@example.com)";
  assert.equal(redact(text), text);
});

test("an environment variable named for a password or credential is redacted by value", () => {
  process.env.AUTOMATECLI_TEST_DB_PASSWD = "correct-horse-battery";
  process.env.AUTOMATECLI_TEST_CREDENTIAL = "staple-9archer-xyz";
  try { assert.equal(redact("a correct-horse-battery b staple-9archer-xyz c"), "a [redacted] b [redacted] c"); }
  finally { delete process.env.AUTOMATECLI_TEST_DB_PASSWD; delete process.env.AUTOMATECLI_TEST_CREDENTIAL; }
});

test("output past the 2 MB limit is not retained while the process winds down", async () => {
  const program = "const chunk = 'x'.repeat(65536); const timer = setInterval(() => { for (let i = 0; i < 64; i++) process.stdout.write(chunk); }, 1); setTimeout(() => clearInterval(timer), 20000);";
  await assert.rejects(execute({ command: node, args: ["-e", program] }, { timeoutMs: 30_000, inheritEnv: false, env: projectEnvironment() }), (error: Error & { result?: { output: string; stdout: string } }) => {
    assert.match(error.message, /exceeded 2 MB/);
    assert.ok(error.result!.output.length <= 2_000_000, `kept ${error.result!.output.length} characters`);
    assert.ok(error.result!.stdout.length <= 2_100_000, `kept ${error.result!.stdout.length} stdout characters`);
    return true;
  });
});

test("batch-file arguments are quoted for cmd.exe and refused when they cannot be made literal", () => {
  assert.deepEqual(windowsBatchArguments("C:\\tools\\npm.cmd", ["run", "a & b", "", "dir\\"]), ["/d", "/s", "/c", '""C:\\tools\\npm.cmd" "run" "a & b" "" "dir\\\\""']);
  for (const unsafe of ['say "hi"', "%PATH%", "line\nbreak", "nul\0byte"]) assert.throws(() => windowsBatchArguments("x.cmd", [unsafe]), /cannot pass safely/);
});

test("a .cmd file receives shell metacharacters as plain text on Windows", { skip: process.platform !== "win32" }, async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "local-api-cmd-"));
  try {
    const script = path.join(directory, "echo-args.cmd"), marker = path.join(directory, "injected.txt");
    // The script echoes each argument inside quotes, so only an injection at the cmd.exe level (not the script's own expansion) can run anything.
    await writeFile(script, "@echo off\r\necho \"%~1\"\r\necho \"%~2\"\r\n");
    const hostile = `value & echo pwned > ${marker.replaceAll("\\", "/")} & rem`;
    const result = await execute({ command: script, args: ["first & second | third > nowhere", hostile] }, { cwd: directory, timeoutMs: 20_000, inheritEnv: false, env: projectEnvironment() });
    assert.equal(result.code, 0);
    assert.match(result.output, /"first & second \| third > nowhere"/);
    assert.equal(existsSync(marker), false, "the argument ran as a shell command");
    assert.equal(existsSync(path.join(directory, "nowhere")), false);
    await assert.rejects(execute({ command: script, args: [`a" & echo pwned > "${marker}`] }, { cwd: directory, timeoutMs: 20_000, inheritEnv: false, env: projectEnvironment() }), /cannot pass safely/);
    assert.equal(existsSync(marker), false);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("git() does not run a program named by the repository's own core.fsmonitor setting", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "local-api-git-"));
  try {
    const run = (...args: string[]) => { const result = spawnSync("git", args, { cwd: directory, encoding: "utf8" }); assert.equal(result.status, 0, result.stderr); };
    run("init", "-q"); await writeFile(path.join(directory, "file.txt"), "one");
    const marker = path.join(directory, "..", `fsmonitor-ran-${path.basename(directory)}.txt`).replaceAll("\\", "/");
    run("config", "core.fsmonitor", `echo ran > "${marker}"`);
    // The fixture proves itself: plain git executes the configured program, so the test would fail if git() stopped protecting against it.
    spawnSync("git", ["status", "--porcelain"], { cwd: directory, encoding: "utf8" });
    const plain = existsSync(marker);
    if (plain) await rm(marker, { force: true });
    await git(directory, ["status", "--porcelain"]);
    assert.equal(existsSync(marker), false, "git() executed the repository's fsmonitor program");
    if (!plain) console.warn("note: this git build did not run core.fsmonitor for a plain status, so the fixture proved nothing here");
  } finally { await rm(directory, { recursive: true, force: true }); }
});
