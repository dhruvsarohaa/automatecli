# patchrecall/src/app/globals.css

## Purpose
Global stylesheet defining the visual design system, custom CSS properties, Tailwind imports, typography (IBM Plex Sans / IBM Plex Mono), component layouts (App Shell, Workbench, Run Panel, Modals), and responsive breakpoints for the PatchRecall / AutomateCLI frontend.

## Exports / Public API
- Global CSS stylesheet imported in `src/app/layout.tsx`.
- CSS custom properties (`--paper`, `--panel`, `--ink`, `--muted`, `--line`, `--soft`, `--accent: #206451`, `--accent-dark: #164a3c`, `--rail: #202c27`, `--danger: #9c3e35`, `--radius: 9px`).

## Key Logic
1. **Design Tokens & Theme Variables**:
   - Palette tailored for high-contrast, distraction-free technical workflows (moss green accents, soft neutral paper backgrounds, dark rail sidebar).
2. **Typography Rules**:
   - Primary: `"IBM Plex Sans", sans-serif`.
   - Monospace: `"IBM Plex Mono", monospace` for commit hashes, code blocks, diffs, branch tags, and logs.
3. **Component Stylings**:
   - App Shell: 2-column grid (`224px minmax(0, 1fr)`) with sticky sidebar.
   - Status indicators: Color-coded pills for `running`, `awaiting_memory`, `awaiting_fix`, `blocked`, `failed`, `cancelled`, and `completed`.
   - Evidence tabs & Diff viewer: Monospace split/unified diffs with green additions and red deletions.
   - Diagnostic observations: Linked file/line annotations and comparison tables.
   - Modals: Centered backdrop-filtered dialog overlays.
4. **Responsive Layouts**:
   - Breakpoints at 1600px, 1200px, 1030px, and 760px (collapses sidebar to top/bottom navigation bar for mobile/compact views).
   - Accessibility: Respects `prefers-reduced-motion: reduce` by disabling transitions and animations.

## Inputs, Outputs, Side Effects
- Inputs: PostCSS and Tailwind compiler.
- Outputs: Compiled CSS bundle served to browser.
- Side effects: Sets global DOM styles.

## Dependencies on Other Project Files
- Imported by: `patchrecall/src/app/layout.tsx`.

## Invariants / Assumptions
- Must remain compatible with Tailwind CSS v4 (`@import "tailwindcss"`).

## Smells, Bugs, Dead Code, Security Concerns
- None identified.

## Tests Covering It
- Visual review artifacts in `.impeccable/review/` and Playwright tests.
