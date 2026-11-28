# Exact Git handoff from the installed runner

The local draft PR fixture now starts with a bare Git store that contains only the authorized base. The installed Windows runner shares the confirmed text patch and a versioned evidence file with the author and committer timestamps. The shared commit uses a fixed author and message so the task text stays local. The evidence remains tied to the checks, review and integrity results of the same candidate.

After owner approval, the publisher reads the confirmed files and verifies their checksums. It reconstructs the commit with the exact approved base and tests the patch in a temporary Git index and object store. The resulting tree must match the reviewed tree and every changed path must fall within the approved scope. A separate write adds the checked objects to the registered store without creating an import ref. The existing publisher then pushes the exact candidate and records one simulated draft PR. [Local publisher setup](../../patchrecall/server/hosted/publication/README.md)

The installed fixture verified that the candidate commit was absent before publication and that a modified artifact did not create it. A standalone Git test used a checksum-valid patch that produced a different tree and verified that the base store's object counts stayed unchanged. The legacy path for preloaded candidate objects still has independent regression coverage.

The draft-update contract now supports verification starting from the inspected PR head while pinning the upstream base independently. A native Git fixture rejected an approval with a stale head, then fast-forwarded the approved candidate and updated the original simulated draft once. Fetching review feedback and staging a follow-up from the hosted product remain separate work.

## Verification

- 30 native Git and PostgreSQL publication cases passed. Separate focused runs passed the wrong-tree quarantine and draft-head feedback regressions. All 85 protocol contract tests passed after adding draft-head approval support.
- All 16 installed Windows runner cases passed on the serial run with the expanded six-minute suite budget. The earlier five-minute runs passed the new handoff case and timed out during the later model-status regression. The runner and job deadlines stay enforced independently of the test suite budget.
- All 13 live Windows smoke cases passed with native Ollama and `qwen2.5-coder:1.5b`. The 8,192-token local run checked and reviewed `523b7ab05ca3ad00c69707a35314aeaf7475b072`, shared that candidate with the new format, and applied the same SHA after explicit approval.
- Typecheck and the hosted build passed. Qualification stayed within the ₹0 cap. The owned Ollama process was stopped after the live run, with the previously downloaded test model available for future smoke tests.

## Scope

The handoff supports the installed runner's single-parent Git text repairs and an operator-owned bare base store bound to the workspace project and repository grant. Live GitHub and managed storage still need qualification. Hosted feedback, the hosted UI, Linux execution and live non-Git evaluation remain open in package 4.4.
