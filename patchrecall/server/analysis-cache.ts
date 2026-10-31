import { randomUUID } from "node:crypto";
import { mkdir, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout } from "node:timers/promises";

export async function saveAnalysisCache(file: string, body: string, replace: typeof rename = rename) {
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, body, { mode: 0o600 });
    for (let attempt = 0; ; attempt++) {
      try { await replace(temporary, file); return; }
      catch (error) {
        if (attempt >= 6 || !["EPERM", "EACCES", "EBUSY"].includes((error as NodeJS.ErrnoException).code || "")) throw error;
        await setTimeout(40 * (attempt + 1));
      }
    }
  } finally { await unlink(temporary).catch(() => {}); }
}
