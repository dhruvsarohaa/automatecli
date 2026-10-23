# Runtime Findings Reproduction Suite (`docs/analysis/reproduce_runtime_findings.ts`)

## Purpose
Comprehensive 1000-line test harness demonstrating empirical reproduction of 7 core runtime findings:
- `reproduceCandidateValidationIdentity()`: Finding F02 (mutating check vs frozen commit).
- `reproduceConcurrentFinishDispatch()`: Finding F03 (action double-click race).
- `reproduceFailedAttemptFileProvenance()`: Finding F04 (changed files provenance).
- `reproducePausedJournalReconciliation()`: Finding F05 (journal recovery after pause).
- `reproduceCorruptJournalFile()`: Finding F06 (single bad record blocking WAL).
- `reproduceToolchainPrecedence()`: Finding F07 (toolchain discovery ambiguity).
- `reproduceReviewParserContract()`: Finding F09 (Greptile parser edge cases).


### Mock Exported Functions
- `sum(a, b)`: Arithmetic mock helper.
