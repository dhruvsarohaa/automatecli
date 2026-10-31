const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const req = createRequire(path.join(__dirname, '../patchrecall/package.json'));
req('tsx/cjs');
const { arithmeticSummary } = req('./tests/fixtures/repository-summary.ts');
const { summarizeMetrics } = req('./server/run-metrics.ts');
const { chromium } = require('C:/Users/dsaro/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const phase = 'ui'; const uiUrl = process.argv[2] || 'http://127.0.0.1:3106'; let mode = 'saved';
const baseline = phase === 'before';
const out = path.join(__dirname, phase, 'browser');
fs.mkdirSync(out, { recursive: true });
const at = '2026-10-31T03:00:00.000Z', sha = 'ab1234567890'.repeat(4).slice(0,40);
const settings = { aider:{command:'aider',args:[]},greptile:{command:'greptile',args:[]},python:{command:'python',args:[]},model:'fixture-model',memoryProvider:'gemini',memoryMode:'local',memoryModel:'',embeddingModel:'',rerankerModel:'',memoryBaseUrl:'',embeddingBaseUrl:'',maxAttempts:3,timeoutSeconds:600,reviewMode:'selected-model',codingConnection:{mode:'local',provider:'ollama'} };
const project = {id:'type-layout-fixture', name:'Source inspection fixture', path:'C:/fixture/source', namespace:'fixture',baseBranch:'feature/source-evidence',language:'TypeScript',setup:[],checks:[{command:'node',args:['--test']}],createdAt:at,contextPolicy:'local-only'};
const runs = ['completed','blocked'].map((status,index)=>({id:`fixture-run-${index}`, projectId:project.id,projectName:project.name,task:index ? 'Preserve a long repository path when validation cannot start — verify the recorded reason is still readable on a small screen' : 'Keep calculation behavior separate from request handling',createdAt:at,updatedAt:'2026-10-31T03:02:07.000Z',status,phases:['prepare','diagnose','recall','plan','edit','validate','review','remember'].map(id=>({id,status: index && id==='validate'?'failed':'done',detail:'Fixture evidence for layout verification.'})),attempt:2,branch:'candidate/source-inspection-with-a-long-branch-name',worktree:'C:/fixture/candidate',baseSha:sha,candidateSha:sha,reviewedSha:index?'':sha,settings,facts:[{uuid:'fact',fact:'Preserve source and candidate identities.',source:['src/calculate.ts']}],findings:[],checks:[{command:{command:'node',args:['--test']},code:index?1:0,output:'Fixture check output\n123 cases captured.',at,commitSha:sha}],diff:'diff --git a/src/calculate.ts b/src/calculate.ts\n--- a/src/calculate.ts\n+++ b/src/calculate.ts\n@@ -1 +1 @@\n-return a-b;\n+return a+b;',changedFiles:['src/calculate.ts'],events:[],...(index?{error:'Validation stopped because the configured runtime was unavailable. The original repository was retained; inspect the command and environment before retrying.'}:{}),metrics:{version:1,startedAt:at,updatedAt:at,durationMs:127125,sessions:1,active:false,outcome:index?'blocked':'completed',operations:{validation:{calls:3,totalMs:7125,maxMs:3500,lastMs:2500,failed:index?1:0,cancelled:0}},counters:{editExecutions:2,corrections:1,fallbacks:0},samples:[]}}));
const state={settings,projects:[project,...[1,2,3].map(i=>({...project,id:`additional-${i}`,name:`Additional fixture repository ${i}`}))],runs,revision:1};
const summary=arithmeticSummary();
summary.gettingStarted.commands=[{id:'fixture-test-command',label:'Run the tests',command:'node --test tests/calculate.test.ts',purpose:'test',directory:'.',source:'package.json',line:6,reason:'Inspect the existing calculation behavior.',files:['package.json']}];
const analysis={contractVersion:3,status:'ready',sha,model:'Fixture interpretation',summary,map:{edges:[{from:'src/main.ts',to:'src/calculate.ts'},{from:'src/main.ts',to:'src/response.ts'},{from:'tests/calculate.test.ts',to:'src/calculate.ts'}],coverage:{inspected:4,totalSourceFiles:4,limits:[]}},exploration:{status:'covered',completed:4,total:4,files:4,skipped:0,detail:'Fixture inspection; no live model requests.'}};
const responsibility='Coordinates the source inspection queue and keeps each responsibility tied to a committed file. Retains unresolved questions and validation evidence without presenting source reading as verified runtime behavior. '.repeat(4);
const documents=[{id:'engineering-fixture',projectId:project.id,kind:'context',title:'src/source-inspection.ts',body:'Engineering interpretation, segment 1. Not verified behavior.\n'+JSON.stringify({responsibility,symbols:['inspect'],questions:['What happens after cancellation?']}),source:'Model source-reading notes; uncertainties retained',commitSha:sha,updatedAt:at},{id:'legacy',projectId:project.id,kind:'context',title:'Legacy source record',body:'Original plain-text context with a malformed suffix: {"responsibility":\nKeep this unchanged.',source:'Legacy imported context',updatedAt:at}];
const overview={commitSha:sha,snapshot:{dirty:true,files:4,contextLimited:false,inspectedAt:at},detected:{language:'TypeScript'},modules:[{path:'package.json',name:'fixture'}],tests:{total:6,passed:5,failed:1},memory:{files:4,sha,indexedAt:at},structure:[{path:'src',files:3}],readme:{excerpt:'A small calculation fixture.'},suggestedQuestions:['Where is calculation behavior implemented?']};

const reviewReason='Original review unavailable.\nKeep the complete reviewer reason.';
runs[0].reviewEvidence={coverage:'complete',commit:sha,model:'Fixture model',endpoint:'http://127.0.0.1:11434/v1',files:['src/calculate.ts'],summary:'Bounded fixture review; not a correctness guarantee.'};
runs[0].implementationPhases=[{id:'checked',number:1,title:'Recorded phase',description:'Bounded fixture phase.',status:'verified',validation:{candidateSha:sha,checks:1,passed:true,at}}];
runs[1].implementationPhases=[{id:'applied',number:1,title:'Preserved changes',description:'Applied but not verified.',status:'applied'},{id:'legacy-phase',number:2,title:'Older phase record',description:'Existing legacy outcome.',status:'completed'}];
runs.push({...runs[0],id:'fixture-unreviewed',task:'Keep the original task punctuation.',reviewedSha:'',reviewError:reviewReason,reviewEvidence:undefined,implementationPhases:undefined});
const records=[],errors=[],unknown=[],fixtureWrites=[];
function currentState(){
  if(mode==='empty')return {...state,projects:[],runs:[],imports:[]};
  if(mode==='graph')return {...state,settings:{...settings,memoryMode:'hybrid',graphRecall:false},projects:[{...project,visibility:'public',contextPolicy:'public'}],imports:[]};
  if(mode==='folder')return {...state,projects:[{...project,source:{kind:'local_folder',location:'C:/fixture/original',ownership:'user'},folder:{rootIdentity:'fixture-root',snapshotId:'fixture-snapshot',snapshots:[{id:'fixture-snapshot',path:project.path,revision:sha,fingerprint:sha,createdAt:at,manifestPath:'C:/fixture/manifest.json'}]}}],runs:runs.map(run=>({...run,sourceSnapshotId:'fixture-snapshot'})),imports:[]};
  return {...state,imports:[]};
}
const graphFact={uuid:'graph-fixture',fact:'Original legacy graph fact. This interpretation is not verified against the current commit.',source:['original-episode'],validAt:at};
function auditControls(){
  const smallTargets=[];
  for(const e of document.querySelectorAll('button,a[href],summary,select,input:not([type=hidden]),textarea')){
    const c=getComputedStyle(e),r=e.getBoundingClientRect();
    if(!r.width||!r.height||c.visibility!=='visible'||!e.checkVisibility({checkVisibilityCSS:true})||e.closest('.sr-only,[aria-hidden=true],nextjs-portal'))continue;
    const target=e.matches('input[type=checkbox],input[type=radio]')?(e.closest('label')||e).getBoundingClientRect():r;
    if(target.width<43.9||target.height<43.9)smallTargets.push({tag:e.tagName,selector:e.className,label:(e.getAttribute('aria-label')||e.textContent||'').trim().slice(0,70),width:target.width,height:target.height});
  }
  const decorativeIcons=[];
  for(const e of document.querySelectorAll('.flow-icon,.studio-section-icon,.module-symbol,.connection-heading-icon')){
    if(!e.checkVisibility({checkVisibilityCSS:true}))continue;
    const c=getComputedStyle(e),r=e.getBoundingClientRect(),svg=e.querySelector('svg');
    if(r.width!==20||svg?.getBoundingClientRect().width!==18||c.backgroundColor!=='rgba(0, 0, 0, 0)')decorativeIcons.push({selector:e.className,width:r.width,glyph:svg?.getBoundingClientRect().width,background:c.backgroundColor});
  }
  const phaseLayoutProblems=[],phaseCards=[];
  const overlaps=(a,b)=>Math.min(a.right,b.right)-Math.max(a.left,b.left)>1&&Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)>1;
  for(const card of document.querySelectorAll('.tracker-step-card,.plan-phase-card')){
    if(!card.checkVisibility({checkVisibilityCSS:true}))continue;
    const heading=card.querySelector('.step-card-lead,.plan-phase-card-top');
    const title=card.querySelector('.step-card-title,.plan-phase-title-wrap h4');
    const meta=card.querySelector('.phase-evidence-meta');
    const marker=card.querySelector('.step-card-icon,.plan-phase-num');
    const kind=card.matches('.tracker-step-card')?'edit':'plan',status=card.dataset.phaseStatus;
    const details={kind,status,title:title?.textContent};
    if(!heading||!title||!meta||!marker){phaseLayoutProblems.push({...details,problem:'Missing phase title or evidence group'});continue;}
    const h=heading.getBoundingClientRect(),t=title.getBoundingClientRect(),m=meta.getBoundingClientRect(),i=marker.getBoundingClientRect();
    phaseCards.push({...details,titleWidth:t.width,availableTitleWidth:h.right-t.left,commit:meta.querySelector('code')?.getAttribute('title')});
    if(t.width<h.right-t.left-1)phaseLayoutProblems.push({...details,problem:'Phase title loses width to metadata'});
    if(m.top<t.bottom-1||overlaps(t,m)||overlaps(t,i))phaseLayoutProblems.push({...details,problem:'Phase title and evidence overlap'});
    if(m.right>h.right+1)phaseLayoutProblems.push({...details,problem:'Phase evidence extends outside its row'});
    const evidence=[...meta.children].map(e=>e.getBoundingClientRect());
    for(let a=0;a<evidence.length;a++)for(let b=a+1;b<evidence.length;b++)if(overlaps(evidence[a],evidence[b]))phaseLayoutProblems.push({...details,problem:'Outcome and commit overlap'});
  }
  return {smallTargets,decorativeIcons,phaseLayoutProblems,phaseCards};
}

async function inspect(page,name,width,theme){
  const result=await page.evaluate(()=>{
    const css=s=>{const e=document.querySelector(s);if(!e)return null;const c=getComputedStyle(e),r=e.getBoundingClientRect();return {font:c.fontFamily,size:c.fontSize,line:c.lineHeight,weight:c.fontWeight,tracking:c.letterSpacing,columns:c.gridTemplateColumns,gap:c.gap,width:r.width,height:r.height,display:c.display,minHeight:c.minHeight,padding:c.padding};};
    const small=[];
    for(const e of document.querySelectorAll('body *')){if(e.closest('.sr-only,[aria-hidden=true],nextjs-portal'))continue;const r=e.getBoundingClientRect(),c=getComputedStyle(e);if(!r.width||!r.height||c.visibility!=='visible'||!e.checkVisibility({checkVisibilityCSS:true}))continue;const text=[...e.childNodes].filter(n=>n.nodeType===3).map(n=>n.textContent).join('').trim();if(text&&parseFloat(c.fontSize)>0&&parseFloat(c.fontSize)<12)small.push({selector:e.className?.baseVal??e.className,text:text.slice(0,50),size:c.fontSize});}
    const overflow=[...document.querySelectorAll('body *')].filter(e=>{const r=e.getBoundingClientRect();return r.width&&r.right>innerWidth+1&&!e.closest('svg,.atlas-viewport,.repository-list,.evidence-tabs,.diff-view,.performance-table-wrap,nextjs-portal');}).map(e=>({tag:e.tagName,selector:e.className,right:e.getBoundingClientRect().right})).slice(-20);
    return {width:innerWidth,scrollWidth:document.documentElement.scrollWidth,title:css('.page-title h1'),nav:css('.sidebar nav'),navItem:css('.sidebar .nav-item'),brand:css('.brand'),repositories:css('.repository-list'),commandGrid:css('.repository-command-grid'),map:css('.repository-atlas'),mapText:css('.atlas-node text'),workbench:css('.workbench-grid'),rail:css('.workflow-step strong'),memory:css('.memory-document-preview'),performance:css('.performance-facts'),lead:css('.performance-facts dd[data-lead=true]'),history:css('.history-row'),stats:css('.history-stats-col'),comparison:css('.compare-two-columns'),small,overflow};
  });
  const file=`${name}-${theme}-${width}.png`;
  if([375,1280].includes(width)) await page.screenshot({path:path.join(out,file),fullPage:true,animations:'disabled'});
  records.push({name,width,theme,file,...result,...await page.evaluate(auditControls)});
}
async function main(){
  const browser=await chromium.launch({headless:true,executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'});
  try {
    const context=await browser.newContext({viewport:{width:1280,height:1000},reducedMotion:'reduce'}),page=await context.newPage();
    page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/api/**',async route=>{
      const url=new URL(route.request().url()), endpoint=url.pathname.slice(5);
      
      if(route.request().method()!=='GET'){
        const body=route.request().postDataJSON();fixtureWrites.push({endpoint,body});
        if(endpoint==='memory'&&body.source==='graph')return route.fulfill({json:{facts:[graphFact],elapsedMs:7,source:'graph'}});
        if(endpoint==='memory/delete'&&body.source==='graph')return route.fulfill({json:{deleted:false,graphDeleted:false,removedFromRecall:true,detail:'Hidden from future recall by a local tombstone. The external graph copy was not confirmed deleted.',error:'Original graph deletion failure.'}});
        if(endpoint==='folders/inspect')return route.fulfill({json:{id:'fixture-inspection',root:'C:/fixture/original',fingerprint:sha,inspectedAt:at,expiresAt:at,files:[{path:'src/visible.ts',bytes:100,sha256:sha,mode:420}],excluded:[{path:'.env.local',reason:'Common credential exclusion'}],blockers:[],totalBytes:100,configuration:{language:'TypeScript',setup:[],checks:[{command:'node',args:['--test']}],runtime:{mode:'host',toolchain:'Node.js',requirements:[],notes:[]}}}});
        unknown.push('Unexpected write: '+endpoint);return route.fulfill({status:403,json:{error:'Live browser writes are disabled.'}});
      }

      let data;
      if(endpoint.startsWith('state'))data=currentState();
      else if(endpoint.endsWith('/overview'))data=overview;
      else if(endpoint.endsWith('/analysis'))data={analysis};
      else if(endpoint.includes('/memory/index'))data={documents,total:documents.length,elapsedMs:7,revision:{sha,files:4,indexedAt:at}};
      else if(endpoint==='memory/journal')data={saved:2,pending:0,syncEnabled:mode==='graph',records:[]};
      else if(endpoint==='metrics')data=summarizeMetrics(runs);
      else if(endpoint==='engines'||endpoint==='engines/attribution')data={registered:{repair:['aider','automatecli-fixer'],review:['greptile','local-model','automatecli-reviewer','none'],memory:['graphiti']},attributions:[],notices:[],engines:[],application:{name:'AutomateCLI'}};
      
      else if(endpoint==='environment'||endpoint==='credentials')data={keys:[]};
      else if(endpoint==='learning')data={enabled:true,records:[{id:'learning-fixture',runId:runs[0].id,role:'fixer',attempt:2,disposition:'quarantine',fixture:true,evidence:{candidateSha:sha,reviewedSha:sha,checkCount:1,checksPassed:true,findings:0,limitations:['Reconstructed supervision; not a full request transcript.']}}]};

      else if(endpoint==='connections')data={accounts:[],credentials:[],tools:[]};
      else if(endpoint.startsWith('runs/'))data=endpoint.endsWith('/events')?{events:[],nextBefore:null}:currentState().runs.find(r=>endpoint===`runs/${r.id}`);
      if(data===undefined){unknown.push(endpoint);return route.fulfill({status:404,json:{error:'No browser fixture for '+endpoint}});}
      return route.fulfill({json:data});
    });
    await page.goto(uiUrl,{waitUntil:'domcontentloaded',timeout:120000});
    await page.locator('.composer').waitFor({timeout:60000});
    async function capture(name){
      for(const theme of baseline?['light']:['light','dark']){
        await page.locator('.theme-control select').selectOption(theme,{force:true});
        for(const width of baseline?[375,1280]:[375,768,900,1100,1200,1280,1440]){
          await page.setViewportSize({width,height:1000});await page.waitForTimeout(80);await inspect(page,name,width,theme);
        }
      }
      fs.writeFileSync(path.join(out,'progress.json'),JSON.stringify({records,errors,unknown},null,2));console.log('Captured '+name);
    }
    const nav=page.locator('.sidebar nav');
    
    await page.locator('.tracker-step-card[data-phase-status=verified]').waitFor();
    assert.equal(await page.locator('.step-card-title').first().textContent(),'Phase 1: '+runs[0].implementationPhases[0].title);
    assert.equal(await page.locator('.phase-evidence-meta code').first().getAttribute('title'),sha);
    await capture('workbench');
    await page.getByRole('tab',{name:'Implementation plan',exact:true}).click();await page.locator('.plan-phase-card[data-phase-status=verified]').waitFor();
    assert.equal(await page.locator('.plan-phase-title-wrap h4').first().textContent(),'Phase 1: '+runs[0].implementationPhases[0].title);
    assert.equal(await page.locator('.phase-evidence-meta code').first().textContent(),sha.slice(0,12));await capture('phase-plan-verified');
    await nav.getByRole('button',{name:'History',exact:true}).click();await page.locator('.history-row').filter({has:page.getByText(runs[1].task,{exact:true})}).click();
    await page.getByRole('tab',{name:'Patch',exact:true}).click();await page.locator('.tracker-step-card[data-phase-status=applied]').waitFor();
    assert.equal(await page.locator('.run-status-cluster .status > span:last-child').textContent(),'Blocked');
    assert.equal(await page.locator('.run-status-cluster .status').getAttribute('title'),runs[1].error);
    assert.equal(await page.locator('.status-banner-content strong').textContent(),'Blocked');
    assert.equal(await page.locator('.status-banner-content p').textContent(),runs[1].error);await capture('phase-edit-applied');
    await page.getByRole('tab',{name:'Implementation plan',exact:true}).click();await page.locator('.plan-phase-card[data-phase-status=completed]').waitFor();await capture('phase-plan-applied');
    await nav.getByRole('button',{name:'History',exact:true}).click();await page.locator('.history-row').filter({has:page.getByText(runs[0].task,{exact:true})}).click();
    await page.getByRole('tab',{name:'Patch',exact:true}).click();await page.locator('.tracker-step-card[data-phase-status=verified]').waitFor();

    await nav.getByRole('button',{name:'Project',exact:true}).click();await page.locator('.repository-guide').waitFor();await capture('project');
    await page.locator('.atlas-node').first().press('Enter');assert.ok((await page.locator('.atlas-caption').innerText()).includes('src/'));await page.locator('.atlas-caption button').click();
    await nav.getByRole('button',{name:'Memory',exact:true}).click();await page.locator('.memory-document').first().waitFor();await capture('memory');
    await page.locator('.memory-document details summary').first().click();assert.equal(await page.locator('.memory-document pre').first().textContent(),documents[0].body);
    if(!baseline){assert.equal(await page.locator('.memory-document-preview').first().textContent(),responsibility);assert.equal(await page.locator('.memory-document-preview').nth(1).textContent(),documents[1].body);}
    await nav.getByRole('button',{name:'Performance',exact:true}).click();await page.locator('.performance-facts').waitFor();await capture('performance');
    await nav.getByRole('button',{name:'History',exact:true}).click();await page.locator('.history-row').first().waitFor();await capture('history');
    await page.locator('.compare-checkbox-col input').nth(0).check();await page.locator('.compare-checkbox-col input').nth(1).check();
    await page.getByRole('button',{name:'Compare side by side',exact:true}).click();await page.locator('.compare-two-columns').waitFor();await capture('comparison');
    assert.ok((await page.locator('.column-run-tag').first().textContent()).includes('Run A'));assert.ok((await page.locator('.column-run-tag').nth(1).textContent()).includes('Run B'));await page.keyboard.press('Escape');assert.equal(await page.getByRole('dialog').count(),0);
    
    await nav.getByRole('button',{name:'Engines',exact:true}).click();await page.getByRole('heading',{name:'Connections',exact:true}).waitFor();
    assert.equal(await page.locator('.breadcrumb strong').textContent(),'Connections');
    assert.equal(await page.locator('.page-title p').textContent(),'Choose the tools used for coding, review and memory');
    assert.equal(await nav.getByRole('button',{name:'Engines',exact:true}).getAttribute('aria-current'),'page');
    await capture('connections');
    await page.locator('.learning-inbox > summary').click();await page.locator('.learning-record').waitFor();await capture('learning');
    assert.ok((await page.locator('.learning-inbox').textContent()).includes('Queries do not automatically update model weights.'));
    await page.getByRole('button',{name:'Open run evidence',exact:true}).click();await page.locator('.review-coverage').waitFor();await capture('review-coverage');
    assert.ok((await page.locator('.review-coverage').textContent()).includes('Model interpretation'));
    await nav.getByRole('button',{name:'Project',exact:true}).click();await page.locator('.repository-questions button').first().waitFor();
    await page.locator('.repository-questions button').first().click();
    assert.equal(await page.locator('#task').inputValue(),overview.suggestedQuestions[0]);
    assert.equal(await page.getByRole('group',{name:'Task mode'}).getByRole('button',{name:'Ask repository',exact:true}).getAttribute('aria-pressed'),'true');
    await page.locator('.project-setup-disclosure > summary').click();await capture('project-setup');
    await nav.getByRole('button',{name:'History',exact:true}).click();await page.locator('.history-row').first().waitFor();
    const row=page.locator('.history-row').filter({has:page.getByText(runs[2].task,{exact:true})});
    assert.equal(await row.locator('.status > span:last-child').textContent(),'Unreviewed');
    assert.equal(await row.locator('.history-outcome-line').textContent(),reviewReason);
    assert.equal(await row.locator('.status').getAttribute('title'),reviewReason);
    assert.equal(await row.locator('strong').textContent(),runs[2].task);
    const compareTarget=page.locator('.compare-checkbox-col').first();const compareBefore=await compareTarget.locator('input').isChecked();await compareTarget.click({position:{x:4,y:4}});assert.equal(await compareTarget.locator('input').isChecked(),!compareBefore);
    await nav.getByRole('button',{name:'Engines',exact:true}).click();await page.locator('.connection-disclosure').first().waitFor();
    await page.locator('details').evaluateAll(nodes=>nodes.forEach(node=>node.open=true));
    await page.getByLabel('Memory storage').selectOption('hybrid');await page.getByLabel('Review mode',{exact:true}).selectOption('local-model');
    await page.locator('details').evaluateAll(nodes=>nodes.forEach(node=>node.open=true));await capture('connections-open');
    mode='graph';await page.reload();await nav.getByRole('button',{name:'Memory',exact:true}).click();await page.locator('.graph-memory-explorer > summary').click();
    await page.getByLabel('Search graph memory',{exact:true}).fill('existing fact');await page.getByRole('button',{name:'Search graph',exact:true}).click();await page.locator('.graph-memory-fact').waitFor();await capture('graph-memory');
    await page.getByRole('button',{name:'Delete graph fact: graph-fixture',exact:true}).click();await page.getByRole('dialog').waitFor();await capture('graph-delete-dialog');
    await page.getByRole('dialog').getByRole('button',{name:'Delete graph fact',exact:true}).click();await page.locator('.graph-memory-error').waitFor();assert.equal(await page.locator('.graph-memory-error').textContent(),'Original graph deletion failure.');assert.equal(await page.locator('.graph-memory-fact').count(),0);
    mode='folder';await page.reload();await page.locator('.folder-run-actions').waitFor();await capture('folder-result');
    await page.getByRole('button',{name:'Review & apply to original',exact:true}).click();await page.getByRole('dialog').waitFor();await capture('folder-apply-dialog');await page.keyboard.press('Escape');
    mode='empty';await page.reload();await page.locator('.welcome-connect').waitFor();assert.equal(await page.locator('h1').textContent(),'Workbench');assert.equal(await page.locator('.welcome-connect h2').textContent(),'Connect a repository to start');await capture('empty-workbench');
    await page.locator('.welcome-connect').getByRole('button',{name:'Connect project',exact:true}).click();await page.getByRole('dialog').waitFor();await capture('connect-dialog');
    await page.getByRole('button',{name:'Local Git folder',exact:true}).click();await capture('local-git-dialog');
    await page.getByRole('button',{name:'Folder without Git',exact:true}).click();await page.getByLabel('Folder on this machine',{exact:true}).fill('C:/fixture/original');await page.getByRole('button',{name:'Inspect folder',exact:true}).click();await page.getByRole('region',{name:'Folder inspection'}).waitFor();await capture('folder-inspection-dialog');
    const includeTarget=page.locator('.folder-file-list label').first();await includeTarget.click({position:{x:4,y:4}});assert.equal(await includeTarget.locator('input').isChecked(),false);await page.keyboard.press('Escape');
    const validation={uiUrl,captures:records.length,errors,unknown,fixtureWrites,smallTargets:records.filter(r=>r.smallTargets.length),decorativeIcons:records.filter(r=>r.decorativeIcons.length),overflow:records.filter(r=>r.scrollWidth>r.width),smallText:records.filter(r=>r.small.length),phaseLayout:{checkedCards:records.reduce((sum,r)=>sum+r.phaseCards.length,0),states:[...new Set(records.flatMap(r=>r.phaseCards.map(c=>c.kind+'/'+c.status)))],problems:records.filter(r=>r.phaseLayoutProblems.length)},copy:{connections:true,workbench:true,compactHistory:true,compactWorkbenchStatus:true,fullReasons:true,taskPunctuation:true},restoredControls:{questions:true,learning:true,reviewCoverage:true,projectSetup:true,graphSearch:true,graphDeleteResult:true,folderExportAndApply:true,threeImportModes:true,labelledFolderCheckbox:true}};
    fs.writeFileSync(path.join(out,'validation.json'),JSON.stringify(validation,null,2));
    assert.equal(unknown.length,0,'All browser data uses explicit fixtures');assert.equal(validation.smallTargets.length,0,'All rendered controls are at least 44px');assert.equal(validation.decorativeIcons.length,0,'Ordinary section icons retain the unfilled 20px column');
    assert.ok(validation.phaseLayout.checkedCards>0,'Phase layout exercised');assert.equal(validation.phaseLayout.problems.length,0,'Phase titles, outcomes and commits remain readable without overlap');
    for(const kind of ['edit','plan'])for(const status of ['verified','applied','completed'])assert.ok(validation.phaseLayout.states.includes(kind+'/'+status),'Missing '+kind+'/'+status+' layout coverage');
    fs.writeFileSync(path.join(out,'metrics.json')
,JSON.stringify({mode:'Isolated Next UI with deterministic API fixtures; no live model requests',records,errors,unknown},null,2));
    console.log(JSON.stringify({captures:records.length,errors,unknown,overflow:records.filter(r=>r.scrollWidth>r.width).map(r=>`${r.name}/${r.width}`),small:records.filter(r=>r.small.length).map(r=>({name:r.name,width:r.width,small:r.small.slice(0,6)}))}));
    assert.equal(errors.length,0);
    if(!baseline){assert.equal(records.filter(r=>r.scrollWidth>r.width).length,0,'Page overflow');assert.equal(records.filter(r=>r.small.length).length,0,'Essential text below 12px');}
  }finally{await browser.close();}
}
main().catch(e=>{fs.writeFileSync(path.join(out,'failure.json'),JSON.stringify({message:e.message,errors,unknown,records},null,2));console.error(e);process.exitCode=1;});
