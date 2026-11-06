// How "the repository's own existing tests that relate to the changed files" are chosen, for the 12 SWE-bench Verified repositories.
// The rule uses only the candidate's changed paths and the repository's file list. It never sees a dataset test list.
// Each layout follows the repository's own conventions. Nothing here has been executed yet: entries marked "unverified" are
// the ones whose command or mapping could not be confirmed offline, and the protocol says so.
import path from "node:path";

export type Change = { status: string; path: string };
/** `arg` is passed to the test runner. `path` is a file, or a directory ending in "/", that must exist in the tree being tested. */
export type TestTarget = { arg: string; path: string };
export type TestSelection = { targets: TestTarget[]; notes: string[] };
export type Runner = "pytest" | "django" | "sympy";
export type Layout = {
  repo: string;
  runner: Runner;
  status: "convention" | "unverified";
  unverified: string;
  /** Directory names that hold tests. */
  testDirs: readonly string[];
  /** Test file name prefixes. */
  prefixes: readonly string[];
  /** Also look for tests mirrored under the test directory (tests/<subpackage>/test_x.py). */
  mirror: boolean;
  /** Used when a changed source file maps to nothing. */
  fallback: readonly string[];
  maxTargets: number;
  /** Sphinx names its tests after the dotted path (test_ext_autodoc_typehints.py); match by prefix. */
  prefixMode?: { root: string; alias: Record<string, string> };
};

const pytestLayout = (repo: string, status: Layout["status"], unverified: string, extra: Partial<Layout> = {}): Layout =>
  ({ repo, runner: "pytest", status, unverified, testDirs: ["tests"], prefixes: ["test_"], mirror: false, fallback: [], maxTargets: 6, ...extra });

export const LAYOUTS: readonly Layout[] = [
  { repo: "django/django", runner: "django", status: "convention", unverified: "The word-matching rule from source modules to test apps is a heuristic and can select no app or a broad one.", testDirs: ["tests"], prefixes: ["test_"], mirror: false, fallback: [], maxTargets: 3 },
  { repo: "sympy/sympy", runner: "sympy", status: "unverified", unverified: "Flags and exit codes of bin/test inside the image; modules whose test file has another name are missed.", testDirs: ["tests"], prefixes: ["test_"], mirror: false, fallback: [], maxTargets: 6 },
  pytestLayout("sphinx-doc/sphinx", "unverified", "Prefix rule for names such as test_build_html and test_domain_py.", { prefixMode: { root: "sphinx", alias: { builders: "build", domains: "domain", directives: "directive", transforms: "transform" } } }),
  pytestLayout("matplotlib/matplotlib", "unverified", "Image-comparison tests and font settings inside the image."),
  pytestLayout("scikit-learn/scikit-learn", "convention", "None known."),
  pytestLayout("pydata/xarray", "convention", "None known."),
  pytestLayout("pytest-dev/pytest", "convention", "Some modules have their tests under testing/python/ and are missed.", { testDirs: ["testing"] }),
  pytestLayout("astropy/astropy", "unverified", "The repository's own pytest options inside the image."),
  pytestLayout("pylint-dev/pylint", "unverified", "Functional tests live in data files and are not selected by name.", { prefixes: ["test_", "unittest_"], mirror: true }),
  pytestLayout("psf/requests", "convention", "Tests that need a local server inside a no-network container.", { fallback: ["tests/test_requests.py"] }),
  pytestLayout("mwaskom/seaborn", "convention", "None known.", { mirror: true }),
  pytestLayout("pallets/flask", "convention", "Module-to-test names are loose (app.py is tested in test_basic.py), so selection is often empty."),
];

export class UnsupportedRepository extends Error {}
export function layoutFor(repo: string): Layout {
  const layout = LAYOUTS.find(item => item.repo === repo);
  if (!layout) throw new UnsupportedRepository(`${repo} is not one of the 12 SWE-bench Verified repositories this harness knows how to test.`);
  return layout;
}

/** A conservative stem: lower case, trailing plural removed. "queries" and "query" meet. */
export const stem = (word: string): string => {
  const w = word.toLowerCase();
  if (w.length > 4 && w.endsWith("ies")) return w.slice(0, -3) + "y";
  if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) return w.slice(0, -1);
  return w;
};

const isTestModule = (file: string, layout: Layout) => {
  const parts = file.split("/"), base = parts[parts.length - 1];
  return file.endsWith(".py") && parts.some(part => layout.testDirs.includes(part)) && (layout.prefixes.some(prefix => base.startsWith(prefix)) || /_test\.py$/.test(base) || base === "tests.py");
};
const safeArg = (value: string, kind: "path" | "label") => (kind === "path" ? /^[A-Za-z0-9_./-]+$/ : /^[A-Za-z0-9_.]+$/).test(value);

const GENERIC_WORDS = new Set(["django", "contrib", "core", "test", "base", "db", "model"]);
function djangoSelect(layout: Layout, changes: Change[], files: Set<string>): TestSelection {
  const apps = new Set<string>();
  for (const file of files) { const parts = file.split("/"); if (parts[0] === "tests" && parts.length >= 3) apps.add(parts[1]); }
  const appWords = new Map([...apps].map(app => [app, [...new Set(app.split("_").map(stem).filter(word => word && !GENERIC_WORDS.has(word)))]]));
  const targets: TestTarget[] = [], notes: string[] = [];
  const add = (target: TestTarget) => { if (safeArg(target.arg, "label") && !targets.some(item => item.arg === target.arg)) targets.push(target); };
  for (const change of [...changes].sort((a, b) => a.path < b.path ? -1 : 1)) {
    if (change.status.startsWith("D") || !change.path.endsWith(".py")) continue;
    const parts = change.path.split("/");
    if (parts[0] === "tests" && parts.length >= 3) {
      const app = parts[1], base = parts[parts.length - 1];
      if ((base === "tests.py" || base.startsWith("test_")) && files.has(change.path)) add({ arg: [app, ...parts.slice(2)].join(".").replace(/\.py$/, ""), path: change.path });
      else add({ arg: app, path: `tests/${app}/` });
    } else if (parts[0] === "django") {
      const words = new Set(parts.slice(1).map(part => part.replace(/\.py$/, "")).filter(part => part !== "__init__").flatMap(part => part.split("_")).map(stem).filter(word => word && !GENERIC_WORDS.has(word)));
      const ranked = [...appWords].map(([app, list]) => ({ app, score: list.filter(word => words.has(word)).length, coverage: list.length ? list.filter(word => words.has(word)).length / list.length : 0 }))
        .filter(item => item.score >= 1).sort((a, b) => b.score - a.score || b.coverage - a.coverage || (a.app < b.app ? -1 : 1)).slice(0, 2);
      if (!ranked.length) notes.push(`${change.path}: no test app shares a word with this path`);
      // Apps whose every word is in the path beat apps that share only some of them.
      const full = ranked.filter(item => item.coverage === 1);
      for (const item of full.length ? full : ranked) add({ arg: item.app, path: `tests/${item.app}/` });
    }
  }
  if (targets.length > layout.maxTargets) notes.push(`${targets.length - layout.maxTargets} further target(s) not run (limit ${layout.maxTargets})`);
  return { targets: targets.slice(0, layout.maxTargets), notes };
}

function candidates(layout: Layout, file: string): string[] {
  const dir = path.posix.dirname(file) === "." ? "" : path.posix.dirname(file), base = path.posix.basename(file, ".py");
  const parent = path.posix.basename(dir);
  const names = [(base === "__init__" ? parent : base).replace(/^_+/, "")].filter(Boolean);
  const found: string[] = [];
  const segments = dir ? dir.split("/") : [];
  for (let depth = segments.length; depth >= 0; depth--) {
    const prefix = segments.slice(0, depth).join("/"), rest = segments.slice(depth).join("/");
    const mirrored = prefix === "" ? segments.slice(1).join("/") : rest;
    for (const testDir of layout.testDirs) for (const name of names) for (const filePrefix of layout.prefixes) {
      const root = prefix ? `${prefix}/${testDir}` : testDir;
      found.push(`${root}/${filePrefix}${name}.py`);
      if (layout.mirror && mirrored) found.push(`${root}/${mirrored}/${filePrefix}${name}.py`);
    }
  }
  return [...new Set(found)];
}

function sphinxPrefix(layout: Layout, file: string, files: Set<string>): string[] {
  const { root, alias } = layout.prefixMode!;
  const parts = file.split("/");
  if (parts[0] !== root) return [];
  const words = parts.slice(1).map(part => part.replace(/\.py$/, "")).filter(part => part !== "__init__").map(word => alias[word] ?? word);
  const tests = [...files].filter(item => /^tests\/test_[^/]+\.py$/.test(item)).sort();
  for (let length = words.length; length >= 1; length--) {
    const prefix = `tests/test_${words.slice(0, length).join("_")}`;
    const hits = tests.filter(item => item === `${prefix}.py` || item.startsWith(`${prefix}_`));
    if (hits.length && (length === words.length || hits.length <= 3)) return hits.slice(0, 3);
  }
  return [];
}

/**
 * Chooses the tests that relate to a candidate's changes, from changed paths and the repository's file list only.
 * The result is deterministic: the same inputs give the same targets in the same order.
 */
export function selectTests(repo: string, changes: Change[], fileList: Iterable<string>): TestSelection {
  const layout = layoutFor(repo), files = new Set(fileList);
  if (layout.runner === "django") return djangoSelect(layout, changes, files);
  const targets: TestTarget[] = [], notes: string[] = [];
  const add = (file: string) => { if (safeArg(file, "path") && files.has(file) && !targets.some(item => item.arg === file)) targets.push({ arg: file, path: file }); };
  for (const change of [...changes].sort((a, b) => a.path < b.path ? -1 : 1)) {
    if (change.status.startsWith("D") || !change.path.endsWith(".py")) continue;
    if (isTestModule(change.path, layout)) { add(change.path); continue; }
    if (change.path.split("/").some(part => layout.testDirs.includes(part))) continue; // a helper or fixture inside a test directory
    const before = targets.length;
    const hits = layout.prefixMode ? sphinxPrefix(layout, change.path, files) : candidates(layout, change.path).filter(candidate => files.has(candidate)).slice(0, 2);
    for (const hit of hits) add(hit);
    if (targets.length === before) {
      for (const fallback of layout.fallback) add(fallback);
      if (targets.length === before) notes.push(`${change.path}: no related test file found`);
    }
  }
  if (targets.length > layout.maxTargets) notes.push(`${targets.length - layout.maxTargets} further target(s) not run (limit ${layout.maxTargets})`);
  return { targets: targets.slice(0, layout.maxTargets), notes };
}

/** The command line inside the container. Arguments were checked against a strict pattern when the targets were chosen. */
export function testCommand(repo: string, targets: TestTarget[]): string[] {
  const layout = layoutFor(repo), args = targets.map(target => target.arg);
  if (layout.runner === "django") return ["python", "tests/runtests.py", "--verbosity", "1", "--parallel", "1", "--noinput", ...args];
  if (layout.runner === "sympy") return ["python", "bin/test", "-C", "--verbose", ...args];
  return ["python", "-m", "pytest", "-q", "-rfE", "--tb=short", "-p", "no:cacheprovider", "--maxfail=20", ...args];
}

/**
 * The official instance image: swebench/sweb.eval.<arch>.<instance id, lower case, "__" written "_1776_">:<tag>.
 * The naming follows the harness's convention for prebuilt images and is confirmed by `docker images` after gold-check.
 */
export function instanceImage(instanceId: string, options: { namespace?: string; arch?: string; tag?: string } = {}): string {
  const { namespace = "swebench", arch = "x86_64", tag = "latest" } = options;
  return `${namespace}/sweb.eval.${arch}.${instanceId.toLowerCase().replace("__", "_1776_")}:${tag}`;
}
