import { spawn } from "node:child_process";
import path from "node:path";
import fs from "node:fs";
import { StringDecoder } from "node:string_decoder";
import { gitEnvironment } from "./env";
import type { Command } from "./types";
import { redactCredentials } from "./credentials";

export function findExecutable(name: string): string | null {
  const folders = path.isAbsolute(name) ? [""] : (process.env.PATH || "").split(path.delimiter);
  const extensions = process.platform === "win32" ? [".cmd", ".bat", ".exe", ".com", ""] : [""];
  for (const folder of folders) {
    for (const ext of extensions) {
      const full = path.join(folder, name + ext);
      if (fs.existsSync(full)) return full;
    }
  }
  return null;
}

export class CommandExecutionError extends Error {
  constructor(message: string, public result: { code: number | null; output: string; stdout: string }) {
    super(message);
    this.name = "CommandExecutionError";
  }
}

// Shapes of secrets that are recognisable without knowing their value: provider keys, GitHub and Slack tokens, bearer headers,
// JWTs and the user:password part of a URL. A run's output is saved and shown, so a tool that echoes one of these must not keep it.
const SECRET_SHAPES = [
  /\b(?:sk-[a-zA-Z0-9_-]{16,}|AIza[\w-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})\b/g,
  /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}\b/g,
];
export function redact(text: string) {
  let clean = redactCredentials(text.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, ""));
  for (const [name, value] of Object.entries(process.env)) {
    if (/(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL)/i.test(name) && value && value.length >= 6) {
      clean = clean.split(value).join("[redacted]");
    }
  }
  for (const shape of SECRET_SHAPES) clean = clean.replace(shape, "[redacted]");
  return clean
    .replace(/\b(authorization\s*[:=]\s*(?:bearer|basic|token)?\s*)[^\s"',;]{8,}/gi, "$1[redacted]")
    .replace(/\b(bearer\s+)(?=[A-Za-z0-9._~+/=-]*\d)[A-Za-z0-9._~+/=-]{16,}/gi, "$1[redacted]")
    .replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi, "$1[redacted]@");
}

/**
 * The arguments that run a .cmd or .bat file through cmd.exe. Node's own quoting follows C runtime rules, which cmd.exe does not
 * share, so an argument such as `x & calc` or `%PATH%` would be interpreted by the shell. Every part is wrapped in quotes here,
 * where cmd.exe treats & | < > ^ as text, and the few characters that cannot be made literal are refused rather than guessed at.
 */
export function windowsBatchArguments(script: string, args: string[]): string[] {
  const quote = (value: string) => {
    if (/[\r\n\0"%]/.test(value)) throw new Error("A command argument contains a quote, percent sign or line break, which cmd.exe cannot pass safely to a .cmd or .bat file. Use an executable directly, or node plus the script path in arguments.");
    return `"${value.replace(/\\+$/, backslashes => backslashes + backslashes)}"`;
  };
  return ["/d", "/s", "/c", `"${[script, ...args].map(quote).join(" ")}"`];
}

export async function execute(
  spec: Command,
  options: {
    cwd?: string;
    input?: string;
    signal?: AbortSignal;
    timeoutMs?: number;
    onOutput?: (text: string) => void;
    env?: Record<string, string>;
    inheritEnv?: boolean;
  } = {}
) {
  if (options.signal?.aborted) throw new Error("Run cancelled.");
  let execCommand = spec.command;
  let execArgs = spec.args;
  let verbatim = false;

  if (process.platform === "win32") {
    let resolved = spec.command;
    if (!path.isAbsolute(spec.command) && !/\.[a-zA-Z\d]+$/.test(spec.command)) {
      resolved = findExecutable(spec.command) || spec.command;
    }
    if (/\.(cmd|bat)$/i.test(resolved)) {
      const comspec = process.env.COMSPEC || "cmd.exe";
      execCommand = comspec;
      execArgs = windowsBatchArguments(resolved, spec.args);
      verbatim = true;
    } else if (/\.ps1$/i.test(resolved)) {
      throw new Error("Use an executable directly. For an npm CLI, use node plus the CLI script path in arguments.");
    }
  } else {
    if (/\.(cmd|bat|ps1)$/i.test(spec.command)) {
      throw new Error("Use an executable directly. For an npm CLI, use node plus the CLI script path in arguments.");
    }
  }

  return await new Promise<{ code: number; output: string; stdout: string }>((resolve, reject) => {
    const child = spawn(execCommand, execArgs, {
      cwd: options.cwd,
      shell: false,
      windowsHide: true,
      windowsVerbatimArguments: verbatim,
      detached: process.platform !== "win32",
      env: {
        ...(options.inheritEnv === false ? {} : process.env),
        ...options.env,
        NODE_ENV: process.env.NODE_ENV || "development",
        NO_COLOR: "1",
        PYTHONUNBUFFERED: "1",
        GRAPHITI_TELEMETRY_ENABLED: "false",
        GREPTILE_TELEMETRY_DISABLED: "1",
      },
      stdio: ["pipe", "pipe", "pipe"],
    });

    let raw = "";
    let standardOut = "";
    let pendingLine = "";
    let exceeded = false;
    let timedOut = false;
    let settled = false;

    const stdoutDecoder = new StringDecoder("utf8");
    const stderrDecoder = new StringDecoder("utf8");

    let escalationTimer: NodeJS.Timeout | undefined;
    let hardDeadlineTimer: NodeJS.Timeout | undefined;

    const safeOutput = (text: string) => {
      try {
        options.onOutput?.(text);
      } catch {
        // Consumer callback errors must not crash execution
      }
    };

    const cleanupTimers = () => {
      clearTimeout(timer);
      if (escalationTimer) clearTimeout(escalationTimer);
      if (hardDeadlineTimer) clearTimeout(hardDeadlineTimer);
      options.signal?.removeEventListener("abort", onAbort);
    };

    const terminate = () => {
      if (child.pid) {
        if (process.platform === "win32") {
          const killer = spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
            windowsHide: true,
            stdio: "ignore",
          });
          killer.on("error", () => {
            try { child.kill(); } catch {}
          });
        } else {
          try {
            process.kill(-child.pid, "SIGTERM");
          } catch {
            try { child.kill("SIGTERM"); } catch {}
          }
          if (!escalationTimer) {
            escalationTimer = setTimeout(() => {
              try {
                if (child.pid) process.kill(-child.pid, "SIGKILL");
              } catch {
                try { child.kill("SIGKILL"); } catch {}
              }
            }, 2_000);
          }
        }
      } else {
        try { child.kill(); } catch {}
      }

      if (!hardDeadlineTimer) {
        hardDeadlineTimer = setTimeout(() => {
          if (settled) return;
          settled = true;
          cleanupTimers();
          const captured = { code: null, output: redact(raw), stdout: redact(standardOut) };
          if (options.signal?.aborted) {
            reject(new CommandExecutionError("Run cancelled.", captured));
          } else if (timedOut) {
            reject(
              new CommandExecutionError(
                `Command timed out after ${Math.round((options.timeoutMs ?? 600_000) / 1000)} seconds.`,
                captured
              )
            );
          } else {
            reject(new CommandExecutionError("Process termination deadline exceeded.", captured));
          }
        }, 5_000);
      }
    };

    const timer = setTimeout(() => {
      timedOut = true;
      terminate();
    }, options.timeoutMs ?? 600_000);

    const onAbort = () => terminate();
    options.signal?.addEventListener("abort", onAbort, { once: true });

    const capture = (text: string) => {
      // Output keeps arriving until the process is really gone; none of it is kept once the limit is reached.
      if (exceeded) return;
      raw += text;
      if (raw.length > 2_000_000) {
        exceeded = true;
        raw = raw.slice(0, 2_000_000);
        terminate();
      }
      pendingLine += text;
      const lineEnd = pendingLine.lastIndexOf("\n");
      if (lineEnd >= 0) {
        safeOutput(redact(pendingLine.slice(0, lineEnd + 1)));
        pendingLine = pendingLine.slice(lineEnd + 1);
      }
    };

    child.stdout.on("data", (chunk: Buffer) => {
      const text = stdoutDecoder.write(chunk);
      if (!exceeded) standardOut += text;
      capture(text);
    });

    child.stderr.on("data", (chunk: Buffer) => {
      const text = stderrDecoder.write(chunk);
      capture(text);
    });

    child.on("error", error => {
      if (settled) return;
      settled = true;
      cleanupTimers();
      reject(
        new CommandExecutionError(`Cannot launch ${spec.command}: ${error.message}`, {
          code: null,
          output: redact(raw),
          stdout: redact(standardOut),
        })
      );
    });

    child.on("close", code => {
      if (settled) return;
      settled = true;
      cleanupTimers();

      const finalOut = stdoutDecoder.end();
      if (finalOut && !exceeded) {
        standardOut += finalOut;
        capture(finalOut);
      }
      const finalErr = stderrDecoder.end();
      if (finalErr) {
        capture(finalErr);
      }
      if (pendingLine) safeOutput(redact(pendingLine));

      const captured = { code, output: redact(raw), stdout: redact(standardOut) };
      if (options.signal?.aborted) return reject(new CommandExecutionError("Run cancelled.", captured));
      if (timedOut) {
        return reject(
          new CommandExecutionError(
            `Command timed out after ${Math.round((options.timeoutMs ?? 600_000) / 1000)} seconds.`,
            captured
          )
        );
      }
      if (exceeded) {
        return reject(
          new CommandExecutionError(
            "Command output exceeded 2 MB; execution stopped. Captured output is partial.",
            captured
          )
        );
      }
      resolve({ code: code ?? 1, output: redact(raw), stdout: redact(standardOut) });
    });

    child.stdin.on("error", () => {});
    child.stdin.end(options.input);
  });
}

export async function git(cwd: string, args: string[], signal?: AbortSignal) {
  // A repository's own config can name a program for git to run on every status or diff (core.fsmonitor), so it is switched off here.
  const result = await execute({ command: "git", args: ["-c", "core.fsmonitor=false", ...args] }, { cwd, signal, timeoutMs: 30_000, inheritEnv: false, env: gitEnvironment() });
  if (result.code !== 0) throw new Error(result.output.trim() || `Git failed: ${args[0]}`);
  return result.stdout.trim();
}
