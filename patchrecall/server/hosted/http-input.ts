import type { IncomingMessage } from "node:http";

export class RequestError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); }
}

export async function readJson(req: IncomingMessage, limit = 65_536): Promise<unknown> {
  if (req.headers["content-type"]?.split(";")[0].trim() !== "application/json") throw new RequestError(415, "json_required");
  if (req.headers["content-encoding"] && req.headers["content-encoding"] !== "identity") throw new RequestError(415, "encoding_not_supported");
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > limit) { req.resume(); throw new RequestError(413, "request_too_large"); }
    chunks.push(bytes);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw new RequestError(400, "invalid_json"); }
}
