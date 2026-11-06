import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readdir, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { githubUrl, RepositoryConnector, detectToolchain } from "../server/projects";
import { execute, git } from "../server/process";
import { executeProject } from "../server/project-execution";

test("GitHub URL input accepts canonical repository URLs and rejects credential/transport injection", () => {
  assert.equal(githubUrl("https://github.com/example/tool/").url, "https://github.com/example/tool.git");
  assert.equal(githubUrl("git@github.com:example/tool.git").url, "https://github.com/example/tool.git");
  for (const value of ["file:///tmp/repo", "http://github.com/a/b", "https://github.com.evil.test/a/b", "https://key@github.com/a/b", "https://github.com/a/b/tree/main", "https://github.com/a/b?token=secret", "--upload-pack=bad", "https://github.com:444/a/b"]) assert.throws(() => githubUrl(value));
});

test("the GitHub connector creates a real reusable clone and serializes duplicate requests", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "automatecli-clone-"));
  const source = path.join(directory, "source"); await mkdir(source);
  await git(source, ["init", "-b", "main"]); await writeFile(path.join(source, "README.md"), "Clone fixture\n");
  await git(source, ["add", "."]); await git(source, ["-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-m", "Initial"]);
  let calls = 0;
  const connector = new RepositoryConnector(path.join(directory, "data"), async (spec, options) => {
    calls += 1; const destination = spec.args.at(-1)!;
    const result = await execute({ command: "git", args: ["clone", "--", source, destination] }, options);
    if (!result.code) await git(destination, ["remote", "set-url", "origin", "https://github.com/example/clone-fixture.git"]);
    return result;
  });
  const [first, second] = await Promise.all([connector.connect({ url: "https://github.com/example/clone-fixture" }), connector.connect({ url: "https://github.com/example/clone-fixture.git" })]);
  assert.equal(calls, 1); assert.equal(first.path, second.path); assert.equal(first.managed, true);
  assert.equal(await git(first.path, ["rev-parse", "HEAD"]), await git(source, ["rev-parse", "HEAD"]));
  const again = await connector.connect({ url: "https://github.com/example/clone-fixture" }); assert.equal(again.namespace, first.namespace); assert.equal(calls, 1);
  await assert.rejects(connector.connect({ path: source, url: "https://github.com/a/b" }), /either/);
});

test("failed clones remove only their newly allocated staging checkout", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "automatecli-clone-fail-"));
  const connector = new RepositoryConnector(directory, async (spec) => {
    await mkdir(spec.args.at(-1)!, { recursive: true });
    return { code: 128, stdout: "", output: "Repository not found" };
  });
  await assert.rejects(connector.connect({ url: "https://github.com/example/missing" }), /clone failed/);
  assert.deepEqual(await readdir(path.join(directory, "repositories")), []);
});

test("cancelling a connection terminates its clone process and leaves no partial checkout", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "automatecli-clone-cancel-"));
  const connector = new RepositoryConnector(directory, (_spec, options) => execute({ command: process.execPath, args: ["-e", "setTimeout(()=>{},30000)"] }, options));
  const controller = new AbortController();
  const operation = connector.connect({ url: "https://github.com/example/cancelled" }, controller.signal);
  setTimeout(() => controller.abort(), 100);
  await assert.rejects(operation, /cancelled/i);
  assert.deepEqual(await readdir(path.join(directory, "repositories")), []);
});

test("toolchain detection chooses declared package manager, setup and terminating validation", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "automatecli-detect-"));
  await writeFile(path.join(directory, "package.json"), JSON.stringify({ packageManager: "pnpm@10.0.0", scripts: { test: "vitest", build: "tsc", lint: "eslint ." } }));
  const result = await detectToolchain(directory, ["package.json", "pnpm-lock.yaml", "src/main.ts"]);
  assert.equal(result.language, "TypeScript"); assert.equal(result.setup.length, 1);
  assert.ok(result.setup[0].args.includes("--package=pnpm@10.0.0"));
  assert.ok(result.setup[0].args.includes("--frozen-lockfile"));
  assert.equal(result.checks.length, 3); assert.ok(result.checks[0].args.includes("--run"));
  await writeFile(path.join(directory, "package.json"), JSON.stringify({ scripts: { test: 'echo "Error: no test specified" && exit 1', dev: "vite dev" } }));
  assert.equal((await detectToolchain(directory, ["package.json"])).checks.length, 0);
});

test("plain JavaScript test files without a package.json get Node's built-in test runner", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "automatecli-detect-"));
  const result = await detectToolchain(directory, ["README.md", "slug.mjs", "tests/slug.test.mjs"]);
  assert.deepEqual(result.checks, [{ command: process.execPath, args: ["--test"] }]);
  assert.deepEqual(result.setup, [], "nothing to install");
  assert.equal(result.runtime?.mode, "host");
  assert.equal((await detectToolchain(directory, ["README.md", "slug.mjs"])).checks.length, 0, "source without tests infers no check");
  assert.equal((await detectToolchain(directory, ["src/latest.js", "contest.js"])).checks.length, 0, "a name merely containing 'test' is not a test file");
});

test("a package.json without a test script still gets a check when tests exist", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "automatecli-detect-"));
  const read = (value: unknown) => async () => JSON.stringify(value);
  // JavaScript test files and no test script: Node's own runner.
  const plain = await detectToolchain(directory, ["package.json", "slug.js", "slug.test.js"], read({ scripts: { build: "tsc" } }));
  assert.deepEqual(plain.checks[0], { command: process.execPath, args: ["--test"] });
  assert.match(plain.runtime!.notes.join("\n"), /no "test" script, but JavaScript test files exist/);
  // CI-style script names count as the test.
  const ci = await detectToolchain(directory, ["package.json"], read({ scripts: { "test:ci": "vitest run", lint: "eslint ." } }));
  assert.ok(ci.checks[0].args.includes("test:ci")); assert.equal(ci.checks.length, 2);
  // A framework without a script is named, not guessed with node --test.
  const jest = await detectToolchain(directory, ["package.json", "a.test.js"], read({ devDependencies: { jest: "^29" } }));
  assert.equal(jest.checks.length, 0); assert.match(jest.runtime!.notes.join("\n"), /jest is a dependency but no "test" script runs it/);
  // A real test script is left alone.
  const scripted = await detectToolchain(directory, ["package.json", "a.test.js"], read({ scripts: { test: "mocha" } }));
  assert.deepEqual(scripted.checks.map(check => check.args.at(-1)), ["test"]);
  // A malformed package.json no longer aborts detection.
  const broken = await detectToolchain(directory, ["package.json"], async () => "{ not json");
  assert.equal(broken.checks.length, 0); assert.match(broken.runtime!.notes.join("\n"), /package\.json is not valid JSON/);
});

test("Deno projects and Makefile test targets get a check", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "automatecli-detect-"));
  const deno = await detectToolchain(directory, ["deno.json", "main.ts", "main_test.ts"]);
  assert.equal(deno.language, "TypeScript"); assert.equal(deno.checks.length, 1); assert.deepEqual(deno.checks[0].args, ["test"]);
  const make = await detectToolchain(directory, ["Makefile", "main.c"], async () => "all:\n\tcc main.c\n\ntest: all\n\t./a.out\n");
  assert.deepEqual(make.checks.map(check => check.args), [["test"]]);
  assert.equal((await detectToolchain(directory, ["Makefile"], async () => "all:\n\tcc main.c\n")).checks.length, 0, "a Makefile without a test target infers nothing");
});

test("repository checks run without inheriting provider credentials", async () => {
  const old = process.env.AUTOMATECLI_TEST_SECRET; process.env.AUTOMATECLI_TEST_SECRET = "must-not-reach-the-check";
  try {
    const result = await executeProject({ command: process.execPath, args: ["-e", "console.log(Boolean(process.env.AUTOMATECLI_TEST_SECRET)); console.log(Boolean(process.env.PATH || process.env.Path))"] }, { runtime: { mode: "host", toolchain: "Node", requirements: [], notes: [] } } as never, process.cwd());
    assert.equal(result.code, 0); assert.deepEqual(result.stdout.trim().split(/\r?\n/), ["false", "true"]);
  } finally { if (old === undefined) delete process.env.AUTOMATECLI_TEST_SECRET; else process.env.AUTOMATECLI_TEST_SECRET = old; }
});
