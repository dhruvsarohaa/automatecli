import { readFile, realpath, stat, mkdir, rename, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { execute, git, findExecutable } from "./process";
import { scrubbedEnvironment } from "./env";
import type { Command, Project } from "./types";

export { findExecutable };

export function filesystemIdentity(input: string): string {
  const resolved = path.resolve(input);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

export function githubUrl(input: string): { url: string; owner: string; repository: string } {
  let value = input.trim();
  if (value.startsWith("git@github.com:")) value = "https://github.com/" + value.slice("git@github.com:".length);
  let parsed: URL;
  try { parsed = new URL(value); } catch { throw new Error("Enter a GitHub repository URL, for example https://github.com/owner/repository."); }
  if (parsed.protocol !== "https:" || parsed.hostname !== "github.com" || parsed.port || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error("Use an HTTPS github.com repository URL without credentials, query parameters, or a fragment. Private clones use your existing Git credentials.");
  }
  const parts = parsed.pathname.replace(/\/+$/, "").split("/").filter(Boolean);
  if (parts.length !== 2 || !/^[a-z\d][a-z\d-]{0,38}$/i.test(parts[0])) throw new Error("Use the repository root URL: https://github.com/owner/repository.");
  const repository = parts[1].replace(/\.git$/i, "");
  if (!/^[a-z\d_.-]+$/i.test(repository) || [".", ".."].includes(repository)) throw new Error("That GitHub repository name is invalid.");
  return { owner: parts[0], repository, url: `https://github.com/${parts[0]}/${repository}.git` };
}

export class RepositoryConnector {
  private clones = new Map<string, Promise<Project>>();
  constructor(public directory: string, private run = execute) {}
  async connect(input: { path?: string; url?: string }, signal?: AbortSignal, onStaging?: (path: string) => Promise<void>) {
    signal?.throwIfAborted();
    if (input.path && !input.url) return inspectProject(input.path, signal);
    if (!input.url || input.path) throw new Error("Choose either a GitHub URL or a local repository directory.");
    const source = githubUrl(input.url);
    const key = source.url;
    if (this.clones.has(key)) return this.clones.get(key)!;
    const pending = this.clone(source, signal, onStaging);
    this.clones.set(key, pending);
    try { return await pending; } finally { this.clones.delete(key); }
  }
  private async clone(source: ReturnType<typeof githubUrl>, signal?: AbortSignal, onStaging?: (path: string) => Promise<void>): Promise<Project> {
    const root = path.resolve(this.directory, "repositories");
    await mkdir(root, { recursive: true });
    const suffix = createHash("sha256").update(source.url.toLowerCase()).digest("hex").slice(0, 10);
    const destination = path.join(root, `repo-${suffix}`);
    if (!existsSync(destination)) {
      const temporary = path.join(root, `.clone-${randomUUID()}`);
      try {
        await onStaging?.(temporary);
        signal?.throwIfAborted();
        const result = await this.run({ command: "git", args: ["-c", "protocol.file.allow=never", "-c", "core.longpaths=true", "clone", "--progress", "--", source.url, temporary] }, {
          timeoutMs: 300_000, signal, inheritEnv: false, env: { ...scrubbedEnvironment(), GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" },
        });
        if (result.code !== 0) throw new Error(`GitHub clone failed. Check the URL and your Git credentials/repository access. ${result.output.slice(-1000)}`);
        await rename(temporary, destination);
      } finally {
        // Only our newly allocated staging directory may be removed, never a user checkout.
        if (path.dirname(path.resolve(temporary)) === root && path.basename(temporary).startsWith(".clone-")) await rm(temporary, { recursive: true, force: true });
      }
    }
    const remote = await git(destination, ["remote", "get-url", "origin"]);
    if (githubUrl(remote).url.toLowerCase() !== source.url.toLowerCase()) throw new Error("The managed clone has a different origin. Inspect it before reconnecting.");
    signal?.throwIfAborted();
    const project = await inspectProject(destination, signal);
    return { ...project, name: `${source.owner}/${source.repository}`, sourceUrl: source.url, managed: true,
      source: { ...project.source!, kind: "remote_git", location: source.url, provider: "github", ownership: "application" } };
  }
}

function npmCommand(args: string[]): Command {
  const cli = process.env.npm_execpath || path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
  return { command: process.execPath, args: [cli, ...args] };
}

/** A JavaScript file Node's built-in test runner finds by itself: *.test.js, *-test.js, or any .js file in a test/ folder. */
const JS_TEST_FILE = /(?:^|\/)[^/]+[.-]test\.[cm]?js$|(?:^|\/)tests?\/[^/]+\.[cm]?js$/;

export async function detectToolchain(folder: string, files: string[], readText?: (file: string) => Promise<string>): Promise<Pick<Project, "language" | "setup" | "checks" | "runtime">> {
  const has = (file: string) => files.includes(file);
  const text = readText || (async (file: string) => readFile(path.join(folder, file), "utf8"));
  let language = "Mixed"; let setup: Command[] = []; let checks: Command[] = [];
  let requirements: string[] = []; let image: string | undefined; let toolchain = "Custom commands";
  const notes: string[] = [];
  let container = false;
  if (has("package.json")) {
    let pkg: any = {};
    try { pkg = JSON.parse(await text("package.json")) ?? {}; }
    catch { notes.push("package.json is not valid JSON, so its scripts could not be read. Fix it, or add a validation command in Repository settings."); }
    language = files.some(f => /\.tsx?$/.test(f)) ? "TypeScript" : "JavaScript";
    toolchain = "Node.js"; requirements = [process.execPath];
    const scripts = pkg.scripts || {};
    let manager: "npm" | "pnpm" | "yarn" = has("pnpm-lock.yaml") ? "pnpm" : has("yarn.lock") ? "yarn" : "npm";
    if (/^(npm|pnpm|yarn)@/.test(pkg.packageManager || "")) manager = pkg.packageManager.split("@")[0];
    const managerSpec = typeof pkg.packageManager === "string" && /^(pnpm|yarn)@[\d][\w.+-]*$/.test(pkg.packageManager) ? pkg.packageManager : manager;
    const modernYarn = manager === "yarn" && /^yarn@(?:[2-9]|[1-9]\d)/.test(managerSpec);
    const managerPackage = modernYarn ? managerSpec.replace(/^yarn@/, "@yarnpkg/cli-dist@") : managerSpec;
    const command = (args: string[]) => manager === "npm" ? npmCommand(args) : npmCommand(["exec", "--yes", `--package=${managerPackage}`, "--", manager, ...args]);
    setup = [command(manager === "npm" ? has("package-lock.json") || has("npm-shrinkwrap.json") ? ["ci", "--no-audit", "--no-fund"] : ["install", "--package-lock=false", "--no-audit", "--no-fund"] : manager === "pnpm" ? ["install", "--frozen-lockfile"] : ["install", modernYarn ? "--immutable" : "--frozen-lockfile"])];
    const usable = (name: string) => typeof scripts[name] === "string" && !/no test specified|--watch(?:\s|$|=)|\b(?:next dev|vite dev)\b/.test(scripts[name]);
    for (const name of ["test", "typecheck", "lint", "build"]) {
      if (!usable(name)) continue;
      const args = name === "test" && /\bvitest\b/.test(scripts[name]) && !/\brun\b/.test(scripts[name]) ? ["run", name, "--", "--run"] : ["run", name];
      checks.push(command(args));
    }
    if (!usable("test")) {
      // No `test` script is common: CI-style names, or plain JavaScript test files that Node's own runner can run.
      const alternative = ["test:ci", "test:unit"].find(usable);
      const dependencies = { ...pkg.dependencies, ...pkg.devDependencies };
      const framework = ["jest", "vitest", "mocha", "ava", "jasmine", "tap", "@playwright/test"].find(name => name in dependencies);
      if (alternative) { checks.unshift(command(["run", alternative])); notes.push(`There is no "test" script, so the "${alternative}" script is used as the test check.`); }
      else if (!framework && files.some(f => JS_TEST_FILE.test(f))) {
        checks.unshift({ command: process.execPath, args: ["--test"] });
        notes.push('There is no "test" script, but JavaScript test files exist, so the check is Node\'s built-in test runner (node --test).');
      } else if (framework) notes.push(`${framework} is a dependency but no "test" script runs it. Add one to package.json, or set the check in Repository settings.`);
    }
    if (manager !== "npm") notes.push(`${managerSpec} is provisioned by npm exec in its package cache; dependencies install in the run worktree.`);
    if (!checks.some(check => check.args.includes("test") || check.args.includes("--test") || /^test:/.test(check.args[check.args.length - 1] ?? ""))) notes.push("No usable test script was detected. Build/lint checks do not establish behavioral correctness.");
    if (pkg.engines?.node) notes.push(`Repository requests Node ${pkg.engines.node}; host Node is ${process.version}. Setup reports incompatible versions explicitly.`);
  } else if (has("pom.xml")) {
    language = "Java"; toolchain = "Maven / Java"; image = "maven:3-eclipse-temurin-21";
    const hasWrapper = has("mvnw") || has("mvnw.cmd");
    const wrapper = hasWrapper ? (process.platform === "win32" && has("mvnw.cmd") ? ".\\mvnw.cmd" : "./mvnw") : undefined;
    const mvn = wrapper || findExecutable("mvn"); container = !mvn;
    requirements = [mvn || "docker"]; checks = [{ command: mvn || "mvn", args: ["--batch-mode", "test"] }];
    setup = [{ command: mvn || "mvn", args: ["--batch-mode", "dependency:go-offline"] }];
    if (wrapper) notes.push("Using repository Maven wrapper (mvnw).");
    else notes.push("The fallback image supplies Java 21. Select a compatible image in Repository settings if this project requires another JDK.");
  } else if (has("build.gradle") || has("build.gradle.kts")) {
    language = "Java / Kotlin"; toolchain = "Gradle / Java"; image = "gradle:8-jdk21";
    const hasWrapper = has("gradlew") || has("gradlew.bat");
    const wrapper = hasWrapper ? (process.platform === "win32" && has("gradlew.bat") ? ".\\gradlew.bat" : "./gradlew") : undefined;
    const gradle = wrapper || findExecutable("gradle"); container = !gradle;
    requirements = [gradle || "docker"]; checks = [{ command: gradle || "gradle", args: ["--no-daemon", "test"] }];
    if (wrapper) notes.push("Using repository Gradle wrapper (gradlew).");
    else notes.push("Use a matching Gradle/JDK image when the project requires versions other than the fallback Gradle 8 / JDK 21.");
  } else if (has("Cargo.toml")) {
    language = "Rust"; toolchain = "Cargo"; image = "rust:1"; const cargo = findExecutable("cargo"); container = !cargo;
    requirements = [cargo || "docker"]; setup = [{ command: cargo || "cargo", args: ["fetch"] }]; checks = [{ command: cargo || "cargo", args: ["test"] }];
  } else if (has("go.mod")) {
    language = "Go"; toolchain = "Go"; image = "golang:1"; const go = findExecutable("go"); container = !go;
    requirements = [go || "docker"]; setup = [{ command: go || "go", args: ["mod", "download"] }]; checks = [{ command: go || "go", args: ["test", "./..."] }];
  } else if (has("CMakeLists.txt")) {
    language = "C/C++"; toolchain = "CMake / CTest"; requirements = ["cmake", "ctest"];
    setup = [{ command: "cmake", args: ["-S", ".", "-B", "build"] }];
    checks = [{ command: "cmake", args: ["--build", "build"] }, { command: "ctest", args: ["--test-dir", "build", "--output-on-failure", "--no-tests=error"] }];
    notes.push("A compiler and any project-specific native dependencies must be available to CMake.");
  } else if (files.some(f => /\.(csproj|fsproj)$/.test(f))) {
    language = "C# / F#"; toolchain = ".NET"; const dotnet = findExecutable("dotnet"); container = !dotnet;
    let version = "8.0";
    if (has("global.json")) { const sdk = JSON.parse(await text("global.json")).sdk?.version; if (/^\d+\.\d+/.test(sdk || "")) version = sdk.match(/^\d+\.\d+/)[0]; }
    image = `mcr.microsoft.com/dotnet/sdk:${version}`; requirements = [dotnet || "docker"];
    setup = [{ command: dotnet || "dotnet", args: ["restore"] }]; checks = [{ command: dotnet || "dotnet", args: ["test", "--no-restore"] }];
  } else if (has("pyproject.toml") || has("setup.py") || has("requirements.txt") || has("setup.cfg") || has("Pipfile")) {
    language = "Python"; toolchain = "Python / pytest"; const uv = findExecutable("uv"); container = !uv; image = "python:3.12-slim";
    requirements = [uv || "docker"];
    const python = container ? "/workspace/.venv/bin/python" : `{worktree}/.venv/${process.platform === "win32" ? "Scripts/python.exe" : "bin/python"}`;
    if (uv && has("uv.lock")) setup.push({ command: uv, args: ["sync", "--frozen", "--python", "3.12"] });
    else setup.push(uv ? { command: uv, args: ["venv", "--python", "3.12", ".venv"] } : { command: "python", args: ["-m", "venv", ".venv"] });
    const install = (args: string[]): Command => uv ? { command: uv, args: ["pip", "install", "--python", python, ...args] } : { command: python, args: ["-m", "pip", "install", ...args] };
    if (!(uv && has("uv.lock"))) {
      if (has("requirements.txt")) setup.push(install(["-r", "requirements.txt"]));
      else if (has("pyproject.toml") || has("setup.py")) setup.push(install(["-e", "."]));
    }
    if (has("requirements-dev.txt")) setup.push(install(["-r", "requirements-dev.txt"]));
    setup.push(install(["pytest"]));
    checks = [{ command: python, args: ["-m", "pytest"] }];
    notes.push("Python dependencies are isolated in the run's .venv. pytest reports no-tests and missing optional dependencies as explicit failures.");
    if (!uv && has("uv.lock")) notes.push("This fallback installs the pyproject dependencies with pip. Configure a uv-enabled image if exact uv.lock resolution is required.");
  } else if (files.some(f => f.endsWith(".py"))) {
    language = "Python"; toolchain = "Python / pytest"; const uv = findExecutable("uv"); container = !uv; image = "python:3.12-slim";
    requirements = [uv || "docker"];
    const python = container ? "/workspace/.venv/bin/python" : `{worktree}/.venv/${process.platform === "win32" ? "Scripts/python.exe" : "bin/python"}`;
    setup.push(uv ? { command: uv, args: ["venv", "--python", "3.12", ".venv"] } : { command: "python", args: ["-m", "venv", ".venv"] });
    setup.push(uv ? { command: uv, args: ["pip", "install", "--python", python, "pytest"] } : { command: python, args: ["-m", "pip", "install", "pytest"] });
    checks = [{ command: python, args: ["-m", "pytest"] }];
    notes.push("Python dependencies are isolated in the run's .venv. Inferred from stray Python source files without an explicit manifest.");
  } else if (has("deno.json") || has("deno.jsonc")) {
    language = files.some(f => /\.tsx?$/.test(f)) ? "TypeScript" : "JavaScript"; toolchain = "Deno"; image = "denoland/deno:2"; const deno = findExecutable("deno"); container = !deno;
    requirements = [deno || "docker"]; checks = [{ command: deno || "deno", args: ["test"] }];
    notes.push("Deno projects declare no install step; deno test downloads and caches imports when it runs.");
  } else if (files.some(f => JS_TEST_FILE.test(f))) {
    // Plain JavaScript with test files and no manifest: Node's built-in runner finds them itself, with nothing to install.
    language = "JavaScript"; toolchain = "Node.js test runner"; requirements = [process.execPath];
    checks = [{ command: process.execPath, args: ["--test"] }];
    notes.push("No package.json, so the check is Node's built-in test runner (node --test), which finds *.test.js and test/ files itself.");
  } else if (has("Makefile") && /^test\s*:/m.test(await text("Makefile").catch(() => ""))) {
    // Last resort: a make test target is the repository's own statement of how it is tested.
    language = "Mixed"; toolchain = "make"; const make = findExecutable("make"); requirements = [make || "make"];
    checks = [{ command: make || "make", args: ["test"] }];
    notes.push("The check is the Makefile's test target (make test). make and the project's own toolchain must be installed on this machine.");
  }
  if (!checks.length) notes.push("No reliable validation command could be inferred. Add an executable validation command in Repository settings before running.");
  if (container) notes.push("A container supplies the missing toolchain. Docker must be installed and running; the selected image is pulled automatically on first use.");
  return { language, setup, checks, runtime: { mode: container ? "container" : "host", image: container ? image : undefined, toolchain, requirements, notes } };
}

export async function inspectProject(input: string, signal?: AbortSignal): Promise<Project> {
  signal?.throwIfAborted();
  const folder = await realpath(input).catch(error => { if (error.code === "ENOENT") throw new Error("That directory does not exist. Enter an existing repository directory or choose GitHub URL."); throw error; });
  if (!(await stat(folder)).isDirectory()) throw new Error("Choose a repository directory.");
  const repository = await realpath(await git(folder, ["rev-parse", "--show-toplevel"], signal));
  if (filesystemIdentity(repository) !== filesystemIdentity(folder)) throw new Error(`Use the repository root: ${repository}`);
  const files = (await git(folder, ["ls-files"], signal)).split("\n");
  const configuration = await detectToolchain(folder, files);
  const branch = await git(folder, ["branch", "--show-current"], signal);
  const initialRevision = await git(folder, ["rev-parse", "--verify", "HEAD^{commit}"], signal).catch(() => undefined);
  signal?.throwIfAborted();
  return { id: randomUUID(), name: path.basename(folder), path: folder,
    namespace: `repo_${createHash("sha256").update(filesystemIdentity(folder)).digest("hex").slice(0, 20)}`,
    source: { kind: "local_git", location: folder, ownership: "user", initialRevision },
    baseBranch: branch || "HEAD", ...configuration, autoConfigure: true, createdAt: new Date().toISOString() };
}

export async function autoConfigure(project: Project, commit = "HEAD") {
  let files: string[] = [];
  try {
    const list = await git(project.path, ["ls-tree", "-r", "--name-only", commit]);
    files = list.split("\n").map(f => f.trim()).filter(Boolean);
  } catch {
    files = (await git(project.path, ["ls-files"])).split("\n").map(f => f.trim()).filter(Boolean);
  }
  const readCommittedText = async (file: string) => {
    try {
      return await git(project.path, ["show", `${commit}:${file}`]);
    } catch {
      return readFile(path.join(project.path, file), "utf8");
    }
  };
  Object.assign(project, await detectToolchain(project.path, files, readCommittedText), { autoConfigure: true });
  project.baseBranch = await git(project.path, ["branch", "--show-current"]) || "HEAD";
}

