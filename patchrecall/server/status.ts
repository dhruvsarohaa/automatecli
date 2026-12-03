import type { Run, RunStatus, VerifyVerdict } from "./types";
import { checkPassed } from "./diagnostics";
import { recordedVerifyVerdict } from "./verification";

export interface RunStatusAction {
  label: string;
  kind: "view_check" | "link" | "accept" | "discard" | "fix" | "settings";
  href?: string;
  target?: string;
}

export interface RunStatusInfo {
  status: RunStatus;
  label: string;
  shortLabel: string;
  explanation: string;
  iconName: "completed" | "running" | "awaiting_memory" | "awaiting_fix" | "blocked" | "failed" | "cancelled" | "default";
  action?: RunStatusAction;
  actions?: RunStatusAction[];
}

/** What a verify run's verdict is called wherever a status label is shown. */
export const verifyVerdictLabels: Record<VerifyVerdict["status"], string> = { verified: "Verified", needs_attention: "Needs attention", blocked: "Blocked" };

export function getRunStatusInfo(run?: Partial<Run> | null): RunStatusInfo {
  const status: RunStatus = run?.status || "running";

  // A verify run ends as completed (verified, needs attention) or blocked (evidence missing or a check regressed). Its verdict, not the
  // generic run status, is the outcome. A stopped run keeps its stopped status even though a verdict was recorded while it unwound.
  if (run?.kind === "verify" && run.verify?.verdict && (status === "completed" || status === "blocked" || status === "failed")) {
    const verdict = recordedVerifyVerdict(run)!, label = verifyVerdictLabels[verdict.status];
    return { status, label, shortLabel: label, iconName: verdict.status === "verified" ? "completed" : verdict.status === "blocked" ? "blocked" : "awaiting_fix", explanation: verdict.reasons.join(" ") };
  }

  switch (status) {
    case "blocked": {
      const error = run?.error || "";
      const lowerError = error.toLowerCase();

      // Case 1: Validation failed after attempt limit
      const isValidationLimit =
        error.includes("Validation still fails at the attempt limit") ||
        (Boolean(run?.settings?.maxAttempts) &&
          (run?.attempt ?? 0) >= (run?.settings?.maxAttempts ?? 1) &&
          Boolean(run?.checks?.some(c => !checkPassed(c))));

      if (isValidationLimit) {
        const attempts = run?.attempt || run?.settings?.maxAttempts || 3;
        const failedCount = run?.checks ? run.checks.filter(c => !checkPassed(c)).length : 0;
        return {
          status: "blocked",
          label: `Blocked: validation failed after ${attempts} attempt${attempts === 1 ? "" : "s"}`,
          shortLabel: `Validation failed (${attempts} att.)`,
          explanation: failedCount
            ? `${failedCount} validation check(s) did not pass. Inspect the failing command output to adjust the task or code.`
            : "Validation checks failed repeatedly up to the configured attempt limit.",
          iconName: "blocked",
          action: { label: "View failing check", kind: "view_check" },
        };
      }

      // Case 2: Greptile needs a pushed branch or remote
      const isGreptileRemote =
        lowerError.includes("no remote") ||
        lowerError.includes("pushed") ||
        (error.includes("Greptile") && (lowerError.includes("remote") || lowerError.includes("branch") || lowerError.includes("repository access")));

      if (isGreptileRemote) {
        return {
          status: "blocked",
          label: "Blocked: Greptile needs a pushed branch",
          shortLabel: "Needs pushed branch",
          explanation: "Greptile hosted review requires the repository to have a pushed remote branch enabled in your Greptile account.",
          iconName: "blocked",
          action: { label: "How to fix", kind: "link", href: "https://app.greptile.com/" },
        };
      }

      // Case 3: Greptile auth required
      if (lowerError.includes("greptile authentication") || lowerError.includes("not signed in")) {
        return {
          status: "blocked",
          label: "Blocked: Greptile sign-in required",
          shortLabel: "Greptile sign-in required",
          explanation: "Greptile CLI is not signed in. Run greptile login or configure your API token in .env.local.",
          iconName: "blocked",
          action: { label: "How to fix", kind: "link", href: "https://app.greptile.com/" },
        };
      }

      // Case 4: Baseline modified tracked source files
      if (error.includes("modified committed source")) {
        return {
          status: "blocked",
          label: "Blocked: baseline checks modified committed source",
          shortLabel: "Baseline modified source",
          explanation: "Setup or baseline check commands rewrote tracked files. Configure checks that do not mutate source files.",
          iconName: "blocked",
          action: { label: "View failing check", kind: "view_check" },
        };
      }

      // Case 5: Missing toolchain executable
      if (error.includes("Missing executable")) {
        return {
          status: "blocked",
          label: "Blocked: missing toolchain executable",
          shortLabel: "Missing toolchain",
          explanation: error,
          iconName: "blocked",
          action: { label: "Repository settings", kind: "settings" },
        };
      }

      // Case 6: Generic or other specific error
      const firstLine = error.split(/\r?\n/)[0]?.trim();
      const cleanReason = firstLine ? firstLine.replace(/^(error:?\s*)/i, "").slice(0, 50) : "";
      return {
        status: "blocked",
        label: cleanReason ? `Blocked: ${cleanReason}` : "Blocked: needs setup or attention",
        shortLabel: cleanReason ? `Blocked: ${cleanReason.slice(0, 24)}…` : "Blocked",
        explanation: error || "The run encountered a blocking condition before completion.",
        iconName: "blocked",
      };
    }

    case "awaiting_memory": {
      if (run?.reviewError) return {
        status, label: "Checks passed · unreviewed", shortLabel: "Unreviewed", iconName: "awaiting_fix",
        explanation: "Review did not complete. Finish to keep the checked candidate and diagnostic evidence; no clean review or approved convention is claimed.",
        actions: [{ label: "Finish (keep evidence)", kind: "discard" }],
      };
      return {
        status: "awaiting_memory",
        label: "Finished: awaiting your decision",
        shortLabel: "Awaiting decision",
        explanation: "Candidate checks passed and review completed. Choose whether to accept this convention into project memory or discard.",
        iconName: "awaiting_memory",
        actions: [
          { label: "Accept", kind: "accept" },
          { label: "Discard", kind: "discard" },
        ],
      };
    }

    case "awaiting_fix": {
      if (run?.integrity?.flags.length) return { status, label: "Test integrity needs attention", shortLabel: "Test integrity", explanation: run.integrity.flags.map(flag => `${flag.file}: ${flag.reason}`).join(" "), iconName: "awaiting_fix", actions: [{ label: "Repair findings", kind: "fix" }, { label: "Finish with diagnostics", kind: "discard" }] };
      const count = run?.findings?.length ?? 0;
      return {
        status: "awaiting_fix",
        label: `Review needs attention: ${count} finding${count === 1 ? "" : "s"}`,
        shortLabel: `${count} finding${count === 1 ? "" : "s"}`,
        explanation: "Review identified findings. You can repair them with another attempt or finish with findings recorded as diagnostics.",
        iconName: "awaiting_fix",
        actions: [
          { label: "Repair findings", kind: "fix" },
          { label: "Finish with findings", kind: "discard" },
        ],
      };
    }

    case "completed": {
      if (run?.kind === "ask") return { status, label: "Answered", shortLabel: "Answered", iconName: "completed", explanation: "Answer saved from committed repository source. No repository changes or test passes were claimed." };
      if (run?.reviewError) return { status, label: "Finished · unreviewed", shortLabel: "Unreviewed", iconName: "awaiting_fix", explanation: "Configured checks passed. Hosted review did not complete; the candidate and diagnostic evidence were retained." };
      return {
        status: "completed",
        label: "Finished",
        shortLabel: "Finished",
        explanation: "Run finished. Inspect its recorded checks, review and test-integrity evidence for the verification result.",
        iconName: "completed",
      };
    }

    case "running": {
      if (run?.kind === "verify") return { status: "running", label: "In progress", shortLabel: "In progress", explanation: "Running the configured checks at the base and head, then reviewing the head.", iconName: "running" };
      const attempt = run?.attempt || 1;
      return {
        status: "running",
        label: `In progress · attempt ${attempt}`,
        shortLabel: `In progress (${attempt})`,
        explanation: "The orchestration workflow is executing checks, repairs, or reviews.",
        iconName: "running",
      };
    }

    case "failed": {
      const error = run?.error || "";
      const firstLine = error.split(/\r?\n/)[0]?.trim();
      const cleanReason = firstLine ? firstLine.replace(/^(error:?\s*)/i, "").slice(0, 50) : "";
      return {
        status: "failed",
        label: cleanReason ? `Failed: ${cleanReason}` : "Failed",
        shortLabel: "Failed",
        explanation: error || "The run terminated due to an unrecoverable failure.",
        iconName: "failed",
      };
    }

    case "cancelled": {
      return {
        status: "cancelled",
        label: "Stopped by you",
        shortLabel: "Stopped",
        explanation: "The run was stopped. Generated changes remain preserved in the isolated worktree.",
        iconName: "cancelled",
      };
    }

    default: {
      return {
        status,
        label: String(status),
        shortLabel: String(status),
        explanation: "",
        iconName: "default",
      };
    }
  }
}
