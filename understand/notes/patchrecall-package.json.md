# AutomateCLI NPM Manifest (`patchrecall/package.json`)

## Purpose
Root project manifest defining package metadata (`"name": "automatecli"`, `"version": "0.1.0"`), execution scripts, dependencies, and devDependencies.

## Scripts
- `dev`: `"tsx server/index.ts"`
- `build`: `"next build"`
- `start`: `"tsx server/index.ts --production"`
- `typecheck`: `"tsc --noEmit"`
- `test`: `"tsx --test tests/*.test.ts"`
- `setup:engines`: `"node scripts/setup-engines.mjs"`

## Key Dependencies
- `next` 16.4.2, `react` 19.3.1, `motion` 14.3.0, `@radix-ui/react-dialog` 1.1.15, `zod` 4.1.12, `tailwindcss` 4.1.14, `typescript` 5.9.3, `tsx` 4.20.6.
