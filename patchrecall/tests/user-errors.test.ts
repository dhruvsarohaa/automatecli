import test from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { HttpStatusError } from "../server/retry";
import { CommandExecutionError } from "../server/process";
import { classifyFailure } from "../server/failure-classifier";
import { defaults } from "../server/store";
import { errorContext, explainError, technicalDetail } from "../server/user-errors";

const ollama = { step: "editing the code", model: "ollama_chat/qwen2.5-coder:7b", endpoint: "http://127.0.0.1:11434/v1", provider: "ollama" };

test("a bare TimeoutError names the step, model and host, and says what to do", () => {
  const timeout = new DOMException("The operation was aborted due to timeout", "TimeoutError");
  const text = explainError(timeout, ollama);
  assert.match(text, /While editing the code/);
  assert.match(text, /ollama_chat\/qwen2\.5-coder:7b/);
  assert.match(text, /127\.0\.0\.1:11434/);
  assert.match(text, /timed out/);
  assert.doesNotMatch(text, /operation was aborted/);
  assert.equal(classifyFailure({ error: text }), "timeout");
});

test("an error message that is already specific is returned unchanged", () => {
  const specific = new DOMException("Editing (phase 2) gave up after 300 seconds waiting for the model.", "TimeoutError");
  assert.equal(explainError(specific, ollama), specific.message);
  assert.equal(explainError(new Error("Candidate changed files outside approved paths."), ollama), "Candidate changed files outside approved paths.");
});

test("fetch failed with ECONNREFUSED on Ollama says to start Ollama", () => {
  const refused = Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:11434"), { code: "ECONNREFUSED" }) });
  const text = explainError(refused, ollama);
  assert.match(text, /could not reach 127\.0\.0\.1:11434 \(ECONNREFUSED\)/);
  assert.match(text, /Start it/);
  assert.equal(classifyFailure({ error: text }), "network");
  assert.match(explainError(refused, { ...ollama, provider: "compatible" }), /Nothing is listening/);
});

test("an HTTP 404 from Ollama says model not found or wrong endpoint, with the model and host", () => {
  const text = explainError(new HttpStatusError("Selected model request failed (HTTP 404). Check access, availability and limits.", 404), ollama);
  assert.match(text, /HTTP 404, model not found or wrong endpoint/);
  assert.match(text, /ollama pull qwen2\.5-coder:7b/);
  assert.match(text, /127\.0\.0\.1:11434/);
  assert.equal(classifyFailure({ error: text }), "config");
});

test("401, 403, 429 and 5xx each say who is at fault", () => {
  const api = { step: "reviewing the candidate", model: "gpt-x", endpoint: "https://api.example.com/v1", provider: "compatible" };
  assert.match(explainError(new HttpStatusError("x", 401), api), /API key/);
  assert.match(explainError(new HttpStatusError("x", 403), api), /API key/);
  assert.match(explainError(new HttpStatusError("x", 429), api), /rate limit/);
  assert.match(explainError(new HttpStatusError("x", 503), api), /model service is failing/);
  assert.match(explainError(new HttpStatusError("x", 503), api), /api\.example\.com/);
  assert.equal(classifyFailure({ error: explainError(new HttpStatusError("x", 401), api) }), "auth");
  assert.equal(classifyFailure({ error: explainError(new HttpStatusError("x", 429), api) }), "rate_limit");
  assert.equal(classifyFailure({ error: explainError(new HttpStatusError("x", 502), api) }), "network");
});

test("an HTTP error whose message already names the model and host is kept", () => {
  const message = "qwen2.5-coder at 127.0.0.1:11434 answered 404: pull the model first.";
  assert.equal(explainError(new HttpStatusError(message, 404), { model: "qwen2.5-coder", endpoint: "http://127.0.0.1:11434" }), message);
});

test("a missing or blocked program says to install it or set its path", () => {
  const missing = new CommandExecutionError("Cannot launch aider: spawn aider ENOENT", { code: null, output: "", stdout: "" });
  const text = explainError(missing, { step: "editing the code", tool: "Aider" });
  assert.match(text, /Cannot launch Aider \(aider\): it is not installed or not on PATH/);
  assert.equal(classifyFailure({ error: text }), "config");
  const denied = Object.assign(new Error("spawn node EACCES"), { code: "EACCES", syscall: "spawn node", path: "node" });
  assert.match(explainError(denied, { step: "running the check" }), /Cannot launch node: it was found but is not allowed to run/);
  assert.equal(classifyFailure({ error: explainError(denied, { step: "running the check" }) }), "crash");
});

test("a JSON parse error from a model reply is explained, but a bad request body is not mislabelled", () => {
  let parse: unknown;
  try { JSON.parse("Sure! Here is the patch"); } catch (error) { parse = error; }
  assert.match(explainError(parse, ollama), /reply was not valid JSON/);
  assert.equal(explainError(parse), (parse as Error).message);
  const schema = z.object({ edits: z.array(z.string()) });
  const zod = (() => { try { schema.parse({}); } catch (error) { return error; } })();
  assert.match(explainError(zod, ollama), /did not match the required format \(edits/);
});

test("Aider output about a refused connection or missing model is translated; other failures stay as they were", () => {
  const refused = new Error("Aider exited with code 1. litellm.APIConnectionError: OllamaException - Connection refused");
  assert.match(explainError(refused, ollama), /Aider could not reach the model server\. Start Ollama/);
  const missing = new Error("Aider exited with code 1. litellm.NotFoundError: model 'x' not found");
  assert.match(explainError(missing, ollama), /HTTP 404, model not found or wrong endpoint/);
  const other = new Error("Aider exited with code 1. SyntaxError in line 500");
  assert.equal(explainError(other, ollama), other.message);
});

test("the sentence never carries a path, credentials or a query from the endpoint", () => {
  const text = explainError(new HttpStatusError("x", 500), { ...ollama, endpoint: "https://user:secret@host.example:8443/v1/chat?key=abc123" });
  assert.match(text, /host\.example:8443/);
  assert.doesNotMatch(text, /secret|abc123|user:|\/v1\/chat/);
});

test("errorContext reads the model and host from the settings, with the reviewer's own endpoint for local-model review", () => {
  const settings = { ...defaults(), model: "ollama_chat/m1", codingConnection: { mode: "local" as const, provider: "ollama" as const, baseUrl: "http://127.0.0.1:11434" } };
  assert.deepEqual(errorContext({ settings }, "edit"), { step: "editing the code", model: "ollama_chat/m1", endpoint: "http://127.0.0.1:11434", provider: "ollama" });
  assert.deepEqual(errorContext({ settings }, "validate"), { step: "running the checks on the candidate" });
  const reviewed = { ...settings, engineRegistry: { review: "local-model" }, modelReview: { baseUrl: "http://127.0.0.1:1234/v1", model: "reviewer-7b" } };
  const context = errorContext({ settings: reviewed }, "review");
  assert.equal(context.model, "reviewer-7b");
  assert.equal(context.endpoint, "http://127.0.0.1:1234/v1");
});

test("technicalDetail keeps the name, message, code and cause for the event log", () => {
  const refused = Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:11434"), { code: "ECONNREFUSED" }) });
  assert.equal(technicalDetail(refused), "TypeError: fetch failed [ECONNREFUSED] (cause: connect ECONNREFUSED 127.0.0.1:11434)");
});
