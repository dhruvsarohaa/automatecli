import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, lstat, open, readdir, realpath, unlink } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { WorkspaceDeletionRecord } from "./types";

export const deletionRecord = z.strictObject({
  workspaceId: z.uuid(), tenantId: z.uuid(), requestedBy: z.uuid(), requestedAt: z.iso.datetime(),
});
export const deletionManifest = z.strictObject({ schemaVersion: z.literal(1), records: z.array(deletionRecord) });

export class DeletionJournal {
  constructor(private readonly directory: string) {
    if (!path.isAbsolute(directory)) throw Error("The deletion journal requires an absolute private directory.");
  }

  private async root() {
    const declared = path.resolve(this.directory);
    const canonical = await realpath(declared);
    const info = await lstat(declared);
    const samePath = process.platform === "win32" ? declared.toLowerCase() === canonical.toLowerCase() : declared === canonical;
    if (!samePath || !info.isDirectory() || info.isSymbolicLink() || process.platform !== "win32" && (info.mode & 0o077) !== 0) {
      throw Error("The deletion journal requires an operator-owned private directory.");
    }
    return canonical;
  }

  private async read(root: string, workspaceId: string) {
    const filename = path.join(root, `${workspaceId}.json`);
    let info;
    try { info = await lstat(filename); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; }
    if (!info.isFile() || info.isSymbolicLink() || info.size > 4096 || process.platform !== "win32" && (info.mode & 0o077) !== 0) {
      throw Error("The deletion journal contains an invalid receipt file.");
    }
    const handle = await open(filename, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    try {
      const opened = await handle.stat();
      if (opened.dev !== info.dev || opened.ino !== info.ino || opened.size !== info.size) throw Error("The deletion receipt identity changed.");
      const bytes = Buffer.alloc(4097);
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
      if (bytesRead !== info.size) throw Error("The deletion receipt length changed.");
      const receipt = deletionRecord.parse(JSON.parse(bytes.subarray(0, bytesRead).toString("utf8")));
      if (receipt.workspaceId !== workspaceId) throw Error("The deletion receipt has a different workspace identity.");
      return receipt;
    } finally { await handle.close(); }
  }

  async entries(): Promise<WorkspaceDeletionRecord[]> {
    const root = await this.root();
    const receipts: WorkspaceDeletionRecord[] = [];
    for (const filename of (await readdir(root)).sort()) {
      if (/^\.pending-[a-f0-9-]{36}$/.test(filename)) continue;
      const id = filename.slice(0, -5);
      if (!filename.endsWith(".json") || !z.uuid().safeParse(id).success) throw Error("Unexpected file in the deletion journal.");
      const receipt = await this.read(root, id);
      if (!receipt) throw Error("A deletion receipt disappeared during verification.");
      receipts.push(receipt);
    }
    return receipts;
  }

  async record(receiptValue: WorkspaceDeletionRecord) {
    const receipt = deletionRecord.parse(receiptValue);
    const root = await this.root();
    const filename = path.join(root, `${receipt.workspaceId}.json`);
    const contents = JSON.stringify(receipt);
    if (!await this.read(root, receipt.workspaceId)) {
      const staged = path.join(root, `.pending-${randomUUID()}`);
      const handle = await open(staged, "wx", 0o600);
      try {
        try { await handle.writeFile(contents + "\n"); await handle.sync(); }
        finally { await handle.close(); }
        try { await link(staged, filename); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
      } finally { await unlink(staged); }
    }
    if (JSON.stringify(await this.read(root, receipt.workspaceId)) !== contents) throw Error("The deletion journal has a conflicting receipt.");
    if (process.platform !== "win32") {
      const handle = await open(root, "r");
      try { await handle.sync(); } finally { await handle.close(); }
    }
  }
}
