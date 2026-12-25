import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync,mkdtempSync,rmSync,existsSync,readdirSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {execFileSync} from "node:child_process";
const read=p=>readFileSync(new URL("../"+p,import.meta.url),"utf8");
test("phone Home dock reuses admitted navigation and has no parallel data routes",()=>{
 const nav=read("js/core/adminerva-nav.js"),css=read("css/home-layout.css");
 const dock=nav.slice(nav.indexOf("// Shared phone Home dock"),nav.indexOf("const workspaceFilter=root.querySelector",nav.indexOf("// Shared phone Home dock")));
 assert.match(dock,/phoneHome&&root.dataset.verifiedRole&&root.dataset.verifiedAccountUid/);
 for(const selector of [".av-module-switcher>summary","#av-alert-toggle",".av-account-menu>summary"])assert.ok(dock.includes(selector));
 assert.match(dock,/root.scrollIntoView/);assert.doesNotMatch(dock,/fetch\(|httpsCallable\(|collection\(/);
 assert.match(css,/\.av-phone-dock\{display:none\}/);assert.match(css,/max-width:767px/);
 assert.match(css,/safe-area-inset-bottom/);assert.match(css,/body:has\(dialog\[open\]\)/);
 for(const page of ["student-home.html","teacher-home.html"])assert.match(read(page),/home-layout\.css\?v=20261214-phone-home6/);
});

test("school-only native sign-in shell stages local accessible visual assets on both platforms",()=>{
 const css=read("apps/mobile/pilot/school-shell.css"),view=read("apps/mobile/mobile-signin-view.mjs");
 assert.match(css,/safe-area-inset-bottom/);
 assert.match(css,/prefers-color-scheme: dark/);
 assert.match(css,/\[hidden\]\s*\{\s*display: none !important/);
 assert.match(css,/--mobile-target: 48px/);
 assert.match(css,/:focus-visible/);
 assert.doesNotMatch(css,/@import|https?:\/\//);
 for(const selector of ["data-status","data-start","data-open","data-check","data-cancel","data-code-region"])assert.ok(view.includes(selector));
 const temp=mkdtempSync(join(tmpdir(),"mobile-visual-"));
 try{
  const script=fileURLToPath(new URL("../apps/mobile/pilot/prepare-native-pilot.mjs",import.meta.url));
  for(const channel of ["engineering","school-android","school-ios","production-android"]){
   const output=join(temp,channel);
   execFileSync(process.execPath,[script,output,channel]);
   const shell=readFileSync(join(output,"www/index.html"),"utf8");
   const staged=join(output,"www/school-shell.css");
   if(channel==="engineering"){assert.equal(existsSync(staged),false);continue;}
   // A build channel never identifies the school. Both platforms and
   // production/pilot must contain only the same neutral shell assets.
   assert.deepEqual(readdirSync(join(output,"www")).sort(),[
    "adminerva-emblem.png","index.html","school-entry.mjs","school-shell.css",
    "mobile-pairing.mjs","mobile-signin-controller.mjs","mobile-signin-view.mjs"
   ].sort());
   for(const file of readdirSync(join(output,"www")).filter(name=>/\.(html|mjs|css)$/.test(name))){
    assert.doesNotMatch(readFileSync(join(output,"www",file),"utf8"),/Manila Cathedral School|\bRCAMES\b|\bMCS\b|\bHAYO\b|\bHINGA\b/);
   }
   const config=JSON.parse(readFileSync(join(output,"capacitor.config.json"),"utf8"));
   assert.deepEqual(Object.keys(config).sort(),["appId","appName","webDir"].sort());
   assert.equal(readFileSync(staged,"utf8"),css);
   assert.match(shell,/href="school-shell.css"/);
   for(const id of ["notice","school-signin","pilot-update","pilot-update-cancel","pilot-update-status","pilot-badge","pilot-badge-status"])assert.ok(shell.includes('id="'+id+'"'));
  }
 }finally{rmSync(temp,{recursive:true,force:true});}
});

test("phone workspace sheet and School Administration reuse verified controls",()=>{
 const nav=read("js/core/adminerva-nav.js"),css=read("css/home-layout.css"),admin=read("school-admin.html");
 assert.match(nav,/data-home-experience="admin"/);
 assert.match(nav,/#adminWorkflowHeading/);
 assert.match(nav,/panel\.prepend\(close\)/);
 assert.match(nav,/switcher\.open=false/);
 assert.match(nav,/aria-expanded/);
 assert.match(css,/inset:auto 0 0!important/);
 assert.match(css,/prefers-reduced-motion:reduce/);
 assert.match(admin,/home-layout\.css\?v=20261214-phone-home6/);
 // The shared navigation cache key changes with release stamping. Verify that
 // every role Home consumes the same revision rather than pinning an old key.
 const navRevision=page=>read(page).match(/src="js\/core\/adminerva-nav\.js\?v=([^"]+)"/)?.[1];
 const revision=navRevision("school-admin.html");
 assert.ok(revision,"School Administration needs a versioned shared nav");
 for(const page of ["student-home.html","teacher-home.html"])assert.equal(navRevision(page),revision);
});

test("native launch branding and credential form keep existing security controls",()=>{
 const generator=read("scripts/generate-native-icons.py"),owner=read("apps/mobile/pilot/SchoolSessionOwner.java"),shell=read("apps/mobile/pilot/school-shell.css"),home=read("css/home-layout.css"),nav=read("js/core/adminerva-nav.js");
 assert.match(generator,/windowSplashScreenAnimatedIcon/);
 assert.match(generator,/postSplashScreenTheme/);
 assert.match(generator,/LaunchScreen\.storyboard/);
 assert.match(generator,/school_channel\(project\)/);
 assert.match(owner,/setLabelFor\(email\.getId\(\)\)/);
 assert.match(owner,/setLabelFor\(password\.getId\(\)\)/);
 assert.match(owner,/SOFT_INPUT_ADJUST_RESIZE/);
 assert.match(owner,/FLAG_SECURE/);
 assert.match(owner,/password\.getText\(\)\.clear\(\)/);
 assert.match(owner,/setSaveEnabled\(false\)/);
 assert.match(shell,/min-width:700px/);
 assert.match(home,/main\[data-home-stable\] dialog\[open\]/);
 assert.match(nav,/summary\?\.focus\(\{preventScroll:true\}\);\s*switcher\.open=false/);
});

test("instructional mobile layout preserves existing selectors without workflow scripts",()=>{
 const student=read("css/student-workspace-experience.css"),assignment=read("css/student-assessment-ux.css"),teacher=read("css/workspace-landmarks.css");
 assert.match(student,/av-subject-dialog\[open\]/);
 assert.match(student,/env\(safe-area-inset-bottom,0px\)/);
 assert.match(assignment,/#v4AssignmentViews\{display:grid;grid-template-columns:repeat\(3,minmax\(0,1fr\)\)/);
 assert.match(assignment,/#v4GeneralSubmissionDialog,#v4GithubEvidenceDialog/);
 assert.match(teacher,/:has\(#teacherClassroomOffering\)/);
 assert.match(teacher,/#teacherClassroomDraftStatus/);
});

test("mobile response CSS preserves native selection and existing recovery controls",()=>{
 const css=read("css/student-assessment-ux.css");
 assert.match(css,/fieldset\[data-question-id\] label:has\(input\[type="radio"\]\)/);
 assert.match(css,/min-block-size:48px/);
 assert.match(css,/Choose the assessment draft to recover/);
 assert.doesNotMatch(css,/fieldset\[data-question-id\] input[^\n]*display\s*:\s*none/);
});

test("phone alerts and dark dock are scoped presentation over existing controls",()=>{
 const css=read("css/home-layout.css");
 assert.match(css,/#av-alert-panel:not\(\.hidden\)/);
 assert.match(css,/#av-alert-toggle\[aria-expanded="true"\]/);
 assert.match(css,/prefers-color-scheme:dark/);
 assert.match(css,/\.av-phone-dock\{background:#17283c/);
});

test("academic mobile CSS preserves the canonical Class Record and Gradebook controls",()=>{
 const css=read("css/teacher-ux.css");
 assert.match(css,/\.cr-table \.cr-score\{min-height:44px;font-size:16px\}/);
 assert.match(css,/#gbV4ReviewDialog #gbV4ReviewBody\{display:grid;grid-template-columns:minmax\(0,1.15fr\) minmax\(0,1fr\)/);
 assert.match(css,/#gbV4ReviewDialog\[open\]/);
 assert.match(css,/overscroll-behavior:contain/);
});

test("operational mobile styles and shared loading feedback preserve authoritative workflows",()=>{
 const school=read("css/school-admin-workflow.css"),teacher=read("css/teacher-ux.css"),loader=read("js/core/adminerva-loader.js");
 assert.match(school,/:is\(\.sr-dialog,\.en-dialog\)\[open\]/);
 assert.match(school,/#attendanceDetailDialog\[open\]/);
 assert.match(teacher,/#schoolOfficialTimetableRows\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
 assert.match(loader,/navigator\.onLine===false/);
 assert.match(loader,/Device reports offline; confirmation may be delayed/);
 assert.match(loader,/window\.addEventListener\(event,updateLoadingStatus\)/);
});


test("admitted mobile workspaces reuse canonical sheets without extending the Home dock",()=>{
 const nav=read("js/core/adminerva-nav.js");
 assert.match(nav,/admittedPhoneNavigation=Boolean\(root\.dataset\.verifiedRole&&root\.dataset\.verifiedAccountUid\)/);
 assert.match(nav,/mountSharedPhoneSheet\("\.av-module-switcher","\.av-workspace-menu","Close workspace selector",admittedPhoneNavigation&&!phoneHome\)/);
 assert.match(nav,/mountSharedPhoneSheet\("\.av-account-menu","\.av-account-panel","Close account menu",admittedPhoneNavigation\)/);
 assert.match(nav,/if\(!enabled\)\{existing\?\.remove\(\);return;\}/);
 assert.match(nav,/if\(existing\)return;/);
 assert.match(nav,/details\.querySelector\("summary"\)\?\.focus\(\{preventScroll:true\}\);\s*details\.open=false/);
 assert.match(nav,/\.av-account-menu\[open\] \.av-shared-phone-close\) \.av-phone-dock\{visibility:hidden;pointer-events:none\}/);
 assert.match(nav,/if\(phoneHome&&root\.dataset\.verifiedRole&&root\.dataset\.verifiedAccountUid\)/);
});


test("local mobile shell reports connectivity and uses optional emblem motion without gating admission",()=>{
 const shell=read("apps/mobile/pilot/school-index.html"),entry=read("apps/mobile/pilot/school-entry.mjs"),css=read("apps/mobile/pilot/school-shell.css");
 assert.match(shell,/id="mobile-connectivity" role="status" aria-live="polite" hidden/);
 assert.ok(entry.includes('window.addEventListener("online",refreshConnectivity)'));
 assert.ok(entry.includes('window.addEventListener("offline",refreshConnectivity)'));
 assert.ok(entry.includes('navigator.onLine===false'));
 assert.match(css,/prefers-reduced-motion: no-preference/);
 assert.match(css,/animation: mobile-emblem-enter \.42s/);
 assert.doesNotMatch(css,/@import|https?:\/\//);
});
