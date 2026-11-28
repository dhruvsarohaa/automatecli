# Hosted workspace console

The Next frontend serves `/hosted`. It accepts a current operator-issued token and keeps it in memory. The workspace directory lists only active memberships for that session. Migration 011 adds the bounded directory function and its index. The application login still lacks direct access to the tenant and workspace tables. The compiled production test issued an authenticated directory request through the loopback TLS fixture. [Service configuration](../../patchrecall/server/hosted/README.md#hosted-console)

The console shows project runs and the selected run's execution directly below its row. It distinguishes model contention, model unavailability, task failure and a candidate awaiting local approval. Workspace owners can issue a one-use pairing code and read live presence or pending enrollment. The console identifies private local repairs with a short run ID. It keeps the opaque task reference out of the interface. Changing scope cancels outstanding reads and clears the previous view while the new scope loads. [Design and screen states](2026-11-27-hosted-console-design.md)

## Qualification

- All 160 hosted integration tests passed on Windows with native PostgreSQL, including the directory and migration cases and the installed runner suite. The 23 targeted HTTP and migration cases also passed separately.
- The production Next build passed. Chromium at 1280 px and 390 px exercised keyboard focus, successful project and workspace switching, a delayed request during switching, an empty project, a disabled device panel, owner pairing, viewer access, and membership and token revocation. The status fixtures used real dispatcher receipts and scoped runner authority. [Desktop capture](../../patchrecall/test-results/hosted-console/1280-workspace.png) · [Mobile capture](../../patchrecall/test-results/hosted-console/390-workspace.png)
- The compiled hosted service passed against a production-only dependency install and native PostgreSQL through local TLS.
- The standalone recovery browser suite passed at both widths, including explicit restore and resumed validation.

The console uses a local introspection provider fixture. Its browser pairing test issued the pending code through the real owner route. The installed-runner redemption path was qualified in earlier batches. Provider sign-in and signup, browser run submission, repository connections, approval, usage and data controls remain open, along with a live browser-to-runner journey. The work used the ₹0 operating cap.
