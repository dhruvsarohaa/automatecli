const {chromium}=require('C:/Users/dsaro/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const assert=require('node:assert/strict');
(async()=>{
 const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
 try{
  const page=await browser.newPage();await page.route('**/api/**',r=>r.request().method()==='GET'?r.continue():r.abort());
  await page.goto('http://127.0.0.1:3106/',{waitUntil:'networkidle'});
  await page.locator('.page-content').waitFor({timeout:30000});
  const trigger=page.getByRole('button',{name:'Connect repository',exact:true}).first();await trigger.click();
  const dialog=page.getByRole('dialog');await dialog.waitFor();
  assert.ok(await page.evaluate(()=>document.querySelector('[role=dialog]')?.contains(document.activeElement)),'Initial focus must be inside dialog');
  for(let i=0;i<12;i++){await page.keyboard.press('Tab');assert.ok(await page.evaluate(()=>document.querySelector('[role=dialog]')?.contains(document.activeElement)),'Focus escaped dialog');}
  await page.keyboard.press('Escape');assert.equal(await dialog.count(),0);
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Connect repository', null, {timeout:3000});
  assert.ok(await trigger.evaluate(el=>el===document.activeElement),'Focus did not return to trigger');
  console.log('PASS: initial focus, 12 Tab steps confined to dialog, Escape closes, focus returns.');
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
