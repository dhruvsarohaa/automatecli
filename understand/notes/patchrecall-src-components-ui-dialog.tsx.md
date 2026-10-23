# patchrecall/src/components/ui/dialog.tsx

## Purpose
Accessible modal dialog component built on Radix UI (`@radix-ui/react-dialog`) and Phosphor Icons, managing focus trapping, portal rendering, backdrop overlays, and screen reader announcements.

## Exports / Public API
- `function Modal({ open, onOpenChange, title, description, children }: { open: boolean; onOpenChange: (open: boolean) => void; title: string; description: string; children: ReactNode }): JSX.Element`:
  - Controlled modal dialog wrapper.

## Key Logic
- Uses Radix `Dialog.Portal` to escape DOM stacking contexts.
- Renders backdrop overlay `.modal-overlay` and centered dialog content `.modal-content`.
- Emits accessible `Dialog.Title` and `Dialog.Description` elements.
- Includes accessible close button with Phosphor `X` icon.

## Inputs, Outputs, Side Effects
- Inputs: Props (`open`, `onOpenChange`, `title`, `description`, `children`).
- Outputs: Radix dialog portal markup.
- Side effects: Manages focus trap and body scroll lock when open.

## Dependencies on Other Project Files
- Imports: `@radix-ui/react-dialog`, `@phosphor-icons/react`.
- Depended on by: `patchrecall/src/components/workspace.tsx`.

## Invariants / Assumptions
- Requires `"use client"` directive for client-side event listeners and portal attachment.

## Smells, Bugs, Dead Code, Security Concerns
- None.

## Tests Covering It
- Next.js build and browser UI interaction.
