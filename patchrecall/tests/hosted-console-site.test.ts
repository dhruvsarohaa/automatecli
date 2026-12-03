import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ConsoleSite } from "../server/hosted/console-site";

async function site(t: { after(fn: () => unknown): void }, manifest = { script: "app-ABCDEFGH.js", styles: ["fonts-ABCDEFGH.css", "app-0123456789AB.css"] }) {
  const directory = await mkdtemp(path.join(await realpath(tmpdir()), "automatecli-console-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await mkdir(path.join(directory, "assets"));
  for (const [name, text] of [["app-ABCDEFGH.js", "console.log(1)"], ["fonts-ABCDEFGH.css", "a{}"], ["app-0123456789AB.css", "b{}"], ["plex-latin-400-ZZZZZZZZ.woff2", "font"], ["notes.txt", "private"]]) {
    await writeFile(path.join(directory, "assets", name), text);
  }
  await writeFile(path.join(directory, "manifest.json"), JSON.stringify(manifest));
  await writeFile(path.join(directory, "secret.json"), "{}");
  return directory;
}
async function serve(t: { after(fn: () => unknown): void }, console: ConsoleSite) {
  const server = createServer((req, res) => { if (!console.handle(req, res)) res.writeHead(418).end(); });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}

test("the console shell, configuration and hashed assets are served with a strict policy", async t => {
  const identity = { mode: "auth0", domain: "automatecli-test.us.auth0.com", clientId: "Cl1entIdForTests", audience: "https://automatecli.dhruvsaroha.space/api" } as const;
  const base = await serve(t, await ConsoleSite.load(await site(t), identity));
  const root = await fetch(base + "/", { redirect: "manual" });
  assert.equal(root.status, 308); assert.equal(root.headers.get("location"), "/console/");
  const shell = await fetch(base + "/console/?code=x&state=y");
  assert.equal(shell.status, 200);
  assert.equal(shell.headers.get("content-security-policy"), "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self' https://automatecli-test.us.auth0.com; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
  assert.equal(shell.headers.get("cache-control"), "no-store");
  const html = await shell.text();
  assert.match(html, /<script type="module" src="\/console\/assets\/app-ABCDEFGH\.js"><\/script>/);
  assert.doesNotMatch(html, /<script>|code=x/);
  assert.deepEqual(await (await fetch(base + "/console/config.json")).json(), identity);
  const asset = await fetch(base + "/console/assets/app-ABCDEFGH.js");
  assert.equal(asset.headers.get("content-type"), "text/javascript; charset=utf-8");
  assert.equal(asset.headers.get("cache-control"), "public, max-age=31536000, immutable");
  assert.equal(await asset.text(), "console.log(1)");
  assert.equal((await fetch(base + "/console/assets/plex-latin-400-ZZZZZZZZ.woff2")).headers.get("content-type"), "font/woff2");
  for (const blocked of ["/console/assets/notes.txt", "/console/assets/..%2fsecret.json", "/console/assets/../secret.json", "/console/secret.json", "/console/manifest.json", "/console/assets/"]) {
    assert.equal((await fetch(base + blocked)).status, 404, blocked);
  }
  assert.equal((await fetch(base + "/console/", { method: "POST" })).status, 405);
  assert.equal((await fetch(base + "/hosted/v1/workspaces")).status, 418, "API paths pass through");
});

test("token mode omits the provider from the policy, and incomplete bundles refuse to load", async t => {
  const base = await serve(t, await ConsoleSite.load(await site(t), { mode: "token" }));
  assert.match((await fetch(base + "/console/")).headers.get("content-security-policy")!, /connect-src 'self'; base-uri/);
  await assert.rejects(ConsoleSite.load(await site(t, { script: "app-MISSING1.js", styles: [] }), { mode: "token" }), /incomplete/);
  await assert.rejects(ConsoleSite.load(await site(t, { script: "../secret.json", styles: [] }), { mode: "token" }), /manifest is invalid/);
});
