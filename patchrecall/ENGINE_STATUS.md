# Engine connection verification

Restored and checked on 28 October 2026. Credentials remain in ignored local storage; no credential values or account identifiers are recorded here.

| Engine | Saved configuration | Live verification |
| --- | --- | --- |
| Aider | Existing isolated Python entry point; `gemini/gemini-3.5-flash-lite` | Version check and a bounded live model interaction succeeded in a disposable directory. |
| Greptile | Existing installed Node CLI entry point | Authenticated `whoami` succeeded. No paid hosted repository review was requested. |
| Graphiti | Existing isolated Python; Gemini extraction/reranking; restored Neo4j connection | Authenticated database read, structured extraction, 768-dimensional embedding and non-empty relevance scoring succeeded. No graph writes were performed. |

The active preview and normal startup profile both retain the recovered settings. Coding/extraction/reranking use `gemini-3.5-flash-lite`; embeddings use `gemini-embedding-001`. Graph synchronization is enabled, with local recall retained.

The worktree had empty model fields, a Greptile command absent from PATH, and an outdated Neo4j connection. The previous environment contained the current database connection. Its saved `gemini-3.1-flash-lite` text model returned HTTP 503 during verification, so memory text operations now use the coding model that passed a live request.

Graphiti 0.31.1's Gemini reranker limits output to three tokens. With the working model this produced an empty response with `MAX_TOKENS`, which upstream converted to zero scores. The project bridge now gives scoring a bounded 64-token response budget and rejects missing or invalid scores. The shared engine installation was not modified. Four standard-library Python regression tests passed, followed by the live SDK checks above.

Run the scorer tests with the configured Python executable:

```text
python tests/gemini_scoring_test.py
```

These observations establish the tested connection capabilities at this time. Repository authorization and review credits are still established when a real Greptile review runs; they are not proven by authentication alone. Provider availability may change.

## Reliability

<!-- reliability:start -->
The full chain (coding, review, memory) has not been run through `npm run reliability` yet, so no reliability figure is claimed. The target is 95% of runs finishing without an infrastructure error. Run it with your own saved settings and it rewrites this section:

```text
npm run reliability -- --dry-run
npm run reliability -- --update-status
```
<!-- reliability:end -->
