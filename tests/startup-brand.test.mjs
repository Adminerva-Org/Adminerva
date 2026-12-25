import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {ENTRY_PAGES,STARTUP_KEY,shouldPlayStartup,mountStartupBrand} from "../js/core/startup-brand.mjs";
const read=p=>readFileSync(new URL("../"+p,import.meta.url),"utf8");

test("signature is limited to first entry and never interrupts exam or native admitted workspace",()=>{
  for(const page of ENTRY_PAGES)assert.equal(shouldPlayStartup({page}),true);
  for(const page of ["student-assessments.html","assessment-studio.html","studio.html","mobile-session.html","desktop-session.html","school-student-assessments.html","native-connect.html"])
    assert.equal(shouldPlayStartup({page}),false,page);
  for(const input of [{seen:true},{navigationType:"reload"},{navigationType:"back_forward"},{reducedMotion:true},{saveData:true},{slowConnection:true},{offline:true},{hidden:true},{embedded:true},{clientKind:"android"},{clientKind:"ios"},{interacted:true},{late:true},{desktopSuppressed:true}])
    assert.equal(shouldPlayStartup({page:"index.html",...input}),false);
  assert.equal(shouldPlayStartup({mobileShell:true,page:"index.html",clientKind:"android",offline:true}),true);
  assert.equal(shouldPlayStartup({mobileShell:true,reducedMotion:true}),false);
  assert.equal(shouldPlayStartup({page:"index.html",clientKind:"desktop"}),true);
});

function fixture({page="index.html",mobile=false,stored=false,clientKind="",rejectAudible=false}={}){
  const timers=new Map();let seq=0;
  const memory=new Map(stored?[[STARTUP_KEY,"1"]]:[]);
  class Element extends EventTarget {
    constructor(tag){super();this.tag=tag;this.children=[];this.style={};this.attributes=new Map();this.classList={contains:c=>mobile&&c==="mobile-school-shell"};}
    append(...nodes){for(const n of nodes){n.parent=this;this.children.push(n);}}
    contains(n){return this===n||this.children.some(c=>c.contains(n));}
    setAttribute(k,v){this.attributes.set(k,v);}
    removeAttribute(k){this.attributes.delete(k);if(k==="src")this.src="";}
    remove(){if(this.parent)this.parent.children=this.parent.children.filter(n=>n!==this);}
    pause(){this.paused=true;}
    load(){}
    play(){this.playCalls=(this.playCalls||0)+1;return rejectAudible&&!this.muted?Promise.reject(new Error("autoplay denied")):Promise.resolve();}
  }
  const doc=new EventTarget();doc.body=new Element("body");doc.hidden=false;
  doc.getElementById=id=>doc.body.children.find(n=>n.id===id);
  doc.createElement=tag=>new Element(tag);
  const win=new EventTarget();win.top=win.self=win;
  win.location={pathname:"/Adminerva/"+page};win.navigator={onLine:true};win.adminervaClient={kind:clientKind};
  win.sessionStorage={getItem:k=>memory.get(k),setItem:(k,v)=>memory.set(k,v)};
  const motion=new EventTarget();motion.matches=false;win.matchMedia=()=>motion;
  win.setTimeout=(fn,ms)=>{timers.set(++seq,{fn,ms});return seq;};
  win.clearTimeout=id=>timers.delete(id);
  const runTimer=ms=>{const timer=[...timers.values()].find(t=>t.ms===ms);assert.ok(timer);timer.fn();};
  const overlay=()=>doc.getElementById("av-signature-startup");
  return {win,doc,memory,timers,runTimer,overlay,motion};
}
test("overlay is invisible until playback, control-free and session-scoped",()=>{
  const f=fixture();mountStartupBrand(f.win,f.doc);
  const panel=f.overlay(),video=panel.children[0];
  assert.equal(panel.style.cssText.includes("opacity:0"),true);
  assert.equal(panel.inert,true);assert.equal(video.muted,false);assert.equal(video.playsInline,true);
  assert.equal(video.controls,false);assert.deepEqual(panel.children,[video]);
  assert.equal(f.memory.has(STARTUP_KEY),false);
  video.dispatchEvent(new Event("playing"));
  assert.equal(panel.style.opacity,"1");assert.equal(f.memory.get(STARTUP_KEY),"1");
  panel.dispatchEvent(new Event("click"));
  f.doc.dispatchEvent(new Event("keydown"));
  assert.equal(f.overlay(),panel); // No visible playback controls or click-to-dismiss.
  video.dispatchEvent(new Event("ended"));
  assert.equal(f.overlay(),undefined);assert.equal(video.paused,true);assert.equal(f.timers.size,0);
  mountStartupBrand(f.win,f.doc);assert.equal(f.overlay(),undefined);
});
test("failure, slow load and hidden page retire branding without blocking the application",()=>{
  for(const cause of ["error","late","hidden","keyboard","timeout","ended","stall","motion","media-cleanup-error"]){
    const f=fixture();mountStartupBrand(f.win,f.doc);const video=f.overlay().children[0];
    if(cause==="error")video.dispatchEvent(new Event("error"));
    if(cause==="late")f.runTimer(1200);
    if(cause==="hidden"){f.doc.hidden=true;f.doc.dispatchEvent(new Event("visibilitychange"));}
    if(cause==="keyboard")f.doc.dispatchEvent(new Event("keydown"));
    if(cause==="timeout"){video.dispatchEvent(new Event("playing"));f.runTimer(5500);}
    if(cause==="ended"){video.dispatchEvent(new Event("playing"));video.dispatchEvent(new Event("ended"));}
    if(cause==="stall"){video.dispatchEvent(new Event("playing"));video.dispatchEvent(new Event("waiting"));}
    if(cause==="motion"){f.motion.matches=true;const e=new Event("change");Object.defineProperty(e,"matches",{value:true});f.motion.dispatchEvent(e);}
    if(cause==="media-cleanup-error"){video.pause=()=>{throw Error("media unavailable");};video.dispatchEvent(new Event("error"));}
    assert.equal(f.overlay(),undefined,cause);assert.equal(f.timers.size,0,cause);
  }
});
test("redirect before playback allows next entry; no replay after playback or reduced motion",()=>{
  const f=fixture();mountStartupBrand(f.win,f.doc);f.win.dispatchEvent(new Event("pagehide"));
  assert.equal(f.memory.has(STARTUP_KEY),false);assert.equal(f.overlay(),undefined);
  mountStartupBrand(f.win,f.doc);f.overlay().children[0].dispatchEvent(new Event("playing"));f.win.dispatchEvent(new Event("pagehide"));
  assert.equal(f.memory.get(STARTUP_KEY),"1");
  const r=fixture();r.motion.matches=true;mountStartupBrand(r.win,r.doc);assert.equal(r.overlay(),undefined);
});
test("never cover an already-interactive or restored page",()=>{
  for(const setup of [
    f=>{f.win.navigator.userActivation={hasBeenActive:true};},
    f=>{f.doc.activeElement=f.doc.createElement("input");},
    f=>{f.win.performance={now:()=>1501};},
    f=>{f.win.adminervaClient={kind:"desktop",startupBranding:false};}
  ]){
    const f=fixture();setup(f);mountStartupBrand(f.win,f.doc);assert.equal(f.overlay(),undefined);assert.equal(f.memory.get(STARTUP_KEY),"1");
  }
  const f=fixture();mountStartupBrand(f.win,f.doc);
  const event=new Event("pagehide");Object.defineProperty(event,"persisted",{value:true});f.win.dispatchEvent(event);
  assert.equal(f.overlay(),undefined);assert.equal(f.memory.get(STARTUP_KEY),"1");
  const g=fixture();mountStartupBrand(g.win,g.doc);g.doc.activeElement=g.doc.createElement("input");
  g.overlay().children[0].dispatchEvent(new Event("playing"));assert.equal(g.overlay(),undefined);
});
test("original soundtrack is requested automatically on every eligible startup with one muted fallback",async()=>{
  for(const options of [{},{mobile:true,clientKind:"android"},{mobile:true,clientKind:"ios"},{clientKind:"desktop"}]){
    const g=fixture(options);mountStartupBrand(g.win,g.doc);
    const panel=g.overlay(),[video]=panel.children;
    assert.equal(video.muted,false);assert.equal(video.controls,false);assert.equal(panel.children.length,1);
    video.dispatchEvent(new Event("playing"));assert.equal(panel.style.opacity,"1");
    panel.dispatchEvent(new Event("click"));assert.equal(g.overlay(),panel);
    video.dispatchEvent(new Event("ended"));assert.equal(g.overlay(),undefined);
  }
  for(const options of [{rejectAudible:true},{mobile:true,rejectAudible:true}]){
    const h=fixture(options);mountStartupBrand(h.win,h.doc);
    const [fallback]=h.overlay().children;
    await Promise.resolve();await Promise.resolve();
    assert.equal(fallback.playCalls,2);assert.equal(fallback.muted,true);
    fallback.dispatchEvent(new Event("playing"));assert.ok(h.overlay());
    h.doc.hidden=true;h.doc.dispatchEvent(new Event("visibilitychange"));assert.equal(h.overlay(),undefined);
  }
});
test("full playback receives its own bounded time budget only after playback begins",()=>{
  const f=fixture();mountStartupBrand(f.win,f.doc);
  assert.equal([...f.timers.values()].some(t=>t.ms===5500),false);
  const panel=f.overlay(),video=panel.children[0];
  video.dispatchEvent(new Event("playing"));
  assert.equal([...f.timers.values()].some(t=>t.ms===1200),false);
  assert.equal([...f.timers.values()].some(t=>t.ms===5500),true);
  f.runTimer(5500);assert.equal(f.overlay(),undefined);
});
test("one reviewed original video with soundtrack is used by web and staged mobile shell",()=>{
  const bytes=readFileSync(new URL("../assets/adminerva-startup.mp4",import.meta.url));
  assert.equal(bytes.length,3033956);
  assert.equal(createHash("sha256").update(bytes).digest("hex"),"acc06106a8545cc2e1bd102ddb5c2f1abc24e14b44669727491e588339477d46");
  assert.match(read("js/core/adminerva-loader.js"),/startup-brand\.mjs/);
  assert.match(read("apps/mobile/pilot/school-index.html"),/js\/core\/startup-brand\.mjs/);
  assert.match(read("apps/mobile/pilot/prepare-native-pilot.mjs"),/www\/assets\/adminerva-startup\.mp4/);
  assert.match(read("apps/mobile/pilot/prepare-native-pilot.mjs"),/Invalid reviewed startup animation/);
});
