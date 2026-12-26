import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,access} from 'node:fs/promises';
const root=new URL('../',import.meta.url);
const text=path=>readFile(new URL(path,root),'utf8');

test('Opportunity Hunter is an expedition trail backed by the canonical opportunity channel',async()=>{
  const [page,logic]=await Promise.all([text('opportunities.html'),text('js/core/opportunities-page.mjs')]);
  for(const marker of ['id="opportunity-trail"','id="opportunity-focus"','id="opportunities-list"','id="opportunities-search"','data-opportunity-category'])assert.ok(page.includes(marker),'missing '+marker);
  assert.match(logic,/loadPublicChannel\('opportunities'/);
  assert.match(logic,/item\.sourceUrl/);
  assert.match(logic,/item\.applicationDeadline/);
  assert.match(logic,/aria-pressed/);
  assert.doesNotMatch(page,/atlas|radar|particle|av-cine/i);
});
test('Pulse is a four-stream time current backed by release and editorial sources',async()=>{
  const [page,logic]=await Promise.all([text('pulse.html'),text('js/core/pulse-page.mjs')]);
  for(const channel of ['releases','weekly-pulse','experiences','announcements'])assert.ok(page.includes('data-signal-channel="'+channel+'"'),'missing '+channel);
  assert.match(page,/avx-time-current/);
  assert.match(logic,/loadPublicReleases\(\)/);
  assert.match(logic,/loadPublicChannel\('weekly-pulse'/);
  assert.match(logic,/loadPublicChannel\('announcements'/);
  assert.match(logic,/loadPublicChannel\('experiences'/);
  assert.match(logic,/ArrowRight/);
  assert.doesNotMatch(page,/signal room|radar|orbit|particle|av-cine/i);
});
test('public landing and canonical Explore retain their real workflows',async()=>{
  const [publicHome,guestHome,experience,css]=await Promise.all([text('index.html'),text('guest-home.html'),text('js/core/experience-mode.mjs'),text('css/experience-mode.css')]);
  for(const page of [publicHome,guestHome])assert.doesNotMatch(page,/public-universe\.(?:css|mjs)/);
  assert.ok(publicHome.includes('js/core/home-content.mjs'));
  assert.ok(publicHome.includes('data-home-slot="editorial"'));
  assert.ok(publicHome.indexOf('id="workspace-title"')<publicHome.indexOf('data-home-slot="editorial"'));
  for(const page of [publicHome,guestHome]){assert.match(page,/data-home-stable/);assert.doesNotMatch(page,/js\/core\/experience-mode\.mjs/);}
  assert.ok(publicHome.includes('href="enroll.html"'));
  for(const id of ['guest-identity','guest-content','guest-status','guest-account-request','guest-request','guest-approved'])assert.ok(guestHome.includes('id="'+id+'"'));
  for(const href of ['guest-playground.html','guest-practice.html','guest-xml-lab.html','opportunities.html','pulse.html'])assert.ok(guestHome.includes('href="'+href+'"'));
  assert.ok(guestHome.includes('js/guests/guest.mjs'));
  assert.doesNotMatch(guestHome,/js\/core\/home-content\.mjs/);
  assert.match(experience,/if\(role==='guest'\)\{/);
  assert.match(experience,/loadPublicChannel\('experiences'/);
  assert.doesNotMatch(css,/main\[data-home-experience="guest"\]>:not\(\.avx-world-shell\)/);
});
test('editorial pages reference only existing local static assets or destinations',async()=>{
  for(const path of ['opportunities.html','pulse.html']){
    const page=await text(path);
    for(const [,value] of page.matchAll(/(?:href|src)="([^"]+)"/g)){
      if(value.startsWith('#')||value.startsWith('https://')||value.includes('?continue='))continue;
      const file=value.split('?')[0].split('#')[0];
      if(file)await assert.doesNotReject(access(new URL(file,root)),path+' missing '+value);
    }
  }
});

test("workspace search uses all normalized terms and honest bounded result counts",async()=>{
 const {workspaceQueryTerms,matchesWorkspaceQuery,workspaceResultMessage}=await import("../js/core/workspace-search.mjs");
 const terms=workspaceQueryTerms("  GRÁDES   class ");
 assert.deepEqual(terms,["grades","class"]);
 assert.equal(matchesWorkspaceQuery("Class Record · Grades",terms),true);
 assert.equal(matchesWorkspaceQuery("Grades",terms),false);
 assert.equal(workspaceResultMessage(0,{query:true}),"No matching tools. Try another search or clear it.");
 assert.equal(workspaceResultMessage(1,{query:true}),"1 matching tool.");
 assert.match(workspaceResultMessage(14,{total:23,query:true}),/Showing 14 of 23/);
});
