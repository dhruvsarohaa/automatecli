import { z } from "zod";
import { candidateIdentitySchema, type CandidateEvidence } from "./schemas";

export const RUNNER_COMMIT_MESSAGE = "fix: AutomateCLI repair";
export const RUNNER_COMMIT_EVIDENCE_TYPE = "application/vnd.automatecli.runner-candidate+json";
const signature = "AutomateCLI <automatecli@localhost>";
const gitDate = z.string().regex(/^\d{1,16} [+-](?:[01]\d|2[0-3])[0-5]\d$/);
export const runnerCommitHandoff = z.strictObject({ version: z.literal(1), authorDate: gitDate, committerDate: gitDate });
export type RunnerCommitHandoff = z.infer<typeof runnerCommitHandoff>;

export function runnerCommitBytes(identity: CandidateEvidence["candidate"], handoff: RunnerCommitHandoff) {
  const { treeHash, baseSha } = candidateIdentitySchema.parse(identity);
  return Buffer.from(`tree ${treeHash}\nparent ${baseSha}\nauthor ${signature} ${handoff.authorDate}\ncommitter ${signature} ${handoff.committerDate}\n\n${RUNNER_COMMIT_MESSAGE}\n`);
}

/** Only dates are transferred. Task text, signatures and arbitrary headers cannot enter the handoff. */
export function readRunnerCommitHandoff(bytes: Buffer, identity: CandidateEvidence["candidate"]) {
  const lines = bytes.toString("utf8").split("\n");
  const handoff = runnerCommitHandoff.safeParse({ version: 1, authorDate: lines[2]?.slice(`author ${signature} `.length),
    committerDate: lines[3]?.slice(`committer ${signature} `.length) });
  return handoff.success && bytes.equals(runnerCommitBytes(identity, handoff.data)) ? handoff.data : undefined;
}
