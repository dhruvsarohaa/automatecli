import { readFile } from "node:fs/promises";
import { FolderApplyJournal } from "../../server/folder-apply-journal";
const config = JSON.parse(await readFile(process.argv[2], "utf8"));
const journal = new FolderApplyJournal(config.directory, { boundary: async point => {
  if (point !== config.point) return;
  process.send?.({ boundary: point }); await new Promise(() => {});
} });
if (config.request) await journal.recover(config.binding, config.request);
else await journal.apply(config.binding, config.changes.map((item: any) => ({ ...item, bytes: item.bytes === undefined ? undefined : Buffer.from(item.bytes) })));
throw Error("The child did not reach its requested termination boundary.");
