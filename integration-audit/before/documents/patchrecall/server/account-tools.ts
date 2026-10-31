import path from "node:path";
import { existsSync, statSync } from "node:fs";
import { findExecutable } from "./process";
import type { AccountTool, Command, Settings } from "./types";

type Discovery = { platform: NodeJS.Platform; env: Record<string, string | undefined>; exists: (file: string) => boolean; find: (name: string) => string | null };
const fileExists = (file: string) => { try { return existsSync(file) && statSync(file).isFile(); } catch { return false; } };

export function discoverAccountCommand(tool: AccountTool, options: Partial<Discovery> = {}): Command {
  const { platform, env, exists, find } = { platform: process.platform, env: process.env, exists: fileExists, find: findExecutable, ...options };
  const name = tool === "antigravity" ? "agy" : tool;
  // Prefer a native binary; PowerShell often resolves a .ps1 wrapper first.
  if (platform === "win32") {
    const native = find(name + ".exe");
    if (native) return { command: native, args: [] };
    const homes = [env.USERPROFILE, env.HOME].filter((value): value is string => Boolean(value));
    const candidates = [
      ...(tool === "antigravity" && env.LOCALAPPDATA ? [path.join(env.LOCALAPPDATA, "agy", "bin", "agy.exe")] : []),
      ...homes.map(home => path.join(home, ".local", "bin", name + ".exe")),
    ];
    for (const candidate of candidates) if (exists(candidate)) return { command: candidate, args: [] };
    // npm entry points avoid cmd/PowerShell interpolation and inherit the same
    // current user's credential store. Paths are argv, never shell text.
    const packages = { codex: ["@openai", "codex", "bin", "codex.js"], claude: ["@anthropic-ai", "claude-code", "cli.js"], antigravity: [] };
    if (tool !== "antigravity" && env.APPDATA) {
      const entry = path.join(env.APPDATA, "npm", "node_modules", ...packages[tool]);
      if (exists(entry)) return { command: process.execPath, args: [entry] };
    }
  } else {
    const resolved = find(name);
    if (resolved) return { command: resolved, args: [] };
    for (const home of [env.HOME, env.USERPROFILE].filter((value): value is string => Boolean(value))) {
      const candidate = path.join(home, ".local", "bin", name);
      if (exists(candidate)) return { command: candidate, args: [] };
    }
  }
  return { command: find(name) || name, args: [] };
}

export function accountCommand(settings: Settings): Command {
  const tool = settings.codingConnection?.tool || "codex";
  return settings.codingConnection?.executable || settings.accountExecutables?.[tool] || discoverAccountCommand(tool);
}
