import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,access} from 'node:fs/promises';
const root=new URL('../',import.meta.url);
const text=path=>readFile(new URL(path,root),'utf8');

test('all six public and role Home entrypoints use the stable authored layout',async()=>{
  for(const page of ['index.html','guest-home.html','student-home.html','teacher-home.html','school-admin.html','owner-schools.html']){
    const source=await text(page);
    assert.ok(source.includes('css/home-layout.css'),'missing shared Home CSS in '+page);
    assert.match(source,/data-home-stable/);
    assert.doesNotMatch(source,/js\/core\/(experience-mode|home-motion|home-activity)\.mjs/);
  }
  await assert.doesNotReject(access(new URL('css/home-layout.css',root)));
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

test('approved character and official badge are distinct and unapproved pose swapping is retired',async()=>{
  const canonical='assets/immersive/guide.webp',badge='assets/adminerva-brand-badge-192.png';
  const manifest=JSON.parse(await text('assets/immersive/characters/owl/manifest.json'));
  assert.equal(manifest.canonicalMascot,canonical);
  assert.equal(manifest.brandBadge,badge);
  assert.equal(manifest.runtimePoseSwapping,false);
  assert.equal(manifest.status,'quarantined-visual-review');
  for(const path of ['student-home.html','guest-home.html','index.html','js/student/practice-game.mjs','js/core/public-universe.mjs','js/core/experience-mode.mjs']){
    const source=await text(path);assert.ok(source.includes(canonical),path);
    assert.doesNotMatch(source,/assets\/adminerva-owl\.png|assets\/immersive\/characters\/owl\//);
  }
  for(const path of ['js/core/adminerva-nav.js','js/core/public-shell.mjs']){
    const source=await text(path);assert.ok(source.includes(badge),path);
    assert.doesNotMatch(source,/assets\/adminerva-owl\.png/);
  }
  const experience=await text('js/core/experience-mode.mjs');
  assert.match(experience,/if\(!home\.hasAttribute\('data-home-stable'\)\)/);
  assert.doesNotMatch(experience,/guidePose|updateGuidePose|avx-guide-pose/);
  assert.doesNotMatch(await text('css/experience-mode.css'),/data-guide-pose|avx-guide-pose/);
  assert.match(await text('js/core/notifications.mjs'),/assets\/ui\/bell\.svg/);
  assert.match(await text('js/core/adminerva-nav.js'),/assets\/ui\/settings\.svg/);
  for(const path of [canonical,badge,'assets/adminerva-notification-badge.png','assets/ui/bell.svg','assets/ui/settings.svg'])await assert.doesNotReject(access(new URL(path,root)));
});

test('guest home owns its admission and offers only verified school destinations',async()=>{
  const [page,guest,css]=await Promise.all([text('guest-home.html'),text('js/guests/guest.mjs'),text('css/home-layout.css')]);
  assert.doesNotMatch(page,/public-home-routing\.mjs/);
  const home=guest.slice(guest.indexOf('async function publicHome()'),guest.indexOf('field("guest-signout").onclick'));
  assert.match(home,/staff-session-v4-pilot\.mjs/);
  assert.match(home,/sessionDestination\("",access,\{uid:user.uid\}\)/);
  assert.match(home,/destination==="guest-home\.html"&&\(access\.staffLookupUnavailable\|\|access\.v4MembershipLookupAvailable===false\)/);
  assert.ok(home.indexOf('const destination=sessionDestination')<home.indexOf('if(destination==="guest-home.html"'));
  assert.ok(page.indexOf('class="av-panel avx-guest-access"')<page.indexOf('id="guest-content"'));
  assert.match(home,/form\.setAttribute\("aria-busy","true"\)/);
  assert.match(home,/finally\{if\(current\(\)\)/);
  assert.match(css,/\.avx-guest-access[^}]*min-height:44px/);
  assert.match(home,/link.hidden=Boolean\(user\?\.emailVerified\)/);
  assert.match(home,/if\(!current\(\)\)return/);
  assert.doesNotMatch(home,/location\.(replace|assign)\(/);
  assert.match(css,/\.avx-explore-header p\{[^}]*color:#475569/);
});
test('root router never reloads Explore and sends unverified identities to verification',async()=>{
  const {runInNewContext}=await import('node:vm');
  const source=(await text('js/core/public-home-routing.mjs')).replace(/^import .*;$/gm,'');
  function navigate(path,role,user){
    const calls=[],url=new URL('https://example.test/Adminerva/'+path);
    runInNewContext(source,{auth:{},URL,location:{href:url.href,pathname:url.pathname,replace:target=>calls.push(target)},localStorage:{getItem:()=>role},roleHome:r=>r==='guest'?'guest-home.html':r==='schooladmin'?'school-admin.html':'',onAuthStateChanged:(_auth,fn)=>fn(user)});
    return calls;
  }
  const verified={uid:'demo',emailVerified:true};
  assert.deepEqual(navigate('guest-home.html','guest',verified),[]);
  assert.deepEqual(navigate('index.html','guest',verified),['https://example.test/Adminerva/guest-home.html']);
  assert.deepEqual(navigate('index.html','schooladmin',verified),['https://example.test/Adminerva/school-admin.html']);
  assert.deepEqual(navigate('index.html','schooladmin',{uid:'demo',emailVerified:false}),['https://example.test/Adminerva/login.html?continue=1']);
  assert.deepEqual(navigate('index.html','guest',null),[]);
});

test('guest access preserves verified legacy destinations during tenant lookup failure',async()=>{
  const {runInNewContext}=await import('node:vm');
  const guest=await text('js/guests/guest.mjs');
  const home=guest.slice(guest.indexOf('async function publicHome()'),guest.indexOf('field("guest-signout").onclick'));
  const resolver=await text('js/core/session-destination-v4-pilot.mjs');
  const workspace=resolver.match(/^export function workspaceHome\(access\).*$/m)[0].replace('export ','');
  const guard=home.slice(home.indexOf('const destination=sessionDestination'),home.indexOf('field("guest-account-request").hidden=false;'));
  function evaluate(access){
    const approved={hidden:true};let notice='';
    const run=runInNewContext(workspace+'\n(function(access){'+guard+';return "guest";})',{sessionDestination:(_candidate,a)=>runInNewContext(workspace+';workspaceHome(access)',{access:a}),user:{uid:'fixture'},field:()=>approved,status:message=>{notice=message;}});
    try{run(access);return approved.hidden?'guest':approved.href;}catch{return 'unavailable';}
  }
  assert.equal(evaluate({role:'teacher',v4MembershipLookupAvailable:false}),'teacher-home.html');
  assert.equal(evaluate({role:'admin',v4MembershipLookupAvailable:false}),'teacher-home.html');
  assert.equal(evaluate({students:[{}],v4MembershipLookupAvailable:false}),'student-home.html');
  assert.equal(evaluate({schoolAdmin:true,staffLookupUnavailable:true}),'school-admin.html');
  assert.equal(evaluate({v4MembershipLookupAvailable:false}),'unavailable');
  assert.equal(evaluate({staffLookupUnavailable:true}),'unavailable');
  assert.equal(evaluate({v4MembershipLookupAvailable:true}),'guest');
});
