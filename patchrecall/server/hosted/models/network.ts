import { lookup } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { HostedModelError } from "./errors";

export type ModelAddress = Readonly<{ address: string; family: 4 | 6 }>;
export type ModelDnsLookup = (hostname: string, signal: AbortSignal) => Promise<readonly ModelAddress[]>;
export type PinnedModelRequest = Readonly<{ hostname: string; host: string; port: number; path: string; address: string; family: 4 | 6;
  headers: Readonly<Record<string, string>>; body: Uint8Array; maxResponseBytes: number; signal: AbortSignal }>;
export type ModelTransportResponse = Readonly<{ status: number; headers: Readonly<Record<string, string | string[] | undefined>>; body: AsyncIterable<Uint8Array> }>;
export type ModelTransport = (request: PinnedModelRequest) => Promise<ModelTransportResponse>;

/** Conservative global-unicast policy. Special-use/tunnel/documentation ranges
 * are denied even when a particular address might have a globally routed use. */
export function isPublicModelAddress(address: string): boolean {
  if (typeof address !== "string" || address.includes("%")) return false;
  const family = isIP(address);
  if (family === 4) {
    const [a, b, c] = address.split(".").map(Number);
    return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && ((b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99) || b === 168)) ||
      (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) || (a === 203 && b === 0 && c === 113));
  }
  if (family !== 6 || address.includes(".")) return false;
  const halves = address.toLowerCase().split("::"), left = halves[0] ? halves[0].split(":") : [], right = halves[1] ? halves[1].split(":") : [];
  const words = [...left, ...Array(8 - left.length - right.length).fill("0"), ...right].map(part => Number.parseInt(part, 16));
  const [first, second] = words;
  return (first & 0xe000) === 0x2000 && !(first === 0x2001 && (second < 0x0200 || second === 0x0db8)) && first !== 0x2002 && first !== 0x3ffe && !(first === 0x3fff && second < 0x1000);
}

export async function withinModelSignal<T>(operation: () => Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) throw new HostedModelError("request_aborted");
  let onAbort: () => void = () => {};
  const aborted = new Promise<never>((_, reject) => { onAbort = () => reject(new HostedModelError("request_aborted")); signal.addEventListener("abort", onAbort, { once: true }); });
  try { return await Promise.race([Promise.resolve().then(operation), aborted]); }
  finally { signal.removeEventListener("abort", onAbort); }
}
export const systemModelDns: ModelDnsLookup = async (hostname, signal) => {
  const answers = await withinModelSignal(() => lookup(hostname, { all: true, verbatim: true }), signal);
  return answers.map(record => ({ address: record.address, family: record.family as 4 | 6 }));
};

/** Native HTTPS uses a numeric, validated destination and original-host SNI/Host.
 * It never calls global fetch, follows redirects, consults proxy env vars, reuses
 * a pooled connection or performs a second hostname lookup. */
export const pinnedHttpsModelTransport: ModelTransport = async input => {
  if (!isPublicModelAddress(input.address) || isIP(input.address) !== input.family) throw new HostedModelError("address_denied");
  return new Promise<ModelTransportResponse>((resolve, reject) => {
    try {
      const request = httpsRequest({ protocol: "https:", hostname: input.address, family: input.family, port: input.port, path: input.path,
        servername: input.hostname, headers: { ...input.headers, Host: input.host }, method: "POST", rejectUnauthorized: true,
        maxHeaderSize: 16_384, agent: false, signal: input.signal }, response => {
          resolve({ status: response.statusCode ?? 0, headers: response.headers, body: response });
        });
      request.once("error", () => reject(new HostedModelError(input.signal.aborted ? "request_aborted" : "provider_unavailable")));
      request.end(input.body);
    } catch { reject(new HostedModelError(input.signal.aborted ? "request_aborted" : "provider_unavailable")); }
  });
};
