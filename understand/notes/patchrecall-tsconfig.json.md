# TypeScript Configuration (`patchrecall/tsconfig.json`)

## Purpose
Compiler options for TypeScript 5.9 in strict mode with bundler module resolution, Next.js JSX transform, and path aliases.

## Key Options
- `target`: `ES2022`, `module`: `esnext`, `moduleResolution`: `bundler`
- `strict`: `true`, `noEmit`: `true`, `jsx`: `react-jsx`
- `paths`: `@/* -> ./src/*`
- `exclude`: `node_modules`, `.engines`, `.patchrecall`
