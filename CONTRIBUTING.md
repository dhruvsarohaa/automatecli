# Contributing to AutomateCLI

Thanks for helping. This is a working prototype for trusted, single-user local use, so the most useful contributions are fixes, tests, clearer evidence and honest documentation. Please open an issue before starting anything large.

## Set up

You need Node.js 24 or newer, npm and Git with worktree support. Docker and uv are optional and only needed for container checks, a local Neo4j and installing the engines.

```bash
git clone <repository-url>
cd <repository-folder>/patchrecall
npm ci
cp .env.example .env.local     # PowerShell: Copy-Item .env.example .env.local
npm run dev                    # http://127.0.0.1:3000
```

Use `127.0.0.1`, not `localhost`: the API only accepts its exact origin. `npm run setup:engines` installs Aider, Graphiti and the Greptile CLI, but you do not need them to work on the app, the tests or `verify`.

The app lives in `patchrecall/`. The folder and the data directory keep their original name, `patchrecall`, so saved paths, branch names and memory namespaces stay valid.

## Test, typecheck, build

Run these from `patchrecall/`. CI runs all three on Ubuntu and Windows, so they should pass on both.

```bash
npm test                           # the whole suite
npx tsx --test tests/verify.test.ts   # one file
npm run typecheck
npm run build
```

- The tests create commits in temporary repositories, so Git needs an identity: `git config --global user.name "You"` and `git config --global user.email "you@example.invalid"`.
- Tests use real Git repositories, worktrees, subprocesses and HTTP, with deterministic stand-ins for models and review services (see `server/engines/fixtures.ts`). They must not need a network, an API key or Docker. Passing tests show the orchestration works; they say nothing about model quality.
- Change behaviour and its test in the same commit. A bug fix should come with a test that fails without it.

## Commit style

- One logical change per commit. The summary is a short imperative sentence in sentence case with no trailing period, for example `Verify a branch from the workspace` or `Refuse framing, cross-site requests and plain-HTTP key endpoints`.
- Use the body to say what changed and why, wrapped at about 72 characters. Say what you did not verify, too.
- If an AI tool wrote a large part of the change, say so with a `Co-Authored-By:` trailer.
- Never commit secrets, `.env.local`, or anything under `.patchrecall/` or `.engines/`. They are git-ignored; keep it that way.
- Do not describe a number or a result that was not measured. If a figure needs a real run, leave it as a clearly marked placeholder.

## Adding an engine

An engine is an adapter behind one of three interfaces in `patchrecall/server/engines/types.ts`:

| Role | Interface | What it does |
| --- | --- | --- |
| Repair | `RepairEngine` | Edits code in the run's worktree from the task, baseline evidence and recalled context |
| Review | `ReviewEngine` | Reviews the candidate against the comparison branch and returns findings |
| Memory | `MemoryEngine` | Serves recall and stores outcomes |

To add one:

1. Write the adapter in `patchrecall/server/engines/<name>.ts`. Give it a stable `id` and a display `name`, and implement `checkReadiness` so the app can say plainly why it is not ready.
2. Register it in the constructor of `EngineRegistry` in `server/engines/registry.ts` with `registerRepair`, `registerReview` or `registerMemory`. Users then select it through `settings.engineRegistry`.
3. A review engine must return the SHA it actually reviewed in `reviewedSha`. The workflow treats a review as incomplete if that is not the candidate commit, or if it did not cover every change, and verify turns that into a Blocked verdict. Do not weaken that check.
4. Run the engine with a minimal environment. Give it only the credentials it needs, as the existing adapters do in `server/env.ts`, and never put keys in URLs or logs. Model endpoints must be HTTPS or plain HTTP on loopback.
5. Cover it with a test that uses a stand-in for the external service, in the style of `tests/engines.test.ts` and `tests/verify.test.ts`. Add an entry to `getAttributions()` and to `patchrecall/THIRD_PARTY_NOTICES.md` if the engine wraps someone else's project, and do not claim authorship of it.
6. Document what it needs in `patchrecall/needed.md` and `patchrecall/CONNECTIONS.md`.

## How evaluation pre-registration works

The evaluation exists to find out whether AutomateCLI helps, including when it does not, so the questions and the pass or fail rules are written down before any run.

- The protocols are [`evaluation/PROTOCOL.md`](evaluation/PROTOCOL.md) and [`evaluation/swebench/PROTOCOL.md`](evaluation/swebench/PROTOCOL.md). They state the questions, conditions, metrics, repeats, stopping rules and what would count as no effect or a negative result.
- Values that depend on a choice not yet made (the model, the dataset revision, the budget, the verify reviewer) are written as `TBD` placeholders. They must be set and committed before the first registered run. The harness refuses a registered run while any placeholder remains or while the protocol file has uncommitted changes.
- A run before that is a pilot. Pass `--pilot`; every record and summary is labelled pilot and is not a result.
- Do not change a protocol after seeing results to make a result look better. If it has to change, make it a separate, visible commit that says why, and keep the old text in the history.
- Invalid runs are recorded and reported, never retried or dropped. Registered output lands in `evaluation/runs/<timestamp>/`, which Git ignores; copy a registered result to `evaluation/results/` to keep it.
- Never put hidden tests, gold patches or memory text that states the answer anywhere the agent can read. The leak tests exist to catch this, and a change that weakens them needs a strong reason.

## Reporting security problems

Do not open a public issue for a vulnerability. Read [`patchrecall/SECURITY.md`](patchrecall/SECURITY.md) for the trust boundaries first, and contact the maintainer privately.
