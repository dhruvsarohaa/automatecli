import { existsSync } from "node:fs";
import { loadEnvFile } from "node:process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { credentialValue, localCredential } from "./credentials";
import type { CodingConnection } from "./types";
import { modelEndpoint, openaiEndpoint } from "./model-endpoint";
import { ollamaBase } from "./connections";
import type { SecretResolver } from "./ports";

const serverDir = path.dirname(fileURLToPath(import.meta.url));
const searchDirs = [
  process.cwd(),
  path.join(process.cwd(), "patchrecall"),
  path.resolve(serverDir, ".."),
];

for (const dir of searchDirs) {
  for (const file of [".env", ".env.local"]) {
    const full = path.resolve(dir, file);
    if (existsSync(full)) {
      try {
        loadEnvFile(full);
      } catch {
        // ignore parse errors in optional local env files
      }
    }
  }
}

if (!process.env.GEMINI_API_KEY && process.env.GOOGLE_API_KEY) {
  process.env.GEMINI_API_KEY = process.env.GOOGLE_API_KEY;
}

export function projectEnvironment(): Record<string, string> {
  const allowed = /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|TEMP|TMP|TMPDIR|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|PROGRAMDATA|PROGRAMFILES(?:\(X86\))?|COMMONPROGRAMFILES|LANG|LC_ALL|JAVA_HOME|JDK_HOME|CARGO_HOME|RUSTUP_HOME|GOPATH|GOROOT|UV_CACHE_DIR|SSL_CERT_FILE|SSL_CERT_DIR)$/i;
  return Object.fromEntries(
    Object.entries(process.env).filter((entry): entry is [string, string] => allowed.test(entry[0]) && entry[1] !== undefined)
  );
}

export function gitEnvironment(): Record<string, string> {
  return {
    ...projectEnvironment(),
    GIT_TERMINAL_PROMPT: "0",
    GCM_INTERACTIVE: "never",
  };
}

/**
 * The user's own environment minus anything named like a secret. For git clone, which has to find the user's existing Git
 * credential helpers (they read session variables such as DBUS_SESSION_BUS_ADDRESS or SSH_AUTH_SOCK) but never needs a provider key.
 */
export function scrubbedEnvironment(): Record<string, string> {
  return Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined && !/(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL)/i.test(entry[0])));
}

/**
 * For tools that must reach the network (npm audit): the scoped project environment plus the proxy and certificate
 * settings a corporate network needs. Provider keys and tokens are never copied. A repository's .npmrc can read ${NAME} from the
 * environment, so anything inherited here is something a connected repository could send to its own registry.
 */
export function networkEnvironment(): Record<string, string> {
  const allowed = /^(HTTP_PROXY|HTTPS_PROXY|ALL_PROXY|NO_PROXY|NODE_EXTRA_CA_CERTS|GIT_SSL_CAINFO|REQUESTS_CA_BUNDLE|CURL_CA_BUNDLE)$/i;
  return {
    ...projectEnvironment(),
    ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => allowed.test(entry[0]) && entry[1] !== undefined)),
  };
}

export function aiderEnvironment(model?: string, connectionOrUrl?: CodingConnection | string): Record<string, string> {
  const env: Record<string, string> = {
    ...projectEnvironment(),
    CI: "true",
    GIT_TERMINAL_PROMPT: "0",
  };
  const googleKey = credentialValue("GOOGLE_API_KEY");
  const geminiKey = localCredential("GEMINI_API_KEY") || localCredential("GOOGLE_API_KEY") || credentialValue("GEMINI_API_KEY");
  if (geminiKey) env.GEMINI_API_KEY = geminiKey;
  if (googleKey) env.GOOGLE_API_KEY = googleKey;
  if (!env.GEMINI_API_KEY && googleKey) env.GEMINI_API_KEY = googleKey;
  if (!env.GOOGLE_API_KEY && geminiKey) env.GOOGLE_API_KEY = geminiKey;
  for (const name of ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "OPENROUTER_API_KEY"] as const) {
    const value = credentialValue(name); if (value) env[name] = value;
  }
  return configureAiderEnvironment(env, model, connectionOrUrl, process.env.OLLAMA_API_KEY);
}

function configureAiderEnvironment(env: Record<string, string>, model?: string, connectionOrUrl?: CodingConnection | string, ollamaKey?: string): Record<string, string> {
  const connection = typeof connectionOrUrl === "string" ? undefined : connectionOrUrl;
  const baseUrl = typeof connectionOrUrl === "string" ? connectionOrUrl : connection?.baseUrl;
  if (model?.startsWith("ollama")) {
    const endpoint = baseUrl || process.env.OLLAMA_API_BASE || "http://127.0.0.1:11434";
    env.OLLAMA_API_BASE = ollamaBase(modelEndpoint(endpoint).href);
    if (ollamaKey) env.OLLAMA_API_KEY = ollamaKey;
  } else if (baseUrl) {
    if (!model?.startsWith("openai/")) throw new Error("A custom coding endpoint requires an openai/ or ollama_chat/ model identifier.");
    // LiteLLM appends /chat/completions to this, so it must include the /v1 mount even if the endpoint was entered without it.
    const endpoint = openaiEndpoint(baseUrl);
    env.OPENAI_API_BASE = endpoint.href.replace(/\/$/, "");
    if (!env.OPENAI_API_KEY && ["localhost", "127.0.0.1", "[::1]"].includes(endpoint.hostname)) env.OPENAI_API_KEY = "local-endpoint";
  }
  if (connection?.mode === "local") {
    delete env.GOOGLE_API_KEY; delete env.GEMINI_API_KEY; delete env.ANTHROPIC_API_KEY; delete env.OPENROUTER_API_KEY;
    env.OPENAI_API_KEY = "local-not-required";
  }
  return env;
}

function aiderProvider(model: string | undefined, connection?: CodingConnection): CodingConnection["provider"] | undefined {
  if (model?.startsWith("ollama")) return "ollama";
  if (model?.startsWith("openrouter/")) return "openrouter";
  if (model?.startsWith("gemini/") || model?.startsWith("gemini-")) return "gemini";
  if (model?.startsWith("anthropic/") || model?.startsWith("claude")) return "anthropic";
  if (model?.startsWith("openai/") || /^(?:gpt-|chatgpt-|o[134](?:-|$))/.test(model || "")) return "openai";
  return connection?.provider;
}

/** Scoped calls resolve only the selected model/editor providers and never consult the global credential cache. */
export async function scopedAiderEnvironment(model?: string, connectionOrUrl?: CodingConnection | string, secrets?: SecretResolver, additionalModels: readonly string[] = []): Promise<Record<string, string>> {
  if (!secrets) return aiderEnvironment(model, connectionOrUrl);
  const connection = typeof connectionOrUrl === "string" ? undefined : connectionOrUrl;
  const env: Record<string, string> = { ...projectEnvironment(), CI: "true", GIT_TERMINAL_PROMPT: "0" };
  const providers = new Set([model, ...additionalModels].map(selected => aiderProvider(selected, connection)));
  if (connection?.mode === "local") { providers.clear(); if (model?.startsWith("ollama")) providers.add("ollama"); }
  const names = new Set<string>();
  for (const provider of providers) {
    if (provider === "gemini") { names.add("GEMINI_API_KEY"); names.add("GOOGLE_API_KEY"); }
    else if (provider === "openai" || provider === "compatible") names.add("OPENAI_API_KEY");
    else if (provider === "anthropic") names.add("ANTHROPIC_API_KEY");
    else if (provider === "openrouter") names.add("OPENROUTER_API_KEY");
    else if (provider === "ollama") names.add("OLLAMA_API_KEY");
  }
  const values = await Promise.all([...names].map(async name => [name, await secrets.resolve(name)] as const));
  for (const [name, value] of values) if (value) env[name] = value;
  if (!env.GEMINI_API_KEY && env.GOOGLE_API_KEY) env.GEMINI_API_KEY = env.GOOGLE_API_KEY;
  if (!env.GOOGLE_API_KEY && env.GEMINI_API_KEY) env.GOOGLE_API_KEY = env.GEMINI_API_KEY;
  return configureAiderEnvironment(env, model, connectionOrUrl, env.OLLAMA_API_KEY);
}

export function greptileEnvironment(): Record<string, string> {
  const env = greptileRuntimeEnvironment();
  const key = credentialValue("GREPTILE_API_KEY"); if (key) env.GREPTILE_API_KEY = key;
  return env;
}

function greptileRuntimeEnvironment(): Record<string, string> {
  const env: Record<string, string> = {
    ...projectEnvironment(),
    CI: "true",
    GIT_TERMINAL_PROMPT: "0",
    GREPTILE_TELEMETRY_DISABLED: "1",
  };
  // The CLI resolves settings through XDG_CONFIG_HOME and
  // binds authentication to the configured deployment. Use the same inputs
  // for readiness and review without inheriting unrelated provider secrets.
  for (const name of ["GREPTILE_API_BASE_URL", "GREPTILE_AUTH_BASE_URL", "GREPTILE_WEB_BASE_URL", "XDG_CONFIG_HOME"]) {
    if (process.env[name]) env[name] = process.env[name];
  }
  return env;
}

/** Deployment/config paths remain local compatibility inputs; the API key belongs to this execution context. */
export async function scopedGreptileEnvironment(secrets?: SecretResolver): Promise<Record<string, string>> {
  if (!secrets) return greptileEnvironment();
  const env = greptileRuntimeEnvironment(), key = await secrets.resolve("GREPTILE_API_KEY");
  if (key) env.GREPTILE_API_KEY = key;
  return env;
}

export function memoryEnvironment(settings?: { memoryProvider?: string }): Record<string, string> {
  const env: Record<string, string> = {
    ...projectEnvironment(),
    PYTHONUNBUFFERED: "1",
    GRAPHITI_TELEMETRY_ENABLED: "false",
  };
  for (const name of ["NEO4J_URI", "NEO4J_USER", "NEO4J_PASSWORD", "NEO4J_DATABASE"] as const) {
    const value = credentialValue(name); if (value) env[name] = value;
  }
  const provider = settings?.memoryProvider || "gemini";
  if (provider === "gemini") {
    const key = credentialValue("GOOGLE_API_KEY") || credentialValue("GEMINI_API_KEY"); if (key) env.GOOGLE_API_KEY = key;
  } else {
    const key = credentialValue("OPENAI_API_KEY"); if (key) env.OPENAI_API_KEY = key;
  }
  return env;
}
