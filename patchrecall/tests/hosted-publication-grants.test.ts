import test from "node:test";
import assert from "node:assert/strict";
import type { Pool } from "pg";
import { assessPolicy } from "../server/contribution-policy";
import { assertPublicationGrant, assertPublicationPolicy, PublicationError, PublicationGrantService, type PublicationIntent, type RepositoryGrant } from "../server/hosted/publication";

const refused = (error: unknown) => error instanceof PublicationError;
function grant(): RepositoryGrant { return { id: "grant", tenantId: "tenant", workspaceId: "workspace", projectId: "project", installationId: "1", repositoryId: "2", headRepositoryId: "2", owner: "fixture", name: "repository", private: false, revision: 1, status: "active", expiresAt: new Date(Date.now()+60000).toISOString(), snapshotDigest: "a".repeat(64), policy: { ...assessPolicy({}), digest: "b".repeat(64), sourceSha: "c".repeat(40) }, snapshot: { installationId: "1", accountId: "3", repositoryId: "2", headRepositoryId: "2", owner: "fixture", name: "repository", private: false, thirdPartyFork: false, headProtected: false, permissions: { contents: "write", pullRequests: "write" }, baseRef: "main", baseSha: "c".repeat(40), headOwner: "fixture", headRef: "fix/example", headSha: null, policyFiles: {}, policyReadErrors: [], suspended: false, revoked: false } }; }
test("policy refusal is complete, explicit and tied to user-approved disclosure text", () => {
  const current = grant(); assert.doesNotThrow(() => assertPublicationPolicy(current, { body: "Synthetic change" }));
  for (const policy of [{ ...current.policy, readStatus: "unreadable" as const }, { ...current.policy, ai: { stance: "banned" as const } }, { ...current.policy, ai: { stance: "conditional" as const } }, { ...current.policy, cla: { required: true } }, { ...current.policy, ai: { stance: "disclosure" as const } }]) assert.throws(() => assertPublicationPolicy({ ...current, policy }, { body: "Synthetic change" }), refused);
  assert.doesNotThrow(() => assertPublicationPolicy({ ...current, policy: { ...current.policy, ai: { stance: "conditional" }, cla: { required: true } } }, { body: "AI-assisted change", policyConfirmed: true, claSigned: true }));
});
test("current grant accepts the operation's exact pushed head and rejects changed base, target, policy or permission", () => {
  const current=grant(), candidate="d".repeat(40), intent={grant:current,policy:current.policy,approval:{body:"Fixture",candidate:{sha:candidate},target:{kind:"remote-pr",repositoryId:current.repositoryId,grantId:current.id,baseRef:current.snapshot.baseRef,baseSha:current.snapshot.baseSha,headOwner:current.snapshot.headOwner,headRef:current.snapshot.headRef,expectedHeadSha:null}}} as unknown as PublicationIntent;
  assert.doesNotThrow(()=>assertPublicationGrant(intent,current,"prepared"));
  const pushed={...current,snapshot:{...current.snapshot,headSha:candidate}};assert.throws(()=>assertPublicationGrant(intent,pushed,"prepared"),refused);assert.doesNotThrow(()=>assertPublicationGrant(intent,pushed,"push-intent"));
  for(const changed of [{...current,headRepositoryId:"9"},{...current,policy:{...current.policy,digest:"e".repeat(64)}},{...current,snapshot:{...current.snapshot,baseSha:"f".repeat(40)}},{...current,snapshot:{...current.snapshot,headSha:"f".repeat(40)}},{...current,snapshot:{...current.snapshot,permissions:{contents:"read" as const,pullRequests:"write" as const}}}])assert.throws(()=>assertPublicationGrant(intent,changed,"pr-intent"),refused);
});
test("a live or environment-backed GitHub adapter cannot silently enable hosted publication", () => {
  assert.throws(()=>new PublicationGrantService({} as Pool,{qualification:"live" as "local-fixture",async refresh(){throw Error("never called");}}),refused);
});
