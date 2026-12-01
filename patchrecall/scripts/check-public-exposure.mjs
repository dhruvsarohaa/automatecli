#!/usr/bin/env node
// Checks what the public hosted address exposes. It sends no credentials and prints no response bodies.
// Usage: node scripts/check-public-exposure.mjs https://automatecli.dhruvsaroha.space
import { request as httpRequest } from "node:http";

export async function checkExposure(origin, { allowLoopbackHttp = false, fetchImpl = fetch } = {}) {
  const base = new URL(origin);
  const loopback = allowLoopbackHttp && base.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(base.hostname);
  if ((base.protocol !== "https:" && !loopback) || base.pathname !== "/" || base.search || base.hash || base.username) throw new Error("Pass the bare public HTTPS origin.");
  const results = [];
  const check = (name, ok, detail) => results.push({ name, ok: Boolean(ok), detail });
  const get = async (path, init = {}) => {
    try { return await fetchImpl(new URL(path, base), { redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(10_000), ...init }); }
    catch (error) { return { status: 0, headers: new Headers(), text: async () => "", error: error?.cause?.code ?? error?.name ?? "error" }; }
  };
  const live = await get("/healthz/live");
  check("Liveness probe answers over TLS", live.status === 200 && (await live.text()) === "ok\n", `status ${live.status}${live.error ? ` (${live.error})` : ""}`);
  const ready = await get("/healthz/ready");
  check("Readiness probe reports the database", ready.status === 200, `status ${ready.status}`);
  const anonymous = await get("/hosted/v1/workspaces");
  check("API refuses requests without a token", anonymous.status === 401, `status ${anonymous.status}`);
  check("API responses are not cacheable", /no-store/.test(anonymous.headers.get("cache-control") ?? ""), anonymous.headers.get("cache-control") ?? "missing");
  check("API sets nosniff", anonymous.headers.get("x-content-type-options") === "nosniff", anonymous.headers.get("x-content-type-options") ?? "missing");
  // A request that got no response proves nothing about headers.
  check("No framework banner", anonymous.status !== 0 && !anonymous.headers.get("x-powered-by"), anonymous.status === 0 ? "no response" : anonymous.headers.get("x-powered-by") ?? "none");
  const forged = await get("/hosted/v1/workspaces", { headers: { authorization: "Bearer exposure-check-invalid-token" } });
  check("API refuses an invalid token", forged.status === 401, `status ${forged.status}`);
  const crossSite = await get("/hosted/v1/workspaces", { headers: { origin: "https://attacker.example" } });
  check("Cross-site requests are not granted CORS access", crossSite.status !== 0 && !crossSite.headers.get("access-control-allow-origin"), crossSite.status === 0 ? "no response" : crossSite.headers.get("access-control-allow-origin") ?? "none");
  // A real device route (the device need not exist): an unmatched path is a 404 whatever the runner's authentication does.
  const runner = await get("/runner/v1/devices/00000000-0000-4000-8000-000000000000/heartbeat", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  check("Runner endpoints require device credentials", [400, 401, 403, 404, 405].includes(runner.status), `status ${runner.status}`);
  if (!loopback) {
    const plain = await new Promise(resolve => {
      const req = httpRequest({ host: base.hostname, port: 80, path: "/healthz/live", method: "GET", timeout: 10_000 }, res => { res.resume(); resolve({ status: res.statusCode, location: res.headers.location }); });
      req.on("error", () => resolve({ status: 0 })); req.on("timeout", () => { req.destroy(); resolve({ status: 0 }); }); req.end();
    });
    check("Plain HTTP redirects to HTTPS or is closed", plain.status === 0 || ([301, 302, 307, 308].includes(plain.status) && String(plain.location).startsWith("https://")), `status ${plain.status}`);
  }
  return results;
}

if (import.meta.url === `file://${process.argv[1]?.replaceAll("\\", "/")}` || process.argv[1]?.endsWith("check-public-exposure.mjs")) {
  const origin = process.argv[2];
  if (!origin) { console.error("Usage: node scripts/check-public-exposure.mjs https://your-public-host"); process.exit(2); }
  const results = await checkExposure(origin);
  for (const result of results) console.log(`${result.ok ? "PASS" : "FAIL"}  ${result.name} — ${result.detail}`);
  process.exitCode = results.every(result => result.ok) ? 0 : 1;
}
