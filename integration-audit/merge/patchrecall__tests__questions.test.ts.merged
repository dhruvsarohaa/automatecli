import test from "node:test";
import assert from "node:assert/strict";
import { questionAnswer } from "../server/engines/question";

test("question answers exclude Aider's file prompts, banner and usage metadata", () => {
  const prompt = "Explain sum.\n\nDo not edit files.";
  const history = "# aider chat started\n> Model: fixture\n\n#### Explain sum.  \n####   \n#### Do not edit files.  \n> math.mjs  \n> Add file to chat? Yes\n\nThe sum export currently subtracts.\n\n> Tokens: 10 sent, 5 received.\n";
  assert.equal(questionAnswer(history, prompt), "The sum export currently subtracts.");
});

test("question answers cannot be synthesized from a missing request or a provider error", () => {
  assert.equal(questionAnswer("> HTTP 404 provider error", "Explain sum."), "");
  assert.equal(questionAnswer("#### Explain sum.\n> HTTP 404 provider error\n", "Explain sum."), "");
});
