import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,access} from 'node:fs/promises';
const root=new URL('../',import.meta.url);
const text=path=>readFile(new URL(path,root),'utf8');

test('shared immersive engine is wired to all six public and role entrypoints',async()=>{
  for(const page of ['index.html','guest-home.html','student-home.html','teacher-home.html','school-admin.html','owner-schools.html']){
    const source=await text(page);
    assert.ok(source.includes('css/experience-mode.css'),'missing experience CSS in '+page);
    assert.ok(source.includes('js/core/experience-mode.mjs'),'missing experience module in '+page);
  }
  await assert.doesNotReject(access(new URL('js/core/experience-world.mjs',root)));
});
test('active surfaces retire orbit, constellation, particle and cinematic chapter layers',async()=>{
  const [publicHome,guestHome,opportunities,pulse,experience,css]=await Promise.all([
    text('index.html'),text('guest-home.html'),text('opportunities.html'),text('pulse.html'),
    text('js/core/experience-mode.mjs'),text('css/experience-mode.css')
  ]);
  for(const source of [publicHome,guestHome])assert.doesNotMatch(source,/public-universe\.(?:css|mjs)/);
  for(const source of [opportunities,pulse])assert.doesNotMatch(source,/editorial-cinematic\.css|editorial-motion\.mjs|cinematic-navigation\.mjs|data-cine-|av-cine-/);
  assert.doesNotMatch(experience,/avfx-orbit|radar|particle|constellation/i);
  assert.doesNotMatch(css,/\.avfx-orbit|\.av-universe|\.av-cine-particles/);
});
test('responsive experience treats desktop tablet phone and short landscape as separate compositions',async()=>{
  const css=await text('css/experience-mode.css');
  assert.match(css,/@media \(min-width:901px\) and \(max-width:1180px\)/);
  assert.match(css,/@media \(min-width:700px\) and \(max-width:1180px\) and \(orientation:landscape\) and \(min-height:621px\)/);
  assert.match(css,/@media \(min-width:700px\) and \(max-width:900px\) and \(orientation:portrait\)/);
  assert.match(css,/@media \(max-width:699px\) and \(orientation:portrait\)/);
  assert.match(css,/@media \(max-width:430px\) and \(orientation:portrait\)/);
  assert.match(css,/@media \(max-height:620px\) and \(orientation:landscape\) and \(pointer:coarse\)/);
  assert.match(css,/env\(safe-area-inset-right\)/);
  assert.match(css,/@media \(pointer:coarse\)/);
  assert.match(css,/@media \(prefers-reduced-motion:reduce\)/);
  assert.doesNotMatch(css,/scroll-snap-type/);
});
test('mode control is compact dialog based and preserves existing mode preference key',async()=>{
  const world=await text('js/core/experience-world.mjs');
  assert.match(world,/mountExperienceMode/);
  assert.match(world,/avx-view-trigger/);
  assert.match(world,/showModal/);
  assert.match(world,/Full Experience/);
  assert.match(world,/Quick Mode/);
  assert.match(world,/adminerva:experience-mode:/);
  assert.match(world,/prefers-reduced-motion/);
  assert.doesNotMatch(world,/firebase|firestore|schoolId|studentId|accessToken/i);
});
test('signed-in Full Experience decorates the canonical Home instead of creating a second runway',async()=>{
  const source=await text('js/core/experience-mode.mjs');
  assert.match(source,/avx-canonical-home-hero/);
  assert.match(source,/data\.avxCanonicalHome|dataset\.avxCanonicalHome/);
  assert.match(source,/assets\/New Adminerva logo\.png/);
  assert.doesNotMatch(source,/avx-role-runway|Continue to operational dashboard|avx-dashboard-entry/);
  const css=await text('css/experience-mode.css');
  assert.match(css,/\.avx-canonical-home-hero/);
  assert.match(css,/\.avx-canonical-guide/);
  assert.match(css,/assets\/immersive\/world-journey\.webp/);
});
test('public full experience uses canonical public channels and real routes only',async()=>{
  const source=await text('js/core/experience-mode.mjs');
  assert.match(source,/loadPublicReleases\(\)/);
  assert.match(source,/loadPublicChannel\('experiences'/);
  assert.match(source,/loadPublicChannel\('opportunities'/);
  for(const route of ['guest-playground.html','opportunities.html','guest-practice.html','pulse.html','enroll.html','login.html?continue=1'])assert.ok(source.includes(route),'missing route '+route);
});


test('full experience escapes legacy centered shells and integrates public navigation',async()=>{
  const [css,experience]=await Promise.all([text('css/experience-mode.css'),text('js/core/experience-mode.mjs')]);
  assert.match(css,/\.avx-world-shell\{[^}]*width:100vw/);
  assert.match(css,/margin-left:calc\(50% - 50vw\)/);
  assert.match(css,/data-adminerva-experience="full"\] \.av-public-shell/);
  assert.match(experience,/const journey=el\('div','avx-world-shell avx-world-shell--illustrated'\)/);
  assert.doesNotMatch(experience,/el\('section','avx-(?:world-shell|threshold|route-section|current-section|crossing)'/);
});

test('authenticated public-root routing uses canonical role Home, not last-workspace return',async()=>{
  const [page,routing]=await Promise.all([text('index.html'),text('js/core/public-home-routing.mjs')]);
  assert.ok(page.includes('js/core/public-home-routing.mjs'));
  assert.doesNotMatch(page,/workspace-return\.mjs|data-workspace-return|Return to my workspace/);
  assert.match(routing,/roleHome/);
  assert.match(routing,/new URL\(home\|\|"login\.html\?continue=1",location\.href\)/);
  assert.match(routing,/target\.pathname!==location\.pathname/);
  assert.doesNotMatch(routing,/cachedWorkspaceDestination|Adminerva_last_workspace_/);
});


test('Explore owns its verified admission and never auto-bounces after protected access recovery',async()=>{
  const [page,guest,guard]=await Promise.all([text('guest-home.html'),text('js/guests/guest.mjs'),text('js/core/auth-guard-v4-pilot.js')]);
  assert.doesNotMatch(page,/public-home-routing\.mjs/);
  assert.match(guest,/staff-session-v4-pilot\.mjs/);
  assert.match(guest,/workspaceHome\(access\)/);
  assert.match(guest,/version!==generation\|\|auth\.currentUser\?\.uid!==user\.uid/);
  assert.match(guest,/destination!=="guest-home\.html"/);
  assert.match(guest,/!new URLSearchParams\(location\.search\)\.has\("access"\)/);
  assert.match(guard,/roleHome\("guest"\)\+"\?access=unconfirmed"/);
});

test('cached guest role does not reload the current Explore document',async()=>{
  const {runInNewContext}=await import('node:vm');
  const source=(await text('js/core/public-home-routing.mjs')).replace(/^import .*;$/gm,'');
  const {roleHome}=await import('../js/core/session-destination-v4-pilot.mjs');
  for(const [path,role,expected] of [
    ['guest-home.html','guest',[]],['guest-home.html?access=unconfirmed','guest',[]],
    ['index.html','guest',['guest-home.html']],['index.html','student',['student-home.html']],
    ['index.html','',['login.html?continue=1']]
  ]){
    const href='https://example.test/Adminerva/'+path,url=new URL(href),visits=[];
    runInNewContext(source,{auth:{},roleHome,URL,localStorage:{getItem:()=>role},location:{href,pathname:url.pathname,replace:target=>visits.push(target.replace('https://example.test/Adminerva/',''))},onAuthStateChanged:(_auth,callback)=>{callback({uid:'synthetic'});callback({uid:'synthetic'});}});
    assert.deepEqual(visits,expected,path+' '+role);
  }
});

test('verified V4-only memberships resolve to their canonical Home without legacy rows',async()=>{
  const {workspaceHome}=await import('../js/core/session-destination-v4-pilot.mjs');
  assert.equal(workspaceHome({schoolStudent:true,students:[]}), 'student-home.html');
  assert.equal(workspaceHome({schoolRegistrar:true,students:[]}), 'school-enrollment.html');
  assert.equal(workspaceHome({schoolTeacher:true,students:[]}), 'teacher-home.html');
  assert.equal(workspaceHome({schoolAdmin:true,students:[]}), 'school-admin.html');
  assert.equal(workspaceHome({platformAdmin:true,students:[]}), 'owner-schools.html');
  assert.equal(workspaceHome({students:[]}), 'guest-home.html');
});
