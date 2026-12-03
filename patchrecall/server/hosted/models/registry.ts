import { isIP } from "node:net";
import { z } from "zod";
import { identitySchema, jobEnvelopeSchema, secretReferenceSchema, type JobEnvelope } from "../../protocol";
import { HostedModelError } from "./errors";

const routeSchema = z.strictObject({
  id: identitySchema,
  provider: z.enum(["openai", "openrouter", "compatible"]),
  endpoint: z.string().min(1).max(2048),
  model: z.string().min(1).max(200).refine(value => !/[\x00-\x1f\x7f]/.test(value)),
  modelVersion: z.string().min(1).max(200).refine(value => !/[\x00-\x1f\x7f]/.test(value)),
  secret: secretReferenceSchema.refine(value => value.purpose === "model").optional(),
  timeoutMilliseconds: z.number().int().min(100).max(120_000).default(30_000),
  maxRequestBytes: z.number().int().min(128).max(1_048_576).default(65_536),
  maxResponseBytes: z.number().int().min(128).max(1_048_576).default(262_144),
  maxOutputTokens: z.number().int().min(1).max(100_000).default(1024),
});
export type HostedModelRouteInput = z.input<typeof routeSchema>;
export type HostedModelRoute = Readonly<z.output<typeof routeSchema> & { hostname: string; port: number; path: string; host: string }>;

function route(value: unknown): HostedModelRoute {
  try {
    const record = routeSchema.parse(value), url = new URL(record.endpoint);
    const rawPath = /^https:\/\/[^/?#]+(\/[^?#]*)$/.exec(record.endpoint)?.[1];
    const hostname = url.hostname;
    if (!/^[\x21-\x7e]+$/.test(record.endpoint) || record.endpoint.includes("@") || url.protocol !== "https:" || url.username || url.password || url.search || url.hash || !rawPath || url.pathname !== rawPath ||
      !/^\/[A-Za-z0-9._~/-]*$/.test(rawPath) || rawPath.split("/").some(part => part === "." || part === "..") ||
      hostname.length > 253 || isIP(hostname.replace(/^\[|\]$/g, "")) ||
      !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/.test(hostname) ||
      /(?:^|\.)(?:localhost|local|internal|lan|home)$/.test(hostname)) throw new HostedModelError("route_denied");
    const secret = record.secret && Object.freeze({ ...record.secret });
    return Object.freeze({ ...record, ...(secret ? { secret } : {}), endpoint: url.href, hostname, port: Number(url.port || 443), path: url.pathname, host: url.host });
  } catch { throw new HostedModelError("route_denied"); }
}

/** Only operator-supplied routes exist. No environment, Ollama, default provider,
 * wildcard host, user endpoint, discovery URL or paid fallback is consulted. */
export class HostedModelRouteRegistry {
  private readonly routes = new Map<string, HostedModelRoute>();
  constructor(records: readonly HostedModelRouteInput[] = []) {
    if (!Array.isArray(records) || records.length > 32) throw new HostedModelError("route_denied");
    for (const value of records) {
      const approved = route(value);
      if (this.routes.has(approved.id)) throw new HostedModelError("route_denied");
      this.routes.set(approved.id, approved);
    }
  }
  get(id: string): HostedModelRoute {
    if (!identitySchema.safeParse(id).success || !this.routes.has(id)) throw new HostedModelError("route_denied");
    return this.routes.get(id)!;
  }
  /** A future authenticated admission layer must still check identity, budget and
   * sharing consent. This guard does not enable cloud jobs or their secret/artifact
   * admission; those inputs remain denied until an explicit policy is implemented. */
  forJob(value: unknown): HostedModelRoute {
    const parsed = jobEnvelopeSchema.safeParse(value);
    if (!parsed.success) throw new HostedModelError("admission_denied");
    const job: JobEnvelope = parsed.data;
    if (job.assignment.mode !== "cloud" || job.snapshot.source.kind !== "remote" || job.settings.modelRoute.provider === "ollama" ||
      job.policy.sourceSharing !== "approved-source" || job.secretReferences.length || job.inputArtifacts.length || job.settings.modelRoute.secretRef) throw new HostedModelError("admission_denied");
    const approved = this.get(job.settings.modelRoute.id);
    if (approved.provider !== job.settings.modelRoute.provider || approved.model !== job.settings.modelRoute.model || approved.modelVersion !== job.settings.modelRoute.modelVersion) throw new HostedModelError("admission_denied");
    return approved;
  }
}
