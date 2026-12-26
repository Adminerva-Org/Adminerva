import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

const read=path=>readFileSync(new URL("../"+path,import.meta.url),"utf8");

test("V4 student settings is the canonical profile, account, services and preferences surface",()=>{
  const html=read("school-student-settings.html");
  for(const id of ["profile","account-access","connected-services","preferences"])
    assert.match(html,new RegExp('id="'+id+'"'));
  assert.match(html,/data-settings-surface="student"/);
  assert.match(html,/class="av-settings-shell"/);
  assert.match(html,/data-account-preferences="student"/);
  assert.match(html,/studentSettingsGithubConnect/);
  assert.doesNotMatch(html,/student-dashboard\.html/);
  assert.doesNotMatch(html,/id="privacy-support"/);
});

test("student GitHub OAuth is shared between Settings and Project Hub",()=>{
  const session=read("js/student/github-session.mjs");
  const settings=read("js/student/school-student-settings.mjs");
  const projects=read("js/student/school-student-projects.mjs");
  assert.match(session,/prepareRecoveredGithubLink/);
  assert.match(session,/GithubAuthProvider\.credentialFromError/);
  assert.match(session,/linkWithCredential/);
  assert.match(session,/Adminerva_GitHub_/);
  assert.match(settings,/authorizeGithubSession/);
  assert.match(settings,/getGithubSession/);
  assert.match(projects,/authorizeGithubSession/);
  assert.match(projects,/getGithubSession/);
  assert.doesNotMatch(projects,/GithubAuthProvider,linkWithPopup,reauthenticateWithPopup/);
});

test("verified school students route gear and repository settings to V4 Settings",()=>{
  const nav=read("js/core/adminerva-nav.js");
  const ia=read("js/core/navigation-ia.mjs");
  const help=read("js/help/page-help.mjs");
  assert.match(nav,/studentSettingsRoute = hasSchoolStudent \? "school-student-settings\.html" : "student-settings\.html"/);
  assert.match(ia,/Project & GitHub Settings/);
  assert.match(ia,/settings\+"#connected-services"/);
  assert.match(ia,/Settings & Profile/);
  assert.match(help,/school-student-settings\.html/);
});

test("staff settings uses a two-column responsive shell and complete access context",()=>{
  const html=read("settings.html");
  const roles=read("js/settings/role-settings.mjs");
  const css=read("css/adminerva-ui.css");
  assert.match(html,/data-settings-surface="staff"/);
  assert.match(html,/class="av-settings-shell"/);
  assert.match(html,/id="settingsRoleChips"/);
  assert.match(html,/id="panel-account" class="settings-panel av-settings-panel block"/);
  assert.match(html,/id="panel-security" data-teaching-settings/);
  assert.match(html,/id="panel-rubrics" data-teaching-settings/);
  assert.match(roles,/schoolAdmin:Boolean/);
  assert.match(roles,/schoolTeacher:Boolean/);
  assert.match(roles,/roles\.map\(item=>item\.title\)\.join\(" · "\)/);
  assert.match(roles,/av-settings-role-chip/);
  assert.match(css,/\.av-settings-shell\{/);
  assert.match(css,/@media\(max-width:900px\)/);
});

test("non-teaching staff do not initialize teaching-only settings",()=>{
  const core=read("js/settings/settings-core.js");
  const roles=read("js/settings/role-settings.mjs");
  assert.match(core,/requested : "account"/);
  assert.match(core,/window\.initializeTeachingSettings/);
  assert.match(roles,/const canTeach=teachingAuthority\(context\)/);
  assert.match(roles,/node\.hidden=!canTeach/);
  assert.match(roles,/window\.initializeTeachingSettings\?\.\(\)/);
  assert.match(roles,/if\(role==="student"\)/);
});

test("activity privacy is integrated into personal settings instead of adding a third settings column",()=>{
  const prefs=read("js/settings/account-preferences.mjs");
  const activity=read("js/help/activity-preferences.mjs");
  assert.match(prefs,/data-activity-preferences/);
  assert.match(prefs,/Data collection & privacy/);
  assert.match(prefs,/mountCollectionPreferences/);
  assert.match(activity,/!document\.querySelector\("\[data-account-preferences\]"\)/);
  assert.match(activity,/event\.target\.closest\?\.\("\[data-activity-preferences\]"\)/);
  assert.match(activity,/school-student-/);
});

test("notification choices follow the active role instead of showing teacher alerts to every staff role",()=>{
  const prefs=read("js/settings/account-preferences.mjs");
  assert.match(prefs,/if\(settingsRole\.canTeach\)/);
  assert.match(prefs,/return \[\["issue","Reports & replies"\],\["release","Website updates"\]\]/);
  assert.match(prefs,/adminerva:settings-role-context/);
});

test("legacy student and guest settings retain the same visual language",()=>{
  const student=read("student-settings.html");
  const guest=read("guest-settings.html");
  assert.match(student,/data-settings-surface="student"/);
  assert.match(student,/av-settings-page/);
  assert.match(student,/data-account-preferences="student"/);
  assert.match(guest,/data-settings-surface="guest"/);
  assert.match(guest,/av-settings-savebar/);
});

test("student password linking distinguishes pending verification and never relinks automatically",()=>{
 const html=read("school-student-settings.html"),source=read("js/student/school-student-settings.mjs");
 for(const id of ["studentEmailVerification","studentSendVerification","studentCheckVerification"])assert.match(html,new RegExp('id="'+id+'"'));
 assert.match(source,/await sendEmailVerification\(user\);assertCurrent\(\)/);
 assert.match(source,/await getIdToken\(user,true\);assertCurrent\(\)/);
 assert.match(source,/Password linked to your existing account\. Email verification is still required/);
 assert.match(source,/Email\/password is listed on this account, but the final refresh could not be confirmed/);
 assert.equal((source.match(/await linkWithCredential\(/g)||[]).length,1);
 assert.match(source,/verified\.user\.uid!==uid/);
 assert.match(source,/profileUid!==uid/);
 assert.match(source,/picker\.scope\.assertLease\(lease\)/);
});

test("login keeps unverified identity on recovery screen without granting school access",()=>{
 const html=read("login.html"),source=read("js/core/login.js");
 for(const id of ["loginVerificationPanel","loginSendVerification","loginCheckVerification","loginVerificationStatus"])assert.match(html,new RegExp('id="'+id+'"'));
 const gate=source.slice(source.indexOf("if(!result.user.emailVerified)"),source.indexOf("// 2. VERIFY IDENTITY"));
 assert.match(gate,/showError\("Email verification required"/);
 assert.match(gate,/return;/);
 assert.doesNotMatch(gate,/await signOutWithPushCleanup|resolveAccountAccess\(/);
 assert.match(source,/await sendEmailVerification\(user\);assertCurrent\(\)/);
 assert.match(source,/await getIdToken\(user,true\);assertCurrent\(\)/);
 assert.match(source,/loginContinueBtn"\)\.hidden=Boolean\(user&&!user.emailVerified\)/);
 const resume=source.slice(source.indexOf("async function continueWorkspace"),source.indexOf("// UI STATE MANAGERS"));
 assert.ok(resume.indexOf("if(!user.emailVerified")<resume.indexOf("resolveAccountAccess(user)"));
});

test("linked student password management keeps UID and school scope, supports recovery and reauthentication",()=>{
 const html=read("school-student-settings.html"),source=read("js/student/school-student-settings.mjs");
 for(const id of ["studentPasswordManagement","studentResetLinkedPassword","studentRefreshAccount","studentCurrentPassword"])assert.match(html,new RegExp('id="'+id+'"'));
 assert.match(source,/await sendPasswordResetEmail\(auth,email\);check\(\)/);
 assert.match(source,/await updatePassword\(user,password\);check\(\)/);
 assert.match(source,/proof\.user\.uid!==uid/);
 assert.match(source,/fresh\.personId!==personId\|\|fresh\.schoolId!==lease\.schoolId/);
 assert.match(source,/reauthenticateWithCredential/);
 assert.doesNotMatch(source,/unlink\(|deleteUser\(|createUserWithEmailAndPassword\(/);
});

test("existing settings shows account-bound native information and ignores retired device action feedback",()=>{
 const prefs=read("js/settings/account-preferences.mjs"),css=read("css/adminerva-ui.css");
 assert.ok(prefs.includes("describeMobileSettings(window.adminervaClient,owner)"));
 assert.ok(prefs.includes("panel.hidden=!info"));
 assert.ok(prefs.includes('data-mobile-app-info hidden'));
 assert.ok(prefs.includes('if(current())pushStatus.textContent="Test ping sent'));
 assert.ok(prefs.includes('if(current())pushStatus.textContent="Disabled on this device."'));
 assert.ok(prefs.includes("version===authVersion&&owner===uid&&auth.currentUser?.uid===uid"));
 assert.ok(css.includes("env(safe-area-inset-bottom,0px)"));
 assert.ok(css.includes(".av-mobile-device-details"));
});

test("account preference feedback distinguishes pending, confirmed, partial and newer unsaved changes",()=>{
 const prefs=read("js/settings/account-preferences.mjs"),css=read("css/adminerva-ui.css");
 assert.match(prefs,/aria-live="polite" aria-atomic="true" class="av-settings-status"/);
 assert.ok(prefs.includes('showPreferenceStatus("saving","Saving local and account preferences…")'));
 assert.ok(prefs.includes('if(!current())return;'));
 assert.ok(prefs.indexOf('await savePushPreferences(values,uid)')<prefs.indexOf('showPreferenceStatus("saved","Preferences saved.")'));
 assert.ok(prefs.includes('if(preferenceRevision!==revision)showPreferenceStatus("attention"'));
 assert.ok(prefs.includes('localSaved?"attention":"error"'));
 assert.ok(prefs.includes('preferenceSubmit.disabled=!owner||savingPreferences'));
 assert.ok(prefs.includes('submit.removeAttribute("aria-busy")'));
 for(const state of ["saving","saved","attention","error"])assert.ok(css.includes('[data-av-state="'+state+'"]'));
});

test("account preferences keep pending and completed feedback bound to the captured save",async()=>{
 const source=read("js/settings/account-preferences.mjs");
 const start=source.indexOf('preferenceForm.addEventListener("submit",async event=>{');
 const end=source.indexOf('  root.querySelector("[data-clear-interface]")',start);
 assert.ok(start>=0&&end>start);
 const handler=source.slice(start,end);
 const exercise=new Function("mode", `return (async()=>{
   let owner="u",authVersion=1,preferenceRevision=0,savingPreferences=false,muted=new Set(),callback;
   const attrs=new Map(),states=[],preferenceSubmit={disabled:false,textContent:"Save preferences",setAttribute:(k,v)=>attrs.set(k,v),removeAttribute:k=>attrs.delete(k)};
   const auth={currentUser:{uid:"u"}},preferenceForm={addEventListener:(name,fn)=>callback=fn};
   const options={querySelectorAll:()=>[]},pushOptions=[],pushMaster={checked:true};
   const root={querySelector:()=>({checked:true,value:"comfortable"})};
   const localStorage={setItem(){if(mode==="localFailure")throw Error("storage")}},window={},document={documentElement:{dataset:{}},dispatchEvent(){}},CustomEvent=class{},Notification=undefined;
   let resolve,reject;
   const savePushPreferences=()=>new Promise((yes,no)=>{resolve=yes;reject=no});
   const showPreferenceStatus=(state,message)=>states.push({state,message});
   ${handler}
   const pending=callback({preventDefault(){}});
   if(mode!=="localFailure"){
     if(states.at(-1).state!=="saving"||!preferenceSubmit.disabled||attrs.get("aria-busy")!=="true")throw Error("pending");
     if(mode==="edit")preferenceRevision++;
     if(mode==="switch"){owner="other";auth.currentUser.uid="other";authVersion++;}
     if(mode==="failure")reject(Error("network"));else resolve();
   }
   await pending;
   if(preferenceSubmit.disabled||attrs.has("aria-busy")||preferenceSubmit.textContent!=="Save preferences")throw Error("final cleanup");
   return {states};
 })()`);
 for(const [mode,state] of [["success","saved"],["edit","attention"],["failure","attention"],["localFailure","error"],["switch","saving"]]){
   const {states}=await exercise(mode);
   assert.equal(states.at(-1).state,state,mode);
   if(mode==="switch")assert.equal(states.length,1,"retired account must not receive final feedback");
   if(mode==="edit")assert.match(states.at(-1).message,/New changes still need saving/);
   if(mode==="failure")assert.match(states.at(-1).message,/cloud push settings not saved/);
 }
});
