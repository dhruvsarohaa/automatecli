import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { saveAnalysisCache } from "../server/analysis-cache";

test("a transient Windows replacement lock retains the old guide until the new file is saved", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "analysis-cache-")), file = path.join(directory, "guide.json");
  try {
    await writeFile(file, '{"version":"old"}'); let calls = 0;
    await saveAnalysisCache(file, '{"version":"new"}', async (temporary, destination) => {
      assert.deepEqual(JSON.parse(await readFile(destination, "utf8")), { version: "old" });
      if (++calls < 3) throw Object.assign(new Error("File is temporarily busy"), { code: "EPERM" });
      await rename(temporary, destination);
    });
    assert.equal(calls, 3); assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { version: "new" });
    assert.deepEqual(await readdir(directory), ["guide.json"]);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("an actual write failure preserves the last valid guide and cleans its owned temporary file", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "analysis-cache-")), file = path.join(directory, "guide.json");
  try {
    await writeFile(file, '{"version":"old"}'); let calls = 0;
    await assert.rejects(saveAnalysisCache(file, '{"version":"new"}', async () => { calls++; throw Object.assign(new Error("Disk failure"), { code: "EIO" }); }), /Disk failure/);
    assert.equal(calls, 1); assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { version: "old" });
    assert.deepEqual(await readdir(directory), ["guide.json"]);
    await assert.rejects(saveAnalysisCache(file, '{"version":"new"}', async () => { throw Object.assign(new Error("Persistent lock"), { code: "EPERM" }); }), /Persistent lock/);
    assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { version: "old" });
  } finally { await rm(directory, { recursive: true, force: true }); }
});
