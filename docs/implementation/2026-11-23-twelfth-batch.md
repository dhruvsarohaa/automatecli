# November 23, 2026 — Approved local Git apply

The Windows runner now takes a `candidate-ready` result through explicit local Git approval. The operator selects the completed attempt and enters the full candidate SHA at a local prompt. The runner checks the device-bound task, pinned repository policy and completed verification receipt. It validates the candidate's one parent and its committed file changes, transfers the exact commit with a Git bundle, and creates `automatecli-<runId>` in the selected repository. [Runner operator guide](../../patchrecall/server/hosted/runner.md)

The current branch, index and working files stay in place. Git verifies the staged base and creates the branch in the same reference transaction, with an entry in the local branch reflog. A second approval can report an already applied candidate by reading the branch. An interrupted transfer can leave unreachable Git objects until normal Git housekeeping. A successful apply changes local Git state only. The metadata-only service receives the same two lifecycle receipts as before.

The bundled Windows journey used native Windows Credential Manager, real Git and Node checks, PostgreSQL, verified HTTPS, and a loopback Ollama-compatible fixture. It covered a wrong candidate selection, a declined prompt, an existing branch at another SHA, a stale base and two simultaneous approvals. The approved branch contained the exact reviewed SHA. The original HEAD, staged and unstaged edits, and hosted event count were preserved.

`npm run test:hosted` passed all 152 tests with none skipped, including the final bundled Windows apply and reflog assertions. `npm run typecheck`, `npm run build:runner`, and `git diff --check` passed.

The batch stayed within the ₹0 cap. The model was a fixture. The installed WSL Ubuntu distribution had Git and D-Bus tooling on its PATH. Linux qualification still needs Node and the Secret Service client on that profile. Verified artifact sharing, draft PR publication, hosted feedback, the networked non-Git apply recovery journey and the later service gates remain open. [Implementation plan](../../AUTOMATECLI_SAAS_IMPLEMENTATION_PLAN_2026-11-16.md)
