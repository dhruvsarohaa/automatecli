import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";

export type ConsoleIdentityConfig = Readonly<{ mode: "auth0"; domain: string; clientId: string; audience: string }> | Readonly<{ mode: "token" }>;
type Manifest = { script: string; styles: string[] };
const types: Record<string, string> = { ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".woff2": "font/woff2", ".woff": "font/woff" };
const MAX_BYTES = 24 * 1024 * 1024;

/** Serves the prebuilt hosted console from memory. Only hashed, allow-listed asset names are reachable. */
export class ConsoleSite {
  private constructor(private readonly files: ReadonlyMap<string, Buffer>, private readonly manifest: Manifest, private readonly identity: ConsoleIdentityConfig) {}

  static async load(directory: string, identity: ConsoleIdentityConfig): Promise<ConsoleSite> {
    const assets = path.join(directory, "assets");
    const manifest = JSON.parse(await readFile(path.join(directory, "manifest.json"), "utf8")) as Manifest;
    const named = /^[A-Za-z0-9_-]+-[A-Za-z0-9]{8,}\.(?:js|css|woff2?)$/;
    if (!named.test(manifest.script) || !Array.isArray(manifest.styles) || !manifest.styles.every(name => named.test(name))) throw Error("The console manifest is invalid.");
    const files = new Map<string, Buffer>();
    let total = 0;
    for (const entry of await readdir(assets, { withFileTypes: true })) {
      if (!entry.isFile() || !named.test(entry.name)) continue;
      const bytes = await readFile(path.join(assets, entry.name));
      total += bytes.byteLength;
      if (total > MAX_BYTES) throw Error("The console bundle is larger than expected.");
      files.set(entry.name, bytes);
    }
    if (!files.has(manifest.script) || !manifest.styles.every(name => files.has(name))) throw Error("The console bundle is incomplete.");
    return new ConsoleSite(files, manifest, identity);
  }

  private policy() {
    const provider = this.identity.mode === "auth0" ? ` https://${this.identity.domain}` : "";
    return `default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'${provider}; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`;
  }

  /** Returns false for paths outside the console so the caller can route them elsewhere. */
  handle(req: IncomingMessage, res: ServerResponse): boolean {
    const pathname = (req.url ?? "/").split("?")[0];
    if (pathname !== "/" && pathname !== "/console" && !pathname.startsWith("/console/")) return false;
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("referrer-policy", "no-referrer");
    res.setHeader("cross-origin-opener-policy", "same-origin");
    if (req.method !== "GET" && req.method !== "HEAD") { res.writeHead(405, { allow: "GET, HEAD" }).end(); return true; }
    if (pathname === "/" || pathname === "/console") { res.writeHead(308, { location: "/console/", "cache-control": "no-store" }).end(); return true; }
    if (pathname === "/console/") {
      const html = `<!doctype html><html lang="en" data-theme="dark"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex, nofollow"><title>Hosted workspaces | AutomateCLI</title>${this.manifest.styles.map(name => `<link rel="stylesheet" href="/console/assets/${name}">`).join("")}</head><body><div id="console"></div><script type="module" src="/console/assets/${this.manifest.script}"></script></body></html>`;
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": this.policy() });
      res.end(req.method === "HEAD" ? undefined : html);
      return true;
    }
    if (pathname === "/console/config.json") {
      res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(req.method === "HEAD" ? undefined : JSON.stringify(this.identity));
      return true;
    }
    const name = pathname.startsWith("/console/assets/") ? pathname.slice("/console/assets/".length) : "";
    const bytes = this.files.get(name);
    if (!bytes) { res.writeHead(404, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" }).end("Not found\n"); return true; }
    res.writeHead(200, { "content-type": types[path.extname(name)] ?? "application/octet-stream", "cache-control": "public, max-age=31536000, immutable", "content-length": bytes.byteLength });
    res.end(req.method === "HEAD" ? undefined : bytes);
    return true;
  }
}
