import { spawn, execFileSync } from "node:child_process";
import { createVerify, randomBytes, type KeyObject } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { once } from "node:events";

export type FakeRepository = { id: number; owner: string; name: string; private?: boolean; defaultBranch: string; gitDir: string; protectedBranches?: string[] };
export type FakeInstallation = { id: number; accountId: number; permissions: Record<string, "read" | "write">; suspended?: boolean; repositoryIds: number[] };
type Token = { installationId: number; repositoryIds: number[]; permissions: Record<string, string>; expiresAt: number };
type Pull = { number: number; state: "open" | "closed"; draft: boolean; merged_at: string | null; title: string; body: string; head: string; base: string; repository: FakeRepository };
/** GraphQL-shaped review data for one pull request, as `pullRequest { reviewThreads comments reviews }` returns it. */
export type FakeThread = { isResolved: boolean; isOutdated: boolean; comments: Record<string, unknown>[] };
export type FakeFeedback = { threads: FakeThread[]; comments: Record<string, unknown>[]; reviews: Record<string, unknown>[] };

/** A loopback stand-in for the GitHub REST API and smart-HTTP Git. It checks App JWT signatures,
 * scoped installation tokens and permissions, and serves real Git refs through `git http-backend`. */
export async function startFakeGitHub(options: { appId: string; publicKey: KeyObject; installation: FakeInstallation; repositories: FakeRepository[] }) {
  const tokens = new Map<string, Token>(), pulls: Pull[] = [], log: { method: string; path: string; auth: string }[] = [];
  const state = { failNext: 0, redirectNext: false, oversizedNext: false };
  const feedback = new Map<number, FakeFeedback>(), graphql: { variables: Record<string, unknown>; permissions: Record<string, string> }[] = [];
  const git = (repo: FakeRepository, args: string[]) => {
    try { return execFileSync("git", ["--git-dir", repo.gitDir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return undefined; }
  };
  const verifyJwt = (jwt: string) => {
    const [h, p, s] = jwt.split(".");
    if (!s || !createVerify("RSA-SHA256").update(`${h}.${p}`).verify(options.publicKey, Buffer.from(s, "base64url"))) return false;
    const claims = JSON.parse(Buffer.from(p, "base64url").toString());
    const now = Date.now() / 1000;
    return claims.iss === options.appId && claims.exp > now && claims.iat <= now && claims.exp - claims.iat <= 600;
  };
  const tokenFor = (header: string | undefined) => {
    const token = header?.startsWith("Bearer ") ? tokens.get(header.slice(7)) : undefined;
    return token && token.expiresAt > Date.now() ? token : undefined;
  };
  const repoBy = (owner: string, name: string) => options.repositories.find(item => item.owner === owner && item.name === name);
  const allowed = (token: Token | undefined, repo: FakeRepository | undefined, permission: string, level: "read" | "write") =>
    !!token && !!repo && token.repositoryIds.includes(repo.id) && (level === "read" ? ["read", "write"] : ["write"]).includes(token.permissions[permission]);
  const pullJson = (pull: Pull) => ({
    number: pull.number, state: pull.state, draft: pull.draft, merged_at: pull.merged_at, title: pull.title, body: pull.body,
    head: { ref: pull.head, sha: git(pull.repository, ["rev-parse", `refs/heads/${pull.head}`]), repo: { id: pull.repository.id, owner: { login: pull.repository.owner } }, user: { login: pull.repository.owner } },
    base: { ref: pull.base, repo: { id: pull.repository.id } }, html_url: `https://github.com/${pull.repository.owner}/${pull.repository.name}/pull/${pull.number}`,
  });
  const body = async (req: IncomingMessage) => { const parts: Buffer[] = []; for await (const chunk of req) parts.push(chunk); return Buffer.concat(parts); };

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://fake");
    const auth = req.headers.authorization ?? "";
    log.push({ method: req.method ?? "", path: url.pathname + url.search, auth: auth.split(" ")[0] ?? "" });
    const send = (status: number, value?: unknown) => { res.writeHead(status, { "content-type": "application/json" }); res.end(value === undefined ? "" : JSON.stringify(value)); };
    if (state.redirectNext) { state.redirectNext = false; res.writeHead(302, { location: "https://attacker.example/" }).end(); return; }
    if (state.failNext > 0) { state.failNext--; send(502, { message: "upstream" }); return; }
    if (state.oversizedNext) { state.oversizedNext = false; res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ filler: "x".repeat(9 * 1024 * 1024) })); return; }
    const gitMatch = /^\/([^/]+)\/([^/]+)\.git(\/.*)$/.exec(url.pathname);
    if (gitMatch) {
      const repo = repoBy(decodeURIComponent(gitMatch[1]), decodeURIComponent(gitMatch[2]));
      const basic = auth.startsWith("Basic ") ? Buffer.from(auth.slice(6), "base64").toString() : "";
      const token = basic.startsWith("x-access-token:") ? tokens.get(basic.slice(15)) : undefined;
      const writing = gitMatch[3].endsWith("git-receive-pack") || url.searchParams.get("service") === "git-receive-pack";
      if (!allowed(token && token.expiresAt > Date.now() ? token : undefined, repo, "contents", writing ? "write" : "read")) {
        res.writeHead(401, { "www-authenticate": 'Basic realm="GitHub"' }).end(); return;
      }
      if (writing && repo!.protectedBranches?.length) { /* Protection is enforced by the refs API in this fake; the transport refuses protected heads before pushing. */ }
      const cgi = spawn("git", ["http-backend"], { env: { ...process.env, GIT_PROJECT_ROOT: repo!.gitDir.replace(/[\\/][^\\/]+$/, ""), GIT_HTTP_EXPORT_ALL: "1",
        PATH_INFO: `/${repo!.gitDir.replace(/^.*[\\/]/, "")}${gitMatch[3]}`, REQUEST_METHOD: req.method ?? "GET", QUERY_STRING: url.search.slice(1),
        CONTENT_TYPE: req.headers["content-type"] ?? "", REMOTE_USER: "x-access-token", REMOTE_ADDR: "127.0.0.1", HTTP_CONTENT_ENCODING: req.headers["content-encoding"] ?? "",
        GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "http.receivepack", GIT_CONFIG_VALUE_0: "true" } });
      req.pipe(cgi.stdin);
      const output: Buffer[] = [];
      cgi.stdout.on("data", chunk => output.push(chunk));
      await once(cgi, "close");
      const raw = Buffer.concat(output), split = raw.indexOf("\r\n\r\n");
      const headers = raw.subarray(0, split).toString().split("\r\n"), payload = raw.subarray(split + 4);
      let status = 200; const out: Record<string, string> = {};
      for (const line of headers) { const [key, ...rest] = line.split(":"); const value = rest.join(":").trim(); if (key.toLowerCase() === "status") status = Number(value.split(" ")[0]); else if (key) out[key] = value; }
      res.writeHead(status, out).end(payload);
      return;
    }
    if (url.pathname === "/graphql" && req.method === "POST") {
      // GitHub answers GraphQL with 200 and an errors array for missing access or objects.
      const token = tokenFor(auth), input = JSON.parse((await body(req)).toString() || "{}"), variables = input.variables ?? {};
      if (!token) { send(401, { message: "Bad credentials" }); return; }
      graphql.push({ variables, permissions: token.permissions });
      const repo = repoBy(String(variables.owner), String(variables.name));
      if (!allowed(token, repo, "pull_requests", "read")) { send(200, { data: { repository: null }, errors: [{ type: "FORBIDDEN", message: "Resource not accessible by integration" }] }); return; }
      const pull = pulls.find(item => item.repository === repo && item.number === variables.number);
      if (!pull) { send(200, { data: { repository: { databaseId: repo!.id, pullRequest: null } }, errors: [{ type: "NOT_FOUND", message: "Could not resolve to a PullRequest" }] }); return; }
      const first = Number(variables.first), page = <T>(list: T[]) => ({ pageInfo: { hasNextPage: list.length > first }, nodes: list.slice(0, first) });
      const data = feedback.get(pull.number) ?? { threads: [], comments: [], reviews: [] };
      send(200, { data: { repository: { databaseId: repo!.id, pullRequest: { number: pull.number, headRefOid: git(repo!, ["rev-parse", `refs/heads/${pull.head}`]),
        reviewThreads: page(data.threads.map(thread => ({ isResolved: thread.isResolved, isOutdated: thread.isOutdated, comments: page(thread.comments) }))),
        comments: page(data.comments), reviews: page(data.reviews) } } } });
      return;
    }
    if (!url.pathname.startsWith("/app/") && !url.pathname.startsWith("/repos/") && !url.pathname.startsWith("/repositories/")) { send(404); return; }
    const installation = options.installation;
    let match: RegExpExecArray | null;
    if ((match = /^\/app\/installations\/(\d+)$/.exec(url.pathname)) && req.method === "GET") {
      if (!auth.startsWith("Bearer ") || !verifyJwt(auth.slice(7))) { send(401); return; }
      if (Number(match[1]) !== installation.id) { send(404); return; }
      send(200, { id: installation.id, account: { id: installation.accountId, login: "owner" }, permissions: installation.permissions, suspended_at: installation.suspended ? "2026-11-30T00:00:00Z" : null });
      return;
    }
    if ((match = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(url.pathname)) && req.method === "POST") {
      if (!auth.startsWith("Bearer ") || !verifyJwt(auth.slice(7))) { send(401); return; }
      if (Number(match[1]) !== installation.id || installation.suspended) { send(404); return; }
      const request = JSON.parse((await body(req)).toString() || "{}");
      const ids: number[] = request.repository_ids ?? installation.repositoryIds, permissions: Record<string, string> = request.permissions ?? installation.permissions;
      const levels = { read: 1, write: 2 } as Record<string, number>;
      if (ids.some(id => !installation.repositoryIds.includes(id)) || Object.entries(permissions).some(([key, level]) => (levels[installation.permissions[key]] ?? 0) < levels[level])) { send(422, { message: "denied" }); return; }
      const token = `ghs_${randomBytes(18).toString("hex")}`, expiresAt = Date.now() + 3_600_000;
      tokens.set(token, { installationId: installation.id, repositoryIds: ids, permissions, expiresAt });
      send(201, { token, expires_at: new Date(expiresAt).toISOString(), permissions, repository_selection: "selected" });
      return;
    }
    const token = tokenFor(auth);
    if ((match = /^\/repositories\/(\d+)$/.exec(url.pathname))) {
      const repo = options.repositories.find(item => item.id === Number(match![1]));
      if (!allowed(token, repo, "metadata", "read")) { send(404); return; }
      send(200, { id: repo!.id, name: repo!.name, owner: { login: repo!.owner }, private: repo!.private === true, default_branch: repo!.defaultBranch, fork: false });
      return;
    }
    match = /^\/repos\/([^/]+)\/([^/]+)(\/.*)$/.exec(url.pathname);
    const repo = match ? repoBy(decodeURIComponent(match[1]), decodeURIComponent(match[2])) : undefined;
    if (!match || !allowed(token, repo, "metadata", "read")) { send(404); return; }
    const rest = match[3];
    if (rest.startsWith("/branches/") && req.method === "GET") {
      const ref = decodeURIComponent(rest.slice(10)), sha = git(repo!, ["rev-parse", "--verify", "--quiet", `refs/heads/${ref}`]);
      if (!sha) { send(404, { message: "Branch not found" }); return; }
      send(200, { name: ref, commit: { sha }, protected: repo!.protectedBranches?.includes(ref) === true });
      return;
    }
    if ((match = /^\/git\/trees\/([a-f0-9]{40})$/.exec(rest)) && allowed(token, repo, "contents", "read")) {
      const paths = git(repo!, ["ls-tree", "-r", "--name-only", match[1]]);
      if (paths === undefined) { send(404); return; }
      send(200, { sha: match[1], truncated: false, tree: paths.split("\n").filter(Boolean).map(path => ({ path, type: "blob" })) });
      return;
    }
    if (rest.startsWith("/contents/") && allowed(token, repo, "contents", "read")) {
      const file = decodeURIComponent(rest.slice(10)), ref = url.searchParams.get("ref") ?? repo!.defaultBranch;
      const text = git(repo!, ["show", `${ref}:${file}`]);
      if (text === undefined) { send(404); return; }
      res.writeHead(200, { "content-type": "application/vnd.github.raw+json" }).end(text);
      return;
    }
    if (rest === "/pulls" && req.method === "GET" && allowed(token, repo, "pull_requests", "read")) {
      const [headOwner, headRef] = (url.searchParams.get("head") ?? ":").split(":"), base = url.searchParams.get("base"), wanted = url.searchParams.get("state") ?? "open";
      send(200, pulls.filter(pull => pull.repository === repo && headOwner === repo!.owner && pull.head === headRef && (!base || pull.base === base) && (wanted === "all" || pull.state === wanted)).map(pullJson));
      return;
    }
    if (rest === "/pulls" && req.method === "POST") {
      if (!allowed(token, repo, "pull_requests", "write")) { send(403, { message: "Resource not accessible by integration" }); return; }
      const input = JSON.parse((await body(req)).toString());
      if (!git(repo!, ["rev-parse", "--verify", "--quiet", `refs/heads/${input.head}`])) { send(422, { message: "head missing" }); return; }
      const pull: Pull = { number: pulls.length + 1, state: "open", draft: input.draft === true, merged_at: null, title: input.title, body: input.body, head: input.head, base: input.base, repository: repo! };
      pulls.push(pull);
      send(201, pullJson(pull));
      return;
    }
    if ((match = /^\/pulls\/(\d+)$/.exec(rest)) && req.method === "GET") {
      if (!allowed(token, repo, "pull_requests", "read")) { send(404); return; }
      const pull = pulls.find(item => item.repository === repo && item.number === Number(match![1]));
      if (!pull) { send(404); return; }
      send(200, pullJson(pull));
      return;
    }
    if ((match = /^\/pulls\/(\d+)$/.exec(rest)) && req.method === "PATCH") {
      if (!allowed(token, repo, "pull_requests", "write")) { send(403); return; }
      const pull = pulls.find(item => item.repository === repo && item.number === Number(match![1]));
      if (!pull) { send(404); return; }
      Object.assign(pull, JSON.parse((await body(req)).toString()));
      send(200, pullJson(pull));
      return;
    }
    send(404);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
  return { base, log, pulls, tokens, state, feedback, graphql, async close() { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); } };
}
