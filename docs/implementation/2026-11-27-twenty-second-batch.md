# Scoped draft feedback and follow-up staging

Package 4.4 now has a hosted feedback route for a completed publication. It checks workspace writer access, the repository grant and the current open draft before reading a complete feedback snapshot. It rechecks the grant and draft before responding. A change to the observed head, incomplete provider rows or revocation during the read prevents delivery. The publication ledger retains no comment body.

The runner can list feedback and stage a repair using selected current comments. It previews the local task, asks for the full draft head SHA and verifies that the configured Git checkout is at that commit. Only current comments within the approved source paths can become part of the selected task. The local staged record binds the publication, repository grant, head and selected comment IDs to the opaque task reference. [Runner commands](../../patchrecall/server/hosted/runner.md#stage-a-follow-up-from-draft-feedback)

A native PostgreSQL and HTTPS fixture used a paired runner, owner approval and real Git. It opened a simulated draft, read the scoped comments, verified a follow-up based on the observed draft head and updated the same draft once. The suite rejected wrong-head, wrong-draft, incomplete, unauthorized and mid-read revoked feedback requests. It showed that comments attached to the old head become outdated after the update. The fixture uses synthetic verification records. No live GitHub calls or paid services were used.

## Verification

- All 15 PostgreSQL publication tests passed, including the exact-head feedback and update fixture.
- All 23 hosted authorization and existing contribution follow-up cases passed. Typecheck and the hosted build passed.
- All 16 installed Windows runner cases passed. The fixture read scoped feedback and staged the selected comment from a real checkout of the confirmed draft. It refused a checkout at the old head and a resolved comment. The staged template exposed the exact approved base and repository grant while the quoted task stayed local.

## Remaining work

The installed runner staging case and the hosted update case were exercised in separate fixtures. Hosted UI integration, live GitHub feedback, Linux execution and live non-Git evaluation remain open in package 4.4.
