// `npm run eval:fixtures`: checks the evaluation fixtures and can write the exact repositories an agent would see.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { defaultFixturesDirectory, listFixtureIds, loadFixture, materializeAgentRepo } from "../eval/fixtures";
import { fixtureValidity } from "../eval/score";

export const USAGE = `Usage: npm run eval:fixtures -- [--materialize <dir>]

Checks every fixture in evaluation/fixtures: does its visible test fail on the starting code, and does its hidden test fail on the
starting code. A fixture whose hidden test already passes cannot tell a fix from no fix and is excluded from evaluation runs.
Needs no model.

  --materialize <dir>   Also write each fixture's agent-visible repository to <dir>/<id> (src, visible test, package.json, TASK.md).
                        The hidden test and the old memory text are never written.`;

export async function main(argv: string[], write: (text: string) => void = text => { process.stdout.write(text); }): Promise<number> {
  if (argv[0] === "--help" || argv[0] === "-h") { write(USAGE + "\n"); return 0; }
  let materialize: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--materialize" && argv[i + 1]) materialize = path.resolve(argv[++i]);
    else { write(`Unknown or incomplete option "${argv[i]}".\n\n${USAGE}\n`); return 2; }
  }
  const scratchRoot = await mkdtemp(path.join(tmpdir(), "automatecli-eval-fixtures-"));
  let invalid = 0;
  try {
    for (const id of await listFixtureIds()) {
      const fixture = await loadFixture(id, defaultFixturesDirectory);
      const result = await fixtureValidity(fixture, path.join(scratchRoot, id));
      if (!result.valid) invalid++;
      write(`${result.valid ? "ok     " : "EXCLUDED"} ${id}  visible fails at start: ${result.visibleFailsAtBase ? "yes" : "no "}  hidden fails at start: ${result.hiddenFailsAtBase ? "yes" : "no "}${result.reason ? `  ${result.reason}` : ""}\n`);
      if (materialize) { const made = await materializeAgentRepo(fixture, path.join(materialize, id)); write(`         wrote ${made.files.length} files to ${path.join(materialize, id)} at ${made.baseSha.slice(0, 8)}\n`); }
    }
  } finally { await rm(scratchRoot, { recursive: true, force: true }).catch(() => {}); }
  write(invalid ? `${invalid} fixture(s) excluded.\n` : "All fixtures usable.\n");
  return invalid ? 1 : 0;
}

if (/^eval-fixtures\.(?:ts|js|mjs)$/.test(path.basename(process.argv[1] ?? ""))) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; setTimeout(() => process.exit(code), 3000).unref(); },
    error => { console.error((error as Error).message); process.exit(3); });
}
