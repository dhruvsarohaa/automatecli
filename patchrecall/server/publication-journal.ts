import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import type { Run } from "./types";
import { z } from "zod";

const sha = z.string().regex(/^[a-f0-9]{40,64}$/);
const command = z.object({ command: z.string().min(1), args: z.array(z.string()) }).passthrough();
const check = z.object({ command, code: z.number().int().nullable(), output: z.string(), at: z.string(), commitSha: sha.optional(), error: z.string().optional() }).passthrough();
const phase = z.object({ id: z.string(), status: z.enum(["pending", "running", "done", "failed", "skipped"]), detail: z.string() }).passthrough();
const evidence = z.object({
  runId: z.string().min(1), candidateSha: sha, baseSha: sha, checks: z.array(check), reviewedSha: z.string(), findings: z.array(z.object({ id: z.string(), file: z.string(), body: z.string() }).passthrough()), phases: z.array(phase),
  baseline: z.object({ startedAt: z.string(), plan: z.array(command), checks: z.array(check) }).passthrough().optional(),
  reviewError: z.string().optional(), reviewEvidence: z.object({ engine: z.string(), commit: sha, coverage: z.enum(["complete", "incomplete"]), files: z.array(z.string()) }).passthrough().optional(),
  integrity: z.object({ baseSha: sha, candidateSha: sha, flags: z.array(z.object({ file: z.string(), kind: z.enum(["test_deleted", "test_renamed", "assertions_removed", "tests_skipped", "test_config_changed"]), reason: z.string() }).passthrough()) }).passthrough().optional(),
}).passthrough();

export type PublicationStage = "intent" | "prepared" | "branch-confirmed" | "pr-confirmed" | "complete" | "reconciliation-required";
export type PublicationEvidence = Pick<Run, "candidateSha" | "baseSha" | "checks" | "baseline" | "reviewedSha" | "reviewEvidence" | "reviewError" | "integrity" | "findings" | "phases"> & { runId: string };
export type PublicationOperation = {
  version: 1; id: string; runId: string; projectId: string; mode: "publish" | "update"; parentRunId?: string;
  stage: PublicationStage; resumeStage?: Exclude<PublicationStage, "reconciliation-required">; error?: string;
  createdAt: string; updatedAt: string; expiresAt: string; digest?: string;
  candidateSha: string; tree: string; parentSha: string; sha?: string;
  upstream: string; base: string; remoteBaseSha: string; owner: string; branch: string; expectedHead: string | null;
  actor: string; identity: { name: string; email: string }; policyDigest: string; policyConfirmed?: boolean; claSigned?: boolean;
  title: string; body: string; signOff?: string; needsFork: boolean; evidence?: PublicationEvidence;
  effectsStartedAt?: string;
  pull?: { url: string; number: number; openedAt: string }; completedAt?: string;
};

export function operationDigest(operation: PublicationOperation): string {
  const { id, runId, projectId, mode, parentRunId, candidateSha, tree, parentSha, sha, upstream, base, remoteBaseSha, owner, branch, expectedHead,
    actor, identity, policyDigest, policyConfirmed, claSigned, title, body, signOff, expiresAt } = operation;
  return createHash("sha256").update(JSON.stringify({ id, runId, projectId, mode, parentRunId, candidateSha, tree, parentSha, sha, upstream, base, remoteBaseSha,
    owner, branch, expectedHead, actor, identity, policyDigest, policyConfirmed, claSigned, title, body, signOff, expiresAt })).digest("hex");
}

/** Separate from state.json: confirmed external effects survive a failed application snapshot save. */
export class PublicationJournal {
  constructor(readonly directory: string) {}
  private file(runId: string) {
    if (!/^[\w-]+$/.test(runId)) throw new Error("Invalid publication run identity.");
    return path.join(this.directory, "contributions", `${runId}.operation.json`);
  }
  async read(runId: string): Promise<PublicationOperation | undefined> {
    let text: string;
    try { text = await readFile(this.file(runId), "utf8"); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; }
    let value: any;
    try { value = JSON.parse(text); }
    catch { throw new Error("Publication operation file is not valid JSON, possibly from an interrupted write. Its file is preserved; recover the journal before retrying."); }
    if (value?.version !== 1) throw new Error("This publication operation uses an unsupported version. Its file is preserved; update AutomateCLI before retrying.");
    const hashes = [value.candidateSha, value.tree, value.parentSha, value.remoteBaseSha, ...(value.sha ? [value.sha] : [])];
    if (value.runId !== runId || !hashes.every(hash => typeof hash === "string" && /^[a-f0-9]{40,64}$/.test(hash)) ||
      !["intent", "prepared", "branch-confirmed", "pr-confirmed", "complete", "reconciliation-required"].includes(value.stage) ||
      !/^[\w.-]+\/[\w.-]+$/.test(value.upstream) || !/^[\w-]+$/.test(value.owner) || !/^[\w-]+$/.test(value.actor) ||
      typeof value.branch !== "string" || !value.branch || typeof value.title !== "string" || typeof value.body !== "string" ||
      value.expectedHead !== null && (typeof value.expectedHead !== "string" || !/^[a-f0-9]{40,64}$/.test(value.expectedHead)) ||
      !value.identity || typeof value.identity.name !== "string" || typeof value.identity.email !== "string" ||
      !Number.isFinite(Date.parse(value.expiresAt)) || !Number.isFinite(Date.parse(value.createdAt))) {
      throw new Error("Publication operation is malformed. Its file is preserved; recover the journal before retrying.");
    }
    if (value.evidence !== undefined && !evidence.safeParse(value.evidence).success) throw new Error("Publication evidence is malformed. Its journal is preserved; recover it before retrying.");
    if (!["publish", "update"].includes(value.mode) || typeof value.projectId !== "string" || !/^[\w-]+$/.test(value.id) || typeof value.base !== "string" || typeof value.policyDigest !== "string" ||
      typeof value.needsFork !== "boolean" || value.digest !== undefined && !/^[a-f0-9]{64}$/.test(value.digest) ||
      value.pull !== undefined && (typeof value.pull?.url !== "string" || !Number.isInteger(value.pull?.number) || value.pull.number <= 0 || typeof value.pull?.openedAt !== "string") ||
      value.stage === "complete" && (!value.sha || !value.evidence || !value.digest || !value.pull || typeof value.completedAt !== "string")) {
      throw new Error("Publication operation metadata is malformed. Its journal is preserved; recover it before retrying.");
    }
    return value as PublicationOperation;
  }
  async write(operation: PublicationOperation): Promise<void> {
    const file = this.file(operation.runId);
    await mkdir(path.dirname(file), { recursive: true });
    const temporary = `${file}.${randomUUID()}.tmp`;
    const handle = await open(temporary, "wx", 0o600);
    try {
      try { await handle.writeFile(JSON.stringify(operation, null, 2)); await handle.sync(); }
      finally { await handle.close(); }
      await rename(temporary, file);
    } catch (error) { await rm(temporary, { force: true }).catch(() => {}); throw error; }
  }
  async archive(operation: PublicationOperation) {
    await rename(this.file(operation.runId), path.join(this.directory, "contributions", `${operation.runId}.${operation.id}.operation.archived.json`));
  }
}
