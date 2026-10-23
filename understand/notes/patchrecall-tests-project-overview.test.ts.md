# Project Overview Unit Tests (`patchrecall/tests/project-overview.test.ts`)

## Purpose
Unit and integration test suite verifying README badge scrubbing, project orientation building, and HTTP API endpoint `GET /api/projects/:id/overview`.

## Test Cases
- `cleanReadmeExcerpt strips markdown badges, images, and raw HTML while preserving readable prose`
- `cleanReadmeExcerpt handles null, empty, or undefined input safely`
- `buildProjectOverview builds full overview with README, detected repo facts, and accepted conventions`
- `Api exposes GET /api/projects/:id/overview endpoint`

## Dependencies
- Imports `buildProjectOverview`, `cleanReadmeExcerpt` from `../server/project-overview`.
- Imports `Store` from `../server/store`, `Api` from `../server/api`.
