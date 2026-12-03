# Installed runner candidate sharing

The Windows runner can stage and execute a Git repair with explicit `--share-candidate` consent. The sharing choice is part of the opaque task commitment. Default execution still uses metadata-only leases. The shared runner prepares the exact reviewed text diff, check exit records with output hashes, review and integrity results and structured evidence. It binds those files to the live job, attempt and lease. Task text, prompts, machine paths and raw check output stay on the workstation.

The runner persists a prepared result before starting the upload. A new process can resume the same live lease using the original artifact request identities and event IDs without rerunning the model, checks or review. The runner refuses changed evidence, binary diffs, credential-pattern matches and evidence from a different workspace or lease. [Runner setup and commands](../../patchrecall/server/hosted/runner.md#transfer-approved-source-artifacts-in-a-local-fixture)

The publication fixture uses an operator-registered bare Git repository for the exact candidate objects. The sharing command delivers verification evidence, and the publication service separately checks the owner's approval and chosen repository target.

## Verification

- The full installed Windows suite passed all 16 cases. The sharing fixture interrupted the third artifact upload after two confirmations. Starting again completed all five transfers and accepted one manifest, one evidence event and one completion. It made no additional model calls. Owner approval and a real bare Git push produced one simulated draft PR at the exact candidate SHA and tree. This fixture uses a deterministic loopback model endpoint and executes real Git and Node checks.
- The separate live Windows smoke passed all 13 cases with native Ollama 0.40.16 and `qwen2.5-coder:1.5b`, with cloud inference disabled. The loaded context was 8,192 tokens. The committed baseline failed its check. Candidate `2a1dbec59fbd13c17d285f8769d9d05a5d2de793` passed, was reviewed at the same SHA, reached hosted `verified` status with five artifacts and applied after explicit local approval.
- The 102 publication, protocol and hosted startup tests passed. Typecheck and hosted build passed. All qualification ran under the ₹0 cap. The owned Ollama listener stopped. Automatic command review blocked recursive cleanup, so the downloaded model cache remains in the test temp directory.

## Remaining work

Package 4.4 still needs automated Git object handoff, live GitHub qualification, hosted feedback and UI, Linux repair and a live non-Git run. The current Windows sharing profile covers verified Git text repairs.
