import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { request } from "node:https";
import path from "node:path";
import { promisify } from "node:util";

/** Own a fresh certificate scoped to the isolated test listener. */
export async function createLoopbackCertificate(directory: string) {
  const certPath = path.join(directory, "cert.pem"), keyPath = path.join(directory, "key.pem");
  const openssl = process.platform === "win32" ? path.join(process.env.ProgramFiles ?? "C:\\Program Files", "Git", "usr", "bin", "openssl.exe") : "openssl";
  await promisify(execFile)(openssl, ["req", "-x509", "-newkey", "rsa:2048", "-sha256", "-nodes", "-days", "1", "-subj", "/CN=127.0.0.1",
    "-addext", "subjectAltName=IP:127.0.0.1", "-keyout", keyPath, "-out", certPath], { timeout: 15_000, windowsHide: true });
  const [key, cert] = await Promise.all([readFile(keyPath), readFile(certPath)]);
  return { key, cert, certPath };
}

/** Trust the fixture CA for this connection only. */
export function nativeTransport(ca: Buffer): typeof fetch {
  return async (input, init) => new Promise<Response>((resolve, reject) => {
    const req = request(String(input), { ca, method: init?.method, headers: Object.fromEntries(new Headers(init?.headers)), signal: init?.signal ?? undefined, agent: false }, res => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => {
        const headers = new Headers();
        for (const [name, values] of Object.entries(res.headersDistinct)) for (const value of values ?? []) headers.append(name, value);
        resolve(new Response(Buffer.concat(chunks), { status: res.statusCode, headers }));
      });
      res.on("error", reject);
    });
    req.on("error", reject);
    const body = init?.body;
    req.end(body instanceof ArrayBuffer ? Buffer.from(body) : typeof body === "string" ? body : undefined);
  });
}
