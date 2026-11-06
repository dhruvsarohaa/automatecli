// The only view of a SWE-bench instance that the agent, the loop's checks and the task text are built from.
// It has six fields. A dataset row is reduced to them by picking, never by deleting, so a field that is added to the
// dataset later cannot reach an agent. Nothing in this file names any other field of the dataset.
import { createHash } from "node:crypto";

export const AGENT_FIELDS = ["instance_id", "repo", "base_commit", "problem_statement", "version", "environment_setup_commit"] as const;

export type AgentInstance = Readonly<{
  instanceId: string;
  repo: string;
  baseCommit: string;
  problemStatement: string;
  version: string;
  environmentSetupCommit: string;
}>;

const INSTANCE_ID = /^[A-Za-z0-9_.-]+__[A-Za-z0-9_.-]+-\d+$/;
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const SHA = /^[0-9a-f]{40}$/;

export class DatasetError extends Error {}

const text = (row: Record<string, unknown>, field: string): string => {
  const value = row[field];
  if (typeof value === "number" && field === "version") return String(value);
  if (typeof value !== "string") throw new DatasetError(`A dataset row has no usable "${field}".`);
  return value;
};

/** Picks the six allowed fields from a parsed row and checks their shape. Everything else is left behind. */
export function toAgentView(row: unknown): AgentInstance {
  if (!row || typeof row !== "object" || Array.isArray(row)) throw new DatasetError("A dataset row is not an object.");
  const source = row as Record<string, unknown>;
  const instanceId = text(source, "instance_id"), repo = text(source, "repo"), baseCommit = text(source, "base_commit");
  const problemStatement = text(source, "problem_statement"), version = text(source, "version"), environmentSetupCommit = text(source, "environment_setup_commit");
  if (!INSTANCE_ID.test(instanceId)) throw new DatasetError(`"${instanceId}" is not an instance id.`);
  if (!REPO.test(repo)) throw new DatasetError(`${instanceId}: "${repo}" is not a repository name.`);
  if (!SHA.test(baseCommit)) throw new DatasetError(`${instanceId}: base_commit is not a full commit hash.`);
  if (!SHA.test(environmentSetupCommit)) throw new DatasetError(`${instanceId}: environment_setup_commit is not a full commit hash.`);
  if (!problemStatement.trim()) throw new DatasetError(`${instanceId}: the problem statement is empty.`);
  return Object.freeze({ instanceId, repo, baseCommit, problemStatement, version, environmentSetupCommit });
}

/** The one fixed template around the problem statement. Its hash is recorded in every run record. */
export const TASK_TEMPLATE = [
  "Resolve the following issue in the repository {repo} by changing its code.",
  "Make the smallest change that fixes the problem. Do not edit existing tests to make them pass.",
  "",
  "Issue:",
  "{problem}",
].join("\n");
export const TASK_TEMPLATE_SHA256 = createHash("sha256").update(TASK_TEMPLATE).digest("hex");

/** The task text the app's Workflow receives. Built from the agent view only. */
export const agentTask = (instance: AgentInstance): string => TASK_TEMPLATE.replace("{repo}", () => instance.repo).replace("{problem}", () => instance.problemStatement.trim());
