import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough, Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Api, HttpError, MAX_BODY_BYTES, SECURITY_HEADERS, body, listenPort, safeBranchName, statusFor } from "../server/api";
import { Store, defaults } from "../server/store";
import { loadCredentials } from "../server/credentials";
import type { Project, Run } from "../server/types";

const origin = "http://127.0.0.1:3000";
type Reply = { status: number; data: any; headers: Record<string, string> };
async function call(api: Api, method: string, url: string, payload?: unknown, extra: Record<string, string> = {}): Promise<Reply> {
  const chunks = payload === undefined ? [] : [typeof payload === "string" || Buffer.isBuffer(payload) ? payload : JSON.stringify(payload)];
  const req = Object.assign(Readable.from(chunks), { method, url, headers: { host: "127.0.0.1:3000", origin, "content-type": "application/json", ...extra } }) as unknown as IncomingMessage;
  let status = 0, text = "", headers: Record<string, string> = {};
  const res = { setHeader() {}, writeHead(code: number, values: Record<string, string> = {}) { status = code; headers = values; }, end(value: string) { text = value; } } as unknown as ServerResponse;
  await api.handle(req, res);
  return { status, data: text ? JSON.parse(text) : undefined, headers };
}
const project = (directory: string): Project => ({ id: "local-api-project", name: "Fixture", namespace: "fixture", path: directory, baseBranch: "main", createdAt: new Date().toISOString(), language: "TypeScript", setup: [], checks: [{ command: "node", args: ["--version"] }] });
const run = (): Run => ({ id: "local-api-run", projectId: "local-api-project", projectName: "Fixture", task: "Repair", createdAt: "2026-11-16T00:00:00.000Z", updatedAt: "2026-11-16T00:00:00.000Z", status: "completed", phases: [], attempt: 1, branch: "candidate", worktree: "", baseSha: "", candidateSha: "", reviewedSha: "", settings: defaults(), facts: [], findings: [], checks: [], diff: "", changedFiles: [], events: [] });
async function withApi(work: (api: Api, store: Store, directory: string) => Promise<void>) {
  const directory = await mkdtemp(path.join(tmpdir(), "local-api-http-")); const store = new Store(path.join(directory, "data")); await store.load();
  store.data.projects = [project(directory)]; store.data.runs = [run()]; await store.save();
  const api = new Api(store, origin);
  try { await work(api, store, directory); } finally { await api.shutdown(); await rm(directory, { recursive: true, force: true }); await loadCredentials(directory); }
}

test("a multi-byte character split between two chunks arrives intact", async () => {
  const bytes = Buffer.from(JSON.stringify({ task: "fix \u{1F600} and é and 中" }), "utf8");
  for (let cut = 1; cut < bytes.length; cut++) {
    const req = Object.assign(Readable.from([bytes.subarray(0, cut), bytes.subarray(cut)]), { headers: {} });
    assert.deepEqual(await body(req), { task: "fix \u{1F600} and é and 中" }, `cut at byte ${cut}`);
  }
});

test("the body limit counts bytes, not characters", async () => {
  // 60,000 two-byte characters are 60,000 characters (under the limit by count) and 120,000 bytes (over it).
  const text = JSON.stringify({ task: "é".repeat(60_000) });
  assert.ok(text.length < MAX_BODY_BYTES && Buffer.byteLength(text) > MAX_BODY_BYTES);
  await assert.rejects(body(Object.assign(Readable.from([Buffer.from(text)]), { headers: {} })), (error: unknown) => error instanceof HttpError && error.httpStatus === 413);
});

test("an oversize declared body is refused with 413 before it is read, and the connection is closed", async () => {
  await withApi(async api => {
    let read = false;
    const stream = new Readable({ read() { read = true; this.push(null); } });
    const req = Object.assign(stream, { method: "POST", url: "/api/runs", headers: { host: "127.0.0.1:3000", origin, "content-type": "application/json", "content-length": String(MAX_BODY_BYTES + 1) } }) as unknown as IncomingMessage;
    let status = 0, headers: Record<string, string> = {};
    await api.handle(req, { setHeader() {}, writeHead(code: number, values: Record<string, string>) { status = code; headers = values; }, end() {} } as unknown as ServerResponse);
    assert.equal(status, 413); assert.equal(headers.Connection, "close"); assert.equal(read, false);
  });
});

test("a streamed body that grows past the limit is refused with 413", async () => {
  await withApi(async api => {
    const big = Buffer.alloc(MAX_BODY_BYTES / 2 + 1, "a");
    const req = Object.assign(Readable.from([big, big]), { method: "POST", url: "/api/runs", headers: { host: "127.0.0.1:3000", origin, "content-type": "application/json" } }) as unknown as IncomingMessage;
    let status = 0; await api.handle(req, { setHeader() {}, writeHead(code: number) { status = code; }, end() {} } as unknown as ServerResponse);
    assert.equal(status, 413);
  });
});

test("a body that never finishes is cut off with 408", async () => {
  const stalled = Object.assign(new PassThrough(), { headers: {} });
  stalled.write("{\"task\":");
  await assert.rejects(body(stalled, 50), (error: unknown) => error instanceof HttpError && error.httpStatus === 408);
  stalled.destroy();
});

test("malformed JSON is a 400 that says so, and a null body is a readable validation error", async () => {
  await withApi(async api => {
    const bad = await call(api, "POST", "/api/runs", "{not json");
    assert.equal(bad.status, 400); assert.equal(bad.data.error, "The request body is not valid JSON.");
    const empty = await call(api, "POST", "/api/runs", "null");
    assert.equal(empty.status, 400); assert.doesNotMatch(empty.data.error, /^: /);
  });
});

test("statusFor reports storage faults as 500 and leaves user mistakes as 400", () => {
  assert.equal(statusFor(new HttpError(404, "x")), 404);
  assert.equal(statusFor(Object.assign(Error("disk full"), { code: "ENOSPC" })), 500);
  assert.equal(statusFor(Object.assign(Error("no such file"), { code: "ENOENT" })), 400);
  assert.equal(statusFor(new Error("Wait for the current run")), 400);
});

test("a missing candidate patch is a 404, not a 400", async () => {
  await withApi(async api => {
    const missing = await call(api, "GET", "/api/runs/local-api-run/patch");
    assert.equal(missing.status, 404); assert.match(missing.data.error, /No candidate patch/);
  });
});

test("a command containing a NUL byte is refused and cannot poison later saves", async () => {
  await withApi(async (api, store) => {
    const update = { name: "Fixture", baseBranch: "main", setup: [], checks: [{ command: "node", args: ["--version"] }] };
    for (const hostile of [{ ...update, checks: [{ command: "node", args: ["a\u0000b"] }] }, { ...update, setup: [{ command: "no\u0000de", args: [] }] }]) {
      const refused = await call(api, "POST", "/api/projects/local-api-project", hostile);
      assert.equal(refused.status, 400); assert.match(refused.data.error, /NUL/);
    }
    assert.deepEqual(store.data.projects[0].checks, [{ command: "node", args: ["--version"] }]);
    await store.save();
    assert.equal(store.persistence.status, "healthy");
  });
});

test("a base branch that Git would read as an option is refused", async () => {
  await withApi(async (api, store) => {
    const update = (baseBranch: string) => ({ name: "Fixture", baseBranch, setup: [], checks: [{ command: "node", args: ["--version"] }] });
    for (const bad of ["--upload-pack=calc", "-c", "a..b", "has space", "a:b", "ends.lock", "a@{1}"]) {
      const refused = await call(api, "POST", "/api/projects/local-api-project", update(bad));
      assert.equal(refused.status, 400, bad); assert.match(refused.data.error, /valid branch name/);
    }
    assert.equal(store.data.projects[0].baseBranch, "main");
    assert.equal((await call(api, "POST", "/api/projects/local-api-project", update("release/1.2-rc_1"))).status, 200);
    assert.equal(store.data.projects[0].baseBranch, "release/1.2-rc_1");
  });
});

test("safeBranchName accepts ordinary names, including non-ASCII ones", () => {
  for (const good of ["main", "HEAD", "feature/login-2", "release/1.2.3", "fix_it", "über/中"]) assert.equal(safeBranchName(good), true, good);
  for (const bad of ["-x", "/abs", "a//b", "a/", "a.", "x\ny", "a~1", "a^", "a?", "a*", "a[", "a\\b", "@{u}"]) assert.equal(safeBranchName(bad), false, bad);
});

test("a credential with a control character is refused over the API", async () => {
  await withApi(async api => {
    const refused = await call(api, "POST", "/api/credentials", { name: "OPENAI_API_KEY", value: "sk-test\u0000value" });
    assert.equal(refused.status, 400); assert.match(refused.data.error, /control characters/);
  });
});

test("PORT must be a real TCP port", () => {
  assert.equal(listenPort(undefined), 3000); assert.equal(listenPort(""), 3000); assert.equal(listenPort("4123"), 4123);
  for (const bad of ["abc", "0", "70000", "3000.5", "-1", "30 00", "1e3"]) assert.throws(() => listenPort(bad), /PORT must be/, bad);
});

test("responses also decline to leak a referrer or be embedded by another origin", () => {
  assert.equal(SECURITY_HEADERS["Referrer-Policy"], "no-referrer");
  assert.equal(SECURITY_HEADERS["Cross-Origin-Resource-Policy"], "same-origin");
});
