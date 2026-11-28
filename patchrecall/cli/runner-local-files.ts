import { lstat, open, realpath } from "node:fs/promises";
import path from "node:path";
import type { z } from "zod";

export class RunnerPolicyError extends Error {}

/** Require an ordinary file/directory across the entire path, including ancestors. */
export async function localPath(input: string, type: "directory" | "file", allowHardlinks = false) {
  if (!path.isAbsolute(input) || input.startsWith("\\\\") || /[*?%\x00-\x1f]/.test(input)) throw new RunnerPolicyError("A local absolute path is required.");
  const resolved = path.resolve(input), root = path.parse(resolved).root;
  let current = root;
  const pieces = resolved.slice(root.length).split(path.sep).filter(Boolean);
  for (const [index, name] of pieces.entries()) {
    current = path.join(current, name);
    const info = await lstat(current);
    if (info.isSymbolicLink() || (index === pieces.length - 1 && type === "file" ? !info.isFile() || (!allowHardlinks && info.nlink !== 1) : !info.isDirectory())) {
      throw new RunnerPolicyError("Linked or special paths are outside local runner permissions.");
    }
  }
  return realpath(resolved);
}

export async function readLocalRunnerFile(file: string, limit: number) {
  const handle = await open(await localPath(file, "file"), "r");
  try {
    const { size } = await handle.stat();
    if (size > limit) throw new RunnerPolicyError("The local runner file is oversized.");
    const buffer = Buffer.alloc(size + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, null);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== size) throw new RunnerPolicyError("The local runner file changed while being read.");
    return buffer.subarray(0, size);
  } finally { await handle.close(); }
}

export async function readLocalRunnerJson<T>(file: string, schema: z.ZodType<T>, limit: number) {
  return schema.parse(JSON.parse((await readLocalRunnerFile(file, limit)).toString("utf8")));
}
