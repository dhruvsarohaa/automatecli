/** Presentation only. The original record is still rendered verbatim in its disclosure. */
export function memoryRecordPreview(body: string): { text: string; structured: boolean; qualification?: string } {
  const fallback = { text: body.slice(0, 340) + (body.length > 340 ? "…" : ""), structured: false };
  // The repository explorer prefixes its JSON with this provenance statement.
  // Do not search arbitrary documents/code for an embedded JSON object.
  const prefix = body.match(/^Engineering interpretation, segment \d+\. Not verified behavior\.\r?\n/);
  const candidate = (prefix ? body.slice(prefix[0].length) : body).trim();
  if (!candidate.startsWith("{")) return fallback;
  try {
    const value: unknown = JSON.parse(candidate);
    if (!value || typeof value !== "object" || Array.isArray(value)) return fallback;
    const responsibility = (value as Record<string, unknown>).responsibility;
    if (typeof responsibility !== "string" || !responsibility.trim()) return fallback;
    return { text: responsibility, structured: true, ...(prefix ? { qualification: prefix[0].trimEnd() } : {}) };
  } catch {
    return fallback;
  }
}
