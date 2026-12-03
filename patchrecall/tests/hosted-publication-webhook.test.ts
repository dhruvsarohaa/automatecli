import test from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { PublicationError, PublicationWebhookService, verifyPublicationWebhook } from "../server/hosted/publication";

const denied = (code: string) => (error: unknown) => error instanceof PublicationError && error.code === code;
const key = randomBytes(32), raw = Buffer.from('{"action":"deleted","installation":{"id":123}}');
const headers = (bytes = raw, signingKey = key) => ({ signatures: [`sha256=${createHmac("sha256", signingKey).update(bytes).digest("hex")}`], deliveryIds: [randomUUID()], eventNames: ["installation"] });
test("webhook checks a single bounded signature against exact bytes before parsing", () => {
  const value = verifyPublicationWebhook(headers(), raw, key); assert.equal(value.body.action, "deleted"); assert.equal(value.digest.length, 64);
  assert.throws(() => verifyPublicationWebhook(headers(), Buffer.concat([raw, Buffer.from(" ")]), key), denied("access_denied"));
  assert.throws(() => verifyPublicationWebhook(headers(), raw, randomBytes(32)), denied("access_denied"));
  const malformed = Buffer.from("{invalid-json"); assert.throws(() => verifyPublicationWebhook(headers(raw), malformed, key), denied("access_denied"));
  assert.throws(() => verifyPublicationWebhook(headers(malformed), malformed, key), denied("invalid_input"));
});
test("webhook rejects duplicate headers, noncanonical signatures, oversize and invalid UTF-8", () => {
  const good = headers();
  for (const changed of [{ ...good, signatures: [...good.signatures, ...good.signatures] }, { ...good, deliveryIds: [] }, { ...good, eventNames: ["installation", "ping"] }, { ...good, signatures: [good.signatures[0].toUpperCase()] }, { ...good, deliveryIds: ["not-a-uuid"] }, { ...good, eventNames: ["../../private"] }]) assert.throws(() => verifyPublicationWebhook(changed, raw, key), denied("access_denied"));
  assert.throws(() => verifyPublicationWebhook(headers(), Buffer.alloc(65537), key), denied("access_denied"));
  for (const bytes of [Buffer.from("[]"), Buffer.from("null"), Buffer.from("true"), Buffer.from([0x7b, 0x22, 0x78, 0x22, 0x3a, 0x22, 0xff, 0x22, 0x7d])]) assert.throws(() => verifyPublicationWebhook(headers(bytes), bytes, key), denied("invalid_input"));
});
test("closed webhook instances refuse the now-known zero-key signature before any DB access", async () => {
  const service = new PublicationWebhookService({} as Pool, key); service.close(); service.close();
  await assert.rejects(service.receive(headers(raw, Buffer.alloc(32)), raw), denied("access_denied"));
  assert.throws(() => new PublicationWebhookService({} as Pool, Buffer.alloc(31)), denied("invalid_input"));
});
