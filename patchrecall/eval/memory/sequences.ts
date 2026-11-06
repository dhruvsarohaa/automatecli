// Task sequences for the memory evaluation. The source of truth is evaluation/memory/sequences/<id>/ at the repository root.
// An agent only ever sees `repo/` plus the accepted results of earlier tasks. Hidden checks, naive solutions and the
// accepted result of the task being run are read by the harness alone, and the hidden checks only by the scorer.
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { git } from "../../server/process";
import { repositoryRoot, VISIBLE_TEST } from "../fixtures";
import { runNodeTest } from "../score";

export const defaultSequencesDirectory = path.join(repositoryRoot, "evaluation", "memory", "sequences");
/** Where the scorer puts a hidden check inside a fresh clone of the candidate. */
export const HIDDEN_CHECK_PATHS = { functional: "test/hidden-functional.test.mjs", convention: "test/hidden-convention.test.mjs" } as const;

export type SequenceTask = { id: string; title: string; role: "establish" | "later"; task: string };
/** What the harness knows about a sequence before any agent runs. There is no memory text in it, only task texts. */
export type Sequence = { id: string; title: string; convention: string; keywords: string[]; tasks: SequenceTask[]; directory: string };

export async function listSequenceIds(directory = defaultSequencesDirectory): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  return entries.filter(entry => entry.isDirectory() && /^seq-[A-Za-z0-9._-]+$/.test(entry.name)).map(entry => entry.name).sort();
}

const exists = (file: string) => readFile(file).then(() => true, () => false);

export async function loadSequence(id: string, directory = defaultSequencesDirectory): Promise<Sequence> {
  if (!/^seq-[A-Za-z0-9._-]+$/.test(id)) throw new Error(`"${id}" is not a sequence id.`);
  const folder = path.join(directory, id);
  const raw = JSON.parse(await readFile(path.join(folder, "sequence.json"), "utf8")) as Partial<Sequence>;
  if (raw.id !== id) throw new Error(`${id}/sequence.json declares id "${String(raw.id)}".`);
  const { title, convention, keywords, tasks } = raw;
  if (typeof title !== "string" || typeof convention !== "string") throw new Error(`${id}/sequence.json needs a title and a convention.`);
  if (!Array.isArray(keywords) || !keywords.length || keywords.some(word => typeof word !== "string" || !word.trim())) throw new Error(`${id}/sequence.json needs convention keywords.`);
  if (!Array.isArray(tasks) || tasks.length < 3 || tasks.length > 4) throw new Error(`${id} needs 3 or 4 tasks.`);
  tasks.forEach((task, index) => {
    if (!/^t\d$/.test(task.id) || task.id !== `t${index + 1}`) throw new Error(`${id}: task ${index + 1} must have the id t${index + 1}.`);
    if (task.role !== (index === 0 ? "establish" : "later")) throw new Error(`${id}: ${task.id} must have the role ${index === 0 ? "establish" : "later"}.`);
    if (typeof task.task !== "string" || !task.task.trim() || typeof task.title !== "string") throw new Error(`${id}: ${task.id} needs a title and a task text.`);
  });
  return { id, title, convention, keywords: keywords as string[], tasks: tasks as SequenceTask[], directory: folder };
}

async function walk(directory: string, prefix = ""): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) found.push(...await walk(path.join(directory, entry.name), relative));
    else if (entry.isFile()) found.push(relative);
  }
  return found.sort();
}

async function readTree(directory: string): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for (const relative of await walk(directory)) files.set(relative, await readFile(path.join(directory, ...relative.split("/")), "utf8"));
  return files;
}

export async function writeTree(directory: string, files: Map<string, string>): Promise<void> {
  for (const [relative, text] of files) {
    const target = path.join(directory, ...relative.split("/"));
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, text);
  }
}

export const taskDirectory = (sequence: Sequence, task: SequenceTask) => path.join(sequence.directory, "tasks", task.id);

/** The reference solution (gold) or the functionally correct but convention-ignoring one (naive) for a task: files that replace or add to the repository. */
export const readOverlay = (sequence: Sequence, task: SequenceTask, kind: "gold" | "naive") => readTree(path.join(taskDirectory(sequence, task), kind));

/** The repository a task starts from: the initial files plus the accepted result of every earlier task. */
export async function startState(sequence: Sequence, index: number): Promise<Map<string, string>> {
  const files = await readTree(path.join(sequence.directory, "repo"));
  for (const task of sequence.tasks.slice(0, index)) for (const [file, text] of await readOverlay(sequence, task, "gold")) files.set(file, text);
  assertAgentSafe(files);
  return files;
}

export async function readHiddenChecks(sequence: Sequence, task: SequenceTask): Promise<{ functional: string; convention?: string }> {
  const folder = path.join(taskDirectory(sequence, task), "hidden");
  const functional = await readFile(path.join(folder, "functional.test.mjs"), "utf8");
  const conventionFile = path.join(folder, "convention.test.mjs");
  return { functional, convention: await exists(conventionFile) ? await readFile(conventionFile, "utf8") : undefined };
}

/** Nothing named like a hidden, naive or reference file may be in what an agent sees. */
export function assertAgentSafe(files: Map<string, string>): void {
  for (const [file, text] of files) {
    if (/hidden|naive|gold|convention\.test|functional\.test/i.test(file)) throw new Error(`Refusing to show ${file} to an agent.`);
    if (/HIDDEN-CHECK-CANARY/.test(text)) throw new Error(`${file} holds the text of a hidden check.`);
  }
}

const identity = ["-c", "user.name=AutomateCLI Evaluation", "-c", "user.email=evaluation@localhost", "-c", "commit.gpgsign=false"];

/** Writes the sequence's initial repository to `directory`, commits it on main and returns the commit. */
export async function materializeSequenceRepo(sequence: Sequence, directory: string): Promise<{ baseSha: string; files: string[] }> {
  const files = await startState(sequence, 0);
  await mkdir(directory, { recursive: true });
  await writeTree(directory, files);
  await git(directory, ["init", "-q", "-b", "main"]);
  await git(directory, ["add", "-A"]);
  await git(directory, [...identity, "commit", "-q", "-m", `Sequence ${sequence.id}`]);
  return { baseSha: await git(directory, ["rev-parse", "HEAD"]), files: [...files.keys()].sort() };
}

/** Commits the accepted result of task `index` on main, as if the person had merged it. Whatever the agent produced is not used. */
export async function acceptTask(sequence: Sequence, index: number, directory: string): Promise<string> {
  const task = sequence.tasks[index];
  await writeTree(directory, await readOverlay(sequence, task, "gold"));
  await git(directory, ["add", "-A"]);
  await git(directory, [...identity, "commit", "-q", "-m", `Accepted: ${task.id} ${task.title}`]);
  return git(directory, ["rev-parse", "HEAD"]);
}

/** Text and files that must never appear in an agent's inputs or outputs before scoring. */
export async function leakMarkers(sequence: Sequence, index: number): Promise<{ hidden: string[]; future: string[] }> {
  const visible = [...(await startState(sequence, index)).values(), sequence.tasks[index].task].join("\n");
  const hidden: string[] = [];
  for (const task of sequence.tasks) {
    const checks = await readHiddenChecks(sequence, task);
    for (const text of [checks.functional, checks.convention ?? ""]) {
      for (const line of text.split(/\r?\n/).map(item => item.trim())) {
        if (/HIDDEN-CHECK-CANARY-[A-Z0-9-]+/.test(line)) hidden.push(line.match(/HIDDEN-CHECK-CANARY-[A-Z0-9-]+/)![0]);
        else if (line.length >= 60 && !visible.includes(line)) hidden.push(line);
      }
    }
  }
  // The text of tasks that come later must not be in this run's store, repository or memory.
  const future = sequence.tasks.slice(index + 1).flatMap(task => task.task.split(/(?<=[.!?])\s+/).map(sentence => sentence.trim()).filter(sentence => sentence.length >= 30 && !visible.includes(sentence)));
  return { hidden: [...new Set(hidden)], future: [...new Set(future)] };
}

export type TaskValidity = { task: string; functionalFailsAtStart: boolean; conventionFailsAtStart: boolean | null; goldKeepsVisibleTests: boolean; goldPassesFunctional: boolean; goldPassesConvention: boolean | null; naivePassesFunctional: boolean | null; naiveFailsConvention: boolean | null };
export type SequenceValidity = { id: string; valid: boolean; reason?: string; tasks: TaskValidity[] };

/**
 * A sequence can tell a convention from its absence only if, from every task's starting state: the functional check fails
 * on the unmodified code; the reference solution keeps the visible tests green and passes both checks; and the naive solution
 * passes the functional check and fails the convention check. A check that does not behave like this cannot measure anything.
 */
export async function sequenceValidity(sequence: Sequence, scratchRoot?: string): Promise<SequenceValidity> {
  const root = scratchRoot ?? await mkdtemp(path.join(tmpdir(), "automatecli-memory-validity-"));
  try {
    const tasks: TaskValidity[] = [];
    for (const [index, task] of sequence.tasks.entries()) {
      const checks = await readHiddenChecks(sequence, task);
      const prepare = async (name: string, overlay?: "gold" | "naive") => {
        const directory = path.join(root, sequence.id, task.id, name);
        await rm(directory, { recursive: true, force: true });
        const files = await startState(sequence, index);
        if (overlay) for (const [file, text] of await readOverlay(sequence, task, overlay)) files.set(file, text);
        files.set(HIDDEN_CHECK_PATHS.functional, checks.functional);
        if (checks.convention) files.set(HIDDEN_CHECK_PATHS.convention, checks.convention);
        await writeTree(directory, files);
        return directory;
      };
      const run = (directory: string, file: string) => runNodeTest(directory, ["--test", file]);
      const [start, gold, naive] = await Promise.all([prepare("start"), prepare("gold", "gold"), checks.convention ? prepare("naive", "naive") : Promise.resolve(undefined)]);
      const [startFunctional, startConvention, goldVisible, goldFunctional, goldConvention, naiveFunctional, naiveConvention] = await Promise.all([
        run(start, HIDDEN_CHECK_PATHS.functional),
        checks.convention ? run(start, HIDDEN_CHECK_PATHS.convention) : Promise.resolve(undefined),
        runNodeTest(gold, VISIBLE_TEST.args),
        run(gold, HIDDEN_CHECK_PATHS.functional),
        checks.convention ? run(gold, HIDDEN_CHECK_PATHS.convention) : Promise.resolve(undefined),
        naive ? run(naive, HIDDEN_CHECK_PATHS.functional) : Promise.resolve(undefined),
        naive ? run(naive, HIDDEN_CHECK_PATHS.convention) : Promise.resolve(undefined),
      ]);
      tasks.push({
        task: task.id, functionalFailsAtStart: !startFunctional.passed, conventionFailsAtStart: startConvention ? !startConvention.passed : null,
        goldKeepsVisibleTests: goldVisible.passed, goldPassesFunctional: goldFunctional.passed, goldPassesConvention: goldConvention ? goldConvention.passed : null,
        naivePassesFunctional: naiveFunctional ? naiveFunctional.passed : null, naiveFailsConvention: naiveConvention ? !naiveConvention.passed : null,
      });
    }
    const problems = tasks.flatMap(item => [
      !item.functionalFailsAtStart && `${item.task}: the functional check already passes on the starting code`,
      item.conventionFailsAtStart === false && `${item.task}: the convention check already passes on the starting code`,
      !item.goldKeepsVisibleTests && `${item.task}: the reference solution breaks the visible tests`,
      !item.goldPassesFunctional && `${item.task}: the reference solution fails the functional check`,
      item.goldPassesConvention === false && `${item.task}: the reference solution fails the convention check`,
      item.naivePassesFunctional === false && `${item.task}: the naive solution fails the functional check`,
      item.naiveFailsConvention === false && `${item.task}: the naive solution passes the convention check`,
    ]).filter(Boolean) as string[];
    // Later tasks must not say what the convention is.
    for (const task of sequence.tasks.slice(1)) for (const keyword of sequence.keywords) if (task.task.toLowerCase().includes(keyword.toLowerCase())) problems.push(`${task.id}: the task text contains the convention keyword "${keyword}"`);
    return { id: sequence.id, valid: !problems.length, reason: problems.length ? problems.join("; ") : undefined, tasks };
  } finally { if (!scratchRoot) await rm(root, { recursive: true, force: true }).catch(() => {}); }
}

