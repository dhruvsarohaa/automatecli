import { writeFile } from "node:fs/promises";
import { LocalPrivateArtifactProvider } from "../../server/hosted/artifacts/provider";
const { ARTIFACT_TEST_ROOT: root, ARTIFACT_TEST_MARKER: marker, ARTIFACT_TEST_KEY: key, ARTIFACT_TEST_HASH: sha256, ARTIFACT_TEST_TEXT: text, ARTIFACT_TEST_STAGE: stage } = process.env;
if (!root || !marker || !key || !sha256 || text === undefined) throw Error("Disposable artifact publication configuration is required.");
const bytes = Buffer.from(text);
if (stage) setInterval(() => {}, 1000);
await new LocalPrivateArtifactProvider(root).put(key, (async function* () { yield bytes; if (stage) { await writeFile(marker, JSON.stringify({ pid: process.pid, objectKey: key }), { flag: "wx" }); await new Promise(() => {}); } })(), { sha256, bytes: bytes.length });
await writeFile(marker, JSON.stringify({ pid: process.pid, objectKey: key }), { flag: "wx" });
setInterval(() => {}, 1000);
