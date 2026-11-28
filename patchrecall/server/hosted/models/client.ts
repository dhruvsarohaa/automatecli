import { z } from "zod";
import type { SecretResolver, ModelClient } from "../../ports";
import { scopeSchema, type ProtocolScope } from "../../protocol";
import { HostedModelError, type HostedModelErrorCode } from "./errors";
import { hostedEvent } from "../operations";
import { HostedModelRouteRegistry, type HostedModelRoute } from "./registry";
import { isPublicModelAddress, pinnedHttpsModelTransport, systemModelDns, withinModelSignal, type ModelDnsLookup, type ModelTransport, type ModelTransportResponse } from "./network";

export type HostedModelSecretRequest = Readonly<{ scope: ProtocolScope; routeId: string; provider: HostedModelRoute["provider"]; reference: Readonly<{ id: string; version: number; purpose: "model" }> }>;
/** Bridge to a fresh, route-bound scoped vault resolver. No repository/check
 * secret, user-provided secret reference or process-global environment is used. */
export interface HostedModelSecretResolver { resolve(request: HostedModelSecretRequest, signal: AbortSignal): Promise<string | undefined>; }
export type HostedModelUsage = { status: "reported"; inputTokens: number; outputTokens: number } | { status: "unknown" };
export interface HostedModelMeter {
  start(scope: ProtocolScope, route: HostedModelRoute): Promise<{ report(usage: HostedModelUsage): Promise<void> }>;
}
/** Operator-configured route, outcome and elapsed time only: no scope, prompt, credential, provider address or token data. */
export type HostedModelTiming = Readonly<{ routeId: string; outcome: "ok" | HostedModelErrorCode; durationMs: number; providerMs?: number }>;
export type HostedModelResult = Readonly<{ text: string; usage: HostedModelUsage; routeId: string; model: string; modelVersion: string }>;
export type HostedModelInput = Readonly<{ routeId: string; scope: ProtocolScope; prompt: string; maxOutputTokens?: number; signal?: AbortSignal }>;
const inputSchema = z.strictObject({ routeId: z.string().min(1).max(128), scope: scopeSchema, prompt: z.string().min(1).max(1_048_576), maxOutputTokens: z.number().int().min(1).max(100_000).optional() });
const responseSchema = z.object({ choices: z.array(z.object({ message: z.object({ content: z.string().min(1) }), finish_reason: z.literal("stop") })).length(1) });
const usageSchema = z.object({ prompt_tokens: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER), completion_tokens: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER), total_tokens: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional() })
  .refine(value => value.total_tokens === undefined || value.total_tokens === value.prompt_tokens + value.completion_tokens);

async function readResponse(response: ModelTransportResponse, limit: number, signal: AbortSignal): Promise<unknown> {
  const iterator = response.body[Symbol.asyncIterator]();
  try {
    if (response.status >= 300 && response.status < 400) throw new HostedModelError("redirect_denied");
    if (response.status !== 200) throw new HostedModelError("provider_unavailable");
    const encoding = response.headers["content-encoding"], contentType = response.headers["content-type"], contentLength = response.headers["content-length"];
    if ((encoding !== undefined && encoding !== "identity") || typeof contentType !== "string" || !/^application\/(?:[a-z0-9.+-]+\+)?json(?:\s*;|$)/i.test(contentType)) throw new HostedModelError("response_invalid");
    if (contentLength !== undefined && (typeof contentLength !== "string" || !/^\d+$/.test(contentLength) || Number(contentLength) > limit)) throw new HostedModelError("response_too_large");
    const chunks: Uint8Array[] = []; let bytes = 0;
    for (;;) {
      const next = await withinModelSignal(() => iterator.next(), signal);
      if (next.done) break;
      if (!(next.value instanceof Uint8Array)) throw new HostedModelError("response_invalid");
      bytes += next.value.byteLength;
      if (bytes > limit) throw new HostedModelError("response_too_large");
      chunks.push(next.value);
    }
    if (contentLength !== undefined && Number(contentLength) !== bytes) throw new HostedModelError("response_invalid");
    try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, bytes))); }
    catch { throw new HostedModelError("response_invalid"); }
  } finally { void iterator.return?.().catch(() => {}); }
}

/** A foundation primitive for a trusted future gateway. Construction has no
 * endpoint default, inference startup, request retry or API admission effect. */
export class HostedModelClient {
  constructor(private readonly registry: HostedModelRouteRegistry = new HostedModelRouteRegistry(),
    private readonly options: { secrets?: HostedModelSecretResolver; lookup?: ModelDnsLookup; meter?: HostedModelMeter; testTransport?: ModelTransport; observe?: (timing: HostedModelTiming) => void } = {}) {}

  async generate(value: HostedModelInput): Promise<HostedModelResult> {
    if (!value || typeof value !== "object") throw new HostedModelError("request_invalid");
    const { signal: callerSignal, ...wire } = value;
    const parsed = inputSchema.safeParse(wire);
    if (!parsed.success || (callerSignal !== undefined && !(callerSignal instanceof AbortSignal))) throw new HostedModelError("request_invalid");
    const input = parsed.data, approved = this.registry.get(input.routeId), maxTokens = input.maxOutputTokens ?? approved.maxOutputTokens;
    if (!this.options.testTransport && !this.options.meter) throw new HostedModelError("metering_unavailable");
    if (maxTokens > approved.maxOutputTokens) throw new HostedModelError("request_invalid");
    const body = Buffer.from(JSON.stringify({ model: approved.model, messages: [{ role: "user", content: input.prompt }], max_tokens: maxTokens, stream: false }));
    if (body.byteLength > approved.maxRequestBytes) throw new HostedModelError("request_invalid");
    const controller = new AbortController(), abort = () => controller.abort();
    callerSignal?.addEventListener("abort", abort, { once: true }); if (callerSignal?.aborted) controller.abort();
    const timeout = setTimeout(abort, approved.timeoutMilliseconds);
    const startedAt = performance.now();
    let outcome: HostedModelTiming["outcome"] = "provider_unavailable", providerStartedAt: number | undefined, providerMs: number | undefined;
    try {
      const addresses = await withinModelSignal(() => (this.options.lookup ?? systemModelDns)(approved.hostname, controller.signal), controller.signal);
      if (!Array.isArray(addresses) || !addresses.length || addresses.length > 32 || addresses.some(record => !record || !isPublicModelAddress(record.address) || record.family !== (record.address.includes(":") ? 6 : 4))) throw new HostedModelError("address_denied");
      const selected = Object.freeze({ ...addresses[0] });
      let secret: string | undefined;
      if (approved.secret) {
        if (!this.options.secrets) throw new HostedModelError("secret_unavailable");
        try { secret = await withinModelSignal(() => this.options.secrets!.resolve({ scope: input.scope, routeId: approved.id, provider: approved.provider, reference: { ...approved.secret!, purpose: "model" } }, controller.signal), controller.signal); }
        catch (error) { if (controller.signal.aborted) throw new HostedModelError("request_aborted"); throw new HostedModelError("secret_unavailable"); }
        if (!secret || secret.length > 8192 || !/^[\x21-\x7e]+$/.test(secret)) throw new HostedModelError("secret_unavailable");
      }
      const headers: Record<string, string> = { "Content-Type": "application/json", Accept: "application/json", "Accept-Encoding": "identity", "Content-Length": String(body.byteLength) };
      if (secret) headers.Authorization = `Bearer ${secret}`;
      const accounting = await withinModelSignal(async () => {
        try { return await this.options.meter?.start(input.scope, approved); }
        catch { throw new HostedModelError("metering_unavailable"); }
      }, controller.signal);
      providerStartedAt = performance.now();
      const response = await withinModelSignal(() => (this.options.testTransport ?? pinnedHttpsModelTransport)({ hostname: approved.hostname, host: approved.host, port: approved.port, path: approved.path,
        address: selected.address, family: selected.family, headers, body, maxResponseBytes: approved.maxResponseBytes, signal: controller.signal }), controller.signal);
      const data = await readResponse(response, approved.maxResponseBytes, controller.signal);
      providerMs = Math.round(performance.now() - providerStartedAt);
      const parsedUsage = usageSchema.safeParse(data && typeof data === "object" ? (data as Record<string, unknown>).usage : undefined);
      const usage: HostedModelUsage = parsedUsage.success ? { status: "reported", inputTokens: parsedUsage.data.prompt_tokens, outputTokens: parsedUsage.data.completion_tokens } : { status: "unknown" };
      await withinModelSignal(async () => {
        try { await accounting?.report(usage); }
        catch { throw new HostedModelError("metering_unavailable"); }
      }, controller.signal);
      const result = responseSchema.safeParse(data);
      if (!result.success || !result.data.choices[0].message.content.trim()) throw new HostedModelError("response_invalid");
      const text = result.data.choices[0].message.content;
      if (secret && text.includes(secret)) throw new HostedModelError("response_invalid");
      outcome = "ok";
      return { text, usage, routeId: approved.id, model: approved.model, modelVersion: approved.modelVersion };
    } catch (error) {
      const failure = error instanceof HostedModelError ? error : new HostedModelError(controller.signal.aborted ? "request_aborted" : "provider_unavailable");
      outcome = failure.code;
      throw failure;
    } finally {
      clearTimeout(timeout); callerSignal?.removeEventListener("abort", abort);
      if (providerStartedAt !== undefined && providerMs === undefined) providerMs = Math.round(performance.now() - providerStartedAt);
      const timing: HostedModelTiming = { routeId: approved.id, outcome, durationMs: Math.round(performance.now() - startedAt), ...(providerMs === undefined ? {} : { providerMs }) };
      try { (this.options.observe ?? (value => hostedEvent("model_request", value)))(timing); } catch { /* Telemetry never changes the request outcome. */ }
    }
  }

  /** Compatibility is explicitly bound by the trusted caller; legacy Settings
   * endpoints and credential callbacks never choose this client's destination. */
  boundModelClient(routeId: string, scope: ProtocolScope): ModelClient {
    this.registry.get(routeId); const binding = scopeSchema.parse(scope);
    return { generate: async (_settings, prompt, signal, options) => (await this.generate({ routeId, scope: binding, prompt, signal, maxOutputTokens: options?.maxTokens })).text };
  }
}

/** A fresh existing SecretResolver can be created for each exact route request by
 * the service's authenticated grant layer. This adapter never supplies its own grants. */
export function hostedModelSecretBridge(bind: (request: HostedModelSecretRequest) => Promise<SecretResolver> | SecretResolver): HostedModelSecretResolver {
  return { resolve: async (request, signal) => withinModelSignal(async () => (await bind(request)).resolve(request.reference.id), signal) };
}
