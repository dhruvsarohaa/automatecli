import { existsSync } from "node:fs";
import { loadEnvFile } from "node:process";
import path from "node:path";
import { fileURLToPath } from "node:url";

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

export function aiderEnvironment(model?: string): Record<string, string> {
  const env: Record<string, string> = {
    ...projectEnvironment(),
    CI: "true",
    GIT_TERMINAL_PROMPT: "0",
  };
  const googleKey = process.env.GOOGLE_API_KEY;
  const geminiKey = process.env.GEMINI_API_KEY;
  if (geminiKey) env.GEMINI_API_KEY = geminiKey;
  if (googleKey) env.GOOGLE_API_KEY = googleKey;
  if (!env.GEMINI_API_KEY && googleKey) env.GEMINI_API_KEY = googleKey;
  if (!env.GOOGLE_API_KEY && geminiKey) env.GOOGLE_API_KEY = geminiKey;
  if (process.env.OPENAI_API_KEY) env.OPENAI_API_KEY = process.env.OPENAI_API_KEY;
  if (process.env.ANTHROPIC_API_KEY) env.ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY;
  if (process.env.OPENROUTER_API_KEY) env.OPENROUTER_API_KEY = process.env.OPENROUTER_API_KEY;
  return env;
}

export function greptileEnvironment(): Record<string, string> {
  const env: Record<string, string> = {
    ...projectEnvironment(),
    CI: "true",
    GIT_TERMINAL_PROMPT: "0",
    GREPTILE_TELEMETRY_DISABLED: "1",
  };
  // The CLI resolves settings through XDG_CONFIG_HOME and
  // binds authentication to the configured deployment. Use the same inputs
  // for readiness and review without inheriting unrelated provider secrets.
  for (const name of ["GREPTILE_API_KEY", "GREPTILE_API_BASE_URL", "GREPTILE_AUTH_BASE_URL", "GREPTILE_WEB_BASE_URL", "XDG_CONFIG_HOME"]) {
    if (process.env[name]) env[name] = process.env[name];
  }
  return env;
}

export function memoryEnvironment(settings?: { memoryProvider?: string }): Record<string, string> {
  const env: Record<string, string> = {
    ...projectEnvironment(),
    PYTHONUNBUFFERED: "1",
    GRAPHITI_TELEMETRY_ENABLED: "false",
  };
  if (process.env.NEO4J_URI) env.NEO4J_URI = process.env.NEO4J_URI;
  if (process.env.NEO4J_USER) env.NEO4J_USER = process.env.NEO4J_USER;
  if (process.env.NEO4J_PASSWORD) env.NEO4J_PASSWORD = process.env.NEO4J_PASSWORD;
  if (process.env.NEO4J_DATABASE) env.NEO4J_DATABASE = process.env.NEO4J_DATABASE;
  const provider = settings?.memoryProvider || "gemini";
  if (provider === "gemini") {
    const googleKey = process.env.GOOGLE_API_KEY || process.env.GEMINI_API_KEY;
    if (googleKey) env.GOOGLE_API_KEY = googleKey;
  } else {
    if (process.env.OPENAI_API_KEY) env.OPENAI_API_KEY = process.env.OPENAI_API_KEY;
  }
  return env;
}
