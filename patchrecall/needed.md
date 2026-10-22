# Everything needed to run AutomateCLI

Updated for GitHub/local connection, readiness automation, automatic memory, and pre-repair diagnostics on **22 October 2026**. Connection status is a snapshot: use Engines → Check connections and each repository's Check readiness for fresh results. The live service observations below were last checked on 21 October; the diagnostic feature was verified with local tests and labeled UI fixtures.

## What is installed and configured on this machine

- Node.js/npm, Git, and uv are installed.
- Aider 0.86.2 is installed in `.engines/aider/`.
- Graphiti 0.31.1 and its Google provider clients are installed in `.engines/graphiti/`.
- Greptile CLI 3.6.2 is installed in `.engines/greptile/`; API-key authentication was verified.
- Google credentials and remote Neo4j credentials are present in ignored `.env.local`.
- Neo4j authentication and a live read query passed.
- A 768-dimensional embedding request through Graphiti's Google SDK passed.
- Gemini 3.7 Flash is configured for coding, extraction, and reranking. Its last checked text request returned HTTP 503. Available tokens do not guarantee current service capacity.
- Docker was not installed when last checked. Container validation therefore needs an installation or another accessible configured Docker engine.
- No real end-to-end model-backed repair/review/memory run has yet been established.

No secret values belong in this document.

## Shared requirements

- Node.js 22+ and npm; use the repository's compatible version.
- Git available on PATH, with worktree support.
- uv for the supplied pinned engine installer.
- Python 3.12 in the isolated engine environments; the installer provisions it through uv.
- Network access to GitHub, package registries, model providers, Greptile, and remote Neo4j.
- Disk space for dependencies, managed clones, worktrees, evidence, and the durable memory journal.
- Build resources appropriate to the target repository.
- Docker is conditional: needed for container validation and/or the optional supplied local Neo4j deployment. It is not needed for Aura or local Node validation.

Keep the application directory and `.patchrecall/` identifiers unchanged to preserve saved paths and namespaces.

## Credentials: choose the route you use

| Credential | Required when | Configure |
| --- | --- | --- |
| GOOGLE_API_KEY | Graphiti uses Gemini; shared provider route | Existing .env.local |
| GEMINI_API_KEY | Explicitly overriding Aider's Google key | Optional .env.local; otherwise aliased from GOOGLE_API_KEY |
| OPENAI_API_KEY | OpenAI/compatible Graphiti or OpenAI coding | .env.local |
| ANTHROPIC_API_KEY | Anthropic coding through Aider | .env.local |
| OPENROUTER_API_KEY | OpenRouter coding through Aider | .env.local |
| NEO4J_URI | Graph memory | .env.local; exact database driver URI |
| NEO4J_USER | Graph database authentication | .env.local |
| NEO4J_PASSWORD | Graph database authentication | .env.local; actual matching database password |
| Greptile browser login or organization API key | Hosted code review | Greptile CLI credential store or GREPTILE_API_KEY |
| GitHub/GitLab authorization | Greptile repository connection | Greptile dashboard and provider authorization |
| Git credentials for private clones | Private GitHub source access | Existing Git credential manager or other Git credential configuration |

A GitHub personal access token is not a universal application requirement. Private Git cloning and Greptile's repository authorization are separate. This application does not need a Zep API key because it uses Graphiti directly.

Do not overwrite a configured .env.local with .env.example. Restart the application after changing environment values. Provider credentials are not sent to the dashboard and are stripped from repository-check subprocess environments.

## Engine requirements

### Aider

- Pinned `aider-chat==0.86.2` installed in its isolated environment.
- Configured executable (environment Python with `-m aider`).
- A provider-supported coding model and the corresponding credential/quota.
- The selected model must actually generate responses; a successful version check does not prove inference.

### Graphiti

- Pinned `graphiti-core[google-genai]==0.31.1` for the Google route.
- Reachable Neo4j with permissions for Graphiti indexes, constraints, reads, and writes.
- Extraction, embedding, and reranking model fields configured.
- Embedding model compatible with 768 output dimensions on the Google path.
- Structured extraction compatibility and enough provider quota.
- Regular recall uses installed Graphiti hybrid/RRF search; configuring a reranker does not mean it executes on every query.
- No additional Graphiti REST or MCP server is necessary.

### Greptile

- Configured Node/CLI entry point and authenticated account or organization key.
- Target repository enabled in the correct Greptile organization.
- Suitable GitHub/GitLab remote, network access, and review credits.
- The CLI reviews committed candidate changes; AutomateCLI creates those local commits.
- API-key login cannot grant repository/organization administration permissions. Complete that setup in the dashboard.
- Configuration access and whoami success do not prove the next review has enough credits.

## Automatic versus external setup

| Requirement | Automation | Remaining boundary |
| --- | --- | --- |
| Clone source | GitHub URL clones into a managed directory | Private access still needs valid Git credentials |
| Connect local repository | Inspect root, manifest, branch/HEAD | Non-Git folders need a real repository |
| Named candidate and comparison | Created automatically from committed HEAD | Empty repositories need an initial commit; existing source is never swept into a commit |
| Clean coding checkout | Fresh worktree | Original local edits stay untouched and are excluded |
| Build tools | Use local tools or detected container fallback; npm exec/uv provision their supported tools | Docker/admin-level runtimes and special native dependencies may need installation |
| Dependencies | Detected setup executes before coding | Unknown manifests, private packages, or special installation steps can need configuration |
| Validation | Common manifest/script detection | No reliable tests can be invented; custom commands remain configurable |
| Greptile access | Check identity and repository configuration, provide recovery link | Owner must grant permissions; credits are established at actual review |
| Gemini access | Model checks plus small live text/embedding requests before coding | No inferred remaining balance or guarantee of future availability |
| Memory retention | Automatic fsynced local journal and graph synchronization | Remote outages and local disk errors cannot be bypassed |

## Supported setup detection

Root manifests: package.json (npm/pnpm/Yarn), Python pyproject/requirements and pytest, Maven pom.xml, Gradle builds, Cargo.toml, go.mod, .NET project files, and CMakeLists.txt. Other layouts retain manual command configuration. Detection does not promise every dependency, version, service, or test framework will be inferred.

Container fallback images are configurable. Defaults include Java 21 with Maven/Gradle, Python 3.12, and matching ecosystem images for Go/Rust/.NET. Check a project's version requirements before relying on a fallback. Images download on first execution; Docker must be running.

Worktree setup and validation use executable/argument arrays. On Windows, .cmd/.bat/.ps1 wrappers are not direct executor entry points. Use Node with npm's JS entry point where applicable. Avoid interactive/watch commands. Use {worktree} for candidate-local paths.

## Memory, storage, and recovery

- `.patchrecall/state.json`: settings, registered projects, runs, receipts.
- `.patchrecall/repositories/`: managed GitHub clones.
- `.patchrecall/worktrees/`: candidate checkouts.
- `.patchrecall/runs/`: tasks, recalled context, captured outputs, and patches.
- Run artifacts now include pre-coding `baseline.json`, baseline check logs, and candidate check logs/JSON per attempt. Diagnosis runs after dependency setup and before recall/Aider. Passing baselines continue honestly; interrupted checks and checks that rewrite tracked source block coding with evidence retained. Diagnose and Checks compare the same saved command plan/runtime selection before and after coding.
- `.patchrecall/memory-journal/`: durable, replayable important outcomes.
- Neo4j: checked/accepted graph knowledge and a separate diagnostic namespace.

Normal coding recall excludes diagnostic failures. Human conventions remain explicitly accepted. Finishing a run always saves its outcome; there is no new-run Finish without memory path.

Pending graph writes retry with backoff, pause automatically after eight failures, and can be retried manually using current settings. The local journal remains saved while the graph is unavailable. Stable episode IDs are reused on replay; exactly-once graph extraction is not promised.

## Startup checklist

1. Complete `npm run setup:engines`.
2. Configure .env.local without replacing existing credentials.
3. Start Neo4j or use Aura.
4. Authenticate the configured Greptile CLI and enable repository access.
5. Start/restart AutomateCLI and configure model IDs.
6. Connect a GitHub URL or local folder.
7. Inspect Repository readiness; resolve external authorization/runtime blockers.
8. Start a small task. Dependency installation and live request checks run automatically.
9. Inspect actual validation and review evidence, retained memory receipts, and the candidate patch.
10. Merge the reviewed candidate manually when appropriate.

## Verification limits

Fixture tests validate orchestration and failure handling. They do not establish model accuracy, Greptile review credits, or completed live graph extraction. Inspect a real review response against the parser before claiming the combined system works on your target repository.

