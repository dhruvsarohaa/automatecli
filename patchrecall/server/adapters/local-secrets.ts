import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import path from "node:path";
import { credentialNames } from "../credentials";
import type { SecretResolver } from "../ports";

export type LocalSecretFallback = boolean | ((reference: string) => string | undefined | Promise<string | undefined>);
// Aider's authenticated Ollama route historically accepts this environment-only key.
// It is not a managed credentials.json/API field and does not broaden other env access.
const localEnvironmentReferences = new Set<string>([...credentialNames, "OLLAMA_API_KEY"]);
/** Values and directory belong to this instance. Directory reads are fresh after each local API credential save. */
export class LocalSecretResolver implements SecretResolver {
  private values?: Readonly<Record<string, string | undefined>>;
  constructor(private directory: string, values?: Readonly<Record<string, string | undefined>>, private fallback: LocalSecretFallback = values === undefined) {
    this.values = values === undefined ? undefined : { ...values };
  }
  async resolve(reference: string): Promise<string | undefined> {
    if (typeof reference !== "string" || !reference || reference.length > 200) throw Error("Invalid secret reference.");
    if (this.values !== undefined) {
      if (Object.hasOwn(this.values, reference)) return this.values[reference] || undefined;
    } else if (credentialNames.includes(reference as typeof credentialNames[number])) {
      const file = path.join(this.directory, "credentials.json");
      try {
        const info = await lstat(file);
        if (!info.isFile() || info.isSymbolicLink()) throw Error("Credential file must be a regular local file without symlinks.");
        const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
        let text: string; try { text = await handle.readFile("utf8"); } finally { await handle.close(); }
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || Object.values(parsed).some(value => typeof value !== "string")) throw Error("Malformed local credential data.");
        if (typeof parsed[reference] === "string" && parsed[reference]) return parsed[reference];
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error("Local credentials could not be read. Restore credentials.json or configure credentials again.");
      }
    }
    if (typeof this.fallback === "function") return this.fallback(reference);
    return this.fallback && localEnvironmentReferences.has(reference) ? process.env[reference] || undefined : undefined;
  }
}
