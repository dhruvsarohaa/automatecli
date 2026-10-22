import { createHash } from "node:crypto";
import type { Finding } from "./types";

export function greptileAccountReady(code: number, output: string) {
  return code === 0 && Boolean(output.trim()) && !/not signed in|not authenticated|unauthenticated|login required/i.test(output);
}

export function parseReview(output: string): { findings: Finding[]; raw: unknown } {
  const text = output.trim();
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw new Error("Greptile did not return valid JSON. The raw response is preserved; update the adapter for this CLI version."); }
  const obj = raw as Record<string, unknown> | null;
  const data = obj && typeof obj === "object" ? (obj.data as Record<string, unknown> | undefined) : undefined;
  const review = obj && typeof obj === "object" ? (obj.review as Record<string, unknown> | undefined) : undefined;
  const statuses = [obj?.status, review?.status, data?.status]
    .filter((s): s is string => typeof s === "string")
    .map(s => s.toLowerCase());
  const notCompleted = ["pending", "queued", "running", "processing", "in_progress", "failed", "error", "cancelled", "canceled"];
  for (const s of statuses) {
    if (notCompleted.includes(s)) {
      throw new Error(`Greptile returned review status ${s}; it is not a completed review.`);
    }
  }
  const candidateArrays = [Array.isArray(raw) ? raw : undefined, obj?.findings, obj?.comments, review?.findings, review?.comments, data?.findings, data?.comments].filter(Array.isArray) as unknown[][];
  if (!candidateArrays.length) throw new Error("Unrecognized Greptile JSON: no findings/comments array. No clean-review claim was made. Inspect the preserved response and adjust the adapter.");
  const entries = candidateArrays.find(arr => arr.length > 0) ?? candidateArrays[0];
  const findings = entries.map((entry, index) => {
    if (!entry || typeof entry !== "object") throw new Error(`Invalid finding ${index + 1}.`);
    const item = entry as Record<string, unknown>;
    const body = item.body ?? item.message ?? item.description ?? item.content;
    if (typeof body !== "string" || !body.trim()) throw new Error(`Finding ${index + 1} has no readable text.`);
    const location = (item.location || {}) as Record<string, unknown>;
    const file = String(item.file ?? item.path ?? item.filePath ?? item.filepath ?? location.path ?? location.file ?? "Repository");
    const number = item.line ?? item.lineNumber ?? item.line_number ?? item.startLine ?? location.line;
    return { id: String(item.id ?? createHash("sha256").update(`${file}:${body}`).digest("hex").slice(0, 16)),
      file, line: Number.isFinite(Number(number)) && Number(number) > 0 ? Number(number) : undefined,
      severity: String(item.severity ?? item.priority ?? "review"), body };
  });
  return { findings, raw };
}
