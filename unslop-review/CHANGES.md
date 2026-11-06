# Proposed implementation changes

Status: Passes 0 and 1 approved and implemented. Passes 2 onward remain pending. File paths are relative to `patchrecall/`. Findings R01–R31 and original screenshot evidence are in REVIEW.md. Pass validation and limitations are in PASS-0.md, PASS-1.md and LOG.md.

Risk scale: Low = styling/copy with the same meaning; Medium = shared cascade, responsive composition or presentation of structured evidence; High = may accidentally change semantics and requires explicit review against saved records. No data, API, permission, route, task text or patch-content changes are authorized by this list.

## Pass 0 — tokens first

T01–T03 implemented. Existing import order is preserved; layout.tsx required no change. Component spacing, remaining hardcoded colours, legacy status semantics and later typography/layout passes are deliberately pending.

| ID | Screen / files | Wrong now | Exact change | Why | Priority / risk |
|---|---|---|---|---|---|
| T01 | All; src/app/layout.tsx, globals.css, workspace.css, apple-workspace.css, studio-workspace.css | Four global layers redefine the same roles; 364 distinct colour expressions and26 radius values in the source census | Define the DIRECTION.md palette, spacing, type, radius and motion variables once. Keep component geometry near its component; remove superseded declarations rather than append a fifth override file. Preserve current stylesheet import behavior until each rule is migrated | Makes future styling predictable and reviewable | P1 / Medium: global cascade |
| T02 | History; globals.css:258–261, studio-workspace.css:267–275 | White rows under #D6E5FC dark text; selected fill uses !important | Row fill `var(--surface)`, hover `var(--surface-raised)`, selected neutral surface plus 2px accent inset marker. Use text-primary in both themes. Remove the hardcoded white/green !important fills | Fixes the observed dark-mode failure | P0 / Medium |
| T03 | Plan/patch and comparisons; workspace.css:537,558; studio-workspace.css:228–231,301 | Pale phase fills and mixed comparison surfaces leak through dark mode | Replace every semantic foreground/background/border triplet with matching success/warning/error/neutral tokens. Apply the same contract to selected rows and comparison banners | Prevents isolated theme fixes from leaving unreadable children | P0 / Medium |

## Pass 1 — spacing

S01–S05 implemented. Shared spacing roles resolve to 32/24/16px page gutters, 24/16px panel padding and the existing 4px scale. This pass changes only spacing, shell dimensions/breakpoints and History alignment. Colour, copy, icon treatment, type and motion passes remain pending.

| ID | Screen / files | Wrong now | Exact change | Why | Priority / risk |
|---|---|---|---|---|---|
| S01 | Shell; apple-workspace.css:54–60,341–407 | 232/208px rail, 66px bar, 30px rail top padding, competing gutters | 240px rail at≥1100, 208px at768–1099, 64px bar; page gutter32px desktop,24px tablet,16px mobile. Rail padding24px 16px. Preserve view order | Establishes a stable working frame | P1 / Medium |
| S02 | Flow links; studio-workspace.css:18–24 | 19px padding,13px gap,45px icon boxes,25px section margin | Padding16px, gap12px, section separation24px; remove tile box through I01. Keep the two existing actions and their order | Restores deliberate grouping | P1 / Low |
| S03 | Project guide/map/architecture; studio-workspace.css:27–149 | 17/18/23/25px group gaps,13/15px command padding | Between sections32px, between panels24px, related items8px; panel padding24px desktop/16px mobile; code block padding12px 16px | Keeps the long guide scannable | P1 / Low |
| S04 | Workbench, memory, history; workspace.css and apple-workspace.css | Similar panels/rows use different edge spacing and the history task/status columns don't share a clear baseline | Panel padding24/16px, related row gap8px, major panel separation24px; history row vertical padding16px and column gap16px. Align task title, status and duration on the first line | Improves record comparison without removing evidence | P1 / Medium |
| S05 | Privacy/settings/dialogs; project-context.tsx; engine-settings.tsx; ui/dialog.tsx; apple-workspace.css:317,437 | 28px desktop/23px mobile modal padding and weak form grouping | Modal padding24px desktop/16px mobile; label→field8px; field→hint4px; field groups24px; section breaks32px; actions16px from preceding group | Makes permissions and save scopes easier to follow | P1 / Low |

## Pass 2 — colour

| ID | Screen / files | Wrong now | Exact change | Why | Priority / risk |
|---|---|---|---|---|---|
| C01 | All chrome; studio-workspace.css:1–14,195–301 | Blue page, navy rail, lavender tiles and blue controls spread emphasis across the whole screen | Apply DIRECTION light/dark neutral ramps. Accent #17634F light/#7DC7AC dark appears in selection/action and the selected graph path; semantic colours remain tied to actual status | Gives content the visual emphasis | P1 / Medium |
| C02 | Legacy phase records; workspace.tsx phase rendering; workspace.css:558 | Green check/fill conveys verification beside 'Built · legacy record' and zero checked/reviewed | Use a neutral applied/executed marker for legacy or merely applied states; reserve green check treatment for existing verified state only. Keep every existing label and count | Aligns first-glance meaning with the record | P0 / High: semantic mapping must match stored state |
| C03 | Statuses/diffs/checks; globals.css and studio-workspace.css | Status colour rules are scattered and dark backgrounds are not consistently paired | Use the six semantic text/surface pairs in DIRECTION. Keep red/green diff additions/deletions and text/icon labels. No colour-only status distinction | Improves contrast and preserves evidence | P1 / Medium |
| C04 | All text roles; all four stylesheets | Supporting text repeatedly uses ad hoc blues; 9–11px low-emphasis text carries crucial qualifications | Restrict chrome text to primary/secondary/muted tokens; body uses primary or secondary. Validate actual composited contrast≥4.5:1 for normal text and3:1 for large text in both themes | Qualifications should be as trustworthy as headlines | P1 / Medium |

## Pass 3 — icons

| ID | Screen / files | Wrong now | Exact change | Why | Priority / risk |
|---|---|---|---|---|---|
| I01 | Flow links, section headers, modules, engines; studio-workspace.css:23–24,30,136; associated components | Coloured square/pill tiles decorate ordinary section names | Remove tile fills and decorative wrapper dimensions; Phosphor regular18px in a20px column, gap8px, inherited secondary text. Empty-state icon may be24px | Keeps the existing icon language while removing template decoration | P1 / Low |
| I02 | Shell and record actions; ui/button.tsx, ui/dialog.tsx, memory-explorer.tsx, theme-control.tsx | Copy/pin/remove/close hit areas34px; theme select28px; tabs38px | All hit areas≥44×44px; inline glyph16px, ordinary glyph18px. Keep checkbox/radio glyph16–20px inside a44px labelled target. Do not change the associated action | Meets the user's target criterion | P1 / Medium: density changes |

## Pass 4 — copy

| ID | Screen / files | Wrong now | Exact change | Why | Priority / risk |
|---|---|---|---|---|---|
| W01 | Engines; engine-settings.tsx heading; workspace.tsx:148 | Nav says Engines, breadcrumb Connections, title 'Your tools. Your workflow.' | Use 'Connections' as the heading and breadcrumb; keep the existing nav destination and selected state. Supporting line: 'Choose the tools used for coding, review and memory' | Names the actual settings task | P1 / Low |
| W02 | Workbench and empty states; workspace.tsx:154–166 | Broad 'Space for your next idea' / 'Make your next change' copy and trailing punctuation on short labels | Page title 'Workbench'; empty heading 'Connect a repository to start'; support with the existing repository→task→evidence meaning. Remove trailing full stops from headings/buttons only, not paragraph sentences | Replaces broad slogans with context | P2 / Low |
| W03 | History; workspace.tsx:650–680 | Long failure prose is placed inside a wide status pill and repeated in the description | Visible compact status uses existing short outcome ('Blocked', 'Finished', 'Stopped'); retain the complete reason immediately below task or in the already available details/title. No rewriting of user task text or failure message | Separates outcome from explanation | P1 / Medium |
| W04 | Project, memory, performance; repository-guide.tsx, memory-explorer.tsx, run-performance.tsx | Provenance and interpretation caveats blend into low-priority filler | Preserve qualifiers verbatim in meaning. Present 'Static inspection', 'Model interpretation', 'Applied' and existing verified/legacy labels consistently, with the commit stamp beside them; no stronger reliability or speed claim | Protects honest product meaning | P1 / Medium |

## Pass 5 — type

| ID | Screen / files | Wrong now | Exact change | Why | Priority / risk |
|---|---|---|---|---|---|
| Y01 | All; globals.css:6; apple-workspace.css; studio-workspace.css:17 | Base declares Plex Sans, rendered font is system; headings700 and small labels mix weights550/650 | One native interface stack plus existing Plex Mono. Use400/500,600 only for rare imperative emphasis. Page32/40 desktop and28/36 mobile; section20/28; body14/22; support13/20; meta12/16; code13/20 | Gives the product a consistent, legible voice | P1 / Medium |
| Y02 | Guide, memory, history, graph; studio-workspace.css:34,53,75,77,147,326; memory-explorer.tsx | Essential paths/meta reach9–11px; titles use −.04em tracking | Minimum essential meta12px, source/log13px. Remove negative tracking from text below16px; use0 tracking for proposed32px titles. Tabular figures on durations/counts; retain exact values | Makes evidence readable without enlarging every panel equally | P1 / Medium |
| Y03 | Performance and history; run-performance.tsx; workspace.tsx history header | Tiny caps/date labels and mixed numeric emphasis | Sentence-case interface labels;12/16 mono commit/time metadata;28/32 lead measurement with500 weight. Do not alter quoted code, raw logs or user titles | Gives numbers hierarchy without inventing statistics | P2 / Low |

## Pass 6 — layout

| ID | Screen / files | Wrong now | Exact change | Why | Priority / risk |
|---|---|---|---|---|---|
| L01 | Mobile shell; apple-workspace.css:354–407 | Large static navigation/header precedes every task; no drawer exists | Keep six actions in a3×2 grid, each44px high, gap4px; brand row44px, repo choices compact44px row with internal horizontal scroll when needed;16px outer padding. Keep all existing navigation destinations and section order | Reduces wasted header space without introducing a new navigation mechanism | P1 / Medium |
| L02 | Project overview; repository-studio.tsx/repository-guide.tsx; studio-workspace.css:37 | Brief and map compete with prominent flow cards; long guide has little hierarchy | Existing command grid: `minmax(0,.9fr) minmax(0,1.1fr)` with24px gap at≥1100, single column below; map min-height280px desktop/220px mobile. Brief text max65ch, current section order preserved; existing guide disclosures remain available | Makes real source structure the content moment | P1 / Medium |
| L03 | Workbench; workspace.tsx:163–184; apple-workspace.css | Main stage tabs and right progress rail both have similar emphasis; active panel competes with composer | Keep main evidence minmax(0,1fr) plus224px progress column at≥1200 with24px gap. Secondary rail type13/20; stage tabs44px high; below1200 keep existing stack order. Composer panel padding24/16px | One clear working area with secondary progress | P1 / Medium |
| L04 | Memory; memory-explorer.tsx | Truncated raw JSON is the default record preview | For records already containing parseable engineering fields, show the existing responsibility field as prose, up to3 lines at14/22. Keep complete original body and provenance in the existing disclosure. Fallback to existing text for other documents | Makes stored knowledge readable while preserving raw evidence | P1 / Medium: malformed/legacy records must remain intact |
| L05 | History and comparison; workspace.tsx; globals.css:264,283 | Status text steals task width; comparison becomes very narrow on mobile | Desktop row columns: task minmax(0,1fr), status128px, metrics160px; gap16px. At≤760 retain stacked rows. Comparison uses two minmax(0,1fr) columns at≥900 and one column below, preserving A thenB section order and all content | Makes comparison possible at375px | P1 / Medium |
| L06 | Performance; run-performance.tsx | Eight equally weighted facts and dense qualification text | Keep figure order; grid4 columns desktop/2 tablet/1 mobile;24px gap. First available lead value uses28/32; other values20/28. Sample qualification remains immediately after its relevant group at13/20 | Explains measurements without decorative charts | P1 / Medium |

## Pass 7 — details

D01–D04 implemented in the consolidated Documents checkout serving port 3106. See [Pass 7 report](pass-7/REPORT.md) for verification and remaining limitations.

| ID | Screen / files | Wrong now | Exact change | Why | Priority / risk |
|---|---|---|---|---|---|
| D01 | All panels/controls; four CSS files | 26 radius values, including15/17/19px, plus multiple soft shadows | Apply4px stamps,8px controls,12px panels,16px modal; use the nested-surface rule in DIRECTION. Ordinary panels have no shadow. Floating surfaces use only the documented neutral shadows | Removes arbitrary material changes between screens | P1 / Medium |
| D02 | Focus and controls; globals.css:13; workspace.css:159–161; apple-workspace.css | Focus exists, but interactive size and colour depend on several layers | Uniform2px focus ring,2px offset, contrast≥3:1. Apply to buttons, anchors, summaries, native controls and graph nodes. Preserve Radix trap, initial focus, Escape and return focus | Makes keyboard state predictable | P1 / Medium |
| D03 | Forms and modals; engine-settings.tsx, project-context.tsx, ui/dialog.tsx | Multiple credential/page save scopes use inconsistent footer groupings | Same16px action gap; destructive action separate from ordinary secondary action by24px. Label existing credential actions with their existing field context; do not merge credential saves with configuration save. Keep 24px desktop/16px mobile dialog padding | Prevents the visual system from implying the wrong save scope | P1 / Medium |
| D04 | Loading/error/empty; workspace.tsx; project-insights.tsx | Sparse state layouts and tiny recovery/context labels | Use an existing-state container max-width480px,16px icon/text gap, title16/24, explanation14/22, action44px high; keep existing retry/connection behavior. Initial loading stays subdued; error retains an explicit text label | Clarifies feedback without inventing progress | P2 / Low |

## Pass 8 — visuals

V01–V02 implemented in the consolidated project serving port 3106. See [Pass 8 report](pass-8/REPORT.md) for evidence, checks and limitations.

| ID | Screen / files | Wrong now | Exact change | Why | Priority / risk |
|---|---|---|---|---|---|
| V01 | Source map; repository-atlas.tsx; studio-workspace.css atlas rules | Small tinted nodes spread multiple hues across the graph | Neutral surface for all nodes; selected node/path uses accent; inspected/unresolved states retain meaningful text. Node labels12px mono, min44px interactive height; edges1px neutral, selected2px accent. Keep limited/sample captions | Gives the product one distinctive, truthful visual | P2 / Medium |
| V02 | Check and candidate evidence; workspace.tsx; run-performance.tsx | Verification detail is spread between badges and panels with competing colour | Reuse current SHA/status/counts as a compact receipt:12px mono stamp,14px outcome,8px internal gap,16px block padding. Verified state alone uses success pair. Keep all existing evidence sections and actions | Makes the artifact being judged identifiable | P2 / Medium |

## Pass 9 — motion

| ID | Screen / files | Wrong now | Exact change | Why | Priority / risk |
|---|---|---|---|---|---|
| M01 | Shared surfaces/dialogs; apple-workspace.css:54–60,339–340 | Sidebar blur adds no useful moving-content hierarchy; modal keyframe animates blur | Opaque structural rail. Modal opacity plus transform only,180ms,4px maximum travel; enter/exit same path. Keep the existing reduced-transparency fallback; no added blur layers | Makes hierarchy clear without visual haze | P2 / Medium |
| M02 | Navigation, tabs, buttons; workspace.tsx nav motion; all CSS transition rules | Motion rules have17 distinct expressions; existing no-bounce nav is useful |120ms colour/surface feedback, immediate :active feedback;180ms anchored disclosure. Keep critically damped existing navigation selection and reduced-motion override; no input lock during transitions. No new hover lifts, loops or chart animation | Retains responsive feedback and removes timing drift | P2 / Medium |

## Do not change

See the final preservation list in DIRECTION.md. In particular: do not rewrite saved tasks/diffs to remove words such as glassmorphism; do not turn model interpretation into verified fact; do not change legacy statuses, test outcomes, API routes, budgets, credentials, privacy scopes or automatic merge behavior. Keep existing working focus semantics, provenance, actual performance figures and reduced-motion accommodations.

## Phase-5 execution and exit checks

After APPROVED, implement one pass at a time, recapture affected states at all four widths in both themes, compare original screenshots, and append decisions to LOG.md. Run the configured typecheck/tests/build; the baseline has no lint command, so identify an agreed applicable lint invocation or report it unavailable. Do not invent a passing lint result. Check contrast against actual backgrounds,44px hit areas,375px overflow, all six views and modal keyboard behavior. At most three repair cycles per batch; record unresolved failures before proceeding. Commit each pass with only its intended source changes, preserving concurrent backend work.

Unslop method credit: Damir Sokolovsky ([@heydamir](https://x.com/heydamir)), CC BY 4.0. Apple Design principles applied to feedback, spatial consistency, typography, accessibility and restrained material hierarchy.
