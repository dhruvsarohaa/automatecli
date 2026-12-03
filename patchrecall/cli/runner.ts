import { randomBytes } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { runnerBinding, runnerLabel, runnerTaskReference, type RunnerBinding, type RunnerPairingIdentity } from "../server/protocol/runner";
import { feedbackSelection, stagedFeedbackSource, type StagedFeedbackSource } from "../server/protocol/publication-feedback";
import { followUpTask } from "../server/contribution-status";
import { claimFileLock } from "../server/store-lock";
import { maintainRunnerPresence, parsePairingCode, RunnerClient, RunnerRequestError } from "./runner-client";
import { runnerVaultKey, systemRunnerVault, type RunnerVault } from "./runner-vault";
import { runnerDataDirectory, readRunnerPolicy, readStagedTask, RunnerPolicyError, runnerExecutionTemplate, stagedRepository, stageRunnerTask } from "./runner-policy";

const usage = ["AutomateCLI customer runner", "",
  "  runner doctor   [--policy <file> --alias <name>]",
  "  runner pairing  --origin <https-origin> --workspace <uuid> --label <name>",
  "  runner register --origin <https-origin>",
  "  runner status   --origin <https-origin> --workspace <uuid> --device <uuid>",
  "  runner feedback --origin <https-origin> --workspace <uuid> --device <uuid> --publication <uuid>",
  "  runner stage    --origin <https-origin> --workspace <uuid> --device <uuid> --policy <file> --alias <name> [--share-candidate]",
  "  runner stage    <stage flags> --publication <uuid> --feedback-id <id> [--feedback-id <id>]",
  "  runner template --origin <https-origin> --workspace <uuid> --device <uuid> --policy <file> --run <uuid> --tenant <uuid>",
  "  runner draft    --origin <https-origin> --workspace <uuid> --device <uuid> --policy <file> --run <uuid>",
  "  runner submit   --origin <https-origin> --workspace <uuid> --device <uuid> --policy <file> --run <uuid>",
  "  runner start    --origin <https-origin> --workspace <uuid> --device <uuid> [--policy <file>] [--once] [--share-candidate]",
  "  runner apply    --origin <https-origin> --workspace <uuid> --device <uuid> --policy <file> --run <uuid> --job <uuid> --attempt <uuid> --candidate <sha>",
  "  runner recoveries <apply selection flags>",
  "  runner recover  <apply selection flags> --operation <uuid> --revision <number> --digest <sha256>",
  "  runner revoke   --origin <https-origin> --workspace <uuid> --device <uuid>", "",
  "Stage reads the task locally. Draft registers its opaque reference for browser review. Submit queues it directly.",
  "Draft and submit read a workspace access token from stdin.",
  "Start uses presence-only mode unless you provide an execution policy. Execution accepts only tasks staged on this runner.",
  "With --share-candidate on stage and start, the runner sends the exact Git diff and verification evidence to the paired workspace.",
  "Apply asks you to confirm the candidate SHA before creating a local Git branch or updating an imported folder."].join("\n");

async function withRegistrationLock<T>(key: string, fn: () => Promise<T>) {
  const directory = path.join(homedir(), ".automatecli", "runner-locks");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const release = await claimFileLock(path.join(directory, `${key}.lock`), 500, false);
  try { return await fn(); }
  finally { await release(); }
}

export async function registerRunner(client: RunnerClient, vault: RunnerVault, code: string,
  confirm: (identity: RunnerPairingIdentity) => Promise<string>, lock = withRegistrationLock) {
  const inspected = await client.inspect(code);
  if (await confirm(inspected) !== inspected.workspaceId) throw new Error("Workspace confirmation did not match.");
  const binding = { workspaceId: inspected.workspaceId, deviceId: inspected.deviceId };
  const key = runnerVaultKey(client.origin, binding);
  return lock(key, async () => {
    const existing = await vault.read(key);
    const credential = existing ?? randomBytes(32).toString("hex");
    if (!existing) await vault.write(key, credential);
    // Keep the credential if a connection closes after the server commits.
    try { await client.redeem(code, binding, credential); }
    catch (error) {
      if (!(error instanceof RunnerRequestError)) throw error;
      try { return await client.presence(binding, credential, "status"); }
      catch { throw error; }
    }
    return client.presence(binding, credential, "status");
  });
}

function print(value: unknown) { process.stdout.write(`${JSON.stringify(value)}\n`); }

export const loadRunnerExecution = () => import("./runner-execute");

async function interact<T>(operation: (ask: (prompt: string) => Promise<string>) => Promise<T>): Promise<T> {
  const muted = new Writable({ write(_chunk, _encoding, callback) { callback(); } });
  const reader = createInterface({ input: process.stdin, output: muted, terminal: Boolean(process.stdin.isTTY), historySize: 0 });
  const lines = reader[Symbol.asyncIterator]();
  try {
    return await operation(async prompt => {
      process.stderr.write(`${prompt}\n`);
      const line = await lines.next();
      if (line.done || !line.value || line.value.length > 4096) throw new Error("A valid input line is required.");
      return line.value.trim();
    });
  } finally { reader.close(); muted.end(); }
}

async function main(args: string[]) {
  const { positionals, values } = parseArgs({ args, allowPositionals: true, options: {
    help: { type: "boolean", short: "h" }, origin: { type: "string" }, workspace: { type: "string" }, device: { type: "string" }, label: { type: "string" },
    policy: { type: "string" }, alias: { type: "string" }, run: { type: "string" }, tenant: { type: "string" }, once: { type: "boolean" }, "share-candidate": { type: "boolean" },
    job: { type: "string" }, attempt: { type: "string" }, candidate: { type: "string" },
    operation: { type: "string" }, revision: { type: "string" }, digest: { type: "string" }, publication: { type: "string" }, "feedback-id": { type: "string", multiple: true },
  } });
  const [command] = positionals;
  if (!command || values.help) { process.stdout.write(`${usage}\n`); return; }
  if (positionals.length !== 1) throw new Error("Run the runner with --help for command usage.");
  if (values["share-candidate"] && (!values.policy || !["stage", "start"].includes(command))) throw new RunnerPolicyError("Use --share-candidate with a local policy on stage or start.");
  if (values.publication && command !== "feedback" && command !== "stage" || values["feedback-id"] && (command !== "stage" || !values.publication)) {
    throw new RunnerPolicyError("Use --publication on feedback or stage and select feedback IDs on stage.");
  }
  if (command === "doctor") {
    if (Boolean(values.policy) !== Boolean(values.alias)) throw new RunnerPolicyError("Select both a runner policy and an alias, or omit both.");
    const policy = values.policy ? await readRunnerPolicy(values.policy) : undefined;
    const entry = policy?.repositories.find(item => item.alias === values.alias);
    if (policy && !entry) throw new RunnerPolicyError("Select a configured local repository alias.");
    const { runnerDoctor } = await import("./runner-doctor");
    const report = await runnerDoctor(entry);
    print(report);
    if (!report.ok) process.exitCode = 1;
    return;
  }
  if (!values.origin || !["pairing", "register", "status", "feedback", "stage", "template", "draft", "submit", "start", "apply", "recoveries", "recover", "revoke"].includes(command)) throw new Error("Run the runner with --help for command usage.");
  const client = new RunnerClient(values.origin);
  if (command === "pairing") {
    const workspace = runnerBinding.shape.workspaceId.parse(values.workspace), label = runnerLabel.parse(values.label);
    await interact(async ask => print(await client.issue(workspace, label, await ask("Enter the workspace owner access token."))));
    return;
  }
  const vault = systemRunnerVault();
  if (command === "register") {
    await interact(async ask => {
      const code = await ask("Enter the one-use pairing code."), { deviceId } = parsePairingCode(code);
      const status = await registerRunner(client, vault, code, async function confirm(identity) {
        const name = identity.workspaceName.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, " ").slice(0, 160);
        process.stderr.write(`Workspace ${JSON.stringify(name)} at ${client.origin}\nWorkspace ID ${identity.workspaceId}\nDevice ID ${deviceId}\n`);
        return ask("Enter the workspace ID to confirm this connection.");
      });
      print(status);
    });
    return;
  }
  const binding = runnerBinding.parse({ workspaceId: values.workspace, deviceId: values.device });
  const key = runnerVaultKey(client.origin, binding);
  if (command === "revoke") {
    await interact(async ask => {
      const owner = await ask("Enter the workspace owner access token.");
      const result = await client.revoke(binding, owner);
      print(result);
      await withRegistrationLock(key, () => vault.remove(key));
    });
    return;
  }
  if (command === "apply" || command === "recoveries" || command === "recover") {
    if (!values.policy) throw new Error("Select a local runner policy.");
    if (command === "apply" && !await vault.read(key)) throw new RunnerPolicyError("Register this runner before applying a candidate.");
    const { applyRunnerCandidate, recoverRunnerFolder } = await import("./runner-apply");
    const directory = await runnerDataDirectory(client.origin, binding), policy = await readRunnerPolicy(values.policy);
    const selected = { runId: values.run, jobId: values.job, attemptId: values.attempt, candidateSha: values.candidate };
    if (command === "recoveries") { print(await recoverRunnerFolder(directory, binding, policy, selected)); return; }
    await interact(async ask => {
      if (command === "apply") {
        const result = await applyRunnerCandidate(directory, binding, policy, selected, target => ask(
          `${target.branch ? `Create local branch ${target.branch} in` : "Apply the verified edits to"} ${JSON.stringify(target.root)}.\nEnter the full candidate SHA ${target.candidateSha} to approve.`));
        print(result);
        if ("status" in result && result.status !== "applied") process.exitCode = 1;
      } else {
        const result = await recoverRunnerFolder(directory, binding, policy, selected, { operationId: values.operation,
          expectedRevision: Number(values.revision), expectedDigest: values.digest, confirm: digest => ask(`Enter the recovery digest ${digest} to approve restoring eligible folder files.`) });
        print(result);
        if (Array.isArray(result) || result.status !== "restored") process.exitCode = 1;
      }
    });
    return;
  }
  const credential = await vault.read(key);
  if (!credential) throw new Error("Register this runner before connecting it.");
  if (command === "feedback") {
    if (!values.publication) throw new RunnerPolicyError("Select a completed publication ID.");
    const publicationId = values.publication;
    await interact(async ask => print(await client.feedback(binding, await ask("Enter the workspace access token."), publicationId)));
    return;
  }
  if (command === "stage" || command === "template" || command === "draft" || command === "submit") {
    if (!values.policy) throw new Error("Select a local runner policy.");
    const policy = await readRunnerPolicy(values.policy), directory = await runnerDataDirectory(client.origin, binding);
    if (command === "template") {
      if (!values.run || !values.tenant) throw new Error("Select a locally staged run and tenant ID.");
      const staged = await readStagedTask(directory, binding, values.run);
      print(runnerExecutionTemplate(values.tenant, staged, stagedRepository(policy, staged)));
      return;
    }
    await interact(async ask => {
      if (command === "stage") {
        const entry = policy.repositories.find(item => item.alias === values.alias);
        if (!entry) throw new Error("Select a configured local repository alias.");
        let task: string, feedback: StagedFeedbackSource | undefined;
        if (values.publication) {
          const selection = feedbackSelection.safeParse(values["feedback-id"]);
          if (!selection.success) throw new RunnerPolicyError("Select one to three distinct feedback IDs.");
          if (entry.source === "folder") throw new RunnerPolicyError("A draft follow-up requires a Git checkout at the confirmed draft head.");
          const receipt = await client.feedback(binding, await ask("Enter the workspace access token."), values.publication);
          if (receipt.projectId !== entry.projectId) throw new RunnerPolicyError("The selected draft belongs to another project.");
          const chosen = selection.data.map(id => {
            const item = receipt.items.find(item => item.id === id && item.status === "actionable");
            if (!item || item.file && !entry.files.includes(item.file)) throw new RunnerPolicyError("Select current actionable feedback within the approved source paths.");
            return { ...item, bot: false };
          });
          feedback = stagedFeedbackSource.parse({ publicationId: receipt.publicationId, grantId: receipt.grantId, repositoryId: receipt.repositoryId,
            pullNumber: receipt.pullNumber, headSha: receipt.headSha, ids: selection.data });
          task = followUpTask({ number: feedback.pullNumber }, { feedback: chosen, ci: { state: "none", failing: [], total: 0 } });
          const consent = values["share-candidate"] ? "This run may share the exact Git diff and verification evidence with the paired workspace.\n" : "";
          if (await ask(`${task}\n${consent}Enter the full draft head SHA ${feedback.headSha} to approve this follow-up.`) !== feedback.headSha) {
            throw new RunnerPolicyError("The follow-up approval did not match the draft head.");
          }
        } else {
          task = await ask(values["share-candidate"]
            ? "Enter the repair task. This run may share the exact Git diff and verification evidence with the paired workspace."
            : "Enter the locally approved repair task. The runner may execute this project's configured Node checks on the generated candidate.");
        }
        const staged = await stageRunnerTask(directory, binding, entry, task, values["share-candidate"], feedback);
        print({ runId: staged.runId, baseSha: staged.baseSha, treeHash: staged.treeHash, projectId: staged.projectId });
      } else {
        if (!values.run) throw new Error("Select a locally staged run ID.");
        const staged = await readStagedTask(directory, binding, values.run);
        const entry = stagedRepository(policy, staged);
        const token = await ask("Enter the workspace access token.");
        const reference = runnerTaskReference(staged);
        if (command === "draft") print(await client.registerStagedDraft(binding, token, staged.runId, staged.projectId, reference));
        else print(await client.submitLocalTask(binding, token, staged.runId, staged.projectId, reference, entry.deadlineSeconds));
      }
    });
    return;
  }
  if (command === "status") { print(await client.presence(binding, credential, "status")); return; }
  const stopped = new AbortController(), stop = () => stopped.abort();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    if (values.policy) {
      const { startRunnerExecution } = await loadRunnerExecution();
      await startRunnerExecution(client, binding, credential, await readRunnerPolicy(values.policy), await runnerDataDirectory(client.origin, binding), stopped.signal, Boolean(values.once), print,
        values["share-candidate"] ? "approved-source" : true);
    } else {
      if (values.once) throw new Error("A one-shot runner invocation requires an execution policy.");
      await maintainRunnerPresence(client, binding, credential, stopped.signal, state => print({ state, mode: "presence" }));
    }
  }
  finally { process.off("SIGINT", stop); process.off("SIGTERM", stop); }
}

export async function runRunner(args: string[]) {
  try { await main(args); }
  catch (error) {
    // Validation/transport exceptions can contain supplied values. Only emit fixed messages.
    process.stderr.write(`${error instanceof RunnerRequestError || error instanceof RunnerPolicyError ? error.message : "Runner command failed. Check the arguments, workspace confirmation and OS credential vault."}\n`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await runRunner(process.argv.slice(2));
