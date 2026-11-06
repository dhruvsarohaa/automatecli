// The agent's repository for one instance: the upstream repository at base_commit and nothing after it.
// A local bare cache holds the upstream history (configurable, gitignored). The agent's repository is made from it with a
// depth-1 fetch of base_commit, so it has no remote, no tags, no other branch and none of the later history, including the fix.
import { mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { execute, redact } from "../../server/process";
import { gitEnvironment } from "../../server/env";
import type { AgentInstance } from "./agent-view";

export interface RepoProvider {
  /** Creates a git repository at `destination` checked out at the instance's base commit. Returns that commit. */
  prepare(instance: AgentInstance, destination: string): Promise<{ baseSha: string }>;
}

async function run(cwd: string | undefined, args: string[], timeoutMs = 3_600_000): Promise<string> {
  const result = await execute({ command: "git", args }, { cwd, timeoutMs, inheritEnv: false, env: gitEnvironment() });
  if (result.code !== 0) throw new Error(`git ${args[0]} failed: ${redact(result.output).trim().slice(-400)}`);
  return result.output.trim();
}

export class GitCacheRepoProvider implements RepoProvider {
  constructor(private readonly cacheDirectory: string, private readonly urlFor: (repo: string) => string = repo => `https://github.com/${repo}.git`) {}
  cachePath(repo: string) { return path.join(this.cacheDirectory, `${repo.replace("/", "__")}.git`); }

  /** Makes sure the cache has the base commit. Needs the network the first time (or a local `urlFor` in tests). */
  async ensureCached(instance: AgentInstance): Promise<string> {
    const cache = this.cachePath(instance.repo);
    await mkdir(this.cacheDirectory, { recursive: true });
    if (!existsSync(cache)) {
      await run(undefined, ["clone", "--bare", "--quiet", this.urlFor(instance.repo), cache]);
      await run(cache, ["config", "uploadpack.allowAnySHA1InWant", "true"]);
    }
    const has = await run(cache, ["cat-file", "-e", `${instance.baseCommit}^{commit}`]).then(() => true, () => false);
    if (!has) {
      await run(cache, ["fetch", "--quiet", "origin", instance.baseCommit]).catch(() => run(cache, ["fetch", "--quiet", "origin", "+refs/heads/*:refs/heads/*", "+refs/tags/*:refs/tags/*"]));
      await run(cache, ["cat-file", "-e", `${instance.baseCommit}^{commit}`]);
    }
    return cache;
  }

  async prepare(instance: AgentInstance, destination: string): Promise<{ baseSha: string }> {
    const cache = await this.ensureCached(instance);
    await mkdir(destination, { recursive: true });
    await run(destination, ["init", "-q", "-b", "main"]);
    await run(destination, ["fetch", "--quiet", "--depth=1", "--no-tags", pathToFileURL(cache).href, instance.baseCommit]);
    await run(destination, ["update-ref", "refs/heads/main", "FETCH_HEAD"]);
    await run(destination, ["checkout", "-q", "-f", "main"]);
    const head = await run(destination, ["rev-parse", "HEAD"]);
    if (head !== instance.baseCommit) throw new Error(`The prepared repository is at ${head}, not at the base commit ${instance.baseCommit}.`);
    const refs = (await run(destination, ["for-each-ref", "--format=%(refname)"])).split("\n").filter(Boolean);
    if (refs.length !== 1 || refs[0] !== "refs/heads/main" || await run(destination, ["remote"]) || await run(destination, ["tag", "-l"])) throw new Error("The prepared repository holds more than the base commit's branch.");
    return { baseSha: head };
  }
}
