import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, readdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { applyPhasePatch, preparePhasePatch, PhasePatchError, UnchangedPatchError } from "../server/engines/phase-patch";
import { git } from "../server/process";
import { defaults, Store } from "../server/store";
import { Workflow } from "../server/workflow";
import type { ImplementationPhase, Project, Run } from "../server/types";
import type { RepairEngine } from "../server/engines";
import { persistedRun } from "./fixtures/persisted-run";

const digest = (text: string) => createHash("sha256").update(text).digest("hex");
async function fixture() {
  const directory = await mkdtemp(path.join(tmpdir(), "phase-patch-")), root = path.join(directory, "repo");
  await mkdir(path.join(root, "src"), { recursive: true }); await git(root, ["init", "-b", "main"]);
  await writeFile(path.join(root, "src/a.ts"), "export const theme = 'paper';\r\n// preserve me\r\n");
  await writeFile(path.join(root, "src/b.ts"), "export const count = 1;\n// TARGET_B_UNSHARED\n");
  await git(root, ["add", "."]);
  await git(root, ["-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-m", "Initial fixture"]);
  const project: Project = { id: "fixture", name: "Fixture", path: root, contextPolicy: "public", visibility: "public", namespace: "fixture", baseBranch: "main", language: "TypeScript", createdAt: new Date().toISOString(), setup: [], checks: [] };
  const run = persistedRun({ id: "phase-run", projectId: project.id, projectName: project.name, task: "Improve the theme", status: "running", worktree: root, settings: defaults(), attempt: 1, baseSha: "base", updatedAt: new Date().toISOString(), implementationPlan: "### Permitted Files\n`src/a.ts`, `src/b.ts`" });
  const phase: ImplementationPhase = { number: 1, title: "Theme", description: "Update `src/a.ts`", status: "pending" };
  return { directory, root, project, run, phase, dispose: () => rm(directory, { recursive: true, force: true }) };
}
const change = (context: Awaited<ReturnType<typeof preparePhasePatch>>, file: string, search: string, replace: string) => ({ path: file, baseHash: context.snapshots.get(file)!.baseHash, changes: [{ search, replace }] });

test("phase source selection honors explicit phase targets over the whole plan and bounds large-file excerpts", async () => {
  const f = await fixture();
  try {
    const source = "// filler\n".repeat(5000) + "export const theme = 'paper';\n";
    await writeFile(path.join(f.root, "src/a.ts"), source);
    const context = await preparePhasePatch(f.run, f.project, f.phase);
    assert.deepEqual(context.files.map(file => file.path), ["src/a.ts"]);
    const shortName = await preparePhasePatch(f.run, f.project, { ...f.phase, description: "Update `a.ts`" });
    assert.deepEqual(shortName.files.map(file => file.path), ["src/a.ts"]);
    assert.equal(context.files[0].baseHash, digest(source));
    const text = context.files[0].excerpts.map(excerpt => excerpt.text).join("");
    assert.ok(text.includes("export const theme")); assert.ok(text.length <= 18000); assert.ok(text.length < source.length);
  } finally { await f.dispose(); }
});

test("small edits preserve untouched source and existing CRLF line endings", async () => {
  const f = await fixture();
  try {
    const context = await preparePhasePatch(f.run, f.project, f.phase);
    const result = await applyPhasePatch(context, { edits: [change(context, "src/a.ts", "export const theme = 'paper';\n", "export const theme = 'glass';\n")] });
    assert.equal(result.edits, 1);
    assert.equal(await readFile(path.join(f.root, "src/a.ts"), "utf8"), "export const theme = 'glass';\r\n// preserve me\r\n");
  } finally { await f.dispose(); }
});

test("non-UTF-8 source is rejected instead of silently corrupting untouched bytes", async () => {
  const f = await fixture();
  try {
    const bytes = Buffer.from([0xff, 0xfe, 0x61]);
    await writeFile(path.join(f.root, "src/a.ts"), bytes);
    await assert.rejects(preparePhasePatch(f.run, f.project, f.phase), /not UTF-8/);
    assert.deepEqual(await readFile(path.join(f.root, "src/a.ts")), bytes);
  } finally { await f.dispose(); }
});

test("one unsafe or unshared response target rejects the entire patch before writes", async () => {
  const f = await fixture();
  try {
    const context = await preparePhasePatch(f.run, f.project, f.phase), before = await readFile(path.join(f.root, "src/a.ts"), "utf8");
    for (const file of ["../outside.ts", ".env", ".git/config.json", ".git./config.json", "secrets/config.json", "src/CON.ts", "src/b.ts", "src\\outside.ts", "src/../b.ts"]) {
      await assert.rejects(applyPhasePatch(context, { edits: [change(context, "src/a.ts", "paper", "glass"), { path: file, baseHash: null, content: "unsafe" }] }), PhasePatchError);
      assert.equal(await readFile(path.join(f.root, "src/a.ts"), "utf8"), before);
    }
  } finally { await f.dispose(); }
});

test("source hashes reject forged snapshots and concurrent source modifications", async () => {
  const f = await fixture();
  try {
    const context = await preparePhasePatch(f.run, f.project, f.phase), edit = change(context, "src/a.ts", "paper", "glass");
    await assert.rejects(applyPhasePatch(context, { edits: [{ ...edit, baseHash: "0".repeat(64) }] }), /Stale source hash/);
    await writeFile(path.join(f.root, "src/a.ts"), "concurrent user change");
    await assert.rejects(applyPhasePatch(context, { edits: [edit] }), /Source changed/);
    assert.equal(await readFile(path.join(f.root, "src/a.ts"), "utf8"), "concurrent user change");
  } finally { await f.dispose(); }
});

test("ambiguous, overlapping, duplicate-file and no-op edits are rejected", async () => {
  const f = await fixture();
  try {
    await writeFile(path.join(f.root, "src/a.ts"), "alpha alpha beta");
    const context = await preparePhasePatch(f.run, f.project, f.phase), edit = change(context, "src/a.ts", "alpha", "glass");
    await assert.rejects(applyPhasePatch(context, { edits: [edit] }), /exactly once/);
    await assert.rejects(applyPhasePatch(context, { edits: [{ ...edit, changes: [{ search: "alpha alpha", replace: "x" }, { search: "alpha beta", replace: "y" }] }] }), /Overlapping/);
    const unique = change(context, "src/a.ts", "beta", "glass");
    await assert.rejects(applyPhasePatch(context, { edits: [unique, unique] }), /duplicate/);
    await assert.rejects(applyPhasePatch(context, { edits: [change(context, "src/a.ts", "beta", "beta")] }), /does not change/);
    assert.equal(await readFile(path.join(f.root, "src/a.ts"), "utf8"), "alpha alpha beta");
  } finally { await f.dispose(); }
});

test("symlinked source and symlink parents introduced after selection cannot escape the worktree", async () => {
  const f = await fixture();
  try {
    const outside = path.join(f.directory, "outside"); await mkdir(outside); await writeFile(path.join(outside, "a.ts"), "outside source");
    await symlink(outside, path.join(f.root, "linked"), "junction");
    const linkedPhase = { ...f.phase, description: "Edit `linked/a.ts`" };
    await assert.rejects(preparePhasePatch(f.run, f.project, linkedPhase), /symlinks/);
    const newPhase = { ...f.phase, description: "Create `new/a.ts`" }, context = await preparePhasePatch(f.run, f.project, newPhase);
    await symlink(outside, path.join(f.root, "new"), "junction");
    await assert.rejects(applyPhasePatch(context, { edits: [{ path: "new/a.ts", baseHash: null, content: "changed" }] }), /symlinks/);
    assert.equal(await readFile(path.join(outside, "a.ts"), "utf8"), "outside source");
  } finally { await f.dispose(); }
});

test("a mid-commit filesystem failure restores every original file and cleans staging artifacts", async () => {
  const f = await fixture();
  try {
    const context = await preparePhasePatch(f.run, f.project, { ...f.phase, description: "Edit `src/a.ts` and `src/b.ts`" });
    const beforeA = await readFile(path.join(f.root, "src/a.ts")), beforeB = await readFile(path.join(f.root, "src/b.ts"));
    let failed = false;
    await assert.rejects(applyPhasePatch(context, { edits: [change(context, "src/a.ts", "paper", "glass"), change(context, "src/b.ts", "count = 1", "count = 2")] }, {
      rename: async (from, to) => { if (!failed && String(from).endsWith(".tmp") && String(to).endsWith("b.ts")) { failed = true; throw new Error("simulated disk failure"); } await rename(from, to); },
    }), /candidate restored/);
    assert.deepEqual(await readFile(path.join(f.root, "src/a.ts")), beforeA); assert.deepEqual(await readFile(path.join(f.root, "src/b.ts")), beforeB);
    assert.ok((await readdir(path.join(f.root, "src"))).every(name => !name.startsWith(".automatecli-")));
  } finally { await f.dispose(); }
});

test("cancellation during commit rolls back applied changes", async () => {
  const f = await fixture();
  try {
    const context = await preparePhasePatch(f.run, f.project, { ...f.phase, description: "Edit `src/a.ts` and `src/b.ts`" }), controller = new AbortController();
    const before = await readFile(path.join(f.root, "src/a.ts"));
    await assert.rejects(applyPhasePatch(context, { edits: [change(context, "src/a.ts", "paper", "glass"), change(context, "src/b.ts", "count = 1", "count = 2")] }, {
      signal: controller.signal, rename: async (from, to) => { await rename(from, to); if (String(from).endsWith(".tmp")) controller.abort(); },
    }), /candidate restored/);
    assert.deepEqual(await readFile(path.join(f.root, "src/a.ts")), before);
    assert.match(await readFile(path.join(f.root, "src/b.ts"), "utf8"), /count = 1/);
  } finally { await f.dispose(); }
});

test("explicit new files are supported and never overwrite files created after selection", async () => {
  const f = await fixture();
  try {
    const context = await preparePhasePatch(f.run, f.project, { ...f.phase, description: "Create `src/new/feature.ts`" });
    await applyPhasePatch(context, { edits: [{ path: "src/new/feature.ts", baseHash: null, content: "export const feature = true;\n" }] });
    assert.match(await readFile(path.join(f.root, "src/new/feature.ts"), "utf8"), /feature = true/);
    await assert.rejects(applyPhasePatch(context, { edits: [{ path: "src/new/feature.ts", baseHash: null, content: "overwrite" }] }), /Source changed/);
  } finally { await f.dispose(); }
});

test("scoped policy constrains phase selection and oversized responses are rejected", async () => {
  const f = await fixture();
  try {
    const project = { ...f.project, contextPolicy: "scoped" as const, contextPaths: ["src/b.ts"] };
    await assert.rejects(preparePhasePatch(f.run, project, f.phase), /not permitted/);
    const context = await preparePhasePatch(f.run, f.project, f.phase);
    await assert.rejects(applyPhasePatch(context, { edits: [], padding: "x".repeat(33000) }), /patch budget/);
  } finally { await f.dispose(); }
});

test("empty source can be populated, but empty searches in populated files are rejected", async () => {
  const f = await fixture();
  try {
    await writeFile(path.join(f.root, "src/a.ts"), "");
    const context = await preparePhasePatch(f.run, f.project, f.phase);
    await applyPhasePatch(context, { edits: [change(context, "src/a.ts", "", "export const theme = 'glass';\n")] });
    const current = await preparePhasePatch(f.run, f.project, f.phase);
    await assert.rejects(applyPhasePatch(current, { edits: [change(current, "src/a.ts", "", "ambiguous insertion")] }), /exactly once/);
    assert.equal(await readFile(path.join(f.root, "src/a.ts"), "utf8"), "export const theme = 'glass';\n");
  } finally { await f.dispose(); }
});

test("workflow supplies phase-specific context, validation history and prior edit receipts", async () => {
  const f = await fixture(); let fallbackCalls = 0;
  try {
    const store = new Store(path.join(f.directory, "data")); await store.load(); store.data.projects = [f.project]; store.data.runs = [f.run];
    const workflow = new Workflow(store, undefined, { repair: async () => { fallbackCalls++; throw Error("Unexpected fallback"); } } as unknown as RepairEngine);
    const previous = { ...f.phase, status: "completed" as const }, phase = { ...f.phase, number: 2 };
    f.run.currentPhaseIndex = 1; f.run.implementationPhases = [previous, phase];
    await mkdir(workflow.artifacts(f.run), { recursive: true });
    await writeFile(path.join(workflow.artifacts(f.run), "phase-1-1-edits.json"), JSON.stringify({ files: ["src/a.ts"], edits: 1 }));
    workflow.local.saveProjectContext(f.project.id, "A clear product", "Keep patches small", true);
    workflow.local.recordChecks(f.run, "candidate", [{ command: { command: "lint", args: [] }, code: 0, output: "passed", at: f.run.updatedAt }, { command: { command: "test", args: [] }, code: 1, output: "theme regression", at: f.run.updatedAt }]);
    workflow.textGenerator = async (_settings, prompt) => {
      for (const term of ["Historical validation ledger", "PASS", "FAIL/INCOMPLETE", "Earlier phase outcomes", "Keep patches small"]) assert.ok(prompt.includes(term), term);
      assert.ok(!prompt.includes("TARGET_B_UNSHARED")); assert.ok(prompt.includes('"applied":{"files":["src/a.ts"]'));
      const context = JSON.parse(await readFile(path.join(workflow.artifacts(f.run), "phase-1-2-context.json"), "utf8"));
      return JSON.stringify({ edits: [{ path: "src/a.ts", baseHash: context.targets[0].baseHash, changes: [{ search: "paper", replace: "glass" }] }] });
    };
    await workflow.executeImplementationPhase(f.run, phase, new AbortController().signal);
    assert.equal(fallbackCalls, 0); assert.match(await readFile(path.join(f.root, "src/a.ts"), "utf8"), /glass/);
    assert.deepEqual(JSON.parse(await readFile(path.join(workflow.artifacts(f.run), "phase-1-2-edits.json"), "utf8")).files, ["src/a.ts"]);
  } finally { await f.dispose(); }
});

test("unsafe phase patches block the cycle without autonomous fallback or false success", async () => {
  const f = await fixture(); let fallbackCalls = 0;
  try {
    const store = new Store(path.join(f.directory, "data")); await store.load(); store.data.projects = [f.project]; store.data.runs = [f.run];
    f.run.phases = ["edit", "validate", "review"].map(id => ({ id, status: "pending", detail: "Waiting" })) as Run["phases"];
    f.run.attempt = 0; f.run.implementationPhases = [f.phase];
    const workflow = new Workflow(store, undefined, { repair: async () => { fallbackCalls++; } } as unknown as RepairEngine);
    workflow.textGenerator = async () => JSON.stringify({ edits: [{ path: ".env", baseHash: null, content: "unsafe" }] });
    await assert.rejects(workflow.cycle(f.run, new AbortController().signal), PhasePatchError);
    assert.equal(fallbackCalls, 0); assert.equal(f.phase.status, "failed");
    assert.ok(!f.run.events.some(event => event.message.includes("built successfully")));
  } finally { await f.dispose(); }
});

test("malformed direct JSON gets one correction using the same source and no CLI fallback", async () => {
  const f = await fixture();
  try {
    const store = new Store(path.join(f.directory, "data")); await store.load(); store.data.projects = [f.project]; store.data.runs = [f.run];
    const workflow = new Workflow(store); let calls = 0;
    workflow.edit = async () => { throw Error("Forbidden autonomous fallback"); };
    workflow.textGenerator = async (_settings, prompt) => {
      if (++calls === 1) return "broken JSON";
      assert.match(prompt, /SAME attached source and hashes/);
      return JSON.stringify({ edits: [{ path: "src/a.ts", baseHash: digest("export const theme = 'paper';\r\n// preserve me\r\n"), changes: [{ search: "paper", replace: "glass" }] }] });
    };
    await workflow.executeImplementationPhase(f.run, f.phase, new AbortController().signal);
    assert.equal(calls, 2); assert.equal(f.phase.status, "applied");
    assert.deepEqual(f.phase.attempts?.map(attempt => [attempt.operation, attempt.status]), [["direct", "failed"], ["format-correction", "applied"]]);
    assert.ok(f.phase.attempts?.every(attempt => attempt.finishedAt && attempt.elapsedMs !== undefined));
    await store.save();
  } finally { await f.dispose(); }
});

test("empty edits are not success, two malformed responses stop, provider failures do not retry", async () => {
  for (const providerFailure of [false, true]) {
    const f = await fixture();
    try {
      const store = new Store(path.join(f.directory, "data")); await store.load(); store.data.projects = [f.project]; store.data.runs = [f.run];
      const workflow = new Workflow(store); let calls = 0;
      workflow.edit = async () => { throw Error("Forbidden autonomous fallback"); };
      workflow.textGenerator = async () => { calls++; if (providerFailure) throw Error("Provider unavailable"); return '{"edits":[]}'; };
      await assert.rejects(workflow.executeImplementationPhase(f.run, f.phase, new AbortController().signal));
      assert.equal(calls, providerFailure ? 1 : 2);
      assert.match(await readFile(path.join(f.root, "src/a.ts"), "utf8"), /paper/);
      await store.save();
    } finally { await f.dispose(); }
  }
});

test("an explicit justified no-change response records evidence without editing", async () => {
  const f = await fixture();
  try {
    const store = new Store(path.join(f.directory, "data")); await store.load(); store.data.projects = [f.project]; store.data.runs = [f.run];
    const workflow = new Workflow(store);
    workflow.textGenerator = async () => JSON.stringify({ noChangeNeeded: true, reason: "The paper theme already satisfies this phase.", evidence: ["src/a.ts exports the paper theme constant."] });
    await workflow.executeImplementationPhase(f.run, f.phase, new AbortController().signal);
    assert.equal(f.phase.status, "no-change-needed"); assert.equal(f.phase.attempts?.[0].status, "no-change-needed");
    assert.match(await readFile(path.join(f.root, "src/a.ts"), "utf8"), /paper/);
    await store.save();
  } finally { await f.dispose(); }
});

test("an edit that leaves a file unchanged is skipped; a reply where every edit is a no-op reads as nothing to change", async () => {
  const f = await fixture();
  try {
    await writeFile(path.join(f.root, "src/b.ts"), "export const b = 1;\n");
    await git(f.root, ["add", "."]); await git(f.root, ["-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-m", "b"]);
    const phase = { ...f.phase, description: "Update `src/a.ts` and `src/b.ts`" };
    const context = await preparePhasePatch(f.run, f.project, phase);
    const source = await readFile(path.join(f.root, "src/a.ts"), "utf8"), word = source.trim().split(/\s+/)[0];
    // qwen2.5-coder:7b's tiny-slug "update the test" phase: the test already said the right thing, so it "replaced" it with itself.
    await assert.rejects(applyPhasePatch(context, { edits: [change(context, "src/b.ts", "b = 1", "b = 1")] }), (error: unknown) => error instanceof UnchangedPatchError && error.paths.join() === "src/b.ts");
    // Mixed: the real edit lands and the no-op file is left alone.
    const result = await applyPhasePatch(context, { edits: [change(context, "src/b.ts", "b = 1", "b = 1"), change(context, "src/a.ts", word, word + "X")] });
    assert.deepEqual(result.files, ["src/a.ts"]);
    assert.equal(await readFile(path.join(f.root, "src/b.ts"), "utf8"), "export const b = 1;\n");
  } finally { await f.dispose(); }
});

test("a misquoted search text gets one correction that says so; an all-no-op reply is recorded as no change", async () => {
  const f = await fixture();
  try {
    const store = new Store(path.join(f.directory, "data")); await store.load(); store.data.projects = [f.project]; store.data.runs = [f.run];
    const workflow = new Workflow(store); let calls = 0;
    workflow.edit = async () => { throw Error("Forbidden autonomous fallback"); };
    const base = digest("export const theme = 'paper';\r\n// preserve me\r\n");
    workflow.textGenerator = async (_settings, prompt) => {
      if (++calls === 1) return JSON.stringify({ edits: [{ path: "src/a.ts", baseHash: base, changes: [{ search: "papyrus", replace: "glass" }] }] });
      assert.match(prompt, /did not appear exactly once/);
      return JSON.stringify({ edits: [{ path: "src/a.ts", baseHash: base, changes: [{ search: "paper", replace: "glass" }] }] });
    };
    await workflow.executeImplementationPhase(f.run, f.phase, new AbortController().signal);
    assert.equal(calls, 2); assert.equal(f.phase.status, "applied");
    assert.deepEqual(f.phase.attempts?.map(attempt => [attempt.operation, attempt.status]), [["direct", "failed"], ["format-correction", "applied"]]);
  } finally { await f.dispose(); }

  const g = await fixture();
  try {
    const store = new Store(path.join(g.directory, "data")); await store.load(); store.data.projects = [g.project]; store.data.runs = [g.run];
    const workflow = new Workflow(store); let calls = 0;
    workflow.textGenerator = async () => { calls++; return JSON.stringify({ edits: [{ path: "src/a.ts", baseHash: digest("export const theme = 'paper';\r\n// preserve me\r\n"), changes: [{ search: "paper", replace: "paper" }] }] }); };
    await workflow.executeImplementationPhase(g.run, g.phase, new AbortController().signal);
    assert.equal(calls, 1); assert.equal(g.phase.status, "no-change-needed");
    assert.match(g.phase.attempts?.[0].reason || "", /left src\/a.ts unchanged/);
    assert.match(await readFile(path.join(g.root, "src/a.ts"), "utf8"), /paper/);
  } finally { await g.dispose(); }
});

test("a search text that still misses after the correction stops phase 1, but a later phase records no change", async () => {
  for (const number of [1, 3]) {
    const f = await fixture();
    try {
      const store = new Store(path.join(f.directory, "data")); await store.load(); store.data.projects = [f.project]; store.data.runs = [f.run];
      const workflow = new Workflow(store); let calls = 0;
      workflow.edit = async () => { throw Error("Forbidden autonomous fallback"); };
      const base = digest("export const theme = 'paper';\r\n// preserve me\r\n");
      // qwen2.5-coder:7b's shop-cart "fix total" phase: earlier phases already fixed the code, and both replies quoted text that is not there.
      workflow.textGenerator = async () => { calls++; return JSON.stringify({ edits: [{ path: "src/a.ts", baseHash: base, changes: [{ search: "papyrus", replace: "glass" }] }] }); };
      const phase = { ...f.phase, number };
      if (number === 1) await assert.rejects(workflow.executeImplementationPhase(f.run, phase, new AbortController().signal), /must match exactly once/);
      else {
        await workflow.executeImplementationPhase(f.run, phase, new AbortController().signal);
        assert.equal(phase.status, "no-change-needed");
        assert.match(phase.attempts?.at(-1)?.reason || "", /nothing was written/);
      }
      assert.equal(calls, 2);
      assert.match(await readFile(path.join(f.root, "src/a.ts"), "utf8"), /paper/);
    } finally { await f.dispose(); }
  }
});
