# Project Overview Generator (`patchrecall/server/project-overview.ts`)

## Purpose
Builds comprehensive repository orientation profiles for developers, extracting sanitized README excerpts, detecting toolchain scripts, summarizing accepted conventions, and generating suggested questions.

## Exports / Public API
- `interface ProjectOverview`: Data contract containing `projectId`, `projectName`, `commitSha`, `readme`, `detected`, `acceptedConventions`, `suggestedQuestions`.
- `function cleanReadmeExcerpt(text: string, maxLength = 900): string`:
  - Strips markdown badges, raw HTML tags, image tags, and collapses empty whitespace.
- `async function buildProjectOverview(project: Project, runs?: Run[], fileReader?: Function): Promise<ProjectOverview>`:
  - Resolves HEAD commit SHA via `git rev-parse HEAD`.
  - Searches for `README.md`, `README`, `readme.md`, `Readme.md`, `README.txt`.
  - Extracts scripts from `package.json` if available.
  - Formats test and setup command descriptions.
  - Collects accepted conventions from project runs with `memoryNote`.
  - Supplies suggested onboarding questions.

## Inputs, Outputs, & Side Effects
- Reads filesystem files asynchronously; executes `git rev-parse HEAD`.
- Returns structured `ProjectOverview` JSON.

## Dependencies & Dependents
- Imports `git` from `./process`, types from `./types`.
- Consumed by `patchrecall/server/api.ts` on route `GET /api/projects/:id/overview`.
- Tested by `patchrecall/tests/project-overview.test.ts`.

## Test Coverage
- Fully covered by `patchrecall/tests/project-overview.test.ts`.
