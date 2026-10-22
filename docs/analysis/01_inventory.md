# Phase 1: Project Inventory & Directory Topology

**Project Name:** AutomateCLI (internal codebase identifier: `patchrecall`)  
**Audit Path:** `c:\Users\dsaro\Documents\Codex\2026-10-15\project-what-overlaps-with-your-idea-2`  
**Date:** 2026-10-22  

---

## 1. Directory Tree & Folder Purposes

```
project-what-overlaps-with-your-idea-2/
├── .playwright-mcp/                     # [Skipped - Artifacts] Playwright MCP browser debug captures & console logs
├── outputs/                             # Packaging manifests, integration plans, verification reports & zip bundles
│   ├── automatecli-source.zip           # Clean source distribution archive (132 KB)
│   ├── patchrecall-source.zip           # Historical named source distribution archive (132 KB)
│   ├── patchrecall-source-manifest.json # SHA-256 integrity manifest for audited source files
│   ├── patchrecall-verification.md      # Test pass & browser verification audit notes (2026-10-22)
│   ├── repository-audit.md              # Initial audit of upstream Aider, Graphiti, Greptile checkouts (2026-10-16)
│   ├── patchrecall-implementation-plan.md # Initial multi-engine workbench implementation plan
│   └── patchrecall-integration-plan.md  # Graphiti + Neo4j integration specification
├── patchrecall/                         # [Core Application] Main AutomateCLI full-stack application root
│   ├── .engines/                        # [Skipped - Vendor] Python venvs and node_modules for installed upstream engines
│   │   ├── aider/                       # Dedicated Python 3.12 venv running aider-chat 0.86.2
│   │   ├── graphiti/                    # Dedicated Python 3.12 venv running graphiti-core[google-genai] 0.31.1
│   │   └── greptile/                    # Node prefix directory housing greptile CLI 3.6.2
│   ├── .impeccable/                     # UI design system assets, detector passes, and finish reviews
│   │   ├── review/                      # Delegated reviewer reports, detector advisories, responsive screenshots
│   │   ├── surfaces/                    # Surface analysis markdown specifications
│   │   └── design.json                  # Parsed design token registry
│   ├── .next/                           # [Skipped - Build Output] Next.js compilation cache & static assets
│   ├── .patchrecall/                    # Local runtime database & state store (data folder)
│   │   ├── backups/                     # Atomic state snapshots saved prior to mutations
│   │   ├── memory-journal/              # Durable write-ahead JSON journal for Graphiti synchronization
│   │   ├── repositories/                # Local staging checkouts for managed GitHub clones
│   │   ├── runs/                        # Per-run artifact directories (prompts, logs, patches, diffs)
│   │   ├── worktrees/                   # Isolated Git worktrees for candidate editing and testing
│   │   └── state.json                   # Primary JSON state store (settings, projects, runs)
│   ├── examples/                        # Example repository templates (empty directory)
│   ├── node_modules/                    # [Skipped - Vendor] Project JavaScript dependencies (23,098 files)
│   ├── public/                          # Static web assets served by Next.js (empty directory)
│   ├── python/                          # Python bridge adapter to Graphiti & Neo4j
│   │   └── memory_bridge.py             # Stdin/stdout JSON-RPC protocol adapter to Graphiti memory API
│   ├── scripts/                         # Operational provisioning & maintenance scripts
│   │   └── setup-engines.mjs            # Automated installer for Aider, Graphiti, and Greptile environments
│   ├── server/                          # Local Node.js backend orchestration service
│   │   ├── api.ts                       # HTTP routing, Zod input validation, CORS/Origin security
│   │   ├── diagnostics.ts               # Regex log extraction, error parsing & prompt context builder
│   │   ├── index.ts                     # HTTP server entrypoint, lifecycle management, graceful shutdown
│   │   ├── memory-journal.ts            # Durable fsynced journal, retry loop, namespace isolation
│   │   ├── memory.ts                    # MemoryEngine interface & GraphitiMemory bridge caller
│   │   ├── process.ts                   # Subprocess spawner, tree-killer, 2MB buffer cap, secret redaction
│   │   ├── project-execution.ts         # Worktree command execution (host with env whitelist or Docker)
│   │   ├── projects.ts                  # GitHub clone connector, canonical URL validator, toolchain detector
│   │   ├── readiness.ts                 # Preflight readiness probes (Git, toolchain, Aider, Greptile, Graphiti, Gemini)
│   │   ├── review.ts                    # Greptile CLI output parser & JSON finding normalizer
│   │   ├── store.ts                     # File-backed JSON store with queued atomic write serialization
│   │   ├── types.ts                     # Core TypeScript domain types (Project, Run, CheckResult, Settings)
│   │   └── workflow.ts                  # Central 8-stage repair/review/memory workflow orchestrator
│   ├── src/                             # Next.js frontend UI (React 19 + Tailwind v4 + Motion)
│   │   ├── app/                         # App Router root pages and styling
│   │   │   ├── globals.css              # Design tokens, typography rules, layout utilities, animations
│   │   │   ├── icon.svg                 # Application favicon
│   │   │   ├── layout.tsx               # Root HTML layout with IBM Plex font declarations
│   │   │   └── page.tsx                 # Single-page workbench mounting <Workspace />
│   │   ├── components/                  # React UI components
│   │   │   ├── ui/                      # Owned primitive UI elements
│   │   │   │   ├── button.tsx           # Radix Slot button with CVA variants
│   │   │   │   └── dialog.tsx           # Radix Dialog wrapper
│   │   │   └── workspace.tsx            # Main engineering inspection desk component
│   │   └── lib/                         # UI helper functions
│   │       └── utils.ts                 # Classname combiner (`clsx` + `tailwind-merge`)
│   ├── test-results/                    # [Skipped - Artifacts] Verification outputs, clones, browser captures
│   └── tests/                           # Node.js built-in automated test suite
│       ├── boundaries.test.ts           # Security boundary tests: origin verification, redaction, review parsing
│       ├── diagnostics.test.ts          # Diagnostic regex extractor tests & process timeout tests
│       ├── fixture-engine.mjs           # Deterministic test fixture engine (mocks Aider & Greptile CLI)
│       ├── repositories.test.ts         # GitHub connector, URL injection, toolchain detection tests
│       └── workflow.test.ts             # Complete 8-stage workflow tests, crash recovery, memory journal tests
└── work/                                # Packaging utilities and reference audits
    ├── package_source.py                # Source archiver validating against SHA-256 manifest
    ├── refresh_manifest.py              # Manifest generator creating SHA-256 digest of source
    ├── repo-audit/                      # [Skipped - Vendor/Clones] Upstream reference clones (Aider, Graphiti, Greptile)
    └── *.png                            # Product UI screenshots at desktop and mobile viewports
```

---

## 2. Technology Stack & Environment

| Layer | Technologies & Tools | Source Citations |
| :--- | :--- | :--- |
| **Frontend UI** | Next.js 16.4.2 (App Router), React 19.3.1, Tailwind CSS 4.1.14 (`@tailwindcss/postcss`), Motion 14.3.0, Radix UI (`@radix-ui/react-dialog`, `@radix-ui/react-slot`), Phosphor Icons (`@phosphor-icons/react` 2.1.10), IBM Plex Sans & Mono (`@fontsource/ibm-plex-*`) | `patchrecall/package.json:15-38` |
| **Backend Service** | Node.js (v20+ / v22+ target), TypeScript 5.9.3, `tsx` 4.20.6, Node native HTTP (`node:http`), Node native Child Process (`node:child_process`), Node native Crypto (`node:crypto`), Zod 4.1.12 (`zod`) | `patchrecall/package.json:28,37`, `patchrecall/server/index.ts:1-26` |
| **Python Bridge** | Python 3.12 (via `uv`), `graphiti-core[google-genai]==0.31.1`, `neo4j` (AsyncGraphDatabase) | `patchrecall/scripts/setup-engines.mjs:15-18`, `patchrecall/python/memory_bridge.py:18-54` |
| **Package Managers** | `npm` (project package manager), `pnpm` & `yarn` supported dynamically via `npm exec` in target repos, `uv` for isolated Python virtual environments | `patchrecall/package.json`, `patchrecall/server/projects.ts:70-99`, `patchrecall/scripts/setup-engines.mjs:8-19` |
| **Testing** | Node.js native test runner (`node:test`, `node:assert/strict`) executed via `tsx --test tests/*.test.ts` | `patchrecall/package.json:12`, `patchrecall/tests/workflow.test.ts:1-2` |
| **Containerization** | Docker CLI integration for isolated project execution; `compose.yaml` for optional local Neo4j 5.26 Community instance | `patchrecall/server/project-execution.ts:10-24`, `patchrecall/compose.yaml:1-17` |

---

## 3. Configuration Files & Environment Variables

### Configuration Files
- `patchrecall/package.json`: NPM package metadata, dependency versions, execution scripts (`dev`, `build`, `start`, `typecheck`, `test`, `setup:engines`).
- `patchrecall/package-lock.json`: Lockfile specifying exact resolved dependencies.
- `patchrecall/tsconfig.json`: TypeScript configuration (`target: ES2022`, `module: NodeNext`, `moduleResolution: NodeNext`, path alias `@/* -> ./src/*`).
- `patchrecall/next.config.ts`: Next.js configuration (`reactStrictMode: true`).
- `patchrecall/postcss.config.mjs`: PostCSS configuration for `@tailwindcss/postcss`.
- `patchrecall/compose.yaml`: Docker Compose file for local Neo4j 5.26 instance (`127.0.0.1:7474`, `127.0.0.1:7687`).
- `patchrecall/.env.example`: Template for required environment keys.
- `patchrecall/.env.local`: Active local environment file (contains real credentials, masked during audit).
- `patchrecall/.gitignore`: Git ignore patterns for dependencies, engines, builds, and evidence caches.

### Environment Variables Found (Names Only)
- `GOOGLE_API_KEY`: Primary API key for Google Gemini model inference, extraction, and embeddings (`patchrecall/server/index.ts:9`, `patchrecall/python/memory_bridge.py:28`).
- `GEMINI_API_KEY`: Aider's Google provider API key; automatically aliased from `GOOGLE_API_KEY` if not explicitly defined (`patchrecall/server/index.ts:9`, `patchrecall/server/readiness.ts:16`).
- `OPENAI_API_KEY`: Optional API key for OpenAI or OpenAI-compatible model endpoints (`patchrecall/.env.example:6`, `patchrecall/python/memory_bridge.py:28`).
- `NEO4J_URI`: Connection URI for Neo4j database (`bolt://...` or `neo4j+s://...`) (`patchrecall/python/memory_bridge.py:24`).
- `NEO4J_USER`: Neo4j authentication username, defaults to `neo4j` (`patchrecall/python/memory_bridge.py:25`).
- `NEO4J_PASSWORD`: Neo4j authentication password (`patchrecall/python/memory_bridge.py:26`).
- `PORT`: HTTP server listening port, defaults to `3000` (`patchrecall/server/index.ts:10`).
- `PATCHRECALL_DATA_DIR`: Optional override for local data directory; defaults to `./.patchrecall` (`patchrecall/server/store.ts:7`).
- `GRAPHITI_TELEMETRY_ENABLED`: Internal telemetry flag forced to `"false"` (`patchrecall/server/process.ts:20`, `patchrecall/python/memory_bridge.py:8`).
- `GREPTILE_TELEMETRY_DISABLED`: Internal telemetry flag forced to `"1"` (`patchrecall/server/process.ts:20`).
- `NO_COLOR`: Disables ANSI color escapes in subprocesses (`patchrecall/server/process.ts:20`).
- `PYTHONUNBUFFERED`: Disables Python stdout buffering (`patchrecall/server/process.ts:20`).

---

## 4. Entry Points & Network Ports

| Component | Entry Point File | Invocation Command | Network Binding |
| :--- | :--- | :--- | :--- |
| **Development Server** | `patchrecall/server/index.ts` | `npm run dev` (`tsx server/index.ts`) | `http://127.0.0.1:3000` |
| **Production Server** | `patchrecall/server/index.ts` | `npm start` (`tsx server/index.ts --production`) | `http://127.0.0.1:3000` |
| **Frontend Next Handler**| `patchrecall/server/index.ts:20-24` | Attached inside `http.createServer` via `app.getRequestHandler()` | Internal route dispatch |
| **Backend API Dispatch** | `patchrecall/server/api.ts:54-145` | Intercepts all `/api/*` routes | Internal route dispatch |
| **Python Memory Bridge** | `patchrecall/python/memory_bridge.py` | `python python/memory_bridge.py` (via stdin/stdout) | No network port (subprocess IPC) |
| **Engine Installer** | `patchrecall/scripts/setup-engines.mjs` | `npm run setup:engines` | CLI utility |
| **Local Neo4j (Optional)**| `patchrecall/compose.yaml:4-6` | `docker compose up -d` | `127.0.0.1:7474` (HTTP), `127.0.0.1:7687` (Bolt) |

---

## 5. File & Line Count Metrics

### Breakdown by Folder (Audited Non-Vendor Files)

| Directory | Non-Vendor Files | Total Lines | Purpose / Contents |
| :--- | :---: | :---: | :--- |
| `patchrecall/server/` | 13 | 1,023 | Core orchestration, API, Git, Docker, readiness, journal, workflow logic |
| `patchrecall/src/` | 8 | 734 | Next.js App Router, Tailwind styling, Radix UI modals, workbench components |
| `patchrecall/python/` | 1 | 91 | Python 3.12 bridge to Graphiti Core and Neo4j graph database |
| `patchrecall/scripts/` | 1 | 39 | Script to install and provision Aider, Graphiti, and Greptile environments |
| `patchrecall/tests/` | 5 | 412 | 31 unit, integration, and subprocess tests using `node:test` + test fixture |
| `patchrecall/` (root configs & specs) | 16 | 3,745 | `package.json`, `tsconfig.json`, `compose.yaml`, `.env.*`, `DESIGN.md`, `README.md`, etc. |
| `patchrecall/.impeccable/` | 6 | 2,282 | Design token definitions, finish review reports, detector advisories |
| `patchrecall/.patchrecall/` | 1 | 32 | `state.json` (runtime configuration, project registries, runs) |
| `work/` | 2 | 53 | Source packaging script (`package_source.py`) and manifest refresher (`refresh_manifest.py`) |
| `outputs/` | 5 | 691 | Integrity manifest, audit logs, implementation & integration plans, verification reports |
| **Total Audited Scope** | **58** | **9,102** | **Complete non-ignored codebase** |

---

## 6. Catalog of Skipped / Vendor Folders

In accordance with Ground Rule 4, the following folders were cataloged and excluded from line-by-line semantic breakdown:

1. `patchrecall/node_modules/` (23,098 files): Standard third-party JavaScript package dependencies installed by NPM.
2. `patchrecall/.engines/` (18,926 files): Installed isolated runtime environments:
   - `.engines/aider/`: Python virtual environment containing `aider-chat==0.86.2` and its wheel dependencies.
   - `.engines/graphiti/`: Python virtual environment containing `graphiti-core[google-genai]==0.31.1` and Google SDKs.
   - `.engines/greptile/`: Dedicated npm prefix containing `greptile@3.6.2` CLI binaries.
3. `patchrecall/.next/` (543 files): Next.js build output, webpack/turbopack chunks, incremental compilation artifacts.
4. `patchrecall/test-results/` (31 files): Ephemeral test execution artifacts including `live-github-clone` test checkout, browser state fixtures, and visual regression screenshots.
5. `.playwright-mcp/` (7 files): Playwright debugging logs (`console-*.log` and `page-*.log`).
6. `work/repo-audit/` (1,375 files): Upstream git clones of third-party repositories (`aider`, `graphiti`, `greptile-cli`, `greptile-akupara`, `greptile-skills`) cloned on 2026-10-16 for reference analysis.
7. `patchrecall/.patchrecall/backups/`: State file backups created before modifications.
8. `outputs/*.zip`: Pre-built binary archives (`automatecli-source.zip`, `patchrecall-source.zip`).
9. `work/*.png`: Static screenshot captures of desktop and mobile viewports.
10. `patchrecall/tsconfig.tsbuildinfo`: TypeScript compiler incremental build state.
