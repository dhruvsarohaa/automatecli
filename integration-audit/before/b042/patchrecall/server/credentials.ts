import { mkdir, open, readFile, rename } from "node:fs/promises";
import path from "node:path";

export const credentialNames = ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GOOGLE_API_KEY", "GEMINI_API_KEY", "OPENROUTER_API_KEY", "GREPTILE_API_KEY", "GITHUB_TOKEN", "NEO4J_URI", "NEO4J_USER", "NEO4J_PASSWORD", "NEO4J_DATABASE"] as const;
export type CredentialName = typeof credentialNames[number];
let stored: Partial<Record<CredentialName, string>> = {};
let writes: Promise<unknown> = Promise.resolve();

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
  try {
    const parsed = JSON.parse(await readFile(path.join(directory, "credentials.json"), "utf8"));
    stored = Object.fromEntries(credentialNames.filter(name => typeof parsed[name] === "string" && parsed[name]).map(name => [name, parsed[name]]));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error("Local credentials could not be read. Restore credentials.json or configure credentials again.");
    stored = {};
  }
}
export function saveCredential(directory: string, name: CredentialName, value: string) {
  const task = writes.catch(() => {}).then(async () => {
    const next = { ...stored };
    if (value) next[name] = value; else delete next[name];
    await mkdir(directory, { recursive: true });
    const file = path.join(directory, "credentials.json");
    const temporary = file + ".tmp";
    const handle = await open(temporary, "w", 0o600);
    try { await handle.writeFile(JSON.stringify(next)); await handle.sync(); } finally { await handle.close(); }
    await rename(temporary, file);
    stored = next;
    return credentialPresence();
  });
  writes = task;
  return task;
}
