# patchrecall/src/components/ui/button.tsx

## Purpose
Reusable UI Button component adhering to the shadcn/ui pattern, powered by Radix UI `Slot`, `class-variance-authority` (cva), and Tailwind/CSS custom classes.

## Exports / Public API
- `function Button({ className, variant, size, asChild, ...props }: React.ComponentProps<"button"> & VariantProps<typeof buttonVariants> & { asChild?: boolean }): JSX.Element`:
  - Variant options: `"default" | "secondary" | "ghost" | "danger"`.
  - Size options: `"default" | "small" | "icon"`.
  - Supports polymorphic rendering via `asChild`.

## Key Logic
- Defines `buttonVariants` via `cva("button", ...)`.
- Renders Radix `Slot` if `asChild` is true, otherwise standard HTML `<button>`.
- Merges generated classes with custom `className` using `cn()`.

## Inputs, Outputs, Side Effects
- Inputs: Button HTML attributes, variant, size, children.
- Outputs: JSX button/slot element.
- Side effects: None.

## Dependencies on Other Project Files
- Imports: `cn` from `@/lib/utils`.
- Depended on by: `patchrecall/src/components/workspace.tsx`.

## Invariants / Assumptions
- Requires global CSS `.button`, `.button-primary`, etc., defined in `globals.css`.

## Smells, Bugs, Dead Code, Security Concerns
- None.

## Tests Covering It
- UI interaction tests and Next.js build.
