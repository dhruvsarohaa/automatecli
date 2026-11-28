# Execution ports and standalone adapters

Package 2.1 defines entity repositories, artifact access, secret resolution, model/Git/check execution, events and a compatibility persistence drain. `adapters/local-execution.ts` supplies the current standalone implementation. `protocol/` separately defines the future networked job/event/approval contracts.

The existing CLI and dashboard still construct `Workflow` with a local `Store`. An optional sixth constructor argument overrides individual ports for contract/integration tests. Existing repair/review/text-generator arguments keep their behavior. Workflow admission uses the repositories, then explicitly binds to the local live run because phase, memory, learning and outcome modules still use mutable local records. This is incremental extraction, not a hosted-ready Workflow or PostgreSQL adapter.

## Entity updates

`RunRepository` and `ProjectRepository` expose detached `get/list/create/update` records with increasing revisions. Updates carry an expected entity revision and a patch of permitted fields. They cannot replace the entire Store. Run settings, base, configured checks/setup/runtime and other admission fields remain immutable; outcomes such as candidate SHA, checks, review and diagnostics can change.

```ts
const run = await ports.runs.get(runId);
if (!run) throw new Error("Run is missing");
await ports.runs.update(runId, run.revision, { error: "A retained diagnostic" });
// A second write with the old revision throws RepositoryConflictError.
```

Local repository operations serialize through one coordinator per Store. Store ownership still excludes another process. Arbitrary legacy mutations of live project records do not increment the repository revision and can bypass repository CAS; remaining callers must be migrated before adding a hosted repository adapter. No SQL adapter should persist the entire JSON Store as a replacement for entity transactions.

Store save can fail before primary replacement or after replacement during backup cleanup. A rejected entity operation therefore reports an explicit `RepositoryPersistenceError` with applied entity/revision and a pending persistence receipt. Do not blindly replay the mutation. Read the entity and retry `ports.persistence.flush()`; a successful drain acknowledges pending receipts. Pending metadata is process-local. Restart recovery still uses validated Store backups, run evidence and publication journals.

## Execution configuration and secrets

Each admitted run retains its own detached settings, check plan, setup and runtime. The local adapter seals nested configuration and checks admission digests. Changing dashboard settings or repository setup/check/runtime configuration cannot rewrite the admitted run's validation plan. Loaded legacy records are sealed when bound to the local adapter; missing old provenance is not fabricated.

Model clients resolve credentials through their own `SecretResolver`. A supplied resolver that returns no value never falls through to a global credential cache. Default standalone secrets read the selected Store directory's `credentials.json` afresh and use the allowlisted local environment, including the environment-only Ollama key; they do not read another Store's mutable cached credentials. Supplying `secretValues` disables that directory/environment fallback unless explicitly enabled. CLI/evaluation entry points with disposable run stores explicitly select their application credential directory. Aider and Greptile run execution receive the selected resolver; direct callers without one retain the legacy local behavior.

These are local filesystem credentials, not a cloud secret manager or OS vault. Current log redaction still recognizes global cached/environment values; arbitrary context-only secrets echoed by a child are not covered by a scoped canary guarantee. Account CLI sessions, optional graph memory, some readiness/experimental adapters and process-wide endpoint configuration retain standalone assumptions. They require further extraction and scoped execution before hosted use. The protocol accepts secret/tool/model references; grants, vault resolution and source-sharing enforcement belong to later admission/runner services.

## Artifacts, events and checks

`ArtifactStore.read/write` operate on bytes and enforce relative paths plus existing filesystem containment. `root/resolve` are synchronous local compatibility paths for phase/evidence helpers. They are not object-store authorization or isolation against an adversarial concurrent filesystem swap. A hosted artifact adapter needs independently verified hashes, tenant authorization and safe download/upload manifests.

The event sink preserves streamed evidence in `events.jsonl` while retaining a 120-event snapshot tail. Its privileged `alreadyRecorded` option bridges legacy Workflow events, capturing their identity before asynchronous tail eviction. Ordinary repeated messages are separate events. Transport deduplication and lease fencing belong to the versioned protocol reducer rather than this local event sink.

`CheckExecutor` preserves the existing host/Docker implementation, including the frozen dependency-checker capability. Git operations retain original-checkout preservation, and the model port preserves selected-route behavior. Existing phase helpers and binary Verify diff hashing still use local filesystem/process facilities; a cloud runner must use qualified adapters and the protocol rather than treating these paths as a sandbox.

Tests: `execution-ports.test.ts`, `workflow-ports.test.ts`, `scoped-engine-secrets.test.ts` and existing Workflow/Verify/publication/phase suites. Qualification uses disposable stores/repositories, local command stand-ins and intercepted model requests; it does not qualify live models, Docker isolation or a hosted service.
