import {officerSections} from "../js/student/class-tv-officer.mjs";
import {noticeActions,publicationWindow} from "../js/class-tv/notice-manager.mjs";
import {appointmentOptions} from "../js/teacher/advisory-class-tv.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {buildNavigationIA,contextualGroupLimit,schoolScopedRoute} from "../js/core/navigation-ia.mjs";
import {actualSchoolChoices,chooseSchool,schoolHome,scopeMultiSchoolAccess} from "../js/core/school-navigation-context.mjs";

function nav(path,search="",hash="",ctx={hasSchoolTeacher:true}){
 globalThis.location={pathname:"/"+path,search,hash};
 globalThis.sessionStorage={getItem:()=>null};
 return buildNavigationIA(ctx);
}
const teacher={hasSchoolTeacher:true},adviser={...teacher,hasAdvisory:true},student={isStudent:true,hasSchoolStudent:true};
const teaching=ia=>ia.workspaceSections.find(s=>s.id==="teaching")?.items.map(w=>w.id);
test("teacher navigation reserves Department but verifies Advisory independently",()=>{
 assert.deepEqual(teaching(nav("teacher-home.html")),["department","classroom","preparation"]);
 assert.deepEqual(teaching(nav("teacher-home.html","","",adviser)),["department","classroom","advisory","preparation"]);
 assert.equal(nav("teacher-advisory.html","","#attendance",adviser).currentPage,"Attendance");
 assert.equal(nav("teacher-advisory.html","","#class-tv",adviser).currentPage,"Class TV");
 assert.ok(!nav("teacher-advisory.html","","#class-tv",teacher).workspaces.some(w=>w.id==="advisory"));
 assert.ok(!nav("teacher-advisory.html").workspaces.some(w=>w.id==="advisory"));
 assert.ok(nav("future-workspace.html","?workspace=department").groups.every(g=>g.items.every(i=>i[3].future)));
});
test("Class Progress and assessment navigation retain the class and view context",()=>{
 assert.equal(nav("teacher-analytics.html","","#practice").currentPage,"Practice Progress");
 assert.equal(nav("teacher-analytics.html","?workspace=analytics").currentPage,"Class Progress");
 assert.equal(nav("teacher-classroom.html","?offeringId=abc").groups.flatMap(g=>g.items).find(i=>i[0]==="class-record")[2],"class-record.html?offering=abc");
 assert.equal(nav("class-record.html","?offering=abc").groups.flatMap(g=>g.items).find(i=>i[0]==="assessment-review")[2],"school-gradebook.html?view=review&offeringId=abc");
 assert.equal(nav("school-gradebook.html","?view=results&offeringId=abc").currentPage,"Assessment Results");
});
test("students get their own task and progress workspaces without staff tools",()=>{
 assert.equal(nav("student-classroom.html","","",student).currentPage,"My Classes");
 assert.equal(nav("student-subject.html","?offeringId=abc","",student).currentPage,"Class Stream");
 assert.equal(nav("school-student-grades.html","?offeringId=abc","",student).currentArea,"My Progress");
 assert.equal(nav("school-student-projects.html","","",student).currentArea,"Studio & Labs");
 assert.equal(nav("school-student-assessments.html","","",student).currentPage,"Assignments");
 assert.equal(nav("student-settings.html","","",student).currentPage,"Settings & Profile");
 assert.equal(nav("wiki.html","","#privacy",student).currentPage,"Terms, Conditions & Policy");
 assert.ok(!nav("student-home.html","","",student).workspaces.some(w=>["department","advisory"].includes(w.id)));
 const legacy={isStudent:true,hasSchoolStudent:false};
 assert.ok(!nav("student-home.html","","",legacy).workspaces.some(w=>w.id==="student-progress"));
 assert.equal(nav("student-dashboard.html","","",legacy).currentPage,"My Projects");
});
test("administrative roles remain distinct from teaching",()=>{
 assert.ok(!nav("school-admin.html","","",{isSchoolAdmin:true}).workspaces.some(w=>w.id==="classroom"));
 assert.ok(nav("school-admin.html","","",{isSchoolAdmin:true,hasSchoolTeacher:true}).workspaces.some(w=>w.id==="classroom"));
 assert.deepEqual(nav("school-enrollment.html","","",{isRegistrar:true}).workspaces.map(w=>w.id),["home","registrar"]);
 assert.equal(nav("owner-schools.html","","",{isPlatformOwner:true}).currentArea,"Platform Administration");
});
const load=(path,requireFn)=>{const module={exports:{}};new Function("require","module","exports",readFileSync(path,"utf8"))(requireFn,module,module.exports);return module.exports;};
const tenant=load("functions/tenant-access.js",()=>{throw Error("Unexpected dependency");});
const academic=load("functions/school-academics.js",p=>p==="firebase-admin/firestore"?{FieldValue:{serverTimestamp:()=>"time"}}:p==="node:crypto"?{createHash:()=>({update:()=>({digest:()=>"key"})})}:p==="./tenant-access.js"?tenant:{writeSchoolNotification:()=>{}});
const assignment={schoolId:"school-a",yearId:"year-a",teacherUid:"teacher1",sectionId:"section-a",status:"active"};
async function capability({role="teacher",status="active",state="pilot",row=null,sectionStatus="active",yearStatus="active",sectionSchool="school-a",platform=false}={}){
 const prefix="schools/school-a/";
 const records=new Map(Object.entries({"platform_schools/school-a":{state},[prefix+"memberships/teacher1"]:{schoolId:"school-a",roles:[role],status},[prefix+"sections/section-a"]:{schoolId:sectionSchool,status:sectionStatus},[prefix+"academic_years/year-a"]:{schoolId:"school-a",status:yearStatus}}));
 if(platform)records.set("platform_admins/teacher1",{status:"active",role:"platform_admin"});
 if(row)records.set(prefix+"section_advisers/a",row);
 const snap=path=>({id:path.split("/").pop(),exists:records.has(path),data:()=>records.get(path)});
 const db={doc:path=>({get:async()=>snap(path)}),collection:path=>({where:(field,op,value)=>({limit:n=>({get:async()=>{const docs=[...records.keys()].filter(k=>k.startsWith(path+"/")&&records.get(k)[field]===value).slice(0,n).map(snap);return{docs,size:docs.length};}})})})};
 return academic.createSchoolAcademicsService({db})({auth:{uid:"teacher1",token:{email_verified:true,email:"teacher@example.invalid"}},data:{schoolId:"school-a",action:"my_advisory_navigation"}});
}
test("Advisory capability returns only a boolean from actual active school appointments",async()=>{
 assert.deepEqual(await capability({row:assignment}),{schoolId:"school-a",hasAdvisory:true});
 for(const input of [{},{row:{...assignment,status:"ended"}},{row:{...assignment,teacherUid:"teacher2"}},{row:{...assignment,schoolId:"school-b"}},{row:assignment,sectionStatus:"archived"},{row:assignment,yearStatus:"archived"},{row:assignment,sectionSchool:"school-b"}]){
  assert.deepEqual(await capability(input),{schoolId:"school-a",hasAdvisory:false});
 }
 for(const input of [{role:"student"},{status:"inactive"},{state:"suspended"},{platform:true}]){
  await assert.rejects(capability({...input,row:assignment}),{code:"permission-denied"});
 }
});

test("GitHub settings remain accessible under Student Services, not a separate project workflow",()=>{
 const ia=nav("school-student-settings.html","","#connected-services",student);
 assert.equal(ia.currentPage,"Project & GitHub Settings");
 assert.equal(ia.currentArea,"Student Services");
 const link=ia.groups.flatMap(g=>g.items).find(i=>i[0]==="project-settings");
 assert.equal(link[2],"school-student-settings.html#connected-services");
 assert.ok(!nav("student-home.html","","",{isStudent:true}).workspaces.flatMap(w=>w.groups).flatMap(g=>g.items).some(i=>i[0]==="project-settings"));
});
test("current class workspace destination tracks the active class, without task or person identifiers",()=>{
 const first=nav("teacher-classroom.html","?offeringId=first&task=private-task");
 const second=nav("class-record.html","?offering=second&assessment=private-task");
 assert.equal(first.workspaceRoute,"teacher-classroom.html?offeringId=first");
 assert.equal(second.workspaceRoute,"teacher-classroom.html?offeringId=second");
 assert.equal(second.groups.flatMap(g=>g.items).find(i=>i[0]==="class-analytics")[2],"teacher-analytics.html?offeringId=second");
 assert.equal(nav("teacher-classroom.html","?offeringId=bad%2Fid").workspaceRoute,"teacher-classroom.html");
});
test("academic pages notify shared navigation of selection changes without intercepting history",()=>{
 const read=p=>readFileSync(p,"utf8");
 for(const p of ["js/assessment/classroom-stream.mjs","js/class-record/class-record.mjs","js/analytics/teacher-v4-analytics.mjs"]){
  assert.match(read(p),/dispatchEvent\(new Event\("adminerva:navigation-context-changed"\)\)/);
 }
 assert.match(read("js/core/adminerva-nav.js"),/window\.navigation\?\.addEventListener\("currententrychange",syncRoute\)/);
 assert.match(read("js/analytics/teacher-v4-analytics.mjs"),/view=results&offeringId=/);
});

test("normal school choice uses verified memberships, URL preference, then remembered school",()=>{
 const a={schoolId:"school-a",roles:["school_admin","teacher"],compatibilityMode:"v4_only"};
 const b={schoolId:"school-b",roles:["student"],compatibilityMode:"v4_only"};
 const c={schoolId:"school-c",roles:["registrar"],compatibilityMode:"legacy_allowed"};
 const override={schoolId:"school-z",roles:["school_admin"],platformOverride:true};
 const schools=[a,b,c,override];
 assert.deepEqual(actualSchoolChoices(schools),[a,b,c]);
 assert.equal(chooseSchool(schools,{requested:"school-b",remembered:"school-a"}),b);
 assert.equal(chooseSchool(schools,{requested:"school-z",remembered:"school-c"}),c);
 assert.equal(chooseSchool(schools,{}),a);
 assert.equal(chooseSchool([override]),null);
 assert.equal(schoolHome(a),"school-admin.html");
 assert.equal(schoolHome(b),"student-home.html");
 assert.equal(schoolHome(c),"school-enrollment.html");
 assert.equal(schoolHome({roles:["teacher"]}),"teacher-home.html");
});
test("school roles do not accumulate across memberships, while dual roles remain together",()=>{
 const a={schoolId:"school-a",roles:["school_admin","teacher"],compatibilityMode:"v4_only"};
 const b={schoolId:"school-b",roles:["student"],compatibilityMode:"v4_only"};
 const c={schoolId:"school-c",roles:["registrar"],compatibilityMode:"legacy_allowed"};
 const access={v4Schools:[a,b,c],role:"teacher",legacyRole:"teacher",schoolAdmin:true,schoolTeacher:true,schoolStudent:true,schoolRegistrar:true,teachers:[1],students:[1]};
 const studentAccess=scopeMultiSchoolAccess(access,b);
 assert.deepEqual([studentAccess.schoolAdmin,studentAccess.schoolTeacher,studentAccess.schoolStudent,studentAccess.schoolRegistrar,studentAccess.role,studentAccess.legacyRole],[false,false,true,false,null,null]);
 assert.deepEqual(studentAccess.teachers,[]);
 assert.deepEqual(studentAccess.students,[]);
 assert.equal(studentAccess.v4Cutover,true);
 const teacherAccess=scopeMultiSchoolAccess(access,a);
 assert.deepEqual([teacherAccess.schoolAdmin,teacherAccess.schoolTeacher,teacherAccess.schoolStudent,teacherAccess.schoolRegistrar],[true,true,false,false]);
 const registrarAccess=scopeMultiSchoolAccess(access,c);
 assert.deepEqual([registrarAccess.schoolAdmin,registrarAccess.schoolTeacher,registrarAccess.schoolStudent,registrarAccess.schoolRegistrar],[false,false,false,true]);
 assert.equal(registrarAccess.role,null);
 assert.equal(registrarAccess.v4Cutover,false);
 assert.equal(access.schoolAdmin,true);
 const platform={...access,platformAdmin:true},legacy={...access,legacyRole:"admin"},single={...access,v4Schools:[a]};
 assert.equal(scopeMultiSchoolAccess(platform,b),platform);
 assert.equal(scopeMultiSchoolAccess(legacy,b),legacy);
 assert.equal(scopeMultiSchoolAccess(single,a),single);
});
test("normal school navigation ignores old platform preview selection",()=>{
 globalThis.location={pathname:"/teacher-home.html",search:"",hash:""};
 globalThis.sessionStorage={getItem:()=>"student"};
 const ia=buildNavigationIA({hasSchoolTeacher:true});
 assert.equal(ia.studentView,false);
 assert.ok(ia.workspaces.some(w=>w.id==="preparation"));
 assert.ok(!ia.workspaces.some(w=>w.id==="student-progress"));
});


test("academic workspace markup retains unique IDs and controller hosts",()=>{
 for(const [page,controller] of [["teacher-classroom.html","js/assessment/classroom-stream.mjs"],["student-subject.html","js/student/classroom-subject.mjs"],["teacher-analytics.html","js/analytics/teacher-v4-analytics.mjs"]]){
  const html=readFileSync(new URL("../"+page,import.meta.url),"utf8");
  const source=readFileSync(new URL("../"+controller,import.meta.url),"utf8");
  const ids=[...html.matchAll(/\bid="([^"]+)"/g)].map(m=>m[1]);
  assert.equal(new Set(ids).size,ids.length,page+" duplicate IDs");
  for(const [,id] of source.matchAll(/\bel\(["']([^"']+)["']\)/g))assert.ok(ids.includes(id),page+" missing "+id);
 }
});


test("sign-in destinations respect the selected ordinary school membership",async()=>{
 const {sessionDestination,rememberedWorkspace,rememberWorkspace}=await import("../js/core/session-destination-v4-pilot.mjs");
 const store=new Map([["Adminerva_last_verified_school_u","school-b"],["Adminerva_last_workspace_u","school-gradebook.html?schoolId=school-a&task=old"]]);
 globalThis.sessionStorage={getItem:key=>store.get(key)||null,setItem:(key,value)=>store.set(key,value)};
 globalThis.location=new URL("https://adminerva.test/login.html");
 const access={v4Schools:[{schoolId:"school-a",roles:["teacher"],compatibilityMode:"v4_only"},{schoolId:"school-b",roles:["student"],compatibilityMode:"v4_only"}],role:"teacher",schoolTeacher:true,schoolStudent:true};
 assert.equal(rememberedWorkspace("u",access),"");
 assert.equal(sessionDestination(null,access,{uid:"u"}),"student-home.html?schoolId=school-b");
 assert.equal(sessionDestination("school-gradebook.html?task=old",access,{uid:"u"}),"student-home.html?schoolId=school-b");
 assert.equal(sessionDestination("school-gradebook.html?schoolId=school-a",access,{uid:"u"}),"school-gradebook.html?schoolId=school-a");
 assert.equal(sessionDestination("school-gradebook.html?schoolId=unknown&task=old",access,{uid:"u"}),"student-home.html?schoolId=school-b");
 assert.equal(sessionDestination("https://external.test/student-classroom.html",access,{uid:"u"}),"student-home.html?schoolId=school-b");
 globalThis.location=new URL("https://adminerva.test/student-classroom.html");
 rememberWorkspace("u","school-b");
 assert.equal(rememberedWorkspace("u",access),"student-classroom.html?schoolId=school-b");
});

test("adviser Class TV controls mount hidden and use the exact server-verified section",()=>{
 const read=path=>readFileSync(new URL("../"+path,import.meta.url),"utf8");
 const html=read("teacher-advisory.html"),controller=read("js/teacher/advisory.mjs");
 const panel=read("js/teacher/advisory-class-tv.mjs");
 assert.match(html,/id="advisoryClassTv" hidden/);
 assert.match(html,/id="class-tv"/);
 assert.match(controller,/availability:el\("advisoryClassTvAvailability"\)/);
 assert.match(panel,/catch\(unavailable\)/);
 assert.match(html,/<dialog id="advisoryClassTvDialog" aria-labelledby="advisoryClassTvTitle"/);
 assert.match(controller,/picker.scope.assertLease\(lease\)/);
 assert.match(panel,/result\?\.permissions\?\.adviser !== true/);
 assert.match(panel,/document.hidden\) clearPin\(\)/);
 assert.match(read("functions/index.js"),/diagnosticsService==="schoolClassTv"&&CLASS_TV_MUTATIONS.has\(action\)/);
});

test("TV appointment controls use reviewed revisions and do not reveal names of former learners",()=>{
 const result=appointmentOptions({
  candidates:[{personId:"active",name:"Current"},{personId:"ended",name:"Returning"},{personId:"new",name:"New"}],
  appointments:[
   {personId:"active",revision:2,appointmentId:"a",active:true,currentAdviser:true,onRoster:true},
   {personId:"ended",revision:3,appointmentId:"b",active:false,currentAdviser:true,onRoster:true},
   {personId:"gone",revision:5,appointmentId:"c",active:true,currentAdviser:false,onRoster:false}
  ]
 });
 assert.deepEqual(result.choices.map(row=>[row.name,row.revision]),[["Returning",3],["New",0]]);
 assert.deepEqual(result.active.map(row=>[row.appointmentId,row.label,row.previousAdviser]),
  [["a","Current",false],["c","Former or unlinked learner",true]]);
});

test("Class TV notice actions separate officer drafts, adviser moderation and admin read-only review",()=>{
 const draft={status:"draft",canEdit:true,canPublish:true,canWithdraw:true};
 const published={...draft,status:"published"};
 assert.deepEqual(noticeActions("officer",draft),{newDraft:true,edit:true,publish:false,withdraw:false});
 assert.deepEqual(noticeActions("adviser",{...draft,canEdit:false}),{newDraft:true,edit:false,publish:true,withdraw:false});
 assert.deepEqual(noticeActions("school_admin",published),{newDraft:false,edit:false,publish:false,withdraw:false});
 assert.equal(noticeActions("adviser",published).withdraw,true);
 assert.equal(publicationWindow("day"),86400000);
 assert.equal(publicationWindow("__proto__"),null);
});

test("the student Class TV entry accepts only verified section metadata from the current school",()=>{
 const section={schoolId:"mcs",sectionId:"a",yearId:"y",name:"Anselm",role:"injected"};
 assert.deepEqual(officerSections({sections:[section,{...section,schoolId:"other"}]},"mcs"),
  [{schoolId:"mcs",sectionId:"a",yearId:"y",name:"Anselm"}]);
 assert.deepEqual(officerSections({sections:[{...section,sectionId:"../x"}]},"mcs"),[]);
 const read=path=>readFileSync(new URL("../"+path,import.meta.url),"utf8");
 assert.match(read("student-classroom.html"),/id="classTvOfficer" hidden/);
 assert.match(read("js/student/classroom.mjs"),/callTv\(schoolId,"officer_sections"\)/);
});

test("school admins use a hidden Class TV panel with separate read-only notice and emergency-shutdown actions",()=>{
 const read=path=>readFileSync(new URL("../"+path,import.meta.url),"utf8");
 assert.match(read("school-admin.html"),/id="adminClassTv" hidden/);
 const dashboard=read("js/school-admin/dashboard.mjs");
 const oversight=read("js/school-admin/class-tv-oversight.mjs");
 assert.match(dashboard,/callClassTv\(schoolId,"admin_sections"\)/);
 assert.match(oversight,/call\(scope, "admin_notices"\)/);
 assert.match(oversight,/call\(scope, "admin_display_disable", \{expectedRevision: reviewed.revision\}\)/);
 assert.doesNotMatch(oversight,/rotate_pin|content_publish|officer_set/);
});


test("Home contains public resources for every role without granting school workspaces",()=>{
 const expected=["downloads.html","opportunities.html","pulse.html","patch-notes.html"];
 for(const ctx of [teacher,adviser,student,{isStudent:true},{isSchoolAdmin:true},{isRegistrar:true},{isPlatformOwner:true},{isSchoolAdmin:true,hasSchoolTeacher:true}]){
  const ia=nav("school-admin.html","","",ctx);
  const home=ia.workspaces[0];
  assert.equal(home.id,"home");
  assert.equal(ia.workspaceSections[0].items[0].id,"home");
  assert.deepEqual(home.groups.filter(g=>["Discover","Apps & Updates"].includes(g.name)).flatMap(g=>g.items).map(item=>item[2]).sort(),expected.map(route=>route+"?workspace=home").sort());
  assert.equal(ia.publicResources,undefined);
  for(const route of expected) assert.ok(readFileSync(route,"utf8").length>0);
 }
 const admin=nav("school-admin.html","","",{isSchoolAdmin:true});
 assert.ok(!admin.workspaces.some(w=>["classroom","advisory","preparation"].includes(w.id)));
 const dual=nav("school-admin.html","","",{isSchoolAdmin:true,hasSchoolTeacher:true,hasAdvisory:true});
 assert.ok(dual.workspaces.some(w=>w.id==="advisory"));
 const markup=readFileSync("js/core/adminerva-nav.js","utf8");
 assert.doesNotMatch(markup,/aria-label="Apps and public resources"|publicResourceMarkup/);
 assert.match(markup,/href="downloads\.html\?workspace=home" class="av-account-action/);
 const downloads=readFileSync("downloads.html","utf8");
 assert.match(downloads,/id="windows-title">Adminerva for Windows/);
 assert.match(downloads,/id="tv-windows-title">Adminerva TV for Windows/);
 assert.match(downloads,/Official Windows installer: <strong>Not available yet/);
 assert.match(downloads,/href="https:\/\/adminerva-tv-gateway-902176956124\.asia-southeast1\.run\.app\/"[^>]*>Launch Adminerva TV/);
});


test("Home reuses role landing pages without stealing ordinary operational routes",()=>{
 for(const [ctx,path,query] of [[teacher,"teacher-home.html",""],[student,"student-home.html",""],[{isSchoolAdmin:true},"school-admin.html","?workspace=home"],[{isRegistrar:true},"school-enrollment.html","?workspace=home"],[{isPlatformOwner:true},"owner-schools.html","?workspace=home"]]){
  const ia=nav(path,query,"",ctx);
  assert.equal(ia.homeRoute,path+query);
  assert.equal(ia.activeWorkspaceId,"home");
  assert.equal(ia.currentArea,"Home");
  assert.equal(ia.currentPage,"Overview");
  assert.deepEqual(ia.groups.map(g=>g.name),["Dashboard","Discover","Apps & Updates","My Day"]);
 }
 assert.equal(nav("school-admin.html","","",{isSchoolAdmin:true}).activeWorkspaceId,"school-admin");
 assert.equal(nav("school-enrollment.html","","",{isRegistrar:true}).activeWorkspaceId,"registrar");
 assert.equal(nav("owner-schools.html","","",{isPlatformOwner:true}).activeWorkspaceId,"platform-admin");
 assert.equal(nav("school-student-records.html","?workspace=home","",{isSchoolAdmin:true}).activeWorkspaceId,"school-admin");
});


test("explicit Home public resources have the same contextual navigation for all roles",()=>{
 const resources=[["downloads.html","Apps & Downloads"],["opportunities.html","Opportunity Hunter"],["pulse.html","Adminerva Pulse"],["patch-notes.html","What's New"]];
 for(const ctx of [teacher,student,{isSchoolAdmin:true},{isRegistrar:true},{isPlatformOwner:true}]){
  for(const [path,label] of resources){
   const ia=nav(path,"?workspace=home","",ctx);
   assert.equal(ia.activeWorkspaceId,"home");assert.equal(ia.currentPage,label);
   assert.equal(ia.currentRoute,path+"?workspace=home");
  }
 }
 assert.equal(nav("patch-notes.html","","",{isPlatformOwner:true}).activeWorkspaceId,"platform-admin");
 assert.equal(nav("people-access.html","?workspace=home","",{isSchoolAdmin:true}).activeWorkspaceId,"school-admin");
 const shell=readFileSync("js/core/public-shell.mjs","utf8");
 assert.match(shell,/homeResources\.has\(resourcePath\)&&new URLSearchParams\(location.search\)\.get\("workspace"\)==="home"/);
 assert.match(shell,/if\(mounting\|\|!verifiedNav\.dataset\.verifiedRole\)return/);
 assert.match(shell,/adminerva:role-ready/);
 assert.match(shell,/import\("\.\/auth-guard-v4-pilot\.js\?v=/);
 const guard=readFileSync("js/core/auth-guard-v4-pilot.js","utf8");
 assert.match(guard,/const publicHomeShell=.*downloads\|opportunities\|pulse\|patch-notes/);
 assert.match(guard,/if \(!isLoginPage&&!publicHomeShell\)/);
 assert.match(guard,/if\(!publicHomeShell&&!platformSchoolView&&!isReservedNavigationPage\)rememberWorkspace/);
 const navSource=readFileSync("js/core/adminerva-nav.js","utf8");
 assert.match(navSource,/root\.dataset\.publicHomeShell==="true"&&root\.dataset\.verifiedRole/);
 assert.match(navSource,/id="av-workspace-filter"/);
});


test("platform school view follows verified context, not stale browser preference",()=>{
 globalThis.location={pathname:"/owner-schools.html",search:"",hash:""};
 globalThis.sessionStorage={getItem:()=>"student"};
 assert.equal(buildNavigationIA({isPlatformOwner:true,verifiedRole:"platformowner"}).systemDefault,true);
 globalThis.location={pathname:"/student-home.html",search:"",hash:""};
 const preview=buildNavigationIA({isPlatformOwner:true,isStudent:true,verifiedRole:"student",platformTestMode:true,platformViewSchool:"verified-school"});
 assert.equal(preview.systemDefault,false);assert.equal(preview.studentView,true);assert.equal(preview.activeWorkspaceId,"home");
});
test("contextual overflow reserves More only when required",()=>{
 assert.equal(contextualGroupLimit([100,100,100],308,60,4),3);
 assert.equal(contextualGroupLimit([100,100,100],307,60,4),2);
 assert.equal(contextualGroupLimit([100,100,100],200,60,4),1);
 assert.equal(contextualGroupLimit([100,100],80,60,4),0);
 assert.equal(contextualGroupLimit([],0,60,4),0);
});


test("navigation preserves verified school on known private routes without forwarding private parameters",()=>{
 assert.equal(schoolScopedRoute("school-gradebook.html?view=review#results","school-a"),"school-gradebook.html?view=review&schoolId=school-a#results");
 assert.equal(schoolScopedRoute("school-gradebook.html?schoolId=other&view=review","school-a"),"school-gradebook.html?schoolId=school-a&view=review");
 for(const route of ["downloads.html?workspace=home","pulse.html?workspace=home","https://external.test/school-admin.html","login.html","wiki.html#privacy"])assert.equal(schoolScopedRoute(route,"school-a"),route);
 assert.equal(schoolScopedRoute("school-admin.html","../bad"),"school-admin.html");
 const ia=nav("school-gradebook.html","?view=review&schoolId=unverified","",{...teacher,verifiedSchoolId:"school-a"});
 assert.equal(ia.activeWorkspaceId,"classroom");
 assert.equal(ia.currentRoute,"school-gradebook.html?view=review&schoolId=school-a");
 assert.equal(ia.homeRoute,"teacher-home.html?schoolId=school-a");
 assert.equal(ia.breadcrumbs[0].route,ia.workspaceRoute);
 assert.equal(ia.breadcrumbs.at(-1).label,ia.currentPage);
 const home=nav("downloads.html","?workspace=home","",{...student,verifiedSchoolId:"school-a"});
 assert.equal(home.currentRoute,"downloads.html?workspace=home");
 assert.equal(home.homeRoute,"student-home.html?schoolId=school-a");
 const system=nav("owner-schools.html","","",{isPlatformOwner:true,verifiedSchoolId:"school-a"});
 assert.equal(system.homeRoute,"owner-schools.html?workspace=home");
});

test("Home Resume does not read another school or an unscoped legacy key in multi-school context",async()=>{
 const {homeResumeCandidate}=await import("../js/core/session-destination-v4-pilot.mjs");
 const values=new Map([["Adminerva_last_workspace_u","teacher-classroom.html?schoolId=school-a"],["Adminerva_last_workspace_u_school-b","student-classroom.html?schoolId=school-b"]]);
 globalThis.location={href:"https://example.test/student-home.html"};
 globalThis.sessionStorage={getItem:key=>values.get(key)||null};
 const scope={storageSchoolId:"school-b",verifiedSchoolId:"school-b"};
 assert.equal(homeResumeCandidate("u",scope),"student-classroom.html?schoolId=school-b");
 values.set("Adminerva_last_workspace_u_school-b","student-classroom.html?schoolId=school-a");
 assert.equal(homeResumeCandidate("u",scope),"");
 values.delete("Adminerva_last_workspace_u_school-b");
 assert.equal(homeResumeCandidate("u",scope),"");
 assert.equal(homeResumeCandidate("u",{verifiedSchoolId:"school-b"}),"");
});


test("workspace categories distinguish commerce, personnel and institutional services without granting departmental access",()=>{
 const admin=nav("school-admin.html","","",{isSchoolAdmin:true});
 const ids=id=>admin.workspaces.find(w=>w.id===id).groups.flatMap(g=>g.items.map(i=>i[0]));
 assert.equal(admin.workspaces.find(w=>w.id==="department"),undefined);
 assert.ok(ids("finance").includes("cafeteria"));assert.ok(ids("finance").includes("school-store"));
 assert.ok(!ids("operations").includes("cafeteria"));
 assert.ok(ids("hr").includes("compensation"));assert.ok(!ids("finance").includes("compensation"));
 assert.deepEqual(admin.workspaceSections.find(s=>s.id==="business").items.map(w=>w.id),["finance","hr"]);
 assert.deepEqual(admin.workspaceSections.find(s=>s.id==="institutional").items.map(w=>w.id),["communications","documents-compliance"]);
 for(const ctx of [teacher,student,{isRegistrar:true}]){
  assert.ok(!nav("teacher-home.html","","",ctx).workspaces.some(w=>["finance","hr","health-services","operations"].includes(w.id)));
 }
 for(const id of ["finance","hr","health-services","operations","communications","documents-compliance"]){
  assert.ok(admin.workspaces.find(w=>w.id===id).groups.every(g=>g.items.every(i=>i[3].future)));
 }
});


test("opt-in navigation preview reveals planned pages within the same verified role model",()=>{
 const cases=[
  ["student",{...student},"student-home.html"],
  ["teacher",teacher,"teacher-home.html"],
  ["teacher",adviser,"teacher-home.html"],
  ["registrar",{isRegistrar:true},"school-enrollment.html"],
  ["schooladmin",{isSchoolAdmin:true},"school-admin.html"],
  ["platformowner",{isPlatformOwner:true},"owner-schools.html"]
 ];
 let checked=0;
 for(const [role,context,path] of cases){
  const ctx={...context,verifiedRole:role},mode={...ctx,navigationPreview:true};
  const normal=nav(path,"","",ctx),preview=nav(path,"","",mode);
  assert.deepEqual(preview.workspaces.map(w=>w.id),normal.workspaces.map(w=>w.id));
  assert.equal(nav(path,"","",{...context,navigationPreview:true}).navigationPreview,false);
  for(const workspace of normal.workspaces)for(const group of workspace.groups)for(const item of group.items)if(item[3].future)assert.equal(item[2],null);
  for(const workspace of preview.workspaces){
   const ids=new Set();
   for(const group of workspace.groups)for(const item of group.items){
    assert.ok(!ids.has(item[0]),workspace.id+" duplicate feature "+item[0]);ids.add(item[0]);
    if(!item[3].future)continue;
    assert.equal(item[3].preview,true);
    assert.equal(item[2],"future-workspace.html?workspace="+encodeURIComponent(workspace.id)+"&feature="+encodeURIComponent(item[0]));
    const query=item[2].slice(item[2].indexOf("?"));
    const detail=nav("future-workspace.html",query,"",mode);
    assert.equal(detail.previewWorkspace.id,workspace.id);
    assert.equal(detail.previewFeature[0],item[0]);assert.equal(detail.currentPage,item[1]);
    assert.equal(nav("future-workspace.html",query,"",ctx).previewFeature,null);
    checked++;
   }
  }
 }
 assert.ok(checked>=200);
 const studentPreview={...student,verifiedRole:"student",navigationPreview:true};
 assert.equal(nav("future-workspace.html","?workspace=finance&feature=cashier","",studentPreview).previewWorkspace,null);
 assert.equal(nav("future-workspace.html","?workspace=classroom&feature=unknown","",studentPreview).previewWorkspace,null);
 assert.equal(nav("future-workspace.html","?workspace=classroom&feature=assignments","",studentPreview).previewFeature,null);
 const page=readFileSync("future-workspace.html","utf8");
 assert.match(page,/id="fw-content"/);
 assert.doesNotMatch(page,/<form\b|<input\b|httpsCallable|fetch\(/);
 const shell=readFileSync("js/core/adminerva-nav.js","utf8");
 assert.match(shell,/button\.disabled=true;button\.textContent=label/);
 assert.match(shell,/verifiedAccountUid/);
 const guard=readFileSync("js/core/auth-guard-v4-pilot.js","utf8");
 assert.match(guard,/const isReservedNavigationPage=currentPath\.endsWith\("\/future-workspace\.html"\)/);
});


test("shared command finder indexes only current role destinations and labels preview entries",async()=>{
 const {commandCatalog,searchCommands,shortcutWorkspaces}=await import("../js/core/navigation-command.mjs");
 const studentContext={...student,verifiedRole:"student"};
 const ordinary=nav("student-home.html","","",studentContext);
 const entries=commandCatalog(ordinary);
 assert.ok(entries.length);
 assert.ok(!entries.some(i=>i.preview||/finance|school-admin|owner-schools/.test(i.route)));
 assert.equal(new Set(entries.map(i=>i.route)).size,entries.length);
 assert.ok(searchCommands(entries,"assignments").some(i=>i.route.startsWith("student-assessments.html")));
 const expanded=nav("student-home.html","","",{...studentContext,navigationPreview:true});
 const preview=commandCatalog(expanded);
 assert.ok(preview.some(i=>i.preview&&i.title==="My Fees & Balance"));
 assert.ok(!preview.some(i=>i.route.includes("workspace=finance")));
 assert.ok(searchCommands(preview,"fees balance").some(i=>i.preview&&i.title==="My Fees & Balance"));
 const admin=nav("school-admin.html","","",{isSchoolAdmin:true,verifiedRole:"schooladmin",navigationPreview:true});
 assert.ok(commandCatalog(admin).some(i=>i.preview&&i.title==="Payment Reconciliation"));
 assert.ok(!shortcutWorkspaces(admin).some(w=>w.id==="finance"||w.route.startsWith("future-workspace.html")));
 const shell=readFileSync("js/core/adminerva-nav.js","utf8");
 assert.match(shell,/data-navigation-command/);assert.match(shell,/updateNavigationFinder\(root,ia\)/);
 const home=readFileSync("js/core/home-experience.mjs","utf8");
 assert.match(home,/protectedShell&&protectedShell\.dataset\.publicHomeShell/);
});

test("workspace shortcuts use account school role and platform context keys, never saved record routes",async()=>{
 const {navigationPreferenceKey,normalizeShortcuts,recordWorkspace,shortcutWorkspaces}=await import("../js/core/navigation-command.mjs");
 const identity={verifiedAccountUid:"account",verifiedSchoolId:"school-a",verifiedRole:"teacher"};
 assert.ok(navigationPreferenceKey(identity));
 for(const delta of [{verifiedAccountUid:"other"},{verifiedSchoolId:"school-b"},{verifiedRole:"student"},{platformTestMode:"true"},{platformAssistMode:"true"}])assert.notEqual(navigationPreferenceKey(identity),navigationPreferenceKey({...identity,...delta}));
 assert.equal(navigationPreferenceKey({verifiedRole:"teacher"}),"");
 const workspaces=shortcutWorkspaces(nav("teacher-home.html","","",{...teacher,verifiedRole:"teacher"}));
 const first=normalizeShortcuts({favorites:["classroom","finance","classroom","teacher-classroom.html?personId=private"],recent:["preparation","advisory","home"]},workspaces);
 assert.deepEqual(first,{favorites:["classroom"],recent:["preparation"]});
 assert.deepEqual(recordWorkspace(first,workspaces,"classroom").recent,["classroom","preparation"]);
 assert.deepEqual(recordWorkspace(first,workspaces,"finance"),first);
 const result=recordWorkspace(first,workspaces,"preparation");assert.deepEqual(result.recent,["preparation"]);
});


test("Registrar deep links select existing views, with the most specific request filter winning",()=>{
 for(const ctx of [{isRegistrar:true},{isSchoolAdmin:true}]){
  for(const [path,query,id] of [
   ["school-enrollment.html","?view=applications","admissions"],
   ["school-enrollment.html","?view=registrations","registrations"],
   ["school-enrollment.html","?view=progression","promotion"],
   ["school-enrollment.html","?view=reports","registrar-reports"],
   ["school-student-records.html","?view=requests","registrar-requests"],
   ["school-student-records.html","?view=requests&status=ready","records-release"],
   ["school-student-records.html","?view=requests&status=released","registrar-requests"],
   ["school-student-records.html","?personId=unverified-name&fileView=guardians","student-records"]
  ]){
   const model=nav(path,query,"",{...ctx,verifiedSchoolId:"school-a"});
   assert.equal(model.currentItem[0],id);
   assert.equal(model.activeWorkspaceId,ctx.isRegistrar?"registrar":"school-admin");
   assert.ok(model.currentRoute.includes("schoolId=school-a"));
   assert.ok(!JSON.stringify(model.breadcrumbs).includes("unverified-name"));
   assert.ok(!model.currentRoute.includes("personId"));
  }
 }
 for(const [view,id] of [["register","new-enrollment"],["activation","roster-activation"]]){
  assert.equal(nav("school-enrollment.html","?view="+view,"",{isRegistrar:true}).currentItem[0],id);
 }
 assert.equal(nav("school-enrollment.html","?view=not-a-view","",{isRegistrar:true}).currentItem[0],"enrollment");
 assert.equal(nav("school-student-records.html","?view=requests&status=ready","",student).activeWorkspaceId,null);
 const enrollment=readFileSync("js/school-admin/enrollment.mjs","utf8");
 assert.match(enrollment,/Object\.hasOwn\(enrollmentViews,view\)/);
 assert.match(enrollment,/requestedSchoolId===current\.schoolId/);
 assert.match(enrollment,/showEnrollmentView\(activeEnrollmentView\)/);
 const records=readFileSync("js/school-admin/student-records.mjs","utf8");
 assert.match(records,/queueStatuses\.includes\(value\)\?value:"open"/);
 assert.match(records,/data\.person\?\.personId!==personId/);
 assert.match(records,/openStudent\(personId,\{initialView\}\)/);
 const shell=readFileSync("js/core/adminerva-nav.js","utf8");
 assert.match(shell,/recordContext\.uid===root\.dataset\.verifiedAccountUid/);
 assert.match(shell,/recordContext\.schoolId===root\.dataset\.verifiedSchoolId/);
 assert.match(shell,/recordContext\.personId===recordQuery\.get\("personId"\)/);
 assert.match(shell,/recordQuery\.get\("view"\)!=="requests"/);
});


test("Home Action Center opens role-specific operational queues, not planned or unauthorized destinations",async()=>{
 const {homeActionLinks}=await import("../js/core/home-action-center.mjs");
 const cases=[
 [student,"student-home.html","","Assignments"],
 [teacher,"teacher-home.html","","Review & Grade"],
 [adviser,"teacher-home.html","","Advisory Attendance"],
 [{isRegistrar:true},"school-enrollment.html","?workspace=home","Ready for Release"],
 [{isSchoolAdmin:true},"school-admin.html","?workspace=home","School Operations"],
 [{isPlatformOwner:true},"owner-schools.html","?workspace=home","Operations Center"]
 ];
 for(const [context,path,query,expected] of cases){
  const model=nav(path,query,"#action-center",{...context,verifiedSchoolId:"school-a"});
  assert.equal(model.activeWorkspaceId,"home");assert.equal(model.currentPage,"Action Center");
  assert.ok(model.currentRoute.endsWith("#action-center"));
  const links=homeActionLinks(model);
  assert.ok(links.some(i=>i.title===expected));
  assert.ok(links.every(i=>!i.route.includes("future-workspace.html")));
  assert.ok(links.every(i=>model.workspaces.flatMap(w=>w.groups).flatMap(g=>g.items).some(item=>item[2]===i.route&&!item[3].future)));
  if(context.isStudent)assert.ok(!links.some(i=>/school-admin|school-enrollment|school-gradebook/.test(i.route)));
 }
 assert.ok(!homeActionLinks(nav("teacher-home.html","","",teacher)).some(i=>i.title==="Advisory Attendance"));
 assert.ok(!homeActionLinks(nav("school-admin.html","?workspace=home","",{isSchoolAdmin:true})).some(i=>i.title==="Review & Grade"));
});

test("Home notice summary excludes other schools, unscoped, read, muted and non-action notices",async()=>{
 const {summarizeSchoolActionNotices}=await import("../js/core/home-action-center.mjs");
 const items=[
 {id:"one",schoolId:"school-a",type:"assessment"},
 {id:"other",schoolId:"school-b",type:"assessment"},
 {id:"read",schoolId:"school-a",type:"submission",readAt:true},
 {id:"local",schoolId:"school-a",type:"grade"},
 {id:"muted",schoolId:"school-a",type:"grading"},
 {id:"release",schoolId:"school-a",type:"release"},
 {id:"legacy",type:"assessment"},
 {id:"history",schoolId:"school-a",type:"assessment",history:true}
 ];
 assert.deepEqual(summarizeSchoolActionNotices(items,{schoolId:"school-a",readKeys:new Set(["saved:local"]),muted:new Set(["grading"])}),{assessment:1,submission:0,grade:0,grading:0});
 assert.deepEqual(summarizeSchoolActionNotices(items,{}),{assessment:0,submission:0,grade:0,grading:0});
 const bell=readFileSync("js/core/notifications.mjs","utf8");
 assert.match(bell,/nav\.dataset\.verifiedSchoolId!==schoolId/);
 assert.match(bell,/auth\.currentUser\?\.uid!==uid/);
 assert.match(bell,/actionFeedCached/);
 assert.match(bell,/state\.notifications\.filter\(n=>n\.schoolId===schoolId/);
 const home=readFileSync("js/core/home-action-center.mjs","utf8");
 assert.doesNotMatch(home,/onSnapshot|httpsCallable|fetch\(/);
 assert.match(home,/Unread notices are not outstanding-task counts/);
});


test("Action Center reuses existing queue panels only in their verified account, school and role",async()=>{
 const {actionSourceMatches}=await import("../js/core/home-action-center.mjs");
 const scope={uid:"staff-a",schoolId:"school-a",role:"registrar"};
 const source={homeActionSourceUid:"staff-a",homeActionSourceSchool:"school-a",homeActionSourceRole:"registrar"};
 assert.equal(actionSourceMatches(source,scope),true);
 for(const altered of [
  {...scope,uid:"staff-b"},{...scope,schoolId:"school-b"},{...scope,role:"teacher"},
  {...scope,schoolId:""},{...scope,uid:""},null
 ])assert.equal(actionSourceMatches(source,altered),false);
 assert.equal(actionSourceMatches({},scope),false);
 assert.equal(actionSourceMatches({...source,homeActionSourceSchool:""},{...scope,schoolId:""}),true);
 const home=readFileSync("js/core/home-action-center.mjs","utf8");
 assert.match(home,/source\.before\(marker\);adopted\.set\(source,marker\);slot\.append\(source\)/);
 assert.match(home,/marker\.replaceWith\(node\)/);
 assert.doesNotMatch(home,/cloneNode|onSnapshot|httpsCallable|fetch\(/);
 for(const [html,controller,ids] of [
  ["school-enrollment.html","js/school-admin/enrollment.mjs",["en-action-queues"]],
  ["school-admin.html","js/school-admin/dashboard.mjs",["adminSourceFailures","adminNextAction","admin-action-queues"]]
 ]){
  const markup=readFileSync(html,"utf8"),code=readFileSync(controller,"utf8");
  for(const id of ids)assert.match(markup,new RegExp('id="'+id+'" data-home-action-source'));
  assert.match(code,/panel\.dataset\.homeActionSourceUid=context\.uid/);
  assert.match(code,/panel\.dataset\.homeActionSourceSchool=context\.schoolId/);
  assert.match(code,/delete panel\.dataset\.homeActionSourceSchool/);
 }
 const pulse=readFileSync("js/core/home-pulse.mjs","utf8");
 assert.match(pulse,/nav\.dataset\.verifiedAccountUid!==uid/);
 assert.match(pulse,/verifiedContext\(\)\?\.key===context\.key/);
 assert.match(pulse,/const preferred=context\.schoolId\|\|null/);
 assert.match(pulse,/includeChoiceQuestions:false/);
 assert.match(pulse,/Currently open, including any already submitted/);
 assert.match(pulse,/if\(readyContext&&verifiedContext\(\)\?\.key!==readyContext\)invalidate\(\)/);
});
