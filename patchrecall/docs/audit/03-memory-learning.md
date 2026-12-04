# Audit 03: memory and learning

Scope: `server/local-memory.ts`, `memory.ts`, `memory-journal.ts`, `memory-timeline.ts`, `learning.ts`, `history-summary.ts`, `analysis-cache.ts`, `context-policy.ts`, `eval/memory/**`, `cli/eval-memory.ts`.
Line numbers refer to the files before this workstream's commit.

## Measured effect on recall

`npm run eval:memory -- --recall-bench` (new, retrieval only, no model, deterministic). Fixed corpus of 16 documents, 9 queries (7 with an applicable lesson, 2 with none), laid out as `server/workflow.ts` lays out the query. The corpus was written by one author, so read it as a regression harness and not as a general accuracy claim.

| Measure | Before | After |
|---|---|---|
| Recall of applicable lessons | 100% | 100% |
| Precision of returned lessons | 10.8% | 85.7% |
| Irrelevant lessons returned per query | 10.89 | 0.22 |
| Negative queries that still returned something | 100% | 0% |
| Duplicate share of returned lessons | 16.8% | 0% |
| Diagnostic, foreign-project or deleted lessons returned | 0 | 0 |

Before, almost every query returned the whole corpus up to the limit of 12, in index order.

After the filter, recall tops up to three lessons with the most recent verified ones (conventions first), labelled "recent project lesson, not matched to this task" and ordered last. The benchmark shows 2.00 of these per query on average and counts them in none of the measures above. This was needed because the sequence evaluation's arm 2 depends on a convention from task 1 reaching task 3, which shares no words with it: the old recall delivered that only by matching everything. Lexical retrieval cannot link "shipping note" to "formatMoney"; the top-up is the honest way to still show project conventions without claiming relevance. Consequence for evaluation: arm 2 results from before this change are not comparable in what text was recalled.

## Findings

### P0

**P0-1. Recall returned the whole memory for nearly every task.** `local-memory.ts:127-128`. Every token of the task and failure log, including "the", "in", "for", "fix", "test", was turned into a prefix term (`"for"*`) and joined with OR. Any lesson sharing one everyday word matched. The 24-term cap was applied to the first unique tokens, so a task of ordinary length pushed every term of the observed failure out of the query. Scenario: task "Fix the failing test for the invoice total rounding", with no related lesson, was shown four unrelated lessons about forms, README text and temporary directories. Fixed in this workstream's commit: stop words, numbers and hashes are dropped, identifiers/error codes/file names are exact terms, prefixes only for stems of four or more characters, the task keeps its own term budget, and `recall()` requires two matching terms (or one identifier) when the query has four or more terms.

### P1

**P1-1. An accepted convention was indexed for any run with a `memoryNote`, and rebound to whatever commit the run currently showed.** `local-memory.ts:105`. `put()` overwrote `commit_sha` on conflict. Scenario: a convention accepted at commit A, then a retry produces candidate B that is unreviewed; the convention is re-indexed as bound to B. Fixed: it is created only for a verified candidate; an existing convention keeps its commit and files and only takes an edited body.

**P1-2. A stored "Checked candidate" outcome stayed checked after its own verification stopped holding.** `local-memory.ts:106-108`. Only the verified path wrote `outcome-<run>`; nothing demoted it when test-integrity flags or a changed review applied to the same candidate. Fixed: `withdrawOutcome()` turns it into a diagnostic. An outcome for an earlier candidate of the same run stays bound to its own commit.

**P1-3. Lessons were never checked against the code they describe.** `facts()` filtered only `context` documents by commit. Scenario: a lesson about `cache.ts` recorded at commit A is shown unchanged after `cache.ts` was rewritten. Fixed: documents now record the files they concern (new `files` column, migrated in place). The `search` operation diffs the lesson's commit against the current indexed commit, labels the fact "possibly stale: ..." (or "commit not in this repository"), and orders those facts after current ones. A lesson with no recorded files makes no claim.

**P1-4. A candidate check with no recorded commit was stored as run on the candidate.** `local-memory.ts:92`. `check.commitSha || run.candidateSha`. `recordedEvidence(sha)` then let a check vouch for a commit it never ran on. Fixed: only baseline checks fall back to the base commit.

**P1-5. One unreadable learning record broke the inbox, and a crash could create one.** `learning.ts:80-87`. `writeFile(..., {flag: "wx"})` is not atomic; a crash left truncated JSON under the final name, `capture` then treated it as captured and never rewrote it, and `list()` threw on `JSON.parse` for every later call. Fixed: write and fsync a temporary file, link it into place (EEXIST still protects approvals, with a fallback to exclusive create where hard links are unsupported), and `list()` skips an unreadable record with a logged reason.

**P1-6. A damaged journal record failed the remember phase permanently.** `memory-journal.ts:97-101`. `capture` re-read the deterministic record path, and a `SyntaxError` was rethrown. Fixed: an unreadable or invalid record is quarantined and rewritten from the run. The journal rename also retries on `EPERM`/`EACCES`/`EBUSY`, which Windows raises when an indexer holds the destination.

### P2

**P2-1. Duplicates.** Retries of one task produced one outcome each with the same title and files, and all were recalled. Fixed: folded into the best-ranked one; the other run ids stay in `source`.

**P2-2. Tombstones were ignored by the local search.** `api`/`workflow` pass `tombstones` in the payload, `request()` dropped it. Fixed: excluded.

**P2-3. Pins were lost on a claim refresh.** `replaceOverviewClaims` called `put()` with `pinned` unset, which wrote 0. Fixed.

**P2-4. Document ids were global.** `documents.id` is the primary key and `ON CONFLICT(id)` updated another project's row. Same for `test_records`. Fixed: a colliding write from another project is refused. Deferred: a composite key. It needs a table rebuild and every reader keyed on id would change; ids are UUID-based so collisions need a copied data directory.

**P2-5. `learning.ts:76` `baselineFailed` was true for a baseline check that could not run** (`code` null with an error). Fixed.

**P2-6. History text overclaimed.** `history-summary.ts`: "0/0 checks passed (100%)" for runs with no checks; "0 review findings" for a review of a different commit; "memory active" counted repository context that every run receives. Fixed.

**P2-7. Timeline "used in later runs"** matched any fact when the fact text was empty or the note was a word long (`memory-timeline.ts:73`). Fixed with a 12 character floor.

### P3

- `analysis-cache.ts`: temporary file is not fsynced before rename. Deferred: the cache is derivable and re-computed.
- `LocalMemory.use()` reopens the database and re-runs the schema on every call. Deferred: measured cost is small next to the model calls around it, and a long-lived handle changes the multi-process behaviour that the tests rely on.
- `memory-journal.ts`: a leftover `.tmp` after a crash is never cleaned. Harmless (ignored by the name filter).
- Accepted conventions that exist only in store data and are unverified under today's rules (older runs without `integrity`) are not re-created if `memory.sqlite` is rebuilt. This follows `candidateEligibility`'s own rule that such history is diagnostic.
- Journal/SQLite crash window: SQLite is written first (`onCapture`), the journal second, and `reconcile` rebuilds SQLite from store data on start, so no step needs to be replayed from the other. No change.
- `context-policy.ts`, `memory.ts`: no defects found.

## Evaluation

- Added `eval/memory/recall-bench.ts` and `--recall-bench`. It measures what the recall phase controls and is reproducible. It does not replace the model-driven sequence evaluation, which measures use of a lesson.
- The sequence evaluation's arm 3 (`transplantMemory`) copies documents without `files`, so transplanted lessons make no staleness claim. That is intentional, because donor commits do not exist in the recipient repository. Arm 2 now sees the new recall behaviour; results from before this change are not comparable on recall text.

## Cross-area proposals

1. `server/workflow.ts:133` builds the query by hand. Keep it, but note `LocalMemory.recall()` expects exactly the `"\nObserved baseline failures:\n"` separator to give the task its own term budget (`recallTerms`). Export that constant if the layout changes.
2. `server/task-context.ts:8` calls `memory.search(project.id, run.task, "knowledge", 40, 0, run.baseSha)`. Change to `memory.recall(project.id, run.task, { limit: 8, sourceSha: run.baseSha })` so the context packet gets the same precision filter and de-duplication as `run.facts`. The `allowed` filter still applies afterwards.
3. `server/api.ts:602` uses sync `facts()` for the memory search box, which has no staleness label. Use `await this.workflow.local.request("search", project, ...)`.
4. `src/components/workspace.tsx:808-811` shows "Run outcomes n/m" and "All runs ready" from `successfulRuns`, which counts finished runs, not verified ones. Rename the label or use `candidateVerified`.
