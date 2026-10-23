# patchrecall/src/lib/utils.ts

## Purpose
Provides helper utility `cn` merging conditional class names using `clsx` and resolving Tailwind CSS utility conflicts using `tailwind-merge`.

## Exports / Public API
- `function cn(...inputs: ClassValue[]): string`:
  - Combines class name values, objects, or arrays and applies Tailwind merge logic.

## Key Logic
- Direct composition: `twMerge(clsx(inputs))`.

## Inputs, Outputs, Side Effects
- Inputs: Variadic `ClassValue` arguments.
- Outputs: Merged CSS class string.
- Side effects: None.

## Dependencies on Other Project Files
- Imports: `clsx`, `tailwind-merge`.
- Depended on by: `patchrecall/src/components/ui/button.tsx`, `patchrecall/src/components/workspace.tsx`.

## Invariants / Assumptions
- Pure styling utility.

## Smells, Bugs, Dead Code, Security Concerns
- None.

## Tests Covering It
- `npm run build` (`next build`), component rendering.
