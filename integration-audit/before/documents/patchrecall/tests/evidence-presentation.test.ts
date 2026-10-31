import test from "node:test";
import assert from "node:assert/strict";
import { candidateVerified } from "../src/lib/evidence-presentation";
import type { Run } from "../server/types";
const sha = "a".repeat(40);
const verified: Partial<Run> = { status:"completed", candidateSha:sha, reviewedSha:sha, phases:[{id:"review",status:"done",detail:"Recorded review"}], checks:[{command:{command:"test",args:[]},code:0,output:"passed",at:"2026-10-31",commitSha:sha}], findings:[] };
test("verification identifies the exact checked and reviewed candidate", () => assert.equal(candidateVerified(verified), true));
for (const [name, change] of Object.entries({ legacy:{checks:[]}, applied:{reviewedSha:""}, staleReview:{reviewedSha:"b".repeat(40)}, staleCheck:{checks:[{...verified.checks![0],commitSha:"b".repeat(40)}]}, missingCheckIdentity:{checks:[{...verified.checks![0],commitSha:undefined}]}, failure:{checks:[{...verified.checks![0],code:1}]}, launchError:{checks:[{...verified.checks![0],error:"Command failed to launch"}]}, findings:{findings:[{id:"f",file:"file.ts",severity:"high",body:"Recorded finding"}]}, incompleteReview:{reviewError:"Reviewer unavailable"}, skippedReview:{phases:[{id:"review" as const,status:"skipped" as const,detail:"Skipped by policy"}]}, answer:{kind:"ask" as const} })) {
  test(name + " does not receive verification styling", () => assert.equal(candidateVerified({...verified,...change}), false));
}
test("absent record stays neutral", () => { assert.equal(candidateVerified(null),false); assert.equal(candidateVerified(),false); });
