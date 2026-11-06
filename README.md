# AutomateCLI

**Every patch arrives with its evidence.**

Coding agents write patches in seconds. Deciding whether to trust one still takes a person reading a diff and hoping the tests mean something. AutomateCLI does the checking for you. Point it at any branch, from Claude Code, Codex, Cursor, Aider, a script or a teammate, and it returns a verdict with the evidence behind it:

- your checks, run at the base commit **and** at the head, so you can see what the patch actually changed
- a scan for tests that were deleted, renamed away or stripped of assertions
- a review that only counts if it names the exact head commit
- `evidence.md`, ready to paste into the pull request, and `evidence.json` for tools

It runs on your machine, in its own Git worktree. Your checkout is never touched, and nothing is pushed or merged.

> [!NOTE]
> **Status: working prototype, not yet measured.** The code is tested (496 tests) and the evaluation protocols are written and committed. No benchmark has been run yet, so there is no number that says how often the verdict is right. See [Evidence status](#evidence-status).

![AutomateCLI landing page with the Workbench window](docs/images/landing.png)

## What it catches

A real run, with no model involved. In a small repository, `slugify("Café")` returns `caf` and a test fails. An agent's branch, `agent/fix-accents`, makes CI go green.

```text
$ npm run verify -- --repo ../tiny-slug --head agent/fix-accents --check "node --test"

Verdict: needs attention
  - Review was skipped, so the candidate is unreviewed: Review was explicitly skipped in the execution profile.
  - Test integrity: tests/slug.test.mjs: Removed 1 assertion-like line(s) and added 0 in this test file.
  - Check 1 (node --test) failed at baseline and passes on the candidate.
```

The test passes because the agent deleted the assertion that was failing. A CI job would have shown green. An excerpt of the `evidence.md` it writes:

```markdown
## AutomateCLI verification: Needs attention

| # | Command | Baseline | Candidate |
| --- | --- | --- | --- |
| 1 | `node --test` | fail (exit 1) | pass |

### Test integrity
- `tests/slug.test.mjs`: Removed 1 assertion-like line(s) and added 0 in this test file.

### Provenance
- Base: `4ef6a667…`
- Candidate: `6e7c364f…` (from `agent/fix-accents`)
- Diff SHA-256: `2532111f…`
```

A second branch, `agent/transliterate`, fixes the function properly. Its integrity scan is clean. It still reads **Needs attention**, for one honest reason: no reviewer ran in this example. A patch only gets **Verified** when a review of that exact commit completes. You can rebuild this example with [`patchrecall/scripts/demo-repo.mjs`](patchrecall/scripts/demo-repo.mjs).

## Quick start: verify a branch

You need Node.js 24 or newer and Git. From a clone:

```bash
git clone https://github.com/dsaroha/test-repo.git automatecli
cd automatecli/patchrecall
npm ci
npm run doctor
```

`doctor` checks this machine in a few seconds and prints a one-line fix for anything missing. It is offline and read-only.

Then verify any branch of any Git repository:

```bash
npm run verify -- --repo ../my-project --head fix-branch --reviewer local --review-model qwen2.5-coder:7b
```

- `--check "<command>"` sets the checks, for example `--check "npm test"`. Repeat it for several. Without it, AutomateCLI uses the checks it detects for the project.
- `--base <ref>` sets what to compare against. It defaults to where the branch started.
- `--out <dir>` copies `evidence.md` and `evidence.json` there. `--json` prints the evidence to stdout.
- Exit codes: `0` Verified, `1` Needs attention, `2` Blocked, `3` usage or runtime error. Use them in CI or a script.

### Choosing a reviewer

| Option | Where the diff goes | Use it when |
| --- | --- | --- |
| `--reviewer local --review-model <name>` | Nowhere. A model on this machine, for example Ollama at `127.0.0.1:11434` | The code must stay on your machine |
| `--reviewer hosted` | The hosted reviewer saved in the app's settings, for this run only | You accept sending the diff to that provider |
| neither | Whatever the app's saved settings and the project's policy allow | You have already set a reviewer in the app |

`--review-endpoint <url>` changes the local endpoint and must be `localhost`, `127.0.0.1` or `[::1]`. A hosted run is scoped to the files the patch changed, never sends raw check logs, and never changes your saved settings. Every evidence file names the reviewer's kind, engine, model and host, and says plainly when a diff left the machine. It never records a full URL or a key.

If no reviewer is allowed to run, the verdict is **Blocked** and the reason names both options above. Projects are local-only by default.

## How the verdict is decided

The verdict comes only from what was recorded. The rules are in [`verification.ts`](patchrecall/server/verification.ts).

| Verdict | When |
| --- | --- |
| **Verified** | Every check ran at the base and the head, every check passes at the head, the review named the head commit and reported no findings, and the integrity scan found nothing |
| **Needs attention** | The review reported findings, or was skipped. Or a check fails at the head but also failed at the base, or tests were deleted or weakened |
| **Blocked** | A check passed at the base and fails at the head. Or a check could not start, timed out or did not finish, or the review did not complete or covered a different commit |

Missing evidence never becomes a pass. A check that cannot run is Blocked, not skipped.

You can also use the workspace: choose **Verify branch** in the Workbench, enter the branch, and read the same verdict with the base and head checks side by side and links to both evidence files.

![The workflow section: one pinned window that changes as the steps scroll](docs/images/workflow.png)

## Run an agent inside it

AutomateCLI does not replace your coding agent. It can also drive one, so the evidence is collected while the agent works. Start the app:

```bash
npm run setup:engines   # installs pinned Aider, Graphiti and the Greptile CLI into patchrecall/.engines/ (needs uv)
npm run dev             # then open http://127.0.0.1:3000
```

Use `127.0.0.1`, not `localhost`. The API only accepts its exact origin. Choose a coding model or sign in to an account CLI, and a reviewer, in **Engines → Connections**, then describe a task in the Workbench. Each run goes through these steps:

| Step | What happens |
| --- | --- |
| Prepare | Captures the committed `HEAD` and creates a clean worktree. Uncommitted edits in your checkout are left alone |
| Baseline | Runs every check before any edit. A check that cannot start blocks the run instead of counting as a failure |
| Edit | Gives the coding engine the task and the baseline evidence |
| Checks | Commits the candidate and runs the same checks. Failures go back to the engine for a bounded number of repair attempts |
| Review | Reviews the candidate and confirms the review names its exact commit |
| Save outcome | Records the outcome locally. You repair, finish or download the patch. Nothing merges automatically |

**Ask repository** mode answers questions about the committed source from bounded excerpts. It runs no checks, review or memory writes, and refuses requests that would change files.

## What it guarantees, and what it doesn't

Enforced by the code:

- Your checkout is never edited, and nothing is pushed or merged. Every run happens in a separate worktree.
- Check results and reviews are tied to commit SHAs. A review counts only if it names the head commit and covers every changed file.
- Oversized input is rejected, never silently truncated. `evidence.json` records the SHA-256 of the exact diff judged.
- The server listens on `127.0.0.1` only. It checks the exact `Host` and `Origin`, refuses cross-site requests and cannot be framed by another site.
- Provider keys go only over HTTPS, or plain HTTP to loopback. They are stripped from check and setup environments.

Not guaranteed:

- **Verify does not prove a patch is correct.** It shows that your checks passed on that commit. Weak or missing checks give weak evidence.
- **The integrity scan is a heuristic.** It catches deleted or renamed test files and fewer assertion-like lines. A test weakened some other way can get past it.
- **A review is a model's opinion.** It is evidence, not proof.
- **Checks run on your machine.** Host mode separates worktrees but does not isolate processes. Verify code you trust, or use container checks. [SECURITY.md](patchrecall/SECURITY.md) covers the trust boundary.
- **It is single-user and local.** It is not a hosted or multi-user service.

## Evidence status

The open question is whether the verdict agrees with the truth more often than CI does. Three studies are built to answer it. Each protocol was committed before its harness was built. Each one states in advance what would count as no effect, and says that result will be reported.

| Study | Question | Status |
| --- | --- | --- |
| [SWE-bench Verified](evaluation/swebench/PROTOCOL.md) | On 100 real GitHub issues, graded by the official SWE-bench harness: how often does a **Verified** verdict turn out wrong, compared with the agent's own claim and with CI? Does the repair loop resolve more issues than one attempt? | Tooling built and tested offline. **Not run.** Needs a model, Docker and the official harness |
| [Fixture harness](evaluation/PROTOCOL.md) | The same two questions on 10 small fixtures with hidden tests, through the real workflow | Built. **Not run** |
| [Memory](evaluation/memory/PROTOCOL.md) | Does recalled project memory help later tasks follow a convention set earlier, compared with no memory and with memory from an unrelated repository? | Built, with the decision rule fixed in advance. **Not run** |

Leak controls are tested, not just described. The agent never sees hidden tests, gold patches, test names or hints, and tests plant marker strings to prove none reach it. Runs that fail for infrastructure reasons are recorded as invalid, never dropped or counted as passes.

An earlier experiment in `evaluation/` is superseded and is not evidence either way. Its hidden tests were visible to the agent, and its memory text stated the answers. [UNDERSTAND.md](UNDERSTAND.md) explains the flaws.

## Support levels

Each engine has one declared level, in [`support-levels.ts`](patchrecall/server/engines/support-levels.ts). The Engines screen and this table both read from it.

| Level | Meaning | Engines |
| --- | --- | --- |
| **Core** | The default path. Covered by tests and by the reliability run | `verify`, Aider, the model reviewer (any OpenAI-compatible `/v1` endpoint, or the selected coding model), local memory |
| **Supported** | Works through a tool you sign in to. The tool and its limits are yours | Signed-in account CLIs: Codex CLI, Claude Code, Antigravity |
| **Experimental** | Built and tested, but nothing shows it improves results yet. May change or be removed | Graphiti and Neo4j graph memory, Greptile review, the structured fixer and reviewer, memory recall, the [learning pipeline](patchrecall/experimental/learning) |

The local memory journal is Core because it is a cheap audit trail. Every outcome is written to an fsynced journal and indexed in SQLite, with no model call needed. Using that memory to help later tasks is Experimental until the memory study shows an effect. The learning pipeline has produced no trained weights. It stays experimental until trained weights beat the base model on the SWE-bench tasks.

## Installation and configuration

**Requirements:** Node.js 24+, Git, and [uv](https://docs.astral.sh/uv/) for the engine installer (it provisions Python 3.12 for Aider). Docker is only needed for container checks, local Neo4j, or the SWE-bench evaluation.

| Command (from `patchrecall/`) | What it does |
| --- | --- |
| `npm run doctor` | Checks Node, Git, dependencies, build, data directory, port 3000, Python and uv, Aider, the saved model and reviewer, credential presence (never values), Docker and WSL. `-- --json` for a machine-readable report |
| `npm run setup:engines` | Installs pinned Aider, Graphiti and the Greptile CLI into `.engines/`. Downloads packages, makes no model calls |
| `npm run dev` | Starts the app at `http://127.0.0.1:3000` |
| `npm run build` then `npm start` | Production build |
| `npm run verify -- …` | Verifies a branch from the command line |
| `npm run reliability -- --dry-run` | Plans the 30-run reliability measurement (target: 95% finish without an infrastructure error) |

Keys can be saved in **Engines → Connections**, or in `patchrecall/.env.local` (copy `.env.example`; it is git-ignored). They are read by the local server and never sent to the browser.

| Variable | Needed for |
| --- | --- |
| `OPENAI_API_KEY` | OpenAI or a compatible provider |
| `ANTHROPIC_API_KEY` | Anthropic models through Aider |
| `GOOGLE_API_KEY` / `GEMINI_API_KEY` | Gemini through Aider or Graphiti (each falls back to the other) |
| `OPENROUTER_API_KEY` | OpenRouter through Aider |
| `AUTOMATECLI_REVIEW_API_KEY` | An authenticated model review endpoint |
| `GREPTILE_API_KEY` | Greptile review with an organization key |
| `NEO4J_URI`, `NEO4J_USER`, `NEO4J_PASSWORD` | Graph memory. Start a local Neo4j with `docker compose --env-file .env.local up -d` |
| `PATCHRECALL_DATA_DIR` | Moving the data directory (default `patchrecall/.patchrecall/`) |
| `PORT` | A port other than `3000` |

A model on your machine, such as Ollama, needs no key. [needed.md](patchrecall/needed.md) lists every prerequisite and credential route.

Projects can be connected from a GitHub HTTPS URL, a local Git repository, or a plain folder, which is copied into a managed snapshot. Connecting only inspects the source. It suggests check commands for Node (npm, pnpm, Yarn), Python and uv, Maven, Gradle, Cargo, Go, .NET and CMake, and you can edit them.

## Architecture

```mermaid
flowchart LR
  CLI["verify CLI"] --> WF
  UI["Browser UI<br/>Next.js · React"] -->|"127.0.0.1:3000"| API["Local Node server<br/>API · readiness"]
  API --> WF["Workflow<br/>baseline · edit · checks · review · verdict"]
  WF --> Git["Git worktrees<br/>and snapshots"]
  WF --> Checks["Your checks<br/>host or Docker"]
  WF --> Coding["Coding<br/>Aider · account CLIs"]
  WF --> Review["Review<br/>model reviewer · Greptile"]
  WF --> Memory["Memory<br/>SQLite index · journal"]
  Memory -.->|experimental| Graph["Graphiti · Neo4j"]
```

| Path | Contents |
| --- | --- |
| [`patchrecall/server/`](patchrecall/server) | The server: HTTP API, workflow, verify, verdict rules, store, memory journal |
| [`patchrecall/server/engines/`](patchrecall/server/engines) | Adapters for coding, review and memory engines, and their support levels |
| [`patchrecall/cli/`](patchrecall/cli) | `verify`, `doctor`, `reliability` and the evaluation commands |
| [`patchrecall/src/`](patchrecall/src) | The Next.js interface: landing page and `/workspace` |
| [`patchrecall/eval/`](patchrecall/eval) | Evaluation harnesses: fixtures, memory, SWE-bench |
| [`evaluation/`](evaluation) | Protocols, fixtures and memory sequences |
| [`patchrecall/tests/`](patchrecall/tests) | 496 tests across 55 files |

The application folder keeps its original name, `patchrecall`, so saved paths, branch names and memory namespaces stay valid.

## Development

From `patchrecall/`:

```bash
npm test            # 496 tests, about 10 minutes
npm run typecheck
npm run build
```

The tests use real temporary Git repositories, worktrees, subprocesses and HTTP servers, with deterministic stand-ins for models and reviewers. Passing tests show the orchestration works. They say nothing about model quality, which is what the [evidence studies](#evidence-status) are for. CI runs the same three commands on Ubuntu and Windows. [TESTING.md](TESTING.md) is the full runbook, and [CONTRIBUTING.md](CONTRIBUTING.md) covers how to add an engine and how evaluation pre-registration works.

## Documentation

- [patchrecall/README.md](patchrecall/README.md): full reference for runs, memory, folder imports and the HTTP API
- [patchrecall/SECURITY.md](patchrecall/SECURITY.md): trust boundaries and per-engine environments
- [patchrecall/CONNECTIONS.md](patchrecall/CONNECTIONS.md): connecting your own coding tools
- [patchrecall/ENGINE_STATUS.md](patchrecall/ENGINE_STATUS.md): live engine checks and the reliability record
- [evaluation/swebench/README.md](evaluation/swebench/README.md): setting up and running the SWE-bench study
- [UNDERSTAND.md](UNDERSTAND.md): architecture and verification guide
- [CHANGELOG.md](CHANGELOG.md)

## Acknowledgements

AutomateCLI orchestrates independently distributed projects, including [Aider](https://github.com/Aider-AI/aider), [Graphiti](https://github.com/getzep/graphiti), the [Greptile](https://www.greptile.com/) CLI and [Neo4j](https://neo4j.com/). It does not claim authorship of their engines or the training of their models. See [THIRD_PARTY_NOTICES.md](patchrecall/THIRD_PARTY_NOTICES.md).

## License

[Apache License 2.0](LICENSE). The engines it orchestrates keep their own licenses.
