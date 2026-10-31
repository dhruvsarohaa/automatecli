import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { git } from "../server/process";
import { repositorySnapshot } from "../server/repository-context";
import { collectRepositoryEvidence } from "../server/repository-evidence";
import { buildRepositoryMap } from "../server/repository-map";
import { declaredCommands } from "../server/repository-summary";
import type { Project } from "../server/types";

async function fixture(files: Record<string, string>) {
  const directory = await mkdtemp(path.join(tmpdir(), "focused-evidence-"));
  for (const [file, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(directory, file)), { recursive: true });
    await writeFile(path.join(directory, file), text);
  }
  await git(directory, ["init", "-b", "main"]);
  await git(directory, ["add", "."]);
  await git(directory, ["-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-m", "Evidence fixture"]);
  const project: Project = { id: directory, name: "Evidence fixture", path: directory, namespace: "evidence", language: "TypeScript", baseBranch: "main", contextPolicy: "local-only", setup: [], checks: [], createdAt: new Date().toISOString() };
  return { directory, project, cleanup: () => rm(directory, { recursive: true, force: true }) };
}

const workflowFiles = {
  "package.json": JSON.stringify({ scripts: { start: "node runtime/boot.mjs", test: "node --test tests/*.test.mjs", danger: "node -e \"require('fs').writeFileSync('EXECUTED','bad')\"" } }),
  "index.html": '<main id="root"></main><script type="module" src="/src/main.tsx"></script>',
  "runtime/boot.mjs": "import { app } from '../api/handler.mjs'; app.listen(8080);",
  "src/main.tsx": "import App from './App'; export const main = <App/>;",
  "src/App.tsx": "export default function App(){ async function submit(){ return fetch('/api/decision'); } return <main><h1>Plan an activity</h1><button onClick={submit}>Save decision</button></main>; }",
  "api/handler.mjs": "\n\nimport { decide } from '../services/decision.mjs';\n" + "// unrelated introductory documentation\n".repeat(600) + "\nexport function register(app){\n  app.get('/api/decision', async (_req,res) => {\n    res.json(await decide()); // DEEP_ROUTE_BODY_EVIDENCE\n  });\n}\nexport const app = {};",
  "services/decision.mjs": "import { saveDecision } from '../storage/store.mjs'; export async function decide(){ return saveDecision({activity:'outdoor'}); }",
  "storage/store.mjs": "export function saveDecision(decision){ localStorage.setItem('decisions', JSON.stringify(decision)); return decision; }",
  "tests/decision.test.mjs": "import { decide } from '../services/decision.mjs'; import assert from 'node:assert/strict'; import test from 'node:test'; test('records an activity', async()=>assert.equal((await decide()).activity,'outdoor'));",
  "tsconfig.json": '{"compilerOptions":{"strict":true}}',
};

test("committed documentation retains leading lines for precise command citations", async () => {
  const readme = "\n\n# Guide\n\n```sh\nnpm ci\n```\n";
  const f = await fixture({ ...workflowFiles, "README.md": readme });
  try {
    const snapshot = await repositorySnapshot(f.project), map = await buildRepositoryMap(f.project);
    assert.equal(snapshot.texts["README.md"], readme); assert.equal(map.readme, readme);
    const audit = await collectRepositoryEvidence(snapshot, f.project, map);
    const commands = declaredCommands(audit, { path: "README.md", text: map.readme });
    assert.equal(commands.find(command => command.command === "npm ci")?.line, 6);
  } finally { await f.cleanup(); }
});

test("packet connects launch, screen, HTTP route, service, storage and relevant tests", async () => {
  const f = await fixture(workflowFiles);
  try {
    const audit = await collectRepositoryEvidence(await repositorySnapshot(f.project), f.project);
    for (const role of ["configuration", "entrypoint", "screen", "route", "service", "storage", "test"]) assert.ok(audit.files.some(file => file.roles.includes(role as never)), role);
    assert.ok(audit.connections.some(edge => edge.from === "package.json" && edge.to === "runtime/boot.mjs" && edge.kind === "declared entry"));
    assert.ok(audit.connections.find(edge => edge.to === "runtime/boot.mjs")?.primary);
    assert.ok(audit.connections.some(edge => edge.from === "index.html" && edge.to === "src/main.tsx" && edge.kind === "HTML entry"));
    assert.ok(audit.connections.some(edge => edge.from === "src/App.tsx" && edge.to === "api/handler.mjs" && edge.kind === "HTTP reference"));
    assert.ok(audit.workflows.some(flow => ["src/App.tsx", "api/handler.mjs", "services/decision.mjs", "storage/store.mjs"].every(file => flow.steps.includes(file)) && flow.tests.includes("tests/decision.test.mjs")), JSON.stringify(audit.workflows));
    const handler = audit.files.find(file => file.path === "api/handler.mjs")!;
    assert.ok(handler.excerpt.includes("DEEP_ROUTE_BODY_EVIDENCE"), "inspect behavior beyond the old 12,000-character snapshot and 2,400-character excerpt");
    assert.ok(handler.sections.some(section => section.startLine > 500));
    assert.match(audit.workflows[0].qualification, /not verified/);
    await assert.rejects(access(path.join(f.directory, "EXECUTED")), "source inspection never executes scripts");
  } finally { await f.cleanup(); }
});

test("source section locations and import lines refer exactly to committed content", async () => {
  const f = await fixture(workflowFiles);
  try {
    await writeFile(path.join(f.directory, "api/handler.mjs"), "// UNCOMMITTED_CONTENT_MUST_NOT_APPEAR");
    const audit = await collectRepositoryEvidence(await repositorySnapshot(f.project), f.project);
    assert.doesNotMatch(JSON.stringify(audit), /UNCOMMITTED_CONTENT_MUST_NOT_APPEAR/);
    assert.equal(audit.connections.find(edge => edge.from === "api/handler.mjs" && edge.to === "services/decision.mjs")?.line, 3);
    for (const file of audit.files) {
      const original = workflowFiles[file.path as keyof typeof workflowFiles];
      const starts = [0]; for (let i = 0; i < original.length; i++) if (original[i] === "\n") starts.push(i + 1);
      for (const section of file.sections) {
        const begin = starts[section.startLine - 1] + section.startColumn - 1;
        const end = starts[section.endLine - 1] + section.endColumn;
        assert.equal(section.text, original.slice(begin, end), `${file.path}:${section.startLine}`);
      }
    }
  } finally { await f.cleanup(); }
});

test("large inventories prioritize declared nested entries and keep source and reading budgets", async () => {
  const files: Record<string, string> = { "package.json": '{"scripts":{"start":"node z/deep/launch.mjs"}}', "z/deep/launch.mjs": "import { serve } from './transport.mjs'; serve();", "z/deep/transport.mjs": "export function serve(){ return 'NESTED_WORKFLOW'; }" };
  for (let i = 0; i < 125; i++) files[`aaa/module${i}.ts`] = "export const filler = true;\n" + "// not the main workflow\n".repeat(150);
  const f = await fixture(files);
  try {
    const audit = await collectRepositoryEvidence(await repositorySnapshot(f.project), f.project);
    assert.ok(audit.files.some(file => file.path === "z/deep/launch.mjs" && file.roles.includes("entrypoint")));
    assert.ok(audit.connections.some(edge => edge.from === "z/deep/launch.mjs" && edge.to === "z/deep/transport.mjs"));
    assert.ok(audit.coverage.read <= 96); assert.ok(audit.coverage.read < audit.coverage.eligible);
    assert.ok(audit.files.length <= 24); assert.ok(audit.files.every(file => file.excerpt.length <= 2400));
    assert.ok(audit.files.reduce((sum, file) => sum + file.excerpt.length, 0) <= 32000);
    assert.ok(audit.limited); assert.ok(audit.limitations.some(line => /Remaining files require further exploration/.test(line)));
  } finally { await f.cleanup(); }
});

test("scope restrictions prevent connected files from reentering the packet", async () => {
  const f = await fixture({ ...workflowFiles, "credentials.json": '{"password":"PRIVATE_SECRET"}', ".env": "API_KEY=PRIVATE_SECRET" });
  try {
    const scoped = { ...f.project, contextPolicy: "scoped" as const, contextPaths: ["src"] };
    const audit = await collectRepositoryEvidence(await repositorySnapshot(scoped), scoped);
    assert.ok(audit.files.every(file => file.path.startsWith("src/")));
    assert.ok(audit.connections.every(edge => edge.from.startsWith("src/") && edge.to.startsWith("src/")));
    assert.deepEqual(audit.modules, []);
    assert.ok(audit.coverage.missingRoles.includes("storage"));
    assert.doesNotMatch(JSON.stringify(audit), /PRIVATE_SECRET|credentials\.json|api\/handler|services\/decision/);
  } finally { await f.cleanup(); }
});

test("private-key bodies and Git links cannot fall back to cached source prefixes", async () => {
  const f = await fixture({ "main.ts": "export const main = 1;", "large.ts": "// prefix must be discarded\n".repeat(600) + "-----BEGIN PRIVATE KEY-----\nPRIVATE_MATERIAL\n-----END PRIVATE KEY-----", "link-target.txt": "main.ts" });
  try {
    const blob = await git(f.directory, ["hash-object", "-w", "link-target.txt"]);
    await git(f.directory, ["update-index", "--add", "--cacheinfo", `120000,${blob},linked.ts`]);
    await git(f.directory, ["-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-m", "Link fixture"]);
    const audit = await collectRepositoryEvidence(await repositorySnapshot(f.project), f.project);
    assert.ok(!audit.files.some(file => ["linked.ts", "large.ts"].includes(file.path)));
    assert.doesNotMatch(JSON.stringify(audit), /PRIVATE_MATERIAL|prefix must be discarded/);
    assert.ok(audit.limitations.some(line => /non-regular Git objects/.test(line)));
    assert.ok(audit.limitations.some(line => /binary\/private-key/.test(line)));
  } finally { await f.cleanup(); }
});

test("comments and dynamic paths are excluded; static paths with dynamic origins are qualified", async () => {
  const f = await fixture({
    "src/App.tsx": "// fetch('/api/fake')\nconst description = \"fetch('/api/fake')\"; export function App(url){ return fetch(url); }",
    "api/handler.ts": "// app.get('/api/fake', handler)\nexport function handler(){return 'unknown routing'}",
    "app/api/known/route.ts": "export function GET(){return Response.json({ok:true})}",
    "src/pages/known.tsx": "export const load = () => fetch('/api/known?limit=2');",
    "src/pages/base.tsx": "export const load = (API_BASE, params) => fetch(`${API_BASE}/api/known?${params}`);",
    "src/pages/dynamic.tsx": "export const load = (base, id) => fetch(`${base}/api/known/${id}`);",
  });
  try {
    const audit = await collectRepositoryEvidence(await repositorySnapshot(f.project), f.project);
    assert.ok(!audit.connections.some(edge => edge.kind === "HTTP reference" && edge.from === "src/App.tsx"));
    assert.ok(audit.connections.some(edge => edge.kind === "HTTP reference" && edge.to === "app/api/known/route.ts"));
    assert.ok(audit.connections.some(edge => edge.from === "src/pages/base.tsx" && /interpolated base/.test(edge.qualification || "")));
    assert.ok(!audit.connections.some(edge => edge.from === "src/pages/dynamic.tsx"));
    assert.ok(audit.limitations.some(line => /computed URLs/.test(line)));
    const controller = new AbortController(); controller.abort();
    await assert.rejects(collectRepositoryEvidence(await repositorySnapshot(f.project), f.project, undefined, controller.signal), /abort/i);
  } finally { await f.cleanup(); }
});

test("startup paths outrank build tools and API folders do not automatically count as routes", async () => {
  const files: Record<string, string> = { ...workflowFiles };
  const scripts: Record<string, string> = { dev: "node z/dev.mjs" };
  for (let i = 0; i < 30; i++) {
    scripts[`check:${i}`] = `node scripts/check-${i}.mjs`;
    files[`scripts/check-${i}.mjs`] = "import { helper } from '../api/util.mjs'; helper();";
  }
  files["package.json"] = JSON.stringify({ scripts });
  files["z/dev.mjs"] = "import { app } from '../api/handler.mjs'; app.listen(8080);";
  files["api/util.mjs"] = "export function helper(){return true}";
  const f = await fixture(files);
  try {
    const audit = await collectRepositoryEvidence(await repositorySnapshot(f.project), f.project);
    assert.ok(audit.files.some(file => file.path === "z/dev.mjs" && file.roles.includes("entrypoint")));
    assert.ok(audit.files.some(file => file.path === "src/main.tsx" && file.roles.includes("entrypoint")));
    assert.ok(audit.files.some(file => file.path === "src/App.tsx" && file.roles.includes("screen")));
    assert.ok(audit.files.every(file => file.path !== "api/util.mjs" || !file.roles.includes("route")));
    assert.ok(audit.workflows.some(flow => flow.steps.includes("src/main.tsx") && flow.steps.includes("api/handler.mjs")));
  } finally { await f.cleanup(); }
});
