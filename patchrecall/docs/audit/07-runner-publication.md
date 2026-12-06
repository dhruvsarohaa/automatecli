# Audit 07: runner CLI and publication

Scope: `cli/runner*.ts`, `cli/automatecli.ts`, `cli/doctor.ts`, `cli/local-pilot.ts`, `server/contribution*.ts`, `server/publication-journal.ts`, `server/folder-apply-journal.ts`.
Line numbers refer to the files before the fixes below.

## Already sound (checked, no change)

- Credential vault: random 256-bit device credential written to the OS vault before redemption, secrets only via stdin to fixed helpers, no secret in argv or output.
- Checks run with `--permission`, read access scoped to the candidate worktree, and a stripped environment (`fixedEnvironment`, no `PATH`, no tokens).
- Double execution: `executor.lock` plus an exclusive attempt directory reservation; an interrupted producer is never replayed.
- Git apply creates one new branch through a single `update-ref` transaction that verifies the live HEAD; never touches the checkout.
- Publication push has no force, no `+` refspec, a pre-push hook that pins the remote old SHA, an approval digest over the exact commit, expiry, account and policy digest.

## Findings

### P1-1 One failed lease renewal aborted the whole local job
`cli/runner-execute.ts:61-73`. Any error from `renewLease`, including a single dropped connection (`RunnerRequestError(0)`), called `cancel.abort(error)`. A minutes-long model run was discarded although the lease still had most of its lifetime left.
Fixed in 941f3db. Retryable failures now retry with bounded backoff; the expiry timer still ends the job when the lease truly runs out. Non-retryable errors (revoked credential, stale lease) still abort.

### P1-2 A service-side cancel or an expired lease crashed the whole runner
`cli/runner-execute.ts:41, 72, 143-147`, `startRunnerExecution:167`. The abort reason was rethrown out of `runStagedLease` and out of the polling loop, so a long-lived `runner start` exited with code 1 and a generic message whenever one job was cancelled or timed out.
Fixed in 941f3db. A cancelled, stale or expired lease now returns `lease-lost` and the runner keeps polling. A revoked credential or an identity mismatch still stops it.

### P1-3 Ctrl-C or a crash mid-job made every restart fail until the lease expired
`cli/runner-execute.ts:84-92`. SIGINT/SIGTERM surfaced as "Runner command failed. Check the arguments..." (exit 1). Because a repeated pull returns the same lease, the restarted runner found a reservation without a terminal receipt and threw "needs reconciliation" on every start, while the hosted job waited for the lease to expire.
Fixed in 941f3db. A requested stop returns `interrupted` and reports the attempt as failed. On restart, an attempt with no replayable result is settled with a durable `failed` receipt at `lastSequence + 1` and is never re-executed; a second delivery replays that receipt. An approved-source attempt with a saved prepared result still resumes the transfer.

### P1-4 A dropped connection while reporting the result crashed the runner
`cli/runner-execute.ts:51-53, 169`. `send` retried twice, then the exception left the loop although the terminal receipt was already durable.
Fixed in 941f3db. The loop backs off and continues; the same lease replays the saved receipt.

### P1-5 A refused folder apply blocked every later apply and littered the user's folder
`server/folder-apply-journal.ts:112-137`. `prepare` created `.automatecli-backup-<id>` inside the user's folder and the operation directory before validating originals. If it then failed (for example "Original changed since import"), the backup folder stayed and the operation had no `intent.json`, so `discover` reported it `invalid` and `FolderImports.apply` refused all later applies as an uncertain previous operation.
Fixed in d9dc804. Preparation removes what it created while no intent exists (the source folder has not been touched at that point), and `discover` ignores operations that never reached an intent.

### P2-1 Plain AI bans were read as permissions
`server/contribution-policy.ts:94-101`. "No AI-generated pull requests are accepted here." matched the allowance wording and returned `permitted`, so publication was not blocked.
Fixed in 5045e6e. `no AI...`, `unwelcome` and `disallowed` count as bans unless the sentence says something is not required.

### P2-2 Runner doctor listed raw states with no remedy
`cli/runner-doctor.ts:30-37`. The user got `service: "unavailable"` or `digest-mismatch` without a step to take.
Fixed in d0cafa3. The report gains `problems: [{ id, problem, fix }]` naming the exact command or policy field for Node, Git, Ollama and the model.

### P2-3 Truncated publication journal gave a raw parser error; failed write left a temp file
`server/publication-journal.ts:50, 75-78`.
Fixed in d9dc804. The error says the file is preserved and needs recovery; a failed write removes its temporary file.

### P2-4 A credential is left in the vault after a refused registration
`cli/runner.ts:53-64`. The credential is written before `redeem`. If redeem and the follow-up presence check both fail definitively (401/403, expired code), the unusable entry stays in the OS vault. Deferred: removing it needs a distinction between a definitive refusal and a lost response that the client does not expose; the entry is keyed to a device UUID that can no longer be paired, so impact is clutter, not exposure.

### P2-5 Replayed receipt from a different lease throws
`cli/runner-execute.ts:129`. If the same attempt is redelivered under a new fencing token, the saved receipt is refused with an error that stops the runner. Deferred: the correct behavior depends on how the service reassigns attempts (cross-area, see proposals).

### P3 items (deferred)
- `server/folder-apply-journal.ts:184-208`: a conflict at path k leaves paths 0..k-1 applied. This is reported as `partial` and is recoverable with the digest-approved `recover` command, which is the intended explicit-consent design. A pre-pass over all originals would only narrow a tiny window.
- `server/publication-journal.ts:71-79`, `server/folder-apply-journal.ts:73-77`: rename is not followed by a directory fsync (the launcher does this on POSIX). Power loss could drop the last receipt; the chain checks then fail closed rather than apply wrongly.
- `server/contribution.ts:333`: push relies on an explicit URL and refspec. User git config such as `url.<x>.insteadOf` or `push.followTags` is not neutralized. Low risk for a freshly created commit.
- `server/contribution.ts:189-194`: the "already executing" guard is per process; a CLI and a server on the same data directory are not mutually excluded (the journal and pre-push pin still prevent a double push).
- `cli/automatecli.ts:203-221`: no SIGINT handler during `verify`, so an interrupted run leaves its worktree and branches. `runVerify` cleans up only on normal exit.
- `cli/local-pilot.ts`: development script, writes prompts and responses to a retained directory by design; loopback only.
- `cli/doctor.ts:156`: the Node check compares the major version only.

## Cross-area proposals

1. `server/hosted/**` (owner 06): when a runner reports `failed` for an attempt whose lease is still live, release the job without waiting for lease expiry and let the console show "runner stopped" rather than "lease expired". The runner now sends this on a requested stop and on restart.
2. `server/protocol/**` (owner 06): define behavior for redelivering an attempt under a new fencing token (currently the runner refuses a receipt saved for the old token). Either keep the attempt id stable and accept the saved receipt re-signed with the new fence, or issue a new attempt id.
3. `server/folder-imports.ts` (not owned by any named stream): include the operation's `backupDirectory` in the apply error returned to the user when a previous operation blocks a new apply, so the message names where to look.

## Tests added

- `tests/runner-lease.test.ts` (6): renewal blip, cancelled lease, revoked credential, requested stop, restart after crash, reporting retry.
- `tests/folder-recovery.test.ts` (+2): refused apply leaves nothing, orphan operation ignored.
- `tests/contribution-journal.test.ts` (2), `tests/runner-doctor.test.ts` (2), `tests/contribution-ban-wording.test.ts` (2).
