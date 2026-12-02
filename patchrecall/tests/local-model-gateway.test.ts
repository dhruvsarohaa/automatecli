import test from "node:test";
import assert from "node:assert/strict";
import { textMessage } from "../server/local-model-gateway";

test("plain text messages with LiteLLM placeholder fields pass through as role and content", () => {
  assert.deepEqual(textMessage({ role: "user", content: "hi", images: [], tool_calls: null, function_call: undefined }), { role: "user", content: "hi" });
  assert.deepEqual(textMessage({ role: "system", content: "rules", name: "aider" }), { role: "system", content: "rules" });
  assert.deepEqual(textMessage({ role: "assistant", content: null }), { role: "assistant", content: "" });
});

test("text split into typed parts is joined", () => {
  assert.deepEqual(textMessage({ role: "user", content: [{ type: "text", text: "a" }, { type: "text", text: "b" }] }), { role: "user", content: "ab" });
});

test("images, tool calls, tool results and non-text parts are still refused, naming the field", () => {
  assert.throws(() => textMessage({ role: "user", content: "x", images: ["aGk="] }), /\(images\)/);
  assert.throws(() => textMessage({ role: "assistant", content: "", tool_calls: [{ id: "1" }] }), /\(tool_calls\)/);
  assert.throws(() => textMessage({ role: "tool", content: "x", tool_call_id: "1" }), /unsupported role/);
  assert.throws(() => textMessage({ role: "user", content: [{ type: "image_url", image_url: { url: "x" } }] }), /non-text content part/);
  assert.throws(() => textMessage({ role: "user", content: 5 }), /\(content\)/);
});
