// Records the AutomateCLI demo: a real verify run, driven in a real browser, against a throwaway repository.
//
//   npm run demo:record [-- --reviewer none|local --review-model <name> --review-endpoint <url>]
//
// What it does, end to end:
//   1. Builds a temporary Git repository (scripts/demo-repo.mjs) holding another agent's branch. The branch turns
//      a failing check green by deleting the failing test.
//   2. Starts the app on a free 127.0.0.1 port with its own temporary PATCHRECALL_DATA_DIR, so your saved state,
//      projects and credentials are never read or written.
//   3. Connects the repository and sets the checks through the app's own HTTP API (this part is not filmed).
//   4. Opens the workspace in Chromium, records the walkthrough, and runs "Verify branch" on the agent's branch:
//      base checks (red), head checks (green), the verdict, the review row, and the evidence bundle.
//   5. Writes docs/demo/demo.webm, and docs/demo/demo.gif when ffmpeg is installed.
//
// Nothing here needs a model or an API key. The review row is the one step that can: by default the reviewer is
// switched off, and the recording says so plainly (review skipped, patch unreviewed). The flagged problem comes
// from the checks and the test-integrity scan, not from a review. With `--reviewer local` the app asks a model on
// this machine (Ollama or any OpenAI-compatible server on localhost) to review the exact head commit instead.
//
// Needs Playwright, which is deliberately not a dependency of the project:
//   npm install --no-save playwright && npx playwright install chromium
// `--no-browser` skips Playwright and runs the same flow through the HTTP API, printing the verdict.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BAD_BRANCH, BASE_BRANCH, DEMO_CHECK, buildDemoRepo } from "./demo-repo.mjs";

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const defaultOut = path.resolve(appRoot, "..", "docs", "demo");

const USAGE = `Usage: npm run demo:record -- [options]

  --out <dir>               Where to write demo.webm, demo.gif and evidence/ (default: docs/demo)
  --reviewer none|local     none (default): no reviewer, the review step shows as skipped.
                            local: review the head commit with a model on this machine.
  --review-model <name>     The local model, for example qwen2.5-coder:7b. Needed with --reviewer local.
  --review-endpoint <url>   OpenAI-compatible endpoint on localhost, 127.0.0.1 or [::1]
                            (default: http://127.0.0.1:11434/v1, Ollama).
  --no-browser              Skip Playwright: run the same verify through the HTTP API and print the verdict.
  --no-gif                  Keep only the .webm even when ffmpeg is installed.
  --serve                   Set everything up, print the workspace URL and wait, without recording (to rehearse by hand).
  --headed                  Show the browser while recording.
  --port <n>                Use this port instead of a free one.
  --keep                    Keep the temporary repository and data directory, and print where they are.
  -h, --help                Show this text.
`;

function parseArguments(argv) {
  const options = { out: defaultOut, reviewer: "none", browser: true, gif: true, headed: false, keep: false };
  const take = (index, name) => { const value = argv[index + 1]; if (value === undefined || value.startsWith("--")) throw new Error(`${name} needs a value.`); return value; };
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index];
    const [flag, inline] = argument.startsWith("--") && argument.includes("=") ? [argument.slice(0, argument.indexOf("=")), argument.slice(argument.indexOf("=") + 1)] : [argument, undefined];
    const value = () => { if (inline !== undefined) return inline; const next = take(index, flag); index++; return next; };
    if (flag === "--out") options.out = path.resolve(value());
    else if (flag === "--reviewer") { options.reviewer = value(); if (!["none", "local"].includes(options.reviewer)) throw new Error('--reviewer must be "none" or "local".'); }
    else if (flag === "--review-model") options.reviewModel = value().trim();
    else if (flag === "--review-endpoint") options.reviewEndpoint = value().trim();
    else if (flag === "--port") { options.port = Number(value()); if (!Number.isInteger(options.port) || options.port < 1 || options.port > 65535) throw new Error("--port needs a port number."); }
    else if (flag === "--no-browser") options.browser = false;
    else if (flag === "--no-gif") options.gif = false;
    else if (flag === "--serve") { options.serve = true; options.browser = false; }
    else if (flag === "--headed") options.headed = true;
    else if (flag === "--keep") options.keep = true;
    else if (flag === "-h" || flag === "--help") options.help = true;
    else throw new Error(`Unknown option "${argument}".`);
  }
  if (options.reviewer === "local") {
    if (!options.reviewModel) throw new Error("--reviewer local needs --review-model <name>, a model served on this machine.");
    options.reviewEndpoint ||= "http://127.0.0.1:11434/v1";
    let url; try { url = new URL(options.reviewEndpoint); } catch { throw new Error("--review-endpoint is not a URL."); }
    if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) || !["http:", "https:"].includes(url.protocol)) throw new Error("--review-endpoint must be on this machine (localhost, 127.0.0.1 or [::1]); the demo never sends a diff elsewhere.");
  } else if (options.reviewModel || options.reviewEndpoint) throw new Error("--review-model and --review-endpoint only apply with --reviewer local.");
  return options;
}

const sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const say = message => console.log(`[demo] ${message}`);

async function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
  });
}

function hasCommand(command) {
  return spawnSync(command, ["-version"], { stdio: "ignore", windowsHide: true }).status === 0;
}

async function loadPlaywright() {
  try { return await import("playwright"); }
  catch (error) {
    if (error?.code !== "ERR_MODULE_NOT_FOUND" && error?.code !== "MODULE_NOT_FOUND") throw error;
    console.error(`Playwright is not installed, so the demo cannot be recorded.

It is not a dependency of this project on purpose. To record, install it without touching package.json:

  npm install --no-save playwright
  npx playwright install chromium
  npm run demo:record

To check the demo flow without a browser, run: npm run demo:record -- --no-browser`);
    process.exit(2);
  }
}

async function startServer(directory, port, logFile) {
  const production = existsSync(path.join(appRoot, ".next", "BUILD_ID"));
  say(production ? "Starting the app from the production build (.next)." : "No production build found; starting the app in development mode. Run `npm run build` first for a faster, cleaner recording.");
  const log = [];
  const child = spawn(process.execPath, ["--import", "tsx", "server/index.ts", ...(production ? ["--production"] : [])], {
    cwd: appRoot, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, PORT: String(port), PATCHRECALL_DATA_DIR: path.join(directory, "data"), NODE_ENV: production ? "production" : "development" },
  });
  const collect = chunk => { log.push(String(chunk)); writeFileSync(logFile, log.join("")); };
  child.stdout.on("data", collect); child.stderr.on("data", collect);
  let exited = false; child.once("exit", () => { exited = true; });
  const origin = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 180_000;
  for (;;) {
    if (exited) throw new Error(`The app stopped while starting.\n${log.join("").slice(-2000)}`);
    if (Date.now() > deadline) { child.kill(); throw new Error(`The app did not answer within 3 minutes.\n${log.join("").slice(-2000)}`); }
    // The app must be the process answering: a stale server on the same port would otherwise pass for it.
    try { if ((await fetch(`${origin}/api/state/lightweight`)).ok && (await sleep(300), !exited)) break; } catch { /* not listening yet */ }
    await sleep(500);
  }
  return { origin, child, stop: async () => { if (!exited) { child.kill(); for (let index = 0; index < 40 && !exited; index++) await sleep(100); } } };
}

/** Calls the app's own JSON API the way the page does. */
function apiClient(origin) {
  return async function call(route, body) {
    const response = await fetch(`${origin}/api/${route}`, body === undefined ? undefined : { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const text = await response.text();
    if (!response.ok) throw new Error(`${route}: ${response.status} ${text.slice(0, 400)}`);
    return text ? JSON.parse(text) : undefined;
  };
}

async function configureApp(call, options, repo) {
  const state = await call("state");
  const settings = { ...state.settings, reviewPolicy: "required", memoryPolicy: "local_only", memoryMode: "local", graphRecall: false };
  settings.engineRegistry = { ...settings.engineRegistry, review: options.reviewer === "local" ? "local-model" : "none" };
  if (options.reviewer === "local") settings.modelReview = { baseUrl: options.reviewEndpoint, model: options.reviewModel };
  await call("settings", settings);
  const project = await call("projects", { path: repo });
  await call(`projects/${project.id}`, { name: "tiny-slug", baseBranch: BASE_BRANCH, setup: [], checks: [DEMO_CHECK] });
  return project;
}

async function finishedRun(call, id) {
  const deadline = Date.now() + 180_000;
  for (;;) {
    const run = await call(`runs/${id}`);
    if (run.verify?.verdict) return run;
    if (["failed", "cancelled"].includes(run.status)) throw new Error(`The verify run ${run.status}: ${run.error ?? "no reason recorded"}`);
    if (Date.now() > deadline) throw new Error("The verify run did not finish within 3 minutes.");
    await sleep(500);
  }
}

async function runThroughApi(call, project) {
  const started = await call("runs/verify", { projectId: project.id, head: BAD_BRANCH });
  const run = await finishedRun(call, started.id);
  return run;
}

function explain(run) {
  const verdict = run.verify.verdict;
  say(`Verdict: ${verdict.status}`);
  for (const reason of verdict.reasons) say(`  - ${reason}`);
  say(`Checks at base: exit ${run.baseline.checks[0].code}; at head: exit ${run.checks[0].code}; review: ${run.phases.find(phase => phase.id === "review")?.status}`);
}

async function saveEvidence(origin, run, out) {
  const folder = path.join(out, "evidence"); mkdirSync(folder, { recursive: true });
  const files = {};
  for (const name of ["md", "json"]) {
    const response = await fetch(`${origin}/api/runs/${run.id}/evidence.${name}`);
    if (!response.ok) throw new Error(`evidence.${name}: ${response.status}`);
    files[name] = await response.text(); writeFileSync(path.join(folder, `evidence.${name}`), files[name]);
  }
  return { folder, markdown: files.md };
}

async function record(playwright, options, origin, call, project, out) {
  const size = { width: 1280, height: 800 };
  const videos = path.join(out, ".recording");
  rmSync(videos, { recursive: true, force: true }); mkdirSync(videos, { recursive: true });
  let browser;
  try { browser = await playwright.chromium.launch({ headless: !options.headed }); }
  catch (error) {
    console.error(`Playwright is installed but Chromium could not start: ${error.message.split("\n")[0]}\nRun: npx playwright install chromium`);
    process.exit(2);
  }
  const context = await browser.newContext({ viewport: size, colorScheme: "light", acceptDownloads: true, recordVideo: { dir: videos, size } });
  const page = await context.newPage();
  const pause = seconds => page.waitForTimeout(seconds * 1000);
  // Warm the page up outside the recording's narrative: the first request to a development server compiles it.
  await page.goto(`${origin}/workspace`); await page.getByRole("heading", { name: "Workbench" }).waitFor({ timeout: 120_000 });
  await page.reload(); await page.getByRole("heading", { name: "Workbench" }).waitFor();
  let evidence;
  try {
    await pause(2.5);
    say("Choosing Verify branch");
    await page.getByRole("group", { name: "Task mode" }).getByRole("button", { name: "Verify branch" }).click();
    await pause(1.5);
    const head = page.getByLabel("Branch, tag or commit to verify");
    await head.click(); await head.pressSequentially(BAD_BRANCH, { delay: 55 });
    await pause(1.2);
    say("Verifying the agent's branch");
    await page.locator("form").filter({ has: head }).getByRole("button", { name: /Verify branch/ }).click();
    await page.getByRole("tab", { name: "Base checks" }).waitFor({ timeout: 30_000 });
    await pause(2.5);
    const verdictCard = page.locator("section.verify-verdict:not([data-verdict='pending'])");
    await verdictCard.waitFor({ timeout: 180_000 });
    await verdictCard.scrollIntoViewIfNeeded(); await pause(5);
    say("Showing the checks at the base and at the head");
    await page.getByRole("heading", { name: "Checks at base and head" }).scrollIntoViewIfNeeded(); await pause(4);
    await page.getByRole("tab", { name: "Base checks" }).click(); await pause(3);
    await page.getByRole("tab", { name: "Head checks" }).click(); await pause(3);
    await page.getByRole("tab", { name: "Review" }).click(); await pause(3);
    say("Opening the evidence bundle");
    const link = page.getByRole("link", { name: "evidence.md" });
    await link.scrollIntoViewIfNeeded(); await pause(1);
    const [download] = await Promise.all([page.waitForEvent("download"), link.click()]);
    const run = await call("state/lightweight").then(state => state.runs.find(item => item.kind === "verify"));
    evidence = await saveEvidence(origin, run, out);
    // Downloads do not show up in a page recording, so show the real downloaded file on screen.
    const markdown = readFileSync(await download.path(), "utf8");
    await page.evaluate(text => {
      const panel = document.createElement("div");
      panel.setAttribute("role", "dialog"); panel.setAttribute("aria-label", "Downloaded evidence.md");
      panel.style.cssText = "position:fixed;inset:48px 96px;z-index:99999;overflow:hidden;background:#fbfaf7;color:#1c1b19;border:1px solid #c9c4b8;border-radius:12px;box-shadow:0 24px 80px rgba(0,0,0,.35);display:flex;flex-direction:column;font:14px/1.5 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace";
      const title = document.createElement("div"); title.textContent = "evidence.md  (the file the Evidence row just downloaded)";
      title.style.cssText = "padding:12px 20px;border-bottom:1px solid #c9c4b8;font-weight:600";
      const body = document.createElement("pre"); body.textContent = text; body.style.cssText = "margin:0;padding:16px 20px;overflow:hidden;white-space:pre-wrap;word-break:break-word;flex:1";
      panel.append(title, body); document.body.append(panel);
      body.animate([{ transform: "translateY(0)" }, { transform: `translateY(${-Math.max(0, body.scrollHeight - body.clientHeight)}px)` }], { duration: 7000, delay: 1500, fill: "forwards", easing: "ease-in-out" });
    }, markdown);
    await pause(10);
  } finally {
    const video = page.video();
    await context.close(); await browser.close();
    const recorded = path.join(out, "demo.webm");
    if (video) await video.saveAs(recorded);
    rmSync(videos, { recursive: true, force: true });
  }
  return evidence;
}

function toGif(out, options) {
  const webm = path.join(out, "demo.webm"), gif = path.join(out, "demo.gif");
  const command = `ffmpeg -y -i "${webm}" -vf "fps=12,scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128[p];[b][p]paletteuse=dither=bayer:bayer_scale=4" -loop 0 "${gif}"`;
  if (!options.gif) { say(`Skipped the GIF (--no-gif). To make one later:\n  ${command}`); return; }
  if (!hasCommand("ffmpeg")) { say(`ffmpeg is not installed, so only the .webm was written. To make the GIF later, install ffmpeg and run:\n  ${command}`); return; }
  const result = spawnSync("ffmpeg", ["-y", "-i", webm, "-vf", "fps=12,scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128[p];[b][p]paletteuse=dither=bayer:bayer_scale=4", "-loop", "0", gif], { stdio: "ignore", windowsHide: true });
  if (result.status === 0) say(`Wrote ${gif}`); else say(`ffmpeg failed. To retry by hand:\n  ${command}`);
}

async function main() {
  let options;
  try { options = parseArguments(process.argv.slice(2)); } catch (error) { console.error(`${error.message}\n\n${USAGE}`); return 3; }
  if (options.help) { console.log(USAGE); return 0; }
  const playwright = options.browser ? await loadPlaywright() : undefined;
  mkdirSync(options.out, { recursive: true });
  const directory = mkdtempSync(path.join(os.tmpdir(), "automatecli-demo-"));
  let server;
  try {
    const built = buildDemoRepo(directory);
    say(`Demo repository: ${built.repo} (branch ${built.badBranch} at ${built.badHead.slice(0, 8)})`);
    const port = options.port ?? await freePort();
    server = await startServer(directory, port, path.join(directory, "server.log"));
    const call = apiClient(server.origin);
    const project = await configureApp(call, options, built.repo);
    say(`Reviewer: ${options.reviewer === "local" ? `local model ${options.reviewModel} at ${options.reviewEndpoint}` : "none (the review step will show as skipped; no model is used)"}`);
    if (options.serve) {
      say(`Ready: ${server.origin}/workspace  (verify the branch "${BAD_BRANCH}"). Press Ctrl+C to stop and clean up.`);
      const keepAlive = setInterval(() => {}, 1 << 30);
      await new Promise(resolve => { process.once("SIGINT", resolve); process.once("SIGTERM", resolve); });
      clearInterval(keepAlive);
      return 0;
    }
    if (!options.browser) {
      const run = await runThroughApi(call, project);
      explain(run);
      const evidence = await saveEvidence(server.origin, run, options.out);
      say(`Evidence written to ${evidence.folder}`);
      return 0;
    }
    const evidence = await record(playwright, options, server.origin, call, project, options.out);
    say(`Wrote ${path.join(options.out, "demo.webm")}${evidence ? ` and ${evidence.folder}` : ""}`);
    toGif(options.out, options);
    return 0;
  } catch (error) {
    console.error(`The demo could not be recorded: ${error.message}`);
    return 1;
  } finally {
    if (server) await server.stop();
    if (options.keep) say(`Kept ${directory}`);
    else for (let attempt = 0; attempt < 5; attempt++) { try { rmSync(directory, { recursive: true, force: true }); break; } catch { await sleep(300); } }
  }
}

process.exitCode = await main();
