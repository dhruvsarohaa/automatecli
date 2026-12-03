# Installed runner qualification on Ubuntu WSL

The installed runner passed enrollment and repair under Ubuntu 26.04.1 on WSL2 using Linux Node 26.13.0, Git 2.53.0, native PostgreSQL 18.6 and GNOME Keyring Secret Service. The checksum-verified launcher and its subprocesses connected to the test API using a verified loopback TLS certificate. The enrollment test reused the stored credential in a separate process, verified its handling after expiry and confirmed local credential removal. The downloaded Node archive matched its published SHA-256 digest. [Node release checksums](https://nodejs.org/download/release/v26.13.0/SHASUMS256.txt)

## Live repair

The Git and non-Git fixtures used `qwen2.5-coder:1.5b` with a confirmed 8,192-token context. Ollama 0.40.16 ran on the same Windows machine and the Linux test reached it through a loopback bridge. Both fixtures started from a failing check. Each applied the same SHA that passed the local check and completed model review.

| Fixture | Candidate and review SHA | Observed outcome |
| --- | --- | --- |
| Ubuntu WSL Git | `ccd028d2ecfc53a4767416198efb6b2e3f3887b4` | Shared five explicitly approved artifacts. Applied to a new local branch and preserved the original checkout. |
| Ubuntu WSL non-Git folder | `c5dec421914ba27aef572d694fd452df7ef5e405` | Kept evidence local. Apply stopped when the target file had changed, preserved the newer edit and succeeded after the staged fixture content was restored. |
| Windows non-Git folder | `3147e3fb5104893e146104341a89f15324f796f5` | Exercised the same metadata-only mode, conflict protection and explicitly approved apply with native Windows Ollama. |

## Verification

- Ubuntu WSL passed all 16 cases in the deterministic runner integration suite, including active and idle upgrades, corrupt-release handling, rollback, consent before uninstall, upload resume and model contention. The folder fixture exercised process termination after one file was written and selective recovery in the presence of a newer local edit.
- Both live Ubuntu WSL modes and the live Windows folder mode each passed all 13 cases in their runner integration suites. Windows also passed all 16 deterministic cases. Typecheck passed. The suites count nested tests and their parents.
- The full hosted integration suite passed all 158 cases on Ubuntu WSL with native PostgreSQL and Secret Service enabled.
- The full Windows standalone run passed 897 of 908 cases while other qualification work was running. Seven recovery fixtures and three model-review workflows timed out. One publication fixture failed to remove a temporary Git directory. Running the three affected files serially passed all 48 cases, including the 11 failures. The full Windows suite has yet to pass in a single run for this batch.
- The first Linux enrollment attempt failed because the harness reused an existing disposable keyring with a different password. A fresh keyring home and private D-Bus session per run resolved the fixture error.

The runner qualification used existing hardware and local model files at the ₹0 operating cap. The Linux environment was WSL2 with a private test keyring. General Linux distribution and native Linux model-hosting qualification, live GitHub publication, hosted UI and broader model and repository coverage remain open. [Runner qualification commands](../../patchrecall/server/hosted/runner.md#exercise-the-installed-runner-with-live-inference)

## Compiled hosted artifact delivery

The compiled service now enables authorized download when the operator configures the restricted artifact login and private byte store for approved-source runner transfers. The existing short-lived grants remain bound to the requesting account and current workspace membership. A compiled-production test on both Windows and Ubuntu WSL used production dependencies, native PostgreSQL, a private byte directory and a loopback TLS proxy. It confirmed exact download bytes, no-store attachment headers, refusal across workspaces or accounts and rejection when a consumed grant was reused. It also exercised the readiness response after database shutdown and expired-lease maintenance. [Hosted service configuration](../../patchrecall/server/hosted/README.md#customer-runner-transport)

## Hosted container smoke test

Docker Desktop built `Containerfile.hosted` for `linux/amd64` with Node 24.22.3 pinned to `node@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530`. The runtime image digest was `sha256:ead79f9c372d36de59597367958125b75185acd6789766a634c97b957efc11ec`. It used PostgreSQL 18.6 from `postgres@sha256:f1ea2a1a4fb7b68d4836be1fdcb8a6466a89b072158bf9d97663600538c294c5` on an internal Docker network with no published ports. [Official Node image](https://hub.docker.com/_/node/), [Official PostgreSQL image](https://hub.docker.com/_/postgres)

The migration applied through version 10 and an immediate replay reported no new migration. Maintenance completed with its restricted login. The API ran as UID 1000 with a separate application login. Liveness and readiness returned HTTP 200 with PostgreSQL running. After stopping PostgreSQL, liveness stayed 200 and readiness returned 503. The fixture containers, network and image tags were removed. External ingress, managed recovery and isolation for untrusted customer code remain open.
