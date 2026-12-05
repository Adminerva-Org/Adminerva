import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";

const source=readFileSync(new URL("../functions/people-directory.js",import.meta.url),"utf8");

test("staff person archival protects both teaching and adviser authority",()=>{
  assert.match(source,/section_advisers/);
  assert.match(source,/End this teacher's active Section Adviser \/ Homeroom assignment before archiving/);
  assert.match(source,/inactive_person_active_adviser_assignment/);
});

test("directory reconciliation includes adviser assignments in integrity review",()=>{
  assert.match(source,/\["people","memberships","enrollments","student_registrations","staff_assignments","section_advisers","course_offerings","invitations"\]/);
  assert.match(source,/advisersByTeacher/);
});

test("person lifecycle changes require the reviewed revision",()=>{
  assert.match(source,/expectedRevision=Number\(input\.expectedRevision\)/);
  assert.match(source,/currentRevision!==expectedRevision/);
});


test("school membership suspend and restore require the reviewed revision",()=>{
  assert.match(source,/list_memberships[\s\S]*revision:Number\(member\.data\(\)\.revision\)\|\|1/);
  assert.match(source,/suspend_access[\s\S]*expectedRevision=Number\(input\.expectedRevision\)/);
  assert.match(source,/school access record changed after you reviewed it[\s\S]*suspending access/);
  assert.match(source,/restore_access[\s\S]*expectedRevision=Number\(input\.expectedRevision\)/);
  assert.match(source,/school access record changed after you reviewed it[\s\S]*restoring access/);
});


test("linked staff activation is pinned to the reviewed person revision",()=>{
  assert.match(source,/search_people[\s\S]*revision:Number\(person\.data\(\)\.revision\)\|\|1/);
  assert.match(source,/activate_linked_staff[\s\S]*expectedPersonRevision=Number\(input\.expectedPersonRevision\)/);
  assert.match(source,/staff identity changed after you selected it/);
});


test("both people list paths expose lifecycle revisions",()=>{
  const listBlock=source.slice(source.indexOf('if(input.action==="list_people")'),
    source.indexOf('if(input.action==="preview_import_people")'));
  const searchBlock=source.slice(source.indexOf('if(input.action==="search_people")'),
    source.indexOf('if(input.action==="activate_linked_staff")'));
  assert.match(listBlock,/revision:Number\(person\.data\(\)\.revision\)\|\|1/);
  assert.match(searchBlock,/revision:Number\(person\.data\(\)\.revision\)\|\|1/);
});

const dashboard=readFileSync(new URL("../js/school-admin/dashboard.mjs",import.meta.url),"utf8");
function dashboardFixture(initial){
  const elements=new Map(),document={getElementById(id){if(!elements.has(id))elements.set(id,{textContent:"",className:"",hidden:false});return elements.get(id);}};
  const code=dashboard.replace(/^import .*;$/gm,"").split('refresh.addEventListener("click"')[0];
  const context=vm.createContext({document,app:{},auth:{},getFunctions:()=>({}),httpsCallable:()=>()=>{},console,URLSearchParams,initial});
  vm.runInContext(code+"\nmodel=initial;globalThis.fixture={gradingCoverage,issues,renderRecommendation,sourceFailure,recordState,setWorkflow};",context);
  return {api:context.fixture,elements};
}
const healthy={profile:{profile:{revision:1}},academics:{offerings:[{offeringId:"a"}]},overview:{counts:{people:1,enrollments:1}},reconciliation:{issues:[]},classes:{offerings:[{offeringId:"a",teacherUids:["t"]}]},schedules:{schedules:[{offeringId:"a",meetings:[{}]}]},grading:{schemes:[{applicability:{}}]},records:[],support:{counts:{open:0,critical:0}}};
test("unavailable grading or schedules do not manufacture missing policy or schedule issues",()=>{
  const {api,elements}=dashboardFixture({...healthy,grading:null,schedules:null});
  assert.equal(api.gradingCoverage(),null);
  assert.equal(api.issues().length,0);
  api.renderRecommendation({final:true});
  assert.equal(elements.get("adminNextActionTitle").textContent,"School operations checks are incomplete");
});
test("verified empty schedules and policies remain actionable",()=>{
  const {api,elements}=dashboardFixture({...healthy,schedules:{schedules:[]},grading:{schemes:[]}});
  assert.equal(api.issues().length,1);
  assert.equal(api.gradingCoverage().uncovered.length,1);
  api.renderRecommendation({final:true});
  assert.match(elements.get("adminNextActionDetail").textContent,/no official meeting schedule/);
  assert.match(elements.get("adminNextActionLink").href,/school-classes\.html\?view=schedule/);
});
test("complete healthy sources are distinguished from partial results and null counts",()=>{
  const {api,elements}=dashboardFixture(healthy);
  api.renderRecommendation({final:true});
  assert.equal(elements.get("adminNextActionTitle").textContent,"No blocking administrator issue found");
  api.setWorkflow("test",null,"record");
  assert.equal(elements.get("test").textContent,"Unavailable");
  assert.match(api.sourceFailure({code:"functions/resource-exhausted"}),/limit reached/);
  assert.doesNotMatch(api.sourceFailure({message:"private payload"}),/private payload/);
  assert.equal(api.recordState({finalization:{revision:2,releasedRevision:1}}).key,"finalized");
});
test("dashboard retry is failed-source only and ignores stale school leases",()=>{
  assert.match(dashboard,/retryOnly\?sources\.filter\(\(\[name\]\)=>sourceErrors\.has\(name\)\):sources/);
  assert.match(dashboard,/generation!==loadGeneration\|\|auth\.currentUser\?\.uid!==lease\.uid/);
  assert.match(dashboard,/picker\.scope\.assertLease\(lease\)/);
  assert.match(dashboard,/data\?\.schoolId&&data\.schoolId!==lease\.schoolId/);
});
test("optional directory activity is bounded, scoped, minimal and cannot suppress counts",()=>{
  assert.match(source,/if\(input\.includeRecentActivity===true\)/);
  assert.match(source,/directory_audit"\)\.orderBy\("createdAt","desc"\)\.limit\(20\)/);
  assert.match(source,/filter\(row=>row\.schoolId===ctx\.schoolId\)/);
  assert.match(source,/catch\{result\.recentActivity=null;\}/);
  const projection=source.slice(source.indexOf("if(input.includeRecentActivity===true)"),source.indexOf('if(input.action==="reconcile_directory")'));
  assert.doesNotMatch(projection,/reason:|actorUid:|email:|\btx\./);
});

test("active placement reconciliation is period-specific and excludes selective classes",()=>{
 const code=source.slice(source.indexOf("function reviewPlacementRelationships("),source.indexOf("function createPeopleDirectoryService("));
 const review=vm.runInNewContext(code+"\nreviewPlacementRelationships");
 const row={personId:"p",yearId:"y",termId:"t",sectionId:"a",programId:"pr",subjectId:"s"};
 const doc=(id,data)=>({id,data:()=>data});
 const people=new Map([["p",{kind:"student",status:"active",displayName:"Student"}]]);
 const offerings=new Map([["a",{...row,rosterMode:"section"}],["elective",{...row,rosterMode:"selective"}],["other",{...row,sectionId:"b",rosterMode:"section"}]]);
 const registrations=[doc("r",row),doc("next",{...row,termId:"t2"})];
 const result=review({people,offerings,activeRegistrations:registrations,activeEnrollments:[doc("one",{...row,offeringId:"a",registrationId:"r"}),doc("two",{...row,offeringId:"elective"})],canonical:true});
 assert.equal(result.validPlacementPeople.size,1);
 assert.ok(result.issues.some(x=>x.type==="student_registration_without_classes"&&x.recordId==="next"));
 assert.ok(!result.issues.some(x=>x.recordId==="r"));
 const compatibility=review({people,offerings,activeRegistrations:[],activeEnrollments:[doc("one",{...row,offeringId:"elective"})],canonical:false});
 assert.equal(compatibility.validPlacementPeople.size,0);
 const conflicts=review({people,offerings,activeRegistrations:[],activeEnrollments:[doc("one",{...row,offeringId:"a"}),doc("duplicate",{...row,offeringId:"a"}),doc("two",{...row,sectionId:"b",offeringId:"other"})],canonical:false});
 assert.ok(conflicts.issues.some(x=>x.type==="duplicate_active_class_enrollment"));
 assert.ok(conflicts.issues.some(x=>x.type==="conflicting_compatibility_sections"));
});
test("directory review uses bounded active relationship queries and does not return partial counts",()=>{
 assert.match(source,/enrollments:10001/);
 assert.match(source,/query=query\.where\("status","==","active"\)/);
 assert.match(source,/No partial counts are shown/);
 assert.match(source,/placedDirectoryStudents/);
});
