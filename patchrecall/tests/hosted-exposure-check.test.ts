import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { checkExposure } from "../scripts/check-public-exposure.mjs";

async function api(t: { after(fn: () => unknown): void }, leaky = false) {
  const server = createServer((req, res) => {
    if (req.url === "/healthz/live") { res.end("ok\n"); return; }
    if (req.url === "/healthz/ready") { res.end("ok\n"); return; }
    res.setHeader("cache-control", leaky ? "public, max-age=600" : "private, no-store, max-age=0");
    if (!leaky) res.setHeader("x-content-type-options", "nosniff");
    if (leaky) { res.setHeader("x-powered-by", "Express"); res.setHeader("access-control-allow-origin", "*"); }
    res.writeHead(leaky && req.url?.startsWith("/hosted/") ? 200 : 401).end("{}");
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
}

test("a correctly configured API passes every exposure check", async t => {
  const results = await checkExposure(await api(t), { allowLoopbackHttp: true });
  assert.deepEqual(results.filter((result: { ok: boolean }) => !result.ok), []);
  assert.equal(results.length, 9);
});

test("caching, banners, open CORS and unauthenticated access are reported", async t => {
  const failed = (await checkExposure(await api(t, true), { allowLoopbackHttp: true })).filter((result: { ok: boolean }) => !result.ok).map((result: { name: string }) => result.name);
  assert.deepEqual(failed, ["API refuses requests without a token", "API responses are not cacheable", "API sets nosniff", "No framework banner",
    "API refuses an invalid token", "Cross-site requests are not granted CORS access"]);
  await assert.rejects(checkExposure("http://example.com/"), /bare public HTTPS origin/);
});
