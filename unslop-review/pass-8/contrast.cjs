const {chromium}=require('C:/Users/dsaro/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
(async()=>{
 const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:1280,height:900}});
  await page.route('**/api/**',r=>r.request().method()==='GET'?r.continue():r.abort());
  await page.goto('http://127.0.0.1:3106/',{waitUntil:'networkidle'});await page.locator('.page-content').waitFor();
  await page.locator('.nav-item').getByText('History',{exact:true}).click();
  await page.locator('.history-row').filter({hasText:'can we add animation to our homepage'}).first().click();
  await page.locator('.candidate-receipt[data-verified=true]').waitFor();
  const results=[];
  for(const theme of ['light','dark']){
   await page.getByLabel('Color theme').selectOption(theme);
   const samples=await page.locator('.candidate-receipt').evaluate(root=>{
    const parse=c=>c.match(/[\d.]+/g).slice(0,3).map(Number);
    const lum=c=>c.map(x=>x/255).map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4).reduce((s,x,i)=>s+x*[.2126,.7152,.0722][i],0);
    const bg=parse(getComputedStyle(root).backgroundColor), b=lum(bg);
    return [...root.querySelectorAll('.candidate-receipt-heading span,.candidate-receipt-heading strong,dt,dd,code')].map(el=>{const fg=parse(getComputedStyle(el).color),a=lum(fg);return {text:el.textContent,ratio:+((Math.max(a,b)+.05)/(Math.min(a,b)+.05)).toFixed(2)};});
   });
   assert.ok(samples.every(s=>s.ratio>=4.5),JSON.stringify({theme,samples}));results.push({theme,samples});
  }
  fs.writeFileSync(require('node:path').join(__dirname,'contrast.json'),JSON.stringify(results,null,2));console.log(JSON.stringify(results));
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
