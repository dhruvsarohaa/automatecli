import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { z } from "zod";
import { identitySchema, protocolDigest, sha256Schema } from "../protocol";
import type { DispatchClaim } from "../dispatch";
import type { HostedModelMeter, HostedModelRoute } from "./models";
import { assertSensitiveRole } from "./sensitive-transaction";

const whole = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const operation = z.strictObject({
  operationId: z.uuid(), jobId: z.uuid(), attemptId: z.uuid(), leaseId: z.uuid(), fence: whole.min(1),
  kind: z.enum(["model", "compute", "storage"]), sourceId: identitySchema,
  payer: z.enum(["platform", "customer", "none"]), maximumMicrounits: whole,
});
const receipt = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("model"), inputTokens: whole, outputTokens: whole }),
  z.strictObject({ kind: z.literal("compute"), elapsedMilliseconds: whole }),
  z.strictObject({ kind: z.literal("storage"), storedBytes: whole }),
]);
const settlement = z.discriminatedUnion("outcome", [
  z.strictObject({ outcome: z.literal("reported"), evidenceDigest: sha256Schema, platformMicrounits: whole, usage: receipt }),
  z.strictObject({ outcome: z.literal("confirmed_no_charge"), evidenceDigest: sha256Schema }),
]);
const usageTables = ["usage_budget_settings", "usage_tenant_caps", "usage_reservations", "usage_operations"];

/** Internal service capability. A successful begin grants one outbound attempt. */
export class PostgresUsageMeter {
  private constructor(private readonly pool: Pool) {}

  static async connect(pool: Pool): Promise<PostgresUsageMeter> {
    await assertSensitiveRole(pool, "automatecli_meter", usageTables);
    return new PostgresUsageMeter(pool);
  }

  async begin(value: z.input<typeof operation>): Promise<boolean> {
    const call = operation.parse(value);
    const result = await this.pool.query<{ accepted: boolean }>("SELECT automatecli.begin_usage_operation($1,$2,$3,$4,$5,$6,$7,$8,$9) AS accepted", [
      call.operationId, call.jobId, call.attemptId, call.leaseId, call.fence, call.kind, call.sourceId, call.payer, call.maximumMicrounits,
    ]);
    return result.rows[0].accepted;
  }

  async settle(jobId: string, operationId: string, value: z.input<typeof settlement>): Promise<boolean> {
    const proof = settlement.parse(value);
    const usage = proof.outcome === "reported" ? proof.usage : undefined;
    const result = await this.pool.query<{ accepted: boolean }>("SELECT automatecli.settle_usage_operation($1,$2,$3,$4,$5,$6,$7,$8,$9) AS accepted", [
      z.uuid().parse(operationId), z.uuid().parse(jobId), proof.outcome, proof.evidenceDigest, proof.outcome === "reported" ? proof.platformMicrounits : 0,
      usage?.kind === "model" ? usage.inputTokens : null, usage?.kind === "model" ? usage.outputTokens : null,
      usage?.kind === "compute" ? usage.elapsedMilliseconds : null, usage?.kind === "storage" ? usage.storedBytes : null,
    ]);
    return result.rows[0].accepted;
  }

  /** Unknown operations require a provider receipt or independent confirmation of no charge. */
  async unresolved(jobId: string): Promise<{ id: string; attemptId: string; kind: string; sourceId: string; startedAt: Date; maximumMicrounits: string }[]> {
    const result = await this.pool.query(`SELECT id,attempt_id AS "attemptId",kind,source_id AS "sourceId",
      started_at AS "startedAt",max_microunits::text AS "maximumMicrounits" FROM automatecli.usage_operations
      WHERE job_id=$1 AND outcome='unknown' ORDER BY started_at,id`, [z.uuid().parse(jobId)]);
    return result.rows;
  }
}

type ModelTariff = { payer: "customer" } | {
  payer: "platform"; maximumMicrounits: number; inputMicrounitsPerMillion: number; outputMicrounitsPerMillion: number;
};

/** Bind operator-supplied pricing to a single exact route and dispatcher claim. */
export function meterHostedModel(meter: PostgresUsageMeter, claim: DispatchClaim, route: HostedModelRoute, tariff: Readonly<ModelTariff>): HostedModelMeter {
  const expectedScope = protocolDigest(claim.job.scope);
  const assigned = claim.job.settings.modelRoute;
  if (assigned.id !== route.id || assigned.provider !== route.provider || assigned.model !== route.model || assigned.modelVersion !== route.modelVersion) {
    throw new Error("Model route differs from the sealed assignment.");
  }
  const routeIdentity = protocolDigest(route);
  const binding = { jobId: claim.jobId, attemptId: claim.attemptId, leaseId: claim.lease.id, fence: claim.lease.fencingToken };
  const payer = tariff.payer;
  const maximumMicrounits = tariff.payer === "platform" ? whole.min(1).parse(tariff.maximumMicrounits) : 0;
  const inputRate = tariff.payer === "platform" ? BigInt(whole.parse(tariff.inputMicrounitsPerMillion)) : 0n;
  const outputRate = tariff.payer === "platform" ? BigInt(whole.parse(tariff.outputMicrounitsPerMillion)) : 0n;
  return { async start(scope, selected) {
    const selectedIdentity = protocolDigest(selected);
    if (protocolDigest(scope) !== expectedScope || selectedIdentity !== routeIdentity) throw new Error("Model metering binding changed.");
    const operationId = randomUUID();
    if (!await meter.begin({ ...binding, operationId, kind: "model", sourceId: selected.id, payer, maximumMicrounits })) throw new Error("Model call was already recorded.");
    return { async report(usage) {
      if (usage.status !== "reported") return;
      const numerator = BigInt(usage.inputTokens) * inputRate + BigInt(usage.outputTokens) * outputRate;
      const cost = Number((numerator + 999999n) / 1000000n);
      const metrics = { kind: "model" as const, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens };
      await meter.settle(binding.jobId, operationId, { outcome: "reported", usage: metrics, platformMicrounits: cost,
        evidenceDigest: protocolDigest({ operationId, routeIdentity, metrics, cost }) });
    } };
  } };
}
