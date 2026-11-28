import { z } from "zod";
import { gitShaSchema, relativePathSchema, timestampSchema } from "./schemas";

const text = (maximum: number) => z.string().min(1).max(maximum).refine(value => Buffer.byteLength(value) <= maximum && !value.includes("\0"));
export const feedbackId = z.string().regex(/^[A-Za-z0-9_:-]{1,100}$/);
export const feedbackSelection = z.array(feedbackId).min(1).max(3).refine(ids => new Set(ids).size === ids.length);
const feedbackItem = z.strictObject({ id: feedbackId, kind: z.enum(["review", "inline", "comment"]), author: text(80), body: text(800),
  file: relativePathSchema.optional(), line: z.number().int().positive().max(10_000_000).optional(), at: timestampSchema });
const observation = z.strictObject({ repositoryId: z.string().regex(/^[1-9]\d{0,19}$/), pullNumber: z.number().int().positive().max(Number.MAX_SAFE_INTEGER), headSha: gitShaSchema });
export const providerFeedback = observation.extend({ installationId: z.string().regex(/^[1-9]\d{0,19}$/), complete: z.boolean(),
  items: z.array(feedbackItem.extend({ bot: z.boolean(), stale: z.boolean(), resolved: z.boolean(), commitSha: gitShaSchema.optional() })).max(32),
}).refine(value => new Set(value.items.map(item => item.id)).size === value.items.length);
export const publicationFeedback = observation.extend({ publicationId: z.uuid(), grantId: z.uuid(), projectId: z.uuid(), workspaceId: z.uuid(),
  items: z.array(feedbackItem.extend({ status: z.enum(["actionable", "resolved", "outdated", "unbound", "bot"]) })).max(32),
}).refine(value => new Set(value.items.map(item => item.id)).size === value.items.length);
export type ProviderFeedback = z.infer<typeof providerFeedback>;
export type PublicationFeedback = z.infer<typeof publicationFeedback>;
export const stagedFeedbackSource = observation.extend({ publicationId: z.uuid(), grantId: z.uuid(), ids: feedbackSelection });
export type StagedFeedbackSource = z.infer<typeof stagedFeedbackSource>;
