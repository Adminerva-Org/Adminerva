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
const platformSource=await readFile(resolve(root,'owner-schools.html'),'utf8');
const platformHero=platformSource.match(/<header[^>]*avx-platform-registry-header[^>]*>[\s\S]*?<\/header>/)?.[0];
assert.ok(platformHero,'Use the actual System Admin registry header');
assert.ok(!platformSource.includes('js/core/home-activity.mjs'),'Registry must not load illustrative activity theater');
assert.ok(platformSource.indexOf('id="owner-content"')<platformSource.indexOf('data-home-slot="editorial"'),'Public discoveries follow registry operations');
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
assert.ok(adminSource.indexOf('id="adminAttentionList"')<adminSource.indexOf('id="adminWorkflowHeading"'),'Operational exceptions precede setup workspaces');
assert.ok(!adminShortcuts.includes('href="school-enrollment.html"'),'Use the existing school-mode-aware enrollment links');
for(const id of ['adminWorkflowEnrollmentLink','adminEnrollmentShortcut','adminAttentionMore','adminRecordMore','adminActivityList'])assert.equal(adminSource.split('id="'+id+'"').length,2,'Retain one dashboard binding: '+id);
const fixture=role=>`<!doctype html><html lang="en"><head><base href="/"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><link rel="stylesheet" href="/css/adminerva-ui.css"><link rel="stylesheet" href="/css/home-experience.css"><link rel="stylesheet" href="/css/home-motion.css"><link rel="stylesheet" href="/css/experience-mode.css"><style>.hidden,[hidden]{display:none!important}</style></head><body><main data-home-experience="${role}" class="${['student','teacher'].includes(role)?'av-home av-home-motion':''}" style="max-width:1100px;margin:auto;padding:1rem">${role==='student'?studentHero+'<section id="real-dashboard"><h2>Operational dashboard fixture</h2></section>'+studentTools:role==='teacher'?teacherHero+teacherWorkflow+'<section id="real-dashboard"><h2>Operational dashboard fixture</h2></section>':role==='admin'?adminHero+'<section id="real-dashboard"><h2>Operational dashboard fixture</h2></section>'+adminWorkflow+adminShortcuts:platformHero+'<section id="real-dashboard"><h2>Operational dashboard fixture</h2><p>This is visible without crossing a second homepage.</p></section>'}</main>${['student','teacher'].includes(role)?'<script type="module" src="/js/core/home-experience.mjs"></script>':''}<script type="module" src="/js/core/experience-mode.mjs"></script></body></html>`;
// Exercise the actual internal-page main markup without starting Firebase or
// submitting student data. The Games hub is generated by its existing engine;
// this small presentation fixture preserves the relevant hub class contract.
const internalPages=new Map();
for(const [kind,file] of [['classroom','student-classroom.html'],['subject','student-subject.html'],['assignments','student-assessments.html'],['practice','student-practice.html']]){
  const source=await readFile(resolve(root,file),'utf8');
  assert.ok(source.includes('data-student-workspace="'+kind+'"'));
  assert.ok(source.includes('js/core/student-workspace-experience.mjs'));
  const main=source.match(/<main\b[\s\S]*?<\/main>/)?.[0];
  assert.ok(main,'Use actual internal main markup: '+kind);
  const markup=kind==='practice'?'<main id="practiceApp"><header class="games-hero"><div class="games-hero-copy"><h1>Programming missions</h1><button id="labHeroContinue" class="games-primary">Continue</button></div><div class="games-hero-art"><img src="/assets/adminerva-owl.png" alt=""><span class="games-orb one"></span></div></header></main>':main;
  internalPages.set(kind,`<!doctype html><html><head><base href="/"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/css/adminerva-ui.css"><link rel="stylesheet" href="/css/practice-game-hub.css"><link rel="stylesheet" href="/css/student-workspace-experience.css"><link rel="stylesheet" href="/css/application-state.css"><style>.hidden,[hidden]{display:none!important}body{margin:0}main{padding:12px;max-width:100%}*{box-sizing:border-box}</style></head><body data-student-workspace="${kind}" class="${kind==='practice'?'lab-page':''}">${markup}<script type="module" src="/js/core/student-workspace-experience.mjs"></script></body></html>`);
}
const teacherInternalPages=new Map();
for(const [kind,file,artKey=kind] of [['classroom','teacher-classroom.html'],['lesson-planner','lesson-planner.html'],['assessment-studio','assessment-studio.html'],['submissions','submissions.html'],['evidence-review','repofetch.html'],['schedule','schedule.html'],['admin-profile','school-profile.html','school-profile'],['admin-configuration','school-academic-configuration.html','academic-configuration'],['admin-classes','school-classes.html','schedule'],['admin-attendance','school-attendance.html','attendance'],['admin-grading','school-grading-schemes.html','class-record'],['admin-structure','school-academic-structure.html','academic-configuration'],['admin-records','school-class-records.html','class-record']]){
  const source=await readFile(resolve(root,file),'utf8');
  const role=kind.startsWith('admin-')?'admin':'teacher';
  assert.ok(source.includes('data-workspace-experience-role="'+role+'"'));
  assert.ok(source.includes('js/core/workspace-experience-preference.mjs'));
  const start=source.match(new RegExp('<(div|header)\\b[^>]*data-workspace-landmark="'+artKey+'"[^>]*>'));
  assert.ok(start,'Use actual annotated heading: '+kind);
  const tag=start[1],tail=source.slice(start.index),tokens=tail.matchAll(new RegExp('</?'+tag+'\\b[^>]*>','g'));
  let depth=0,end=0;
  for(const token of tokens){depth+=token[0].startsWith('</')?-1:1;if(depth===0){end=token.index+token[0].length;break;}}
  assert.ok(end,'Complete heading markup: '+kind);
  teacherInternalPages.set(kind,`<!doctype html><html><head><base href="/"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/css/adminerva-ui.css"><link rel="stylesheet" href="/css/workspace-landmarks.css"><style>body{margin:0}main{padding:12px}*{box-sizing:border-box}</style></head><body data-workspace-experience-role="${role}"><main>${tail.slice(0,end)}</main><script type="module" src="/js/core/workspace-experience-preference.mjs"></script></body></html>`);
}
// Studio presentation fixture uses real markup and styles, not live student data,
// Monaco, Firebase, exam sessions, or project persistence.
const studioPages=new Map();
const studioCss=await readFile(resolve(root,'css/playground-workspace.css'),'utf8');
const compactMarker='/* Compact Studio library:';
assert.ok(studioCss.includes(compactMarker));
const previousStudioCss=studioCss.slice(0,studioCss.indexOf(compactMarker));
for(const role of ['student','guest']){
  const source=await readFile(resolve(root,role+'-playground.html'),'utf8');
  const main=source.match(/<main\b[\s\S]*?<\/main>/)?.[0];
  const inline=source.match(/<style>[\s\S]*?<\/style>/)?.[0];
  assert.ok(main&&inline,'Actual Studio main and inline layout required');
  studioPages.set(role,`<!doctype html><html><head><base href="/"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/css/adminerva-ui.css"><link rel="stylesheet" href="/css/playground-workspace.css">${inline}<style>*{box-sizing:border-box}body{margin:0;height:100dvh;display:flex;flex-direction:column;overflow:hidden}.flex{display:flex}.flex-col{flex-direction:column}.flex-1{flex:1 1 0%}.min-h-0{min-height:0}.hidden,[hidden]{display:none!important}</style></head><body data-playground-access="${role}" data-workspace-experience-role="${role}">${main}<script type="module" src="/js/core/workspace-experience-preference.mjs"></script></body></html>`);
}
const server=createServer(async(req,res)=>{
  const pathname=decodeURIComponent(new URL(req.url,'http://127.0.0.1').pathname);
  if(pathname.startsWith('/__studio/')){
    const role=pathname.slice('/__studio/'.length).replace(/\.html$/,'');
    if(!studioPages.has(role)){res.writeHead(404);res.end();return;}
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});res.end(studioPages.get(role));return;
  }
  if(pathname.startsWith('/__teacher-workspace/')){
    const kind=pathname.slice('/__teacher-workspace/'.length).replace(/\.html$/,'');
    if(!teacherInternalPages.has(kind)){res.writeHead(404);res.end();return;}
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});res.end(teacherInternalPages.get(kind));return;
  }
  if(pathname.startsWith('/__workspace/')){
    const kind=pathname.slice('/__workspace/'.length).replace(/\.html$/,'');
    if(!internalPages.has(kind)){res.writeHead(404);res.end();return;}
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});res.end(internalPages.get(kind));return;
  }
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
    const stage=document.querySelector('.avx-world-shell,.avx-explore-home,.avx-canonical-home-hero,.avx-editorial-world');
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
    const guide=motionPage.locator('.avx-guide-launcher');
    await guide.waitFor();
    const original=guide.locator('.avx-canonical-guide');
    await original.waitFor({state:'visible'});
    const before=await original.boundingBox();
    await guide.hover();
    await motionPage.waitForFunction(()=>document.querySelector('.avx-guide-launcher')?.dataset.guidePose==='welcome');
    assert.equal(await guide.locator('.avx-guide-pose:visible').count(),1);
    assert.equal(await original.isVisible(),false);
    const poseBox=await guide.locator('.avx-guide-pose:visible').boundingBox();
    assert.ok(Math.abs(before.width-poseBox.width)<=1&&Math.abs(before.height-poseBox.height)<=1,'Pose reuses original guide dimensions');
    await motionPage.locator('[data-world-destination="classroom"]').hover();
    await motionPage.waitForFunction(()=>document.querySelector('.avx-guide-launcher')?.dataset.guidePose==='point');
    await motionPage.locator('[data-world-destination="practice"]').hover();
    await motionPage.waitForFunction(()=>document.querySelector('.avx-guide-launcher')?.dataset.guidePose==='study');
    await motionPage.evaluate(()=>document.documentElement.dataset.motion='reduce');
    await motionPage.waitForFunction(()=>!document.querySelector('.avx-guide-launcher')?.dataset.guidePose);
    assert.equal(await original.isVisible(),true);
    assert.equal(await guide.locator('.avx-guide-pose:visible').count(),0);
    await motionPage.evaluate(()=>delete document.documentElement.dataset.motion);
    await motionPage.mouse.move(1,1);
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
    const fallback=await motionContext.newPage();
    await fallback.route('**/assets/immersive/characters/owl/welcome.webp',route=>route.abort());
    await fallback.goto(origin+'/__role/student.html',{waitUntil:'domcontentloaded'});
    await fallback.locator('.avx-guide-launcher').waitFor();
    const failed=fallback.waitForEvent('requestfailed',{predicate:r=>r.url().endsWith('/owl/welcome.webp')});
    await fallback.locator('.avx-guide-launcher').hover();
    await failed;
    assert.equal(await fallback.locator('.avx-guide-launcher>.avx-canonical-guide').isVisible(),true);
    assert.equal(await fallback.locator('.avx-guide-pose:visible').count(),0);
    await fallback.locator('.avx-guide-launcher').click();
    await fallback.locator('.av-experience-dialog').waitFor({state:'visible'});
    await fallback.keyboard.press('Escape');
    await fallback.locator('.av-experience-dialog').waitFor({state:'hidden'});
    await fallback.close();
  }finally{await motionContext.close();}
  // Use the same stored Student Home choice across internal workspaces.
  for(const width of [320,1280]){
    const context=await browser.newContext({viewport:{width,height:800},reducedMotion:'reduce'});
    try{
      const page=await context.newPage();
      await page.goto(origin+'/__workspace/classroom.html');
      for(const mode of ['full','quick']){
        await page.evaluate(mode=>localStorage.setItem('adminerva:experience-mode:student',mode),mode);
        for(const kind of internalPages.keys()){
          await page.goto(origin+'/__workspace/'+kind+'.html');
          await page.waitForFunction(mode=>document.documentElement.dataset.adminervaExperience===mode,mode);
          const primary=page.locator(kind==='practice'?'#labHeroContinue':kind==='classroom'?'#classroomRefresh':kind==='subject'?'#subjectRefresh':'.av-student-workspace-header a').first();
          assert.equal(await primary.isVisible(),true,kind+' must retain its action');
          assert.ok((await primary.boundingBox()).height>=44,kind+' action target');
          assert.equal(await page.locator('.avx-view-trigger').count(),0,'No duplicate preference dialog');
          if(kind==='assignments'){
            const status=page.locator('#v4AssignmentsStatus');
            // The verified panel is normally hidden until school admission; fixture only.
            await status.evaluate(n=>{let parent=n.parentElement;while(parent&&parent!==document.body){parent.hidden=false;parent.classList.remove('hidden');parent=parent.parentElement;}});
            for(const state of ['loading','empty','attention','ready','error']){
              await status.evaluate(async(n,state)=>{const {setApplicationState}=await import('/js/core/application-state.mjs');setApplicationState(n,state,state);},state);
              assert.equal(await status.textContent(),state);
              if(mode==='full'&&width===1280)await page.waitForFunction(state=>getComputedStyle(document.getElementById('v4AssignmentsStatus'),'::before').backgroundImage.includes('/states/'+state+'.svg'),state);
              else assert.ok(await status.evaluate(n=>{const css=getComputedStyle(n,'::before');return css.display==='none'||css.content==='none'||css.content==='normal';}));
            }
          }
          if(kind==='practice'){
            if(mode==='quick')assert.equal(await page.locator('.games-hero-art').isVisible(),false);
            assert.equal(await page.locator('.games-orb').isVisible(),false);
          }else{
            const decoration=await page.locator('.av-workspace-heading').evaluate(n=>{const css=getComputedStyle(n,'::after');return {content:css.content,display:css.display};});
            if(mode==='full'&&width===1280){assert.equal(decoration.content,'""');assert.equal(decoration.display,'block');}
            else assert.ok(decoration.display==='none'||decoration.content==='none'||decoration.content==='normal');
          }
        }
      }
    }finally{await context.close();}
  }
  for(const width of [320,1280]){
    const context=await browser.newContext({viewport:{width,height:800},reducedMotion:'reduce'});
    try{
      const page=await context.newPage();
      await page.goto(origin+'/__teacher-workspace/classroom.html');
      for(const mode of ['full','quick']){
        await page.evaluate(mode=>{localStorage.setItem('adminerva:experience-mode:teacher',mode);localStorage.setItem('adminerva:experience-mode:admin',mode==='full'?'quick':'full');localStorage.setItem('adminerva:experience-mode:student',mode==='full'?'quick':'full');},mode);
        for(const kind of teacherInternalPages.keys()){
          await page.goto(origin+'/__teacher-workspace/'+kind+'.html');
          const expected=kind.startsWith('admin-')?(mode==='full'?'quick':'full'):mode;
          await page.waitForFunction(mode=>document.documentElement.dataset.adminervaExperience===mode,expected);
          const heading=page.locator('[data-workspace-landmark]');
          assert.equal(await heading.locator('h1,h2').first().isVisible(),true);
          assert.equal(await page.locator('.avx-view-trigger').count(),0);
          const art=await heading.evaluate(n=>{const s=getComputedStyle(n,'::after');return {display:s.display,content:s.content,background:s.backgroundImage};});
          if(width===1280&&expected==='full'){
            assert.equal(art.content,'""');assert.match(art.background,/landmarks\//);
            if(kind.startsWith('admin-'))assert.equal(await heading.evaluate(n=>getComputedStyle(n,'::after').width),'56px');
          }else assert.ok(art.display==='none'||art.content==='none'||art.content==='normal');
          assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2),kind+' header overflow');
        }
      }
    }finally{await context.close();}
  }
  // Compare actual Studio presentation before/after the appended CSS.
  // All active-editor layout boxes must remain identical in these fixtures.
  for(const [width,height] of [[1280,800],[320,740],[740,360]]){
    const context=await browser.newContext({viewport:{width,height},reducedMotion:'reduce'});
    try{
      const page=await context.newPage();
      for(const role of studioPages.keys()){
        let baseline=false;
        const cssRoute=route=>baseline?route.fulfill({contentType:'text/css',body:previousStudioCss}):route.continue();
        await page.route('**/css/playground-workspace.css',cssRoute);
        let priorBoxes=null,priorHeight=null;
        for(const before of [true,false]){
          baseline=before;
          await page.goto(origin+'/__studio/'+role+'.html');
          await page.evaluate(role=>localStorage.setItem('adminerva:experience-mode:'+role,'full'),role);
          await page.reload();
          await page.waitForFunction(()=>document.documentElement.dataset.adminervaExperience==='full');
          await page.evaluate(()=>document.getElementById('projectHome').classList.remove('hidden'));
          const hero=page.locator('#projectHome .code-project-hero');
          const heightNow=(await hero.boundingBox()).height;
          if(before)priorHeight=heightNow;
          else{
            assert.ok(heightNow<=priorHeight+1,'Studio header must not grow');
            assert.equal(await page.locator('#newCodeProjectBtn').isVisible(),true);
            assert.ok((await page.locator('#newCodeProjectBtn').boundingBox()).height>=44);
            const art=await hero.locator('div').first().evaluate(n=>getComputedStyle(n,'::after').backgroundImage);
            if(width>=900&&height>=550)assert.match(art,/landmarks\/studio\.webp/);
            else assert.equal(art,'none');
          }
          await page.evaluate(()=>{document.getElementById('projectHome').classList.add('hidden');document.getElementById('studioShell').classList.remove('hidden');});
          const boxes=await page.evaluate(()=>['#studioShell','.studio-project-bar','.studio-tabs','#studioPrimaryActions','#editorPane','#editorContainer','#outputPane'].map(selector=>{
            const node=document.querySelector(selector);if(!node)throw Error('Missing '+selector);
            const {width,height}=node.getBoundingClientRect();return [Math.round(width),Math.round(height)];
          }));
          if(before)priorBoxes=boxes;else assert.deepEqual(boxes,priorBoxes,'Active editor geometry must remain unchanged');
        }
        await page.evaluate(role=>localStorage.setItem('adminerva:experience-mode:'+role,'quick'),role);
        await page.reload();
        await page.waitForFunction(()=>document.documentElement.dataset.adminervaExperience==='quick');
        await page.evaluate(()=>document.getElementById('projectHome').classList.remove('hidden'));
        assert.equal(await page.locator('#projectHome .code-project-hero>div').first().evaluate(n=>getComputedStyle(n,'::after').backgroundImage),'none');
        await page.unroute('**/css/playground-workspace.css',cssRoute);
      }
    }finally{await context.close();}
  }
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
        const stage=page.locator(name==='public'?'.avx-world-shell':name==='guest'?'.avx-explore-home':'.avx-editorial-world');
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
      if(name==='guest'){
        const destinations=page.locator('#guest-content a.av-learning-card');
        const routes=['guest-playground.html','guest-practice.html','guest-xml-lab.html','opportunities.html','pulse.html'];
        assert.equal(await page.locator('.avx-world-shell').count(),0,'No second Explore world');
        assert.deepEqual(await destinations.evaluateAll(nodes=>nodes.map(n=>n.getAttribute('href'))),routes);
        await page.waitForFunction(()=>[...document.querySelectorAll('#guest-content a.av-learning-card')].every(n=>n.dataset.landmarkState==='ready'));
        assert.equal(await page.locator('#guest-status').isVisible(),true);
        assert.equal(await page.locator('#guest-content img.avx-explore-landmark:visible').count(),5);
        await page.locator('#guest-approved').evaluate(n=>{n.href='student-home.html';n.hidden=false;});
        assert.equal(await page.locator('#guest-approved').isVisible(),true,'Existing approved-workspace action is accessible in Full Experience');
        await page.locator('.avx-view-trigger').click();
        await page.getByRole('button',{name:'Quick Mode'}).click();
        assert.equal(await page.locator('#guest-approved').isVisible(),true);
        assert.equal(await page.locator('#guest-content img.avx-explore-landmark:visible').count(),0);
        assert.deepEqual(await destinations.evaluateAll(nodes=>nodes.map(n=>n.getAttribute('href'))),routes);
        await page.locator('.avx-view-trigger').click();
        await page.getByRole('button',{name:'Full Experience'}).click();
        assert.equal(await page.locator('#guest-content img.avx-explore-landmark:visible').count(),5);
        assert.equal(await page.locator('#guest-content img.avx-explore-landmark').count(),5);
        if(viewport.name==='mobile-320'){
          const fallback=await context.newPage();
          await fallback.route('**/assets/immersive/landmarks/studio.webp',route=>route.abort());
          await fallback.goto(origin+'/guest-home.html',{waitUntil:'domcontentloaded'});
          await fallback.waitForFunction(()=>document.querySelector('#guest-content a[href="guest-playground.html"]')?.dataset.landmarkState==='unavailable');
          assert.equal(await fallback.locator('#guest-content a[href="guest-playground.html"]').isVisible(),true);
          await fallback.close();
        }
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
      if(role==='platform'){
        const header=page.locator('.avx-platform-registry-header');
        assert.equal(await header.locator('.avx-canonical-guide').count(),0);
        assert.ok((await header.boundingBox()).height<230,'Registry keeps operations close to the top');
        assert.equal(await header.getByRole('heading',{name:'School Registry'}).isVisible(),true);
        await page.locator('.avx-view-trigger').click();
        await page.getByRole('button',{name:'Quick Mode'}).click();
        assert.equal(await header.getByRole('heading',{name:'School Registry'}).isVisible(),true);
        assert.equal(await page.locator('#real-dashboard').isVisible(),true);
        await page.locator('.avx-view-trigger').click();
        await page.getByRole('button',{name:'Full Experience'}).click();
      }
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
        const statusLine=page.locator('#adminOverviewStatus');
        for(const [state,message] of [['loading','Checking records'],['attention','Some sources unavailable'],['error','All sources unavailable'],['ready','All sources loaded']]){
          await statusLine.evaluate(async(node,{state,message})=>{const {setApplicationState}=await import('/js/core/application-state.mjs');setApplicationState(node,state,message);},{state,message});
          assert.equal(await statusLine.textContent(),message);
          assert.equal(await statusLine.getAttribute('data-av-state'),state);
          if(viewport.width<480||viewport.height<=480){
            assert.equal(await statusLine.evaluate(n=>getComputedStyle(n,'::before').display),'none');
          }else{
            await page.waitForFunction(expected=>{const n=document.getElementById('adminOverviewStatus');return n?.dataset.avState===expected&&getComputedStyle(n,'::before').backgroundImage.includes('/states/'+expected+'.svg');},state);
            assert.match(await statusLine.evaluate(n=>getComputedStyle(n,'::before').backgroundImage),new RegExp('/states/'+state+'\\.svg'));
          }
        }
        assert.ok(await statusLine.isVisible());
        const links=page.locator('a[data-operations-landmark]');
        assert.equal(await links.count(),9);
        await page.waitForFunction(()=>[...document.querySelectorAll('a[data-operations-landmark]')].every(a=>['ready','unavailable'].includes(a.dataset.landmarkState)));
        assert.deepEqual(await links.evaluateAll(nodes=>nodes.filter(a=>a.dataset.landmarkState!=='ready').map(a=>a.dataset.operationsLandmark)),[],'All operations artwork must load');
        assert.equal(await page.locator('img.avx-operations-landmark-image:visible').count(),9);
        const workflowArt=page.locator('.avx-operations-workflow img.avx-operations-landmark-image:visible');
        assert.equal(await workflowArt.count(),8);
        for(const box of await workflowArt.evaluateAll(nodes=>nodes.map(n=>({width:n.getBoundingClientRect().width,height:n.getBoundingClientRect().height}))))assert.ok(box.width<=49&&box.height<=49,'Compact artwork');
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
        assert.equal(await statusLine.getAttribute('data-av-state'),'ready');
        assert.match(await statusLine.evaluate(n=>getComputedStyle(n,'::before').content),/^(none|normal)$/);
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
          await editorialPage.waitForFunction(expected=>document.querySelector('.av-home-editorial-empty')?.dataset.avState===expected,scenario);
          assert.equal(await status.getAttribute('data-av-state'),scenario);
          assert.equal(await status.isVisible(),scenario!=='ready');
          if(scenario!=='ready'){
            await editorialPage.waitForFunction(expected=>{const n=document.querySelector('.av-home-editorial-empty');return n?.dataset.avState===expected&&getComputedStyle(n,'::before').backgroundImage.includes('/states/'+expected+'.svg');},scenario);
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
