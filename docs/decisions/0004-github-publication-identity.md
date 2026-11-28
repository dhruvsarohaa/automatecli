# ADR 0004: Customer GitHub identity and external-fork publication

Date: 2026-11-16. Updated: 2026-11-17. Revision: 3. Status: authorized local publication retained; hosted publication foundation uses injected local fixtures; live App/external-fork spike deferred and unqualified.

**Owner:** Codex implements the GitProvider and spike; maintainer/user authorizes the test identities/repositories and approves requested permissions.

**Default now:** preserve guarded local Git/apply/publication using the customer's existing explicitly authorized identity and existing network access. No new App/account is provisioned and no real PR is sent by this record. Approval, policy and exact-candidate checks remain required; patch export is available when authorization is absent.

**Package 3.4 foundation:** separate PostgreSQL installation/repository grants, current permission refresh, signed raw-body webhook deduplication, exact previews and authenticated P2 approvals feed a trusted publisher. Its locally exercised Git transport accepts operator-owned bare repositories and the exact verified commit/tree; it checks expected-head CAS and fast-forward ancestry, suppresses hooks/helpers and retains uncertain effects for reconciliation. Candidate Git objects are explicitly registered local objects. Diff/evidence artifacts alone cannot reconstruct a verified commit, and networked runner bundle delivery remains a later contract.

No live GitHub authentication or publication adapter is enabled. API callers cannot supply repository URLs, tokens, local paths, approval records or reconciliation observations. The fixture authorization provider can exercise private/fork permission refusal, but the trusted local publisher refuses third-party forks and differing upstream/head repositories. These decisions preserve the US$0 cap and avoid assuming installation access grants universal external-fork authority. Actual private repository, author identity and unrelated-upstream delivery remain release qualification gates.

**Deferred hosted approach:** use App installation grants plus an explicitly authorized App user token for external-fork identity actions only after feasibility and a funded hosted stage. Store scoped secret references, refresh/revoke safely and demonstrate minimum permissions. Never infer universal public-repository access from an installation token.

Installation access is constrained by its repository grants. App user tokens are constrained by the intersection of the user and App permissions. Current fork documentation lists Contents read and Repository creation write; PR creation also requires access to the head/source branch. Exact token behavior for our external-fork flow must be tested. Pin the documented REST API version during implementation. [Installation access](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/authenticating-as-a-github-app-installation), [user tokens](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app), [fork operation](https://docs.github.com/en/rest/repos/forks), [PR operation](https://docs.github.com/en/rest/pulls/pulls).

**Deferred time-boxed spike:** one engineering day, once a later hosted stage is feasible and the maintainer authorizes two existing test accounts/owned disposable repositories. Account A owns upstream without an App installation there; B grants only contribution repositories. Do not use a stranger's repository or send an unsolicited PR. This spike is not current zero-spend local implementation work.

1. Record exact App permissions, token type, repository selection and API version. Verify installation-only refusal for unsupported grants.
2. With B's explicitly authorized user token, create/locate the fork, wait for readiness, prepare the exact final commit, push a new branch and open one draft PR to A's upstream. Capture redacted API responses and repository identity.
3. Interrupt after fork creation, push and PR creation; reconcile retry against remote branch and PR state. Confirm one intended commit/PR, no force push and no duplicate after local-state rollback.
4. Revoke user authorization and installation, move the remote branch, close/reopen the PR and reduce permissions. Confirm clear refusals or reconciliation and stale approval invalidation.
5. Verify policy refusal, DCO/CLA handling, secrets redaction and the customer's visible identity. Inventory test resources for later authorized cleanup.

No live GitHub mutation was performed here. The existing disposable-remote tests establish deterministic publication behavior; they do not qualify real App scopes, GitHub eventual consistency or unrelated-upstream permissions.

**Fallback:** if App user tokens cannot support the required flow with acceptable scope, support customer-managed fork creation and explicit installation/grant on that fork, or export a patch for manual publication. Refuse unsupported external publication; do not silently escalate to broad personal access tokens or a platform-owned identity. A broader OAuth alternative needs a new reviewed decision and actual scope/merchant privacy facts.

**Qualification gates:** both owned-repository and unrelated-upstream scenarios pass with redacted permission evidence; recovery converges under injected failures; revocation and tenant isolation pass; maintainer accepts requested scopes. Until then, external-fork SaaS publication remains unsupported.
