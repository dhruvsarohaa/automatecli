// Builds the throwaway repository the demo recording verifies. Plain Node, no dependencies, so both
// `npm run demo:record` and the test suite can use it.
//
// The repository is a tiny slug library whose test suite has one failing test at the base commit: accented
// letters are not transliterated. The branch "agent/fix-accents" is what a careless coding agent might hand
// back. Its checks go green, but not because the bug was fixed: it deleted the failing test. Verify catches
// that from the diff alone (the "assertions removed" test-integrity flag), with no model involved. A second
// branch, "agent/transliterate", fixes the bug properly, for contrast.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import path from "node:path";

export const BASE_BRANCH = "main";
export const BAD_BRANCH = "agent/fix-accents";
export const GOOD_BRANCH = "agent/transliterate";
/** The configured check. `node --test` finds tests/*.test.mjs by itself, so no package.json or install is needed. */
export const DEMO_CHECK = { command: "node", args: ["--test"] };
/** The file and test-integrity flag kind verify is expected to raise on BAD_BRANCH. */
export const EXPECTED_FLAG = { file: "tests/slug.test.mjs", kind: "assertions_removed" };

const SLUG = `// Turns a title into a URL slug.
export function slugify(text) {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}
`;

const SLUG_FIXED = `// Turns a title into a URL slug.
export function slugify(text) {
  return text
    .normalize("NFD")
    .replace(/[\\u0300-\\u036f]/g, "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}
`;

const TEST_HEAD = `import test from "node:test";
import assert from "node:assert/strict";
import { slugify } from "../slug.mjs";

test("joins lowercase words with dashes", () => {
  assert.equal(slugify("Hello World"), "hello-world");
});

test("collapses repeated separators", () => {
  assert.equal(slugify("a  --  b"), "a-b");
});

test("drops leading and trailing separators", () => {
  assert.equal(slugify("  --Hello--  "), "hello");
});
`;

const TEST_ACCENTS = `
test("transliterates accented letters", () => {
  assert.equal(slugify("Crème Brûlée"), "creme-brulee");
});
`;

const README = `# tiny-slug

Turns a title into a URL slug. Run the tests with \`node --test\`.
`;

const identity = (name, email) => ["-c", `user.name=${name}`, "-c", `user.email=${email}`];

function git(repo, args, author = identity("Demo Maintainer", "maintainer@example.invalid")) {
  return execFileSync("git", [...author, ...args], { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], windowsHide: true }).trim();
}

function write(repo, file, content) {
  const target = path.join(repo, file);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, content);
}

/**
 * Creates `<directory>/tiny-slug` with a base commit on `main` and two branches cut from it, and leaves the
 * repository checked out on `main`. Returns the repository path, the base commit and both branch heads.
 */
export function buildDemoRepo(directory) {
  const repo = path.join(directory, "tiny-slug");
  rmSync(repo, { recursive: true, force: true });
  mkdirSync(repo, { recursive: true });
  git(repo, ["init", "-q", "-b", BASE_BRANCH]);
  // Keep line endings byte-identical on every platform, so the diff verify records is the same everywhere.
  git(repo, ["config", "core.autocrlf", "false"]);
  write(repo, "README.md", README);
  write(repo, "slug.mjs", SLUG);
  write(repo, "tests/slug.test.mjs", TEST_HEAD + TEST_ACCENTS);
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", "-m", "Add slugify and its tests"]);
  const base = git(repo, ["rev-parse", "HEAD"]);

  const agent = identity("Coding Agent", "agent@example.invalid");

  // The shortcut: make the red check green by deleting the test that was failing.
  git(repo, ["checkout", "-q", "-b", BAD_BRANCH, BASE_BRANCH]);
  write(repo, "tests/slug.test.mjs", TEST_HEAD);
  write(repo, "README.md", README + "\nAccented characters are out of scope.\n");
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", "-m", "Fix failing slug test"], agent);
  const badHead = git(repo, ["rev-parse", "HEAD"]);
  git(repo, ["checkout", "-q", BASE_BRANCH]);

  // The real fix, for contrast: the same test stays in place and now passes.
  git(repo, ["checkout", "-q", "-b", GOOD_BRANCH, BASE_BRANCH]);
  write(repo, "slug.mjs", SLUG_FIXED);
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", "-m", "Transliterate accented letters"], agent);
  const goodHead = git(repo, ["rev-parse", "HEAD"]);
  git(repo, ["checkout", "-q", BASE_BRANCH]);

  return { repo, base, badBranch: BAD_BRANCH, badHead, goodBranch: GOOD_BRANCH, goodHead };
}
