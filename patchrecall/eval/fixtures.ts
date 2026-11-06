// Fixtures for the evaluation. The source of truth is evaluation/fixtures/<id>/ at the repository root.
// An agent only ever sees the files that materializeAgentRepo writes. Hidden tests are read by the scorer alone.
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { git } from "../server/process";

export const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const defaultFixturesDirectory = path.join(repositoryRoot, "evaluation", "fixtures");
/** The one command that runs the visible test. CI, the workflow checks and verify all use it. */
export const VISIBLE_TEST = { command: process.execPath, args: ["--test", "test/test.mjs"] } as const;
export const HIDDEN_TEST_PATH = "test/hidden.test.mjs";

/** What the harness knows about a fixture before any agent runs. There is no memory field on purpose. */
export type Fixture = { id: string; title: string; task: string; directory: string };

export async function listFixtureIds(directory = defaultFixturesDirectory): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  return entries.filter(entry => entry.isDirectory() && /^fixture-[A-Za-z0-9._-]+$/.test(entry.name)).map(entry => entry.name).sort();
}

export async function loadFixture(id: string, directory = defaultFixturesDirectory): Promise<Fixture> {
  if (!/^fixture-[A-Za-z0-9._-]+$/.test(id)) throw new Error(`"${id}" is not a fixture id.`);
  const folder = path.join(directory, id);
  const metadata = JSON.parse(await readFile(path.join(folder, "metadata.json"), "utf8")) as Record<string, unknown>;
  // Only these three fields are read. The "memory" field of old metadata files is ignored and never leaves this function.
  const { id: declared, title, task } = metadata;
  if (declared !== id) throw new Error(`${id}/metadata.json declares id "${String(declared)}".`);
  if (typeof title !== "string" || typeof task !== "string" || !task.trim()) throw new Error(`${id}/metadata.json needs a title and a task.`);
  return { id, title, task, directory: folder };
}

async function walk(directory: string, prefix = ""): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) found.push(...await walk(path.join(directory, entry.name), relative));
    else if (entry.isFile()) found.push(relative);
  }
  return found.sort();
}

/** Whole-line "// BUG: ..." comments name the defect, so they are removed from what the agent reads. */
export const stripBugComments = (source: string) => source.replace(/^[ \t]*\/\/[ \t]*BUG\b.*(?:\r?\n|$)/gm, "");

/**
 * The complete set of files an agent may see: src/** (defect comments removed), the visible test, a package.json with
 * only the visible test script, and TASK.md. Nothing is copied by pattern from the rest of the fixture folder.
 */
export async function agentVisibleFiles(fixture: Fixture): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  const source = JSON.parse(await readFile(path.join(fixture.directory, "package.json"), "utf8")) as { name?: string; version?: string; type?: string; scripts?: Record<string, string> };
  files.set("package.json", JSON.stringify({ name: source.name ?? fixture.id, version: source.version ?? "1.0.0", type: source.type ?? "module", scripts: { test: "node --test test/test.mjs" } }, null, 2) + "\n");
  for (const relative of await walk(path.join(fixture.directory, "src"))) files.set(`src/${relative}`, stripBugComments(await readFile(path.join(fixture.directory, "src", relative), "utf8")));
  files.set("test/test.mjs", await readFile(path.join(fixture.directory, "test", "test.mjs"), "utf8"));
  files.set("TASK.md", fixture.task.trim() + "\n");
  for (const [file, text] of files) {
    if (/hidden|metadata|memory/i.test(file)) throw new Error(`Refusing to show ${file} to an agent.`);
    if (file.startsWith("src/") && /\bBUG\b/.test(text)) throw new Error(`${file} still names the defect after comment removal.`);
  }
  return files;
}

/** Writes the agent-visible files to `directory` and commits them. Returns the commit the agent starts from. */
export async function materializeAgentRepo(fixture: Fixture, directory: string): Promise<{ baseSha: string; files: string[] }> {
  const files = await agentVisibleFiles(fixture);
  await mkdir(directory, { recursive: true });
  for (const [relative, text] of files) {
    const target = path.join(directory, ...relative.split("/"));
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, text);
  }
  await git(directory, ["init", "-q", "-b", "main"]);
  await git(directory, ["add", "-A"]);
  await git(directory, ["-c", "user.name=AutomateCLI Evaluation", "-c", "user.email=evaluation@localhost", "-c", "commit.gpgsign=false", "commit", "-q", "-m", `Fixture ${fixture.id}`]);
  return { baseSha: await git(directory, ["rev-parse", "HEAD"]), files: [...files.keys()].sort() };
}

/** Read by the scorer only. */
export const readHiddenTest = (fixture: Fixture) => readFile(path.join(fixture.directory, ...HIDDEN_TEST_PATH.split("/")), "utf8");
/** Read by the scorer only, to look for the text in places an agent could have seen. Never given to an agent. */
export async function readMemoryText(fixture: Fixture): Promise<string> {
  const metadata = JSON.parse(await readFile(path.join(fixture.directory, "metadata.json"), "utf8")) as { memory?: unknown };
  return typeof metadata.memory === "string" ? metadata.memory : "";
}
