import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createNpmAuditRunner } from "../server/security-scan";
import { RepositoryConnector } from "../server/projects";
import { networkEnvironment, scrubbedEnvironment } from "../server/env";
import { bindMount } from "../server/project-execution";

const secrets = { OPENAI_API_KEY: "sk-local-api-env-test-value-1", NPM_TOKEN: "npm_local_api_env_test_token", AUTOMATECLI_DB_PASSWORD: "local-api-env-test-password", GITHUB_TOKEN: "ghp_localapienvtesttoken000000000000" };
async function withEnvironment(values: Record<string, string>, work: () => Promise<void> | void) {
  const previous = Object.fromEntries(Object.keys(values).map(name => [name, process.env[name]]));
  Object.assign(process.env, values);
  try { await work(); } finally { for (const [name, value] of Object.entries(previous)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; } }
}

test("npm audit runs without the process's provider keys and tokens, since a repository .npmrc can interpolate them", async () => {
  await withEnvironment({ ...secrets, HTTPS_PROXY: "http://proxy.local:8080" }, async () => {
    const seen: { command: string; args: string[]; options: any }[] = [];
    const runner = createNpmAuditRunner((async (spec: any, options: any) => { seen.push({ command: spec.command, args: spec.args, options }); return { code: 0, output: "9.9.9", stdout: "9.9.9" }; }) as never);
    await runner(process.cwd());
    assert.equal(seen.length, 2);
    for (const call of seen) {
      assert.equal(call.options.inheritEnv, false);
      for (const name of Object.keys(secrets)) assert.equal(call.options.env[name], undefined, `${name} reached npm`);
      assert.equal(call.options.env.HTTPS_PROXY, "http://proxy.local:8080", "proxy settings must still reach npm");
      assert.ok(call.options.env.PATH || call.options.env.Path, "npm needs PATH");
    }
  });
});

test("a GitHub clone runs with the user's environment minus secret-named variables", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "local-api-clone-"));
  try {
    await withEnvironment({ ...secrets, SSH_AUTH_SOCK: "/tmp/agent.sock" }, async () => {
      let options: any;
      const connector = new RepositoryConnector(directory, (async (spec: any, received: any) => { if (spec.args.includes("clone")) options = received; return { code: 0, output: "", stdout: "" }; }) as never);
      await connector.connect({ url: "https://github.com/octo/example" }).catch(() => {});
      assert.ok(options, "git clone was never invoked");
      assert.equal(options.inheritEnv, false);
      for (const name of Object.keys(secrets)) assert.equal(options.env[name], undefined, `${name} reached git clone`);
      assert.equal(options.env.SSH_AUTH_SOCK, "/tmp/agent.sock", "credential helpers still need the session variables");
      assert.equal(options.env.GIT_TERMINAL_PROMPT, "0");
    });
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("scrubbedEnvironment and networkEnvironment never carry secret-named variables", async () => {
  await withEnvironment({ ...secrets, AUTOMATECLI_CREDENTIAL: "local-api-env-test-credential", NO_PROXY: "localhost" }, () => {
    for (const environment of [scrubbedEnvironment(), networkEnvironment()]) for (const name of [...Object.keys(secrets), "AUTOMATECLI_CREDENTIAL"]) assert.equal(environment[name], undefined, name);
    assert.equal(networkEnvironment().NO_PROXY, "localhost");
  });
});

test("docker bind mounts keep a path with a comma or quote in one piece", () => {
  assert.equal(bindMount("/data/run", "/workspace"), "type=bind,source=/data/run,target=/workspace");
  assert.equal(bindMount("/data/caps", "/automatecli-capabilities", true), "type=bind,source=/data/caps,target=/automatecli-capabilities,readonly");
  assert.equal(bindMount("/data/a,b/run", "/workspace"), 'type=bind,"source=/data/a,b/run",target=/workspace');
  assert.equal(bindMount('/data/we"ird', "/workspace"), 'type=bind,"source=/data/we""ird",target=/workspace');
  // Without quoting, this path would add a second target= and mount the host's root.
  assert.doesNotMatch(bindMount("/x,target=/", "/workspace"), /,target=\/,/);
});
