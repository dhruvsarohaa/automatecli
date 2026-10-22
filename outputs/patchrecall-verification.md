# AutomateCLI verification — 22 October 2026

The application remains in `patchrecall/` and retains `.patchrecall/`, repository namespaces, saved executable paths, and existing branch/worktree identifiers. The product name is AutomateCLI.

## Passed checks

- 31 automated tests passed using temporary Git repositories, real Git clones/worktrees/subprocesses/HTTP, and deterministic stand-ins for model/review services. Coverage includes clone URL validation, concurrency/reuse, cleanup/cancellation, toolchain detection, subprocess credential filtering, fixed candidate review identities, dirty/detached originals, durable memory replay/deduplication, diagnostic separation, and interrupted-run recovery.
- The diagnostic workflow tests establish preparation before baseline checks, baseline before recall/coding, exact failed-baseline/passing-candidate evidence, error-location extraction, honest all-passing feature requests, immutable command/runtime configuration across review repairs, retained baseline artifacts/memory, launch failures that block coding, and protection against baseline checks rewriting tracked source. Subprocess tests retain output on timeout and use null when no process exit code exists. Supported extractor cases include Python tracebacks, Node/file-URI stack locations, TypeScript, Java/Maven, Go, and Rust output; this is conservative text extraction, not universal compiler parsing or root-cause inference.
- Production `npm run build` passed after the final UI correction, including TypeScript compilation.
- `python -m py_compile python/memory_bridge.py` passed.
- A live GitHub clone of `octocat/Hello-World` through the actual connector succeeded; reconnect reused the managed checkout. It correctly detected no validation commands. This was a separate test directory, not an application registration.
- Browser checks exercised GitHub/local connection controls, invalid URL feedback, cancellation/keyboard dismissal, repository readiness, pending memory receipts, and desktop/mobile layouts at 1440, 1280, and 390 pixels. Simulated repository/run/provider states were route-intercepted UI fixtures, never inserted into the real store.
- A delayed diagnostic search test confirmed collection/query controls are disabled while pending; navigating away/back aborts the request and prevents stale diagnostics appearing in the verified collection. Updated captures were opened and checked.
- Final local HTTP checks returned 200; real store had zero projects and zero runs, and saved settings matched the pre-change backup. Existing `.env.local` was not edited.
- Diagnostic UI checks used labeled route-only fixtures for failing/passing/incomplete/historical baselines at desktop, 1280px, and 390px mobile. Baseline and candidate outcomes remained distinct, keyboard tabs worked, no page-level horizontal overflow was observed, and source links targeted the captured output with a visible teal outline. The initial outline assertion expected an exact 2px computed value; browser scaling produced 1.6px, and a targeted follow-up confirmed the link, visible matching output, and positive outline. No source change was required for that assertion.

## Live external checks and limits

Earlier live checks on 21 October found installed Aider/Graphiti version checks, Greptile authentication/configuration access, Neo4j authentication/read, and a 768-dimensional Google embedding request passing. Shared Gemini text requests returned HTTP 503, including through the installed Aider provider client. Live inference/review/extraction was not rerun for the diagnostic feature. These are point-in-time observations, not future availability guarantees.

No completed live model-backed Aider → validation → Greptile → Graphiti run has been established. No claim of model training, fine-tuning, measured repair-quality improvement, remaining provider token balance, or guaranteed Greptile review credits is supported. Docker was absent, so actual container execution was not exercised. Private GitHub cloning depends on existing Git credentials and was not live-tested.

Toolchain detection covers common root manifests, not every repository configuration. Custom commands, authorization, private package access, missing native tools, and service outages may require user action. Clean candidate worktrees exclude original uncommitted edits and do not alter them. No automatic merge or push occurs.

Important outcomes are written to a local fsynced journal before graph synchronization. Remote failures remain pending, retry with backoff, and pause after eight automatic failures until manual retry. This does not guarantee writes during a disk failure, exactly-once upstream extraction, or cloud availability. Diagnostic history is not treated as verified knowledge.

New runs use prepare → diagnose → recall → repair/implement → test → review → retain/accept knowledge. Baseline failure itself does not stop a repair; an interrupted check or altered tracked baseline does. Baseline captured output is immutable across attempts and included in local memory with explicit before/after roles. No AI root-cause explanation is generated. Existing historical runs have no invented baseline. Baseline and candidate use the same saved command plan/runtime selection, but external services or unpinned dependencies can still vary; comparisons do not guarantee identical machines or deterministic tests.

## UI review

The delegated finish review used the skill's degraded reviewer contract because the shipped role was unavailable. Its initial review accepted twelve captures and identified one pending-search collection race. The targeted verdict scored that fix resolved, with disposition ship. This verdict covers the named fix only. The mechanical detector ran once; inherited palette/type-ramp advisories were reported rather than used to justify unrelated restyling. See the local `.impeccable/review/automatecli-finish-review.md` for details.

The diagnostic extension received a separate fresh delegated review of seven valid captures. Its only material finding was stale five-stage DESIGN.md prose. A delegated documenter reconciled the workflow/evidence descriptions and surface brief without changing tokens, sidecar, or source. The focused verdict scored that documentation fix resolved with disposition ship, covering that fix only. The feature's detector pass ran once and reported 74 color, 81 type-size, and 6 radius advisories with zero non-advisory findings; unrelated incumbent drift was preserved. See local `.impeccable/review/diagnostics-finish-review.md`.

## Source delivery

The source archive includes a SHA-256 manifest and this verification report. It excludes real credentials, installed dependencies/engines, application data/backups, build outputs, test artifacts, Python caches, and review screenshots. The historical internal archive name remains available; `automatecli-source.zip` is the current branded copy. Earlier repository audits are historical references, not current live-service guarantees.
