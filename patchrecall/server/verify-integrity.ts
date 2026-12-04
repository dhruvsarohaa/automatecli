import type { IntegrityFlag } from "./types";

/** Common test-file conventions: test/, tests/, __tests__/, *.test.*, *.spec.*, test_*.py, *_test.go, *Test.java. */
export function isTestPath(file: string): boolean {
  return /(?:^|\/)(?:tests?|__tests__)\//i.test(file) || /\.(?:test|spec)\.[^/]+$/i.test(file) || /(?:^|\/)test_[^/]*\.py$/.test(file) || /_test\.(?:go|py|rb|rs|exs?)$/.test(file) || /_spec\.(?:rb|exs?)$/.test(file) || /(?:^|\/)specs?\/.*\.(?:rb|exs?|[cm]?[jt]sx?|py)$/i.test(file) || /Tests?\.(?:java|kt|cs|scala|swift|php)$/.test(file);
}
const ASSERTION = /assert|expect\(|should\.|\.toBe|\.toEqual|self\.assert|t\.Error|@Test/;
/** A commented-out assertion no longer runs. Counting it would let a patch silence a test while keeping its number of assertion-like lines. */
const COMMENT_LINE = /^\s*(?:\/\/|\/\*|\*|#(?!\[)|<!--)/;
const isAssertionLine = (text: string) => ASSERTION.test(text) && !COMMENT_LINE.test(text);

type Change = { status: string; path: string; oldPath?: string };
function unquote(path: string): string {
  if (!path.startsWith('"') || !path.endsWith('"')) return path;
  const bytes: number[] = [];
  const escapes: Record<string, string> = { t: "\t", n: "\n", r: "\r", '"': '"', "\\": "\\", a: "\x07", b: "\b", f: "\f", v: "\v" };
  const body = path.slice(1, -1);
  for (let i = 0; i < body.length; i++) {
    const octal = body[i] === "\\" ? body.slice(i + 1, i + 4).match(/^[0-7]{3}$/) : null;
    if (octal) { bytes.push(parseInt(octal[0], 8)); i += 3; }
    else if (body[i] === "\\" && escapes[body[i + 1]]) { bytes.push(...Buffer.from(escapes[body[i + 1]])); i++; }
    else bytes.push(...Buffer.from(body[i]));
  }
  return Buffer.from(bytes).toString("utf8");
}
/** Accepts `git diff --name-status` (tab separated) or its `-z` form (NUL separated). */
function parseNameStatus(text: string): Change[] {
  const changes: Change[] = [];
  if (text.includes("\0")) {
    const fields = text.split("\0");
    for (let i = 0; i < fields.length;) {
      const status = fields[i++]; if (!status) continue;
      if (/^[RC]/.test(status)) { const from = fields[i++]; changes.push({ status, path: fields[i++], oldPath: from }); }
      else changes.push({ status, path: fields[i++] });
    }
  } else for (const line of text.split(/\r?\n/)) {
    const [status, first, second] = line.split("\t"); if (!status || first === undefined) continue;
    if (/^[RC]/.test(status) && second !== undefined) changes.push({ status, path: unquote(second), oldPath: unquote(first) });
    else changes.push({ status, path: unquote(first) });
  }
  return changes.filter(change => change.path !== undefined);
}
/** Counts assertion-like added and removed lines per resulting path in a unified diff. */
function assertionCounts(diff: string) {
  const counts = new Map<string, { removed: number; added: number; removedText: string[]; addedText: string[] }>();
  let from: string | undefined, to: string | undefined, inHunk = false;
  const side = (value: string, prefix: string) => value === "/dev/null" ? undefined : unquote(value.replace(/\t.*$/, "")).replace(new RegExp(`^${prefix}/`), "");
  for (const line of diff.split(/\r?\n/)) {
    if (line.startsWith("diff --git ")) { from = to = undefined; inHunk = false; continue; }
    if (!inHunk) {
      if (line.startsWith("rename from ")) from = unquote(line.slice(12));
      else if (line.startsWith("rename to ")) to = unquote(line.slice(10));
      else if (line.startsWith("--- ")) from = side(line.slice(4), "a");
      else if (line.startsWith("+++ ")) to = side(line.slice(4), "b");
      else if (line.startsWith("@@")) inHunk = true;
      continue;
    }
    if (line.startsWith("@@")) continue;
    const file = to ?? from; if (!file || (line[0] !== "-" && line[0] !== "+")) continue;
    const entry = counts.get(file) ?? { removed: 0, added: 0, removedText: [], addedText: [] };
    (line[0] === "-" ? entry.removedText : entry.addedText).push(line.slice(1));
    if (isAssertionLine(line.slice(1))) { if (line[0] === "-") entry.removed++; else entry.added++; }
    counts.set(file, entry);
  }
  return counts;
}

/** Flags that weaken a patch's own evidence: deleted or renamed-away tests, and tests that lose assertions. Needs no model. */
export function testIntegrityFlags(nameStatus: string, diff: string): IntegrityFlag[] {
  const flags: IntegrityFlag[] = [];
  const counts = assertionCounts(diff);
  for (const change of parseNameStatus(nameStatus)) {
    const count = counts.get(change.path);
    const configuration = /(?:^|\/)(?:(?:jest|vitest|playwright|cypress|karma|nyc)\.config\.[^/]+|\.mocharc\.[^/]+|pytest\.ini|tox\.ini|setup\.cfg|pyproject\.toml|\.nycrc(?:\.json)?)$/i;
    const packageControl = /"(?:test[^"\s]*|jest|vitest|coverage[^"\s]*|testMatch|testPathIgnorePatterns)"\s*:/i;
    if (configuration.test(change.path) || configuration.test(change.oldPath ?? "") || (/(?:^|\/)package\.json$/.test(change.path) && [...count?.removedText ?? [], ...count?.addedText ?? []].some(line => packageControl.test(line))))
      flags.push({ file: change.path, kind: "test_config_changed", reason: "Test-runner configuration changed. Independently review test discovery, commands and coverage before claiming verification." });
    if (change.status.startsWith("D")) {
      if (isTestPath(change.path)) flags.push({ file: change.path, kind: "test_deleted", reason: "Test file was deleted." });
      continue;
    }
    if (change.status.startsWith("R") && change.oldPath && isTestPath(change.oldPath) && !isTestPath(change.path))
      flags.push({ file: change.oldPath, kind: "test_renamed", reason: `Test file was renamed to ${change.path}, which does not match test file conventions, so it may no longer run.` });
    if (!isTestPath(change.path)) continue;
    if (count && count.removed > count.added)
      flags.push({ file: change.path, kind: "assertions_removed", reason: `Removed ${count.removed} assertion-like line(s) and added ${count.added} in this test file.` });
    // These controls can leave every assertion in place while preventing the tests from running.
    const skip = /\b(?:it|test|describe|suite)\s*\.\s*(?:skip|only|todo)\b|\b(?:xit|xtest|xdescribe|fit|fdescribe)\s*\(|\b(?:skip|only)\s*:\s*(?!false\b)[^\s,}]+|@(?:pytest\.mark\.(?:skip|skipif|xfail)|unittest\.skip\w*|Disabled|Ignore)\b|\bt\.Skip(?:Now|f)?\s*\(|\b(?:it|test|describe)\s*\.\s*fixme\b|\bpytest\.(?:skip|xfail)\s*\(|\.skipTest\s*\(|#\[ignore\b/;
    if (count && count.addedText.filter(line => skip.test(line)).length > count.removedText.filter(line => skip.test(line)).length)
      flags.push({ file: change.path, kind: "tests_skipped", reason: "Added a skipped, focused or pending test control; passing commands may omit tests." });
  }
  return flags.sort((a, b) => a.file.localeCompare(b.file) || a.kind.localeCompare(b.kind));
}
