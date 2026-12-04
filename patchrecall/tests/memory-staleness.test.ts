import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { LocalMemory, type MemoryDocument } from "../server/local-memory";
import { git } from "../server/process";
import type { Fact, Project } from "../server/types";

const at = "2026-10-28T10:00:00Z";
const commit = async (repo: string, message: string) => { await git(repo, ["add", "."]); await git(repo, ["-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-m", message]); return git(repo, ["rev-parse", "HEAD"]); };
const lesson = (id: string, commitSha: string, files: string[], body: string): MemoryDocument => ({ id, projectId: "p", kind: "outcome", title: `Cache rewrite ${id}`, body: `${body} cache rewrite`, source: `Checked candidate · run-${id}`, runId: `run-${id}`, commitSha, files, updatedAt: at });

test("a lesson whose files changed since its commit is recalled behind current lessons and labelled possibly stale", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "memory-stale-"));
  try {
    const repo = path.join(directory, "repo"); await mkdir(repo); await git(repo, ["init", "-b", "main"]);
    await writeFile(path.join(repo, "cache.ts"), "export const cache = 1;\n"); await writeFile(path.join(repo, "other.ts"), "export const other = 1;\n");
    const first = await commit(repo, "First");
    await writeFile(path.join(repo, "cache.ts"), "export const cache = 2;\n");
    const second = await commit(repo, "Second");
    const project = { id: "p", name: "P", path: repo, namespace: "p", baseBranch: "main", language: "TypeScript", createdAt: at, setup: [], checks: [] } as unknown as Project;
    const memory = new LocalMemory(path.join(directory, "data"));
    memory.replaceContext(project, second, []);
    memory.upsert([
      // Ranked first by BM25 (a longer match is not guaranteed, so both say the same words), but about a file that has changed since.
      lesson("stale", first, ["cache.ts"], "Cache rewrite must flush"),
      lesson("fresh", first, ["other.ts"], "Cache rewrite must flush"),
      lesson("current", second, ["cache.ts"], "Cache rewrite must flush"),
      lesson("ghost", "f".repeat(40), ["cache.ts"], "Cache rewrite must flush"),
      { ...lesson("legacy", first, [], "Cache rewrite must flush"), files: undefined },
    ]);
    const facts = await memory.request<Fact[]>("search", project, {}, { query: "cache rewrite flush" });
    const text = (id: string) => facts.find(fact => fact.uuid === id)?.fact ?? "";
    assert.equal(facts.length, 5);
    assert.match(text("stale"), /possibly stale: cache\.ts changed between its commit [0-9a-f]{8} and the current code [0-9a-f]{8}/);
    assert.match(text("ghost"), /possibly stale: its commit f{8} is not in this repository/);
    assert.doesNotMatch(text("fresh"), /stale/);
    assert.doesNotMatch(text("current"), /stale/, "a lesson recorded at the current commit is current");
    assert.doesNotMatch(text("legacy"), /stale/, "a lesson with no recorded files makes no claim either way");
    const order = facts.map(fact => fact.uuid);
    for (const flagged of ["stale", "ghost"]) for (const clean of ["fresh", "current", "legacy"]) assert.ok(order.indexOf(clean) < order.indexOf(flagged), `${clean} must come before ${flagged}: ${order}`);
    // Provenance is kept on every recalled item.
    for (const fact of facts) { assert.ok(fact.source.length >= 2 && fact.commitSha && fact.validAt, fact.uuid); }
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("lessons are not labelled when no current commit is known", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "memory-stale-none-"));
  try {
    const memory = new LocalMemory(directory);
    memory.upsert([lesson("a", "a".repeat(40), ["cache.ts"], "Cache rewrite must flush")]);
    const project = { id: "p", name: "P", path: directory, namespace: "p", baseBranch: "main", language: "TypeScript", createdAt: at, setup: [], checks: [] } as unknown as Project;
    const facts = await memory.request<Fact[]>("search", project, {}, { query: "cache rewrite flush" });
    assert.equal(facts.length, 1);
    assert.doesNotMatch(facts[0].fact, /stale/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
