---
version: 1
slug: "src-app-page-tsx"
primary_target: "src/app/page.tsx"
related_targets: ["src/components/workspace.tsx","src/app/globals.css"]
---

Mode: Operate. Scope: the local coding workspace and its memory, history, and engine setup views.

Grounded candidates: 1. Source-review split pane; 2. CI job inspector; 3. Repository navigator; 4. Engineering inspection desk; 5. Lab notebook; 6. Task dispatch board; 7. Package manager detail view.
Seed ca0a3b1e assigned candidate 4. The user's request to minimize planning and reuse the established workflow governs this build; the existing Next.js stack preference and task are already specified. Build directly in code for this session; no standing image-generation preference is recorded.

## Direction contract
THESIS: Make every engine handoff inspectable from one engineering desk, with the task composer and actual run evidence as the primary surface.

OWN-WORLD: Warm near-white workspace, charcoal navigation, teal action ink, fine neutral rules, IBM Plex Sans UI and Plex Mono for source, commands, and identities. Flat panels, modest control radii, no decorative imagery.

STORY: Connect a repository, set up the three engines, describe a task, then follow prepare, diagnose before coding, recall, repair or implement, test, review, and retain or accept knowledge. Inspect the captured baseline beside candidate results. Missing services and incomplete checks remain explicit.

FIRST VIEWPORT: A 220px dark navigation rail; a broad task area with a left-aligned heading and bordered composer; a narrower workflow/evidence column. The primary Run task control lives in the composer's footer. On mobile the navigation becomes a compact top bar and panels stack.

FORM: Engineering inspection desk, grounded candidate 4, seed ca0a3b1e. The signature interaction is a workflow rail whose selected stage reveals its actual evidence with a restrained 180ms reveal. Compared with the dealt visual challengers, the inspection desk preserves familiar developer controls and task clarity; the system-discipline raises are dense aligned evidence from data graphics, explicit stage navigation from wayfinding, and documentation-grade setup instructions.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance

## AutomateCLI extension: implemented surfaces and states

The existing Engineering inspection desk world remains in force. The AutomateCLI name replaces the visible provisional name while the rail, composer, workflow stages, evidence tabs, Plex type pairing, palette, and flat panel hierarchy stay in place. No raster assets or new visual world were introduced.

- Repository connection uses the existing dialog, labeled field, and button treatment. A two-choice source group distinguishes GitHub URL from Local folder with pressed state and vector icons. Connection progress, cancellation, and errors remain explicit; source controls are disabled while a connection is pending.
- Repository readiness appears below the composer as a flat bordered panel. It shows the source and runtime, labeled check states, expandable evidence, and relevant setup actions. Action-required details open initially. Checking and setup-redetection controls share the same pending state. Mobile padding reduces and the footer stacks at the established 760px breakpoint.
- Project memory adds a flat automatic-retention journal panel, local-record count, pending graph-sync count, retry control, and expandable pending error details. Local retention and Graphiti synchronization have separate labels; a locally saved receipt is not presented as graph-synchronized. Retry activity uses the incumbent rotating vector marker, covered by the existing reduced-motion media query.
- Memory evidence labels checked candidates, diagnostic outcomes, and accepted conventions separately. The collection selector distinguishes checked outcomes/accepted conventions from diagnostic history. Historical runs without automatic receipts keep an explicit legacy empty state. The optional accepted-convention action remains a user decision after automatic outcome retention.
- Memory searches disable scope/query controls while pending and discard aborted or stale responses when repository context changes. Evidence stage selection retains the incumbent keyboard tabs and 180ms reveal with its dedicated reduced-motion path.

## Baseline diagnostics extension: implemented evidence

This ordinary extension preserves the same Engineering inspection desk world, tokens, type pairing, flat panels, and evidence reveal. New runs expose seven workflow stages; historical runs expose only phases that were recorded.

- Prepare identifies the isolated worktree's baseline commit and preserves setup output in the activity log. Diagnose captures the configured checks before Aider edits; observed failures can inform recall and repair, while a passing baseline can support a feature or refactor without inventing an error.
- Diagnose and Checks reuse a flat comparison table for each configured command's baseline and candidate result, plus candidate review status and commit identity. The comparison applies to those commands and runtime selection. A failed baseline is evidence of a failed check, not a proven cause; a passing baseline does not establish candidate success.
- Failed command details open initially. Extracted messages and locations link to captured output and remain labeled as observations; a location may be a stack frame or dependency. Execution errors, incomplete baselines, and commands not run retain explicit states. Incomplete checks block progression rather than being presented as passed checks.
- Historical runs without a baseline preserve their candidate evidence and display that a before/after claim is unavailable. No baseline is synthesized for history. Outcome receipts continue to distinguish checked candidates, diagnostic history, and explicitly accepted conventions, as well as local retention from graph synchronization.
- Interrupted runs, disk persistence failures, and AI-provider availability remain operational limits. These surfaces document captured evidence and implemented state handling; they do not establish a completed live model-backed workflow or an AI-proven root cause.
