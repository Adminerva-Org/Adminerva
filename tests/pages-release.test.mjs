import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync,mkdtempSync,mkdirSync,writeFileSync,rmSync} from "node:fs";
import {execFileSync} from "node:child_process";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {checkPagesRelease} from "../scripts/check-pages-release.mjs";

const local=path=>readFileSync(new URL("../"+path,import.meta.url));
const version=JSON.parse(local("site-release.json")).version;
function fixture(override=()=>null){
  const requests=[],logs=[];let elapsed=0;
  return {requests,logs,options:{now:()=>elapsed,sleep:async ms=>{elapsed+=ms;},log:value=>logs.push(value),fetchImpl:async(url,options)=>{
    const parsed=new URL(url);assert.equal(parsed.origin,"https://adminerva-org.github.io");assert.ok(parsed.pathname.startsWith("/Adminerva/"));
    assert.equal(options.method,"GET");assert.equal(options.credentials,"omit");assert.equal(options.redirect,"error");assert.equal(options.cache,"no-store");assert.ok(options.signal instanceof AbortSignal);
    const path=parsed.pathname.slice("/Adminerva/".length);requests.push(path);
    return await override(path,requests)||new Response(local(path),{status:200});
  }},advance:ms=>{elapsed+=ms;},get elapsed(){return elapsed;}};
}

test("release verification waits for the requested manifest version, then proves deployed assets match checkout bytes",async()=>{
  let manifests=0;const app=fixture(path=>path==="site-release.json"&&++manifests===1?new Response(JSON.stringify({version:"0.0.0"})):null);
  const proof=await checkPagesRelease(app.options);
  assert.equal(proof.version,version);assert.equal(proof.manifestAttempts,2);assert.equal(app.elapsed,10000);
  assert.equal(proof.files.filter(file=>file.matchesCheckout).length,83);
  for(const path of ["assets/adminerva-startup.mp4","js/core/startup-brand.mjs","assets/immersive/guide.webp","assets/adminerva-brand-badge-192.png","assets/ui/bell.svg","assets/ui/settings.svg","css/home-layout.css","css/first-paint.css","css/experience-mode.css","js/core/experience-mode.mjs","css/playground-workspace.css","js/core/workspace-experience-preference.mjs"])assert.ok(proof.files.some(file=>file.path===path&&file.matchesCheckout));assert.equal(proof.files.filter(file=>file.contentMarkers).length,20);
  for(const path of ["owner-schools.html","platform-operations.html","platform-logs.html","system-users.html","admin-analytics.html","agency-headquarters.html","patch-notes.html","platform-governance.html"])assert.ok(proof.files.some(file=>file.path===path&&file.contentMarkers&&file.matchesCheckout));
  for(const path of ["js/core/platform-operations.mjs","js/core/platform-operations-visuals.mjs","js/core/platform-operations-attention.mjs","css/platform-operations.css","js/core/platform-logs.mjs","css/platform-logs.css","js/core/platform-users.mjs","js/core/owner-school-registry.mjs","css/platform-admin-workflow.css","js/analytics/admin-analytics.mjs","js/analytics/platform-pilot-research.mjs","js/core/agency-headquarters.mjs","css/agency-headquarters.css","js/core/patch-notes.mjs","js/core/navigation-ia.mjs","js/core/session-destination-v4-pilot.mjs","js/core/auth-guard-v4-pilot.js","site-release.json"])assert.ok(proof.files.some(file=>file.path===path&&file.matchesCheckout));
  assert.ok(proof.files.filter(file=>file.sha256).every(file=>/^[a-f0-9]{64}$/.test(file.sha256)));
  assert.equal(app.logs.at(-1).event,"pages_release_verified");
});

test("missing deployed pages and altered assets fail instead of reporting a successful publication",async()=>{
  const missing=fixture(path=>path==="login.html"?new Response("Missing",{status:404}):null);
  await assert.rejects(checkPagesRelease(missing.options),/login\.html returned HTTP 404/);
  assert.equal(missing.logs.some(log=>log.event==="pages_release_verified"),false);
  const mismatch=fixture(path=>path==="css/adminerva-ui.css"?new Response("old cached CSS"):null);
  await assert.rejects(checkPagesRelease(mismatch.options),/adminerva-ui\.css SHA-256 differs/);
  for(const path of ["assets/adminerva-startup.mp4","js/core/startup-brand.mjs"]){
    const stale=fixture(p=>p===path?new Response("stale startup asset"):null);
    await assert.rejects(checkPagesRelease(stale.options),/SHA-256 differs/);
    assert.equal(stale.logs.some(log=>log.event==="pages_release_verified"),false);
  }
  const staleOperations=fixture(path=>path==="js/core/platform-operations.mjs"?new Response("old Operations Center script"):null);
  await assert.rejects(checkPagesRelease(staleOperations.options),/platform-operations\.mjs SHA-256 differs/);
  assert.equal(staleOperations.logs.some(log=>log.event==="pages_release_verified"),false);
  const staleHome=fixture(path=>path==="css/home-layout.css"?new Response("old Home CSS"):null);
  await assert.rejects(checkPagesRelease(staleHome.options),/home-layout\.css SHA-256 differs/);
});

test("a release manifest alone cannot pass when deployed HTML lacks the expected workflow content",async()=>{
  const app=fixture(path=>path==="wiki.html"?new Response("old handbook"):null);
  await assert.rejects(checkPagesRelease(app.options),/wiki\.html is missing expected release content/);
});

test("same-version manifest mismatch cannot pass and a changed final manifest invalidates proof",async()=>{
  const stale=JSON.stringify({...JSON.parse(local("site-release.json")),notes:"different release metadata"});
  const app=fixture(path=>path==="site-release.json"?new Response(stale):null);
  await assert.rejects(checkPagesRelease({...app.options,attempts:2}),/manifest SHA-256 differs/);
  assert.equal(app.requests.length,2);
  let reads=0;
  const race=fixture(path=>path==="site-release.json"&&++reads===2?new Response(stale):null);
  await assert.rejects(checkPagesRelease(race.options),/manifest changed during release verification/);
  assert.equal(race.logs.some(log=>log.event==="pages_release_verified"),false);
});

test("old or malformed manifest responses stop after a finite number of polls",async()=>{
  for(const body of [JSON.stringify({version:"0.0.0"}),"not JSON",JSON.stringify({version:123})]){
    const app=fixture(path=>path==="site-release.json"?new Response(body):null);
    await assert.rejects(checkPagesRelease({...app.options,attempts:3}),/bounded polling window \(3 attempts\)/);
    assert.equal(app.requests.length,3);assert.equal(app.elapsed,20000);assert.equal(app.logs.some(log=>log.event==="pages_release_verified"),false);
  }
});

test("network timeouts stay inside the five-minute manifest deadline and malformed local JSON performs no network reads",async()=>{
  const app=fixture(()=>{app.advance(15000);throw new DOMException("Request timed out","TimeoutError");});
  await assert.rejects(checkPagesRelease(app.options),/bounded polling window/);assert.equal(app.elapsed,300000);assert.equal(app.requests.length,12);
  const invalid=fixture();await assert.rejects(checkPagesRelease({...invalid.options,readLocal:async()=>Buffer.from("broken")}),/Local site-release\.json is not valid JSON/);
  assert.equal(invalid.requests.length,0);
});


test("shared UI refresh regenerates from concurrent main rather than losing a release",()=>{
  const root=mkdtempSync(join(tmpdir(),"adminerva-cache-race-"));
  const remote=join(root,"remote.git"),worker=join(root,"worker"),other=join(root,"other"),bin=join(root,"bin");
  const gitBin=execFileSync("which",["git"],{encoding:"utf8"}).trim();
  const run=(cwd,...args)=>execFileSync(gitBin,args,{cwd,stdio:"pipe",encoding:"utf8"}).trim();
  try{
    run(root,"init","--bare","--initial-branch=main",remote);
    run(root,"clone",remote,worker);
    run(worker,"config","user.name","Fixture");run(worker,"config","user.email","fixture@example.test");
    writeFileSync(join(worker,"platform-logs.html"),'<script defer src="js/core/adminerva-nav.js?v=old"></script>');
    // Match the tracked files staged by the real shared-shell workflow.
    for(const file of ["js/core/adminerva-nav.js","js/core/public-shell.mjs","js/core/adminerva-loader.js","js/help/page-help.mjs","js/help/activity-preferences.mjs","js/student/assessments.js","js/student/dashboard.js","js/student/school-student-settings.mjs","js/student/school-student-projects.mjs"]){
      mkdirSync(join(worker,file.slice(0,file.lastIndexOf("/"))),{recursive:true});
      writeFileSync(join(worker,file),file==="js/core/public-shell.mjs"?'import("./adminerva-nav.js?v=old");import("./auth-guard-v4-pilot.js?v=old");\n':"// fixture\n");
    }
    run(worker,"add",".");run(worker,"commit","-m","initial");run(worker,"push","origin","main");
    run(root,"clone",remote,other);run(other,"config","user.name","Fixture");run(other,"config","user.email","fixture@example.test");
    mkdirSync(bin);
    const marker=join(root,"race-triggered");
    writeFileSync(join(bin,"git"),[
      "#!/usr/bin/env bash","set -euo pipefail",
      'if [[ "$1" == "push" && ! -e "$RACE_MARKER" ]]; then',
      '  touch "$RACE_MARKER"',
      '  printf "\\n<!-- concurrent release -->\\n" >> "$OTHER_CLONE/platform-logs.html"',
      '  "$REAL_GIT" -C "$OTHER_CLONE" add platform-logs.html',
      '  "$REAL_GIT" -C "$OTHER_CLONE" commit -m "concurrent main update"',
      '  "$REAL_GIT" -C "$OTHER_CLONE" push origin main',
      "fi",'exec "$REAL_GIT" "$@"',""
    ].join("\n"),{mode:0o755});
    const workflow=local(".github/workflows/shared-ui-cache-bump.yml").toString();
    const script=workflow.split("        run: |\n")[1].split("\n").map(line=>line.replace(/^ {10}/,"")).join("\n");
    execFileSync("bash",["-n"],{input:script,stdio:["pipe","pipe","pipe"]});
    const output=execFileSync("bash",["-c",script],{cwd:worker,encoding:"utf8",stdio:["ignore","pipe","pipe"],env:{...process.env,PATH:bin+":"+process.env.PATH,REAL_GIT:gitBin,OTHER_CLONE:other,RACE_MARKER:marker}});
    assert.match(output,/Main advanced; regenerating references/);
    run(other,"fetch","origin","main");
    const refreshed=run(other,"show","origin/main:platform-logs.html");
    const version=run(other,"rev-parse","--short=12","origin/main^");
    assert.ok(refreshed.includes("adminerva-nav.js?v="+version));
    assert.match(refreshed,/concurrent release/);
    const shell=run(other,"show","origin/main:js/core/public-shell.mjs");
    assert.ok(shell.includes("adminerva-nav.js?v="+version));
    assert.ok(shell.includes("auth-guard-v4-pilot.js?v="+version));
    assert.equal(run(other,"log","-1","--format=%s","origin/main"),"chore(ui): refresh shared shell and access assets [skip ci]");
  }finally{rmSync(root,{recursive:true,force:true});}
});


test("release proof requires new administrator action and governance navigation markers",async()=>{
 const app=fixture(path=>path==="platform-governance.html"?new Response(local(path).toString().replace('id="pg-tool-picker"','id="legacy-tool-picker"')):null);
 await assert.rejects(checkPagesRelease(app.options),/missing expected release content: id="pg-tool-picker"/);
 const action=fixture(path=>path==="platform-operations.html"?new Response(local(path).toString().replace('id="opc-action-filter"','id="legacy-action-filter"')):null);
 await assert.rejects(checkPagesRelease(action.options),/missing expected release content: id="opc-action-filter"/);
});


test("publication proof rejects stale notification and staff-scope dependencies",async()=>{
 const dependencies=["js/core/notification-routing.mjs","js/core/notification-history.mjs","js/core/notification-visibility.mjs","js/core/native-notification-badge.mjs","js/core/announcement-notification-feed.mjs","js/core/staff-role.mjs","js/core/staff-session.mjs"];
 const proof=await checkPagesRelease(fixture().options);
 for(const path of dependencies){
  assert.ok(proof.files.some(file=>file.path===path&&file.matchesCheckout));
 }
 for(const path of ["js/core/notification-routing.mjs","js/core/notification-history.mjs","js/core/notification-visibility.mjs","js/core/staff-session.mjs"]){
  const stale=fixture(name=>name===path?new Response("stale dependency"):null);
  await assert.rejects(checkPagesRelease(stale.options),error=>error.message.includes(path+" SHA-256 differs"));
  assert.equal(stale.logs.some(log=>log.event==="pages_release_verified"),false);
 }
});
