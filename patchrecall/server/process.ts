import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import type { Command } from "./types";

export function findExecutable(name: string): string | undefined {
  const extensions = process.platform === "win32"
    ? /\.(exe|com|cmd|bat)$/i.test(name)
      ? [""]
      : [".exe", ".cmd", ".bat", ".com"]
    : [""];
  const folders = path.isAbsolute(name) ? [""] : (process.env.PATH || "").split(path.delimiter);
  for (const folder of folders) for (const extension of extensions) {
    const file = folder ? path.join(folder, name + extension) : name + extension;
    if (existsSync(file)) return file;
  }
}

import { gitEnvironment } from "./env";

export class CommandExecutionError extends Error {
  constructor(message: string, public result: { code: number | null; output: string; stdout: string }) { super(message); this.name = "CommandExecutionError"; }
}

export function redact(text: string) {
  let clean = text.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, "");
  for (const [name, value] of Object.entries(process.env)) {
    if (/(KEY|TOKEN|SECRET|PASSWORD)/i.test(name) && value && value.length >= 6) clean = clean.split(value).join("[redacted]");
  }
  return clean.replace(/\b(?:sk-[a-zA-Z0-9_-]{16,}|AIza[\w-]{20,})\b/g, "[redacted]");
}
export async function execute(spec: Command, options: { cwd?: string; input?: string; signal?: AbortSignal; timeoutMs?: number; onOutput?: (text: string) => void; env?: Record<string, string>; inheritEnv?: boolean } = {}) {
  if (options.signal?.aborted) throw new Error("Run cancelled.");
  let execCommand = spec.command;
  let execArgs = spec.args;
  if (process.platform === "win32") {
    let resolved = spec.command;
    if (!path.isAbsolute(spec.command) && !/\.[a-zA-Z\d]+$/.test(spec.command)) {
      resolved = findExecutable(spec.command) || spec.command;
    }
    if (/\.(cmd|bat)$/i.test(resolved)) {
      const comspec = process.env.COMSPEC || "cmd.exe";
      execCommand = comspec;
      execArgs = ["/d", "/s", "/c", resolved, ...spec.args];
    } else if (/\.ps1$/i.test(resolved)) {
      throw new Error("Use an executable directly. For an npm CLI, use node plus the CLI script path in arguments.");
    }
  } else {
    if (/\.(cmd|bat|ps1)$/i.test(spec.command)) throw new Error("Use an executable directly. For an npm CLI, use node plus the CLI script path in arguments.");
  }
  return await new Promise<{ code: number; output: string; stdout: string }>((resolve, reject) => {
    const child = spawn(execCommand, execArgs, { cwd: options.cwd, shell: false, windowsHide: true,
      env: { ...(options.inheritEnv === false ? {} : process.env), ...options.env, NODE_ENV: process.env.NODE_ENV || "development", NO_COLOR: "1", PYTHONUNBUFFERED: "1", GRAPHITI_TELEMETRY_ENABLED: "false", GREPTILE_TELEMETRY_DISABLED: "1" }, stdio: ["pipe", "pipe", "pipe"] });
    let raw = ""; let standardOut = ""; let pendingLine = ""; let exceeded = false; let timedOut = false;
    const terminate = () => {
      if (process.platform === "win32" && child.pid) {
        const killer = spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }); killer.on("error", () => child.kill());
      } else child.kill("SIGTERM");
    };
    const timer = setTimeout(() => { timedOut = true; terminate(); }, options.timeoutMs ?? 600_000);
    const onAbort = () => terminate();
    options.signal?.addEventListener("abort", onAbort, { once: true });
    const capture = (chunk: Buffer) => {
      const text = chunk.toString(); raw += text;
      if (raw.length > 2_000_000) { exceeded = true; terminate(); }
      pendingLine += text;
      const lineEnd = pendingLine.lastIndexOf("\n");
      if (lineEnd >= 0) { options.onOutput?.(redact(pendingLine.slice(0, lineEnd + 1))); pendingLine = pendingLine.slice(lineEnd + 1); }
    };
    child.stdout.on("data", (chunk: Buffer) => { standardOut += chunk.toString(); capture(chunk); }); child.stderr.on("data", capture);
    child.on("error", error => { clearTimeout(timer); options.signal?.removeEventListener("abort", onAbort); reject(new CommandExecutionError(`Cannot launch ${spec.command}: ${error.message}`, { code: null, output: redact(raw), stdout: redact(standardOut) })); });
    child.on("close", code => {
      clearTimeout(timer); options.signal?.removeEventListener("abort", onAbort);
      if (pendingLine) options.onOutput?.(redact(pendingLine));
      const captured = { code, output: redact(raw), stdout: redact(standardOut) };
      if (options.signal?.aborted) return reject(new CommandExecutionError("Run cancelled.", captured));
      if (timedOut) return reject(new CommandExecutionError(`Command timed out after ${Math.round((options.timeoutMs ?? 600_000) / 1000)} seconds.`, captured));
      if (exceeded) return reject(new CommandExecutionError("Command output exceeded 2 MB; execution stopped. Captured output is partial.", captured));
      resolve({ code: code ?? 1, output: redact(raw), stdout: redact(standardOut) });
    });
    child.stdin.on("error", () => {}); child.stdin.end(options.input);
  });
}
export async function git(cwd: string, args: string[], signal?: AbortSignal) {
  const result = await execute({ command: "git", args }, { cwd, signal, timeoutMs: 30_000, inheritEnv: false, env: gitEnvironment() });
  if (result.code !== 0) throw new Error(result.output.trim() || `Git failed: ${args[0]}`);
  return result.output.trim();
}
