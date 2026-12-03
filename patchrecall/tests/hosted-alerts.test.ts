import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { WebhookAlertSink, alertSinkFromEnvironment } from "../server/hosted/alerts";
import { configureAlerts, hostedEvent } from "../server/hosted/operations";

const env = (value: Record<string, string>) => value as NodeJS.ProcessEnv;

async function receiver(t: { after(fn: () => unknown): void }, statuses: number[] = []) {
  const received: { headers: Record<string, unknown>; body: string }[] = [];
  const server = createServer(async (req, res) => {
    const parts: Buffer[] = []; for await (const chunk of req) parts.push(chunk);
    received.push({ headers: req.headers, body: Buffer.concat(parts).toString() });
    res.writeHead(statuses.shift() ?? 204).end();
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}/api/webhooks/secret-token-canary`, received };
}
const entry = (event: string, level: "warn" | "error" = "warn", extra: Record<string, unknown> = {}) => ({ timestamp: "2026-11-30T12:00:00.000Z", level, event, ...extra });
const quiet = { allowLoopbackHttpForTests: true, sleep: async () => {} };

test("each format carries the event, its redacted counters and nothing else", async t => {
  const r = await receiver(t);
  for (const format of ["discord", "slack", "ntfy", "json"] as const) {
    const sink = new WebhookAlertSink({ url: r.url, format, service: "maintenance" }, quiet);
    sink.notify(entry("queue_delay", "warn", { count: 3, durationMs: 120000, nested: { secret: "x" } }));
    await sink.flush();
  }
  const [discord, slack, ntfy, json] = r.received;
  assert.deepEqual(JSON.parse(discord.body), { content: "AutomateCLI maintenance: WARN queue_delay\ncount=3, durationMs=120000\n2026-11-30T12:00:00.000Z", allowed_mentions: { parse: [] } });
  assert.match(JSON.parse(slack.body).text, /^AutomateCLI maintenance: WARN queue_delay/);
  assert.equal(ntfy.headers.title, "AutomateCLI maintenance: WARN queue_delay"); assert.equal(ntfy.body, "count=3, durationMs=120000");
  assert.deepEqual(JSON.parse(json.body), { service: "maintenance", timestamp: "2026-11-30T12:00:00.000Z", level: "warn", event: "queue_delay",
    measurement: { count: "3", durationMs: "120000" }, repeatsSuppressed: 0, droppedByLimit: 0 });
  for (const item of r.received) assert.doesNotMatch(item.body, /secret/);
});

test("repeats are suppressed for ten minutes and counted on the next alert; the hourly cap holds", async t => {
  const r = await receiver(t), clock = { value: Date.parse("2026-11-30T12:00:00Z") };
  const sink = new WebhookAlertSink({ url: r.url, format: "json" }, { ...quiet, now: () => clock.value });
  for (let i = 0; i < 5; i++) sink.notify(entry("budget_attention"));
  sink.notify(entry("hosted_info_only" as string, "info" as "warn"));
  await sink.flush();
  assert.equal(r.received.length, 1);
  clock.value += 11 * 60_000;
  sink.notify(entry("budget_attention")); await sink.flush();
  assert.equal(JSON.parse(r.received[1].body).repeatsSuppressed, 4);
  for (let i = 0; i < 40; i++) sink.notify(entry(`distinct_${i}`, "error"));
  await sink.flush();
  assert.equal(r.received.length, 30, "no more than thirty alerts an hour");
  clock.value += 61 * 60_000;
  sink.notify(entry("after_the_hour", "error")); await sink.flush();
  assert.equal(r.received.reduce((total, item) => total + JSON.parse(item.body).droppedByLimit, 0), 12, "every dropped alert is counted on a later delivery");
});

test("a changed condition within the repeat window is delivered; changed timings and volumes are not", async t => {
  const r = await receiver(t);
  const sink = new WebhookAlertSink({ url: r.url, format: "json" }, quiet);
  sink.notify(entry("budget_attention", "warn", { globalOverCap: false, tenantsOverCap: "1", unresolvedNeedsReconciliation: "0", operationOverruns: "0" }));
  sink.notify(entry("budget_attention", "warn", { globalOverCap: true, tenantsOverCap: "1", unresolvedNeedsReconciliation: "0", operationOverruns: "0" }));
  sink.notify(entry("api_response", "error", { status: 500, durationMs: 4 }));
  sink.notify(entry("api_response", "error", { status: 500, durationMs: 9 }));
  sink.notify(entry("api_response", "error", { status: 503, durationMs: 2 }));
  sink.notify(entry("jobs_need_attention", "warn", { count: 1 }));
  sink.notify(entry("jobs_need_attention", "warn", { count: 2 }));
  await sink.flush();
  assert.deepEqual(r.received.map(item => { const body = JSON.parse(item.body); return [body.event, body.measurement.globalOverCap ?? body.measurement.status ?? body.measurement.count]; }),
    [["budget_attention", "false"], ["budget_attention", "true"], ["api_response", "500"], ["api_response", "503"], ["jobs_need_attention", "1"]]);
});

test("delivery retries server errors, gives up on client errors and never reports the URL", async t => {
  const r = await receiver(t, [503, 502, 204]), reports: string[] = [];
  const sink = new WebhookAlertSink({ url: r.url, format: "json" }, { ...quiet, report: line => reports.push(line) });
  sink.notify(entry("database_unavailable", "error")); await sink.flush();
  assert.equal(r.received.length, 3); assert.equal(reports.length, 0);
  const failing = await receiver(t, [404, 204]);
  const second = new WebhookAlertSink({ url: failing.url, format: "json" }, { ...quiet, report: line => reports.push(line) });
  second.notify(entry("backup_failure", "error")); await second.flush();
  assert.equal(failing.received.length, 1, "a 404 is not retried");
  assert.equal(reports.length, 1);
  assert.deepEqual({ ...JSON.parse(reports[0]), timestamp: undefined }, { timestamp: undefined, level: "error", event: "alert_delivery_failure", alert: "backup_failure" });
  const unreachable = new WebhookAlertSink({ url: "http://127.0.0.1:9/api/webhooks/secret-token-canary", format: "json" }, { ...quiet, report: line => reports.push(line) });
  unreachable.notify(entry("maintenance_failure", "error")); await unreachable.flush();
  assert.doesNotMatch(reports.join("\n"), /secret-token-canary|127\.0\.0\.1/);
});

test("an alert raised while the queue finishes draining is still delivered and flushed", async t => {
  const r = await receiver(t);
  const sink = new WebhookAlertSink({ url: r.url, format: "json" }, quiet);
  const internal = sink as unknown as { drain(): Promise<void> }, drain = internal.drain.bind(sink);
  let injected = false;
  // Runs after the drain loop has seen an empty queue but before the sink records that it stopped.
  internal.drain = () => { const run = drain(); if (!injected) { injected = true; void run.then(() => sink.notify(entry("backup_failure", "error"))); } return run; };
  sink.notify(entry("queue_delay"));
  await sink.flush();
  assert.deepEqual(r.received.map(item => JSON.parse(item.body).event), ["queue_delay", "backup_failure"]);
});

test("flush keeps a one-shot process alive through retry delays", async t => {
  const directory = mkdtempSync(join(tmpdir(), "alerts-flush-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const script = join(directory, "flush.mts");
  writeFileSync(script, `import { WebhookAlertSink } from ${JSON.stringify(pathToFileURL(join(process.cwd(), "server/hosted/alerts.ts")).href)};
let calls = 0;
const sink = new WebhookAlertSink({ url: "https://alerts.example/hook", format: "json" }, { fetch: async () => new Response(null, { status: ++calls === 1 ? 503 : 204 }), report: line => console.log(line) });
sink.notify({ timestamp: "2026-11-30T12:00:00.000Z", level: "error", event: "maintenance_failure" });
await sink.flush();
console.log("delivered after " + calls);
`);
  const { stdout } = await promisify(execFile)(process.execPath, ["--import", "tsx", script], { cwd: process.cwd(), timeout: 30_000, windowsHide: true });
  assert.equal(stdout.trim(), "delivered after 2");
});

test("hosted events reach the configured sink only for warnings and errors", async t => {
  const r = await receiver(t);
  const sink = new WebhookAlertSink({ url: r.url, format: "json" }, quiet);
  configureAlerts(sink);
  t.after(() => configureAlerts(undefined));
  const log = t.mock.method(console, "log", () => {}), warn = t.mock.method(console, "warn", () => {}), error = t.mock.method(console, "error", () => {});
  hostedEvent("queue_health", { queued: 1, oldestQueuedMs: 10, reconciliationRequired: 0 });
  hostedEvent("publication_attention", { stalled: 1, reconciliationRequired: 0, durationMs: 5 });
  hostedEvent("api_response", { status: 503, durationMs: 4 });
  await sink.flush();
  assert.deepEqual(r.received.map(item => JSON.parse(item.body).event), ["publication_attention", "api_response"]);
  assert.equal(log.mock.callCount(), 1); assert.equal(warn.mock.callCount(), 1); assert.equal(error.mock.callCount(), 1);
});

test("configuration infers the format and refuses unsafe URLs without echoing them", () => {
  assert.equal(alertSinkFromEnvironment(env({}), "api"), undefined);
  assert.equal(alertSinkFromEnvironment(env({ HOSTED_ALERT_WEBHOOK_URL: "https://discord.com/api/webhooks/1/abc" }), "api")?.format, "discord");
  assert.equal(alertSinkFromEnvironment(env({ HOSTED_ALERT_WEBHOOK_URL: "https://hooks.slack.com/services/T/B/abc" }), "api")?.format, "slack");
  assert.equal(alertSinkFromEnvironment(env({ HOSTED_ALERT_WEBHOOK_URL: "https://ntfy.sh/automatecli-dhruv-abc" }), "api")?.format, "ntfy");
  assert.equal(alertSinkFromEnvironment(env({ HOSTED_ALERT_WEBHOOK_URL: "https://ntfy.sh/topic", HOSTED_ALERT_FORMAT: "json" }), "api")?.format, "json");
  for (const url of ["http://discord.com/api/webhooks/1/secret-canary", "https://user:secret-canary@example.com/hook", "not a url secret-canary", "http://127.0.0.1/secret-canary"]) {
    assert.throws(() => alertSinkFromEnvironment(env({ HOSTED_ALERT_WEBHOOK_URL: url }), "api"), (error: Error) => !error.message.includes("secret-canary"));
  }
  assert.throws(() => alertSinkFromEnvironment(env({ HOSTED_ALERT_WEBHOOK_URL: "https://example.com/hook", HOSTED_ALERT_FORMAT: "email" }), "api"), /Unknown alert format/);
});
