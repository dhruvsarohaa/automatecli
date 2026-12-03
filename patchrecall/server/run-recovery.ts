import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { runAdmissionDigest } from "./domain/run-configuration";
import type { ArtifactStore } from "./ports";
import type { Command, Run } from "./types";

export type RecoveryStage = "prepare" | "setup" | "baseline" | "context" | "edit" | "commit" | "validate" | "review";
export type ExecutionRecovery = {
  version: 1; decision: "available" | "blocked"; stage: RecoveryStage; operationId: string;
  attempt: number; identity?: string; setupIndex?: number; phaseIndex?: number; reason: string; at: string;
};
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const stage = z.enum(["prepare", "setup", "baseline", "context", "edit", "commit", "validate", "review"]);
const operationSchema = z.object({
  id: z.string().uuid(), stage, attempt: z.number().int().nonnegative(),
  status: z.enum(["running", "succeeded", "failed"]), startedAt: z.string(), finishedAt: z.string().optional(),
  planSha256: digest, beforeIdentity: digest.optional(), afterIdentity: digest.optional(),
  setupIndex: z.number().int().nonnegative().optional(), phaseIndex: z.number().int().nonnegative().optional(),
  candidateSha: z.string().optional(), phaseStatus: z.enum(["applied", "no-change-needed"]).optional(),
  phaseReceiptId: z.string().optional(), resultArtifact: z.string().optional(), reason: z.string().optional(),
}).strict();
const journalSchema = z.object({ version: z.literal(1), runId: z.string(), admissionSha256: digest, operations: z.array(operationSchema).max(2048) }).strict();
export type RecoveryOperation = z.infer<typeof operationSchema>;
export type ExecutionJournal = z.infer<typeof journalSchema>;
const journalName = "execution-journal.json";

/** Pin the planned targets and requirements without freezing their mutable outcomes. */
export function phasePlanDigest(run: Run): string {
  return createHash("sha256").update(JSON.stringify((run.implementationPhases || []).map(phase => ({
    id: phase.id, number: phase.number, title: phase.title, description: phase.description,
    dependencies: phase.dependencies, permittedFiles: phase.permittedFiles, acceptanceCriteria: phase.acceptanceCriteria,
  })))).digest("hex");
}
export function recoveryAdmissionDigest(run: Run) { return runAdmissionDigest(run, Boolean(run.baseline?.plan)); }
export async function readExecutionJournal(artifacts: ArtifactStore, run: Run): Promise<ExecutionJournal | undefined> {
  let bytes: Uint8Array;
  try { bytes = await artifacts.read(run.id, journalName); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; }
  const journal = journalSchema.parse(JSON.parse(Buffer.from(bytes).toString("utf8")));
  if (journal.runId !== run.id || journal.admissionSha256 !== recoveryAdmissionDigest(run)) throw Error("The saved execution admission changed. Recovery was refused; its original journal and candidate are preserved.");
  return journal;
}
export async function beginRecoveryOperation(artifacts: ArtifactStore, run: Run, stage: RecoveryStage, beforeIdentity: string | undefined, indices: { setupIndex?: number; phaseIndex?: number } = {}) {
  const journal = await readExecutionJournal(artifacts, run) || { version: 1 as const, runId: run.id, admissionSha256: recoveryAdmissionDigest(run), operations: [] };
  if (journal.operations.length >= 2048) throw Error("This run reached its recovery journal limit. Its evidence is retained; start a new run.");
  const operation: RecoveryOperation = { id: randomUUID(), stage, attempt: run.attempt, status: "running", startedAt: new Date().toISOString(), planSha256: phasePlanDigest(run), beforeIdentity, ...indices };
  journal.operations.push(operation);
  // ArtifactStore.write replaces metadata atomically after syncing its temporary file.
  await artifacts.write(run.id, journalName, JSON.stringify(journal, null, 2));
  return { journal, operation };
}
export async function finishRecoveryOperation(artifacts: ArtifactStore, run: Run, receipt: { journal: ExecutionJournal; operation: RecoveryOperation }, afterIdentity: string | undefined, outcome: Partial<Pick<RecoveryOperation, "candidateSha" | "phaseStatus" | "phaseReceiptId" | "resultArtifact" | "reason">> = {}, error?: unknown) {
  Object.assign(receipt.operation, outcome, { status: error ? "failed" : "succeeded", afterIdentity, finishedAt: new Date().toISOString() });
  await artifacts.write(run.id, journalName, JSON.stringify(receipt.journal, null, 2));
}

/** Startup only offers a continuation. It never launches commands or trusts partial effects. */
export function decideExecutionRecovery(run: Run, journal: ExecutionJournal, actualIdentity: string | undefined, setup: Command[], worktreeClean = false): ExecutionRecovery {
  const operation = journal.operations.at(-1);
  if (!operation) throw Error("The execution journal contains no durable operation.");
  const result: ExecutionRecovery = { version: 1, decision: "available", stage: operation.stage, operationId: operation.id, attempt: operation.attempt,
    identity: actualIdentity, setupIndex: operation.setupIndex, phaseIndex: operation.phaseIndex, at: new Date().toISOString(), reason: "The preserved execution identity is valid. Resume explicitly to continue." };
  const block = (reason: string) => ({ ...result, decision: "blocked" as const, reason });
  if (journal.runId !== run.id || journal.admissionSha256 !== recoveryAdmissionDigest(run)) return block("The saved admission or configured check plan changed. Start a new run; the preserved candidate was not touched.");
  if (operation.planSha256 !== phasePlanDigest(run)) return block("The implementation plan changed after the execution intent. Recovery cannot replay different requirements or targets.");
  if (operation.attempt !== run.attempt) return block("The saved attempt differs from the durable execution intent. Inspect the retained diagnostics before starting a new run.");
  const expected = operation.status === "succeeded" ? operation.afterIdentity : operation.beforeIdentity;
  if (operation.stage === "prepare" && !operation.beforeIdentity && operation.status !== "succeeded") {
    if (actualIdentity && !worktreeClean) return block("Worktree preparation stopped with unexpected source changes. Inspect it before starting a new run.");
    return { ...result, stage: actualIdentity ? "setup" : "prepare", setupIndex: 0, reason: "Preparation can continue from the owned worktree at the admitted base revision." };
  }
  if (!expected || actualIdentity !== expected) return block("The candidate changed after the durable checkpoint or during an interrupted mutation. Recovery was refused; inspect the preserved worktree and receipts.");
  if (operation.status === "failed" && operation.afterIdentity !== operation.beforeIdentity) return block("The failed operation changed source. Recovery cannot replay a partially applied edit; inspect the retained worktree and receipts.");
  if (operation.stage === "prepare") return { ...result, stage: "setup", setupIndex: 0 };
  if (operation.stage === "setup") {
    const index = operation.setupIndex ?? 0;
    if (operation.status === "succeeded") return { ...result, setupIndex: index + 1, reason: "Completed setup commands are retained. Continue with the next configured command." };
    if (setup[index]?.restartPolicy !== "rerun") return block("Setup stopped before its result was durable. This command has no declared rerun policy; arbitrary setup effects may not be idempotent. Inspect them and start a new run.");
    return { ...result, reason: "The configured rerun policy permits replaying this interrupted setup command. Completed commands will be skipped." };
  }
  if (operation.stage === "baseline" || operation.stage === "context") return { ...result, stage: "baseline", reason: "Baseline checks and context will be rerun against the unchanged admitted source." };
  if (operation.stage === "edit") {
    if (operation.status === "succeeded") return operation.phaseIndex === undefined
      ? { ...result, stage: "commit", reason: "The edit result is durable. Resume with candidate capture and fresh checks/review." }
      : { ...result, phaseIndex: operation.phaseIndex + 1, reason: "The completed phase result is durable. Continue with the next phase, then run fresh checks and review." };
    return { ...result, reason: "The edit stopped with source unchanged. Resume explicitly to replay only this edit or phase." };
  }
  if (operation.stage === "commit" && operation.status !== "succeeded") return { ...result, reason: "Candidate capture stopped before changing its identity. Resume explicitly to capture it again." };
  return { ...result, stage: "validate", reason: "Candidate checks and review are invalidated after interruption. Resume explicitly to rerun both for this exact candidate." };
}

export function invalidateRecoveryEvidence(run: Run) {
  run.checks = []; run.findings = []; run.reviewedSha = "";
  delete run.reviewEvidence; delete run.reviewError; delete run.integrity;
  if (run.verify) delete run.verify.verdict;
  for (const phase of run.implementationPhases || []) {
    delete phase.validation;
    if (phase.status === "verified" || phase.status === "validating") phase.status = "applied";
  }
  for (const id of ["validate", "review"] as const) {
    const phase = run.phases.find(item => item.id === id);
    if (phase) Object.assign(phase, { status: "pending", detail: "Recovery requires fresh candidate checks and review" });
  }
}
