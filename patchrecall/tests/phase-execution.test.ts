import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { PhaseDeadlineError, phaseScope, phaseBudgetMs } from "../server/phase-execution";
import { Workflow } from "../server/workflow";
import { Store, defaults } from "../server/store";
import { git } from "../server/process";
import { FixtureMemoryEngine, FixtureRepairEngine, FixtureReviewEngine } from "../server/engines";
import type { Run, Project, ImplementationPhase, Settings } from "../server/types";

async function fixture(phaseTimeoutSeconds?: Settings["phaseTimeoutSeconds"]) {
  const directory = await mkdtemp(path.join(tmpdir(), "phase-deadline-")), root = path.join(directory, "repo");
  await mkdir(root); await git(root, ["init", "-b", "main"]);
  await writeFile(path.join(root, "a.ts"), "export const a = 1;\n");
  await writeFile(path.join(root, "b.ts"), "export const b = 1;\n");
  await git(root, ["add", "."]); await git(root, ["-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-m", "Initial"]);
  const store = new Store(path.join(directory, "data")); await store.load();
  const settings = {...defaults(), maxAttempts:1, ...(phaseTimeoutSeconds ? { phaseTimeoutSeconds } : {})};
  const project = {id:"p",name:"Fixture",path:root,namespace:"deadline-fixture",baseBranch:"main",language:"TypeScript",createdAt:new Date().toISOString(),contextPolicy:"public",visibility:"public",setup:[],checks:[{command:process.execPath,args:["-e","process.exit(0)"]}]} as Project;
  const phases: ImplementationPhase[] = ["a", "b"].map((name,index)=>({id:name,number:index+1,title:`Change ${name}`,description:`Update \`${name}.ts\``,status:"pending"}));
  const run = {id:"r",projectId:"p",projectName:"Fixture",task:"Change a and b",status:"running",createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),phases:["edit","validate","review","remember"].map(id=>({id,status:"pending",detail:"Waiting"})),settings,attempt:0,worktree:root,baseSha:await git(root,["rev-parse","HEAD"]),candidateSha:"",reviewedSha:"",branch:"fixture",checks:[],facts:[],findings:[],changedFiles:[],diff:"",events:[],memoryReceipts:[],implementationPhases:phases} as Run;
  store.data.projects=[project]; store.data.runs=[run]; store.data.settings=settings;
  let fallback=0;
  const workflow = new Workflow(store,new FixtureMemoryEngine(),new FixtureRepairEngine(async()=>{fallback++;throw Error("Unexpected fallback");}),new FixtureReviewEngine());
  workflow.textGenerator=async(_settings,prompt)=>{
    if(prompt.includes("Phase 2:")) throw Error("provider failed exactly here");
    const phase=run.implementationPhases![run.currentPhaseIndex||0];
    const context=JSON.parse(await readFile(path.join(workflow.artifacts(run),`phase-${run.attempt}-${phase.number}-context.json`),"utf8"));
    return JSON.stringify({edits:[{path:context.targets[0].path,baseHash:context.targets[0].baseHash,changes:[{search:"= 1",replace:"= 2"}]}]});
  };
  return {directory,root,store,project,run,phases,workflow,fallback:()=>fallback,dispose:()=>rm(directory,{recursive:true,force:true})};
}

test("one deadline spans generation and correction; pre-cancellation never starts work", async()=>{
  const parent=new AbortController(), scope=phaseScope(parent.signal,70);
  try {
    await scope.wait(()=>delay(45));
    await assert.rejects(scope.wait(()=>delay(60)),PhaseDeadlineError);
  } finally {scope.close();}
  parent.abort(); const stopped=phaseScope(parent.signal,100); let calls=0;
  try {await assert.rejects(stopped.wait(async()=>{calls++;}));assert.equal(calls,0);}finally{stopped.close();}
});

test("phase deadlines inherit existing timeout and accept stable ID or numeric overrides",()=>{
  const run={settings:{timeoutSeconds:600,phaseTimeoutSeconds:{a:20,"2":40}}} as unknown as Run;
  assert.equal(phaseBudgetMs(run,{id:"a",number:1} as ImplementationPhase),20000);
  assert.equal(phaseBudgetMs(run,{id:"b",number:2} as ImplementationPhase),40000);
  assert.equal(phaseBudgetMs(run,{number:3} as ImplementationPhase),600000);
});

test("cancelled late model output is never applied or sent to fallback; source and failure are retained",async()=>{
  const f=await fixture(), parent=new AbortController();
  try {
    f.run.attempt=1; let release!: (value:string)=>void, started!:()=>void;
    const ready=new Promise<void>(resolve=>started=resolve);
    f.workflow.textGenerator=async()=>{started();return new Promise(resolve=>release=resolve);};
    const operation=f.workflow.executeImplementationPhase(f.run,f.phases[0],parent.signal);
    const rejected=assert.rejects(operation,/cancelled/);
    await ready; parent.abort(new Error("cancelled by fixture")); await rejected;
    release('{"edits":[]}'); await delay(30);
    assert.match(await readFile(path.join(f.root,"a.ts"),"utf8"),/= 1/);
    const receipt=f.phases[0].executions![0]; assert.equal(receipt.status,"cancelled");assert.equal(f.fallback(),0);
    const snapshot=JSON.parse(await readFile(path.join(f.workflow.artifacts(f.run),receipt.snapshot!),"utf8"));
    assert.equal(Buffer.from(snapshot.files[0].contentBase64,"base64").toString(),"export const a = 1;\n");
    assert.equal(receipt.reason,"cancelled by fixture");
  }finally{await f.dispose();}
});

test("timed-out noncooperative generator releases the phase and records a timed-out receipt",async()=>{
  const f=await fixture({a:1});
  try {
    f.run.attempt=1;
    f.workflow.textGenerator=()=>new Promise(()=>{});
    await assert.rejects(f.workflow.executeImplementationPhase(f.run,f.phases[0],new AbortController().signal),PhaseDeadlineError);
    assert.equal(f.phases[0].executions![0].status,"timed-out");assert.equal(f.phases[0].status,"failed");assert.equal(f.fallback(),0);
  }finally{await f.dispose();}
});

test("resume skips applied phases even at attempt limit, validates/reviews the candidate and retains old receipts",async()=>{
  const f=await fixture();
  try {
    await assert.rejects(f.workflow.cycle(f.run,new AbortController().signal),/provider failed exactly here/);
    f.run.status="blocked"; const firstExecution=f.phases[0].executions![0].id;
    assert.equal(f.phases[0].status,"applied");assert.equal(f.run.phaseResume!.index,1);
    f.workflow.textGenerator=async()=>{
      assert.equal(f.run.currentPhaseIndex,1);
      const context=JSON.parse(await readFile(path.join(f.workflow.artifacts(f.run),"phase-1-2-context.json"),"utf8"));
      return JSON.stringify({edits:[{path:"b.ts",baseHash:context.targets[0].baseHash,changes:[{search:"= 1",replace:"= 2"}]}]});
    };
    await f.workflow.action(f.run,"resume"); await f.workflow.activeTasks.get(f.run.id);
    assert.equal(f.run.status,"awaiting_memory"); assert.equal(f.run.attempt,1);
    assert.equal(f.phases[0].executions!.length,1); assert.equal(f.phases[0].executions![0].id,firstExecution);
    assert.equal(f.phases[1].executions!.length,2); assert.equal(f.phases[1].executions![0].status,"failed");
    assert.equal(f.run.reviewedSha,f.run.candidateSha);assert.ok(f.run.checks.every(check=>check.code===0));assert.equal(f.fallback(),0);
  }finally{await f.dispose();}
});

test("restart preserves the checkpoint; changing tracked or untracked source blocks resume",async()=>{
  const f=await fixture();
  try {
    await assert.rejects(f.workflow.cycle(f.run,new AbortController().signal));
    f.run.status="running";f.phases[1].status="building";f.phases[1].executions!.at(-1)!.status="running";await f.store.save();
    const restored=new Store(f.store.directory);await restored.load();const run=restored.data.runs[0];
    assert.deepEqual(run.phaseResume,f.run.phaseResume);
    const workflow=new Workflow(restored,new FixtureMemoryEngine());
    await workflow.recoverInterrupted();
    assert.equal(run.status,"blocked");assert.equal(run.implementationPhases![1].executions!.at(-1)!.status,"failed");
    await writeFile(path.join(f.root,"untracked.ts"),"concurrent change");
    await assert.rejects(workflow.action(run,"resume"),/candidate changed/);
    await rm(path.join(f.root,"untracked.ts"));await writeFile(path.join(f.root,"a.ts"),"changed applied work");
    await assert.rejects(workflow.action(run,"resume"),/candidate changed/);
    assert.equal(run.status,"blocked");assert.equal(workflow.busy(),false);
  }finally{await f.dispose();}
});

test("malformed output and its exact failure remain in a separate execution receipt",async()=>{
  const f=await fixture();
  try {
    f.run.attempt=1;let calls=0;f.workflow.textGenerator=async()=>{calls++;return "malformed JSON";};
    await assert.rejects(f.workflow.executeImplementationPhase(f.run,f.phases[0],new AbortController().signal),SyntaxError);
    const receipt=f.phases[0].executions![0];assert.equal(calls,2);assert.equal(receipt.outputs.length,2);
    for(const output of receipt.outputs)assert.equal(await readFile(path.join(f.workflow.artifacts(f.run),output),"utf8"),"malformed JSON");
    const disk=JSON.parse(await readFile(path.join(f.workflow.artifacts(f.run),"phases",receipt.id,"receipt.json"),"utf8"));
    assert.equal(disk.reason,receipt.reason);assert.equal(disk.status,"failed");assert.equal(disk.stage,"correction");
  }finally{await f.dispose();}
});
