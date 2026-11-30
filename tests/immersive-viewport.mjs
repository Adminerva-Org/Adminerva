// Focused visual/interaction QA for the immersive redesign.
// Executed in a real Chromium browser against the PR's own static files.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {resolve,extname,normalize,sep} from 'node:path';
import {chromium} from 'playwright';

const root=resolve('.');
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json; charset=utf-8','.png':'image/png','.webp':'image/webp','.svg':'image/svg+xml','.woff2':'font/woff2'};
const roles=new Set(['student','teacher','admin','platform']);
const studentSource=await readFile(resolve(root,'student-home.html'),'utf8');
const studentHero=studentSource.match(/<section aria-labelledby="welcomeTitle"[\s\S]*?<\/section>/)?.[0];
const studentTools=studentSource.match(/<section[^>]*class="[^"]*avx-world-destinations[^"]*"[^>]*>[\s\S]*?<\/section>/)?.[0];
assert.ok(studentHero&&studentTools,'Student Home fixture must use real hero and tool markup');
const teacherSource=await readFile(resolve(root,'teacher-home.html'),'utf8');
const adminSource=await readFile(resolve(root,'school-admin.html'),'utf8');
const teacherHero=teacherSource.match(/<header[^>]*avx-teaching-header[^>]*>[\s\S]*?<\/header>/)?.[0];
const teacherWorkflow=teacherSource.match(/<section[^>]*avx-teaching-workflow[^>]*>[\s\S]*?<\/section>/)?.[0];
const adminHero=adminSource.match(/<header[^>]*avx-operations-header[^>]*>[\s\S]*?<\/header>/)?.[0];
const adminWorkflow=adminSource.match(/<section[^>]*class="[^"]*avx-operations-workflow[^"]*"[^>]*>[\s\S]*?<\/section>/)?.[0];
const adminShortcuts=adminSource.match(/<section[^>]*aria-label="School directory and workflow shortcuts"[^>]*>[\s\S]*?<\/section>/)?.[0];
assert.ok(adminWorkflow&&adminShortcuts,'Use actual operations workflow and records shortcuts');
assert.ok(teacherHero&&teacherWorkflow&&adminHero,'Use actual teaching and school operations headers');
for(const source of [studentSource,teacherSource,adminSource])assert.ok(!source.includes('js/core/home-activity.mjs'),'Signed-in Home must not load illustrative activity theater');
assert.match(teacherWorkflow,/<li data-school-teacher-only class="hidden"><a href="class-record.html"/);
assert.match(teacherSource,/<a data-school-teacher-only class="hidden" href="school-gradebook.html\?view=results"/);
assert.match(adminHero,/id="sa-school-picker"/);
assert.match(adminHero,/id="adminRefresh"/);
const fixture=role=>`<!doctype html><html lang="en"><head><base href="/"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><link rel="stylesheet" href="/css/adminerva-ui.css"><link rel="stylesheet" href="/css/home-experience.css"><link rel="stylesheet" href="/css/home-motion.css"><link rel="stylesheet" href="/css/experience-mode.css"><style>.hidden,[hidden]{display:none!important}</style></head><body><main data-home-experience="${role}" class="${['student','teacher'].includes(role)?'av-home av-home-motion':''}" style="max-width:1100px;margin:auto;padding:1rem">${role==='student'?studentHero+'<section id="real-dashboard"><h2>Operational dashboard fixture</h2></section>'+studentTools:role==='teacher'?teacherHero+teacherWorkflow+'<section id="real-dashboard"><h2>Operational dashboard fixture</h2></section>':role==='admin'?adminHero+'<section id="real-dashboard"><h2>Operational dashboard fixture</h2></section>'+adminWorkflow+adminShortcuts:'<header class="av-home-hero"><p>Canonical '+role+' home</p><h1>One home. One navigation.</h1><p>Operational work starts on this page.</p></header><section id="real-dashboard"><h2>Operational dashboard fixture</h2><p>This is visible without crossing a second homepage.</p></section>'}</main>${['student','teacher'].includes(role)?'<script type="module" src="/js/core/home-experience.mjs"></script>':''}<script type="module" src="/js/core/experience-mode.mjs"></script></body></html>`;
const server=createServer(async(req,res)=>{
  const pathname=decodeURIComponent(new URL(req.url,'http://127.0.0.1').pathname);
  if(pathname.startsWith('/__role/')){
    const role=pathname.slice('/__role/'.length).replace(/\.html$/,'');
    if(!roles.has(role)){res.writeHead(404);res.end();return;}
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});res.end(fixture(role));return;
  }
  const relative=pathname==='/'?'index.html':pathname.replace(/^\/+/,'');
  const absolute=resolve(root,normalize(relative));
  if(absolute!==root&&!absolute.startsWith(root+sep)){res.writeHead(403);res.end();return;}
  try{const bytes=await readFile(absolute);res.writeHead(200,{'Content-Type':types[extname(absolute)]||'application/octet-stream'});res.end(bytes);}
  catch{res.writeHead(404);res.end('Not found');}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin=`http://127.0.0.1:${server.address().port}`;
const browser=await chromium.launch({headless:true,args:['--disable-dev-shm-usage']});
const dimensions=[
  {name:'desktop-wide',width:1600,height:900,isMobile:false,hasTouch:false},
  {name:'desktop-narrow',width:1100,height:780,isMobile:false,hasTouch:false},
  {name:'tablet-landscape',width:1024,height:768,isMobile:true,hasTouch:true},
  {name:'tablet-portrait',width:768,height:1024,isMobile:true,hasTouch:true},
  {name:'mobile-320',width:320,height:740,isMobile:true,hasTouch:true},
  {name:'mobile-430',width:430,height:900,isMobile:true,hasTouch:true},
  {name:'mobile-landscape',width:740,height:360,isMobile:true,hasTouch:true}
];
const failures=[],results=[];
async function assess(page,label,viewport){
  const metrics=await page.evaluate(()=>{
    const main=document.querySelector('main');
    const headings=[...main.querySelectorAll('h1')].filter(n=>getComputedStyle(n).display!=='none'&&n.getBoundingClientRect().width>0);
    const rect=n=>{const r=n.getBoundingClientRect();return {left:r.left,top:r.top,right:r.right,bottom:r.bottom,width:r.width,height:r.height};};
    const headingRects=headings.map(n=>{const style=getComputedStyle(n);return {text:n.textContent,box:rect(n),scrollWidth:n.scrollWidth,clientWidth:n.clientWidth,scrollHeight:n.scrollHeight,clientHeight:n.clientHeight,clippedX:['hidden','clip'].includes(style.overflowX),clippedY:['hidden','clip'].includes(style.overflowY)};});
    const nav=document.querySelector('#adminerva-public-nav .av-public-shell');
    const stage=document.querySelector('.avx-world-shell,.avx-canonical-home-hero,.avx-editorial-world');
    const actions=[...main.querySelectorAll('a[href],button')].filter(n=>n.getClientRects().length&&getComputedStyle(n).visibility!=='hidden');
    const tiny=actions.filter(n=>{const r=n.getBoundingClientRect();return r.width<24||r.height<24;}).slice(0,8).map(n=>({label:n.getAttribute('aria-label')||n.textContent.trim().slice(0,45),box:rect(n)}));
    return {innerWidth,innerHeight,docWidth:document.documentElement.scrollWidth,bodyWidth:document.body.scrollWidth,headings:headingRects,nav:nav?rect(nav):null,stage:stage?rect(stage):null,tiny,mode:document.documentElement.dataset.adminervaExperience};
  });
  const errs=[];
  if(metrics.docWidth>viewport.width+3)errs.push(`horizontal document overflow ${metrics.docWidth} > ${viewport.width}`);
  if(metrics.bodyWidth>viewport.width+3)errs.push(`horizontal body overflow ${metrics.bodyWidth} > ${viewport.width}`);
  if(metrics.stage&&(metrics.stage.left<-3||metrics.stage.right>viewport.width+3))errs.push(`world outside viewport [${Math.round(metrics.stage.left)},${Math.round(metrics.stage.right)}]`);
  for(const h of metrics.headings){
    if(h.box.left<-3||h.box.right>viewport.width+3)errs.push('headline outside viewport: '+h.text.slice(0,60));
    if(h.clippedX&&h.scrollWidth>h.clientWidth+3)errs.push('headline horizontal clipping: '+h.text.slice(0,60));
    if(h.clippedY&&h.scrollHeight>h.clientHeight+4)errs.push('headline vertical clipping: '+h.text.slice(0,60));
    if(metrics.nav&&h.box.top<metrics.nav.bottom-1&&h.box.bottom>metrics.nav.top+1)errs.push('headline collides with header: '+h.text.slice(0,60));
  }
  // Small decorative spans do not count; actionable items must be reachable.
  if(metrics.tiny.length)errs.push('too-small interactive targets: '+JSON.stringify(metrics.tiny));
  results.push({label,viewport:viewport.name,metrics,errors:errs});
  if(errs.length)failures.push({label,viewport:viewport.name,errors:errs});
  console.log(JSON.stringify({event:'viewport',label,viewport:viewport.name,docWidth:metrics.docWidth,headings:metrics.headings.map(h=>h.text.slice(0,50)),errors:errs}));
}
try{
  // One desktop interaction case is enough for pointer-depth lifecycle.
  const motionContext=await browser.newContext({viewport:{width:1280,height:800},reducedMotion:'no-preference',hasTouch:false});
  try{
    await motionContext.addInitScript(()=>localStorage.setItem('adminerva:experience-mode:student','full'));
    const motionPage=await motionContext.newPage();
    await motionPage.goto(origin+'/__role/student.html',{waitUntil:'domcontentloaded'});
    const campus=motionPage.locator('.avx-campus-shell');
    await campus.locator('.avx-canonical-art').waitFor();
    const bounds=await campus.boundingBox();
    await motionPage.mouse.move(bounds.x+bounds.width*.72,bounds.y+40);
    await motionPage.waitForFunction(()=>document.querySelector('.avx-campus-shell').style.getPropertyValue('--avx-px')!=='');
    assert.equal(await campus.evaluate(n=>Math.abs(Number(n.style.getPropertyValue('--avx-px')))<=.5),true);
    await motionPage.evaluate(()=>document.documentElement.dataset.motion='reduce');
    await motionPage.waitForFunction(()=>!document.querySelector('.avx-campus-shell').style.getPropertyValue('--avx-px'));
    await motionPage.mouse.move(bounds.x+bounds.width*.78,bounds.y+44);
    assert.equal(await campus.evaluate(n=>n.style.getPropertyValue('--avx-px')),'');
    await motionPage.evaluate(()=>delete document.documentElement.dataset.motion);
    await motionPage.mouse.move(bounds.x+bounds.width*.65,bounds.y+48);
    await motionPage.waitForFunction(()=>document.querySelector('.avx-campus-shell').style.getPropertyValue('--avx-px')!=='');
    await motionPage.locator('.avx-view-trigger').click();
    await motionPage.getByRole('button',{name:'Quick Mode'}).click();
    assert.equal(await campus.evaluate(n=>n.style.getPropertyValue('--avx-px')),'');
    assert.equal(await campus.locator('.avx-canonical-art').isVisible(),false);
    await motionPage.locator('.avx-view-trigger').click();
    await motionPage.getByRole('button',{name:'Full Experience'}).click();
    await motionPage.emulateMedia({reducedMotion:'reduce'});
    await motionPage.mouse.move(bounds.x+bounds.width*.7,bounds.y+42);
    assert.equal(await campus.evaluate(n=>n.style.getPropertyValue('--avx-px')),'');
    assert.equal(await campus.locator('[data-world-destination="classroom"]').isVisible(),true);
  }finally{await motionContext.close();}
  for(const viewport of dimensions){
    const context=await browser.newContext({viewport:{width:viewport.width,height:viewport.height},isMobile:viewport.isMobile,hasTouch:viewport.hasTouch,reducedMotion:'reduce'});
    await context.addInitScript(()=>{localStorage.setItem('adminerva:experience-mode:public','full');localStorage.setItem('adminerva:experience-mode:guest','full');});
    for(const [name,path] of [['public','index.html'],['guest','guest-home.html'],['opportunities','opportunities.html'],['pulse','pulse.html']]){
      const page=await context.newPage();
      const errors=[];
      page.on('pageerror',e=>errors.push(e.message));
      await page.goto(origin+'/'+path,{waitUntil:'domcontentloaded',timeout:30000});
      await page.locator('.avx-view-trigger').waitFor({timeout:12000});
      await page.waitForTimeout(350);
      await assess(page,name,viewport);
      if(errors.some(e=>/experience|undefined|null|syntaxerror/i.test(e)))failures.push({label:name,viewport:viewport.name,errors});
      if(viewport.name==='mobile-320'||viewport.name==='tablet-landscape'){
        const stage=page.locator(name==='public'||name==='guest'?'.avx-world-shell':'.avx-editorial-world');
        await stage.screenshot({path:`/tmp/adminerva-${name}-${viewport.name}.png`,animations:'disabled'});
      }
      if(name==='public'){
        await page.locator('.avx-view-trigger').click();
        await page.getByRole('button',{name:'Quick Mode'}).click();
        assert.equal(await page.locator('html').getAttribute('data-adminerva-experience'),'quick');
        assert.equal(await page.locator('.avx-world-shell').isVisible(),false);
        await page.locator('.avx-view-trigger').click();
        await page.getByRole('button',{name:'Full Experience'}).click();
        assert.equal(await page.locator('.avx-world-shell').isVisible(),true);
      }
      if(name==='opportunities'){
        await page.locator('#opportunity-tools summary').click();
        assert.equal(await page.locator('#opportunity-tools').getAttribute('open'),'');
      }
      if(name==='pulse'){
        await page.getByRole('button',{name:/Friday Pulse/}).click();
        assert.equal(await page.locator('[data-signal-channel="weekly-pulse"]').getAttribute('aria-pressed'),'true');
      }
      await page.close();
    }
    for(const role of ['student','teacher','admin','platform']){
      const page=await context.newPage();
      await page.goto(origin+'/__role/'+role+'.html',{waitUntil:'domcontentloaded'});
      await page.locator('.avx-canonical-home-hero[data-avx-canonical-home="true"]').waitFor({timeout:10000});
      await assess(page,role,viewport);
      assert.equal(await page.locator('.avx-role-runway').count(),0,'separate signed-in runway must not return');
      assert.equal(await page.locator('.avx-dashboard-entry').count(),0,'dashboard continuation gate must not return');
      assert.equal(await page.locator('#real-dashboard').isVisible(),true,'operational dashboard must already be on the canonical Home');
      if(role==='teacher'){
        const workflow=page.locator('.avx-teaching-workflow');
        assert.equal(await workflow.isVisible(),true);
        assert.equal(await workflow.locator('a[href="class-record.html"]').isVisible(),false);
        assert.equal(await page.locator('.av-experience-board').count(),0);
        assert.equal(await workflow.locator('a[href="assessment-studio.html"]').isVisible(),true);
        const teacherLandmarks=page.locator('a[data-teaching-landmark]');
        const images=teacherLandmarks.locator('img.avx-teaching-landmark-image');
        assert.equal(await teacherLandmarks.count(),7);
        await page.waitForFunction(()=>[...document.querySelectorAll('a[data-teaching-landmark]')].every(a=>['ready','unavailable'].includes(a.dataset.landmarkState)));
        assert.equal(await teacherLandmarks.locator('img.avx-teaching-landmark-image').count(),7);
        assert.deepEqual(await teacherLandmarks.evaluateAll(nodes=>nodes.filter(a=>a.dataset.landmarkState!=='ready').map(a=>a.dataset.teachingLandmark)),[],'All teaching art must load');
        assert.equal(await page.locator('img.avx-teaching-landmark-image:visible').count(),5,'School-only Classroom and Class Record remain hidden');
        const original=await teacherLandmarks.evaluateAll(nodes=>nodes.map(n=>n.getAttribute('href')));
        if(['desktop-wide','tablet-landscape','mobile-320'].includes(viewport.name)){
          await workflow.screenshot({path:`/tmp/adminerva-teaching-landmarks-${viewport.name}.png`,animations:'disabled'});
        }
        await page.locator('.avx-view-trigger').click();
        await page.getByRole('button',{name:'Quick Mode'}).click();
        assert.equal(await page.locator('img.avx-teaching-landmark-image:visible').count(),0);
        assert.deepEqual(await teacherLandmarks.evaluateAll(nodes=>nodes.map(n=>n.getAttribute('href'))),original);
        assert.equal(await workflow.locator('a[href="class-record.html"]').isVisible(),false);
        await page.locator('.avx-view-trigger').click();
        await page.getByRole('button',{name:'Full Experience'}).click();
        assert.equal(await page.locator('img.avx-teaching-landmark-image:visible').count(),5);
        assert.equal(await teacherLandmarks.count(),7,'Mode changes must not duplicate anchors or images');
        assert.equal(await images.count(),7);
        if(viewport.name==='mobile-320'){
          const fallback=await context.newPage();
          await fallback.route('**/assets/immersive/landmarks/teaching/lesson-planner.webp',route=>route.abort());
          await fallback.goto(origin+'/__role/teacher.html',{waitUntil:'domcontentloaded'});
          const lesson=fallback.locator('a[data-teaching-landmark="lesson-planner"]');
          await fallback.waitForFunction(()=>document.querySelector('a[data-teaching-landmark="lesson-planner"]')?.dataset.landmarkState==='unavailable');
          assert.equal(await lesson.isVisible(),true);
          assert.equal(await lesson.getAttribute('href'),'lesson-planner.html');
          assert.equal(await lesson.locator('img').isVisible(),false);
          await fallback.close();
        }
      }
      if(role==='admin'){
        assert.equal(await page.locator('#adminRefresh').isVisible(),true);
        assert.equal(await page.locator('#sa-school-picker').isVisible(),false);
        assert.equal(await page.locator('.avx-canonical-guide').count(),0);
        const links=page.locator('a[data-operations-landmark]');
        assert.equal(await links.count(),9);
        await page.waitForFunction(()=>[...document.querySelectorAll('a[data-operations-landmark]')].every(a=>['ready','unavailable'].includes(a.dataset.landmarkState)));
        assert.deepEqual(await links.evaluateAll(nodes=>nodes.filter(a=>a.dataset.landmarkState!=='ready').map(a=>a.dataset.operationsLandmark)),[],'All operations artwork must load');
        assert.equal(await page.locator('img.avx-operations-landmark-image:visible').count(),9);
        const enrollment=page.locator('#adminWorkflowEnrollmentLink');
        await enrollment.evaluate(a=>{a.href='school-enrollment.html';a.textContent='Open Enrollment & Registration →';});
        assert.equal(await enrollment.getAttribute('href'),'school-enrollment.html');
        assert.equal(await page.locator('li:has(#adminWorkflowEnrollmentLink) > img.avx-operations-landmark-image').isVisible(),true,'Live enrollment label updates must not remove its image');
        const routes=await links.evaluateAll(nodes=>nodes.map(a=>a.getAttribute('href')));
        if(['desktop-wide','tablet-landscape','mobile-320'].includes(viewport.name)){
          await page.locator('.avx-operations-workflow').screenshot({path:`/tmp/adminerva-operations-landmarks-${viewport.name}.png`,animations:'disabled'});
        }
        await page.locator('.avx-view-trigger').click();
        await page.getByRole('button',{name:'Quick Mode'}).click();
        assert.equal(await page.locator('img.avx-operations-landmark-image:visible').count(),0);
        assert.deepEqual(await links.evaluateAll(nodes=>nodes.map(a=>a.getAttribute('href'))),routes);
        await page.locator('.avx-view-trigger').click();
        await page.getByRole('button',{name:'Full Experience'}).click();
        assert.equal(await page.locator('img.avx-operations-landmark-image:visible').count(),9);
        assert.equal(await page.locator('img.avx-operations-landmark-image').count(),9);
        assert.equal(await page.locator('#adminRefresh').isVisible(),true);
        assert.equal(await page.locator('#sa-school-picker').isVisible(),false);
        if(viewport.name==='mobile-320'){
          const fallback=await context.newPage();
          await fallback.route('**/assets/immersive/landmarks/operations/enrollment.webp',route=>route.abort());
          await fallback.goto(origin+'/__role/admin.html',{waitUntil:'domcontentloaded'});
          await fallback.waitForFunction(()=>document.querySelector('#adminWorkflowEnrollmentLink')?.dataset.landmarkState==='unavailable');
          assert.equal(await fallback.locator('#adminWorkflowEnrollmentLink').isVisible(),true);
          assert.equal(await fallback.locator('li:has(#adminWorkflowEnrollmentLink) > img.avx-operations-landmark-image').isVisible(),false);
          await fallback.close();
        }
      }
      if(role==='student'&&viewport.name==='desktop-wide'){
        for(const scenario of ['empty','error','attention','ready']){
          const editorialContext=await browser.newContext({viewport:{width:viewport.width,height:viewport.height},reducedMotion:'reduce'});
          const editorialPage=await editorialContext.newPage();
          await editorialPage.route('**/content/*.json',async route=>{
            const channel=new URL(route.request().url()).pathname.split('/').pop().replace('.json','');
            if(scenario==='error'||(scenario==='attention'&&channel==='announcements')){
              await route.fulfill({status:503,body:'Unavailable'});return;
            }
            const items=scenario==='ready'&&channel==='announcements'?[{
              id:'qa-published-item',title:'Verified test publication',summary:'Fixture only',
              status:'published',audience:['all'],url:'patch-notes.html',sourceUrl:'patch-notes.html',
              publishedAt:new Date(Date.now()-86400000).toISOString().replace(/\.\d{3}Z$/,'Z'),
              expiresAt:new Date(Date.now()+86400000).toISOString().replace(/\.\d{3}Z$/,'Z')
            }]:[];
            await route.fulfill({json:{schemaVersion:1,channel,items}});
          });
          await editorialPage.goto(origin+'/__role/student.html',{waitUntil:'domcontentloaded'});
          await editorialPage.locator('.avx-view-trigger').waitFor();
          if(await editorialPage.locator('html').getAttribute('data-adminerva-experience')!=='full'){
            await editorialPage.locator('.avx-view-trigger').click();
            await editorialPage.getByRole('button',{name:'Full Experience'}).click();
          }
          await editorialPage.locator('.avx-canonical-home-hero').waitFor();
          await editorialPage.evaluate(async()=>{await import('/js/core/home-content.mjs');});
          const status=editorialPage.locator('.av-home-editorial-empty');
          assert.equal(await status.getAttribute('data-av-state'),scenario);
          assert.equal(await status.isVisible(),scenario!=='ready');
          if(scenario!=='ready'){
            assert.match(await status.evaluate(n=>getComputedStyle(n,'::before').backgroundImage),new RegExp('/states/'+scenario+'\\.svg'));
            await editorialPage.locator('.avx-view-trigger').click();
            await editorialPage.getByRole('button',{name:'Quick Mode'}).click();
            assert.equal(await status.isVisible(),true);
            assert.match(await status.evaluate(n=>getComputedStyle(n,'::before').content),/^(none|normal)$/);
          }
          await editorialContext.close();
        }
        const decoded=await page.evaluate(async()=>{
          return Promise.all(['loading','empty','ready','attention','error','saving','saved','offline','maintenance'].map(async state=>{
            const image=new Image();image.src='assets/immersive/states/'+state+'.svg';
            try{await image.decode();return image.naturalWidth>0;}catch{return false;}
          }));
        });
        assert.equal(decoded.length,9);
        assert.ok(decoded.every(Boolean),'All nine state illustrations decode');
      }
      if(role==='student'){
        const tools=page.locator('.avx-world-destinations');
        const destinations=tools.locator('[data-world-destination]');
        const floor=tools.locator('.avx-scene-floor');
        assert.equal(await floor.count(),1);
        assert.equal(await floor.evaluate(n=>getComputedStyle(n).display),'grid');
        assert.match(await floor.evaluate(n=>getComputedStyle(n).backgroundImage),/repeating-linear-gradient/,'Floor uses reusable material layers');
        assert.equal(await floor.evaluate(n=>getComputedStyle(n).backgroundImage.includes('url(')),false);
        assert.equal(await destinations.count(),6);
        await page.waitForFunction(()=>[...document.querySelectorAll('[data-world-destination]')].every(n=>['ready','unavailable'].includes(n.dataset.landmarkState)));
        const artStates=await destinations.evaluateAll(nodes=>nodes.map(n=>({destination:n.dataset.worldDestination,state:n.dataset.landmarkState})));
        assert.ok(artStates.every(n=>n.state==='ready'),'All six landmark WebP files must be present before release: '+JSON.stringify(artStates));
        assert.equal(await destinations.locator('img.avx-world-landmark-image').count(),6);
        assert.equal(await destinations.filter({hasText:'My Grades'}).isVisible(),false);
        assert.equal(await tools.evaluate(n=>n.parentElement.classList.contains('avx-learning-world')),true);
        assert.equal(await destinations.filter({hasText:'My Grades'}).isVisible(),false,'restricted grades must remain hidden');
        const world=page.locator('.avx-learning-world');
        assert.equal(await world.locator('.avx-canonical-art').count(),1);
        assert.match(await world.locator('.avx-canonical-art').evaluate(n=>getComputedStyle(n).backgroundImage),/architecture\/window\.svg/);
        assert.doesNotMatch(await world.evaluate(n=>getComputedStyle(n).backgroundImage),/world-arrival\.webp/);
        if(viewport.name==='desktop-wide'){
          const loaded=await page.evaluate(async()=>{
            const names=['window','column','bench','planter'];
            return Promise.all(names.map(async name=>{
              const img=new Image();
              img.src='assets/immersive/architecture/'+name+'.svg';
              try{await img.decode();return img.naturalWidth>0;}catch{return false;}
            }));
          });
          assert.deepEqual(loaded,[true,true,true,true],'All architecture components must decode');
        }
        const studio=tools.locator('[data-world-destination="studio"]');
        const classroom=tools.locator('[data-world-destination="classroom"]');
        const grades=tools.locator('[data-world-destination="grades"]');
        await studio.focus();
        assert.equal(await world.getAttribute('data-world-focus'),'studio');
        assert.equal(await world.getAttribute('data-world-landmark-ready'),'true');
        assert.equal(await page.locator('.avx-world-preview-caption strong').textContent(),'Adminerva Studio');
        await studio.evaluate(n=>{n.style.display='none';});
        await page.waitForFunction(()=>!document.querySelector('.avx-learning-world').hasAttribute('data-world-focus'));
        await studio.evaluate(n=>{n.style.display='';});
        await classroom.focus();
        assert.equal(await world.getAttribute('data-world-focus'),'classroom');
        assert.equal(await grades.isVisible(),false);
        const launcher=page.locator('.av-experience-launch');
        await page.waitForFunction(()=>document.querySelector('.avx-guide-launcher > .avx-canonical-guide')?.naturalWidth>0);
        assert.equal(await launcher.count(),1,'The original launcher is reused');
        assert.equal(await launcher.getAttribute('aria-haspopup'),'dialog');
        await launcher.focus();
        assert.equal(await world.getAttribute('data-world-focus'),null);
        await launcher.click();
        const searchDialog=page.locator('.av-experience-dialog');
        await searchDialog.waitFor({state:'visible'});
        assert.equal(await searchDialog.locator('a[href*="school-student-grades.html"]').count(),0);
        await searchDialog.locator('input[type="search"]').fill('Adminerva Studio');
        assert.equal(await searchDialog.locator('a[href$="student-playground.html"]').count(),1);
        await page.keyboard.press('Escape');
        await searchDialog.waitFor({state:'hidden'});
        assert.equal(await launcher.evaluate(n=>n===document.activeElement),true);
        await launcher.click();
        await searchDialog.waitFor({state:'visible'});
        await searchDialog.getByRole('button',{name:'Close workspace search'}).click();
        await searchDialog.waitFor({state:'hidden'});
        assert.equal(await launcher.evaluate(n=>n===document.activeElement),true);
        await launcher.evaluate(n=>n.dataset.qaLauncherIdentity='original');
        const original=await destinations.evaluateAll(nodes=>nodes.map(n=>n.getAttribute('href')));
        await tools.evaluate(n=>{n.dataset.qaIdentity='original';});
        if(['desktop-wide','tablet-landscape','mobile-320'].includes(viewport.name)){
          await page.locator('.avx-learning-world').screenshot({path:`/tmp/adminerva-student-world-${viewport.name}.png`,animations:'disabled'});
        }
        await page.locator('.avx-view-trigger').click();
        await page.getByRole('button',{name:'Quick Mode'}).click();
        assert.equal(await tools.evaluate(n=>n.parentElement.tagName),'MAIN');
        assert.equal(await tools.getAttribute('data-qa-identity'),'original');
        assert.equal(await world.getAttribute('data-world-focus'),null);
        assert.equal(await world.getAttribute('data-world-landmark-ready'),null);
        assert.equal(await destinations.locator('img.avx-world-landmark-image:visible').count(),0);
        assert.equal(await launcher.locator('.avx-canonical-guide').count(),0);
        assert.equal(await floor.evaluate(n=>getComputedStyle(n).backgroundImage.includes('repeating-linear-gradient')),false,'Quick Mode does not render the modular scene');
        assert.equal(await world.locator('.avx-canonical-art').isVisible(),false,'Quick Mode must not show campus scenery');
        assert.equal(await launcher.evaluate(n=>n.parentElement.classList.contains('av-experience-copy')),true);
        assert.equal(await launcher.getAttribute('data-qa-launcher-identity'),'original');
        assert.equal(await destinations.filter({hasText:'My Grades'}).isVisible(),false);
        assert.deepEqual(await destinations.evaluateAll(nodes=>nodes.map(n=>n.getAttribute('href'))),original);
        await page.locator('.avx-view-trigger').click();
        await page.getByRole('button',{name:'Full Experience'}).click();
        assert.equal(await tools.evaluate(n=>n.parentElement.classList.contains('avx-learning-world')),true);
        assert.equal(await tools.getAttribute('data-qa-identity'),'original');
        assert.equal(await launcher.locator('.avx-canonical-guide').count(),1);
        assert.equal(await launcher.getAttribute('data-qa-launcher-identity'),'original');
        if(viewport.name==='mobile-320'){
          const fallback=await context.newPage();
          await fallback.route('**/assets/immersive/guide.webp',route=>route.abort());
          await fallback.goto(origin+'/__role/student.html',{waitUntil:'domcontentloaded'});
          await fallback.waitForFunction(()=>{const img=document.querySelector('.avx-canonical-guide');return img&&img.complete&&!img.naturalWidth});
          const textLauncher=fallback.locator('.av-experience-launch');
          assert.equal(await textLauncher.isVisible(),true);
          assert.equal(await textLauncher.locator('.avx-canonical-guide').count(),0);
          await textLauncher.click();
          await fallback.locator('.av-experience-dialog').waitFor({state:'visible'});
          await fallback.keyboard.press('Escape');
          await fallback.locator('.av-experience-dialog').waitFor({state:'hidden'});
          await fallback.close();
        }
      }
      await page.close();
    }
    await context.close();
  }
}finally{
  await browser.close();
  await new Promise(resolve=>server.close(resolve));
}
console.log(JSON.stringify({event:'immersive_qa_summary',cases:results.length,failures}));
assert.equal(failures.length,0,`${failures.length} immersive viewport/interaction failures`);
