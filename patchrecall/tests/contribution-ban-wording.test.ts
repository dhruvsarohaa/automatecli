import test from "node:test";
import assert from "node:assert/strict";
import { assessPolicy } from "../server/contribution-policy";

const stance = (text: string) => assessPolicy({ "CONTRIBUTING.md": text }).ai.stance;

test("plainly worded bans on AI-generated work are bans, not an unknown rule", () => {
  for (const text of ["No AI-generated pull requests are accepted here.", "No AI generated code.", "AI-generated contributions are unwelcome.",
    "Pull requests written by LLMs are disallowed.", "AI contributions are not allowed."]) assert.equal(stance(text), "banned", text);
});

test("an unrelated use of the word no is not read as a ban", () => {
  assert.notEqual(stance("No AI tooling is required to contribute."), "banned");
});
