# AutomateCLI — unslop audit

Date: 2026-12-04 · Branch `saas/hosted-foundation` @ `ca84107` · Audited live on `127.0.0.1:3000` at 1440×900 and 375×812, dark and light themes.

Routes covered: `/` (landing), `/workspace` (Project, Workbench, Memory, History, Contributions, Performance, Connections), `/hosted` (token screen). Paths below are relative to `patchrecall/src/`.

## Verdict

**Light-to-medium slop. Polish the existing design; don't redesign it.**

A computed-style sweep of every route found **none** of the loud signs: no emoji in the UI (the only hits were a user's README content), no gradient text, no weights of 700 or more, no uppercase tracked labels, no looping animations, no exclamation marks and no text under 11px. Light theme renders correctly. There are no console errors on any route.

What still reads as "AI built this" is quieter, and it is mostly underneath the UI:

1. **The CSS is seven layers fighting each other.** Glass gets added in one file and stripped in another, with 324 `html body :is(...)` rules escalating specificity. This is the root of the inconsistency.
2. **The scroll feels floaty.** Lenis wheel-smoothing runs on every route, including the work app. The page keeps gliding for about 1.3s after the wheel stops.
3. **Spacing is off the grid everywhere:** values like 9, 13, 15, 18, 23 and 35px, on every view.
4. **One state lights up in four places.** A blocked run shows an orange banner, an orange pill, an orange rail item and an orange tab dot all at once. The progress rail is also duplicated as a tab row.
5. **The copy sometimes sounds like a template** ("Repository intelligence", "Read · map · explore · store · retrieve"). Some of it is raw machine output where a sentence should be (unformatted token counts, zod errors in history rows).

## Direction (confirm before fixes)

Carried over from the earlier approved direction in `unslop-review/DIRECTION.md`, tightened:

- **Product:** AutomateCLI takes a bug, finding or issue, patches it in an isolated worktree and proves the patch with checks and a commit-bound review, for developers who want evidence rather than vibes.
- **Character:** calm, exact, a little dry.
- **World:** an engineering bench at night. Terminal output, revision ledgers, instrument readouts. Graphite neutrals, one signal green.
- **Moments:** (1) the before→after check table on a candidate (`1 failed → passed`), and (2) the source map with the dependency path lit. Everything else stays quiet.
- **Signature:** the mono commit stamp (`⎇ 9c2e7a1`) placed next to whatever it proves. Used only on evidence, never as decoration.

---

## Findings

Severity: **P0** = broken or feels broken · **P1** = clearly reads as unconsidered · **P2** = refinement.

### A. System (do this first; everything else depends on it)

| ID | Finding | Where | Fix | Sev |
|---|---|---|---|---|
| A1 | Seven global stylesheets (~3,800 lines) load on every route. `landing.css` ships to the app and the app CSS ships to the landing. | `app/layout.tsx:10-16` | Landing imports `landing.css` only. The app imports one workspace sheet. | P1 |
| A2 | Override war: 324 selectors use `html body :is(…)` / `html[data-theme] body …` to beat earlier layers. Glass blur is added and then removed again. | added: `details.css:4,9,96`, `apple-workspace.css:41,73`; removed: `details.css:30,120,208,235`, `apple-workspace.css:432-434`, `studio-workspace.css:345` | Collapse `apple-workspace` + `studio-workspace` + `details` + `workspace-skin` into one token-driven sheet with no specificity hacks | P1 |
| A3 | Dead stylesheet, imported nowhere | `app/workspace-theme.css` (168 lines) | Delete | P2 |
| A4 | Three separate easing definitions | `globals.css:41`, `workspace-skin.css:7`, `landing.css:12` | One `--ease` token | P2 |
| A5 | Raw hex colours outside tokens: 44 in globals, 38 in skin, 19 in landing | those files | Map to the ramp | P2 |

### B. Smoothness and "working" (what you feel)

| ID | Finding | Where | Fix | Sev |
|---|---|---|---|---|
| B1 | **Floaty scroll.** Lenis runs on every route with `duration: 1.3` and expo easing. In the workbench, history and logs, the page keeps sliding after you stop, which reads as lag. | `components/smooth-scroll.tsx:34`, mounted globally in `layout.tsx:19` | Mount it on the landing only. The app uses native scroll. If kept on the landing, use `lerp: 0.12` instead of a fixed duration. | **P0** |
| B2 | A MutationObserver watches the whole `body` subtree plus attributes and calls `sync()` on every DOM change. The workspace streams run logs, so this fires constantly. | `smooth-scroll.tsx:45-46` | Goes away with B1. Otherwise observe only the dialog portal root. | P1 |
| B3 | Scroll scenes update twice per scroll: directly from Lenis and again through the window `scroll` listener. Each update reads the layout of every `[data-scroll]` element. | `smooth-scroll.tsx:37,42` | One source (rAF-deduped) | P1 |
| B4 | `backdrop-filter: blur(12–24px)` on the sticky nav, topbar, sidebar and on **buttons**. It is expensive to repaint while scrolling and it is the glass trend. | `details.css:96-98`, `landing.css:37`, `apple-workspace.css:41,73,296` | Solid surface plus a hairline. Keep a light blur on the landing nav only if wanted. | P1 |
| B5 | `transition: all` | `globals.css:419` `.pill-btn`, `globals.css:466` `.suggested-q-btn`, `workspace.css:546` `.tracker-step-card` | `transition: background-color, border-color, color` | P2 |
| B6 | The landing hero window scales and translates with scroll (`will-change: translate, scale`). This is parallax. | `landing.css:334` | One fade and rise on entry, then static | P2 |
| B7 | **Fake buttons** in the landing previews: "Run task" in the open-issues card is a white primary-styled `<span>` that does nothing on click. | `app/page.tsx` (`.composer-run`, `em` "Run task") | Style it clearly as illustration (no primary fill, muted), or make it a link to `/workspace` | P1 |
| B8 | Landing on mobile: nav links disappear with no menu button, so only "Open workspace" is left | `landing.css` nav media query | Add one menu button that opens the four anchors | P1 |
| B9 | Seven links on the landing all go to `/workspace` (Open workspace ×3, See open work, Explore a project, Open the workbench, Review your runs) | `app/page.tsx` | Keep the hero, nav and final CTA. Section links deep-link to the matching view (`/workspace?view=history`, etc.) or are removed. | P2 |

Checked and working: every landing anchor and link resolves, the Copy button is a real `<button>`, workspace navigation switches all 7 views, the theme switch works in both directions, and there are no console errors. **Not clicked:** Run task, Retry analysis, Check all engines, Discover models and the destructive memory actions, because they start real runs or change data.

### C. Spacing (4px grid)

Measured off-grid values, by view. Every one becomes a step on 4/8/12/16/20/24/32.

| ID | Where | Measured | Target |
|---|---|---|---|
| C1 | **Buttons, all views:** `.button-primary`, `.button-secondary` | padding 9/15, gap 9 | 8/16, gap 8 |
| C2 | **Inputs and selects** (Connections, Memory, History search) | padding 9, credential-input left padding 13 | 8, 12 |
| C3 | Sidebar `.sidebar-add`, `.sidebar-footer` | margin-top 9 and 18.2, gap 9 | 8, 16, 8 |
| C4 | Topbar `.breadcrumb` / `.local-badge` | gap 13 / 7 | 12 / 8 |
| C5 | Tables `th`, `td` (Workbench, Performance) | padding 13/10 | 12/12 |
| C6 | History `.recent-runs-card`, metrics grid, `.metric-val`, `.mini-run-chip`, `.row-metrics-chips` | padding 23, mt 15; mt 18; mt 5; gap 14; gap 11 | 24, 16; 16; 4; 12; 12 |
| C7 | Project `.overview-detail-grid`, list items, `article`, `dt`, `ul` | gap 35, pt 5; li padding 11; mt 15; mb 7; pl 18 | 32, 4; 12; 16; 8; 16 |
| C8 | Workbench `.evidence-label`, `.insight-details`, `.log-line`, `.phase-state` | mb 18, mt 18, gap 9, padding 3 | 16, 16, 8, 4 |
| C9 | Connections `.attribution-disclosure`, `.connection-save` divs | pt 19, mt 10; padding 15 | 20, 12; 16 |
| C10 | Contributions `.insight-empty` | padding 38 | 40 |
| C11 | Landing `.queue-item`, `.workflow-step`, `.progress-note`, `.composer-run` | 10, 10, pl 26, 14 | 12, 12, 24, 16 |

### D. Colour and surfaces

| ID | Finding | Where | Fix | Sev |
|---|---|---|---|---|
| D1 | **One blocked state in four orange places:** banner, pill, "Stopped here" rail item, and the dot on the Plan tab | Workbench (`workspace.tsx` run panel) | Keep the banner as the single signal. The pill and rail item go to muted text with a small status dot. | P1 |
| D2 | Progress rail uses large solid green check discs for every finished step, so the chrome carries the colour | Workbench progress rail | A hairline check in secondary text. Accent only on the current step. | P1 |
| D3 | Panels use a "glass card" treatment: an inset white highlight plus a large drop shadow `0 12px 32px rgba(0,0,0,.3)` | `.composer`, `.project-insights`, `.memory-search-surface`, `.history-table`, `.coding-connection`, `.learning-inbox` | Dark theme: a surface step plus a hairline, no shadow | P1 |
| D4 | Radial colour wash behind the landing hero | `landing.css` `.landing-hero` `radial-gradient(1100px 480px …)` | Remove; flat page background | P2 |
| D5 | "Needs attention" red pill with an icon sitting at the top of an analysis that only hit a token limit | Project › Overview | Neutral "Partial analysis" text with a muted dot. Red is reserved for failures. | P2 |

### E. Copy

| ID | Finding | Where | Fix | Sev |
|---|---|---|---|---|
| E1 | "Repository intelligence" / "Coding intelligence" read as hype labels | Project › Overview heading; Connections first card | "Repository summary" / "Coding engine" | P1 |
| E2 | Template verb chains: "Read · map · explore · store · retrieve", "Plan · edit · validate · review · remember" | Project, the two cards under Recent imports | One plain line each: "Map the code and its checks", "Start a change with this context" | P1 |
| E3 | Raw machine text as the main paragraph, with unformatted numbers: "the conservative input estimate is 50782 tokens … permits 28416 input tokens after reserving 4096…" | Project › Overview status | "The repository is larger than the model's context (≈50.8k of 28.4k tokens), so it was read in part." Put the numbers in a details disclosure. Format numbers with `toLocaleString`. | P1 |
| E4 | History rows print the full multi-line prompt at weight 500, plus raw validator errors ("evidence.0: Invalid input: expected string, received object") | History rows | Title clamped to 2 lines at weight 400. The error becomes one human sentence; the raw text moves into the row detail. | P1 |
| E5 | Outcome lines end with a period in label position ("Patch does not change tests/slug.test.mjs.") | History `.history-outcome-line` | Drop the trailing period | P2 |
| E6 | The hosted screen gives no hint of what "Hosted" is or where a token comes from beyond "your workspace operator" | `/hosted` | One line on what connecting gives you, and a link to the docs or runbook | P2 |

### F. Type

| ID | Finding | Where | Fix | Sev |
|---|---|---|---|---|
| F1 | The landing uses 18 font sizes, including fractional ones (12.88px, 14.72px) from `em` maths | `landing.css` | A scale of 12 / 13 / 14 / 16 / 20 / 24 / 40 / 72 | P1 |
| F2 | The app is 12px-dominant (145 of ~245 text nodes on the Workbench). Body copy is too small for a tool people read for hours. | `workspace-skin.css`, `studio-workspace.css` | Body text at 14, meta at 12 mono, labels at 13 | P1 |
| F3 | `/hosted`: the 56px display headline belongs to marketing, not to a one-field form | `app/hosted/hosted.css` | 32px title, the same as the app's page titles | P2 |

### G. Layout

| ID | Finding | Where | Fix | Sev |
|---|---|---|---|---|
| G1 | The run's phases are shown twice on one screen: the right rail (Prepare … Save outcome) and a horizontal tab row under the attempt title | Workbench | Keep the rail as the status. The tab row becomes plain section anchors, or goes. | P1 |
| G2 | `/hosted`: a 270px form pinned top-left in a 1440px viewport. The rest is an empty band. | `app/hosted/page.tsx` | Center a 400px card vertically, or use a split with a short explainer | P1 |
| G3 | Mobile workspace: about 360px of chrome (brand, a scrolling nav strip, a scrolling project strip with clipped names like "medi_r…", Connect, topbar) before the page title | `apple-workspace.css` / `studio-workspace.css` ≤768 rules | One top bar with a menu button. Projects move into that menu. | P1 |
| G4 | The "Source connections" empty state takes a large bordered box beside the text when there is nothing in it | Project › Overview | A one-line note inline when it's empty; the box appears only when there's a graph | P2 |

### H. Details

| ID | Finding | Where | Fix | Sev |
|---|---|---|---|---|
| H1 | Radius sprawl: 10 values on the landing (2, 4, 6, 8, 10, 12, 14, 16, 20, 50%) and 6 in History | `landing.css`, history rules | Controls 8, cards 12, panels 16, chips 4, plus nested-radius maths | P2 |
| H2 | History metric tiles plus a "mini run chip stream" | `.recent-runs-metrics-grid`, `.recent-runs-mini-stream` | Numbers only (label, figure, change vs last week); drop the chip stream | P2 |

---

## Fix order

1. **A1–A3 plus B1–B4.** Merge the stylesheets, kill the floaty scroll and the glass. Biggest felt change, lowest risk to content.
2. **C.** One spacing pass across all views, driven by tokens once A is done.
3. **D + E.** Quiet the colour (blocked state, progress rail, shadows) and fix the copy.
4. **F + G.** Type scale and the three layout problems (duplicate phases, `/hosted`, mobile chrome).
5. **H + B5–B9.** Radii, stat tiles, fake buttons, landing mobile nav, link targets.

Each step gets re-rendered at 1440 and 375 in both themes before moving on.

## Scope notes

- The "slides" in the request are read here as the landing's scroll walkthrough (Understand / Fix / Verify). The `deck/` folder (the .pptx) is not covered; it follows `tools/deck-forge/SKILL.md`.
- Previous unslop passes live in `unslop-review/`. Their P0 dark-mode bugs (white history rows, mint phase blocks) are fixed in the current build.

---

Audit method: unslop by Damir Sokolovsky ([@heydamir](https://x.com/heydamir)), CC BY 4.0.
