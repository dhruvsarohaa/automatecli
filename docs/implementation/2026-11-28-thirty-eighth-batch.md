# Hosted runtime image qualification

The container installs locked dependencies in build stages. The final image runs as UID 1000, with Node, the compiled hosted entry points and installed production dependencies. Its filesystem excludes npm, npx, Corepack and Yarn. The exposed API, migration and maintenance commands run directly through Node. [Container recipe](../../patchrecall/Containerfile.hosted)

| Image evidence | Value |
| --- | --- |
| Platform | `linux/amd64` |
| Node base manifest | `sha256:6709bf854652e2d21610e952df82ff9c0b98cc7315acdce75236bbb66bd8aa06` |
| Built image index | `sha256:b2da6312a58213380f84a9db9d54cc9df906d84786a8cbe936b052008b9349e8` |
| Runtime manifest | `sha256:ab93de19beab2eef69535a8d33c6b12d3b7e10f80f44964ab0428c36f8dafaa1` |
| Test database image | PostgreSQL 18.6, `sha256:f1ea2a1a4fb7b68d4836be1fdcb8a6466a89b072158bf9d97663600538c294c5` |

The disposable internal Docker network exposed no ports to the host. The image loaded `pg` as the non-root user and the package-manager binaries were absent. It applied schema 17, replayed the migration without changes, and ran maintenance with the restricted worker login. The API ran with a separate application login. Both probes returned HTTP 200 while PostgreSQL ran. After PostgreSQL shut down, liveness stayed 200 and readiness returned 503. The database and API containers and their test network were removed.

Docker Scout indexed 322 packages in that final image and reported 27 low, one medium and two unspecified findings. It reported zero high or critical findings. The six high-severity findings attributed to npm's bundled dependencies in the upstream base did not appear in the final runtime scan. Debian lists fixes for the two unspecified findings. Its tracker disputes the GNU tar issue reported as medium. This scan covered the hosted runtime image. The build environment and the disposable PostgreSQL image were outside the scan. [Docker Scout CVE scan](https://docs.docker.com/reference/cli/docker/scout/cves/) [Debian libzstd advisory](https://security-tracker.debian.org/tracker/CVE-2026-124851) [Debian shadow advisory](https://security-tracker.debian.org/tracker/CVE-2026-135901) [Debian GNU tar record](https://security-tracker.debian.org/tracker/CVE-2025-45582)

The work used ₹0 and kept the image local. Live ingress, the remaining dependency findings and broader release qualification remain open.
