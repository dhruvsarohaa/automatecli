**Aider + Graphiti + Greptile: repository verification**

Checked 16 October 2026. Verdict: reuse the existing coding and memory engines, integrate Greptile's service, and build the UI plus the connections between them. This substantially reduces implementation scope. The supplied links do not contain three complete open-source backends that can simply be merged.

**What was checked**

I cloned Aider, Graphiti, and three relevant Greptile repositories, then inspected implementation paths, configuration, licenses, and documentation. I also examined both pages of Greptile's public repository inventory and the public plugin descriptions. This was a targeted source audit, not an exhaustive code review or a runtime validation of the combined application. No models, graph database, authenticated Greptile reviews, or generated code were run.

| Repository cloned | Exact inspected revision |
| --- | --- |
| Aider-AI/aider | `5dc9490bb35f9729ef2c95d00a19ccd30c26339c` |
| getzep/graphiti | `d50741d1bf463cbe3859eb73914cbff1b66839e6` |
| greptileai/cli | `7ecf571512567faf3cf496775ee131468a45c03a` |
| greptileai/akupara | `5b92f0217f5fd8e993634478f1aebac87c98055c` |
| greptileai/skills | `646e2dfad81e5157e97daecc802b68d3d2c4d1e4` |

These are audit snapshots, not a claim that the latest development revisions are the best releases to deploy. Pin tested releases for the demo.

**What Aider already gives you**

| Capability | Source evidence | Consequence for the project |
| --- | --- | --- |
| Code editing and streamed responses | `aider/coders/base_coder.py`, including `run_stream` | Reuse its coding engine. |
| Repository context | `aider/repomap.py`, including `RepoMap.get_repo_map` | No need to build a separate code indexer for the first version. |
| Lint/test feedback and repair | `base_coder.py` lines 1599–1623; `aider/commands.py` | Configure the repository's existing checks. Automatic testing is off by default. |
| Git commits, diffs, undo | `aider/repo.py`, `aider/commands.py`, `aider/gui.py` | Reuse Git behavior and expose results in the UI. |
| Scriptable entry point | `aider/args.py`: `--message-file`, `--read`, `--test-cmd`, `--auto-test` | A local application can launch Aider without rewriting it. |
| An existing browser UI | `aider/gui.py`: Streamlit chat, file selection, shell/test execution, diff display, undo | The quickest prototype can extend an existing interface. |

The browser interface is explicitly experimental and requires a Git repository. Its Python objects are not a stable public application API: Aider's scripting documentation warns that the Python interface can change without compatibility. For a custom UI, the documented CLI is the more maintainable integration boundary. [GUI source](https://github.com/Aider-AI/aider/blob/5dc9490bb35f9729ef2c95d00a19ccd30c26339c/aider/gui.py), [repair source](https://github.com/Aider-AI/aider/blob/5dc9490bb35f9729ef2c95d00a19ccd30c26339c/aider/coders/base_coder.py#L1599), [scripting documentation](https://aider.chat/docs/scripting.html).

The project should remain multilingual. Aider documents broad language support, with different levels of repository-map and lint support. Java, JavaScript/TypeScript, Python, Go, Rust, and C/C++ are legitimate target languages. Running their builds and tests still requires the corresponding toolchains and commands. The implementation language of the connector does not restrict the languages being edited. [Language support](https://aider.chat/docs/languages.html).

The inspected Aider implementation directory had no references to Graphiti or Greptile. The combined workflow is not included in Aider as supplied.

**What Graphiti already gives you**

| Capability | Actual interface found |
| --- | --- |
| Extract and store facts from episodes | `Graphiti.add_episode(...)` |
| Retrieve relevant facts | `Graphiti.search(...)`, with `group_ids` and optional search filters |
| Remove episodes | `Graphiti.remove_episode(...)` |
| HTTP memory service | Existing FastAPI application under `server/graph_service/` |
| HTTP routes | `POST /messages`, `POST /search`, `POST /get-memory`, `GET /episodes/{group_id}`, deletion routes, `/healthcheck` |
| MCP interface | Existing `mcp_server/`, with tools including `add_memory`, `search_nodes`, `search_memory_facts`, `get_episodes`, and deletion operations |
| Alternative providers | Provider factories for LLMs, embeddings, and reranking in `mcp_server/src/services/factories.py` |

Graphiti therefore supplies considerably more than an algorithm. Its existing service interfaces can save you from writing a memory server. It still needs a backing database and working inference/embedding configuration. [Core implementation](https://github.com/getzep/graphiti/blob/d50741d1bf463cbe3859eb73914cbff1b66839e6/graphiti_core/graphiti.py), [HTTP ingestion routes](https://github.com/getzep/graphiti/blob/d50741d1bf463cbe3859eb73914cbff1b66839e6/server/graph_service/routers/ingest.py), [HTTP retrieval routes](https://github.com/getzep/graphiti/blob/d50741d1bf463cbe3859eb73914cbff1b66839e6/server/graph_service/routers/retrieve.py), [MCP implementation](https://github.com/getzep/graphiti/blob/d50741d1bf463cbe3859eb73914cbff1b66839e6/mcp_server/src/graphiti_mcp_server.py).

Two details matter for integration:

- The HTTP `/messages` endpoint returns 202 after placing work in an in-memory queue. That response means queued, not successfully stored and ready for recall. A demo must wait for ingestion to finish before showing persistence.
- The inspected REST wrapper is OpenAI-oriented. Its settings expose `embedding_model_name`, but that field is not consumed in the inspected client-construction code. Do not assume changing one API URL configures every provider. The MCP implementation has more explicit provider factories, or the connector can configure Graphiti's library directly. Extraction, embeddings, and reranking all need suitable configuration. [REST configuration](https://github.com/getzep/graphiti/blob/d50741d1bf463cbe3859eb73914cbff1b66839e6/server/graph_service/zep_graphiti.py), [provider factories](https://github.com/getzep/graphiti/blob/d50741d1bf463cbe3859eb73914cbff1b66839e6/mcp_server/src/services/factories.py).

Graphiti does not automatically know which Greptile suggestions were accepted, which patch passed tests, or which context should reach Aider. Your connector supplies those events and a repository namespace. Temporal facts are useful metadata; they do not automatically establish whether an old coding rule applies to a particular branch.

**What Greptile's organization actually contains**

The supplied Greptile URL is an organization, not a single product repository. Its current inventory showed 57 public repositories across two pages. I checked the inventory and inspected the components relevant to this integration; unrelated forks and benchmarks were not audited line by line. [Inventory page 1](https://github.com/orgs/greptileai/repositories?type=all&page=1), [page 2](https://github.com/orgs/greptileai/repositories?type=all&page=2).

| Repository | What is available | What that means |
| --- | --- | --- |
| `cli` | README and installer; published CLI binary | The README explicitly says CLI source will be opened later in beta. This is not the review backend source. |
| `akupara` | Deployment documentation, Docker Compose, Helm charts | Deploys Greptile container images obtained through Greptile registry access. It does not contain the review engine implementation. |
| `skills` | MIT-licensed Markdown workflows: `check-pr`, `cli-review`, `greploop` | Useful reference for review orchestration, but requires an executing agent and the relevant authenticated services/tools. |
| `claude-plugin`, `codex-plugin` | Integration packages for their respective coding agents | Connect to Greptile's MCP service and CLI using account authentication. |
| `greptile-vscode` | An archived VS Code extension | An editor integration, not evidence that the complete Greptile service is open source. |
| Other repositories | Examples, utilities, forks, mirrors, demos, benchmarks | Their presence does not supply Greptile's production review engine. |

The CLI README states: “source will be opened later in beta.” Its MIT label does not make unavailable backend source available. The self-hosted requirements explicitly require registry credentials supplied by Greptile, and Compose references separate `web`, `api`, `chunker`, `worker`, and other images. [CLI README](https://github.com/greptileai/cli/blob/7ecf571512567faf3cf496775ee131468a45c03a/README.md), [self-hosting requirements](https://github.com/greptileai/akupara/blob/5b92f0217f5fd8e993634478f1aebac87c98055c/docs/installation/requirements.md), [deployment manifest](https://github.com/greptileai/akupara/blob/5b92f0217f5fd8e993634478f1aebac87c98055c/deploy/docker-compose/docker-compose.yaml).

Greptile can still be part of the project through its service. Its documented CLI provides JSON findings. It reviews committed changes and ignores uncommitted changes, so the integration needs a candidate commit before invoking review. A completed review status is not the same as zero findings. [CLI documentation](https://www.greptile.com/docs/code-review/greptile-cli).

**The minimum additional implementation**

For a custom interface, use one local application with a small process/service bridge. A normal browser frontend cannot directly launch local Aider and Greptile processes. Keep the upstream components separate instead of copying their source trees into one application.

The bridge needs only these responsibilities initially:

1. Retrieve repository-scoped Graphiti facts and put them into Aider's task/read-only context input.
2. Launch Aider, show progress and the resulting diff, and use the repository's configured build/test commands.
3. Request Greptile review of the candidate commit; send selected findings into another Aider request. Bind results to the commit reviewed and stop after a limited number of attempts.
4. Store accepted rules, findings, fixes, and check outcomes in Graphiti; show the sources of remembered facts in the UI.

```mermaid
flowchart LR
    U[Your UI] --> B[Small local integration service]
    M[Graphiti and graph database] -->|Relevant memory| B
    B -->|Task and context| A[Aider]
    A -->|Candidate code and checks| B
    B -->|Committed candidate| G[Hosted Greptile review]
    G -->|Findings| B
    B -->|Accepted outcomes| M
```

The shortest visual prototype is to extend Aider's experimental browser UI. For the polished custom UI you want, keep Aider's CLI and Graphiti's existing interfaces behind a thin application service. Neither route requires building a new coding model, a new reviewer, or a new memory algorithm. A custom UI does add integration work; it cannot replace that work.

**Budget, ownership, and what the demonstration must prove**

Greptile currently lists a free Starter plan with 50 monthly credits and one active developer. Base reviews consume one credit; Plus consumes three and Apex ten. Self-hosting appears in the Enterprise offering. This is useful demo capacity, not a promise of unrestricted free use by all four teammates. Free model keys are separate from Greptile account access. [Current pricing](https://www.greptile.com/pricing).

Aider and Graphiti use Apache-2.0 in the inspected revisions, and Greptile's skills use MIT. Preserve the applicable licenses and notices when distributing reused code. Attribute the engines while claiming your integration, UI, configuration, and evaluation as your team's contribution. [Aider license](https://github.com/Aider-AI/aider/blob/5dc9490bb35f9729ef2c95d00a19ccd30c26339c/LICENSE.txt), [Graphiti license](https://github.com/getzep/graphiti/blob/d50741d1bf463cbe3859eb73914cbff1b66839e6/LICENSE), [skills license](https://github.com/greptileai/skills/blob/646e2dfad81e5157e97daecc802b68d3d2c4d1e4/LICENSE).

Adding a UI can create your own usable integrated project. It does not establish complete uniqueness: Aider already has a GUI, and Greptile's `greploop` already describes iterative review and repair. A defensible contribution to demonstrate is transparent reuse of accepted review knowledge across later coding tasks. That contribution is a proposed product emphasis, not a verified first-in-the-world claim. [Existing review loop](https://github.com/greptileai/skills/blob/646e2dfad81e5157e97daecc802b68d3d2c4d1e4/greploop/SKILL.md).

For the project fest, use the same initial code and task to compare the integrated workflow with memory disabled versus memory enabled. Build memory from separate earlier tasks. Show the recalled rule and its source, the generated patch, the real test results, review findings, attempts, and usage where available. Demonstrate a second language with its own toolchain. These checks make the contribution inspectable without promising universal correctness or claiming model fine-tuning.

Recommended project description: **A multilingual AI coding workspace that connects Aider's editing, Greptile's review, and Graphiti's persistent project memory, with visible evidence of how prior review feedback informs later changes.**
