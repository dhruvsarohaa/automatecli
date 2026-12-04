import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PublicationJournal } from "../server/publication-journal";

async function directory(t: any) {
  const root = await mkdtemp(path.join(tmpdir(), "publication-journal-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, "contributions"));
  return root;
}

test("a truncated journal file is preserved and reported as recoverable, not as a raw parser error", async t => {
  const root = await directory(t), file = path.join(root, "contributions", "run-1.operation.json");
  await writeFile(file, '{"version":1,"runId":"run-1","stage":"pre');
  await assert.rejects(new PublicationJournal(root).read("run-1"), (error: Error) => /not valid JSON/.test(error.message) && /preserved/.test(error.message) && !/Unexpected/.test(error.message));
  assert.equal(await readFile(file, "utf8"), '{"version":1,"runId":"run-1","stage":"pre');
});

test("a failed journal write leaves neither a partial file nor a temporary file", async t => {
  const root = await directory(t), journal = new PublicationJournal(root);
  // A non-serializable field makes the write fail after the temporary file exists.
  const operation: any = { runId: "run-2", version: 1, huge: 10n };
  await assert.rejects(journal.write(operation));
  assert.deepEqual(await readdir(path.join(root, "contributions")), []);
});
