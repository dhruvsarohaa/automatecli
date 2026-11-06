# AutomateCLI learning pipeline

> [!WARNING]
> Experimental. No fine-tuned weights have been produced, and nothing here is part of the default workflow. The commands below are run by hand from `patchrecall/`.
>
> This pipeline stays experimental, outside the main story, until trained weights beat the base model on the Phase 3 SWE-bench tasks.

Implemented foundation: two model roles, local evidence collection, curated dataset releases, independent LoRA training jobs, paired evaluation, explicit promotion and a budgeted provider gateway. **There are no newly trained weights yet.** This machine has 16 GB RAM and Intel integrated graphics; no CUDA worker or training packages were available. The supplied dry run correctly reports blocked prerequisites.

The two roles are **AutomateCLI Fixer** and **AutomateCLI Reviewer**. Their initial recipe uses independent LoRA adapters on `Qwen/Qwen2.5-Coder-1.5B-Instruct`, pinned to revision `2e1fd397ee46e1388853d2af2c993145b0f1098a`. Its [model card](https://huggingface.co/Qwen/Qwen2.5-Coder-1.5B-Instruct) identifies an Apache-2.0 pretrained base. This is a compact starting baseline, not a claim of optimal quality. Our future trained artifacts are role adapters plus their data/evaluation/version records; the base model retains its upstream attribution.

## Two connected loops

```mermaid
flowchart TD
  task[Task and project] --> route[Configured provider / budget router]
  route --> fixer[Aider or structured fixer]
  fixer --> snapshot[Committed candidate and checks]
  snapshot --> review[Separate reviewer request]
  review --> decision[Human decision and retained evidence]
  snapshot --> inbox[Local quarantine inbox]
  review --> inbox
  imported[Gradually gathered data] --> inbox
  inbox --> curate[Rights, secret checks, human labels and independent evidence]
  curate --> release[Deduplicate and split by project / fork family]
  release --> trainF[Train fixer LoRA]
  release --> trainR[Train reviewer LoRA]
  trainF --> evaluate[Compare with base on held-out cases]
  trainR --> evaluate
  evaluate --> promote[Explicit approval and versioned registry]
  promote --> local[Serve promoted adapters locally]
  local --> route
```

Every eligible run **through AutomateCLI** can add training candidates. Querying an LLM does not change its weights. The app does not monitor other applications or read consumer chat histories. Aider's internal provider requests are not intercepted: the collector reconstructs supervision from its recorded before/after source and checks. Queries through our optional gateway also retain local quarantined request/response traces, with provider/model/usage metadata. A raw trace is not automatically a trainable example.

Memory and fine-tuning are separate. Graphiti/local journal records can supply context immediately. Parameter changes happen only in an explicit training job on an approved dataset release. Continuous collection is enabled by default for new/current settings and can be disabled using **Engines → Learning capture**. Historical run settings with an explicit opt-out remain opted out.

## What enters each model's dataset

| Role | Input | Supervised target | Gate |
| --- | --- | --- | --- |
| Fixer | Task, source hashes/content, observed baseline checks | Bounded JSON edits producing the recorded candidate | Candidate checks tied to its SHA; no protected-file changes; completed no-findings review; named approval and independent evidence |
| Reviewer | Task, candidate diff/source and checks | Human-adjudicated complete review JSON, including true clean cases | Exact candidate identity, supplied locations, corrected findings, rights/license and named human adjudication |

Both successful and failed attempts are collected. Failed patches remain diagnostic examples and cannot be approved as successful fixer targets. Provisional fixer records captured before review are distinct from final reviewed records. A reviewer saying “no findings” is not ground truth; a human must adjudicate clean and defective examples. Each reviewer split must contain both classes. Fixture runs cannot train production adapters.

The collector is version 1: up to 24 modified existing regular text files, 16 KB per source, 128 KB total message data. Unsupported/binary/new/deleted files and oversized/incomplete captures retain limitations and cannot pass the training gate. This prioritizes complete examples over silent truncation. Secret detection is conservative and incomplete; review your data. Corpus cleaning does not make arbitrary source execution safe.

The inbox lives at `<data>/learning/inbox/`; `GET /api/learning` returns metadata and clearly states `automaticWeightUpdates: false`. Records are exclusively created; collection never overwrites a human disposition. This adds synchronous source-reading work to the workflow; it has not been latency-benchmarked.

## Gather and curate data

Use an active Python 3.12 environment for these commands. From `patchrecall/`:

```powershell
python experimental/learning/pipeline.py status
python experimental/learning/pipeline.py --inbox .patchrecall/learning/inbox status
```

For gradually gathered data, supply JSONL records in the same versioned `LearningRecord` shape used in `server/learning.ts`. Include `projectGroup` for the true repository/fork family, provenance/license, evidence and exactly three messages (`system`, `user`, `assistant`). The role target is the actual fixer/reviewer JSON contract, not arbitrary chat text. Import strips dataset-supplied approvals and does not overwrite IDs:

```powershell
python experimental/learning/pipeline.py import C:/approved-source/candidates.jsonl
```

Inspect a record before approving it. A named approval declares training rights for source and teacher output and points to independently checked evidence. Correct reviewer output with a separate JSON file when needed:

```powershell
python experimental/learning/pipeline.py approve RECORD_ID --by "Dhruv Saroha" --license "CONFIRMED-SOURCE-AND-OUTPUT-LICENSE" --independent-evidence "PATH-TO-REPRODUCIBLE-CHECKS-AND-HUMAN-REVIEW"
python experimental/learning/pipeline.py approve REVIEW_RECORD_ID --by "Dhruv Saroha" --license "CONFIRMED-LICENSE" --independent-evidence "HUMAN-ADJUDICATION-AND-CHECK-RECORD" --corrected-output corrected-review.json
python experimental/learning/pipeline.py prepare --output experimental/learning/data/release-001
```

Those uppercase values are required user inputs, not existing IDs/licenses/evidence. Records with fixture/sensitive/incomplete/invalid evidence cannot be approved. Approval metadata is an operator assertion; the pipeline does not independently establish copyright permissions or attest that a human is correct.

Dataset preparation is deterministic and immutable. It removes exact duplicate supervision, unions groups sharing exact source, and assigns project/fork families to approximately 80/10/10 train/validation/final-test splits. Fixer and reviewer examples from a project stay in the same split. It blocks known benchmark IDs and exact source hashes from the repository's `evaluation/fixtures`. This does not detect all semantic/near-duplicate contamination; audit lineage yourself. The current benchmark remains held out.

Default minimums per role are 50 train, 10 validation and 20 final-test examples, with both reviewer classes present. These are release guards, not scientific evidence that such a small corpus is sufficient. Insufficient releases write a blocked manifest and empty/partial datasets without starting training. Use multiple genuinely distinct projects; splitting individual edits from one project would leak context.

## Train two adapters in batches

On a user-provisioned Python 3.12 GPU worker, install `experimental/learning/requirements.txt` in a separate environment. No infrastructure, model downloads or paid jobs are started by the app's run hooks.

```powershell
python -m pip install -r experimental/learning/requirements.txt
python experimental/learning/train_pair.py --dataset experimental/learning/data/release-001 --output experimental/learning/artifacts/job-001
python experimental/learning/train_pair.py --dataset experimental/learning/data/release-001 --output experimental/learning/artifacts/job-001 --execute
```

The first command after installation plans both roles without downloading weights. `--execute` is required for optimization/downloads. CUDA is required by default; `--allow-cpu` explicitly permits slow CPU operation. Do not assume a GPU memory requirement before measuring it on your worker.

The recipe trains separate rank-16 LoRA adapters sequentially, with batch size 1, gradient accumulation, gradient checkpointing and mixed precision when supported. Only assistant target tokens contribute to loss. A tokenizer prefix mismatch or overlong complete example blocks training rather than silently changing labels or truncating targets. The trainer never loads final-test examples. Saved jobs record data IDs, base revision, actual package versions, losses, artifact hashes and `promoted: false`. Dependency bounds are provided; the optimizer path has not been run on this machine and no GPU compatibility claim is made from unit tests.

Repeat collection/curation and release a new dataset version after gathering useful new bug families or correcting labels. Do not retrain after every query: that increases cost, amplifies noise and makes leakage/forgetting harder to detect. The application does not automatically enqueue GPU work or launch a paid retraining scheduler.

## Evaluate and promote

Produce saved predictions from the unadapted baseline and trained candidate on the **same** validation cases. Each prediction JSONL row has `id`, `modelId`, `output`, optional `usage`/`latencyMs`, and `estimatedUsd` (null when unknown). Use immutable artifact IDs for candidates. Compare validation first; reserve the final test for a promotion decision:

```powershell
python experimental/learning/evaluate.py compare --dataset experimental/learning/data/release-001 --role fixer --baseline base-fixer.jsonl --candidate candidate-fixer.jsonl --output fixer-validation.json
python experimental/learning/evaluate.py compare --dataset experimental/learning/data/release-001 --role reviewer --baseline base-reviewer.jsonl --candidate candidate-reviewer.jsonl --output reviewer-validation.json
```

Fixer exact-match scoring is a supervised-format check, not functional bug-repair success. Reviewer precision/recall use human-labeled location/severity; explanation quality still needs review. Evaluation tracks token counts, latency and known estimated costs; unknown cost stays unknown. `qualityPass` is a configurable-policy-style gate implemented in code, not proof of generalization or a measured hallucination rate.

Before promotion, run both models through the actual application on independent held-out projects: preserve original/protected files, reproduce the failure, execute hidden checks, review findings and record cost/latency. Prepare final comparisons with `--split test` and at least 20 cases. Promotion also requires a separately human-reviewed functional evidence JSON with matching `datasetId`, adapter `modelId`, `role`, `caseIds`, nonempty `evidencePaths`, and explicit `passed`, `baselineComparisonPassed`, `costAndLatencyAccepted`, `humanReviewed` fields. This is an explicit experimental sign-off, not an automatic independent workflow evaluator or proof of actual billing.

```powershell
python experimental/learning/evaluate.py promote --job experimental/learning/artifacts/job-001/fixer/job.json --evaluation fixer-final-test.json --functional-evidence fixer-functional-evidence.json --registry experimental/learning/registry.local.json --approved-by "Dhruv Saroha"
python experimental/learning/evaluate.py promote --job experimental/learning/artifacts/job-001/reviewer/job.json --evaluation reviewer-final-test.json --functional-evidence reviewer-functional-evidence.json --registry experimental/learning/registry.local.json --approved-by "Dhruv Saroha"
python experimental/learning/serve_adapters.py --registry experimental/learning/registry.local.json --check-only
python experimental/learning/serve_adapters.py --registry experimental/learning/registry.local.json
```

The loopback service verifies promoted artifact identities, loads cached base weights with both adapters, and serializes role switching so two requests cannot accidentally use the wrong adapter. It does not download weights during serving. The registry retains previous active entries for an operator-reviewed rollback; no deployment or rollback is automatic. LoRA adapter loading/generation remains unverified until real trained artifacts and a suitable worker exist.

## Budgeted local/API/account access

Copy `providers.example.json` to the ignored `providers.local.json`, then deliberately enable providers and set role order. Every example provider starts disabled. Both remote access and unknown subscription cost require separate explicit opt-ins. API credentials are named environment variables in the gateway process, never keys in settings/URLs.

```powershell
python experimental/learning/gateway.py --config experimental/learning/providers.local.json --state .patchrecall/learning/providers --port 11435
```

Configure **Repair adapter** `automatecli-fixer`, repair model `automatecli-fixer`, coding endpoint `http://127.0.0.1:11435/v1`; choose **Review mode** `automatecli-reviewer`, reviewer model `automatecli-reviewer`, same endpoint. Keep a supported memory policy. These role names are routing aliases and do not assert trained weights. The gateway returns metadata for readiness; actual bounded requests establish model access.

The structured fixer applies explicit content-hashed JSON edits to supplied source in the managed worktree; it does not feed a JSON-trained model into Aider's edit parser. It supports 1–24 non-test source files, modified existing text only, up to 16 KB/file and 64 KB context. Protected tests/config, unknown paths, stale source, incomplete output and secret-like edits are rejected. Existing Aider remains selectable for larger or unsupported tasks and can contribute recorded training candidates. The reviewer retains the existing exact-commit, coverage, source-location and integrity guards. Full configured checks still run to catch regressions; passing checks are not discarded to make costs look better.

The router reserves API estimates before requests, persists per-scope call/estimated-USD ledgers, bounds input/output, uses configured local-first/provider order, and reuses content-addressed schema-valid responses. Failed/time-out calls retain reservations. Estimates require explicit rates and a source; provider prices are not hard-coded. Cache epochs must change when an unpinned model alias changes. Local loopback can proxy to a cloud model; location alone does not prove offline execution or zero cost.

These budget controls cover requests sent through this gateway. Existing direct Aider/LiteLLM calls, hosted Greptile and Graphiti extraction/embedding calls are not automatically intercepted or included in its ledger. Measure those separately when evaluating total workflow cost. The example structured-role profile uses local-only journaling to keep that distinction explicit; it does not remove those existing product options.

Native `claude`/`codex` routes use the official CLI's own signed-in account. They do not extract cookies/tokens, reuse a subscription as an API key, pool accounts or bypass quotas. The environment excludes API keys; an auth-status check rejects API-key authentication. Claude runs without edit/shell/MCP tools, hooks or session persistence. Codex uses isolated temporary working files, read-only execution and explicit tool-disabling flags; unexpected emitted tool events are rejected. CLI versions must support these flags. Windows shell shims are refused: configure a native executable or `[node, CLI-entrypoint]` argument array. Installed CLI presence does not establish working account access.

[OpenAI authentication](https://learn.chatgpt.com/docs/auth) distinguishes subscription and API access, and [Codex non-interactive documentation](https://learn.chatgpt.com/docs/non-interactive-mode) documents saved CLI auth and structured output. [Claude's auth guidance](https://support.claude.com/en/articles/12304248-manage-api-key-environment-variables-in-claude-code) explains that API keys override subscription billing; [its programmatic mode](https://code.claude.com/docs/en/headless) notes that bare mode does not use subscription credentials, so the subscription adapter disables tools/settings/hooks explicitly instead. These integrations remain subject to each account's access and usage limits.

Call limits and timeouts are enforced locally. Native CLI output-token budgets are advisory; account meters, internal reasoning, plan prices and provider billing cannot be converted into a guaranteed dollar cap. Subscription costs remain null, not zero. API reservation estimates are not billing guarantees either. No percentage saving, hallucination reduction, quality gain or “best model” claim has been measured.

## Verification and current status

```powershell
python -m unittest discover -s experimental/learning -p test_pipeline.py -v
npm test
npm run typecheck
npm run build
```

Tests use temporary data, dummy native processes, real local HTTP/Git/worktree/check execution and deterministic model responses. No production training data is synthesized from those fixtures. Actual output, blocked two-role plans and browser captures are under `../../../deck/model-pipeline/`. Required next inputs are approved training examples, a training environment/worker, independently evaluated predictions and functional evidence. Nothing in those fixture checks establishes actual trained weights or a successful authenticated provider run.
