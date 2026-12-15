import {sourceImageDimensions} from "../js/school-admin/display-media-manager.mjs";
import {officerSections} from "../js/student/class-tv-officer.mjs";
import {scopedTvSections,tvReleaseObservation} from "../js/class-tv/scope.mjs";
import {leaseFreshness} from "../js/school-admin/class-tv-oversight.mjs";
import {noticeActions,publicationWindow,scheduledNoticeWindow} from "../js/class-tv/notice-manager.mjs";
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
 assert.deepEqual(nav("school-enrollment.html","","",{isRegistrar:true}).workspaces.map(w=>w.id),["home","registrar","communications"]);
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

test("school admin TV discovery accepts the canonical bounded list while officer discovery retains its limit",()=>{
 const rows=Array.from({length:200},(_,i)=>({schoolId:"mcs",sectionId:"s"+i,yearId:"y",name:"Section "+i}));
 assert.equal(scopedTvSections({sections:rows},"mcs",{schoolAdmin:true}).length,200);
 assert.deepEqual(scopedTvSections({sections:[...rows,rows[0]]},"mcs",{schoolAdmin:true}),[]);
 assert.deepEqual(officerSections({sections:rows.slice(0,3)},"mcs"),[]);
 assert.equal(scopedTvSections({sections:[...rows.slice(0,3),{...rows[3],schoolId:"foreign"}]},"mcs",{schoolAdmin:true}).length,3);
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
  assert.deepEqual(home.groups.flatMap(g=>g.items).slice(1).map(item=>item[2]).sort(),expected.map(route=>route+"?workspace=home").sort());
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
 for(const [ctx,path,query] of [[teacher,"teacher-home.html",""],[student,"student-home.html",""],[{isSchoolAdmin:true},"school-admin.html","?workspace=home"],[{isRegistrar:true},"school-enrollment.html","?workspace=home"],[{isPlatformOwner:true},"platform-operations.html","?workspace=home"]]){
  const ia=nav(path,query,"",ctx);
  assert.equal(ia.homeRoute,path+query);
  assert.equal(ia.activeWorkspaceId,"home");
  assert.equal(ia.currentArea,"Home");
  assert.equal(ia.currentPage,"Overview");
  assert.deepEqual(ia.groups.map(g=>g.name),["Dashboard","Discover","Apps & Updates"]);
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
 assert.equal(system.homeRoute,"platform-operations.html?workspace=home");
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
 for(const id of ["finance","hr","health-services","operations","documents-compliance"]){
  assert.ok(admin.workspaces.find(w=>w.id===id).groups.every(g=>g.items.every(i=>i[3].future)));
 }
});


test("normal verified navigation includes planned destinations without a preview setting",()=>{
 const cases=[
  ["student",{...student},"student-home.html"],
  ["teacher",teacher,"teacher-home.html"],
  ["teacher",adviser,"teacher-home.html"],
  ["registrar",{isRegistrar:true},"school-enrollment.html"],
  ["schooladmin",{isSchoolAdmin:true},"school-admin.html"],
  ["platformowner",{isPlatformOwner:true},"platform-operations.html"]
 ];
 let checked=0;
 for(const [role,context,path] of cases){
  const ctx={...context,verifiedRole:role};
  const normal=nav(path,"","",ctx),unverified=nav(path,"","",context);
  assert.deepEqual(normal.workspaces.map(w=>w.id),unverified.workspaces.map(w=>w.id));
  assert.equal(normal.plannedCatalog,true);assert.equal(unverified.plannedCatalog,false);
  for(const workspace of unverified.workspaces)for(const group of workspace.groups)for(const item of group.items)if(item[3].future)assert.equal(item[2],null);
  for(const workspace of normal.workspaces){
   const ids=new Set();
   for(const group of workspace.groups)for(const item of group.items){
    assert.ok(!ids.has(item[0]),workspace.id+" duplicate feature "+item[0]);ids.add(item[0]);
    if(!item[3].future)continue;
    assert.equal(item[3].plannedPage,true);
    assert.equal(item[2],"future-workspace.html?workspace="+encodeURIComponent(workspace.id)+"&feature="+encodeURIComponent(item[0]));
    const query=item[2].slice(item[2].indexOf("?"));
    const detail=nav("future-workspace.html",query,"",ctx);
    assert.equal(detail.plannedWorkspace.id,workspace.id);
    assert.equal(detail.plannedFeature[0],item[0]);assert.equal(detail.currentPage,item[1]);
    assert.equal(nav("future-workspace.html",query,"",context).plannedFeature,null);
    checked++;
   }
  }
 }
 assert.ok(checked>=200);
 const studentContext={...student,verifiedRole:"student"};
 assert.equal(nav("future-workspace.html","?workspace=finance&feature=cashier","",studentContext).plannedWorkspace,null);
 assert.equal(nav("future-workspace.html","?workspace=classroom&feature=unknown","",studentContext).plannedWorkspace,null);
 assert.equal(nav("future-workspace.html","?workspace=classroom&feature=assignments","",studentContext).plannedFeature,null);
 const page=readFileSync("future-workspace.html","utf8");
 assert.match(page,/id="fw-content"/);
 assert.doesNotMatch(page,/<form\b|<input\b|httpsCallable|fetch\(/);
 const shell=readFileSync("js/core/adminerva-nav.js","utf8");
 assert.match(shell,/button\.disabled=true;button\.textContent=label/);
 assert.match(shell,/verifiedAccountUid/);
 assert.doesNotMatch(shell,/Preview planned navigation|Exit navigation preview|Adminerva_navigation_preview/);
 const guard=readFileSync("js/core/auth-guard-v4-pilot.js","utf8");
 assert.match(guard,/const isReservedNavigationPage=currentPath\.endsWith\("\/future-workspace\.html"\)/);
});


test("school announcements use the same workspace for verified school roles",()=>{
 for(const role of [student,teacher,{isRegistrar:true},{isSchoolAdmin:true}]){
  const ia=nav("school-announcements.html","","",role);assert.equal(ia.currentPage,"School Announcements");assert.equal(ia.workspaces.filter(w=>w.id==="communications").length,1);
 }
 assert.ok(!nav("student-home.html","","",{isStudent:true}).workspaces.some(w=>w.id==="communications"));
 assert.ok(!nav("owner-schools.html","","",{isPlatformOwner:true}).workspaces.some(w=>w.id==="communications"));
});
test("platform announcements remain distinct from school publishing",()=>{
 const system=nav("platform-announcements.html","","",{isPlatformOwner:true});assert.equal(system.currentPage,"Platform Announcements");assert.ok(system.workspaces.some(w=>w.id==="platform-communications"));assert.ok(!system.workspaces.some(w=>w.id==="communications"));
 const staff=nav("platform-announcements.html","","",teacher);assert.equal(staff.currentPage,"Platform Announcements");assert.ok(!staff.workspaces.some(w=>w.id==="platform-communications"));
});

test("platform administration defaults to Operations Center and retains explicit registry and investigation routes",async()=>{
 const {roleHome,workspaceHome,sessionDestination}=await import("../js/core/session-destination-v4-pilot.mjs");
 assert.equal(roleHome("platformowner"),"platform-operations.html");assert.equal(workspaceHome({platformAdmin:true}),"platform-operations.html");
 assert.equal(nav("platform-operations.html","","",{isPlatformOwner:true}).activeWorkspaceId,"platform-admin");
 assert.equal(nav("owner-schools.html","","",{isPlatformOwner:true}).activeWorkspaceId,"platform-admin");
 const previous=globalThis.location;try{globalThis.location={href:"https://example.test/login.html"};assert.equal(sessionDestination("platform-logs.html?fingerprint=abc",{platformAdmin:true}),"platform-logs.html?fingerprint=abc");assert.equal(sessionDestination("platform-operations.html",{schoolAdmin:true}),"school-admin.html");}finally{globalThis.location=previous;}
});

test("school assist and role preview cannot open global administration routes directly",()=>{
 const guard=readFileSync("js/core/auth-guard-v4-pilot.js","utf8");
 assert.match(guard,/if\(platformSchoolView&&\/.*owner-schools\|system-users\|platform-logs\|platform-operations/);
 assert.match(guard,/replacePage\(roleHome\(activeRole\)\+"\?schoolId="\+encodeURIComponent\(platformViewSchool\)\);return;/);
});


test("TV lease freshness distinguishes recent evidence, older evidence and unknown",()=>{
 const now=1000000;
 assert.deepEqual(leaseFreshness({leaseCount:3,devices:[{lastVerifiedFeedAtMs:now-1000},{lastVerifiedFeedAtMs:now-700000},{lastVerifiedFeedAtMs:now+1}]},now),{recent:1,older:1,unknown:1});
 assert.deepEqual(leaseFreshness({leaseCount:2},now),{recent:0,older:0,unknown:2});
 assert.equal(leaseFreshness({leaseCount:4},now),null);
});


test("TV release observations compare full digests, never claim installed versions",()=>{
 const a="a".repeat(64),b="a".repeat(63)+"b";
 assert.equal(tvReleaseObservation({lastGatewayRelease:a,lastReportedShellRelease:a}).state,"matching");
 assert.equal(tvReleaseObservation({lastGatewayRelease:a,lastReportedShellRelease:b}).state,"different");
 assert.equal(tvReleaseObservation({lastGatewayRelease:a}).state,"unknown");
 assert.equal(tvReleaseObservation({lastReportedShellRelease:a}).state,"unknown");
 assert.equal(tvReleaseObservation({lastGatewayRelease:"<script>"}).state,"unknown");
});


test("scheduled TV notices require exact future UTC windows within 30 days",()=>{
 const now=Date.parse("2026-12-14T00:00:00Z");
 assert.deepEqual(scheduledNoticeWindow("2026-12-14T08:00","2026-12-14T09:00",now),{visibleFrom:now+28800000,visibleUntil:now+32400000});
 for(const [start,end] of [["2026-12-14T00:00","2026-12-14T09:00"],["2026-12-14T08:00","2026-12-14T08:00"],["2026-12-14T08:00","2027-01-15T08:00"],["2026-12-32T08:00","2027-01-02T09:00"],["2026-12-14T08:00Z","2026-12-14T09:00"],["",""]])assert.equal(scheduledNoticeWindow(start,end,now),null);
});

test("platform catalog retains five workspaces, planned tools and admitted governance routes",()=>{
 const ctx={isPlatformOwner:true,verifiedRole:"platformowner"};
 const ia=nav("platform-governance.html","?view=audit","",ctx);
 assert.equal(ia.activeWorkspaceId,"platform-governance");
 assert.equal(ia.currentPage,"Platform Audit Log");
 assert.equal(nav("platform-governance.html","?view=access","",ctx).currentPage,"Privileged Access Review");
 const system=ia.workspaces.filter(w=>w.id.startsWith("platform-"));
 assert.equal(system.length,5);
 const items=system.flatMap(w=>w.groups.flatMap(g=>g.items));
 assert.equal(new Set(items.map(i=>i[0])).size,items.length);
 assert.equal(items.filter(i=>i[3].future).length,62);
 for(const [view,label] of [["resources","Resource Allocation"],["budget","Budget Monitoring"],["capacity","Capacity Planning"],["limits","Usage Limits"],["trends","Resource Trends & Demand"]])assert.equal(nav("platform-governance.html","?view="+view,"",ctx).currentPage,label);
 assert.equal(items.length,128);
 for(const [view,label] of [["support-queue","Support Queue"],["support-analytics","Support Analytics"],["account-recovery","Account Recovery"]])assert.equal(nav("platform-governance.html","?view="+view,"",ctx).currentPage,label);
 assert.equal(nav("owner-schools.html","?view=assistance","",ctx).currentPage,"School Assistance");
 for(const [view,label] of [["rollback-readiness","Rollback Readiness"],["release-impact","Release Impact Analysis"],["migration-status","Migration Status"],["maintenance-mode","Maintenance Readiness"]])assert.equal(nav("platform-governance.html","?view="+view,"",ctx).currentPage,label);
 for(const [view,label] of [["environment-versions","Environment Versions"],["app-distribution","Application Distribution"],["version-compatibility","Version Compatibility"],["deployment-verification","Deployment Verification"]])assert.equal(nav("platform-governance.html","?view="+view,"",ctx).currentPage,label);
 for(const [view,label] of [["provisioning","School Provisioning Wizard"],["templates","School Configuration Templates"],["migration","School Migration"],["offboarding","School Offboarding"]]){assert.equal(nav("owner-schools.html","?view="+view,"",ctx).currentPage,label);assert.ok(!nav("owner-schools.html","?view="+view,"",{isStudent:true,verifiedRole:"student"}).workspaces.some(w=>w.id==="platform-admin"));}
 for(const [view,label] of [["readiness","Institution Readiness Scorecard"],["school-health","School Health Overview"],["module-config","Module Configuration"],["school-comparison","Institution Comparison"]])assert.equal(nav("platform-governance.html","?view="+view,"",ctx).currentPage,label);
 for(const [view,label] of [["institution-usage","Institutional Usage Reports"],["institution-quotas","Institutional Quotas"],["usage-warnings","Usage Warnings"]])assert.equal(nav("platform-governance.html","?view="+view,"",ctx).currentPage,label);
 for(const [view,label] of [["deployments","Deployment History"],["release","Release Evidence"],["jobs","Scheduled Jobs"],["dependencies","Service Dependencies"]])assert.equal(nav("platform-governance.html","?view="+view,"",ctx).currentPage,label);
 for(const [view,label] of [["cases","Recovery Center"],["history","Configuration History"],["rollback","Configuration Rollback Preview"],["migration","Database Migration Review"]])assert.equal(nav("platform-governance.html","?view="+view,"",ctx).currentPage,label);
 for(const [view,label] of [["academic","Academic Record Review"],["schema","Data Schema Review"],["storage","Storage Policy Review"],["backup","Backup Receipt Review"]])assert.equal(nav("platform-governance.html","?view="+view,"",ctx).currentPage,label);
 for(const [view,label] of [["orphan","Orphan Record Inspector"],["identity","Duplicate Identity Review"],["enrollment","Enrollment Integrity"],["repair","Repair Review Preview"]])assert.equal(nav("platform-governance.html","?view="+view,"",ctx).currentPage,label);
 for(const [view,label] of [["controls","Feature Controls"],["rollout","School Rollouts"],["pause","Emergency Monitoring Pause"],["integrity","Data Integrity Review"]])assert.equal(nav("platform-governance.html","?view="+view,"",ctx).currentPage,label);
 assert.equal(nav("platform-governance.html","?view=permission","",ctx).currentPage,"Permission Inspector");
 assert.equal(nav("platform-governance.html","?view=session","",ctx).currentPage,"Session Review");
 assert.equal(nav("platform-governance.html","?view=security","",ctx).currentPage,"Security Events");
 for(const id of ["online-presence","support-assignment","consent-management","institution-plans","agency-security"]){
  const w=system.find(w=>w.groups.some(g=>g.items.some(i=>i[0]===id)));
  const query="?workspace="+w.id+"&feature="+id;
  assert.equal(nav("future-workspace.html",query,"",ctx).plannedFeature[0],id);
  assert.equal(nav("future-workspace.html",query,"",{isStudent:true,verifiedRole:"student"}).plannedFeature,null);
 }
});

test("school local TV notice windows convert to exact instants and reject DST ambiguity",()=>{
 const now=Date.parse("2026-12-14T00:00:00Z");
 assert.deepEqual(scheduledNoticeWindow("2026-12-14T09:00","2026-12-14T10:00",now,"Asia/Manila"),{visibleFrom:now+3600000,visibleUntil:now+7200000});
 assert.equal(scheduledNoticeWindow("2026-12-14T09:00","2026-12-14T10:00",now,"Invalid/Zone"),null);
 assert.equal(scheduledNoticeWindow("2026-11-01T01:30","2026-11-01T03:00",Date.parse("2026-10-31T00:00:00Z"),"America/New_York"),null);
 assert.equal(scheduledNoticeWindow("2027-03-14T02:30","2027-03-14T04:00",Date.parse("2027-03-13T00:00:00Z"),"America/New_York"),null);
});


test("display media preflight bounds JPEG and PNG dimensions before decoding",()=>{
 const png=new Uint8Array(24);png.set([137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82]);
 const view=new DataView(png.buffer);view.setUint32(16,1920);view.setUint32(20,1080);
 assert.deepEqual(sourceImageDimensions(png,"image/png"),{width:1920,height:1080});
 view.setUint32(20,8192);assert.equal(sourceImageDimensions(png,"image/png"),null);
 view.setUint32(20,0);assert.equal(sourceImageDimensions(png,"image/png"),null);
 const jpeg=Uint8Array.from([255,216,255,192,0,17,8,0,32,0,64,3,1,17,0,2,17,0,3,17,0,255,217,0]);
 assert.deepEqual(sourceImageDimensions(jpeg,"image/jpeg"),{width:64,height:32});
 assert.equal(sourceImageDimensions(jpeg,"image/png"),null);
 assert.equal(sourceImageDimensions(jpeg,"image/webp"),null);
 assert.equal(sourceImageDimensions(jpeg.slice(0,10),"image/jpeg"),null);
});
