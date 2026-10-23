# Repository Inventory Ledger

- **Git HEAD SHA**: `cb4dd1a0b94b4e0ca7c1595a251e92a525adf89b`
- **Git Status**:
```
M patchrecall/next-env.d.ts
 M patchrecall/server/api.ts
 M patchrecall/server/engines/aider.ts
 M patchrecall/server/engines/graphiti.ts
 M patchrecall/server/engines/greptile.ts
 M patchrecall/server/engines/registry.ts
 M patchrecall/src/components/workspace.tsx
?? TESTING.md
?? docs/analysis_v2/
?? patchrecall/scripts/tier1.ts
?? understand/
```

| patchrecall/tests/status.test.ts | ts | 137 | DONE | understand/notes/patchrecall-tests-status.test.ts.md | - |
| patchrecall/server/status.ts | ts | 199 | DONE | understand/notes/patchrecall-server-status.ts.md | - |
**Summary**: TOTAL 213 | TODO 0 | DONE 168 | IN_PROGRESS 0 | BLOCKED 0 | EXCLUDED 45

| path | type | lines | status | notes-file | reason-if-excluded |
|---|---|---|---|---|---|
| .git/ | directory | 0 | EXCLUDED | - | .git internal repository metadata |
| patchrecall/node_modules/ | directory | 0 | EXCLUDED | - | node_modules project dependencies |
| patchrecall/.next/ | directory | 0 | EXCLUDED | - | dist/build output (Next.js build cache) |
| patchrecall/.engines/ | directory | 0 | EXCLUDED | - | third-party engine installs (aider 0.86.2, graphiti 0.31.1, greptile 3.6.2) |
| .patchrecall/ | directory | 0 | EXCLUDED | - | runtime local state and backup data |
| patchrecall/.patchrecall/ | directory | 0 | EXCLUDED | - | runtime repositories, worktrees, runs, memory-journal data |
| .playwright-mcp/ | directory | 0 | EXCLUDED | - | browser automation console/session logs |
| patchrecall/next-env.d.ts | ts | 7 | DONE | understand/notes/patchrecall-next-env.d.ts.md | - |
| patchrecall/server/engines/types.ts | ts | 68 | DONE | understand/notes/patchrecall-server-engines-types.ts.md | - |
| patchrecall/server/types.ts | ts | 54 | DONE | understand/notes/patchrecall-server-types.ts.md | - |
| patchrecall/python/memory_bridge.py | py | 147 | DONE | understand/notes/patchrecall-python-memory_bridge.py.md | - |
| patchrecall/server/diagnostics.ts | ts | 48 | DONE | understand/notes/patchrecall-server-diagnostics.ts.md | - |
| patchrecall/server/env.ts | ts | 89 | DONE | understand/notes/patchrecall-server-env.ts.md | - |
| patchrecall/server/memory-journal.ts | ts | 191 | DONE | understand/notes/patchrecall-server-memory-journal.ts.md | - |
| patchrecall/server/memory.ts | ts | 24 | DONE | understand/notes/patchrecall-server-memory.ts.md | - |
| patchrecall/server/process.ts | ts | 261 | DONE | understand/notes/patchrecall-server-process.ts.md | - |
| patchrecall/server/project-execution.ts | ts | 23 | DONE | understand/notes/patchrecall-server-project-execution.ts.md | - |
| patchrecall/server/projects.ts | ts | 190 | DONE | understand/notes/patchrecall-server-projects.ts.md | - |
| patchrecall/server/readiness.ts | ts | 139 | DONE | understand/notes/patchrecall-server-readiness.ts.md | - |
| patchrecall/server/review.ts | ts | 100 | DONE | understand/notes/patchrecall-server-review.ts.md | - |
| patchrecall/server/store.ts | ts | 273 | DONE | understand/notes/patchrecall-server-store.ts.md | - |
| patchrecall/server/workflow.ts | ts | 358 | DONE | understand/notes/patchrecall-server-workflow.ts.md | - |
| patchrecall/server/api.ts | ts | 216 | DONE | understand/notes/patchrecall-server-api.ts.md | - |
| patchrecall/server/engines/aider.ts | ts | 97 | DONE | understand/notes/patchrecall-server-engines-aider.ts.md | - |
| patchrecall/server/engines/fixtures.ts | ts | 104 | DONE | understand/notes/patchrecall-server-engines-fixtures.ts.md | - |
| patchrecall/server/engines/graphiti.ts | ts | 47 | DONE | understand/notes/patchrecall-server-engines-graphiti.ts.md | - |
| patchrecall/server/engines/greptile.ts | ts | 139 | DONE | understand/notes/patchrecall-server-engines-greptile.ts.md | - |
| patchrecall/server/engines/index.ts | ts | 6 | DONE | understand/notes/patchrecall-server-engines-index.ts.md | - |
| patchrecall/server/engines/registry.ts | ts | 137 | DONE | understand/notes/patchrecall-server-engines-registry.ts.md | - |
| patchrecall/server/index.ts | ts | 28 | DONE | understand/notes/patchrecall-server-index.ts.md | - |
| patchrecall/src/app/globals.css | css | 381 | DONE | understand/notes/patchrecall-src-app-globals.css.md | - |
| patchrecall/src/app/icon.svg | svg | 1 | DONE | understand/notes/patchrecall-src-app-icon.svg.md | - |
| patchrecall/src/app/layout.tsx | tsx | 10 | DONE | understand/notes/patchrecall-src-app-layout.tsx.md | - |
| patchrecall/src/app/page.tsx | tsx | 2 | DONE | understand/notes/patchrecall-src-app-page.tsx.md | - |
| patchrecall/src/components/ui/button.tsx | tsx | 13 | DONE | understand/notes/patchrecall-src-components-ui-button.tsx.md | - |
| patchrecall/src/components/ui/dialog.tsx | tsx | 10 | DONE | understand/notes/patchrecall-src-components-ui-dialog.tsx.md | - |
| patchrecall/src/components/workspace.tsx | tsx | 347 | DONE | understand/notes/patchrecall-src-components-workspace.tsx.md | - |
| patchrecall/src/lib/utils.ts | ts | 3 | DONE | understand/notes/patchrecall-src-lib-utils.ts.md | - |
| evaluation/fixtures/fixture-01-off-by-one/metadata.json | json | 6 | DONE | understand/notes/evaluation-fixtures-fixture-01-off-by-one-metadata.json.md | - |
| evaluation/fixtures/fixture-01-off-by-one/package.json | json | 10 | DONE | understand/notes/evaluation-fixtures-fixture-01-off-by-one-package.json.md | - |
| evaluation/fixtures/fixture-01-off-by-one/src/index.mjs | mjs | 6 | DONE | understand/notes/evaluation-fixtures-fixture-01-off-by-one-src-index.mjs.md | - |
| evaluation/fixtures/fixture-01-off-by-one/test/hidden.test.mjs | mjs | 14 | DONE | understand/notes/evaluation-fixtures-fixture-01-off-by-one-test-hidden.test.mjs.md | - |
| evaluation/fixtures/fixture-01-off-by-one/test/test.mjs | mjs | 10 | DONE | understand/notes/evaluation-fixtures-fixture-01-off-by-one-test-test.mjs.md | - |
| evaluation/fixtures/fixture-02-iso-timestamp-z/metadata.json | json | 6 | DONE | understand/notes/evaluation-fixtures-fixture-02-iso-timestamp-z-metadata.json.md | - |
| evaluation/fixtures/fixture-02-iso-timestamp-z/package.json | json | 10 | DONE | understand/notes/evaluation-fixtures-fixture-02-iso-timestamp-z-package.json.md | - |
| evaluation/fixtures/fixture-02-iso-timestamp-z/src/index.mjs | mjs | 10 | DONE | understand/notes/evaluation-fixtures-fixture-02-iso-timestamp-z-src-index.mjs.md | - |
| evaluation/fixtures/fixture-02-iso-timestamp-z/test/hidden.test.mjs | mjs | 11 | DONE | understand/notes/evaluation-fixtures-fixture-02-iso-timestamp-z-test-hidden.test.mjs.md | - |
| evaluation/fixtures/fixture-02-iso-timestamp-z/test/test.mjs | mjs | 9 | DONE | understand/notes/evaluation-fixtures-fixture-02-iso-timestamp-z-test-test.mjs.md | - |
| evaluation/fixtures/fixture-03-deep-clone/metadata.json | json | 6 | DONE | understand/notes/evaluation-fixtures-fixture-03-deep-clone-metadata.json.md | - |
| evaluation/fixtures/fixture-03-deep-clone/package.json | json | 10 | DONE | understand/notes/evaluation-fixtures-fixture-03-deep-clone-package.json.md | - |
| evaluation/fixtures/fixture-03-deep-clone/src/index.mjs | mjs | 4 | DONE | understand/notes/evaluation-fixtures-fixture-03-deep-clone-src-index.mjs.md | - |
| evaluation/fixtures/fixture-03-deep-clone/test/hidden.test.mjs | mjs | 14 | DONE | understand/notes/evaluation-fixtures-fixture-03-deep-clone-test-hidden.test.mjs.md | - |
| evaluation/fixtures/fixture-03-deep-clone/test/test.mjs | mjs | 13 | DONE | understand/notes/evaluation-fixtures-fixture-03-deep-clone-test-test.mjs.md | - |
| evaluation/fixtures/fixture-04-backoff-jitter/metadata.json | json | 6 | DONE | understand/notes/evaluation-fixtures-fixture-04-backoff-jitter-metadata.json.md | - |
| evaluation/fixtures/fixture-04-backoff-jitter/package.json | json | 10 | DONE | understand/notes/evaluation-fixtures-fixture-04-backoff-jitter-package.json.md | - |
| evaluation/fixtures/fixture-04-backoff-jitter/src/index.mjs | mjs | 4 | DONE | understand/notes/evaluation-fixtures-fixture-04-backoff-jitter-src-index.mjs.md | - |
| evaluation/fixtures/fixture-04-backoff-jitter/test/hidden.test.mjs | mjs | 12 | DONE | understand/notes/evaluation-fixtures-fixture-04-backoff-jitter-test-hidden.test.mjs.md | - |
| evaluation/fixtures/fixture-04-backoff-jitter/test/test.mjs | mjs | 10 | DONE | understand/notes/evaluation-fixtures-fixture-04-backoff-jitter-test-test.mjs.md | - |
| evaluation/fixtures/fixture-05-url-sanitizer/metadata.json | json | 6 | DONE | understand/notes/evaluation-fixtures-fixture-05-url-sanitizer-metadata.json.md | - |
| evaluation/fixtures/fixture-05-url-sanitizer/package.json | json | 10 | DONE | understand/notes/evaluation-fixtures-fixture-05-url-sanitizer-package.json.md | - |
| evaluation/fixtures/fixture-05-url-sanitizer/src/index.mjs | mjs | 6 | DONE | understand/notes/evaluation-fixtures-fixture-05-url-sanitizer-src-index.mjs.md | - |
| evaluation/fixtures/fixture-05-url-sanitizer/test/hidden.test.mjs | mjs | 12 | DONE | understand/notes/evaluation-fixtures-fixture-05-url-sanitizer-test-hidden.test.mjs.md | - |
| evaluation/fixtures/fixture-05-url-sanitizer/test/test.mjs | mjs | 8 | DONE | understand/notes/evaluation-fixtures-fixture-05-url-sanitizer-test-test.mjs.md | - |
| evaluation/fixtures/fixture-06-lru-cache/metadata.json | json | 6 | DONE | understand/notes/evaluation-fixtures-fixture-06-lru-cache-metadata.json.md | - |
| evaluation/fixtures/fixture-06-lru-cache/package.json | json | 10 | DONE | understand/notes/evaluation-fixtures-fixture-06-lru-cache-package.json.md | - |
| evaluation/fixtures/fixture-06-lru-cache/src/index.mjs | mjs | 22 | DONE | understand/notes/evaluation-fixtures-fixture-06-lru-cache-src-index.mjs.md | - |
| evaluation/fixtures/fixture-06-lru-cache/test/hidden.test.mjs | mjs | 26 | DONE | understand/notes/evaluation-fixtures-fixture-06-lru-cache-test-hidden.test.mjs.md | - |
| evaluation/fixtures/fixture-06-lru-cache/test/test.mjs | mjs | 16 | DONE | understand/notes/evaluation-fixtures-fixture-06-lru-cache-test-test.mjs.md | - |
| evaluation/fixtures/fixture-07-semver-comparator/metadata.json | json | 6 | DONE | understand/notes/evaluation-fixtures-fixture-07-semver-comparator-metadata.json.md | - |
| evaluation/fixtures/fixture-07-semver-comparator/package.json | json | 10 | DONE | understand/notes/evaluation-fixtures-fixture-07-semver-comparator-package.json.md | - |
| evaluation/fixtures/fixture-07-semver-comparator/src/index.mjs | mjs | 6 | DONE | understand/notes/evaluation-fixtures-fixture-07-semver-comparator-src-index.mjs.md | - |
| evaluation/fixtures/fixture-07-semver-comparator/test/hidden.test.mjs | mjs | 12 | DONE | understand/notes/evaluation-fixtures-fixture-07-semver-comparator-test-hidden.test.mjs.md | - |
| evaluation/fixtures/fixture-07-semver-comparator/test/test.mjs | mjs | 9 | DONE | understand/notes/evaluation-fixtures-fixture-07-semver-comparator-test-test.mjs.md | - |
| evaluation/fixtures/fixture-08-token-bucket/metadata.json | json | 6 | DONE | understand/notes/evaluation-fixtures-fixture-08-token-bucket-metadata.json.md | - |
| evaluation/fixtures/fixture-08-token-bucket/package.json | json | 10 | DONE | understand/notes/evaluation-fixtures-fixture-08-token-bucket-package.json.md | - |
| evaluation/fixtures/fixture-08-token-bucket/src/index.mjs | mjs | 16 | DONE | understand/notes/evaluation-fixtures-fixture-08-token-bucket-src-index.mjs.md | - |
| evaluation/fixtures/fixture-08-token-bucket/test/hidden.test.mjs | mjs | 15 | DONE | understand/notes/evaluation-fixtures-fixture-08-token-bucket-test-hidden.test.mjs.md | - |
| evaluation/fixtures/fixture-08-token-bucket/test/test.mjs | mjs | 12 | DONE | understand/notes/evaluation-fixtures-fixture-08-token-bucket-test-test.mjs.md | - |
| evaluation/fixtures/fixture-09-query-string/metadata.json | json | 6 | DONE | understand/notes/evaluation-fixtures-fixture-09-query-string-metadata.json.md | - |
| evaluation/fixtures/fixture-09-query-string/package.json | json | 10 | DONE | understand/notes/evaluation-fixtures-fixture-09-query-string-package.json.md | - |
| evaluation/fixtures/fixture-09-query-string/src/index.mjs | mjs | 12 | DONE | understand/notes/evaluation-fixtures-fixture-09-query-string-src-index.mjs.md | - |
| evaluation/fixtures/fixture-09-query-string/test/hidden.test.mjs | mjs | 9 | DONE | understand/notes/evaluation-fixtures-fixture-09-query-string-test-hidden.test.mjs.md | - |
| evaluation/fixtures/fixture-09-query-string/test/test.mjs | mjs | 9 | DONE | understand/notes/evaluation-fixtures-fixture-09-query-string-test-test.mjs.md | - |
| evaluation/fixtures/fixture-10-csv-parser/metadata.json | json | 6 | DONE | understand/notes/evaluation-fixtures-fixture-10-csv-parser-metadata.json.md | - |
| evaluation/fixtures/fixture-10-csv-parser/package.json | json | 10 | DONE | understand/notes/evaluation-fixtures-fixture-10-csv-parser-package.json.md | - |
| evaluation/fixtures/fixture-10-csv-parser/src/index.mjs | mjs | 4 | DONE | understand/notes/evaluation-fixtures-fixture-10-csv-parser-src-index.mjs.md | - |
| evaluation/fixtures/fixture-10-csv-parser/test/hidden.test.mjs | mjs | 9 | DONE | understand/notes/evaluation-fixtures-fixture-10-csv-parser-test-hidden.test.mjs.md | - |
| evaluation/fixtures/fixture-10-csv-parser/test/test.mjs | mjs | 9 | DONE | understand/notes/evaluation-fixtures-fixture-10-csv-parser-test-test.mjs.md | - |
| evaluation/fixtures/fixture-11-retry-predicate/metadata.json | json | 6 | DONE | understand/notes/evaluation-fixtures-fixture-11-retry-predicate-metadata.json.md | - |
| evaluation/fixtures/fixture-11-retry-predicate/package.json | json | 10 | DONE | understand/notes/evaluation-fixtures-fixture-11-retry-predicate-package.json.md | - |
| evaluation/fixtures/fixture-11-retry-predicate/src/index.mjs | mjs | 13 | DONE | understand/notes/evaluation-fixtures-fixture-11-retry-predicate-src-index.mjs.md | - |
| evaluation/fixtures/fixture-11-retry-predicate/test/hidden.test.mjs | mjs | 21 | DONE | understand/notes/evaluation-fixtures-fixture-11-retry-predicate-test-hidden.test.mjs.md | - |
| evaluation/fixtures/fixture-11-retry-predicate/test/test.mjs | mjs | 28 | DONE | understand/notes/evaluation-fixtures-fixture-11-retry-predicate-test-test.mjs.md | - |
| evaluation/fixtures/fixture-12-event-emitter/metadata.json | json | 6 | DONE | understand/notes/evaluation-fixtures-fixture-12-event-emitter-metadata.json.md | - |
| evaluation/fixtures/fixture-12-event-emitter/package.json | json | 10 | DONE | understand/notes/evaluation-fixtures-fixture-12-event-emitter-package.json.md | - |
| evaluation/fixtures/fixture-12-event-emitter/src/index.mjs | mjs | 21 | DONE | understand/notes/evaluation-fixtures-fixture-12-event-emitter-src-index.mjs.md | - |
| evaluation/fixtures/fixture-12-event-emitter/test/hidden.test.mjs | mjs | 19 | DONE | understand/notes/evaluation-fixtures-fixture-12-event-emitter-test-hidden.test.mjs.md | - |
| evaluation/fixtures/fixture-12-event-emitter/test/test.mjs | mjs | 21 | DONE | understand/notes/evaluation-fixtures-fixture-12-event-emitter-test-test.mjs.md | - |
| evaluation/harness.mjs | mjs | 304 | DONE | understand/notes/evaluation-harness.mjs.md | - |
| evaluation/report.md | md | 62 | DONE | understand/notes/evaluation-report.md.md | - |
| evaluation/results.json | json | 362 | DONE | understand/notes/evaluation-results.json.md | - |
| evaluation/setup_fixtures.mjs | mjs | 616 | DONE | understand/notes/evaluation-setup_fixtures.mjs.md | - |
| patchrecall/tests/boundaries.test.ts | ts | 56 | DONE | understand/notes/patchrecall-tests-boundaries.test.ts.md | - |
| patchrecall/tests/diagnostics.test.ts | ts | 42 | DONE | understand/notes/patchrecall-tests-diagnostics.test.ts.md | - |
| patchrecall/tests/engines.test.ts | ts | 300 | DONE | understand/notes/patchrecall-tests-engines.test.ts.md | - |
| patchrecall/tests/fixture-engine.mjs | mjs | 26 | DONE | understand/notes/patchrecall-tests-fixture-engine.mjs.md | - |
| patchrecall/tests/fixtures/greptile-sanitized-3.6.2.json | json | 24 | DONE | understand/notes/patchrecall-tests-fixtures-greptile-sanitized-3.6.2.json.md | - |
| patchrecall/tests/repositories.test.ts | ts | 73 | DONE | understand/notes/patchrecall-tests-repositories.test.ts.md | - |
| patchrecall/tests/store.test.ts | ts | 91 | DONE | understand/notes/patchrecall-tests-store.test.ts.md | - |
| patchrecall/tests/workflow.test.ts | ts | 238 | DONE | understand/notes/patchrecall-tests-workflow.test.ts.md | - |
| .gitignore | text | 34 | DONE | understand/notes/.gitignore.md | - |
| TESTING.md | md | 456 | DONE | understand/notes/TESTING.md.md | - |
| docs/analysis/00_progress.md | md | 108 | DONE | understand/notes/docs-analysis-00_progress.md.md | - |
| docs/analysis/01_inventory.md | md | 181 | DONE | understand/notes/docs-analysis-01_inventory.md.md | - |
| docs/analysis/02_file_reference.md | md | 479 | DONE | understand/notes/docs-analysis-02_file_reference.md.md | - |
| docs/analysis/03_connections.md | md | 250 | DONE | understand/notes/docs-analysis-03_connections.md.md | - |
| docs/analysis/04_workflow_trace.md | md | 214 | DONE | understand/notes/docs-analysis-04_workflow_trace.md.md | - |
| docs/analysis/05_models_and_engines.md | md | 143 | DONE | understand/notes/docs-analysis-05_models_and_engines.md.md | - |
| docs/analysis/06_state_and_memory.md | md | 345 | DONE | understand/notes/docs-analysis-06_state_and_memory.md.md | - |
| docs/analysis/07_quality_and_risks.md | md | 167 | DONE | understand/notes/docs-analysis-07_quality_and_risks.md.md | - |
| docs/analysis/08_executive_summary.md | md | 236 | DONE | understand/notes/docs-analysis-08_executive_summary.md.md | - |
| docs/analysis/09_audit_validation.md | md | 59 | DONE | understand/notes/docs-analysis-09_audit_validation.md.md | - |
| docs/analysis/10_missing_findings.md | md | 176 | DONE | understand/notes/docs-analysis-10_missing_findings.md.md | - |
| docs/analysis/11_verification_and_test_gaps.md | md | 65 | DONE | understand/notes/docs-analysis-11_verification_and_test_gaps.md.md | - |
| docs/analysis/12_remediation_plan.md | md | 56 | DONE | understand/notes/docs-analysis-12_remediation_plan.md.md | - |
| docs/analysis/README.md | md | 26 | DONE | understand/notes/docs-analysis-README.md.md | - |
| docs/analysis/audit_fixture_engine.mjs | mjs | 11 | DONE | understand/notes/docs-analysis-audit_fixture_engine.mjs.md | - |
| docs/analysis/capture_source_snapshot.py | py | 58 | DONE | understand/notes/docs-analysis-capture_source_snapshot.py.md | - |
| docs/analysis/graphiti_contract_results.json | json | 8 | DONE | understand/notes/docs-analysis-graphiti_contract_results.json.md | - |
| docs/analysis/reproduce_graphiti_contract.py | py | 167 | DONE | understand/notes/docs-analysis-reproduce_graphiti_contract.py.md | - |
| docs/analysis/reproduce_runtime_findings.ts | ts | 1003 | DONE | understand/notes/docs-analysis-reproduce_runtime_findings.ts.md | - |
| docs/analysis/runtime_reproduction_results.json | json | 43 | DONE | understand/notes/docs-analysis-runtime_reproduction_results.json.md | - |
| docs/analysis/source_snapshot.json | json | 444 | DONE | understand/notes/docs-analysis-source_snapshot.json.md | - |
| docs/analysis_v2/00_baseline.md | md | 117 | DONE | understand/notes/docs-analysis_v2-00_baseline.md.md | - |
| docs/analysis_v2/01_architecture.md | md | 276 | DONE | understand/notes/docs-analysis_v2-01_architecture.md.md | - |
| docs/analysis_v2/02_engine_matrix.md | md | 108 | DONE | understand/notes/docs-analysis_v2-02_engine_matrix.md.md | - |
| docs/analysis_v2/evidence/inventory_calc.py | py | 49 | DONE | understand/notes/docs-analysis_v2-evidence-inventory_calc.py.md | - |
| docs/analysis_v2/ledger.json | json | 461 | DONE | understand/notes/docs-analysis_v2-ledger.json.md | - |
| docs/analysis_v2/round-1-auditor.md | md | 610 | DONE | understand/notes/docs-analysis_v2-round-1-auditor.md.md | - |
| docs/analysis_v2/round-1-skeptic.md | md | 145 | DONE | understand/notes/docs-analysis_v2-round-1-skeptic.md.md | - |
| outputs/patchrecall-implementation-plan.md | md | 224 | DONE | understand/notes/outputs-patchrecall-implementation-plan.md.md | - |
| outputs/patchrecall-integration-plan.md | md | 140 | DONE | understand/notes/outputs-patchrecall-integration-plan.md.md | - |
| outputs/patchrecall-source-manifest.json | json | 182 | DONE | understand/notes/outputs-patchrecall-source-manifest.json.md | - |
| outputs/patchrecall-verification.md | md | 37 | DONE | understand/notes/outputs-patchrecall-verification.md.md | - |
| outputs/repository-audit.md | md | 108 | DONE | understand/notes/outputs-repository-audit.md.md | - |
| patchrecall/.env.example | example | 14 | DONE | understand/notes/patchrecall-.env.example.md | - |
| patchrecall/.gitignore | text | 9 | DONE | understand/notes/patchrecall-.gitignore.md | - |
| patchrecall/.impeccable/design.json | json | 272 | DONE | understand/notes/patchrecall-.impeccable-design.json.md | - |
| patchrecall/.impeccable/review/automatecli-finish-review.md | md | 9 | DONE | understand/notes/patchrecall-.impeccable-review-automatecli-finish-review.md.md | - |
| patchrecall/.impeccable/review/diagnostics-detector.json | json | 1934 | DONE | understand/notes/patchrecall-.impeccable-review-diagnostics-detector.json.md | - |
| patchrecall/.impeccable/review/diagnostics-finish-review.md | md | 11 | DONE | understand/notes/patchrecall-.impeccable-review-diagnostics-finish-review.md.md | - |
| patchrecall/.impeccable/surfaces/src-app-page-tsx.md | md | 44 | DONE | understand/notes/patchrecall-.impeccable-surfaces-src-app-page-tsx.md.md | - |
| patchrecall/.surface-direction.md | md | 17 | DONE | understand/notes/patchrecall-.surface-direction.md.md | - |
| patchrecall/DESIGN.md | md | 271 | DONE | understand/notes/patchrecall-DESIGN.md.md | - |
| patchrecall/PRODUCT.md | md | 32 | DONE | understand/notes/patchrecall-PRODUCT.md.md | - |
| patchrecall/README.md | md | 106 | DONE | understand/notes/patchrecall-README.md.md | - |
| patchrecall/SECURITY.md | md | 19 | DONE | understand/notes/patchrecall-SECURITY.md.md | - |
| patchrecall/THIRD_PARTY_NOTICES.md | md | 13 | DONE | understand/notes/patchrecall-THIRD_PARTY_NOTICES.md.md | - |
| patchrecall/compose.yaml | yaml | 17 | DONE | understand/notes/patchrecall-compose.yaml.md | - |
| patchrecall/needed.md | md | 134 | DONE | understand/notes/patchrecall-needed.md.md | - |
| patchrecall/next.config.ts | ts | 3 | DONE | understand/notes/patchrecall-next.config.ts.md | - |
| patchrecall/package.json | json | 39 | DONE | understand/notes/patchrecall-package.json.md | - |
| patchrecall/postcss.config.mjs | mjs | 1 | DONE | understand/notes/patchrecall-postcss.config.mjs.md | - |
| patchrecall/scripts/setup-engines.mjs | mjs | 74 | DONE | understand/notes/patchrecall-scripts-setup-engines.mjs.md | - |
| patchrecall/scripts/tier1.ts | ts | 169 | DONE | understand/notes/patchrecall-scripts-tier1.ts.md | - |
| patchrecall/tsconfig.json | json | 43 | DONE | understand/notes/patchrecall-tsconfig.json.md | - |
| understand/generate_ledger.py | py | 128 | DONE | understand/notes/understand-generate_ledger.py.md | - |
| work/package_source.py | py | 26 | DONE | understand/notes/work-package_source.py.md | - |
| work/refresh_manifest.py | py | 27 | DONE | understand/notes/work-refresh_manifest.py.md | - |
| docs/analysis_v2/evidence/npm_build.txt | log | 57 | EXCLUDED | - | logs (captured command output) |
| docs/analysis_v2/evidence/npm_test.txt | log | 103 | EXCLUDED | - | logs (captured command output) |
| docs/analysis_v2/evidence/npm_typecheck.txt | log | 9 | EXCLUDED | - | logs (captured command output) |
| docs/analysis_v2/evidence/reexec_eval_check.txt | log | 27 | EXCLUDED | - | logs (captured command output) |
| docs/analysis_v2/evidence/reexec_graphiti_contract.txt | log | 14 | EXCLUDED | - | logs (captured command output) |
| docs/analysis_v2/evidence/reexec_npm_test.txt | log | 51 | EXCLUDED | - | logs (captured command output) |
| docs/analysis_v2/evidence/reexec_runtime_findings.txt | log | 46 | EXCLUDED | - | logs (captured command output) |
| docs/analysis_v2/evidence/reexec_store_test.txt | log | 12 | EXCLUDED | - | logs (captured command output) |
| docs/analysis_v2/evidence/reproduce_graphiti_contract.txt | log | 5 | EXCLUDED | - | logs (captured command output) |
| docs/analysis_v2/evidence/reproduce_runtime_findings.txt | log | 77 | EXCLUDED | - | logs (captured command output) |
| docs/analysis_v2/evidence/tier1_workflow_test.txt | log | 77 | EXCLUDED | - | logs (captured command output) |
| patchrecall/.impeccable/review/desktop-connect.png | binary/image | 1030 | EXCLUDED | - | binaries/images/fonts (UI screenshot / visual asset) |
| patchrecall/.impeccable/review/desktop-local.png | binary/image | 1012 | EXCLUDED | - | binaries/images/fonts (UI screenshot / visual asset) |
| patchrecall/.impeccable/review/desktop-memory.png | binary/image | 542 | EXCLUDED | - | binaries/images/fonts (UI screenshot / visual asset) |
| patchrecall/.impeccable/review/desktop-run-memory.png | binary/image | 1076 | EXCLUDED | - | binaries/images/fonts (UI screenshot / visual asset) |
| patchrecall/.impeccable/review/desktop-settings.png | binary/image | 1231 | EXCLUDED | - | binaries/images/fonts (UI screenshot / visual asset) |
| patchrecall/.impeccable/review/desktop.png | binary/image | 712 | EXCLUDED | - | binaries/images/fonts (UI screenshot / visual asset) |
| patchrecall/.impeccable/review/diagnostics-candidate-mobile.png | binary/image | 1289 | EXCLUDED | - | binaries/images/fonts (UI screenshot / visual asset) |
| patchrecall/.impeccable/review/diagnostics-desktop.png | binary/image | 1351 | EXCLUDED | - | binaries/images/fonts (UI screenshot / visual asset) |
| patchrecall/.impeccable/review/diagnostics-incomplete-mobile.png | binary/image | 1335 | EXCLUDED | - | binaries/images/fonts (UI screenshot / visual asset) |
| patchrecall/.impeccable/review/diagnostics-legacy-mobile.png | binary/image | 1095 | EXCLUDED | - | binaries/images/fonts (UI screenshot / visual asset) |
| patchrecall/.impeccable/review/diagnostics-mobile.png | binary/image | 1428 | EXCLUDED | - | binaries/images/fonts (UI screenshot / visual asset) |
| patchrecall/.impeccable/review/diagnostics-passing-mobile.png | binary/image | 1418 | EXCLUDED | - | binaries/images/fonts (UI screenshot / visual asset) |
| patchrecall/.impeccable/review/diagnostics-user-1280.png | binary/image | 1306 | EXCLUDED | - | binaries/images/fonts (UI screenshot / visual asset) |
| patchrecall/.impeccable/review/mobile-connect.png | binary/image | 384 | EXCLUDED | - | binaries/images/fonts (UI screenshot / visual asset) |
| patchrecall/.impeccable/review/mobile-memory.png | binary/image | 542 | EXCLUDED | - | binaries/images/fonts (UI screenshot / visual asset) |
| patchrecall/.impeccable/review/mobile-pending-memory.png | binary/image | 465 | EXCLUDED | - | binaries/images/fonts (UI screenshot / visual asset) |
| patchrecall/.impeccable/review/mobile-run-memory.png | binary/image | 1169 | EXCLUDED | - | binaries/images/fonts (UI screenshot / visual asset) |
| patchrecall/.impeccable/review/mobile.png | binary/image | 704 | EXCLUDED | - | binaries/images/fonts (UI screenshot / visual asset) |
| patchrecall/.impeccable/review/user-1280.png | binary/image | 697 | EXCLUDED | - | binaries/images/fonts (UI screenshot / visual asset) |
| patchrecall/package-lock.json | lockfile | 2904 | EXCLUDED | - | lockfile (summarize dependencies only) |
| work/automatecli-before.png | binary/image | 859 | EXCLUDED | - | binaries/images/fonts (UI screenshot / visual asset) |
| work/engines-desktop.png | binary/image | 816 | EXCLUDED | - | binaries/images/fonts (UI screenshot / visual asset) |
| work/engines-mobile.png | binary/image | 941 | EXCLUDED | - | binaries/images/fonts (UI screenshot / visual asset) |
| work/run-desktop.png | binary/image | 769 | EXCLUDED | - | binaries/images/fonts (UI screenshot / visual asset) |
| work/run-mobile.png | binary/image | 838 | EXCLUDED | - | binaries/images/fonts (UI screenshot / visual asset) |
| work/workbench-desktop.png | binary/image | 734 | EXCLUDED | - | binaries/images/fonts (UI screenshot / visual asset) |
| work/workbench-mobile.png | binary/image | 665 | EXCLUDED | - | binaries/images/fonts (UI screenshot / visual asset) |
| patchrecall/server/history-summary.ts | ts | 158 | DONE | understand/notes/patchrecall-server-history-summary.ts.md | - |
| patchrecall/server/project-overview.ts | ts | 160 | DONE | understand/notes/patchrecall-server-project-overview.ts.md | - |
| patchrecall/tests/history-summary.test.ts | ts | 127 | DONE | understand/notes/patchrecall-tests-history-summary.test.ts.md | - |
| patchrecall/tests/project-overview.test.ts | ts | 200 | DONE | understand/notes/patchrecall-tests-project-overview.test.ts.md | - |
