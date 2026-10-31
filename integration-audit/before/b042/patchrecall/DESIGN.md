---
name: AutomateCLI
description: A repository command center with source topology, reading coverage, implementation evidence and persistent context. The light workspace pairs graphite navigation with solid evidence surfaces; dark and system modes are optional user preferences. Theme-dependent tokens live in studio-workspace.css.
colors:
  accent: "#8bb7ff"
  accent-dark: "#b4d1ff"
  action: "#446bdb"
  action-hover: "#527deb"
  paper: "#0f1520"
  panel: "#171f2d"
  ink: "#e7eefb"
  muted: "#a2b0c6"
  line: "#2b374c"
  soft: "#202c40"
  rail: "#0b101a"
  rail-muted: "#9eacc4"
  danger: "#f3a1ab"
typography:
  headline:
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
    fontSize: "clamp(29px, 2.6vw, 36px)"
    fontWeight: 650
    lineHeight: 1.16
    letterSpacing: "-0.035em"
  title:
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
    fontSize: "19px"
    fontWeight: 500
    letterSpacing: "-0.3px"
  body:
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
    fontSize: "14px"
    fontWeight: 400
  label:
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
    fontSize: "13px"
    fontWeight: 500
    lineHeight: "20px"
  mono:
    fontFamily: '"IBM Plex Mono", monospace'
    fontSize: "12px"
    fontWeight: 400
    lineHeight: 1.8
rounded:
  status: "7px"
  icon: "9px"
  control: "10px"
  search: "10px"
  surface: "16px"
  dialog: "19px"
spacing:
  space-8: "8px"
  space-12: "12px"
  space-16: "16px"
  space-20: "20px"
  space-24: "24px"
  space-32: "32px"
components:
  button-primary:
    backgroundColor: "{colors.action}"
    textColor: "#ffffff"
    typography: "{typography.label}"
    rounded: "{rounded.control}"
    padding: "10px 16px"
  button-primary-hover:
    backgroundColor: "{colors.action-hover}"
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


## Workspace refinement — 28 October 2026

The current presentation layer is `src/app/workspace.css`, loaded after `globals.css`. This section supersedes the older layout, spacing and visibility descriptions above while retaining the Plex/teal identity. The route strategy is recorded in `.impeccable/surfaces/workspace-focus.md`.

- Navigation: 218px desktop rail (195px at compact desktop), 65px top bar; four visible destinations on mobile. The content gutter is 42px on desktop, 28px at compact widths and 20px on mobile.
- Typography: fluid 29–38px page titles, 18px connection headings, 14px body text, 12–13px supporting text. Ten/eleven-pixel text is reserved for compact metadata.
- Surfaces: flat white with fine borders, 14px panel radius and 8px control radius. No decorative shadows or gradients. The composer focus changes its border without a halo.
- Workbench: project connection leads the empty state. With a candidate, new-task composition collapses. Project setup is a disclosure, automatically opening when attention is needed. The seven phases remain available with short labels.
- History: run rows lead; the activity summary is collapsed. Memory leads with recall and useful notes; scope, project context and synchronization detail are secondary.
- Engines: separate API, local-model and consumer-account connection modes. Review, memory, advanced commands and attribution are disclosures. Credential values never appear in returned state.
- Motion: connection mode changes use a 200ms clipped reveal; page changes use 180ms. Both respect reduced motion. Mobile save controls stay in flow instead of covering form content.

The design detector reported advisory palette/type documentation differences against the older system; this section and the sidecar workspace refinement record the intentional changes. No second detector pass was run. Browser content fixtures are review evidence only, not claimed live integration results.

## Project intelligence refinement · 2026-10-28

The Workbench adds an Overview / Issues / Tests switcher with a shared flat evidence surface. Overview shows a committed-source description and a compact fact strip; source structure and commands remain disclosed. Issues use difficulty and source filters with an explicit reason for every estimate. Selecting work fills the existing task composer. Tests show saved command results by attempt and commit with expandable output. Memory uses a prominent local search field, category selector, paginated evidence rows and provenance disclosures. Storage synchronization remains secondary. The Plex, warm paper, charcoal and green identity is unchanged.

## Repository reading refinement

Repository architecture uses compact native disclosure rows with file counts. Responsibilities and paths expand in place. The overview has one purpose statement, a commit-scoped snapshot and supporting evidence disclosures; it avoids a second description of the same project. The existing Plex typography, paper surfaces, green actions and charcoal rail remain authoritative.
