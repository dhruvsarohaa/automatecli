# AutomateCLI

**Every patch arrives with its evidence.**

AutomateCLI is a local workbench for AI coding agents. It runs the agent on a separate Git worktree, runs your own checks before and after the change, asks for a review that names the exact candidate commit, and journals the outcome locally. Your checkout stays untouched and nothing merges until you decide.

Point it at a branch that any agent or person wrote and it gathers the evidence for deciding whether to trust it: your checks at the base and at the head, a scan for tests that were deleted or weakened, and a review of exactly the head commit. The result is a verdict (Verified, Needs attention or Blocked) and an evidence file you can paste into a pull request.

<!-- Demo slot. Record it with `npm run demo:record`, then uncomment the next line once docs/demo/demo.gif exists:
![A recording of AutomateCLI verifying an agent branch that went green by deleting a test](docs/demo/demo.gif)
-->
Demo recording: `npm run demo:record` (see [`patchrecall/scripts/record-demo.mjs`](patchrecall/scripts/record-demo.mjs)). No recording is published yet.

**Benchmark:** not measured yet. The protocol is registered in [`evaluation/swebench/PROTOCOL.md`](evaluation/swebench/PROTOCOL.md) and no model has been run on it. This line will carry the measured number once there is one.

![AutomateCLI landing page with the Workbench window](docs/images/landing.png)

> [!NOTE]
> AutomateCLI is a working prototype for trusted, single-user local use. It binds to `127.0.0.1` and is not a hosted or multi-user service.

## Why

A coding agent can propose a patch in seconds. Deciding whether to trust it takes longer. AutomateCLI puts the evidence next to the patch:

- **The baseline.** Your configured checks run on the committed source before any edit, so you can see what was failing to begin with.
- **The candidate.** The same checks run again on the candidate commit, with captured output and exit codes.
- **The review.** A review only counts when it names the exact candidate commit and covers every supplied change.

## Works with your agent, not instead of it

AutomateCLI is not trying to be a better coding agent. It is the part that comes after the agent has written something. There are two ways to use it:

- **Judge a patch from any agent.** `verify` takes a branch, tag or commit from Claude Code, Codex, Cursor, Aider, a script or a teammate. It needs only a Git ref and your checks. It runs the checks at the base and at the head in a separate worktree, flags deleted test files and removed assertions, and asks for a review of exactly the head commit.
- **Run an agent inside it.** The workbench can drive Aider or a supported signed-in account CLI in its own worktree, with your checks before and after and the same review, so the evidence is collected as the agent works.

What it guarantees, because the code enforces it:

- Your checkout is never edited, and nothing is pushed or merged. Every run happens in a separate worktree.
- Check results are tied to commit SHAs. A review counts only if it names the head commit and covers every changed file.
- The verdict is computed from the recorded evidence alone. A check that cannot start or times out gives Blocked, never a pass.
- Oversized input is rejected, never silently truncated, and `evidence.json` records the SHA-256 of the diff that was judged.

What it does not guarantee:

- **It does not prove a patch is correct.** It shows that your configured checks passed on that commit. Weak or missing checks give weak evidence.
- **The test-integrity scan is a heuristic.** It looks for deleted or renamed test files and for fewer assertion-like lines. A test weakened in some other way can get past it.
- **A review is a model's opinion, not proof.** A hosted reviewer sees the diff; a reviewer on your machine does not send it anywhere.
- **Checks run on your machine.** Host mode separates worktrees but does not isolate processes, so only verify code you trust.
- **No measurement yet shows how often the verdict agrees with hidden tests.** See [Evaluation](#evaluation).

## How a run works

![The workflow section: one pinned window that changes as the steps scroll](docs/images/workflow.png)

| Phase | What happens |
| --- | --- |
| Prepare | Captures committed `HEAD` on a fixed comparison branch and creates a clean candidate worktree. Uncommitted local edits are excluded and left alone. |
| Baseline | Runs every configured check before coding and stores exit codes and bounded, redacted output. A launch error or timeout blocks the run instead of counting as a failure. |
| Recall | Checks engine access, then searches project memory using the task and the observed failures. Experimental. |
| Plan | When planning is on, splits the task into implementation phases, each with permitted files and acceptance criteria. |
| Edit | Gives the coding engine the task, the baseline evidence and the recalled context. |
| Checks | Commits the candidate and runs the same check plan again. Failures feed bounded repair attempts. |
| Review | Requests a review of the candidate against the comparison branch and verifies both commit identities. |
| Save outcome | Journals the outcome locally. You can repair findings, finish, or accept a project convention. |

There is no automatic push or merge. Finished and failed worktrees stay available, and you can download the candidate patch.

**Verify** judges a patch that any agent or person made. It runs your checks at the base and at the head, flags deleted test files and removed assertions, and asks for a review of exactly the head commit. The verdict is Verified, Needs attention or Blocked, with reasons, and every run writes `evidence.json` and a paste-ready `evidence.md`:

```bash
npm run verify -- --repo ../my-project --head fix-branch --out ./evidence
```

Exit codes are 0 for verified, 1 for needs attention, 2 for blocked and 3 for a usage or runtime error. The CLI keeps its own run store, so it never writes to the app's saved state.

Choose who reviews the patch with `--reviewer`:

```bash
# A model on this machine. Works under a local-only project; the diff never leaves it.
npm run verify -- --repo ../my-project --head fix-branch --reviewer local --review-model qwen2.5-coder:7b

# The hosted reviewer saved in the app's settings, using its saved credentials.
npm run verify -- --repo ../my-project --head fix-branch --reviewer hosted
```

- `--reviewer local` needs `--review-model <name>`, unless the app's saved settings already name a review model on a loopback endpoint. `--review-endpoint <url>` defaults to that saved endpoint, or to Ollama at `http://127.0.0.1:11434/v1`. It must be `localhost`, `127.0.0.1` or `[::1]`; anything else is refused.
- `--reviewer hosted` is your opt-in to send the diff to the hosted reviewer saved in the app. For that run only, a local-only project is treated as scoped to the files the patch changes, and raw check logs are not sent. The app's saved policy and credentials are never changed. It stops with exit code 3 if no hosted reviewer or credential is saved, and it will not fall back to a local one.
- With neither flag, your saved settings and the project's saved context policy apply as before. A local-only project with no local review model ends Blocked, and the reason names both options above.

`evidence.json` and `evidence.md` record which reviewer ran: its kind (`local`, `hosted` or `saved-settings`), engine, model and endpoint host. They never include a full URL or a key. A hosted run says plainly that the diff was sent to a hosted reviewer, and to which host.

**Ask repository** mode answers questions about the committed source from bounded excerpts in an isolated worktree. It runs no setup, checks, hosted review or memory writes. A question that would change repository files is rejected.

## Features

- **Three ways to connect a project.** A GitHub HTTPS URL, a local Git repository, or a folder without Git, which is copied into a managed snapshot. Connecting only inspects source: it doesn't contact model providers, install dependencies or run scripts.
- **Toolchain detection.** Suggests setup and check commands for Node (npm, pnpm, Yarn), Python and uv, Maven, Gradle, Cargo, Go, .NET and CMake. You can edit them in Repository settings.
- **Host or container execution.** Checks run on the host in the worktree, or in Docker with dropped capabilities, no privilege escalation and CPU and memory limits.
- **Coding engines.** Aider (core), supported signed-in account CLIs, or the built-in structured fixer (experimental). Models can be hosted or local, for example Ollama at `127.0.0.1:11434`.
- **Review options.** Any OpenAI-compatible `/v1` model endpoint (core), Greptile hosted review, the AutomateCLI reviewer, or an explicit skip. Review is required by default.
- **Project memory as an audit trail.** Every important outcome is written to a fsynced journal under `.patchrecall/memory-journal/` and indexed locally in SQLite, with no model API needed. Recalling from it is experimental; see [Experimental](#experimental).
- **Workspace views.** Project, Workbench, Memory, History, Performance and Engines, in light and dark themes.

## Support levels

Every engine has one of three levels. The level is declared once, in [`patchrecall/server/engines/support-levels.ts`](patchrecall/server/engines/support-levels.ts), and the engines API, the Engines screen and this table all read from it.

| Level | What it means | What is at this level |
| --- | --- | --- |
| Core | The default path. Covered by the test suite and the target of the reliability run. | `verify`, Aider, one OpenAI-compatible reviewer (the model reviewer, `local-model`), and local memory |
| Supported | Works through a tool you sign in to yourself. Tested against stand-ins; the tool and its limits are yours. | The signed-in account CLIs (Codex CLI, Claude Code, Antigravity) |
| Experimental | Built and tested, but nothing yet shows it improves results, and it may change or be removed. | Graphiti and Neo4j graph memory, Greptile review, the AutomateCLI structured fixer and reviewer, and the [learning pipeline](#experimental) |

An engine that has no declared level is shown as experimental. A test fails if a registered engine is missing from the table.

## Limits it enforces

| Boundary | Behaviour |
| --- | --- |
| Network | The server listens on `127.0.0.1` only. API requests must match its exact `Host` and `Origin`, requests a browser marks as cross-site are refused, and no other site can frame its pages |
| Model endpoints | HTTPS, or plain HTTP on loopback only, so provider keys never travel unencrypted |
| Your checkout | Never edited. Changes live in a separate worktree, or a managed snapshot for folders without Git |
| Credentials | Stripped from the setup and check environment. Each engine gets only the keys it needs |
| Review input | 24 changed files, 48,000 diff bytes, 40,000 bytes per changed source and 128,000 context bytes at most |
| Oversized input | Rejected, never silently truncated |
| Review without the exact commit | Not counted as a clean review |
| Convention without passing checks and a clean review | Not accepted |
| Folder import | 5,000 files, 2 MiB per file and 50 MiB in total at most |

## Experimental

These parts are built and exercised by the test suite, but nothing yet shows that they improve results. A measured evaluation is in progress; see [Evaluation](#evaluation).

- **Memory recall.** The Recall step searches the local SQLite index using the task and the observed failures, and passes the matches to the coding engine as context. Optional Graphiti and Neo4j graph recall adds a graph lookup, and **Local only · no graph access** mode keeps every lookup on your machine. Recall has not yet been shown to improve results.
- **Learning pipeline.** [`patchrecall/experimental/learning/`](patchrecall/experimental/learning) holds code for evidence capture, curation, LoRA training jobs and paired evaluation. No fine-tuned weights have been produced, and the workflow uses pretrained models. The workflow adds candidate training records to a local quarantine inbox by default, which you can turn off in **Engines → Learning capture**. Nothing is trained automatically. It stays here, outside the main story, until trained weights beat the base model on the Phase 3 SWE-bench tasks.

## Quick start

### Requirements

- Node.js 24 or newer and npm
- Git, with worktree support
- [uv](https://docs.astral.sh/uv/), which the engine installer uses to provision Python 3.12
- Docker, only if you want container checks or a local Neo4j

### Install and run

The goal is a first verified patch in under 10 minutes from a clone. That is a goal, not a measurement: nobody has timed it yet, and the model download or sign-in is usually the slow part.

1. Clone the repository and install its packages:

   ```bash
   git clone <repository-url>
   cd <repository-folder>/patchrecall
   npm ci
   ```

2. Check this machine:

   ```bash
   npm run doctor
   ```

   It checks Node, Git and its identity, dependencies, the build, the data directory, port 3000, Python and uv, Aider, the saved coding model and reviewer, credentials (presence only, never the values), Docker and WSL. Each line is `pass`, `warn` or `fail` with a one-line fix. It is offline, read-only and takes a few seconds, and it exits 1 only when something fails. On a fresh clone expect warnings for the build, Aider and the model: the next steps set those up. Use `npm run doctor -- --json` for a machine-readable report.

3. Install the pinned engines (Aider, Graphiti and the Greptile CLI) into `patchrecall/.engines/`:

   ```bash
   npm run setup:engines
   ```

   It downloads packages but makes no model or review requests. It needs `uv`, from the requirements above.

4. Optional: copy the example environment file if you want to keep provider keys in a file rather than in the app. You can skip it and save keys in **Engines → Connections** instead.

   ```bash
   cp .env.example .env.local
   ```

   On Windows PowerShell, use `Copy-Item .env.example .env.local`.

5. Start the app and configure a model:

   ```bash
   npm run dev
   ```

   Open **http://127.0.0.1:3000**. Use `127.0.0.1` rather than `localhost`: the API only accepts its exact origin, and page requests to `localhost` are redirected. In **Engines → Connections**, choose a coding model (or sign in to an account CLI) and a reviewer. A model on this machine, such as Ollama, needs no key.

6. Run `npm run doctor` again. The warnings about the model, reviewer and Aider should be gone.

7. Verify a first patch. In a second terminal, from `patchrecall/`, point `verify` at any Git repository and a branch that holds a change:

   ```bash
   npm run verify -- --repo ../my-project --head fix-branch --reviewer local --review-model <model-name>
   ```

   Leave out `--reviewer local --review-model` to use the reviewer you saved in the app. The verdict is Verified, Needs attention or Blocked, and `evidence.md` says why.

For a production build:

```bash
npm run build
npm start
```

### Optional: local Neo4j for graph memory

Set `NEO4J_PASSWORD` in `.env.local`, then from `patchrecall/`:

```bash
docker compose --env-file .env.local up -d
```

Local memory works without Neo4j. The graph is only needed for Graphiti recall.

## Configuration

Keys live in `patchrecall/.env.local`, which is git-ignored, or can be set in **Engines → Connections**. They're read by the local service and never sent to the browser. Restart the server after changing environment values.

| Variable | Needed when |
| --- | --- |
| `GOOGLE_API_KEY` | Using Gemini through Graphiti or Aider. Aliased to `GEMINI_API_KEY` when that isn't set |
| `GEMINI_API_KEY` | Overriding the Google key Aider uses |
| `OPENAI_API_KEY` | Using OpenAI or a compatible provider |
| `ANTHROPIC_API_KEY` | Using Anthropic models through Aider |
| `OPENROUTER_API_KEY` | Using OpenRouter through Aider |
| `NEO4J_URI`, `NEO4J_USER`, `NEO4J_PASSWORD` | Using graph memory. `NEO4J_DATABASE` is optional |
| `GREPTILE_API_KEY` | Using Greptile review with an organization key instead of browser login |
| `AUTOMATECLI_REVIEW_API_KEY` | Reviewing with an authenticated model endpoint |
| `AUTOMATECLI_FIXER_API_KEY` | Using the structured fixer with an authenticated endpoint |
| `PATCHRECALL_DATA_DIR` | Moving the data directory. Defaults to `patchrecall/.patchrecall/` |
| `PATCHRECALL_ALLOW_EMPTY_MEMORY` | Set to `1` to let required graph recall continue after repeated transient failures |
| `PORT` | Serving on a port other than `3000` |

Greptile also needs repository access enabled in its own dashboard. Private GitHub clones use your existing Git credentials. The app never accepts credentials embedded in URLs.

[patchrecall/needed.md](patchrecall/needed.md) covers every prerequisite and route in detail.

## Architecture

```mermaid
flowchart LR
  UI["Browser UI<br/>Next.js · React"] -->|"127.0.0.1:3000"| API["Local Node server<br/>API · Workflow · Readiness"]
  API --> Git["Git worktrees<br/>and managed snapshots"]
  API --> Checks["Your checks<br/>host or Docker"]
  API --> Coding["Coding<br/>Aider · account CLIs · structured fixer"]
  API --> Review["Review<br/>Greptile · model endpoint · reviewer"]
  API --> Memory["Memory<br/>SQLite index · journal"]
  Memory -.->|optional| Graph["Graphiti bridge (Python)<br/>Neo4j"]
```

| Path | Contents |
| --- | --- |
| [`patchrecall/server/`](patchrecall/server) | Node service: HTTP API, workflow, readiness, store and memory journal |
| [`patchrecall/server/engines/`](patchrecall/server/engines) | Adapters for Aider, account CLIs, the structured fixer, Greptile, model review and Graphiti |
| [`patchrecall/src/`](patchrecall/src) | Next.js interface: the landing page and `/workspace` |
| [`patchrecall/python/`](patchrecall/python) | Graphiti memory bridge |
| [`patchrecall/experimental/learning/`](patchrecall/experimental/learning) | Experimental local learning pipeline: evidence capture, curation, LoRA jobs, evaluation. No trained weights exist |
| [`patchrecall/tests/`](patchrecall/tests) | Test suite |
| [`patchrecall/scripts/`](patchrecall/scripts) | Engine installer and live verifiers |
| [`evaluation/`](evaluation) | The earlier fixture experiment, superseded; see Evaluation |

The application folder and data directory keep their original internal name, `patchrecall`, so saved paths, branch names and memory namespaces stay valid.

## Testing

From `patchrecall/`:

```bash
npm test
npm run typecheck
npm run build
```

The suite has 373 tests across 43 files. They use real temporary Git repositories, clones, worktrees, subprocesses and HTTP, with deterministic stand-ins for the model and review services. Passing tests show the orchestration works. They say nothing about model quality.

Opt-in verifiers exercise real engines and consume provider requests:

```bash
node --import tsx scripts/verify-live.ts
node --import tsx scripts/verify-local.ts
```

`verify-local.ts` needs `AUTOMATECLI_LIVE_EDITOR_MODEL` and `AUTOMATECLI_LIVE_REVIEW_MODEL`. [TESTING.md](TESTING.md) is the full runbook, from a five-minute sanity check to break-it-on-purpose tests.

## Evaluation

The earlier experiment in [`evaluation/`](evaluation) used 12 fixtures to compare Aider alone with AutomateCLI's feedback loop, with and without recalled memory. It is superseded and should not be read as evidence for or against memory, for four reasons. The hidden tests were copied into the repository the editor could see. Each fixture's memory text stated the answer. The harness called Aider directly instead of the app's workflow, Greptile and Graphiti. And it ignored whether the Aider call succeeded when scoring a condition. [UNDERSTAND.md](UNDERSTAND.md) describes these flaws in detail.

The old files stay in `evaluation/` for reference only. `harness.mjs`, `setup_fixtures.mjs`, `results.json` and `report.md` are not used by anything now.

The rebuilt evaluation has a harness and a written protocol, and **no results yet**. [`evaluation/PROTOCOL.md`](evaluation/PROTOCOL.md) states the questions, conditions, metrics, repeats, stopping rules and what would count as no effect or a negative result. The model, the number of repeats and the verify reviewer are still placeholders in it. They must be set and committed before the first registered run, and the harness refuses to start one while any placeholder remains.

It asks two things. How often does AutomateCLI verify's verdict agree with hidden tests, compared with the agent's own claim and with the visible tests alone? And does the app's loop (up to N attempts, check output fed back) beat one attempt with no feedback, with the same model? Memory is not part of it. Each run drives the app's real `Workflow` in a fresh repository that holds only the source, the visible test and the task. The hidden test is copied into a separate clean checkout of the final commit after the agent has finished, and never into any path the agent works in. Invalid runs are recorded and reported, never retried.

```bash
cd patchrecall
npm run eval:fixtures                 # which fixtures can tell a fix from no fix (needs no model)
npm run eval -- --pilot --fixtures fixture-01-off-by-one --dry-run   # print the plan, run nothing
npm run eval -- --pilot --fixtures fixture-01-off-by-one --repeats 1 # a pilot: uses the model in the app's saved settings
```

The memory test is built too (`npm run eval:memory`): six small repositories with short task sequences, where an early task sets a convention and later tasks never mention it, run with no memory, with memory the app learned from its own earlier runs, and with memory learned in an unrelated repository. Its protocol, [`evaluation/memory/PROTOCOL.md`](evaluation/memory/PROTOCOL.md), is committed and states the decision point in advance; there are **no results yet**, and memory remains experimental until that decision point is reached. The local SQLite journal stays either way.

`npm run eval` reads the app's saved settings and credentials without writing them (`--settings <dir>` points it at another data directory). A pilot is labelled pilot in every record and summary and is not a result. Output goes to `evaluation/runs/<timestamp>/`, which git ignores: `runs.jsonl` (one line per run), `summary.json`, `summary.md` and `artifacts/`. Two of the twelve fixtures (`fixture-11-retry-predicate`, `fixture-12-event-emitter`) have a hidden test that already passes on the buggy code, so the harness leaves them out.

**SWE-bench Verified (Phase 3).** The same two questions are built to run on 100 SWE-bench Verified instances, graded only by the official SWE-bench Docker harness. [`evaluation/swebench/PROTOCOL.md`](evaluation/swebench/PROTOCOL.md) fixes the selection (seeded, stratified by repository), the leak controls, the judges and the analysis (a paired exact McNemar test for the loop, Wilson intervals for the false-verified rate), and it has placeholders that must be filled and committed before a registered run. The agent sees a typed six-field view of each instance, never the gold patch, the tests or the hints, and the loop's check runs only the repository's own existing tests that relate to the changed files, inside the instance's official image. The harness is built and tested with stand-ins; **no model has been run and there are no results**. Setup and run order are in [`evaluation/swebench/README.md`](evaluation/swebench/README.md); the commands are `npm run swebench -- select | run | grade | gold-check`.

## Status

- **Engine connections:** each engine has been checked against its live service. Aider completed a model call, Greptile authenticated, and Graphiti passed a database read, extraction and embedding. See [ENGINE_STATUS.md](patchrecall/ENGINE_STATUS.md).
- **Not yet established:** repeatable reliability of the full coding → review → memory chain. `npm run reliability` measures it against a 95% target on a built-in fixture, but it has not been run yet, so the Reliability section of [ENGINE_STATUS.md](patchrecall/ENGINE_STATUS.md) is a placeholder. Model requests retry transient failures (429, 5xx, dropped connections) up to three attempts; Aider and account CLI edits are never retried.
- **Provider availability** can change at any time.
- **Memory recall and the learning pipeline:** experimental, as described above. Recall has not been shown to improve results, and no fine-tuned weights have been produced. The workflow uses pretrained models.
- **Toolchain detection** is a suggestion, not proof of compatibility. Monorepos and custom builds may need commands set by hand.
- **Host mode** separates worktrees but does not isolate processes. Connect only repositories you trust; [SECURITY.md](patchrecall/SECURITY.md) covers the trust boundary.

## Documentation

- [patchrecall/README.md](patchrecall/README.md): full reference for runs, memory, folder imports and the HTTP API
- [patchrecall/needed.md](patchrecall/needed.md): prerequisites and credential routes
- [patchrecall/CONNECTIONS.md](patchrecall/CONNECTIONS.md): connecting your own coding tools
- [patchrecall/SMART_CONTEXT.md](patchrecall/SMART_CONTEXT.md): repository understanding and task context
- [patchrecall/experimental/learning/README.md](patchrecall/experimental/learning/README.md): the experimental learning pipeline
- [patchrecall/SECURITY.md](patchrecall/SECURITY.md): trust boundaries and per-engine environments
- [UNDERSTAND.md](UNDERSTAND.md): architecture and verification guide
- [TESTING.md](TESTING.md): runbook and test tiers

## Acknowledgements

AutomateCLI orchestrates independently distributed projects, including [Aider](https://github.com/Aider-AI/aider), [Graphiti](https://github.com/getzep/graphiti), the [Greptile](https://www.greptile.com/) CLI and [Neo4j](https://neo4j.com/). It doesn't claim authorship of their engines or training of their models. See [THIRD_PARTY_NOTICES.md](patchrecall/THIRD_PARTY_NOTICES.md).

## License

Licensed under the [Apache License 2.0](LICENSE). The engines AutomateCLI orchestrates keep their own licenses; see [THIRD_PARTY_NOTICES.md](patchrecall/THIRD_PARTY_NOTICES.md).
