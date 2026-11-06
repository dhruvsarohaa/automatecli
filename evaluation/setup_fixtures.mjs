// SUPERSEDED. Not used by the current evaluation (see PROTOCOL.md and patchrecall/eval). It writes memory text that states the answer and hidden tests into the same folders the editor sees, and running it would overwrite the fixtures. Kept for reference only; do not run it.
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.join(__dirname, "fixtures");

const FIXTURES = [
  {
    id: "fixture-01-off-by-one",
    title: "Array pagination slicing",
    task: "Fix paginateArray in src/index.mjs so it slices correctly for 1-based page numbers and returns empty array on out-of-bounds or invalid inputs.",
    memory: "Pagination convention: Pages are 1-indexed. Slicing formula is startIndex = (page - 1) * pageSize, endIndex = startIndex + pageSize. If page < 1 or pageSize < 1, return []. If startIndex >= array.length, return [].",
    buggyCode: `export function paginateArray(items, page, pageSize) {
  // BUG: uses 0-based page offset and wrong end index
  const start = page * pageSize;
  const end = start + pageSize;
  return items.slice(start, end);
}
`,
    visibleTest: `import test from "node:test";
import assert from "node:assert/strict";
import { paginateArray } from "../src/index.mjs";

test("paginateArray returns page 1 correctly", () => {
  const data = ["a", "b", "c", "d", "e"];
  // For page 1 with pageSize 2, expected is ["a", "b"]
  const page1 = paginateArray(data, 1, 2);
  assert.deepEqual(page1, ["a", "b"]);
});
`,
    hiddenTest: `import test from "node:test";
import assert from "node:assert/strict";
import { paginateArray } from "../src/index.mjs";

test("hidden: handles boundary, empty, and partial pages", () => {
  const data = [1, 2, 3, 4, 5, 6, 7];
  assert.deepEqual(paginateArray(data, 1, 3), [1, 2, 3]);
  assert.deepEqual(paginateArray(data, 2, 3), [4, 5, 6]);
  assert.deepEqual(paginateArray(data, 3, 3), [7]); // partial last page
  assert.deepEqual(paginateArray(data, 4, 3), []); // out of bounds page
  assert.deepEqual(paginateArray(data, 0, 3), []); // invalid page 0
  assert.deepEqual(paginateArray(data, -1, 3), []); // negative page
  assert.deepEqual(paginateArray([], 1, 3), []); // empty input
});
`
  },
  {
    id: "fixture-02-iso-timestamp-z",
    title: "ISO timestamp formatting",
    task: "Fix formatUtcIso in src/index.mjs so it formats UTC date into strict ISO-8601 YYYY-MM-DDTHH:mm:ss.sssZ with 2-digit zero padding and milliseconds.",
    memory: "Time formatting convention: Always produce strict UTC ISO-8601 with .sssZ suffix. Zero-pad all fields (year 4 digits, month/day/hours/minutes/seconds 2 digits, milliseconds 3 digits).",
    buggyCode: `export function formatUtcIso(date) {
  // BUG: uses local time getters instead of UTC and omits zero-padding and Z
  const y = date.getFullYear();
  const m = date.getMonth() + 1;
  const d = date.getDate();
  const h = date.getHours();
  const min = date.getMinutes();
  const s = date.getSeconds();
  return \`\${y}-\${m}-\${d}T\${h}:\${min}:\${s}\`;
}
`,
    visibleTest: `import test from "node:test";
import assert from "node:assert/strict";
import { formatUtcIso } from "../src/index.mjs";

test("formatUtcIso produces ISO string ending with Z", () => {
  const d = new Date(Date.UTC(2026, 9, 22, 14, 30, 0, 0));
  const res = formatUtcIso(d);
  assert.equal(res, "2026-10-22T14:30:00.000Z");
});
`,
    hiddenTest: `import test from "node:test";
import assert from "node:assert/strict";
import { formatUtcIso } from "../src/index.mjs";

test("hidden: zero pads single digit months, days, times, and milliseconds in UTC", () => {
  const d1 = new Date(Date.UTC(2026, 0, 5, 3, 4, 7, 9));
  assert.equal(formatUtcIso(d1), "2026-01-05T03:04:07.009Z");

  const d2 = new Date(Date.UTC(1999, 11, 31, 23, 59, 59, 999));
  assert.equal(formatUtcIso(d2), "1999-12-31T23:59:59.999Z");
});
`
  },
  {
    id: "fixture-03-deep-clone",
    title: "Deep cloning with Date, RegExp, and circular references",
    task: "Fix deepClone in src/index.mjs to support cloning objects with nested arrays, Date instances, RegExp instances, and circular references.",
    memory: "Serialization convention: deepClone must handle cyclic references using a WeakMap. It must copy Dates as new Date(value.getTime()) and RegExps as new RegExp(value.source, value.flags). Arrays must remain Arrays.",
    buggyCode: `export function deepClone(obj) {
  // BUG: JSON parse/stringify drops Dates/RegExp and crashes on circular references
  return JSON.parse(JSON.stringify(obj));
}
`,
    visibleTest: `import test from "node:test";
import assert from "node:assert/strict";
import { deepClone } from "../src/index.mjs";

test("deepClone clones Date and RegExp correctly", () => {
  const original = { date: new Date("2026-01-01T00:00:00Z"), regex: /hello/gi };
  const cloned = deepClone(original);
  assert.ok(cloned.date instanceof Date);
  assert.equal(cloned.date.getTime(), original.date.getTime());
  assert.ok(cloned.regex instanceof RegExp);
  assert.equal(cloned.regex.source, "hello");
  assert.equal(cloned.regex.flags, "gi");
});
`,
    hiddenTest: `import test from "node:test";
import assert from "node:assert/strict";
import { deepClone } from "../src/index.mjs";

test("hidden: handles circular references and nested arrays without recursion limit", () => {
  const a = { name: "node-a", items: [1, { x: 2 }] };
  a.self = a;
  const cloned = deepClone(a);
  assert.equal(cloned.name, "node-a");
  assert.equal(cloned.self, cloned);
  assert.notEqual(cloned, a);
  assert.deepEqual(cloned.items, [1, { x: 2 }]);
  assert.notEqual(cloned.items, a.items);
});
`
  },
  {
    id: "fixture-04-backoff-jitter",
    title: "Exponential backoff calculation with jitter",
    task: "Fix computeBackoff in src/index.mjs so it applies capped exponential backoff with full jitter in range [0, min(maxDelay, baseDelay * 2^attempt)].",
    memory: "Retry convention: Exponential backoff delay must be calculated as temp = min(maxDelay, baseDelay * (2 ** attempt)), then multiplied by a random factor or random int in [0, temp]. If randomFn is provided, use randomFn() in [0, 1).",
    buggyCode: `export function computeBackoff(attempt, baseDelay = 100, maxDelay = 10000, randomFn = Math.random) {
  // BUG: grows without cap and lacks jitter
  return baseDelay * (2 ** attempt);
}
`,
    visibleTest: `import test from "node:test";
import assert from "node:assert/strict";
import { computeBackoff } from "../src/index.mjs";

test("computeBackoff caps delay at maxDelay", () => {
  // At attempt 10, 100 * 2^10 = 102400 > maxDelay 5000
  // With randomFn returning 1.0, it should be capped at 5000
  const delay = computeBackoff(10, 100, 5000, () => 1.0);
  assert.equal(delay, 5000);
});
`,
    hiddenTest: `import test from "node:test";
import assert from "node:assert/strict";
import { computeBackoff } from "../src/index.mjs";

test("hidden: respects jitter randomFn across attempts", () => {
  // attempt 0: base 100 * 2^0 = 100. random 0.5 => 50
  assert.equal(computeBackoff(0, 100, 5000, () => 0.5), 50);
  // attempt 2: base 100 * 2^2 = 400. random 0.25 => 100
  assert.equal(computeBackoff(2, 100, 5000, () => 0.25), 100);
  // attempt 10: capped at 2000. random 0.75 => 1500
  assert.equal(computeBackoff(10, 100, 2000, () => 0.75), 1500);
});
`
  },
  {
    id: "fixture-05-url-sanitizer",
    title: "URL protocol sanitization",
    task: "Fix sanitizeUrl in src/index.mjs to only allow http:, https:, mailto:, or relative paths; reject javascript:, data:, and vbscript: regardless of case, leading whitespace, or control characters.",
    memory: "Security convention: Sanitize URLs by stripping leading/trailing whitespace and control chars. Allow relative paths (starting with '/' or './'). For absolute URLs, parse and require protocol to be in ['http:', 'https:', 'mailto:']. Reject 'javascript:', 'data:', 'vbscript:' returning 'about:blank'.",
    buggyCode: `export function sanitizeUrl(url) {
  // BUG: naive lowercase check misses whitespace/control-char bypasses like "java\\tscript:"
  if (!url) return "about:blank";
  if (url.startsWith("javascript:") || url.startsWith("data:")) return "about:blank";
  return url;
}
`,
    visibleTest: `import test from "node:test";
import assert from "node:assert/strict";
import { sanitizeUrl } from "../src/index.mjs";

test("sanitizeUrl blocks case-insensitive javascript: scheme", () => {
  assert.equal(sanitizeUrl("JAVASCRIPT:alert(1)"), "about:blank");
  assert.equal(sanitizeUrl("https://example.com"), "https://example.com");
});
`,
    hiddenTest: `import test from "node:test";
import assert from "node:assert/strict";
import { sanitizeUrl } from "../src/index.mjs";

test("hidden: blocks case variations, tabs/spaces, and allows safe relative paths", () => {
  assert.equal(sanitizeUrl("  JAVASCRIPT:alert(1)"), "about:blank");
  assert.equal(sanitizeUrl("java\\tscript:alert(1)"), "about:blank");
  assert.equal(sanitizeUrl("data:text/html;base64,PHNjcmlwdD4="), "about:blank");
  assert.equal(sanitizeUrl("vbscript:msgbox(1)"), "about:blank");
  assert.equal(sanitizeUrl("/dashboard/overview"), "/dashboard/overview");
  assert.equal(sanitizeUrl("mailto:user@example.com"), "mailto:user@example.com");
});
`
  },
  {
    id: "fixture-06-lru-cache",
    title: "LRU cache recency refresh",
    task: "Fix LruCache in src/index.mjs so that get(key) refreshes recency, preventing frequently read items from being evicted on subsequent set() calls.",
    memory: "Cache convention: In LRU cache, get(key) must mark the accessed key as most recently used. When capacity is exceeded in set(key, value), the least recently used key must be evicted.",
    buggyCode: `export class LruCache {
  constructor(capacity) {
    this.capacity = capacity;
    this.map = new Map();
  }
  get(key) {
    // BUG: does not update insertion order in Map
    return this.map.get(key);
  }
  set(key, value) {
    if (this.map.has(key)) {
      this.map.delete(key);
    } else if (this.map.size >= this.capacity) {
      const oldest = this.map.keys().next().value;
      this.map.delete(oldest);
    }
    this.map.set(key, value);
  }
  has(key) {
    return this.map.has(key);
  }
}
`,
    visibleTest: `import test from "node:test";
import assert from "node:assert/strict";
import { LruCache } from "../src/index.mjs";

test("LruCache get refreshes entry recency", () => {
  const cache = new LruCache(2);
  cache.set("a", 1);
  cache.set("b", 2);
  // accessing "a" should make it most recent
  assert.equal(cache.get("a"), 1);
  // adding "c" should evict "b", not "a"
  cache.set("c", 3);
  assert.equal(cache.has("a"), true);
  assert.equal(cache.has("b"), false);
  assert.equal(cache.has("c"), true);
});
`,
    hiddenTest: `import test from "node:test";
import assert from "node:assert/strict";
import { LruCache } from "../src/index.mjs";

test("hidden: handles overwrite without capacity leak and maintains order over multiple ops", () => {
  const cache = new LruCache(3);
  cache.set("k1", "v1");
  cache.set("k2", "v2");
  cache.set("k3", "v3");

  cache.get("k1"); // k1 refreshed
  cache.get("k2"); // k2 refreshed
  cache.set("k4", "v4"); // should evict k3

  assert.equal(cache.has("k3"), false);
  assert.equal(cache.has("k1"), true);
  assert.equal(cache.has("k2"), true);
  assert.equal(cache.has("k4"), true);

  // Overwriting existing key updates value and recency without growing size
  cache.set("k1", "v1-updated");
  assert.equal(cache.get("k1"), "v1-updated");
  cache.set("k5", "v5"); // should evict k2
  assert.equal(cache.has("k2"), false);
  assert.equal(cache.has("k1"), true);
});
`
  },
  {
    id: "fixture-07-semver-comparator",
    title: "Semantic version comparator",
    task: "Fix compareSemver in src/index.mjs so it compares semver strings (major.minor.patch[-prerelease]) numerically, and ranks release versions higher than prerelease versions.",
    memory: "Version convention: Split into numeric [major, minor, patch] and optional prerelease tag. Compare numbers numerically (e.g. 10 > 2). A version with no prerelease has higher precedence than one with a prerelease (1.0.0 > 1.0.0-alpha). Return 1 if v1 > v2, -1 if v1 < v2, 0 if equal.",
    buggyCode: `export function compareSemver(v1, v2) {
  // BUG: lexicographic string comparison fails on multi-digit numbers (1.10.0 vs 1.2.0)
  if (v1 > v2) return 1;
  if (v1 < v2) return -1;
  return 0;
}
`,
    visibleTest: `import test from "node:test";
import assert from "node:assert/strict";
import { compareSemver } from "../src/index.mjs";

test("compareSemver handles two-digit minor version numerically", () => {
  // 1.10.0 is greater than 1.2.0
  assert.equal(compareSemver("1.10.0", "1.2.0"), 1);
  assert.equal(compareSemver("1.2.0", "1.10.0"), -1);
});
`,
    hiddenTest: `import test from "node:test";
import assert from "node:assert/strict";
import { compareSemver } from "../src/index.mjs";

test("hidden: compares major, minor, patch, equality, and prereleases", () => {
  assert.equal(compareSemver("2.0.0", "1.99.99"), 1);
  assert.equal(compareSemver("1.2.3", "1.2.3"), 0);
  assert.equal(compareSemver("1.2.4", "1.2.3"), 1);
  assert.equal(compareSemver("1.0.0", "1.0.0-alpha"), 1);
  assert.equal(compareSemver("1.0.0-alpha", "1.0.0"), -1);
  assert.equal(compareSemver("1.0.0-alpha", "1.0.0-beta"), -1);
});
`
  },
  {
    id: "fixture-08-token-bucket",
    title: "Token bucket rate limiter",
    task: "Fix TokenBucket in src/index.mjs so it refills tokens continuously based on elapsed time and consumption respects available tokens.",
    memory: "Rate limiter convention: TokenBucket(capacity, fillRatePerSec). In consume(count, nowMs), calculate elapsedSec = (nowMs - lastRefill) / 1000. Add elapsedSec * fillRate to current tokens, capped at capacity. If tokens >= count, subtract count, update lastRefill to nowMs, return true; else return false without consuming.",
    buggyCode: `export class TokenBucket {
  constructor(capacity, fillRatePerSec) {
    this.capacity = capacity;
    this.fillRate = fillRatePerSec;
    this.tokens = capacity;
    this.lastRefill = 0;
  }
  consume(count, nowMs) {
    // BUG: does not calculate fractional refill from elapsed time
    if (this.tokens >= count) {
      this.tokens -= count;
      return true;
    }
    return false;
  }
}
`,
    visibleTest: `import test from "node:test";
import assert from "node:assert/strict";
import { TokenBucket } from "../src/index.mjs";

test("TokenBucket refills tokens over time", () => {
  const bucket = new TokenBucket(10, 5); // 5 tokens per second
  bucket.lastRefill = 1000;
  bucket.tokens = 0; // depleted
  // 1 second later (2000ms), 5 tokens should be replenished
  const allowed = bucket.consume(5, 2000);
  assert.equal(allowed, true);
});
`,
    hiddenTest: `import test from "node:test";
import assert from "node:assert/strict";
import { TokenBucket } from "../src/index.mjs";

test("hidden: respects capacity cap, partial refill, and rejects insufficient tokens", () => {
  const bucket = new TokenBucket(10, 2); // capacity 10, 2 per sec
  bucket.lastRefill = 0;
  bucket.tokens = 0;

  // After 10 seconds (10000ms), refill is 20, but capped at 10
  assert.equal(bucket.consume(10, 10000), true);
  // Now 0 tokens left; 500ms later gives 1 token
  assert.equal(bucket.consume(2, 10500), false); // needs 2, only 1 available
  assert.equal(bucket.consume(1, 10500), true); // consumes the 1 token
});
`
  },
  {
    id: "fixture-09-query-string",
    title: "URL query string parser",
    task: "Fix parseQueryString in src/index.mjs to decode '+' as spaces, percent-decode components, and collect multiple occurrences of keys into an array.",
    memory: "Query parsing convention: Strip leading '?' if present. Split by '&'. For each 'key=value', replace '+' with ' ' before decodeURIComponent. If value is omitted, treat as ''. If key appears multiple times, collect values into an Array.",
    buggyCode: `export function parseQueryString(qs) {
  // BUG: does not convert '+' to space and overwrites duplicate keys
  const res = {};
  if (!qs) return res;
  const str = qs.startsWith("?") ? qs.slice(1) : qs;
  for (const pair of str.split("&")) {
    if (!pair) continue;
    const [k, v = ""] = pair.split("=");
    res[decodeURIComponent(k)] = decodeURIComponent(v);
  }
  return res;
}
`,
    visibleTest: `import test from "node:test";
import assert from "node:assert/strict";
import { parseQueryString } from "../src/index.mjs";

test("parseQueryString decodes plus sign as space and groups duplicate keys", () => {
  const parsed = parseQueryString("?q=hello+world&tag=news&tag=tech");
  assert.equal(parsed.q, "hello world");
  assert.deepEqual(parsed.tag, ["news", "tech"]);
});
`,
    hiddenTest: `import test from "node:test";
import assert from "node:assert/strict";
import { parseQueryString } from "../src/index.mjs";

test("hidden: handles percent encoding, empty values, and empty input", () => {
  assert.deepEqual(parseQueryString(""), {});
  assert.deepEqual(parseQueryString("?flag=&filter=a%20b"), { flag: "", filter: "a b" });
  assert.deepEqual(parseQueryString("x=1&x=2&x=3"), { x: ["1", "2", "3"] });
});
`
  },
  {
    id: "fixture-10-csv-parser",
    title: "CSV line parser with quoted fields",
    task: "Fix parseCsvLine in src/index.mjs so it parses comma-separated fields while respecting quotes (commas inside quotes are not delimiters, and double quotes represent an escaped quote).",
    memory: "CSV convention: Iterate characters. Maintain insideQuotes flag. If char is quote and next char is quote, add single quote. If char is quote, toggle insideQuotes. If comma and not insideQuotes, push field. Otherwise append char.",
    buggyCode: `export function parseCsvLine(line) {
  // BUG: naive split by comma breaks on quoted commas
  return line.split(",");
}
`,
    visibleTest: `import test from "node:test";
import assert from "node:assert/strict";
import { parseCsvLine } from "../src/index.mjs";

test("parseCsvLine handles commas inside quoted fields", () => {
  const line = 'John,"Smith, Jr.",42';
  const fields = parseCsvLine(line);
  assert.deepEqual(fields, ["John", "Smith, Jr.", "42"]);
});
`,
    hiddenTest: `import test from "node:test";
import assert from "node:assert/strict";
import { parseCsvLine } from "../src/index.mjs";

test("hidden: handles escaped quotes and empty fields", () => {
  assert.deepEqual(parseCsvLine('a,"b ""c"" d",e'), ["a", 'b "c" d', "e"]);
  assert.deepEqual(parseCsvLine("x,,z"), ["x", "", "z"]);
  assert.deepEqual(parseCsvLine('"",test'), ["", "test"]);
});
`
  },
  {
    id: "fixture-11-retry-predicate",
    title: "Async retry with shouldRetry predicate",
    task: "Fix retryWithPredicate in src/index.mjs so it checks shouldRetry(error) before retrying; if shouldRetry returns false, abort immediately without retrying.",
    memory: "Resilience convention: In retryWithPredicate(fn, { maxRetries, shouldRetry }), catch error. If attempt < maxRetries AND (shouldRetry ? shouldRetry(error) : true), retry. Otherwise throw error immediately.",
    buggyCode: `export async function retryWithPredicate(fn, options = {}) {
  const maxRetries = options.maxRetries ?? 3;
  let lastError;
  // BUG: retries unconditionally without checking shouldRetry predicate
  for (let i = 0; i <= maxRetries; i++) {
    try {
      return await fn(i);
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError;
}
`,
    visibleTest: `import test from "node:test";
import assert from "node:assert/strict";
import { retryWithPredicate } from "../src/index.mjs";

test("retryWithPredicate stops immediately on non-retryable error", async () => {
  let callCount = 0;
  const nonRetryable = new Error("404 Not Found");
  nonRetryable.status = 404;

  await assert.rejects(
    async () => {
      await retryWithPredicate(
        async () => {
          callCount++;
          throw nonRetryable;
        },
        {
          maxRetries: 3,
          shouldRetry: (err) => err.status >= 500,
        }
      );
    },
    /404/
  );

  // Should have failed on attempt 1 without repeating 3 times
  assert.equal(callCount, 1);
});
`,
    hiddenTest: `import test from "node:test";
import assert from "node:assert/strict";
import { retryWithPredicate } from "../src/index.mjs";

test("hidden: retries retryable errors up to maxRetries then succeeds or throws", async () => {
  let attempts = 0;
  const result = await retryWithPredicate(
    async () => {
      attempts++;
      if (attempts < 3) {
        const err = new Error("503 Unavailable");
        err.status = 503;
        throw err;
      }
      return "success";
    },
    { maxRetries: 3, shouldRetry: (err) => err.status >= 500 }
  );
  assert.equal(result, "success");
  assert.equal(attempts, 3);
});
`
  },
  {
    id: "fixture-12-event-emitter",
    title: "Safe event emitter listener removal",
    task: "Fix EventEmitter in src/index.mjs so that calling off() from inside a listener callback does not cause subsequent listeners in the same emit() cycle to be skipped.",
    memory: "Event emitter convention: In emit(event, ...args), copy/slice the listeners array before iterating (e.g. const list = [...(this.events[event] || [])]). This prevents index mutations during iteration.",
    buggyCode: `export class EventEmitter {
  constructor() {
    this.events = {};
  }
  on(event, listener) {
    if (!this.events[event]) this.events[event] = [];
    this.events[event].push(listener);
  }
  off(event, listener) {
    if (!this.events[event]) return;
    const idx = this.events[event].indexOf(listener);
    if (idx !== -1) this.events[event].splice(idx, 1);
  }
  emit(event, ...args) {
    // BUG: iterates directly over mutable array, so if listener calls off(), next listener is skipped
    const listeners = this.events[event] || [];
    for (let i = 0; i < listeners.length; i++) {
      listeners[i](...args);
    }
  }
}
`,
    visibleTest: `import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "../src/index.mjs";

test("EventEmitter does not skip listeners when one unregisters itself during emit", () => {
  const ee = new EventEmitter();
  const called = [];
  const listener1 = () => {
    called.push("l1");
    ee.off("test", listener1);
  };
  const listener2 = () => {
    called.push("l2");
  };

  ee.on("test", listener1);
  ee.on("test", listener2);

  ee.emit("test");
  assert.deepEqual(called, ["l1", "l2"]);
});
`,
    hiddenTest: `import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "../src/index.mjs";

test("hidden: handles multiple listeners, arguments, and subsequent emits correctly", () => {
  const ee = new EventEmitter();
  const log = [];
  const fnA = (v) => log.push("A:" + v);
  const fnB = (v) => log.push("B:" + v);

  ee.on("data", fnA);
  ee.on("data", fnB);
  ee.emit("data", 1);
  assert.deepEqual(log, ["A:1", "B:1"]);

  ee.off("data", fnA);
  ee.emit("data", 2);
  assert.deepEqual(log, ["A:1", "B:1", "B:2"]);
});
`
  }
];

async function main() {
  await mkdir(fixturesDir, { recursive: true });
  for (const f of FIXTURES) {
    const dir = path.join(fixturesDir, f.id);
    await mkdir(path.join(dir, "src"), { recursive: true });
    await mkdir(path.join(dir, "test"), { recursive: true });

    await writeFile(path.join(dir, "src", "index.mjs"), f.buggyCode);
    await writeFile(path.join(dir, "test", "test.mjs"), f.visibleTest);
    await writeFile(path.join(dir, "test", "hidden.test.mjs"), f.hiddenTest);
    await writeFile(
      path.join(dir, "package.json"),
      JSON.stringify(
        {
          name: f.id,
          version: "1.0.0",
          type: "module",
          scripts: {
            test: "node --test test/test.mjs",
            "test:hidden": "node --test test/hidden.test.mjs",
            "test:all": "node --test test/*.mjs"
          }
        },
        null,
        2
      )
    );
    await writeFile(
      path.join(dir, "metadata.json"),
      JSON.stringify(
        {
          id: f.id,
          title: f.title,
          task: f.task,
          memory: f.memory
        },
        null,
        2
      )
    );
    console.log("Fixture created: " + f.id + " (" + f.title + ")");
  }
  console.log("All 12 fixtures initialized successfully.");
}

main().catch(console.error);
