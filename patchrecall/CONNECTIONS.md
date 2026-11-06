# Connect your own coding tools

Open **Engines**, choose a coding connection, then save the configuration. New runs use the saved selection. Review needs its separate Greptile setup. Persistent memory works locally without Graphiti, Neo4j, or model API keys. Node.js 24 or later is required.

## API keys

Choose OpenAI, Anthropic, Gemini, OpenRouter or an OpenAI-compatible API. Enter a model ID and save the provider key using the field's **Save** button. Compatible APIs also need their base endpoint, including `/v1` where required by the server. The app adds Aider's provider prefix to an unprefixed model name.

**Check key configuration** confirms credential presence. It does not make an inference request or establish account quota/model access. Those are checked when the coding engine runs.

## Local models

Start Ollama or your OpenAI-compatible local server, such as LM Studio. Choose **Local model**, enter the endpoint and select **Discover models**. Choose the exact loaded model name, then save.

- Ollama defaults to `http://127.0.0.1:11434`; discovery uses `/api/tags`, and Aider uses `ollama_chat/<model>`.
- OpenAI-compatible local servers default to `http://127.0.0.1:1234/v1`; discovery uses `/models`, and Aider uses `openai/<model>`.
- Endpoints are forgiving and are saved in the form each one needs. Ollama is saved as the server root (a pasted `/v1` is dropped); every OpenAI-compatible address (LM Studio, the model reviewer, the structured fixer, memory and embedding endpoints) is saved ending in `/v1` (added when left off). A missing `http://` is filled in for `localhost`, `127.0.0.1` and `[::1]`, and `https://` for anything else. Plain HTTP is still accepted only on this machine.
- Model names are bare for the reviewer and the structured fixer (`qwen2.5-coder:7b`); an `ollama_chat/` or `ollama/` prefix is removed. The coding model gets its `ollama_chat/` or `openai/` prefix when saved.
- Local coding receives a placeholder OpenAI key rather than the app's provider keys. Discovery checks the model-list contract, not editing quality or memory compatibility.

## Consumer accounts

Choose **Consumer account** and your installed CLI:

| Tool | Sign in once in a terminal | Coding invocation |
| --- | --- | --- |
| Codex CLI | `codex login` | `codex exec --sandbox workspace-write --json -` |
| Claude Code | `claude auth login` | Print mode using stdin, JSON output and an explicit read/edit/write tool set; shell tools are excluded. |
| Antigravity CLI | Start `agy` interactively and sign in | Headless stream-JSON mode using its cached Google credentials. |

The app reuses the CLI's local sign-in; it does not extract browser cookies or store account passwords. Your account must provide access to that CLI. Subscription access and limits remain governed by the provider. The Antigravity app alone is insufficient: install its `agy` CLI too.

Codex and Claude checks use their authentication status commands. Antigravity's check establishes CLI installation; account authentication is checked when its task starts. No broad permission-bypass flags are added. A permission denial or unsuccessful/incomplete structured result must not be treated as a successful repair. Candidate validation/review remain separate workflow steps.

Under **Model & executable options**, leave model blank for the CLI default, or supply a tool-specific model ID. You can configure an executable and JSON prefix-argument array for a locally installed wrapper. Prompts are passed through stdin rather than embedded in shell command text.

## Persistent memory and GitHub issues

Memory defaults to a local SQLite full-text index. Adding a repository indexes selected committed README, manifests, documentation and source files. Repository context refreshes when HEAD changes; uncommitted edits are explicitly excluded. Accepted lessons, checked outcomes, diagnostics and each validation attempt retain their source run and commit. Use **Memory** to search, filter, pin, edit accepted lessons or remove an entry from local recall. Use **Workbench → Tests** for command history and output.

Under **Engines → Project memory**, optionally enable Graphiti synchronization. Durable journal entries synchronize in the background; outages do not block local task recall. Existing external copies are not edited or deleted by local memory controls. **Memory → Storage & optional graph sync** exposes pending records and manual retry. Local search is lexical, not semantic graph retrieval.

**Workbench → Issues** loads open GitHub Issues from the repository origin, excludes pull requests, and combines them with clearly labelled local check evidence, review findings and source annotations. Public repositories need no token. For private repositories or rate limits, save a GitHub token with read access to repository issues under **Engines → GitHub issues**. Difficulty uses explicit repository complexity labels where available, otherwise a labelled title-based estimate.

Back up the active data directory with the application stopped; it contains state, artifacts, the local index and the durable journal. Never commit it. See [CURRENT_AUDIT.md](CURRENT_AUDIT.md) for limits and validation evidence.

## Credential storage

Keys saved in the UI are stored in `credentials.json` under the active local data directory (by default `.patchrecall/`). This is a local JSON file, not encrypted storage; restrictive file modes apply where supported. The default data directory is gitignored. Keep its contents private.

Credential values are never returned by the credential endpoint or included in settings/run snapshots. Provider keys are passed only to the relevant engine environment; known saved values are redacted from subprocess output. Existing `.env`/`.env.local` credentials also work. Removing a UI-saved value falls back to any environment value still present. UI-saved values apply without restarting; environment-file edits require restart.

Official CLI contracts: [Codex CLI](https://developers.openai.com/codex/cli/reference/), [Claude Code](https://code.claude.com/docs/en/cli-reference), [Antigravity headless mode](https://antigravity.google/docs/cli/headless/), [Aider with Ollama](https://aider.chat/docs/llms/ollama.html).
