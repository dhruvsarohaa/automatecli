import type { Store } from "../store";
import type { Run } from "../types";
import { git, redact } from "../process";
import { executeProject } from "../project-execution";
import { generateText, type TextGenerator } from "../text-model";
import { RepositoryConflictError, type ExecutionPorts, type RunEventSink } from "../ports";
import { coordinatorFor, LocalProjectRepository, LocalRunRepository, revisionOf } from "./local-repositories";
import { LocalArtifactStore } from "./local-artifacts";
import { LocalSecretResolver, type LocalSecretFallback } from "./local-secrets";

export type LocalExecutionOptions = Partial<ExecutionPorts> & { secretValues?: Readonly<Record<string, string | undefined>>; legacySecretFallback?: LocalSecretFallback; textGenerator?: TextGenerator };
export function createLocalExecutionPorts(store: Store, overrides: LocalExecutionOptions = {}): ExecutionPorts {
  const coordinator = coordinatorFor(store), secrets = overrides.secrets ?? new LocalSecretResolver(store.directory, overrides.secretValues, overrides.legacySecretFallback ?? overrides.secretValues === undefined);
  const queued = new WeakSet<Run["events"][number]>();
  const events: RunEventSink = { append: (runId, event, options = {}) => {
    // Capture trusted compatibility identity before yielding: a streaming burst can
    // evict the entry from the live 120-event tail while this append waits to drain.
    const compatibilityRun = options.alreadyRecorded ? store.data.runs.find(run => run.id === runId) : undefined;
    const compatibilityEvent = compatibilityRun?.events.find(item => item === event)
      ?? compatibilityRun?.events.findLast(item => item.at === event.at && item.phase === event.phase && item.message === event.message);
    return coordinator.serialize(async () => {
    store.assertWritable(); coordinator.assertAllAdmissions();
    const run = store.data.runs.find(run => run.id === runId);
    if (!run || options.expectedRevision !== undefined && options.expectedRevision !== revisionOf(run)) throw new RepositoryConflictError("run", runId, options.expectedRevision ?? null, run ? revisionOf(run) : null);
    let recorded: Run["events"][number];
    if (options.alreadyRecorded) {
      if (!compatibilityEvent || run !== compatibilityRun) throw Error("A compatibility event must already exist on the live run when submitted.");
      recorded = compatibilityEvent;
    } else {
      recorded = { ...structuredClone(event), message: redact(event.message).slice(-16_000) };
      coordinator.validate({ ...store.data, runs: store.data.runs.map(item => item.id === runId ? { ...item, events: [...item.events, recorded] } : item) });
      run.events.push(recorded); run.updatedAt = recorded.at; run.revision = revisionOf(run) + 1; store.data.revision = (store.data.revision ?? 0) + 1;
    }
    if (!queued.has(recorded)) { store.queueEvent(run, recorded); queued.add(recorded); }
    if (run.events.length > 120) run.events.splice(0, run.events.length - 120);
    if (options.immediate) await coordinator.flush(run);
    return coordinator.snapshot(run);
    });
  } };
  const text = overrides.textGenerator ?? generateText;
  return {
    runs: overrides.runs ?? new LocalRunRepository(coordinator), projects: overrides.projects ?? new LocalProjectRepository(coordinator), artifacts: overrides.artifacts ?? new LocalArtifactStore(store.directory), secrets,
    model: overrides.model ?? { generate: (settings, prompt, signal, options) => text(structuredClone(settings), prompt, signal, { ...options, resolveSecret: reference => secrets.resolve(reference) }) },
    git: overrides.git ?? { run: (cwd, args, signal) => git(cwd, [...args], signal) },
    checks: overrides.checks ?? { execute: (command, project, worktree, options) => executeProject(structuredClone(command), structuredClone(project), worktree, options) },
    events: overrides.events ?? events,
    persistence: overrides.persistence ?? { flush: run => coordinator.serialize(() => coordinator.flush(run)), schedule: delayMs => { store.assertWritable(); coordinator.assertAllAdmissions(); store.scheduleSave(delayMs); } },
  };
}
