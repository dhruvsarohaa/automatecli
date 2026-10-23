# Next.js Configuration (`patchrecall/next.config.ts`)

## Purpose
Configures Next.js 16 compiler options, disables advertising headers, sets dev indicators off, and configures Turbopack root.

## Exports
- `default config: NextConfig`:
  - `poweredByHeader: false` (security hardening: hides `X-Powered-By: Next.js`)
  - `devIndicators: false`
  - `turbopack: { root: process.cwd() }`

## Test Coverage
- Exercised by `npm run build` and `npm run dev`.
