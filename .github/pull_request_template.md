## What and why

<!-- What does this change, and why? Link the issue it closes, if any. -->

## How it was checked

<!-- Be specific about what you ran and what you did not. -->

- [ ] `npm test` passes in `patchrecall/`
- [ ] `npm run typecheck` is clean
- [ ] `npm run build` succeeds
- [ ] New behaviour has a test, and a bug fix has a test that fails without it

## Honesty check

- [ ] No number, result or capability is described that was not measured or exercised. Anything that needs a real run is a clearly marked placeholder.
- [ ] No secrets, `.env` files, data directories or private source are included.
- [ ] If this touches an evaluation protocol, it was committed before any run it governs, and the change and its reason are visible in the commit message.
- [ ] If this adds or changes an engine, it uses a minimal environment and, for a review engine, still requires the reviewed SHA to match the candidate.

## Notes for the reviewer

<!-- Anything not verified, risks, follow-ups. -->
