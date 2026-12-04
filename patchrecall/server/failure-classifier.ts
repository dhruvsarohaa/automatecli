// Names why a run could not finish, from the error text and the phase it stopped in. This only classifies: it never retries anything,
// so it is safe to use on Aider and account CLI failures, whose edit processes may already have changed files.
import type { Run } from "./types";

export const FAILURE_CLASSES = ["rate_limit", "timeout", "crash", "auth", "config", "network", "unknown"] as const;
export type FailureClass = typeof FAILURE_CLASSES[number];

export type FailureInput = {
  error?: string | null;
  /** The phase that was running when the failure happened, for example "edit" or "review". */
  phase?: string | null;
  /** Exit code of the engine process, when there was one. */
  exitCode?: number | null;
};

// Order matters: a setup mistake is named before a provider answer, and a rejected credential before a retryable status.
const RULES: [FailureClass, RegExp][] = [
  ["config", /(?:key|keys|token|credentials?|endpoint|model)s? (?:is|are) (?:required|missing|not set)|missing credentials|choose a (?:coding )?model|set a valid model endpoint|use https or a loopback|not configured|no validation command|configure a check|command not found|not recognized as an internal|\bENOENT\b|executable .{0,80}(?:not found|missing)|(?:invalid|bad|unknown) model|model\b.{0,60}(?:not found|not supported|not listed)|not installed|no (?:coding|review) model|is not registered|worktree setup failed|rewrite tracked files|modified committed source/i],
  ["auth", /\b(?:401|403)\b|unauthori[sz]ed|forbidden|UNAUTHENTICATED|PERMISSION_DENIED|invalid api.?key|authentication|not signed in|\bsign[- ]?in\b|\blog ?in\b|access denied|insufficient (?:permissions|quota scope)/i],
  ["rate_limit", /\b429\b|rate.?limit|too many requests|RESOURCE_EXHAUSTED|quota|usage limit/i],
  ["timeout", /timed?[ -]?out|timeout|deadline.exceeded|DEADLINE_EXCEEDED|ETIMEDOUT|phase deadline/i],
  ["network", /\bECONNRESET\b|\bECONNREFUSED\b|\bENOTFOUND\b|\bEAI_AGAIN\b|\bEPIPE\b|\bENETUNREACH\b|socket hang up|fetch failed|network|(?<![\w.-])(?:500|502|503|504)(?![\w.-]|\s*(?:lines?|files?|bytes?|ms|characters?|chars|tokens?|seconds?|KB|MB))|service unavailable|bad gateway|UNAVAILABLE|returned an empty response|did not return valid JSON/i],
  ["crash", /exit(?:ed)?(?: with)?(?: code| status)? ?[1-9]\d*|non-?zero exit|exit code [1-9]|crash|traceback \(most recent call|SIGSEGV|SIGABRT|SIGKILL|\bkilled\b|segmentation fault|unhandled|uncaught|panic|could not complete|unexpected commit|stopped unexpectedly|server process stopped|application stopped|spawn \S+ (?:failed|EACCES|EPERM)/i],
];

/** An explicit HTTP status in the message is the most reliable signal, and several of our messages mention "authentication" whatever the status. */
function classifyStatus(text: string): FailureClass | undefined {
  const codes = [...text.matchAll(/\bHTTP (\d{3})\b/g)].map(match => Number(match[1]));
  if (codes.some(code => code === 401 || code === 403)) return "auth";
  if (codes.includes(429)) return "rate_limit";
  if (codes.some(code => [500, 502, 503, 504].includes(code))) return "network";
  if (codes.some(code => code === 400 || code === 404 || code === 422)) return "config";
  return undefined;
}

export function classifyFailure(input: FailureInput): FailureClass {
  const text = (input.error ?? "").toString();
  const byStatus = classifyStatus(text);
  if (byStatus) return byStatus;
  for (const [name, pattern] of RULES) if (pattern.test(text)) return name;
  if (typeof input.exitCode === "number" && input.exitCode !== 0) return "crash";
  return "unknown";
}

/** The run's last error and the phase it failed in. Null when the run did not fail (or was stopped by the user). */
export function runFailure(run: Pick<Run, "status" | "error" | "reviewError" | "phases">): { phase: string; error: string } | null {
  if (!["blocked", "failed"].includes(run.status)) return null;
  const phase = run.phases.find(item => item.status === "failed")?.id ?? run.phases.find(item => item.status === "running")?.id ?? "unknown";
  return { phase, error: run.error ?? run.reviewError ?? "" };
}

export function classifyRun(run: Pick<Run, "status" | "error" | "reviewError" | "phases">): FailureClass | null {
  const failure = runFailure(run);
  return failure ? classifyFailure(failure) : null;
}
