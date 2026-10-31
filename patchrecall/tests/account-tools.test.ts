import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { discoverAccountCommand, accountCommand } from "../server/account-tools";
import { defaults } from "../server/store";
import { accountEnvironment, accountInvocation } from "../server/engines/account-cli";

test("Windows discovery finds an Antigravity install even when the server inherited an older PATH", () => {
  const install = path.join("fixture-local", "agy", "bin", "agy.exe");
  const command = discoverAccountCommand("antigravity", { platform: "win32", env: { LOCALAPPDATA: "fixture-local" }, find: () => null, exists: file => file === install });
  assert.deepEqual(command, { command: install, args: [] });
});
test("Windows discovery prefers a native Codex binary and can use the npm entry without a shell wrapper", () => {
  const native = path.join("fixture-native", "codex.exe");
  assert.deepEqual(discoverAccountCommand("codex", { platform: "win32", env: {}, find: name => name === "codex.exe" ? native : "codex.ps1", exists: () => false }), { command: native, args: [] });
  const entry = path.join("fixture-roaming", "npm", "node_modules", "@openai", "codex", "bin", "codex.js");
  assert.deepEqual(discoverAccountCommand("codex", { platform: "win32", env: { APPDATA: "fixture-roaming" }, find: () => null, exists: file => file === entry }), { command: process.execPath, args: [entry] });
});
test("saved executables are independent per account and explicit overrides take precedence", () => {
  const accounts = { codex: { command: "fixture-codex", args: [] }, antigravity: { command: "fixture-agy", args: [] } };
  const settings = { ...defaults(), model: "", accountExecutables: accounts, codingConnection: { mode: "account" as const, provider: "openai" as const, tool: "codex" as const } };
  assert.equal(accountCommand(settings).command, "fixture-codex");
  const antigravity = { ...settings, codingConnection: { ...settings.codingConnection, tool: "antigravity" as const } };
  assert.equal(accountInvocation(antigravity, "prompt").spec.command, "fixture-agy");
  assert.equal(accountCommand({ ...antigravity, codingConnection: { ...antigravity.codingConnection, executable: { command: "override", args: ["prefix"] } } }).command, "override");
  const environment = accountEnvironment();
  for (const name of ["OPENAI_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY", "NEO4J_PASSWORD"]) assert.equal(environment[name], undefined);
});
