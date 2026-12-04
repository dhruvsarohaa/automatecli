import { chmod, mkdir, open, readFile, unlink } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { renameWithRetry } from "./store-lock";

export const credentialNames = ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GOOGLE_API_KEY", "GEMINI_API_KEY", "OPENROUTER_API_KEY", "GREPTILE_API_KEY", "GITHUB_TOKEN", "NEO4J_URI", "NEO4J_USER", "NEO4J_PASSWORD", "NEO4J_DATABASE"] as const;
export type CredentialName = typeof credentialNames[number];
let stored: Partial<Record<CredentialName, string>> = {};
let writes: Promise<unknown> = Promise.resolve();

/** A value with a control character cannot be an environment variable (a NUL makes every later spawn fail) or a header. */
export const credentialValueProblem = (value: string) => /[\x00-\x1f\x7f]/.test(value) ? "Enter a single-line credential without control characters." : undefined;

export function credentialValue(name: CredentialName): string | undefined {
  return stored[name] || process.env[name];
}
export function localCredential(name: CredentialName): string | undefined { return stored[name]; }
export function credentialPresence() {
  return credentialNames.map(name => ({ name, present: Boolean(credentialValue(name)), source: stored[name] ? "local" : process.env[name] ? "environment" : "missing" }));
}
export function redactCredentials(text: string) {
  let clean = text;
  for (const value of Object.values(stored)) if (value && value.length >= 4) clean = clean.split(value).join("[redacted]");
  return clean;
}
export async function loadCredentials(directory: string) {
  const file = path.join(directory, "credentials.json");
  try {
    const parsed = JSON.parse(await readFile(file, "utf8"));
    stored = Object.fromEntries(credentialNames.filter(name => typeof parsed[name] === "string" && parsed[name]).map(name => [name, parsed[name]]));
    // A file restored from a backup or copied between machines can arrive readable by other users.
    if (process.platform !== "win32") await chmod(file, 0o600).catch(() => {});
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error("Local credentials could not be read. Restore credentials.json or configure credentials again.");
    stored = {};
  }
}
export function saveCredential(directory: string, name: CredentialName, value: string) {
  const task = writes.catch(() => {}).then(async () => {
    const problem = credentialValueProblem(value);
    if (problem) throw new Error(problem);
    const next = { ...stored };
    if (value) next[name] = value; else delete next[name];
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const file = path.join(directory, "credentials.json");
    // An exclusive, unpredictable temporary name: a fixed ".tmp" path can be pre-created as a symlink or with looser permissions.
    const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
    const handle = await open(temporary, "wx", 0o600);
    try {
      try { await handle.writeFile(JSON.stringify(next)); await handle.sync(); } finally { await handle.close(); }
      await renameWithRetry(temporary, file);
    } catch (error) { await unlink(temporary).catch(() => {}); throw error; }
    stored = next;
    return credentialPresence();
  });
  writes = task;
  return task;
}
