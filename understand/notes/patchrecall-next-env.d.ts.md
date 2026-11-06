# patchrecall/next-env.d.ts

## Purpose
Next.js ambient TypeScript declaration file generated automatically to configure compiler type references for Next.js and its image imports.

## Exports / Public API
- No runtime exports or TypeScript symbols are exported (ambient declaration file).
- Imports ambient type declarations:
  - `/// <reference types="next" />`
  - `/// <reference types="next/image-types/global" />`
  - `./.next/types/routes.d.ts`
  - `./.next/types/root-params.d.ts`

## Key Logic
- Auto-generated declaration by Next.js compiler during build and dev lifecycle.
- Injects type safety for Next.js App Router route types and root params.

## Inputs, Outputs, Side Effects
- Inputs: Generated during `next build` or `next dev`.
- Outputs: Ambient TypeScript types available across `patchrecall`.
- Side effects: None.

## Dependencies on Other Project Files
- Points to Next.js artifacts inside `.next/`.
- Depended on by: `patchrecall/tsconfig.json` include list.

## Invariants / Assumptions
- File is managed by Next.js tooling and should not be edited manually.

## Smells, Bugs, Dead Code, Security Concerns
- When alternating between dev mode and production build, Next.js may rewrite route references between `.next/dev/types/...` and `.next/types/...`, causing benign uncommitted git modifications.

## Tests Covering It
- None directly; covered implicitly by `npm run typecheck` (`tsc --noEmit`) and `npm run build` (`next build`).
