import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer } from "node:http";
import { ENGINE_SUPPORT, EngineRegistry, FixtureRepairEngine, SUPPORT_LABELS, SUPPORT_LEVELS, supportLevel, supportLevelOrDefault, type SupportLevel } from "../server/engines";
import { Api } from "../server/api";
import { Store } from "../server/store";

test("every registered engine has a declared support level, and the table names no engine that is not registered", () => {
  const registry = new EngineRegistry(), registered = registry.listRegistered();
  for (const role of ["repair", "review", "memory"] as const) {
    for (const id of registered[role]) assert.ok(supportLevel(role, id), `${role} engine "${id}" has no support level in server/engines/support-levels.ts`);
    // local-memory is built in rather than registered; everything else in the table must be a real engine.
    const stale = Object.keys(ENGINE_SUPPORT[role]).filter(id => !registered[role].includes(id) && id !== "local-memory" && id !== "selected-model");
    assert.deepEqual(stale, [], `${role} levels declared for engines that are not registered`);
  }
  for (const level of Object.values(ENGINE_SUPPORT).flatMap(group => Object.values(group))) assert.ok(SUPPORT_LEVELS.includes(level));
});

test("core, supported and experimental are assigned as documented", () => {
  assert.equal(supportLevel("repair", "aider"), "core");
  assert.equal(supportLevel("review", "local-model"), "core");
  assert.equal(supportLevel("memory", "local-memory"), "core");
  assert.equal(supportLevel("repair", "account-cli"), "supported");
  for (const [role, id] of [["memory", "graphiti"], ["review", "greptile"], ["repair", "automatecli-fixer"], ["review", "automatecli-reviewer"]] as const) assert.equal(supportLevel(role, id), "experimental", `${role}/${id}`);
  assert.equal(SUPPORT_LABELS.core, "Core"); assert.equal(SUPPORT_LABELS.supported, "Supported"); assert.equal(SUPPORT_LABELS.experimental, "Experimental");
});

test("an engine nobody declared is shown as experimental, never as core", () => {
  const registry = new EngineRegistry().registerRepair(new FixtureRepairEngine());
  assert.equal(supportLevel("repair", "fixture"), undefined);
  assert.equal(supportLevelOrDefault("repair", "fixture"), "experimental");
  assert.equal(registry.getSupport().repair.fixture, "experimental");
  assert.equal(supportLevel("repair", "constructor"), undefined, "inherited object keys are not engines");
});

test("the engines API returns a level for every registered engine and each attribution", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "automatecli-support-"));
  const server = createServer();
  try {
    const store = new Store(dir); await store.load();
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const api = new Api(store, origin);
    server.on("request", (req, res) => api.handle(req, res));
    const data = await (await fetch(`${origin}/api/engines`)).json() as {
      registered: Record<"repair" | "review" | "memory", string[]>;
      support: Record<"repair" | "review" | "memory" | "other", Record<string, SupportLevel>>;
      attributions: { id: string; supportLevel: SupportLevel }[];
    };
    for (const role of ["repair", "review", "memory"] as const) for (const id of data.registered[role]) assert.ok(SUPPORT_LEVELS.includes(data.support[role][id]), `${role}/${id}`);
    assert.equal(data.support.repair.aider, "core"); assert.equal(data.support.repair["account-cli"], "supported");
    assert.equal(data.support.review["local-model"], "core"); assert.equal(data.support.review.greptile, "experimental");
    assert.equal(data.support.review["selected-model"], "core", "review routed to the selected coding model is the core model review");
    assert.equal(data.support.memory["local-memory"], "core"); assert.equal(data.support.memory.graphiti, "experimental");
    assert.equal(data.support.other.verify, "core");
    assert.deepEqual(data.attributions.map(item => [item.id, item.supportLevel]), [["aider", "core"], ["greptile", "experimental"], ["graphiti", "experimental"]]);
  } finally { server.closeAllConnections?.(); server.close(); await rm(dir, { recursive: true, force: true }).catch(() => {}); }
});

test("the Connections screen shows the level as quiet text next to each engine, from the server's table", async () => {
  const source = await readFile(path.join(import.meta.dirname, "..", "src", "components", "engine-settings.tsx"), "utf8");
  assert.ok(source.includes("SUPPORT_LABELS"), "labels come from SUPPORT_LABELS");
  for (const role of ["repair", "review", "memory"]) assert.ok(new RegExp(`level\\("${role}"|withLevel\\(.*"${role}"`).test(source), `the screen shows a ${role} level`);
  assert.ok(!/"Experimental"|"Core"|"Supported"/.test(source), "the screen holds no copy of the level words");
});
