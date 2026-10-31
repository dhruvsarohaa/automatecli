---
name: AutomateCLI
description: An engineering inspection desk for coding tasks and their evidence.
colors:
  accent: "#206451"
  accent-dark: "#164a3c"
  paper: "#f7f8f5"
  panel: "#fff"
  ink: "#242c29"
  muted: "#65716a"
  line: "#dfe4de"
  soft: "#edf1eb"
  rail: "#202c27"
  rail-muted: "#afbbb2"
  danger: "#9c3e35"
typography:
  headline:
    fontFamily: '"IBM Plex Sans", sans-serif'
    fontSize: "34px"
    fontWeight: 500
    lineHeight: 1.25
    letterSpacing: "-1px"
  title:
    fontFamily: '"IBM Plex Sans", sans-serif'
    fontSize: "19px"
    fontWeight: 500
    letterSpacing: "-0.3px"
  body:
    fontFamily: '"IBM Plex Sans", sans-serif'
    fontSize: "14px"
    fontWeight: 400
  label:
    fontFamily: '"IBM Plex Sans", sans-serif'
    fontSize: "13px"
    fontWeight: 500
    lineHeight: "20px"
  mono:
    fontFamily: '"IBM Plex Mono", monospace'
    fontSize: "12px"
    fontWeight: 400
    lineHeight: 1.8
rounded:
  status: "4px"
  icon: "5px"
  control: "6px"
  search: "8px"
  surface: "9px"
  dialog: "12px"
spacing:
  space-8: "8px"
  space-12: "12px"
  space-16: "16px"
  space-20: "20px"
  space-24: "24px"
  space-32: "32px"
components:
  button-primary:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.panel}"
    typography: "{typography.label}"
    rounded: "{rounded.control}"
    padding: "10px 16px"
  button-primary-hover:
    backgroundColor: "{colors.accent-dark}"
  button-secondary:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.ink}"
    typography: "{typography.label}"
    rounded: "{rounded.control}"
    padding: "10px 16px"
  button-secondary-hover:
    backgroundColor: "{colors.soft}"
  button-ghost:
    backgroundColor: "transparent"
    textColor: "{colors.muted}"
    typography: "{typography.label}"
    rounded: "{rounded.control}"
    padding: "10px 16px"
  button-ghost-hover:
    backgroundColor: "{colors.soft}"
    textColor: "{colors.ink}"
  button-danger:
    backgroundColor: "{colors.danger}"
    textColor: "{colors.panel}"
    typography: "{typography.label}"
    rounded: "{rounded.control}"
    padding: "10px 16px"
  input:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    padding: "9px 12px"
    height: "42px"
    width: "100%"
  nav-item:
    backgroundColor: "transparent"
    textColor: "#c4d0c6"
    rounded: "{rounded.control}"
    padding: "11px 13px"
    width: "100%"
  status:
    backgroundColor: "{colors.soft}"
    textColor: "#5c695f"
    rounded: "{rounded.status}"
    padding: "4px 7px"
  evidence-panel:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.ink}"
    rounded: "{rounded.surface}"
  workflow-step:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    rounded: "7px"
    padding: "13px 8px 16px 1px"
    width: "100%"
  dialog:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.dialog}"
    padding: "27px"
    width: "min(620px, calc(100% - 32px))"
---

# Design System: AutomateCLI

## Phase 1: execution profile and model review

The incumbent typography, palette, flat surfaces, and evidence-stage reveal remain unchanged. The project overview now includes a compact four-part execution profile: editor/model route, reviewer/endpoint, checks runtime, and memory policy. Configure leads to the existing settings view.

Review choices are hosted, model endpoint, and explicitly skipped. Endpoint/model controls appear for model review; skip mode explains the unreviewed outcome. Memory policy distinguishes required graph recall, optional fallback, and local journal only. Setup guidance follows the selected reviewer instead of requiring Greptile universally. New controls have concise accessible names independent of hints and option text.

The Review stage shows model, endpoint, exact candidate identity, supplied files, summary, and complete/incomplete coverage. Partial or failed review never gets a clean result. The Memory stage, journal summary, and timeline distinguish local-only records from pending or synchronized graph records. Workflow engine labels reflect the run's saved configuration; fixture demonstration records remain explicitly labeled as fixtures.

## Phase 0: project connections and capability overview

The existing engineering inspection desk remains the visual authority. `project-connection.tsx` owns the focused Add project dialog; `project-readiness.tsx` owns the project overview and recent connection activity. The source choices remain GitHub URL and Local Git folder until later phases implement other inputs.

The overview uses a two-column definition list for source, inspected starting revision, toolchain, and configured validation. A wrapping monospace location follows it. Five aligned capability rows distinguish inspection, repair, review, graph recall, and publication, with readable state labels and relevant actions. Rows are flat, separated by fine rules, and preserve the existing Plex type, green action ink, paper surfaces, radii, and 11–14px supporting scale. Narrow layouts keep source facts compact and move row actions below the explanation; long paths wrap.

Check plans, preflight evidence, and setup notes use progressive details. Source-only inspection is explicitly separate from model-consuming readiness. Connection state comes from persisted operation IDs; reopening the dialog after success restores enabled source controls. Cancel, Escape, failed inspection, interrupted imports, missing checks, unknown access, and unsupported publication have explicit states. These labels report operational evidence, not successful model-backed repairs.

## Overview

**Creative North Star: "Engineering inspection desk"**

AutomateCLI uses a warm near-white work surface, charcoal navigation, teal action ink, and fine neutral rules. IBM Plex Sans keeps controls and explanations legible; IBM Plex Mono distinguishes commands, paths, source identities, and provenance. The personality comes from aligned evidence, quiet controls, and visible state.

Flat white panels organize the task and its returned evidence. Muted green guidance surfaces provide a second reading level without competing with the primary action. Phosphor vector icons support labels; no raster assets ship. AutomateCLI is the confirmed name; the incumbent type, palette, and interaction remain in place.

**Key Characteristics:**

- Left-aligned task hierarchy and compact, consistent controls.
- Flat bordered evidence panels with explicit status and provenance.
- Teal actions against warm neutral surfaces and a dark navigation rail.
- Restrained stage reveals with a dedicated reduced-motion path.
- Responsive navigation that keeps all four destinations visible on mobile.

This document records the implemented source in `src/app/globals.css`, `src/components/workspace.tsx`, `src/components/ui/button.tsx`, `src/components/ui/dialog.tsx`, and `src/app/layout.tsx`. It documents presentation and implemented interaction states; it does not establish that any external engine has completed a live run. The sidecar includes only source-derived values, with no synthesized tonal ramps.

## Colors

The palette is subdued and slightly green: ink and navigation anchor the interface, while teal marks actions and selected evidence.

### Primary

- **Action Teal** (`accent`): primary buttons, links, selected evidence tabs, active workflow steps, carets, and focus outlines.
- **Pressed Teal** (`accent-dark`): primary-button hover background.

### Neutral

- **Warm Paper** (`paper`): the page canvas, dialog surface, and resting workflow number circles.
- **Panel White** (`panel`): the task composer, evidence, history, memory, fields, and secondary buttons.
- **Charcoal Ink** (`ink`): main text and headings.
- **Quiet Sage** (`muted`): supporting copy, metadata, inactive tabs, and utility controls.
- **Fine Rule** (`line`): panel boundaries and internal dividers.
- **Soft Sage** (`soft`): secondary and ghost hover states and neutral status backgrounds.
- **Rail Charcoal** (`rail`): the persistent navigation surface.
- **Rail Sage** (`rail-muted`): secondary brand text in the rail.

### Semantic

- **Error Clay** (`danger`): destructive actions, failed phase text, and failed checks.
- Status chips add source-defined green, amber, and clay pairs for completed, blocked, running, and failed states. Their exact declarations remain in the status preview in the sidecar; they are not an invented general palette.

**The State Has a Label Rule.** Pair state color with readable status text and the relevant icon, dot, or stage number. The implemented status component always includes a text label.

## Typography

**UI and heading font:** IBM Plex Sans, with sans-serif fallback. Locally bundled weights are 400, 500, and 600; the visible hierarchy primarily uses 400 and 500.

**Source and identity font:** IBM Plex Mono, with monospace fallback, bundled at weight 400.

The pairing is practical and technical without turning the whole interface into a terminal. Use Sans for meaning and action; use Mono where character identity matters.

### Hierarchy

- **Headline:** the frontmatter `headline` role is the desktop page heading. It becomes 28px at widths up to 1200px, then 27px with -0.7px tracking at widths up to 760px.
- **Title:** the frontmatter `title` role is the base section heading. Settings use 17px; workflow headings use 13px; dialog headings use 23px, reduced to 21px on mobile.
- **Body:** the base is the frontmatter `body` role. Supporting paragraphs commonly use 12–13px with 1.6–1.8 line height. Composer text uses 14px and 1.75 line height.
- **Label:** the frontmatter `label` role describes the standard button. Compact buttons use 12px; section and form labels commonly use 12px at weight 500.
- **Mono:** the frontmatter `mono` role is the base preformatted block. Dense identity and provenance rows use 9–10px; command configuration uses 11px with 1.8 line height.

**The Identity Stays Distinct Rule.** Keep commands, Git identifiers, paths, event output, and memory provenance in Plex Mono. Preserve wrapping or scrolling behavior rather than hiding the evidence.

## Layout

The desktop shell is a two-column grid: a sticky rail (224px) and a flexible main area. The top bar is 75px high. Content is centered within a maximum width of 1600px, with horizontal gutters of 38px. The workbench pairs a flexible task column with a workflow column (282px) across a 27px gap. At widths of at least 1600px, the workflow column grows to 310px and the gap to 36px.

At widths up to 1200px, the rail becomes 202px, page gutters become 25px, and the workflow column becomes 245px. At widths up to 1030px, the workbench and settings become single-column layouts; workflow and context guidance share a two-column row. History drops its date column at this breakpoint.

At widths up to 760px, the rail becomes a compact top region, the top bar becomes 57px high, and page gutters become 20px. The four navigation items share a row, each with icon above label; repository choices scroll horizontally beneath them. Evidence and context stack. Workflow stages form two columns, with the final stage spanning the row. Forms become one column, and history rows stack task and status. Input text generally grows to 16px on mobile, with source-defined exceptions for command and memory-search fields.

The spacing entries in frontmatter are recurring observed values, not a claim that the stylesheet implements a single mathematical scale. Typical panel interiors use 20–24px; mobile evidence interiors use 15–16px horizontal padding. Long repository names, task text, paths, and source identifiers use intentional ellipsis, wrapping, or bounded scrolling according to their role.

## Elevation & Depth

The resting workspace is flat. White and tinted surfaces, fine borders, and section rules carry the hierarchy. Panels do not use decorative shadows. The task composer gains a one-pixel teal outer stroke on focus within; memory search uses a two-pixel outline. The dialog alone uses a broad shadow over a translucent dark backdrop. Exact shadow and focus declarations are carried in the sidecar.

**The Flat Desk Rule.** Keep ordinary evidence, history, memory, and setup surfaces flat. Reserve the implemented elevated treatment for modal dialogs and the focus stroke for active input groups.

## Shapes

Controls have modest corners, while panels use the shared surface radius. Status chips are small rectangles rather than pills. Workflow numbers and state dots are circular; the workflow row itself uses a gentle 7px corner. Dialogs use the largest recurring radius. Inputs and controls use one-pixel strokes, with no beveled, glass, or gradient material in the incumbent interface.

Icons come from the Phosphor vector set, usually between 15px and 23px in controls. Larger onboarding and empty-state symbols support explanatory content. No bitmap illustration or decorative photograph is part of this system.

## Components

### Buttons

Compact and explicit. The owned Button component exposes default, secondary, ghost, and danger variants, plus standard, small, and icon sizes.

- **Primary:** teal fill, white text, and the darker teal hover state.
- **Secondary:** white fill, charcoal text, and a fine neutral border; hover uses Soft Sage.
- **Ghost:** transparent with muted text; hover uses Soft Sage and main ink.
- **Danger:** clay fill and white text; the current CSS defines no separate danger hover color.
- **Interaction:** background, color, and transform transition over 150ms. Enabled buttons move down one pixel while pressed. Disabled buttons use 0.5 opacity and the unavailable cursor. Small buttons use 7px 12px padding; icon-size buttons are 36px square.
- **Focus:** the global two-pixel teal outline sits four pixels outside controls. Rail controls use a lighter outline against the dark surface.

### Inputs / Fields

White, lightly outlined fields with the control radius. Standard input and select height is in frontmatter; textareas use 12px padding, vertical resizing, and 1.65 line height. Labels sit above fields with an 8px gap, and hints use muted text. The composer removes the textarea's own border and gives its containing panel the focus treatment. Memory search likewise treats the whole search group as the focus surface.

### Navigation

The dark rail separates location from task content. Desktop items align an icon and label horizontally, with muted light text. Hover and active states use distinct lighter charcoal-green fills. Repository choices have their own selected state. Mobile navigation switches to equal-width icon-over-label items; it retains all four destinations and hides the engine count and rail footer.

### Chips

Status chips combine a small colored dot and readable text. Neutral, in-progress, awaiting-memory, awaiting-fix, blocked, failed, cancelled, and completed states have explicit CSS treatments. Phase status and review severity use compact supporting labels. Status chips communicate information rather than behaving like filter buttons.

### Cards / Containers

Task, evidence, history, memory, and engine-status containers use white surfaces, the shared surface radius, and fine borders. The task composer has a separate footer for its primary action. Evidence has a metadata header, a scrollable tab row, the selected content, optional next-step actions, a worktree path, and a disclosure for the activity log. Guidance uses a pale sage fill instead of an extra shadow.

### Workflow and evidence

New runs show seven numbered stages: prepare the worktree, diagnose the baseline before coding, recall context, repair or implement, run checks, review the patch, and retain or accept knowledge. Historical runs show only their recorded phases. Completed stages replace the number with a check; the active running stage fills its number circle with teal. Stage selection and the evidence tabs update the same selected stage. Tabs implement left and right arrow navigation and keep one selected tab in the tab order.

The keyed evidence reveal lasts 180ms with `cubic-bezier(0.16, 1, 0.3, 1)`, starting at 0.72 opacity with a five-pixel lower clip. The reduced-motion path skips that initial state and uses zero duration. Main view changes separately use a 160ms transition. CSS loading, rotation, overlay animation, and CSS transitions are disabled by the reduced-motion media query; this documentation does not claim that every JavaScript view transition is suppressed by it.

The evidence renderer preserves empty and missing states. Prepare identifies the baseline commit and points to dependency setup output in the activity log. Diagnose and Checks share a command-by-command comparison of captured baseline and candidate outcomes, with review status tied to the reviewed candidate. A passing baseline is labeled explicitly and does not imply that the candidate passed. Incomplete commands keep their captured execution errors or Not run labels; historical runs without a recorded baseline preserve candidate results without a before/after claim.

Failing command details open initially. Observed locations and messages link to their captured output, which remains keyboard-focusable in a bounded code surface. These observations may identify stack frames or dependencies; they do not establish a root cause. Returned diffs, review findings, memory sources, and activity events appear when present. Automatic outcome receipts distinguish checked candidates, diagnostic outcomes, and accepted conventions, with local retention and graph synchronization labeled separately. A selected stage never substitutes decorative content for unavailable evidence.

### Dialogs

Radix dialogs supply the modal structure. The surface is centered, width-limited, and scrolls within 88dvh. The title and description share a header with a close icon; actions align at the bottom right. Mobile padding reduces to 21px. Preserve explicit labels and descriptions when reusing the dialog.

## Do's and Don'ts

### Folder import extension

The existing Operate surface retains the Plex pairing, paper/charcoal/green palette, flat evidence panels and Radix dialog behavior. Connection now distinguishes GitHub, local Git and a folder snapshot without Git. Folder inspection presents a selected-file list, explicit exclusions and blockers, then detected checks/setup. The primary action creates a separate copy; it does not run repair. Reimport requires confirmation of the existing project identity. Small screens stack the source choices and wrap paths rather than hiding their meaning.

Imported projects expose their original folder and managed copy, source revision count and reimport action. Folder results offer a changed-files ZIP and a separate apply confirmation with destination, candidate and review status. Missing checks, unreviewed candidates, conflict paths, partial apply and original backups remain explicit. Keyboard focus, Escape dismissal and the existing reduced-motion path are preserved.

### Do:

- **Do** use the existing color variables and Plex type pairing for new workspace surfaces.
- **Do** keep source identifiers, commands, and provenance visually distinct in Mono.
- **Do** present actual state with a readable label and the appropriate supporting marker.
- **Do** reuse flat bordered panels and pale guidance surfaces for the same hierarchy.
- **Do** preserve the stage reveal's reduced-motion path and visible keyboard focus.
- **Do** stack task and evidence content at the established responsive breakpoints.

### Don't:

- **Don't** add generic gradients, emoji icons, or a default marketing-page composition.
- **Don't** give ordinary workspace panels the dialog's elevated shadow.
- **Don't** represent an unavailable engine or absent evidence as a successful result.
- **Don't** turn every label into Mono or every informational chip into an action.
- **Don't** introduce raster assets without a concrete role and recorded provenance.

## Workspace redesign — 2026-10-28

The user requested the familiar, focused interaction of ChatGPT, Claude and DeepSeek with the restraint of a finance workspace. This section supersedes the earlier workspace palette and layout. Mode: Operate.

- Visual system: charcoal navigation (#161d25), cool paper (#f8f9fb), white surfaces, emerald actions (#087f65), and slate text (#172026). IBM Plex Sans remains the interface face; IBM Plex Mono identifies code and evidence. Shared visual rules live in `src/app/workspace-theme.css`; existing component and feature styles remain owned by `globals.css`.
- The request composer leads the workbench. Project inspection, execution settings and import details sit inside an expandable Project context panel. Recorded results follow the composer. The workflow rail is concise on wide screens; evidence tabs remain available on every screen size.
- A focused composer gains a restrained emerald outline. Control or Command + Enter submits a valid request. New request clears the draft and selected evidence without changing saved history. Answer text renders headings, inline code, emphasis, links and simple lists as React elements without raw HTML.
- Below 760px, navigation becomes a drawer with a dismissible backdrop, Escape handling and contained keyboard focus. History and comparison content wraps to the available width. Inputs retain a 16px mobile text size. Reduced-motion preferences remove transitions and animation.
- Setup, memory and review retain their actual status. The current Neo4j outage is operational state, not a design success; historical synchronized receipts describe previous writes. Optional graph recall retains local evidence and reports unavailable recall.
