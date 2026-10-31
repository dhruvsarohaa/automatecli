const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
let code = fs.readFileSync(path.join(root, 'unslop-review/pass-5-6/browser.cjs'), 'utf8');
function replace(before, after) {
  if (!code.includes(before)) throw new Error('Missing browser-check anchor: ' + before.slice(0, 80));
  code = code.replace(before, after);
}
replace("path.join(__dirname, 'preview-app/package.json')", "path.join(__dirname, '../patchrecall/package.json')");
replace("const phase = process.argv[2] || 'after';", "const phase = 'ui'; const uiUrl = process.argv[2] || 'http://127.0.0.1:3106'; let mode = 'saved';");
replace("await page.goto('http://127.0.0.1:3186'", "await page.goto(uiUrl");
replace('timeout:60000', 'timeout:120000');
replace("readme:{excerpt:'A small calculation fixture.'}", "readme:{excerpt:'A small calculation fixture.'},suggestedQuestions:['Where is calculation behavior implemented?']");
replace("const records=[],errors=[],unknown=[];", String.raw`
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
`);
replace('records.push({name,width,theme,file,...result});', 'records.push({name,width,theme,file,...result,...await page.evaluate(auditControls)});');
replace("console.log('Captured '+name);", "fs.writeFileSync(path.join(out,'progress.json'),JSON.stringify({records,errors,unknown},null,2));console.log('Captured '+name);");
replace("if(route.request().method()!=='GET')return route.fulfill({status:403,json:{error:'Read-only visual fixture'}});", String.raw`
      if(route.request().method()!=='GET'){
        const body=route.request().postDataJSON();fixtureWrites.push({endpoint,body});
        if(endpoint==='memory'&&body.source==='graph')return route.fulfill({json:{facts:[graphFact],elapsedMs:7,source:'graph'}});
        if(endpoint==='memory/delete'&&body.source==='graph')return route.fulfill({json:{deleted:false,graphDeleted:false,removedFromRecall:true,detail:'Hidden from future recall by a local tombstone. The external graph copy was not confirmed deleted.',error:'Original graph deletion failure.'}});
        if(endpoint==='folders/inspect')return route.fulfill({json:{id:'fixture-inspection',root:'C:/fixture/original',fingerprint:sha,inspectedAt:at,expiresAt:at,files:[{path:'src/visible.ts',bytes:100,sha256:sha,mode:420}],excluded:[{path:'.env.local',reason:'Common credential exclusion'}],blockers:[],totalBytes:100,configuration:{language:'TypeScript',setup:[],checks:[{command:'node',args:['--test']}],runtime:{mode:'host',toolchain:'Node.js',requirements:[],notes:[]}}}});
        unknown.push('Unexpected write: '+endpoint);return route.fulfill({status:403,json:{error:'Live browser writes are disabled.'}});
      }
`);
replace("if(endpoint.startsWith('state'))data=state;", "if(endpoint.startsWith('state'))data=currentState();");
replace("else if(endpoint==='environment')data={keys:[]};", String.raw`
      else if(endpoint==='environment'||endpoint==='credentials')data={keys:[]};
      else if(endpoint==='learning')data={enabled:true,records:[{id:'learning-fixture',runId:runs[0].id,role:'fixer',attempt:2,disposition:'quarantine',fixture:true,evidence:{candidateSha:sha,reviewedSha:sha,checkCount:1,checksPassed:true,findings:0,limitations:['Reconstructed supervision; not a full request transcript.']}}]};
`);
replace("runs.find(r=>endpoint===`runs/${r.id}`)", "currentState().runs.find(r=>endpoint===`runs/${r.id}`)");
replace("syncEnabled:false,records:[]", "syncEnabled:mode==='graph',records:[]");
replace("registered:{repair:[],review:[],memory:[]},engines:[],application:{name:'AutomateCLI'}", "registered:{repair:['aider','automatecli-fixer'],review:['greptile','local-model','automatecli-reviewer','none'],memory:['graphiti']},attributions:[],notices:[],engines:[],application:{name:'AutomateCLI'}");
replace("await capture('workbench');", String.raw`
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
`);
replace("fs.writeFileSync(path.join(out,'metrics.json')", String.raw`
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
`);
fs.writeFileSync(path.join(__dirname, 'verify-ui.cjs'), code);
console.log('Prepared UI checks from the existing Pass 5/6 fixtures, with isolated restored-feature coverage.');
