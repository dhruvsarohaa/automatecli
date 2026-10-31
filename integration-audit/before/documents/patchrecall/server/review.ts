import { createHash } from "node:crypto";
import type { Finding } from "./types";

export const GREPTILE_CONTRACT_VERSION = "3.6.2";

export function greptileAccountReady(code: number, output: string) {
  return code === 0 && Boolean(output.trim()) && !/not signed in|not authenticated|unauthenticated|login required/i.test(output);
}

export interface ParseReviewOptions {
  expectedSha?: string;
}

export function parseReview(output: string, options?: ParseReviewOptions): { findings: Finding[]; raw: unknown; contractVersion: string } {
  const text = output.trim();
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error("Greptile did not return valid JSON. The raw response is preserved; update the adapter for this CLI version.");
  }
  const obj = raw as Record<string, unknown> | null;
  const data = obj && typeof obj === "object" ? (obj.data as Record<string, unknown> | undefined) : undefined;
  const review = obj && typeof obj === "object" ? (obj.review as Record<string, unknown> | undefined) : undefined;

  // Verify commit identity if provided
  if (options?.expectedSha) {
    const rawSha = (obj?.headSha ?? obj?.head_sha ?? obj?.commit ?? review?.headSha ?? review?.commit ?? data?.headSha ?? data?.commit);
    if (typeof rawSha === "string" && rawSha.trim()) {
      const respSha = rawSha.trim().toLowerCase();
      const expSha = options.expectedSha.trim().toLowerCase();
      if (!respSha.startsWith(expSha) && !expSha.startsWith(respSha)) {
        throw new Error(`Greptile review response is for commit ${respSha}, expected ${expSha}.`);
      }
    }
  }

  // Affirmative status verification: all reported statuses must be recognized completed states
  const statuses = [obj?.status, review?.status, data?.status]
    .filter((s): s is string => typeof s === "string")
    .map(s => s.toLowerCase());
  
  const completedStatuses = new Set(["completed", "complete", "success", "ok"]);
  for (const s of statuses) {
    if (!completedStatuses.has(s)) {
      throw new Error(`Greptile returned review status ${s}; it is not a completed review.`);
    }
  }

  // Collect candidate finding/comment arrays
  const candidateArrays = [
    Array.isArray(raw) ? raw : undefined,
    obj?.findings,
    obj?.comments,
    review?.findings,
    review?.comments,
    data?.findings,
    data?.comments
  ].filter((a): a is unknown[] => Array.isArray(a));

  if (!candidateArrays.length) {
    throw new Error("Unrecognized Greptile JSON: no findings/comments array. No clean-review claim was made. Inspect the preserved response and adjust the adapter.");
  }

  // Combine non-empty candidate arrays to ensure competing populated arrays are not discarded
  const populatedArrays = candidateArrays.filter(arr => arr.length > 0);
  const entries: unknown[] = populatedArrays.length > 0
    ? populatedArrays.flatMap(arr => arr)
    : candidateArrays[0];

  // Map and deduplicate findings by unique signature (id or file+line+body)
  const seen = new Set<string>();
  const findings: Finding[] = [];

  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index];
    if (!entry || typeof entry !== "object") {
      throw new Error(`Invalid finding ${index + 1}.`);
    }
    const item = entry as Record<string, unknown>;
    const body = item.body ?? item.message ?? item.description ?? item.content;
    if (typeof body !== "string" || !body.trim()) {
      throw new Error(`Finding ${index + 1} has no readable text.`);
    }
    const location = (item.location || {}) as Record<string, unknown>;
    const file = String(item.file ?? item.path ?? item.filePath ?? item.filepath ?? location.path ?? location.file ?? "Repository");
    const number = item.line ?? item.lineNumber ?? item.line_number ?? item.startLine ?? location.line;
    const line = Number.isFinite(Number(number)) && Number(number) > 0 ? Number(number) : undefined;
    const severity = String(item.severity ?? item.priority ?? "review");
    const id = String(item.id ?? createHash("sha256").update(`${file}:${line ?? 0}:${body}`).digest("hex").slice(0, 16));

    const dedupeKey = `${file}:${line ?? 0}:${body}`;
    if (!seen.has(dedupeKey)) {
      seen.add(dedupeKey);
      findings.push({ id, file, line, severity, body });
    }
  }

  return { findings, raw, contractVersion: GREPTILE_CONTRACT_VERSION };
}
