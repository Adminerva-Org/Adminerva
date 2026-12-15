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

test('Pulse keeps the selected stream as sources settle independently',async()=>{
  const {runInNewContext}=await import('node:vm');
  function node(){
    const listeners={};
    return {attrs:{},dataset:{},children:[],textContent:'',
      append(...children){this.children.push(...children);},
      replaceChildren(...children){this.children=children;},
      addEventListener(event,handler){listeners[event]=handler;},
      setAttribute(key,value){this.attrs[key]=value;},
      click(){listeners.click?.();}};
  }
  const ids=new Map(),streams=['releases','weekly-pulse','experiences','announcements'];
  const byId=id=>{if(!ids.has(id))ids.set(id,node());return ids.get(id);};
  const tabs=Object.fromEntries(streams.map(key=>[key,Object.assign(node(),{dataset:{signalChannel:key}})]));
  const deferred=Object.fromEntries(streams.map(key=>[key,Promise.withResolvers()]));
  const logic=(await text('js/core/pulse-page.mjs')).replace(/^import [^\n]+\n/gm,'');
  const running=runInNewContext('(async()=>{'+logic+'})()',{
    document:{getElementById:byId,querySelectorAll:()=>Object.values(tabs),querySelector:()=>node(),createElement:node},
    mountExperienceMode(){},bindDepth(){},loadPublicReleases:()=>deferred.releases.promise,
    loadPublicChannel:key=>deferred[key].promise
  });
  const heading=()=>byId('signal-story').children[1]?.textContent;
  const settle=()=>new Promise(resolve=>setImmediate(resolve));
  const item={id:'one',title:'Fixture weekly story',summary:'A fixture only.',url:'pulse.html',publishedAt:'2026-12-11T08:00:00+08:00'};
  tabs['weekly-pulse'].click();
  assert.match(heading(),/Loading this stream/);
  assert.equal(byId('signal-next').disabled,true);
  deferred.releases.resolve([{...item,title:'Fixture release',version:'1.0.0'}]);
  await settle();
  assert.match(heading(),/Loading this stream/);
  assert.equal(tabs['weekly-pulse'].attrs['aria-pressed'],'true');
  deferred['weekly-pulse'].resolve([item]);
  await settle();
  assert.equal(heading(),item.title,'The selected story renders while other sources are still pending');
  tabs.announcements.click();
  deferred.announcements.reject(new Error('Fixture outage'));
  await settle();
  assert.match(heading(),/unavailable/);
  tabs['weekly-pulse'].click();
  deferred.experiences.resolve([]);
  await running;
  assert.equal(heading(),item.title);
  assert.equal(tabs['weekly-pulse'].attrs['aria-pressed'],'true');
  tabs.experiences.click();
  assert.match(heading(),/being prepared/,'An approved but empty stream is not a source failure');
  tabs.releases.click();
  assert.equal(heading(),'Fixture release');
});
