import type { Command } from "./types";

/**
 * Recognises a check command that cannot fail because of a bug in the code: it reports state, prints text or exits 0
 * whatever the repository contains (`git status`, `echo ok`, `true`, `exit 0`, `ls`, `dir`, `node --version`). Such a
 * check "passes" without testing anything, so it must never be the reason a candidate is called verified.
 *
 * Deliberately a short allowlist of well-known no-ops, not a guess about unknown programs: `npm test`, `make check` or
 * a project script are assumed to test. Pure and free of Node imports, because the UI shares verification.ts.
 */
const BASE = (command: string) => command.replace(/^.*[\\/]/, "").replace(/\.(?:exe|cmd|bat|com)$/i, "").toLowerCase();
const PRINTS = new Set(["echo", "printf", "write-host", "write-output", "true", ":", "ls", "dir", "pwd", "cat", "type", "whoami", "hostname", "date", "sleep", "get-childitem", "get-location", "clear", "cls"]);
const GIT_READ_ONLY = new Set(["status", "log", "show", "branch", "remote", "rev-parse", "ls-files", "config", "version", "help", "describe"]);
const VERSION_FLAGS = new Set(["--version", "-v", "-V", "version", "--help", "-h", "help"]);
const VERSIONED = new Set(["git", "node", "npm", "npx", "pnpm", "yarn", "bun", "deno", "python", "python3", "py", "pip", "pip3", "uv", "cargo", "rustc", "go", "dotnet", "java", "javac", "mvn", "gradle", "cmake", "ctest", "make"]);

/** True when one simple statement (`program arg arg`) cannot detect a bug. */
function noOp(program: string, args: string[]): string | undefined {
  const name = BASE(program), first = (args[0] ?? "").toLowerCase();
  if (name === "git") {
    if (GIT_READ_ONLY.has(first) || !args.length || args.every(arg => VERSION_FLAGS.has(arg))) return `git ${first || "(no command)"} only reports repository state`;
    return undefined;
  }
  if (name === "exit") return args.length === 0 || /^0+$/.test(args[0]) ? "exit 0 always succeeds" : undefined;
  if (name === "true" || name === ":") return `${name} always succeeds`;
  if (PRINTS.has(name)) return `${name} only prints or lists; it cannot fail on a bug`;
  if (VERSIONED.has(name) && args.length > 0 && args.every(arg => VERSION_FLAGS.has(arg))) return `${name} ${args[0]} only prints a version`;
  return undefined;
}

/** A statement that succeeds whatever ran before it, so a failure ahead of it in the same list is lost. */
function alwaysSucceeds(statement: string): boolean {
  const [program = "", ...args] = statement.trim().split(/\s+/).map(token => token.replace(/^["']|["']$/g, ""));
  const name = BASE(program);
  if (name === "exit") return args.length === 0 || /^0+$/.test(args[0]);
  return name === "true" || name === ":" || PRINTS.has(name);
}

/**
 * A script exits with the status of its last list element. `npm test; echo done` and `npm test || true` exit 0 whatever the tests
 * do, so a pass from them is not evidence. `npm test && echo done` is not flagged: when the tests fail, the script fails with them.
 * After `set -e` the script stops at the first failure, so `;` keeps failures and nothing is flagged.
 */
function swallowsFailure(script: string): string | undefined {
  if (/(?:^|[\s;&|])set\s+-[a-z]*e/.test(script)) return undefined;
  const lists = script.split(/;|\r?\n/).map(item => item.trim()).filter(Boolean);
  const last = lists[lists.length - 1];
  if (!last) return undefined;
  const alternatives = last.split("||").map(item => item.trim());
  if (alternatives.length > 1 && alwaysSucceeds(alternatives[alternatives.length - 1])) return `\`|| ${alternatives[alternatives.length - 1]}\` makes the script succeed even when the command before it fails`;
  if (lists.length > 1 && !/&&|\|/.test(last) && alwaysSucceeds(last)) return `its exit status comes only from its last statement (${last}), so a failure earlier in the script is ignored`;
  return undefined;
}

/** A shell wrapper such as `sh -c "git status && exit 0"` is weak only when every statement in it is, or when it discards the failure of the rest. */
function scriptNoOp(script: string): string | undefined {
  const statements = script.split(/&&|\|\||;|\r?\n|\|/).map(item => item.trim()).filter(Boolean);
  if (!statements.length) return "the script is empty";
  const swallowed = swallowsFailure(script);
  if (swallowed) return swallowed;
  const reasons: string[] = [];
  for (const statement of statements) {
    const [program, ...args] = statement.split(/\s+/).map(token => token.replace(/^["']|["']$/g, ""));
    const reason = noOp(program, args);
    if (!reason) return undefined;
    reasons.push(reason);
  }
  return reasons[0];
}

/** Why this check proves nothing, or undefined when it may be a real test. */
export function weakCheckReason(command: Command): string | undefined {
  const name = BASE(command.command), args = command.args;
  const flag = (names: string[]) => { const at = args.findIndex(arg => names.includes(arg.toLowerCase())); return at >= 0 ? args.slice(at + 1).join(" ") : undefined; };
  let script: string | undefined;
  if (["sh", "bash", "zsh", "dash", "ash"].includes(name)) script = flag(["-c"]);
  else if (name === "cmd") script = flag(["/c", "/k"]);
  else if (["powershell", "pwsh"].includes(name)) script = flag(["-command", "-c"]);
  if (script !== undefined) return scriptNoOp(script);
  return noOp(command.command, args);
}

export const describeCommand = (command: Command) => [command.command, ...command.args].join(" ").trim();

/** The configured commands that cannot fail on a bug, with the reason for each. */
export function weakChecks(commands: Command[]): { index: number; command: Command; reason: string }[] {
  return commands.flatMap((command, index) => { const reason = weakCheckReason(command); return reason ? [{ index, command, reason }] : []; });
}

/** One sentence for the settings and readiness screens when no configured check could fail on a bug. */
export function weakChecksDetail(commands: Command[]): string {
  const first = weakChecks(commands)[0];
  return `Warning: ${commands.length === 1 ? "the only configured check cannot" : "none of the configured checks can"} fail on a bug (${describeCommand(first.command)}: ${first.reason}). Runs cannot be Verified on it. Set a real test command such as npm test or pytest in Repository settings.`;
}

/** True when there is at least one check and none of them could detect a bug. */
export const onlyWeakChecks = (commands: Command[]) => commands.length > 0 && weakChecks(commands).length === commands.length;
