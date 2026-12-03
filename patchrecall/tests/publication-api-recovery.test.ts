import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { Api } from "../server/api";
import { Store, defaults } from "../server/store";
import { PublicationJournal, operationDigest, type PublicationOperation } from "../server/publication-journal";
import type { Contribution, ContributionService } from "../server/contribution";
import type { Project, Run } from "../server/types";
import { eligibleCandidate } from "./fixtures/eligible-candidate";

const origin = "http://127.0.0.1:3000", policyDigest = "d".repeat(64), approvedDigest = "e".repeat(64);
const at = (hour: number) => `2026-11-16T${String(hour).padStart(2, "0")}:00:00.000Z`;
const sha = (letter: string) => letter.repeat(40);
type Recovered = NonNullable<Awaited<ReturnType<ContributionService["receiptFor"]>>>;
const pull = (): Contribution => ({ url: "https://github.com/octo/widgets/pull/12", number: 12, upstream: "octo/widgets", head: "octo:automatecli/fix", sha: sha("c"), openedAt: at(1), draft: true, title: "Fix Unicode parsing" });
const run = (id: string, projectId = "project", followUpOf?: string): Run => ({ id, projectId, projectName: "Fixture", task: "Fix Unicode parsing", createdAt: at(0), updatedAt: at(0), kind: "change", status: "awaiting_memory", attempt: 1, settings: defaults(), branch: "candidate", worktree: "", facts: [], diff: "diff", changedFiles: ["src/parse.ts"], events: [], ...eligibleCandidate(), followUpOf } as Run);
async function fixture(t: TestContext) {
  const directory = await mkdtemp(path.join(tmpdir(), "publication-api-recovery-"));
  const store = new Store(directory); await store.load();
  const project: Project = { id: "project", name: "Fixture", path: directory, namespace: "fixture", baseBranch: "main", language: "TypeScript", createdAt: at(0), setup: [], checks: [{ command: "npm", args: ["test"] }], sourceUrl: "https://github.com/octo/widgets.git" };
  store.data.projects.push(project); await store.save();
  const api = new Api(store, origin), journal = new PublicationJournal(directory);
  const result = { directory, store, api, project, journal };
  t.after(async () => { await result.api.shutdown(); await rm(directory, { recursive: true, force: true }); });
  return result;
}
async function request(api: Api, method: "GET" | "POST", route: string, value?: unknown) {
  const req = Readable.from(value === undefined ? [] : [JSON.stringify(value)]) as any;
  Object.assign(req, { method, url: route, headers: { host: "127.0.0.1:3000", origin, "content-type": "application/json" } });
  let status = 0, raw = "";
  const res: any = { writeHead(code: number) { status = code; }, setHeader() {}, end(body: string) { raw = body; } };
  await api.handle(req, res); return { status, data: JSON.parse(raw), raw };
}
function completed(source: Run, mode: "publish" | "update", finalSha: string, hour: number, parent?: Run): PublicationOperation {
  const operation: PublicationOperation = { version: 1, id: `${source.id}-operation`, runId: source.id, projectId: source.projectId, mode, parentRunId: parent?.id,
    stage: "complete", createdAt: at(0), updatedAt: at(hour), expiresAt: "2099-11-16T00:00:00.000Z", completedAt: at(hour),
    candidateSha: source.candidateSha, tree: sha("f"), parentSha: source.baseSha, sha: finalSha, upstream: "octo/widgets", base: "main", remoteBaseSha: sha("b"), owner: "octo", branch: "automatecli/fix", expectedHead: mode === "update" ? source.baseSha : null,
    actor: "octo", identity: { name: "Fixture", email: "fixture@example.com" }, policyDigest, title: mode === "publish" ? "Fix Unicode parsing" : "Address reviewer feedback", body: mode === "publish" ? "Verified the Unicode parser change." : "", needsFork: false,
    pull: { url: pull().url, number: 12, openedAt: at(1) },
    evidence: { runId: `${source.id}-validation`, candidateSha: finalSha, baseSha: source.baseSha, reviewedSha: finalSha, checks: source.checks.map(check => ({ ...check, commitSha: finalSha })), findings: [], phases: [{ id: "review", status: "done", detail: "Synthetic complete review" }], baseline: source.baseline ? { ...source.baseline, checks: source.baseline.checks.map(check => ({ ...check, commitSha: source.baseSha })) } : undefined, integrity: { candidateSha: finalSha, baseSha: source.baseSha, flags: [] } },
  };
  operation.digest = operationDigest(operation); return operation;
}

test("complete journals rebuild an initial PR and ordered follow-ups once, including after restart", async t => {
  const f = await fixture(t), parent = run("parent"), first = run("followup-first", "project", parent.id), latest = run("followup-latest", "project", parent.id);
  first.baseSha = sha("c"); latest.baseSha = sha("f");
  f.store.data.runs = [latest, parent, first]; await f.store.save();
  await f.journal.write(completed(latest, "update", sha("a"), 3, parent)); await f.journal.write(completed(parent, "publish", sha("c"), 1)); await f.journal.write(completed(first, "update", sha("f"), 2, parent));
  const response = await request(f.api, "GET", "/api/contributions"); assert.equal(response.status, 200); assert.equal(response.data.items.length, 1);
  assert.equal(parent.contribution!.sha, sha("a")); assert.deepEqual(parent.contribution!.updates!.map(item => item.runId), [first.id, latest.id]);
  assert.equal(first.contributionUpdate!.sha, sha("f")); assert.equal(latest.contributionUpdate!.sha, sha("a"));
  const saved = await readFile(f.store.stateFile, "utf8"); await f.api.recoverPublications(); assert.equal(await readFile(f.store.stateFile, "utf8"), saved);
  const reader = new Store(f.directory, { readOnly: true }); await reader.load();
  assert.equal(reader.data.runs.find(item => item.id === parent.id)!.contribution!.sha, sha("a"));
  assert.equal(reader.data.runs.find(item => item.id === parent.id)!.contribution!.updates!.length, 2); await reader.close();
});

test("reconciling an older missing update receipt never moves the parent backward", async t => {
  const f = await fixture(t), parent = run("parent"), old = run("old-update", "project", parent.id), latest = run("latest-update", "project", parent.id);
  parent.contribution = { ...pull(), sha: sha("a"), updates: [{ sha: sha("a"), at: at(3), runId: latest.id, message: "Latest feedback" }] };
  latest.contributionUpdate = { sha: sha("a"), at: at(3) }; f.store.data.runs = [old, parent, latest]; await f.store.save();
  const receipts = new Map<string, Recovered>([[old.id, { mode: "update", parentRunId: parent.id, receipt: { sha: sha("f"), at: at(2), runId: old.id, message: "Earlier feedback" } }]]);
  f.api.contributions.receiptFor = async id => receipts.get(id);
  await f.api.recoverPublications(); assert.equal(parent.contribution.sha, sha("a")); assert.equal(old.contributionUpdate!.sha, sha("f"));
  await f.api.recoverPublications(); assert.equal(parent.contribution.updates!.length, 2);
});

test("confirmed updates with missing or wrong-project parents refuse recovery and preserve saved state", async t => {
  for (const wrongProject of [false, true]) {
    const f = await fixture(t), update = run(`update-${wrongProject}`), parent = run("parent", wrongProject ? "another-project" : "project"); parent.contribution = pull();
    f.store.data.runs = wrongProject ? [update, parent] : [update]; await f.store.save();
    f.api.contributions.receiptFor = async id => id === update.id ? { mode: "update", parentRunId: parent.id, receipt: { sha: sha("f"), at: at(2), runId: update.id, message: "Address feedback" } } : undefined;
    const original = await readFile(f.store.stateFile, "utf8"), response = await request(f.api, "GET", "/api/contributions");
    assert.equal(response.status, 400); assert.match(response.data.error, /matching parent.*journal.*preserved/i);
    assert.equal(update.contributionUpdate, undefined); assert.equal(await readFile(f.store.stateFile, "utf8"), original);
  }
});

test("a failed recovery snapshot save is retried durably without duplicating receipts", async t => {
  const f = await fixture(t), parent = run("parent"); f.store.data.runs.push(parent); await f.store.save();
  await f.journal.write(completed(parent, "publish", sha("c"), 1));
  const originalSave = f.store.save.bind(f.store); let fail = true;
  f.store.save = async participant => {
    if (fail) { f.store.persistence = { ...f.store.persistence, status: "error", error: "Injected snapshot save failure" }; throw Error("Injected snapshot save failure"); }
    return originalSave(participant);
  };
  const rejected = await request(f.api, "GET", "/api/contributions"); assert.equal(rejected.status, 400); assert.match(rejected.data.error, /snapshot save failure/);
  assert.equal(JSON.parse(await readFile(f.store.stateFile, "utf8")).runs[0].contribution, undefined);
  fail = false; const recovered = await request(f.api, "GET", "/api/contributions"); assert.equal(recovered.status, 200);
  assert.equal(JSON.parse(await readFile(f.store.stateFile, "utf8")).runs[0].contribution.url, pull().url);
  await f.api.recoverPublications(); assert.equal(recovered.data.items.length, 1);
});

test("final publish and update requests require both explicit confirmation and the prepared digest", async t => {
  const f = await fixture(t), parent = run("parent"), source = run("source"), update = run("update", "project", parent.id); parent.contribution = pull(); f.store.data.runs = [parent, source, update]; await f.store.save();
  let sends = 0; f.api.contributions.receiptFor = async () => undefined;
  f.api.contributions.publish = async () => { sends++; return pull(); };
  f.api.contributions.update = async () => { sends++; return { sha: sha("f"), at: at(2), runId: update.id, message: "Address feedback" }; };
  for (const selected of [source, update]) for (const approval of [{}, { confirm: true }, { operationDigest: approvedDigest }, { confirm: false, operationDigest: approvedDigest }, { confirm: true, operationDigest: "invalid" }]) {
    const response = await request(f.api, "POST", `/api/runs/${selected.id}/contribution`, { title: "Address feedback", body: "Verified Unicode parser behavior.", policyDigest, ...approval });
    assert.equal(response.status, 400); assert.equal(sends, 0);
  }
});

test("local preparation precedes final approval and final send receives the exact approved digest", async t => {
  const f = await fixture(t), source = run("source"), parent = run("parent"), update = run("update", "project", parent.id); parent.contribution = pull(); f.store.data.runs = [source, parent, update]; await f.store.save();
  let preparations = 0, sends = 0; const events: string[] = [];
  const exactBody = "  Verified Unicode parser behavior.  \n\n- Preserved Markdown line breaks.\n ";
  f.api.contributions.receiptFor = async () => undefined;
  const prepare = async (selected: Run, _project: Project, input: { body?: string; operationDigest?: string; confirm?: boolean }) => {
    assert.equal(input.confirm, undefined); assert.equal(input.operationDigest, undefined); preparations++; events.push(`checks:${selected.id}`);
    assert.equal(input.body, selected.followUpOf ? undefined : exactBody);
    return { ...completed(selected, "publish", sha("c"), 1), body: selected.followUpOf ? "" : exactBody, stage: "prepared" as const, digest: approvedDigest };
  };
  f.api.contributions.prepare = prepare;
  f.api.contributions.prepareUpdate = async (selected, _parent, project, input) => prepare(selected, project, input);
  f.api.contributions.publish = async (selected, _project, input) => { assert.equal(input.operationDigest, approvedDigest); assert.equal(input.body, exactBody); assert.ok(events.includes(`checks:${selected.id}`)); sends++; events.push(`send:${selected.id}`); return pull(); };
  f.api.contributions.update = async (selected, _parent, _project, input) => { assert.equal(input.operationDigest, approvedDigest); assert.ok(events.includes(`checks:${selected.id}`)); sends++; events.push(`send:${selected.id}`); return { sha: sha("f"), at: at(2), runId: selected.id, message: "Address feedback" }; };
  for (const selected of [source, update]) {
    const input = { title: "Address feedback", body: exactBody, policyDigest };
    const prepared = await request(f.api, "POST", `/api/runs/${selected.id}/contribution`, { ...input, action: "prepare" }); assert.equal(prepared.status, 200); assert.equal(prepared.data.stage, "prepared");
    assert.equal(prepared.data.body, selected.followUpOf ? "" : exactBody);
    assert.equal(sends, preparations - 1);
    const published = await request(f.api, "POST", `/api/runs/${selected.id}/contribution`, { ...input, confirm: true, operationDigest: prepared.data.digest }); assert.equal(published.status, 201);
  }
  assert.equal(preparations, 2); assert.equal(sends, 2); assert.deepEqual(events, ["checks:source", "send:source", "checks:update", "send:update"]);
});

test("retrying an already-published older follow-up does not rewind a newer parent revision", async t => {
  const f = await fixture(t), parent = run("parent"), old = run("old-update", "project", parent.id), latest = run("latest-update", "project", parent.id);
  const older = { sha: sha("f"), at: at(2), runId: old.id, message: "Earlier feedback" }, newer = { sha: sha("a"), at: at(3), runId: latest.id, message: "Latest feedback" };
  parent.contribution = { ...pull(), sha: newer.sha, updates: [older, newer] }; old.contributionUpdate = { sha: older.sha, at: older.at }; latest.contributionUpdate = { sha: newer.sha, at: newer.at }; f.store.data.runs = [parent, old, latest]; await f.store.save();
  f.api.contributions.receiptFor = async () => undefined; f.api.contributions.update = async () => older;
  const response = await request(f.api, "POST", `/api/runs/${old.id}/contribution`, { title: "Earlier feedback", policyDigest, confirm: true, operationDigest: approvedDigest });
  assert.equal(response.status, 201); assert.equal(parent.contribution.sha, newer.sha); assert.equal(response.data.sha, newer.sha); assert.equal(parent.contribution.updates!.length, 2);
  assert.equal(JSON.parse(await readFile(f.store.stateFile, "utf8")).runs[0].contribution.sha, newer.sha);
});

test("state responses expose backup recovery without opening source or publication routes", async t => {
  const f = await fixture(t); f.store.data.settings.model = "recover-me"; await f.store.save(); await f.api.shutdown();
  await writeFile(f.store.stateFile, "broken-state-json");
  const recovered = new Store(f.directory); await recovered.load(); const api = new Api(recovered, origin);
  f.api = api;
  for (const route of ["/api/state", "/api/state?lightweight=1"]) {
    const response = await request(api, "GET", route); assert.equal(response.status, 200); assert.equal(response.data.settings.model, "recover-me");
    assert.ok(response.data.recovery.restoredFrom); assert.ok(response.data.recovery.preservedState); assert.ok(response.data.recovery.reason);
  }
});
