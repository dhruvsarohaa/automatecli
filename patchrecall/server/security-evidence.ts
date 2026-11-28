import type { CheckResult, Command } from "./types";

/** Immutable input shared by local and future networked runners. Contains no executable customer input. */
export type DependencySource = {
  lockfile: "package-lock.json"; lockfileSha256: string; manifestSha256: string;
  revision?: string; capturedAt: string;
};
export type PinnedAdvisory = { id: string; package: string; range: string; title: string; severity: string; url?: string };
export type AdvisorySnapshot = {
  sha256: string; reportSha256: string; capturedAt: string; reportVersion: 2;
  advisories: PinnedAdvisory[]; packages: Record<string, string[]>;
};
export type FindingCheckCapability = {
  id: "npm-advisory-check"; version: 1; package: string;
  source: DependencySource; snapshot: AdvisorySnapshot;
};
export type FindingReceipt = {
  capability: "npm-advisory-check"; version: 1; package: string; snapshotSha256: string;
  lockfileSha256: string; manifestSha256: string; status: "affected" | "resolved" | "unavailable";
  affected: { package: string; version: string; path: string; advisory: string }[];
  detail?: string;
};
export const FINDING_RECEIPT_PREFIX = "AUTOMATECLI_FINDING_EVIDENCE ";
export const isFindingCheck = (command: Command) => command.runnerCapability?.id === "npm-advisory-check";

function receipt(check: CheckResult): FindingReceipt | undefined {
  const rows = (check.output || "").split(/\r?\n/).filter(line => line.startsWith(FINDING_RECEIPT_PREFIX));
  if (rows.length !== 1) return undefined;
  try {
    const value = JSON.parse(rows[0].slice(FINDING_RECEIPT_PREFIX.length));
    return value && value.capability === "npm-advisory-check" && value.version === 1
      && typeof value.package === "string" && typeof value.snapshotSha256 === "string"
      && typeof value.lockfileSha256 === "string" && typeof value.manifestSha256 === "string"
      && ["affected", "resolved", "unavailable"].includes(value.status) && Array.isArray(value.affected)
      && value.affected.every((item: unknown) => item && typeof item === "object"
        && ["package", "version", "path", "advisory"].every(key => typeof (item as Record<string, unknown>)[key] === "string"))
      ? value : undefined;
  } catch { return undefined; }
}
function read(check: CheckResult) {
  const capability = check.command.runnerCapability;
  if (!capability || !isFindingCheck(check.command)) return {};
  const evidence = receipt(check);
  const error = !evidence || evidence.package !== capability.package || evidence.snapshotSha256 !== capability.snapshot.sha256
    ? "The dependency checker did not return evidence for the pinned advisory snapshot."
    : check.error || evidence.status === "unavailable" ? evidence.detail || "The pinned dependency finding could not be checked." : undefined;
  return { capability, evidence, error };
}
/** A baseline pass is insufficient: the frozen finding must actually reproduce on the scanned source. */
export function findingBaselineProblem(check: CheckResult): string | undefined {
  const { capability, evidence, error } = read(check);
  if (!capability) return undefined;
  if (error) return error;
  if (check.code !== 1 || evidence!.status !== "affected" || !evidence!.affected.length)
    return "The security finding did not reproduce at baseline; scan the intended base revision before requesting its repair.";
  if (evidence!.lockfileSha256 !== capability.source.lockfileSha256 || evidence!.manifestSha256 !== capability.source.manifestSha256)
    return "The security baseline differs from the lockfile or manifest that produced the finding; scan the intended base revision again.";
}
/** A zero exit alone cannot turn an unavailable checker or refreshed advisory feed into a fixed-finding claim. */
export function findingCandidateProblem(check: CheckResult): string | undefined {
  const { capability, evidence, error } = read(check);
  if (!capability) return undefined;
  if (error) return error;
  if (check.code !== 0 || evidence!.status !== "resolved" || evidence!.affected.length)
    return "The candidate still contains versions affected by the pinned advisory snapshot.";
  if (!/^[a-f0-9]{64}$/.test(evidence!.lockfileSha256) || !/^[a-f0-9]{64}$/.test(evidence!.manifestSha256))
    return "The dependency checker did not identify the candidate lockfile and manifest.";
}
