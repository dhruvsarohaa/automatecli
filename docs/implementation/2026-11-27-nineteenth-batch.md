# Paired runner evidence and exact draft PR qualification

Package 4.4 now connects a paired approved-source runner to the publication ledger. A separate result route accepts artifact manifests and candidate evidence. The dispatcher resolves stored bytes through the private artifact service and validates each manifest against the current workspace, attempt, lease and fence. It checks the reported candidate against the immutable job, including the base, model, check plan, review and integrity records. An approved-source job can complete after recording evidence while the declared artifact bytes remain available. Only verified candidates qualify for draft PR approval.

The local publication fixture paired over verified HTTPS, pushed five artifact files through the runner upload transport and submitted a manifest and evidence. It rejected premature completion, a forged manifest hash, a mismatched candidate tree and completion with an unavailable artifact. An exact retransmission returned the original receipt. Event history preserved the workspace evidence projection and omitted private storage keys.

The owner preview and approval endpoints bound the fixture publication to an exact SHA and tree. The trusted publisher pushed those Git objects to a real local bare repository and recorded one simulated draft even when two callers retried the publication. The fixture supplied synthetic check, review and integrity records and an operator-registered bare repository holding the candidate. Qualification used ₹0 in paid infrastructure or model calls. [Runner transport](../../patchrecall/server/hosted/runner.md#transfer-approved-source-artifacts-in-a-local-fixture)

## Verification

- 101 publication, protocol and customer event projection tests passed.
- 31 artifact, dispatch and hosted startup tests passed.
- The full 14-case Windows runner suite passed. A focused 12-case rerun covered the added metadata-only gate and confirmed that the existing lifecycle receipt is still accepted.
- Typecheck, the hosted build and the offline isolated production-dependency smoke test passed.

## Remaining work

Package 4.4 still needs an installed runner path that exports evidence from its actual repair, along with the hosted UI, Linux and live non-Git qualification and feedback. Live GitHub publication remains subject to the plan's provider qualification.
