# Security and Trust Boundaries

## 1. Trusted Repository Boundary

AutomateCLI executes AI-driven code repair, testing, and memory workflows. The application model assumes that users connect **trusted or reviewed repositories**.

- **Repository Lifecycle Scripts**: When working with standard language toolchains (such as `npm`, `cargo`, `pip`, `maven`, `gradle`), dependency setup commands run code authored or specified by the repository.
- **Container Mode**: When `container` runtime mode is enabled in Repository settings, setup and validation check commands execute inside an isolated Docker container with dropped capabilities (`--cap-drop=ALL`), disabled privilege escalation (`--security-opt=no-new-privileges`), and memory/CPU limits.
- **Agent Boundary**: Agent tools (such as local Git operations and Aider code editing) execute on the host machine against the allocated Git worktree. Therefore, untrusted repositories must not be connected or run indiscriminately, as malicious repositories could attempt to leverage shared `.git/hooks` or local files to execute unauthorized code on the host.

## 2. Minimal Per-Engine Environments

To prevent credential leakage between disparate tools and external providers, each engine and subprocess runs in a scoped, minimal environment with `inheritEnv: false`:

- **Project Setup & Validation**: Filtered strictly to safe operating system paths and toolchain variables (`projectEnvironment()`). Arbitrary environment secrets, database passwords, and provider API keys are excluded.
- **Aider (Coding Engine)**: Supplied only with the model provider key needed for inference (`GEMINI_API_KEY`, `GOOGLE_API_KEY`, `OPENAI_API_KEY`, or `ANTHROPIC_API_KEY`) and basic runtime variables (`aiderEnvironment()`). Aider is invoked with an explicit empty configuration to prevent reading `.aider.conf.yml` from untrusted repository trees, and automatic linter/test execution is disabled. Database credentials and review tokens are omitted.
- **Greptile (Review Engine)**: Supplied only with system variables and `GREPTILE_API_KEY` (`greptileEnvironment()`). Database credentials and model provider API keys are omitted.
- **Graphiti / Neo4j Bridge**: Supplied only with `NEO4J_*` credentials and the embedding/memory provider API key (`memoryEnvironment()`). Review tokens, repository variables, and unrelated credentials are omitted.
- **Git Subprocesses**: Executed with `GIT_TERMINAL_PROMPT=0` and `GCM_INTERACTIVE=never` in a sanitized system environment without provider secrets (`gitEnvironment()`).
