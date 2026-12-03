# Set up the GitHub App and test repository

Time: about 15 minutes. Cost: ₹0. You keep the private key; Claude needs only IDs and the key's file path.

1. **Create a throwaway test repository** on your GitHub account, for example `automatecli-sandbox`. Make it **public** for now; private repositories need a separate qualification step. Add a README so `main` exists, and optionally a `CONTRIBUTING.md`.
2. **Create the App.** GitHub → Settings → Developer settings → GitHub Apps → New GitHub App.
   - Name: `AutomateCLI (dhruv test)` or any unique name. Homepage URL: `https://automatecli.dhruvsaroha.space`.
   - Webhook: untick **Active** for now. It is switched on after the tunnel is set up.
   - Repository permissions: **Contents: Read and write**, **Pull requests: Read and write**. Metadata becomes Read-only automatically. Leave everything else at No access. Do not grant Workflows, so AutomateCLI can never change CI files.
   - Where can this App be installed: **Only on this account**.
3. **Generate the private key.** On the App's page, Private keys → Generate a private key. Move the downloaded `.pem` file to a folder **outside** the project, for example `C:\Users\dsaro\.automatecli\github-app.pem`. Never paste it into chat or commit it.
4. **Install the App** (Install App in the left menu) on your account with **Only select repositories** and pick the test repository only.
5. **Send Claude:** the App ID (a number on the App's General page), the installation ID (the number at the end of the installation's settings URL, `.../installations/<id>`), the repository's full name, and the private key's file path.

Claude then sets `HOSTED_PUBLICATION_LIVE=1` with the App ID, key path, repository list (installation ID, numeric repository ID and the one branch AutomateCLI may push) and a private publisher store directory, binds the repository to a project with `node .hosted-build/publisher.mjs register --workspace <id> --project <id> --repository <id>`, starts the worker with `node .hosted-build/publisher.mjs run`, and qualifies permission checks, an exact-commit push, draft PR creation and update, and permission removal against the live repository. External fork contributions stay unqualified until a separate test.
