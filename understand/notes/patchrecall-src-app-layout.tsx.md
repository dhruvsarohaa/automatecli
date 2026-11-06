# patchrecall/src/app/layout.tsx

## Purpose
Root Next.js App Router layout configuring HTML document structure, language tag (`en`), IBM Plex typography imports, global styles, and application metadata.

## Exports / Public API
- `const metadata: Metadata`: Page title (`"AutomateCLI — repair, review, remember"`) and description.
- `default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>): JSX.Element`: Top-level layout component.

## Key Logic
- Imports self-hosted `@fontsource/ibm-plex-sans` (400, 500, 600) and `@fontsource/ibm-plex-mono` (400) to ensure zero third-party font tracking and offline operability.
- Renders `<html lang="en"><body>{children}</body></html>`.

## Inputs, Outputs, Side Effects
- Inputs: React `children` nodes.
- Outputs: Rendered HTML shell.
- Side effects: None.

## Dependencies on Other Project Files
- Imports: `./globals.css`, fontsource packages.
- Depended on by: Next.js routing framework.

## Invariants / Assumptions
- All pages are rendered within this RootLayout.

## Smells, Bugs, Dead Code, Security Concerns
- None.

## Tests Covering It
- `npm run build` (`next build`).
