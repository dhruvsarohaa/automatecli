export type AlertFormat = "discord" | "slack" | "ntfy" | "json";
export type AlertEntry = Readonly<{ timestamp: string; level: "info" | "warn" | "error"; event: string } & Record<string, unknown>>;
type Dependencies = {
  fetch?: typeof globalThis.fetch;
  now?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
  /** Loopback receivers only; hosted configuration never sets this. */
  allowLoopbackHttpForTests?: boolean;
  /** Where delivery failures are reported. It never receives the webhook URL. */
  report?: (line: string) => void;
};

const REPEAT_WINDOW_MS = 10 * 60_000, HOURLY_LIMIT = 30, QUEUE_LIMIT = 50, RETRY_DELAYS_MS = [0, 2_000, 10_000];

// Timings and volumes vary between otherwise identical alerts; every other counter names the condition.
const VOLATILE_FIELDS = new Set(["timestamp", "level", "event", "durationMs", "providerMs", "count", "queued", "oldestQueuedMs", "oldestWaitingMs", "oldestUnresolvedMs"]);
/** Repeats are suppressed per condition, so an escalation (or a different 5xx status) is not hidden behind its predecessor. */
function repeatKey(entry: AlertEntry): string {
  const condition = Object.entries(entry).filter(([key, value]) => !VOLATILE_FIELDS.has(key) && ["string", "number", "boolean"].includes(typeof value))
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  return JSON.stringify([entry.event, condition]);
}

function inferFormat(url: URL): AlertFormat {
  if (["discord.com", "discordapp.com"].includes(url.hostname) && url.pathname.startsWith("/api/webhooks/")) return "discord";
  if (url.hostname === "hooks.slack.com") return "slack";
  if (url.hostname === "ntfy.sh") return "ntfy";
  return "json";
}

/**
 * Sends warning and error events to one operator webhook. Events already carry only redacted
 * counters; this sink adds no request data, repeats a condition at most once per ten minutes,
 * caps delivery at thirty alerts an hour and never logs or returns the webhook URL.
 */
export class WebhookAlertSink {
  private readonly url: string;
  readonly format: AlertFormat;
  private readonly fetch: typeof globalThis.fetch;
  private readonly now: () => number;
  private readonly sleep: (milliseconds: number) => Promise<void>;
  private readonly report: (line: string) => void;
  private readonly lastSent = new Map<string, number>();
  private readonly suppressed = new Map<string, number>();
  private readonly sentAt: number[] = [];
  private readonly queue: AlertEntry[] = [];
  private dropped = 0;
  private draining: Promise<void> | undefined;

  constructor(configuration: { url: string; format?: AlertFormat; service?: string }, dependencies: Dependencies = {}) {
    let url: URL;
    try { url = new URL(configuration.url); } catch { throw new Error("The alert webhook URL is invalid."); }
    const loopbackTest = dependencies.allowLoopbackHttpForTests === true && url.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(url.hostname);
    if ((url.protocol !== "https:" && !loopbackTest) || url.username || url.password || url.hash || configuration.url.length > 2_048) {
      throw new Error("The alert webhook must be an HTTPS URL without embedded credentials.");
    }
    if (configuration.format !== undefined && !["discord", "slack", "ntfy", "json"].includes(configuration.format)) throw new Error("Unknown alert format.");
    this.url = url.href;
    this.format = configuration.format ?? inferFormat(url);
    this.service = (configuration.service ?? "hosted").replace(/[^\w .-]/g, "").slice(0, 40) || "hosted";
    this.fetch = dependencies.fetch ?? globalThis.fetch;
    this.now = dependencies.now ?? Date.now;
    this.sleep = dependencies.sleep ?? (milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds).unref?.()));
    this.report = dependencies.report ?? (line => console.error(line));
  }
  private readonly service: string;

  notify(entry: AlertEntry): void {
    if (entry.level === "info") return;
    const now = this.now(), key = repeatKey(entry), last = this.lastSent.get(key);
    if (last !== undefined && now - last < REPEAT_WINDOW_MS) { this.suppressed.set(key, (this.suppressed.get(key) ?? 0) + 1); return; }
    while (this.sentAt.length && now - this.sentAt[0] > 3_600_000) this.sentAt.shift();
    if (this.sentAt.length >= HOURLY_LIMIT) { this.dropped++; return; }
    if (this.lastSent.size >= 512) for (const [stale, at] of this.lastSent) if (now - at >= REPEAT_WINDOW_MS) { this.lastSent.delete(stale); this.suppressed.delete(stale); }
    this.lastSent.set(key, now);
    this.sentAt.push(now);
    if (this.queue.length >= QUEUE_LIMIT) { this.queue.shift(); this.dropped++; }
    this.queue.push(entry);
    this.startDrain();
  }

  private startDrain() {
    // An alert queued after the loop saw an empty queue, but before it settled, starts the next drain.
    this.draining ??= this.drain().catch(() => {}).finally(() => { this.draining = undefined; if (this.queue.length) this.startDrain(); });
  }

  /** Resolves once every queued alert has been delivered or given up on. */
  async flush(): Promise<void> {
    if (!this.draining) return;
    // Retry delays use unreferenced timers; a caller waiting for delivery keeps the process alive until it ends.
    const keepAlive = setInterval(() => {}, 1_000);
    try { while (this.draining) await this.draining; } finally { clearInterval(keepAlive); }
  }

  private async drain() {
    for (let entry = this.queue.shift(); entry; entry = this.queue.shift()) {
      const key = repeatKey(entry), repeats = this.suppressed.get(key) ?? 0;
      this.suppressed.delete(key);
      const dropped = this.dropped;
      this.dropped = 0;
      let delivered = false;
      for (const delay of RETRY_DELAYS_MS) {
        if (delay) await this.sleep(delay);
        try {
          const response = await this.fetch(this.url, { method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(5_000), ...this.request(entry, repeats, dropped) });
          await response.body?.cancel().catch(() => {});
          if (response.ok) { delivered = true; break; }
          if (response.status >= 400 && response.status < 500 && response.status !== 429) break;
        } catch { /* Retried below; the cause may contain the URL and is never logged. */ }
      }
      if (!delivered) this.report(JSON.stringify({ timestamp: new Date(this.now()).toISOString(), level: "error", event: "alert_delivery_failure", alert: entry.event }));
    }
  }

  private request(entry: AlertEntry, repeats: number, dropped: number): { headers: Record<string, string>; body: string } {
    const { timestamp, level, event, ...measurement } = entry;
    const details = Object.entries(measurement).filter(([, value]) => ["string", "number", "boolean"].includes(typeof value)).slice(0, 12)
      .map(([key, value]) => `${key}=${String(value).slice(0, 80)}`);
    const notes = [repeats ? `${repeats} repeat(s) suppressed` : "", dropped ? `${dropped} other alert(s) dropped by the hourly limit` : ""].filter(Boolean);
    const title = `AutomateCLI ${this.service}: ${level.toUpperCase()} ${event}`;
    const text = [title, details.join(", "), notes.join("; "), timestamp].filter(Boolean).join("\n");
    switch (this.format) {
      case "discord": return { headers: { "content-type": "application/json" }, body: JSON.stringify({ content: text.slice(0, 1_900), allowed_mentions: { parse: [] } }) };
      case "slack": return { headers: { "content-type": "application/json" }, body: JSON.stringify({ text: text.slice(0, 3_000) }) };
      case "ntfy": return { headers: { "content-type": "text/plain; charset=utf-8", title, priority: level === "error" ? "high" : "default", tags: level === "error" ? "rotating_light" : "warning" }, body: [details.join(", "), notes.join("; ")].filter(Boolean).join("\n") || title };
      default: return { headers: { "content-type": "application/json" }, body: JSON.stringify({ service: this.service, timestamp, level, event, measurement: Object.fromEntries(details.map(item => item.split("=", 2))), repeatsSuppressed: repeats, droppedByLimit: dropped }) };
    }
  }
}

/** `HOSTED_ALERT_WEBHOOK_URL` enables alerts; `HOSTED_ALERT_FORMAT` overrides the format inferred from the host. */
export function alertSinkFromEnvironment(environment: NodeJS.ProcessEnv, service: string): WebhookAlertSink | undefined {
  const url = environment.HOSTED_ALERT_WEBHOOK_URL?.trim();
  if (!url) return undefined;
  return new WebhookAlertSink({ url, format: (environment.HOSTED_ALERT_FORMAT?.trim() || undefined) as AlertFormat | undefined, service });
}
