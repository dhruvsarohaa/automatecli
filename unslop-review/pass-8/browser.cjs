const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {chromium}=require('C:/Users/dsaro/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const out=path.join(__dirname,'after');fs.mkdirSync(out,{recursive:true});
(async()=>{
 const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
 try {
  const page=await browser.newPage({viewport:{width:1440,height:900}}),errors=[],metrics=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/api/**',r=>r.request().method()==='GET'?r.continue():r.abort());
  await page.goto('http://127.0.0.1:3106/',{waitUntil:'networkidle',timeout:45000});
  await page.locator('.page-content').waitFor();
  async function capture(name){
   for(const theme of ['light','dark']){
    await page.getByLabel('Color theme').selectOption(theme);
    for(const width of [375,768,1280,1440]){
     await page.setViewportSize({width,height:900});await page.waitForTimeout(220);
     await page.evaluate(()=>window.scrollTo(0,0));
     const layout=await page.evaluate(()=>({width:innerWidth,scrollWidth:document.documentElement.scrollWidth,theme:document.documentElement.dataset.theme}));
     assert.equal(layout.theme,theme);assert.ok(layout.scrollWidth<=width,`${name} overflow at ${width}`);
     await page.screenshot({path:path.join(out,`${name}-${theme}-${width}.png`),fullPage:true,animations:'disabled'});
     metrics.push({name,...layout});
    }
   }
  }
  await page.locator('.nav-item').getByText('Project',{exact:true}).click();
  await page.locator('.repository-atlas').waitFor({timeout:30000});
  await capture('project');
  const nodes=page.locator('.atlas-node');const nodeCount=await nodes.count();let graph=null;
  if(nodeCount){
   await page.setViewportSize({width:1440,height:900});
   const node=nodes.first();await page.keyboard.press('Tab');await node.focus();await page.keyboard.press('Enter');
   assert.equal(await node.getAttribute('aria-pressed'),'true');
   graph=await node.locator('rect').evaluate(el=>({height:el.getBoundingClientRect().height,fill:getComputedStyle(el).fill,stroke:getComputedStyle(el).stroke,strokeWidth:getComputedStyle(el).strokeWidth}));
   assert.ok(graph.height>=44);assert.equal(graph.strokeWidth,'2px');
   await capture('project-selected');await page.getByRole('button',{name:'Clear',exact:true}).click();assert.equal(await node.getAttribute('aria-pressed'),'false');
  }
  await page.locator('.nav-item').getByText('History',{exact:true}).click();
  await page.locator('.history-row').filter({hasText:'can we add animation to our homepage'}).first().click();
  await page.locator('.candidate-receipt').waitFor();
  const receipt=await page.locator('.candidate-receipt').innerText();
  const verified=await page.locator('.candidate-receipt').getAttribute('data-verified');
  assert.match(receipt,/Candidate/);assert.match(receipt,/Checks/);assert.match(receipt,/Review/);
  await capture('candidate');
  await page.locator('.nav-item').getByText('History',{exact:true}).click();
  const row=page.locator('.history-row-wrap').filter({has:page.getByRole('checkbox',{name:'Select run 4baf5e4c for comparison'})});
  await row.locator('.history-row').click();await page.locator('.run-id').filter({hasText:'4baf5e4c'}).waitFor();
  await page.locator('.candidate-receipt[data-verified=false]').waitFor();
  const unverifiedReceipt=await page.locator('.candidate-receipt').innerText();
  assert.match(unverifiedReceipt,/Evidence not verified/);
  await capture('candidate-unverified');
  await fs.promises.writeFile(path.join(__dirname,'browser-result.json'),JSON.stringify({url:page.url(),captures:metrics.length,metrics,nodeCount,graph,receipt,verified,unverifiedReceipt,errors},null,2));
  console.log(JSON.stringify({captures:metrics.length,nodeCount,graph,receipt,verified,unverifiedReceipt,errors},null,2));
 } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1});
