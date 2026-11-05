# AutomateCLI

**Every patch arrives with its evidence.**

AutomateCLI is a local workbench for AI coding agents. It runs the agent on a separate Git worktree, runs your own checks before and after the change, asks for a review that names the exact candidate commit, and keeps what it learned as project memory. Your checkout stays untouched and nothing merges until you decide.

![AutomateCLI landing page with the Workbench window](docs/images/landing.png)

> [!NOTE]
> AutomateCLI is a working prototype for trusted, single-user local use. It binds to `127.0.0.1` and is not a hosted or multi-user service.

## Why

A coding agent can propose a patch in seconds. Deciding whether to trust it takes longer. AutomateCLI puts the evidence next to the patch:

- **The baseline.** Your configured checks run on the committed source before any edit, so you can see what was failing to begin with.
- **The candidate.** The same checks run again on the candidate commit, with captured output and exit codes.
- **The review.** A review only counts when it names the exact candidate commit and covers every supplied change.
- **The memory.** Checked outcomes and accepted conventions are kept locally and recalled for the next task in the same repository.

## How a run works

![The workflow section: one pinned window that changes as the steps scroll](docs/images/workflow.png)

| Phase | What happens |
| --- | --- |
| Prepare | Captures committed `HEAD` on a fixed comparison branch and creates a clean candidate worktree. Uncommitted local edits are excluded and left alone. |
| Baseline | Runs every configured check before coding and stores exit codes and bounded, redacted output. A launch error or timeout blocks the run instead of counting as a failure. |
| Recall | Checks engine access, then searches project memory using the task and the observed failures. |
| Plan | When planning is on, splits the task into implementation phases, each with permitted files and acceptance criteria. |
| Edit | Gives the coding engine the task, the baseline evidence and the recalled context. |
| Checks | Commits the candidate and runs the same check plan again. Failures feed bounded repair attempts. |
| Review | Requests a review of the candidate against the comparison branch and verifies both commit identities. |
| Save outcome | Journals the outcome locally. You can repair findings, finish, or accept a project convention. |

There is no automatic push or merge. Finished and failed worktrees stay available, and you can download the candidate patch.

**Ask repository** mode answers questions about the committed source from bounded excerpts in an isolated worktree. It runs no setup, checks, hosted review or memory writes. A question that would change repository files is rejected.

## Features

- **Three ways to connect a project.** A GitHub HTTPS URL, a local Git repository, or a folder without Git, which is copied into a managed snapshot. Connecting only inspects source: it doesn't contact model providers, install dependencies or run scripts.
- **Toolchain detection.** Suggests setup and check commands for Node (npm, pnpm, Yarn), Python and uv, Maven, Gradle, Cargo, Go, .NET and CMake. You can edit them in Repository settings.
- **Host or container execution.** Checks run on the host in the worktree, or in Docker with dropped capabilities, no privilege escalation and CPU and memory limits.
- **Coding engines.** Aider, supported signed-in account CLIs, or the built-in structured fixer. Models can be hosted or local, for example Ollama at `127.0.0.1:11434`.
- **Review options.** Greptile hosted review, any OpenAI-compatible `/v1` model endpoint, the AutomateCLI reviewer, or an explicit skip. Review is required by default.
- **Project memory.**
  - Repository context, check attempts, run outcomes and accepted conventions are indexed in local SQLite, with no model API needed.
  - Every important outcome is written to a fsynced journal under `.patchrecall/memory-journal/`.
  - Graphiti and Neo4j graph recall is optional, and **Local only · no graph access** mode keeps every lookup on your machine.
- **Workspace views.** Project, Workbench, Memory, History, Performance and Engines, in light and dark themes.

## Limits it enforces

| Boundary | Behaviour |
| --- | --- |
| Network | The server listens on `127.0.0.1` only and checks the `Host` and `Origin` headers on API requests |
| Your checkout | Never edited. Changes live in a separate worktree, or a managed snapshot for folders without Git |
| Credentials | Stripped from the setup and check environment. Each engine gets only the keys it needs |
| Review input | 24 changed files, 48,000 diff bytes, 40,000 bytes per changed source and 128,000 context bytes at most |
| Oversized input | Rejected, never silently truncated |
| Review without the exact commit | Not counted as a clean review |
| Convention without passing checks and a clean review | Not accepted |
| Folder import | 5,000 files, 2 MiB per file and 50 MiB in total at most |

## Quick start

### Requirements

- Node.js 24 or newer and npm
- Git, with worktree support
- [uv](https://docs.astral.sh/uv/), which the engine installer uses to provision Python 3.12
- Docker, only if you want container checks or a local Neo4j

### Install and run

```bash
git clone <repository-url>
cd <repository-folder>/patchrecall
npm ci
npm run setup:engines
cp .env.example .env.local
npm run dev
```

`npm run setup:engines` installs pinned upstream engines into `patchrecall/.engines/`: Aider 0.86.2, Graphiti 0.31.1 and the Greptile CLI 3.6.2. It downloads packages but makes no model or review requests.

On Windows PowerShell, use `Copy-Item .env.example .env.local` in place of `cp`.

Open **http://127.0.0.1:3000**. Use `127.0.0.1` rather than `localhost`: the API only accepts its exact origin, and page requests to `localhost` are redirected.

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
| [`patchrecall/models/`](patchrecall/models) | Optional local learning pipeline: evidence capture, curation, LoRA jobs, evaluation |
| [`patchrecall/tests/`](patchrecall/tests) | Test suite |
| [`patchrecall/scripts/`](patchrecall/scripts) | Engine installer and live verifiers |
| [`evaluation/`](evaluation) | A small fixture experiment, described below |

The application folder and data directory keep their original internal name, `patchrecall`, so saved paths, branch names and memory namespaces stay valid.

## Testing

From `patchrecall/`:

```bash
npm test
npm run typecheck
npm run build
```

The suite has 274 tests across 37 files. They use real temporary Git repositories, clones, worktrees, subprocesses and HTTP, with deterministic stand-ins for the model and review services. Passing tests show the orchestration works. They say nothing about model quality.

Opt-in verifiers exercise real engines and consume provider requests:

```bash
node --import tsx scripts/verify-live.ts
node --import tsx scripts/verify-local.ts
```

`verify-local.ts` needs `AUTOMATECLI_LIVE_EDITOR_MODEL` and `AUTOMATECLI_LIVE_REVIEW_MODEL`. [TESTING.md](TESTING.md) is the full runbook, from a five-minute sanity check to break-it-on-purpose tests.

## Evaluation

[`evaluation/`](evaluation) holds a small experiment: 12 fixtures with committed bugs and hidden checks, comparing Aider alone with AutomateCLI's feedback loop. The stored results count hidden-check passes:

| Condition | Hidden checks passed |
| --- | --- |
| Aider alone, one attempt | 7 of 12 |
| AutomateCLI feedback loop, up to three attempts, no memory | 8 of 12 |
| AutomateCLI feedback loop with recalled memory | 7 of 12 |

This is a limited prompt-and-feedback experiment. The harness calls Aider directly rather than the full workflow, and it does not show a benefit from memory. [UNDERSTAND.md](UNDERSTAND.md) explains its caveats.

## Status

- **Engine connections:** each engine has been checked against its live service. Aider completed a model call, Greptile authenticated, and Graphiti passed a database read, extraction and embedding. See [ENGINE_STATUS.md](patchrecall/ENGINE_STATUS.md).
- **Not yet established:** repeatable reliability of the full Aider → review → Graphiti chain.
- **Provider availability** can change at any time.
- **Learning pipeline:** the code is in place, but no fine-tuned weights have been produced. The workflow uses pretrained models.
- **Toolchain detection** is a suggestion, not proof of compatibility. Monorepos and custom builds may need commands set by hand.
- **Host mode** separates worktrees but does not isolate processes. Connect only repositories you trust; [SECURITY.md](patchrecall/SECURITY.md) covers the trust boundary.

## Documentation

- [patchrecall/README.md](patchrecall/README.md): full reference for runs, memory, folder imports and the HTTP API
- [patchrecall/needed.md](patchrecall/needed.md): prerequisites and credential routes
- [patchrecall/CONNECTIONS.md](patchrecall/CONNECTIONS.md): connecting your own coding tools
- [patchrecall/SMART_CONTEXT.md](patchrecall/SMART_CONTEXT.md): repository understanding and task context
- [patchrecall/models/README.md](patchrecall/models/README.md): the learning pipeline
- [patchrecall/SECURITY.md](patchrecall/SECURITY.md): trust boundaries and per-engine environments
- [UNDERSTAND.md](UNDERSTAND.md): architecture and verification guide
- [TESTING.md](TESTING.md): runbook and test tiers

## Acknowledgements

AutomateCLI orchestrates independently distributed projects, including [Aider](https://github.com/Aider-AI/aider), [Graphiti](https://github.com/getzep/graphiti), the [Greptile](https://www.greptile.com/) CLI and [Neo4j](https://neo4j.com/). It doesn't claim authorship of their engines or training of their models. See [THIRD_PARTY_NOTICES.md](patchrecall/THIRD_PARTY_NOTICES.md).

## License

No license has been chosen yet.
