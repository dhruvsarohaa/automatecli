**PatchRecall — combine Aider, Greptile, and Graphiti into one multilingual development workflow**

Revised 16 October 2026. This plan supersedes the earlier Python-specific custom-platform proposal. The requested project is an integration of existing tools, with new development limited to their connections and packaging.

Implementation update: the local application now exists in `../patchrecall/`, with engine adapters, a unified UI, isolated worktrees, bounded repair, and memory acceptance. Fourteen connector tests, the production build, and desktop/mobile checks pass. Live three-engine execution still requires complete engine installation, provider credentials, a running graph database, and Greptile login. See [implementation verification](patchrecall-verification.md) and the application's [setup guide](../patchrecall/README.md).

Repository verification update: see [the source audit](repository-audit.md) for inspected revisions and concrete reusable interfaces. Aider already includes an experimental browser UI, and Graphiti includes HTTP and MCP servers. A custom UI needs a thin local bridge to the tools. Greptile's public repositories provide integrations and deployment artifacts rather than the complete review backend source.

The project description is: **“An AI development workflow combining Aider's code editing, Greptile's repository-aware review, and Graphiti's persistent context, so coding sessions can reuse project knowledge and incorporate review feedback.”**

The existing tools supply most of the functionality. Your work is to configure them, connect inputs and outputs, preserve state, package a unified workflow, and demonstrate that it operates. Placing the three repositories in one folder does not establish those connections.

The final stack is **Aider + hosted Greptile + locally deployed Graphiti**. Greptile's complete review backend is not a freely mergeable public repository; its documented CLI connects to the service. Graphiti is the open-source component from the Zep ecosystem. [Greptile CLI](https://www.greptile.com/docs/code-review/greptile-cli), [CLI repository](https://github.com/greptileai/cli), [Graphiti and Zep](https://www.getzep.com/platform/graphiti/).

| Existing component | Reuse | Required connection |
|---|---|---|
| Aider | Code editing, repository maps, model support, Git-aware workflow, lint/test feedback | Supply memory and review feedback; collect changes and status. |
| Greptile | Repository-aware review, findings, configured rules | Submit candidate branches and return findings to Aider. |
| Graphiti | Persistent context graphs, ingestion, retrieval, temporal relationships | Scope knowledge to repositories and record relevant outcomes. |
| Repository toolchain | Existing build, lint, and test commands | Load the repository's command profile and collect results. |

A new coding agent, reviewer, graph database, web backend, or dashboard is not required. Start with the terminal interfaces and a small integrated launcher. Aider also has an experimental browser interface; verify its suitability separately before promising a unified graphical product. [Aider browser interface](https://aider.chat/docs/usage/browser.html).

**Language support is inherited from the tools, with verification configured per repository.** Aider documents broad language support, with lint and repository-map coverage varying by language. The connector must not hard-code Python or pytest. [Supported languages](https://aider.chat/docs/languages.html).

| Repository | Example verification profile |
|---|---|
| Java/Maven | Maven wrapper or `mvn test` |
| Java/Kotlin/Gradle | Repository's Gradle wrapper and test task |
| JavaScript/TypeScript | Configured package-manager test, typecheck, and build scripts |
| Python | Existing test command, such as `python -m pytest` |
| Go | `go test ./...` |
| Rust | `cargo test` |
| C/C++ | Repository's build and CTest/test targets |
| Other supported languages | Commands selected for that repository |

These are examples, not universal defaults. A mixed-language repository can have several checks and working directories. Detect manifests to suggest profiles; let the operator select the actual commands. Missing tests or toolchains should produce a verification limitation, not an unsupported claim that the code works. Report which combinations were actually exercised.

The workflow supports feature development, refactoring, bug fixes, and review-driven repair. A failing test is useful for demonstrating a bug fix but is not a prerequisite for every task.

```mermaid
flowchart LR
    U[Task and repository] --> M[Graphiti retrieves context]
    M --> A[Aider edits code]
    A --> T[Repository checks]
    T --> G[Greptile reviews candidate]
    G -->|Findings to address| A
    G --> R[User inspects result]
    R -->|Accepted knowledge and outcome| S[Graphiti stores episode]
    S --> M
```

The connector performs the following handoffs.

1. Read the repository profile and task. Record the starting commit and selected checks. Work on a dedicated branch/workspace and preserve existing user changes.
2. Retrieve relevant conventions, architecture decisions, review feedback, and accepted fixes from Graphiti. Filter by repository and applicability, then write a bounded context file for Aider.
3. Invoke Aider with the task, context, and selected files. Reuse its repository map and editing behavior rather than introducing another code-analysis engine.
4. Execute the selected repository checks and collect command, working directory, exit code, and logs. Existing Aider lint/test feedback can assist repair; record final checks independently of the model's explanation.
5. Commit the candidate only in the working branch. Greptile's documented local review ignores uncommitted changes, so this is a necessary handoff.
6. Request Greptile review against the original comparison base. Save the raw response and normalize actionable findings into an Aider feedback file. Bind it to the exact candidate SHA.
7. Let the operator request fixes, or enable a bounded automatic review-to-repair loop. Changed code needs fresh checks; an earlier review must not be shown as covering a later patch.
8. Show the diff, verification results, review findings, and memory used through terminal output and saved reports.
9. Store accepted knowledge and outcomes in Graphiti with provenance. Distinguish a user-stated convention, a review suggestion, and a fix that passed specified tests.

Start with interactive checkpoints for applying review feedback and accepting new memory. Automatic mode needs a configurable cycle limit and overall timeout. A cycle is not necessarily one model request: Aider and Graphiti can make several internal calls. Record exposed usage and mark unavailable measurements accordingly.

**The new code is a small connector package.** Python is a convenient implementation language because it can call the Graphiti library and launch both CLIs; it does not restrict the languages in the target repository.

| Module | Responsibility |
|---|---|
| Launcher | Read configuration and coordinate the requested workflow. |
| Aider bridge | Assemble task/context files, invoke Aider, collect the patch. |
| Greptile bridge | Request reviews, track candidate identity, normalize findings. |
| Memory bridge | Retrieve/store Graphiti episodes with repository scope. |
| Repository profile | Define toolchain commands, working directories, providers, and limits. |
| Run report | Save statuses, checks, review artifacts, diff, and memory references. |

Use pinned upstream packages or services. Fork a project only if its existing interface cannot support a required connection. Wholesale source merging adds dependency and update problems without connecting the tools automatically.

```text
patchrecall/
  connector/       Launcher and integration modules
  profiles/        Example toolchain configurations
  infra/           Graph database and optional runtime containers
  tests/           Handoff and workflow checks
  examples/        Multilingual demonstration repositories
  docs/            Setup, attribution, architecture, demo guide
```

Save run artifacts in an ignored local directory: task/context files, patch, raw review JSON, check logs, and a metadata record. A separate application database, API server, job queue, and account system are unnecessary for this integrated launcher.

Profiles define repository identity, commands with timeouts and working directories, model/provider settings, Graphiti namespace, comparison base, maximum repair cycles, and memory-writing policy. Store credentials outside source control and reports. Invoke subprocesses with argument arrays rather than interpolating task text into shell commands.

**Use documented integration surfaces.** Aider supports `--message-file` for scripted work. Its Python scripting API is explicitly not a stable supported interface, so the connector should call the CLI. Configure Git behavior deliberately so candidate commits belong to the current run. [Aider scripting](https://aider.chat/docs/scripting.html).

The documented Greptile command shapes include:

```text
greptile login
greptile review --branch <comparison-base> --json
greptile review status --commit <candidate-sha> --json
```

These commands have not been executed for this project. Complete account and repository onboarding, then capture an actual JSON response from the pinned CLI release. Keep raw output and test the normalizer against it. Completed review and no findings are distinct states. Poll/resume an existing review before initiating a duplicate. [CLI reference](https://www.greptile.com/docs/code-review/greptile-cli), [onboarding](https://www.greptile.com/docs/code-review/cli-onboarding).

Use Graphiti's Python library for ingestion and retrieval, backed initially by local Neo4j. Its MCP server is another interface, but this plan does not assume Aider automatically consumes MCP tools: the selected bridge converts retrieved context into input Aider can already accept. Explicitly configure extraction, embedding, and reranking providers to avoid unintended paid defaults. [Graphiti repository](https://github.com/getzep/graphiti), [provider configuration](https://help.getzep.com/graphiti/configuration/llm-configuration).

A compact memory record contains repository ID, run ID, source type, lesson/convention, affected files, language/framework, relevant dependency versions, candidate commit, verification summary, acceptance status, and timestamps. Link it to the saved report. The graph can relate components, dependencies, decisions, and outcomes without indexing every line of code.

Retrieve only a few applicable entries and show what was supplied. A Java convention should not accidentally constrain TypeScript code; a lesson about an obsolete API needs version conditions. Retain failed outcomes as failed history rather than successful repair recipes. Process logs, not graph extraction, establish whether a command passed.

**Retain the exact three-tool identity.** When Greptile cannot run, show `review unavailable` and pause or let the operator continue with an explicitly incomplete workflow. Do not silently replace it with a newly built reviewer. Similarly, label a run without Graphiti as lacking memory. Completing the project requires demonstrating the real three-component path.

Greptile currently documents a free Starter allowance of fifty monthly credits and one active developer. Respect that scope; it does not establish unrestricted access for four members. Confirm attribution and spending settings because CLI/API authentication can affect billing. [Pricing](https://www.greptile.com/pricing), [billing](https://www.greptile.com/docs/code-review-bot/billing-seats).

Use account-eligible free model inference where available and apply limits and retry behavior. Free credentials do not guarantee sufficient quota. The exact stack is hybrid because Greptile remains hosted. If all three backends must eventually be open-source and offline, Greptile would have to be replaced; that is a different stack decision.

Implementation is organized around working handoffs rather than rebuilding products.

| Milestone | Work | Completion evidence |
|---|---|---|
| 1. Standalone setup | Pin Aider/Greptile CLI; run Graphiti/database; configure models; onboard the demo repository. | Each component works independently with intended credentials. |
| 2. Memory to editing | Retrieve a real episode and provide it to Aider. | Saved run shows the exact context and resulting change. |
| 3. Editing to review | Check/commit the candidate and request Greptile review. | Real findings are bound to the correct candidate and base. |
| 4. Review to repair | Pass findings to Aider and rerun repository checks. | A demonstrated finding is addressed and verification recorded. |
| 5. Outcome to memory | Store accepted outcomes and recall them later. | Memory survives restart and is available to a related task. |
| 6. Multilingual validation | Exercise Java, TypeScript, and Python repositories. | The same connector works with their distinct toolchains. |
| 7. Packaging | Add unified launch, setup guide, examples, credits, and demo. | Another team member can reproduce the combined workflow. |

Java, TypeScript, and Python are a validation set, not a product restriction. Add Go, Rust, or C/C++ examples as time permits. Accepting another language should require an appropriate repository profile and verified upstream/toolchain support, not a new connector architecture.

For four members, assign Aider/toolchain integration, Greptile integration, Graphiti integration, and launcher/packaging/demos. For three, share launcher and packaging across the integration owners. Agree on the context, feedback, and run-record formats first. Estimate completion after the first working handoffs expose account and environment constraints.

Check wrong-base reviews, stale candidate SHAs, malformed provider output, missing toolchains, failing checks, wrong-repository memory retrieval, exhausted quota, and restart persistence. Use isolated demo branches/workspaces and preserve the original tests and configuration. Run unfamiliar code in an appropriate sandbox; a Git worktree alone is only file isolation.

Demonstrate a task, actual Greptile feedback, Aider's resulting changes, and memory recalled during a later task. Then run the same connector on another language with different verification commands. This proves the combination functions without claiming the team trained the underlying models.

To claim measurable improvement, compare Aider alone, Aider with Greptile, and the complete combination on the same tasks and budgets. Populate memory from different earlier tasks. Report exact successes/failures, attempts, and usage; a small demonstration does not establish universal reliability.

The submission consists of the connector, setup/configuration package, required upstream credits/notices, multilingual examples, a working three-tool demonstration, and recorded results. The accurate claim is: **“We integrated Aider, Greptile, and Graphiti into one multilingual development workflow with persistent project memory and a review-to-repair loop.”** This is AI system integration and memory augmentation; fine-tuning requires actual training of model weights or adapters.
