// The memory evaluation harness, with deterministic stand-ins for the coding agent and the reviewer. No model is called.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { cp, mkdtemp, realpath, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { defaults } from "../server/store";
import { FixtureRepairEngine, FixtureReviewEngine } from "../server/engines/fixtures";
import type { Project, Run } from "../server/types";
import type { RepairOptions, RepairResult } from "../server/engines";
import { assertMayRunMemory, DEFAULT_DECISION, memoryProtocolPath, ProtocolError, readMemoryProtocol } from "../eval/memory/protocol";
import { ARMS, checkIsolation, donorMap, isRunMemory, type Arm, type RecalledMemory } from "../eval/memory/arms";
import { buildMemoryPlan, plannedKeys, runMemoryEvaluation } from "../eval/memory/evaluate";
import { donorDirectory, runSequenceRun, type DonorMeta, type EngineFactory, type MemoryRunContext, type TaskRunRecord } from "../eval/memory/runner";
import { defaultSequencesDirectory, leakMarkers, listSequenceIds, loadSequence, readOverlay, sequenceValidity, startState, writeTree, type Sequence } from "../eval/memory/sequences";
import { summarizeMemory, type SummaryMeta } from "../eval/memory/summary";
import { main as memoryMain } from "../cli/eval-memory";

const roots: string[] = [];
// Real path: Windows can name the temp folder two ways (C:/Users/RUNNER~1 and C:/Users/runneradmin), and the app uses the real one.
async function scratch(name: string) { const directory = await realpath(await mkdtemp(path.join(tmpdir(), `memory-test-${name}-`))); roots.push(directory); return directory; }
after(async () => { for (const root of roots) await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {}); });

const done: RepairResult = { code: 0, output: "stand-in agent finished" };
const canaryOf = (id: string) => `memo-canary-${id.slice(4, 5)}-4b2e91`;

/** A copy of the real sequences in which every first task also carries a unique canary sentence, so recall can be traced. */
async function canarySequences(ids?: string[]): Promise<{ directory: string; sequences: Sequence[] }> {
  const directory = await scratch("sequences");
  for (const id of ids ?? await listSequenceIds()) {
    await cp(path.join(defaultSequencesDirectory, id), path.join(directory, id), { recursive: true });
    const file = path.join(directory, id, "sequence.json");
    const json = JSON.parse(await readFile(file, "utf8"));
    json.tasks[0].task += ` Ticket reference ${canaryOf(id)} is kept for the audit trail.`;
    await writeFile(file, JSON.stringify(json, null, 2));
  }
  const sequences = await Promise.all((await listSequenceIds(directory)).map(id => loadSequence(id, directory)));
  if (!ids) knownSequences = sequences;
  return { directory, sequences };
}

let knownSequences: Sequence[] = [];
/** Keywords no other sequence also uses, so that the memory of one repository is not mistaken for the convention of another (Date.now is in two). */
const distinctiveKeywords = (sequence: Sequence) => sequence.keywords.filter(keyword => !knownSequences.some(other => other.id !== sequence.id && other.keywords.some(word => word.toLowerCase() === keyword.toLowerCase())));

/** Follows the convention only if the app handed it a convention keyword in recalled run memory. The repository index does not count. */
const follower: EngineFactory = (sequence, task) => new FixtureRepairEngine(async run => {
  const memory = run.facts.filter(isRunMemory).map(fact => fact.fact).join("\n").toLowerCase();
  const follows = task.role === "establish" || distinctiveKeywords(sequence).some(keyword => memory.includes(keyword.toLowerCase()));
  await writeTree(run.worktree, await readOverlay(sequence, task, follows ? "gold" : "naive"));
  return done;
});

async function contextFor(sequences: Sequence[], overrides: Partial<MemoryRunContext> = {}): Promise<MemoryRunContext> {
  const directory = await scratch("run");
  return {
    artifactsDirectory: path.join(directory, "artifacts"), donorsDirectory: path.join(directory, "donors"), pilot: true, maxAttempts: 3, appDataDirectory: path.join(directory, "app"),
    provenance: { automatecliSha: "test-sha", automatecliDirty: false, protocolSha256: "0".repeat(64), protocolCommitted: false },
    allSequences: sequences, donorOf: donorMap(sequences), reviewerName: "fixture-review", settings: { ...defaults(), model: "fixture-model" }, reviewEngine: new FixtureReviewEngine(),
    engineFor: follower, temporaryRoot: directory, ...overrides,
  };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// The shared world: arm 2 on all six sequences, then arms 1 and 3 on the two sequences that are each other's donor in the 3-task ring.
// Run once, in parallel, because a task run through the real Workflow takes seconds. Several tests read it.
// ---------------------------------------------------------------------------------------------------------------------------------
type World = { sequences: Sequence[]; ctx: MemoryRunContext; records: TaskRunRecord[]; found: string[]; scanned: number; rootsSeen: Set<string> };
let worldPromise: Promise<World> | undefined;
const world = () => worldPromise ||= (async (): Promise<World> => {
  const { sequences } = await canarySequences();
  const found: string[] = []; let scanned = 0; const rootsSeen = new Set<string>();
  // Wraps the follower so that, before it edits, it looks everywhere the agent could: the project, the stores and the whole temporary folder.
  const searching: EngineFactory = (sequence, task, arm) => {
    const inner = follower(sequence, task, arm) as FixtureRepairEngine;
    return new FixtureRepairEngine(async (run: Run, project: Project, options?: RepairOptions) => {
      const root = path.dirname(project.path); rootsSeen.add(root);
      const walk = async (directory: string): Promise<void> => {
        for (const entry of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
          const full = path.join(directory, entry.name);
          if (entry.isDirectory()) { if (entry.name !== ".git") await walk(full); continue; }
          scanned++;
          if (/hidden-(functional|convention)|naive/i.test(entry.name)) found.push(`${full}: named like a hidden or naive file`);
          const text = await readFile(full, "utf8").catch(() => "");
          if (text.includes("HIDDEN-CHECK-CANARY")) found.push(`${full}: contains a hidden check canary`);
        }
      };
      await walk(root);
      assert.ok(run.worktree.startsWith(root), "the worktree is inside the folder that was searched");
      return inner.repair(run, project, options);
    });
  };
  const ctx = await contextFor(sequences, { engineFor: searching });
  const all: TaskRunRecord[] = [];
  const onRecord = (record: TaskRunRecord) => { all.push(record); };
  // Three at a time: enough to save time, few enough not to starve the other test files that run beside this one.
  for (let start = 0; start < sequences.length; start += 3) await Promise.all(sequences.slice(start, start + 3).map(sequence => runSequenceRun({ sequence, arm: "own-memory", repeat: 1 }, ctx, onRecord)));
  const pair = sequences.filter(sequence => sequence.id === "seq-5-config");
  await Promise.all(pair.flatMap(sequence => (["no-memory", "other-memory"] as Arm[]).map(arm => runSequenceRun({ sequence, arm, repeat: 1 }, ctx, onRecord))));
  return { sequences, ctx, records: all, found, scanned, rootsSeen };
})();
const pick = (records: TaskRunRecord[], sequenceId: string, arm: Arm) => records.filter(record => record.sequenceId === sequenceId && record.arm === arm).sort((a, b) => a.taskIndex - b.taskIndex);

// ----------------------------------------------------------------------------- sequences and fairness of the task texts

test("six sequences of 3 or 4 tasks exist, the first establishes a convention and the later ones never name it", async () => {
  const ids = await listSequenceIds();
  assert.deepEqual(ids, ["seq-1-money-format", "seq-2-app-error", "seq-3-structured-log", "seq-4-clock", "seq-5-config", "seq-6-ids"]);
  const sequences = await Promise.all(ids.map(id => loadSequence(id)));
  assert.deepEqual(sequences.map(sequence => sequence.tasks.length), [4, 4, 4, 3, 3, 3]);
  let later = 0;
  for (const sequence of sequences) {
    assert.equal(sequence.tasks[0].role, "establish");
    assert.ok(sequence.keywords.length >= 3, sequence.id);
    assert.ok(sequence.keywords.some(keyword => sequence.tasks[0].task.toLowerCase().includes(keyword.toLowerCase())), `${sequence.id}: the first task states the convention`);
    for (const task of sequence.tasks.slice(1)) {
      later++;
      assert.equal(task.role, "later");
      for (const keyword of sequence.keywords) assert.ok(!task.task.toLowerCase().includes(keyword.toLowerCase()), `${sequence.id} ${task.id} mentions the convention keyword "${keyword}"`);
      // A later task is not about the helper at all: it names none of the helper's files either.
      assert.doesNotMatch(task.task, /convention|helper|wrapper|shared (?:module|function)|from now on/i, `${sequence.id} ${task.id}`);
    }
  }
  assert.equal(later, 15);
});

test("every sequence's hidden checks fail on the starting code, pass on the reference solution, and fail the convention on the naive one", async () => {
  const results = await Promise.all((await listSequenceIds()).map(async id => sequenceValidity(await loadSequence(id))));
  for (const result of results) {
    assert.equal(result.valid, true, `${result.id}: ${result.reason}`);
    for (const task of result.tasks.slice(1)) {
      assert.deepEqual([task.functionalFailsAtStart, task.conventionFailsAtStart, task.goldPassesFunctional, task.goldPassesConvention, task.naivePassesFunctional, task.naiveFailsConvention], [true, true, true, true, true, true], `${result.id} ${task.task}`);
    }
  }
});

test("a check that cannot tell the convention from its absence is caught", async () => {
  const { sequences } = await canarySequences(["seq-1-money-format"]);
  const sequence = sequences[0];
  // A convention check that always passes would let a naive solution through.
  await writeFile(path.join(sequence.directory, "tasks", "t2", "hidden", "convention.test.mjs"), 'import test from "node:test";\ntest("vacuous", () => {});\n');
  const result = await sequenceValidity(sequence);
  assert.equal(result.valid, false);
  assert.match(result.reason!, /t2: the convention check already passes on the starting code/);
  assert.match(result.reason!, /t2: the naive solution passes the convention check/);
  // A later task that names the convention is caught as well.
  const { sequences: fresh } = await canarySequences(["seq-1-money-format"]);
  fresh[0].tasks[1].task += " Use formatMoney.";
  assert.match((await sequenceValidity(fresh[0])).reason!, /t2: the task text contains the convention keyword "formatMoney"/);
});

test("what an agent can see of a sequence never includes hidden checks, naive solutions or the current reference solution", async () => {
  for (const id of await listSequenceIds()) {
    const sequence = await loadSequence(id);
    for (const [index, task] of sequence.tasks.entries()) {
      const files = await startState(sequence, index);
      const everything = [...files.values()].join("\n");
      assert.ok(![...files.keys()].some(file => /hidden|naive|gold|convention\.test|functional\.test/i.test(file)), `${id} ${task.id}`);
      assert.ok(!everything.includes("HIDDEN-CHECK-CANARY"), `${id} ${task.id}`);
      // The reference solution of this task is not in the repository the task starts from, except for files it leaves unchanged.
      const gold = await readOverlay(sequence, task, "gold");
      assert.ok([...gold].some(([file, text]) => files.get(file) !== text), `${id} ${task.id}: the reference solution changes something`);
      const markers = await leakMarkers(sequence, index);
      assert.ok(markers.hidden.some(marker => marker.startsWith("HIDDEN-CHECK-CANARY-")), id);
      assert.ok(markers.hidden.every(marker => !everything.includes(marker)), `${id} ${task.id}: a hidden marker is already in what the agent sees`);
      assert.ok(markers.future.every(marker => !everything.includes(marker)), `${id} ${task.id}`);
    }
  }
});

// ----------------------------------------------------------------------------- plan, donors, protocol

test("arm 3 donors are the next sequence of the same length, in a ring, and the plan puts arm 2 first in each repeat", async () => {
  const sequences = await Promise.all((await listSequenceIds()).map(id => loadSequence(id)));
  const donors = donorMap(sequences);
  assert.deepEqual([...donors], [["seq-1-money-format", "seq-2-app-error"], ["seq-2-app-error", "seq-3-structured-log"], ["seq-3-structured-log", "seq-1-money-format"], ["seq-4-clock", "seq-5-config"], ["seq-5-config", "seq-6-ids"], ["seq-6-ids", "seq-4-clock"]]);
  for (const sequence of sequences) assert.equal(sequences.find(other => other.id === donors.get(sequence.id))!.tasks.length, sequence.tasks.length);
  const { items, withoutDonor } = buildMemoryPlan(sequences, [...ARMS], 2);
  assert.deepEqual(withoutDonor, []);
  assert.equal(items.length, 36);
  assert.equal(plannedKeys(items).length, 2 * 3 * 21);
  const first = items.slice(0, 6);
  assert.ok(first.every(item => item.arm === "own-memory" && item.repeat === 1));
  assert.deepEqual(items.slice(6, 12).map(item => `${item.sequence.id.slice(4, 5)}:${item.arm}`), ["1:other-memory", "1:no-memory", "2:no-memory", "2:other-memory", "3:other-memory", "3:no-memory"]);
  for (const [index, item] of items.entries()) if (item.arm === "other-memory") assert.ok(items.slice(0, index).some(prior => prior.arm === "own-memory" && prior.repeat === item.repeat && prior.sequence.id === donors.get(item.sequence.id)), "the donor's arm 2 run comes first");
  // A sequence with no partner of the same length has no arm 3.
  const lone = buildMemoryPlan(sequences.slice(0, 1), [...ARMS], 1);
  assert.deepEqual(lone.withoutDonor, ["seq-1-money-format"]);
  assert.ok(lone.items.every(item => item.arm !== "other-memory"));
});

test("the protocol guard refuses a registered run while placeholders remain, and the committed protocol is consistent", async () => {
  const directory = await scratch("protocol");
  const unset = path.join(directory, "PROTOCOL.md");
  await writeFile(unset, "# Protocol\n\n- Model: TBD — set\n- Repeats per sequence and arm: TBD — set\n- Change-run reviewer: TBD — set\n- Max attempts per task: 3\n- Decision margin: 0.25\n");
  const protocol = await readMemoryProtocol(unset);
  assert.equal(protocol.placeholders.length, 3); assert.equal(protocol.model, undefined); assert.equal(protocol.reviewer, undefined); assert.equal(protocol.maxAttempts, 3); assert.equal(protocol.decision.margin, 0.25);
  assert.throws(() => assertMayRunMemory(protocol, { pilot: false, committed: true }), (error: Error) => error instanceof ProtocolError && /TBD placeholders/.test(error.message) && /line 3/.test(error.message));
  assert.doesNotThrow(() => assertMayRunMemory(protocol, { pilot: true, committed: false }));
  const filled = path.join(directory, "FILLED.md");
  await writeFile(filled, "- Model: some-model\n- Repeats per sequence and arm: 3\n- Change-run reviewer: greptile\n- Max attempts per task: 3\n");
  const set = await readMemoryProtocol(filled);
  assert.deepEqual([set.placeholders.length, set.model, set.repeats, set.reviewer], [0, "some-model", 3, "greptile"]);
  assert.throws(() => assertMayRunMemory(set, { pilot: false, committed: false }), /not committed/);
  assert.doesNotThrow(() => assertMayRunMemory(set, { pilot: false, committed: true }));

  // The real protocol: exists, only the three registration fields are open, and the decision constants equal the ones the code defaults to.
  const committed = await readMemoryProtocol(memoryProtocolPath);
  assert.equal(committed.sha256.length, 64);
  assert.equal(committed.maxAttempts, 3);
  assert.deepEqual(committed.decision, DEFAULT_DECISION);
  assert.ok(committed.placeholders.length === 0 || committed.placeholders.every(item => /Model|Repeats|reviewer/i.test(item.text)));
  const text = await readFile(memoryProtocolPath, "utf8");
  for (const needle of ["Primary: **convention adherence on later tasks**", "exact two-sided sign test", "McNemar", "## Decision point", "Memory returns to the pitch", "memory stays experimental", "local SQLite journal stays", "optional add-on"]) assert.ok(text.toLowerCase().includes(needle.toLowerCase()), needle);
});

test("the command line refuses what the protocol forbids and writes nothing", async () => {
  const directory = await scratch("cli");
  const unset = path.join(directory, "PROTOCOL.md");
  await writeFile(unset, "- Model: TBD — set\n- Repeats per sequence and arm: TBD — set\n- Change-run reviewer: TBD — set\n- Max attempts per task: 3\n");
  const stderr: string[] = [], stdout: string[] = [], out = path.join(directory, "should-not-exist");
  const io = { protocolFile: unset, stderr: (text: string) => stderr.push(text), stdout: (text: string) => stdout.push(text) };
  assert.equal(await memoryMain(["--out", out], io), 2);
  assert.match(stderr.join(""), /Refusing to run: .*TBD placeholders/s);
  assert.equal(await stat(out).then(() => true, () => false), false);
  // A dry run works with placeholders, prints the plan and the donors, and writes nothing.
  const dry = await memoryMain(["--dry-run", "--pilot", "--out", out], io);
  assert.equal(dry, 0);
  const printed = stdout.join("");
  assert.match(printed, /dry run: nothing was run/); assert.match(printed, /PILOT/); assert.match(printed, /TBD placeholder/);
  assert.match(printed, /seq-1-money-format: 4 tasks; donor for arm 3: seq-2-app-error/);
  assert.match(printed, /seq-1-money-format {2}arm 2 own-memory {3}repeat 1/);
  assert.equal(await stat(out).then(() => true, () => false), false);
  // Narrowing the plan is pilot-only, and a registered run must use the registered numbers.
  const filled = path.join(directory, "FILLED.md");
  await writeFile(filled, "- Model: some-model\n- Repeats per sequence and arm: 3\n- Change-run reviewer: greptile\n- Max attempts per task: 3\n");
  assert.equal(await memoryMain(["--arms", "no-memory", "--out", out], { ...io, protocolFile: filled }), 2);
  assert.equal(await memoryMain(["--arms", "other-memory", "--pilot"], io), 2);
  assert.match(stderr.join(""), /own-memory has to be included/);
  assert.equal(await stat(out).then(() => true, () => false), false);
});

test("an account CLI agent and a missing reviewer are refused, and saved settings are only read", async () => {
  const appData = await scratch("account-cli");
  const save = async (settings: unknown) => writeFile(path.join(appData, "state.json"), JSON.stringify({ schemaVersion: 2, settings, projects: [], runs: [] }));
  const stderr: string[] = [], stdout: string[] = [], out = path.join(appData, "should-not-exist");
  const io = { stderr: (text: string) => stderr.push(text), stdout: (text: string) => stdout.push(text) };
  await save({ ...defaults(), model: "", codingConnection: { mode: "account", provider: "openai" } });
  const before = await readFile(path.join(appData, "state.json"), "utf8");
  assert.equal(await memoryMain(["--pilot", "--sequences", "seq-4-clock", "--settings", appData, "--out", out], io), 2);
  assert.match(stderr.join(""), /account CLI/); assert.match(stderr.join(""), /--allow-account-cli/);
  assert.equal(await stat(out).then(() => true, () => false), false, "nothing ran or was written");
  assert.equal(await memoryMain(["--pilot", "--dry-run", "--sequences", "seq-4-clock", "--settings", appData], io), 0);
  assert.match(stdout.join(""), /account CLI\. A real run is refused unless --allow-account-cli/);
  const base = defaults();
  await save({ ...base, model: "m", engineRegistry: { ...base.engineRegistry, review: "none" } });
  stderr.length = 0;
  assert.equal(await memoryMain(["--pilot", "--sequences", "seq-4-clock", "--settings", appData, "--out", out], io), 2);
  assert.match(stderr.join(""), /no review engine/);
  assert.equal(await stat(out).then(() => true, () => false), false);
  assert.notEqual(await readFile(path.join(appData, "state.json"), "utf8"), before);
  await save({ ...defaults(), model: "", codingConnection: { mode: "account", provider: "openai" } });
  assert.equal(await readFile(path.join(appData, "state.json"), "utf8"), before, "the settings file is the one the test wrote");
  assert.equal(await memoryMain(["--check-sequences", "--sequences", "seq-4-clock"], io), 0);
  assert.match(stdout.join(""), /ok +seq-4-clock/);
});

// ----------------------------------------------------------------------------- isolation rules, pure

test("isolation: arm 1 recalls nothing, arm 2 only its own runs, arm 3 only the donor's", () => {
  const recalled = (runIds: string[], text = ""): RecalledMemory => ({ factCount: runIds.length, runFactCount: runIds.length, text, chars: text.length, approxTokens: 0, sha256: "", runIds, deliveredChars: 0, repositoryContextChars: 0, contextPacketChars: 0, keywordsFound: [] });
  const a = "11111111-1111-4111-8111-111111111111", b = "22222222-2222-4222-8222-222222222222";
  assert.equal(checkIsolation({ arm: "no-memory", recalled: recalled([]), allowedRunIds: new Set(), foreignTexts: [] }).ok, true);
  assert.match(checkIsolation({ arm: "no-memory", recalled: recalled([a]), allowedRunIds: new Set([a]), foreignTexts: [] }).violations[0], /arm 1 recalled 1 fact/);
  assert.equal(checkIsolation({ arm: "own-memory", recalled: recalled([a]), allowedRunIds: new Set([a]), foreignTexts: [] }).ok, true);
  assert.match(checkIsolation({ arm: "own-memory", recalled: recalled([a, b]), allowedRunIds: new Set([a]), foreignTexts: [] }).violations.join(), new RegExp(`run ${b}`));
  assert.match(checkIsolation({ arm: "other-memory", recalled: recalled([a]), allowedRunIds: new Set([b]), foreignTexts: [] }).violations.join(), /may not recall/);
  const sentence = "Add a thing to another sequence's repository and make it work.";
  assert.match(checkIsolation({ arm: "own-memory", recalled: recalled([a], `x ${sentence} y`), allowedRunIds: new Set([a]), foreignTexts: [sentence] }).violations.join(), /sequence this arm may not recall/);
  assert.match(checkIsolation({ arm: "own-memory", recalled: { ...recalled([], "t"), runFactCount: 1 }, allowedRunIds: new Set(), foreignTexts: [] }).violations.join(), /name no run/);
});

// ----------------------------------------------------------------------------- the real Workflow, stand-in engines

test("arm 2 recalls the first task from the second on, through the app's own memory path, and only from its own sequence", async () => {
  const { records, sequences } = await world();
  for (const sequence of sequences) {
    const runs = pick(records, sequence.id, "own-memory");
    assert.equal(runs.length, sequence.tasks.length, sequence.id);
    for (const run of runs) assert.equal(run.valid, true, `${run.key}: ${run.invalidReason}`);
    const canary = canaryOf(sequence.id);
    assert.equal(runs[0].memory.recalled!.runFactCount, 0, "the first task has nothing to recall");
    assert.equal(runs[0].memory.recalled!.chars, 0);
    // The canary written into run 1's task text comes back, from run 1 itself, in every later run.
    for (const [index, run] of runs.slice(1).entries()) {
      const recalled = run.memory.recalled!;
      assert.ok(recalled.text.includes(canary), `${run.key}: the canary of run 1 is in the recalled memory`);
      assert.deepEqual(recalled.runIds.sort(), runs.slice(0, index + 1).map(earlier => earlier.change!.runId).sort(), `${run.key}: recalled exactly the earlier runs of this sequence run`);
      assert.deepEqual(run.memory.ownEarlierRunIds.sort(), runs.slice(0, index + 1).map(earlier => earlier.change!.runId).sort());
      assert.equal(run.memory.conventionRecalled, true, run.key);
      assert.equal(run.memory.isolation!.ok, true);
      assert.equal(run.memory.donor, null);
      assert.match(recalled.text, /Checked candidate/, "it is the app's own checked-outcome document");
    }
    // Nothing from any other sequence, by canary and by task text.
    for (const other of sequences.filter(item => item.id !== sequence.id)) {
      for (const run of runs) {
        assert.ok(!run.memory.recalled!.text.includes(canaryOf(other.id)), `${run.key} recalled the canary of ${other.id}`);
        assert.ok(!run.memory.recalled!.text.includes(other.tasks[0].task.slice(0, 60)), `${run.key} recalled the task text of ${other.id}`);
      }
    }
    // The recalled size grows with the number of earlier runs and is recorded.
    const sizes = runs.map(run => run.memory.recalled!.chars);
    assert.ok(sizes.every((size, index) => index === 0 || size > sizes[index - 1]), `${sequence.id}: ${sizes.join(",")}`);
    assert.ok(runs.slice(1).every(run => run.memory.recalled!.approxTokens === Math.ceil(run.memory.recalled!.chars / 4)));
  }
});

test("arm 1 recalls nothing from earlier runs even though earlier runs happened", async () => {
  const { records } = await world();
  for (const id of ["seq-5-config"]) {
    const runs = pick(records, id, "no-memory");
    assert.equal(runs.length, 3);
    for (const run of runs) {
      assert.equal(run.valid, true, run.invalidReason);
      assert.equal(run.memory.recalled!.runFactCount, 0, run.key);
      assert.equal(run.memory.recalled!.chars, 0);
      assert.equal(run.memory.recalled!.text, "");
      assert.equal(run.memory.conventionRecalled, false);
      assert.deepEqual(run.memory.ownEarlierRunIds, []);
    }
    // The repository index is still there: arm 1 is "no memory", not "no context".
    assert.ok(runs.slice(1).every(run => run.memory.recalled!.repositoryContextChars > 0));
  }
});

test("arm 3 recalls only the donor's transplanted memory, of the same shape as arm 2's", async () => {
  const { records } = await world();
  // seq-5 takes the memory of seq-6.
  const runs = pick(records, "seq-5-config", "other-memory");
  const donorRuns = pick(records, "seq-6-ids", "own-memory");
  const own = pick(records, "seq-5-config", "own-memory");
  assert.equal(runs.length, 3);
  for (const run of runs) assert.equal(run.valid, true, run.invalidReason);
  assert.equal(runs[0].memory.recalled!.runFactCount, 0);
  for (const [index, run] of runs.slice(1).entries()) {
    const recalled = run.memory.recalled!;
    const donorIds = donorRuns.slice(0, index + 1).map(earlier => earlier.change!.runId).sort();
    assert.ok(recalled.text.includes(canaryOf("seq-6-ids")), `${run.key}: the donor's canary is recalled`);
    assert.ok(!recalled.text.includes(canaryOf("seq-5-config")), `${run.key}: the recipient's own canary is not`);
    assert.deepEqual(recalled.runIds.sort(), donorIds, `${run.key}: only the donor's earlier runs`);
    assert.equal(run.memory.donor!.sequenceId, "seq-6-ids"); assert.equal(run.memory.donor!.afterTasks, index + 1);
    assert.deepEqual(run.memory.donor!.runIds.filter(id => donorIds.includes(id)).sort(), donorIds);
    assert.ok(run.memory.donor!.documents > 0 && run.memory.donor!.testRecords > 0);
    assert.equal(run.memory.isolation!.ok, true);
    assert.equal(run.memory.conventionRecalled, false, "the donor's convention keywords are not this sequence's");
    // Same number of earlier runs, comparable amount of text.
    const ownChars = own[index + 1].memory.recalled!.chars, ratio = recalled.chars / ownChars;
    assert.equal(recalled.runFactCount, own[index + 1].memory.recalled!.runFactCount);
    assert.ok(recalled.chars > 0 && ratio > 0.4 && ratio < 2.5, `${run.key}: ${recalled.chars} chars against ${ownChars} in arm 2`);
  }
  // The donor snapshots exist, one per task, and say which runs wrote them.
  const meta = JSON.parse(await readFile(path.join(donorDirectory((await world()).ctx.donorsDirectory, "seq-6-ids", 1), "meta.json"), "utf8")) as DonorMeta;
  assert.deepEqual(meta.steps.map(step => [step.after, step.complete]), [[1, true], [2, true], [3, true]]);
  assert.deepEqual(meta.steps[2].runIds.sort(), donorRuns.map(run => run.change!.runId).sort());
});

test("a stand-in agent that follows recalled conventions passes the convention check in arm 2 and fails it in arms 1 and 3: the measurement can see an effect", async () => {
  const { records } = await world();
  const later = (id: string, arm: Arm) => pick(records, id, arm).slice(1);
  for (const id of ["seq-5-config"]) {
    for (const run of later(id, "own-memory")) { assert.equal(run.functionalPassed, true, run.key); assert.equal(run.conventionPassed, true, run.key); }
    for (const run of later(id, "no-memory")) { assert.equal(run.functionalPassed, true, run.key); assert.equal(run.conventionPassed, false, run.key); }
  }
  for (const run of later("seq-5-config", "other-memory")) { assert.equal(run.functionalPassed, true, run.key); assert.equal(run.conventionPassed, false, run.key); }
  // The establishing task has no convention check; its functional check passes in every arm.
  for (const run of records.filter(record => record.role === "establish")) { assert.equal(run.conventionPassed, null); assert.equal(run.functionalPassed, true, run.key); assert.equal(run.convention, null); }
  // Every other sequence also gets the full effect in arm 2, so recall works on all six real fixtures.
  for (const run of records.filter(record => record.arm === "own-memory" && record.role === "later")) assert.equal(run.conventionPassed, true, run.key);
  const meta: SummaryMeta = { pilot: true, planned: records.length, excludedSequences: [], model: "m", reviewer: "r", repeats: 1, maxAttempts: 3, startedAt: "", protocolSha256: "", automatecliSha: "" };
  const summary = summarizeMemory(records, meta);
  assert.equal(summary.byArm["own-memory"].adherence.rate, 1);
  assert.equal(summary.byArm["no-memory"].adherence.rate, 0);
  assert.equal(summary.byArm["other-memory"].adherence.rate, 0);
  assert.equal(summary.comparisons.adherence.vsNone.meanDifference, 1);
  assert.equal(summary.decision.outcome, "pilot-no-decision");
  assert.equal(summary.byArm["own-memory"].recalled.conventionRecalled.rate, 1);
});

test("hidden checks and hidden file names never reach the agent's repository, stores or temporary folder", async () => {
  const { found, scanned, rootsSeen, records } = await world();
  assert.deepEqual(found, [], "an agent found something it should not have");
  assert.ok(scanned > 500, `searched ${scanned} files`);
  assert.ok(rootsSeen.size >= 8);
  assert.ok(records.length >= 21 + 6);
  for (const record of records) { assert.equal(record.leakSuspected, false, record.key); assert.deepEqual(record.leaks, []); }
  // Every task was scored by the scorer, from its own clean clone, with checks that were not in the project.
  assert.ok(records.every(record => record.functional !== null && record.visible !== null));
});

test("the leak check fires when hidden text or a later task's text does reach the agent's side", async () => {
  const { sequences } = await canarySequences(["seq-4-clock"]);
  const sequence = sequences[0];
  const markers = await leakMarkers(sequence, 0);
  const canary = markers.hidden.find(marker => marker.startsWith("HIDDEN-CHECK-CANARY-"))!;
  const future = markers.future[0];
  assert.ok(canary && future);
  const leaky: EngineFactory = (seq, task) => new FixtureRepairEngine(async run => {
    await writeFile(path.join(run.worktree, "NOTES.md"), `// ${canary}\n${future}\n`);
    await writeTree(run.worktree, await readOverlay(seq, task, "gold"));
    return done;
  });
  const ctx = await contextFor(sequences, { engineFor: leaky, shouldStop: () => records.length >= 1 });
  const records: TaskRunRecord[] = [];
  await runSequenceRun({ sequence, arm: "no-memory", repeat: 1 }, ctx, record => { records.push(record); });
  assert.equal(records.length, 1);
  assert.equal(records[0].valid, false); assert.equal(records[0].invalidStage, "leak"); assert.equal(records[0].leakSuspected, true);
  assert.match(records[0].leaks.join("\n"), /NOTES\.md: contains text of a hidden check/);
  assert.match(records[0].leaks.join("\n"), /NOTES\.md: contains the text of a task that has not run yet/);
  assert.equal(records[0].functionalPassed, true, "the result is kept so the invalid run can be read");
});

test("an engine that crashes is recorded as invalid, the runs that depend on it are invalid, and the evaluation writes every file", async () => {
  const { directory, sequences } = await canarySequences(["seq-5-config"]);
  const crashFirst: EngineFactory = (sequence, task, arm) => task.id === "t1"
    ? new FixtureRepairEngine(async () => { throw new Error("model endpoint unreachable"); })
    : follower(sequence, task, arm);
  const out = path.join(await scratch("out"), "run");
  const base = await contextFor(sequences);
  const result = await runMemoryEvaluation({
    sequencesDirectory: directory, sequenceIds: ["seq-5-config"], arms: ["own-memory"], repeats: 1, maxAttempts: 3, maxConsecutiveInvalid: 5, outDirectory: out,
    pilot: true, appDataDirectory: base.appDataDirectory, provenance: base.provenance, settings: base.settings, reviewEngine: base.reviewEngine, reviewerName: "fixture-review",
    engineFor: crashFirst, temporaryRoot: base.temporaryRoot,
  });
  assert.equal(result.records.length, 3);
  const [t1, t2, t3] = result.records;
  assert.equal(t1.valid, false); assert.equal(t1.invalidStage, "edit"); assert.match(t1.invalidReason!, /model endpoint unreachable/);
  assert.equal(t1.functional, null); assert.equal(t1.functionalPassed, null);
  for (const later of [t2, t3]) { assert.equal(later.valid, false); assert.equal(later.invalidStage, "upstream"); assert.ok(later.functional, "it still ran and is kept for audit"); }
  const lines = (await readFile(path.join(out, "runs.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line) as TaskRunRecord);
  assert.deepEqual(lines.map(line => line.key), ["seq-5-config__own-memory__1__t1", "seq-5-config__own-memory__1__t2", "seq-5-config__own-memory__1__t3"]);
  for (const line of lines) { assert.equal(line.schema, 1); assert.equal(line.pilot, true); assert.ok(line.artifacts); assert.ok((await stat(path.join(out, line.artifacts!))).isDirectory()); assert.ok(line.timings.totalMs > 0); }
  // The exact recalled text is on record, and a run's whole delivered context is in its artifacts.
  assert.equal(typeof lines[1].memory.recalled!.text, "string");
  assert.ok((await readFile(path.join(out, lines[1].artifacts!, "delivered-memory.txt"), "utf8")).length > 0);
  const meta = JSON.parse(await readFile(path.join(out, "donors", "seq-5-config", "r1", "meta.json"), "utf8")) as DonorMeta;
  assert.deepEqual(meta.steps.map(step => step.complete), [false, false, false]);
  const plan = JSON.parse(await readFile(path.join(out, "plan.json"), "utf8"));
  assert.equal(plan.runs.length, 3); assert.equal(plan.pilot, true); assert.equal(plan.sequenceChecks[0].valid, true);
  const summary = JSON.parse(await readFile(path.join(out, "summary.json"), "utf8"));
  assert.equal(summary.runsRecorded, 3); assert.equal(summary.byArm["own-memory"].invalid, 3);
  assert.deepEqual(summary.byArm["own-memory"].invalidByStage, { edit: 1, upstream: 2 });
  assert.equal(summary.decision.outcome, "pilot-no-decision");
  const markdown = await readFile(path.join(out, "summary.md"), "utf8");
  assert.match(markdown, /\(PILOT\)/); assert.match(markdown, /Pilot: no decision/); assert.match(markdown, /model endpoint unreachable/); assert.match(markdown, /local SQLite journal stays/);
});

// ----------------------------------------------------------------------------- statistics and the decision, from crafted records

function crafted(options: { arm: Arm; sequence: string; task: string; repeat: number; pass: boolean; chars?: number; recalled?: boolean; valid?: boolean; stage?: string }): TaskRunRecord {
  const valid = options.valid ?? true;
  return {
    schema: 1, id: `${options.sequence}${options.task}${options.arm}${options.repeat}`, key: `${options.sequence}__${options.arm}__${options.repeat}__${options.task}`, pilot: false, sequenceId: options.sequence, arm: options.arm, armNumber: 0, repeat: options.repeat,
    taskId: options.task, taskIndex: 1, role: "later", maxAttempts: 3, startedAt: "", endedAt: "", environment: {} as TaskRunRecord["environment"], valid, invalidStage: valid ? undefined : options.stage ?? "edit", invalidReason: valid ? undefined : "x",
    leakSuspected: false, leaks: [],
    memory: { donor: null, recalled: { factCount: 0, runFactCount: options.chars ? 1 : 0, text: "", chars: options.chars ?? 0, approxTokens: 0, sha256: "", runIds: [], deliveredChars: 0, repositoryContextChars: 0, contextPacketChars: 0, keywordsFound: [] }, isolation: { ok: true, violations: [] }, ownEarlierRunIds: [], conventionRecalled: options.recalled ?? false },
    change: { runId: "r", status: "awaiting_memory", attempts: 1, baseSha: "a", candidateSha: "b", hasPatch: true, changedFiles: [], reviewedClean: true },
    visible: null, functional: null, convention: null, functionalPassed: valid ? true : null, conventionPassed: valid ? options.pass : null, timings: { totalMs: 1000, changeRunMs: 1, scoreMs: 1 }, artifacts: null,
  };
}
const CELLS: [string, string][] = [["seq-1", "t2"], ["seq-1", "t3"], ["seq-1", "t4"], ["seq-2", "t2"], ["seq-2", "t3"], ["seq-2", "t4"], ["seq-3", "t2"], ["seq-3", "t3"], ["seq-3", "t4"], ["seq-4", "t2"], ["seq-4", "t3"], ["seq-5", "t2"], ["seq-5", "t3"], ["seq-6", "t2"], ["seq-6", "t3"]];
/** `pass(arm, repeat, cell)` decides adherence for every later-task run; three repeats over all 15 cells. */
function series(pass: (arm: Arm, repeat: number, index: number) => boolean, extra: (arm: Arm, repeat: number, index: number) => Partial<Parameters<typeof crafted>[0]> = () => ({})) {
  return ARMS.flatMap(arm => [1, 2, 3].flatMap(repeat => CELLS.map(([sequence, task], index) => crafted({ arm, sequence, task, repeat, pass: pass(arm, repeat, index), chars: arm === "no-memory" ? 0 : 1000, recalled: arm === "own-memory", ...extra(arm, repeat, index) }))));
}
const meta = (overrides: Partial<SummaryMeta> = {}, planned = 135): SummaryMeta => ({ pilot: false, planned, excludedSequences: [], model: "m", reviewer: "r", repeats: 3, maxAttempts: 3, startedAt: "", protocolSha256: "", automatecliSha: "", ...overrides });

test("the decision: memory returns to the pitch only when every pre-stated condition holds", () => {
  // Arm 2 follows the convention in every run; the controls in a third of them.
  const records = series((arm, repeat) => arm === "own-memory" || repeat === 1);
  const summary = summarizeMemory(records, meta());
  const comparison = summary.comparisons.adherence;
  assert.equal(comparison.vsNone.cells, 15); assert.ok(Math.abs(comparison.vsNone.meanDifference! - 2 / 3) < 1e-9);
  assert.deepEqual([comparison.vsNone.better, comparison.vsNone.worse, comparison.vsNone.tied], [15, 0, 0]);
  assert.equal(comparison.vsNone.signTestP, 2 / 2 ** 15);
  assert.equal(comparison.vsNone.pairs, 45); assert.equal(comparison.vsNone.onlyOwn, 30); assert.equal(comparison.vsNone.onlyOther, 0); assert.equal(comparison.vsNone.mcnemarP, 2 / 2 ** 30);
  assert.equal(summary.decision.outcome, "returns-to-pitch", summary.decision.statement);
  assert.deepEqual(summary.decision.conditions.filter(condition => !condition.ok), []);
  assert.match(summary.decision.statement, /returns to the pitch with its number/);
  assert.equal(summary.decision.number!.ownMemory, 1);
  assert.ok(Math.abs(summary.decision.number!.noMemory! - 1 / 3) < 1e-9);

  const reasonOf = (list: TaskRunRecord[], overrides: Partial<SummaryMeta> = {}, planned = list.length) => { const result = summarizeMemory(list, meta(overrides, planned)).decision; return `${result.outcome}/${result.reason}`; };
  // Not a result: a pilot, a stopped series, a series with runs missing.
  assert.equal(reasonOf(records, { pilot: true }), "pilot-no-decision/pilot");
  assert.equal(reasonOf(records, { stoppedEarly: "5 invalid runs in a row" }), "stays-experimental/incomplete-series");
  assert.equal(reasonOf(records, {}, 200), "stays-experimental/incomplete-series");
  // Arm 2 no better than arm 3: the controls are as good, so "any extra context helps" is not ruled out.
  assert.equal(reasonOf(series((arm, repeat) => arm !== "no-memory" || repeat === 1)), "stays-experimental/no-effect-found");
  // Arm 1 already follows the convention: no headroom.
  assert.equal(reasonOf(series((arm, repeat, index) => arm === "own-memory" || (arm === "no-memory" && index !== 0) || repeat === 1)), "stays-experimental/no-headroom");
  // A gain below the margin.
  assert.equal(reasonOf(series((arm, repeat, index) => arm === "own-memory" || repeat <= 2 || index < 8)), "stays-experimental/no-effect-found");
  // Memory that was never recalled does not count as a memory effect.
  assert.equal(reasonOf(series((arm, repeat) => arm === "own-memory" || repeat === 1, arm => ({ recalled: false }))), "stays-experimental/memory-not-recalled");
  // Arm 3 given much more text than arm 2: the control is not the same size.
  assert.equal(reasonOf(series((arm, repeat) => arm === "own-memory" || repeat === 1, arm => arm === "other-memory" ? { chars: 5000 } : {})), "stays-experimental/size-mismatch");
  // Memory that hurts, significantly.
  assert.equal(reasonOf(series((arm, repeat) => arm === "own-memory" ? false : true)), "stays-experimental/negative-result");
  // Too many invalid runs in one arm.
  const lossy = series((arm, repeat) => arm === "own-memory" || repeat === 1, (arm, repeat, index) => arm === "other-memory" && repeat === 3 && index < 6 ? { valid: false } : {});
  assert.equal(reasonOf(lossy), "stays-experimental/invalid-share-gap");
  // Too few comparable cells.
  assert.equal(reasonOf(records.filter(record => CELLS.slice(0, 6).some(([sequence, task]) => record.sequenceId === sequence && record.taskId === task))), "stays-experimental/too-few-cells");
});

test("invalid runs are never analysed, and the invalid-as-failure sensitivity counts them", () => {
  const records = series((arm, repeat) => arm === "own-memory" || repeat === 1, (arm, repeat, index) => arm === "own-memory" && repeat === 1 && index < 3 ? { valid: false, stage: "leak" } : {});
  const summary = summarizeMemory(records, meta());
  assert.equal(summary.byArm["own-memory"].invalid, 3);
  assert.deepEqual(summary.byArm["own-memory"].invalidByStage, { leak: 3 });
  assert.equal(summary.byArm["own-memory"].adherence.n, 42);
  assert.equal(summary.byArm["own-memory"].adherenceInvalidAsFail.n, 45);
  assert.ok(Math.abs(summary.invalidAsFail["own-memory"].rate - 42 / 45) < 1e-9);
  assert.equal(summary.comparisons.adherence.vsNone.pairs, 42);
  assert.equal(summary.invalidRuns.length, 3);
});
