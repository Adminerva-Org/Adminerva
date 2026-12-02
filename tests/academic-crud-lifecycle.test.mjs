import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {readFileSync} from "node:fs";

const require=createRequire(import.meta.url);
const {
  catalogArchiveDependencySpecs,
  assessmentBlocksOfferingArchive,
  academicPeriodFitsYear
}=require("../functions/school-academics.js");

test("academic catalog archive dependencies protect canonical active relationships",()=>{
  assert.deepEqual(catalogArchiveDependencySpecs("academic_years"),[
    ["terms","yearId","academic period"],
    ["course_offerings","yearId","course offering"],
    ["student_registrations","yearId","student registration"],
    ["section_advisers","yearId","section adviser"]
  ]);
  assert.deepEqual(catalogArchiveDependencySpecs("subjects"),[
    ["course_offerings","subjectId","course offering"],
    ["grading_schemes","applicability.subjectId","grading policy"]
  ]);
  assert.deepEqual(catalogArchiveDependencySpecs("sections"),[
    ["course_offerings","sectionId","course offering"],
    ["student_registrations","sectionId","student registration"],
    ["section_advisers","sectionId","section adviser"],
    ["grading_schemes","applicability.sectionId","grading policy"]
  ]);
  assert.deepEqual(catalogArchiveDependencySpecs("academic_programs"),[
    ["terms","programId","academic period"],
    ["sections","programId","section"],
    ["course_offerings","programId","course offering"],
    ["student_registrations","programId","student registration"],
    ["grading_schemes","applicability.programId","grading policy"]
  ]);
});

test("class retirement is blocked by an open or future published assessment",()=>{
  const now=1_000_000;
  const future={toMillis:()=>now+60_000},past={toMillis:()=>now-60_000};
  assert.equal(assessmentBlocksOfferingArchive({manualAccessState:"open",published:false,dueAt:past},now),true);
  assert.equal(assessmentBlocksOfferingArchive({manualAccessState:"closed",published:true,dueAt:future,lifecycle:"active"},now),true);
  assert.equal(assessmentBlocksOfferingArchive({manualAccessState:"closed",published:true,dueAt:past,lifecycle:"active"},now),false);
  assert.equal(assessmentBlocksOfferingArchive({manualAccessState:"closed",published:true,dueAt:future,lifecycle:"archived"},now),false);
  assert.equal(assessmentBlocksOfferingArchive({published:false,dueAt:future,lifecycle:"active"},now),false);
});


test("academic periods must remain within their parent school year dates",()=>{
  const year={startDate:"2026-06-01",endDate:"2027-03-31"};
  assert.equal(academicPeriodFitsYear({startDate:"2026-06-01",endDate:"2026-10-31"},year),true);
  assert.equal(academicPeriodFitsYear({startDate:"2026-05-31",endDate:"2026-10-31"},year),false);
  assert.equal(academicPeriodFitsYear({startDate:"2027-01-01",endDate:"2027-04-01"},year),false);
  assert.equal(academicPeriodFitsYear({startDate:null,endDate:null},year),true);
});


test("section adviser lifecycle mutations use the reviewed active assignment revision",()=>{
  const backend=readFileSync(new URL("../functions/school-academics.js",import.meta.url),"utf8");
  const frontend=readFileSync(new URL("../js/school-admin/classes-scheduling.mjs",import.meta.url),"utf8");
  assert.match(backend,/expectedRevision=Number\(input\.expectedRevision\)/);
  assert.match(backend,/currentRevision!==expectedRevision[\s\S]*section adviser changed after you opened this class/);
  assert.match(frontend,/set_section_adviser[\s\S]*expectedRevision:Number\(existing\?\.revision\)\|\|0/);
  assert.match(frontend,/end_section_adviser[\s\S]*expectedRevision:Number\(adviser\.revision\)\|\|1/);
});


test("class teacher and selective enrollment lifecycle writes use reviewed revisions",()=>{
  const backend=readFileSync(new URL("../functions/school-academics.js",import.meta.url),"utf8");
  const frontend=readFileSync(new URL("../js/school-admin/classes-scheduling.mjs",import.meta.url),"utf8");
  assert.match(backend,/Refresh the teaching assignment before changing its lifecycle/);
  assert.match(backend,/teaching assignment changed after you opened this class/);
  assert.match(backend,/class enrollment changed after you opened this roster/);
  assert.match(backend,/assignmentId:record\.id[\s\S]*revision:Number\(record\.data\(\)\.revision\)\|\|1/);
  assert.match(backend,/enrollmentId:record\.id[\s\S]*revision:Number\(record\.data\(\)\.revision\)\|\|1/);
  assert.match(frontend,/restore_teacher_assignment[\s\S]*expectedRevision:Number\(row\.revision\)\|\|1/);
  assert.match(frontend,/end_enrollment[\s\S]*expectedRevision:Number\(row\.revision\)\|\|1/);
});


test("teacher handover validates the reviewed class and both assignment revisions",()=>{
  const backend=readFileSync(new URL("../functions/school-academics.js",import.meta.url),"utf8");
  const frontend=readFileSync(new URL("../js/school-admin/classes-scheduling.mjs",import.meta.url),"utf8");
  assert.match(backend,/expectedOfferingRevision=Number\(input\.expectedOfferingRevision\)/);
  assert.match(backend,/expectedFromRevision=Number\(input\.expectedFromRevision\)/);
  assert.match(backend,/expectedToRevision=Number\(input\.expectedToRevision\)/);
  assert.match(backend,/replacement teacher assignment changed after you opened this class/);
  assert.match(frontend,/handover_offering[\s\S]*expectedOfferingRevision:Number\(selected\(\)\?\.revision\)\|\|1/);
  assert.match(frontend,/expectedFromRevision:Number\(fromAssignment\.revision\)\|\|1/);
});

test("class restore normalizes stale authority and schedule relationships",()=>{
  const backend=readFileSync(new URL("../functions/school-academics.js",import.meta.url),"utf8");
  assert.match(backend,/offering_restore_normalization/);
  assert.match(backend,/normalizedAssignments=activeRelationshipAssignments\.length/);
  assert.match(backend,/adoptedActiveEnrollments/);
  assert.match(backend,/archiveReasonType:"offering_restore_normalization"/);
  assert.match(backend,/active class enrollment no longer matches this class's official placement metadata/i);
});


test("section program moves protect active combined section-program grading policies",()=>{
  const source=readFileSync(new URL("../functions/school-academics.js",import.meta.url),"utf8");
  assert.match(source,/sectionProgramChange/);
  assert.match(source,/where\("applicability\.sectionId","==",itemId\)/);
  assert.match(source,/Archive or update grading policy/);
});


test("compatibility People & Access class controls honor canonical lifecycle revisions",()=>{
  const backend=readFileSync(new URL("../functions/school-academics.js",import.meta.url),"utf8");
  const frontend=readFileSync(new URL("../js/school-admin/people-access.mjs",import.meta.url),"utf8");
  assert.match(backend,/offeringRevision:Number\(offering\.data\(\)\.revision\)\|\|1/);
  assert.match(frontend,/enrollmentId:student\.enrollmentId,expectedRevision:Number\(student\.revision\)\|\|1/);
  assert.match(frontend,/offeringId,expectedRevision:Number\(teacher\.revision\)\|\|1/);
  assert.match(frontend,/expectedOfferingRevision:Number\(reviewed\.offeringRevision\)\|\|1/);
  assert.match(frontend,/expectedFromRevision:Number\(fromAssignment\.revision\)\|\|1/);
});


test("class restore clears current primary-teacher authority while preserving it in audit",()=>{
  const source=readFileSync(new URL("../functions/school-academics.js",import.meta.url),"utf8");
  assert.match(source,/status:"active",primaryTeacherUid:null/);
  assert.match(source,/previousPrimaryTeacherUid:typeof data\.primaryTeacherUid==="string"/);
});


test("compatibility section move plans exact reviewed non-selective rows and leaves all other history alone",()=>{
  const {planCompatibilitySectionMove}=require("../functions/school-academics.js");
  const doc=(id,row)=>({id,data:()=>row});
  const scope={schoolId:"s1",personId:"p1",yearId:"y1",termId:"t1",programId:"pr1"};
  const course=(id,sectionId,rosterMode="legacy",overrides={})=>doc(id,{schoolId:"s1",yearId:"y1",termId:"t1",programId:"pr1",sectionId,rosterMode,status:"active",...overrides});
  const enrollment=(id,offeringId,sectionId,overrides={})=>doc(id,{...scope,offeringId,sectionId,status:"active",revision:2,...overrides});
  const source=enrollment("source","a","sec1"),selective=enrollment("elective","e","sec1"),old=enrollment("prior","old","sec1",{termId:"prior",status:"ended"});
  const fixture={...scope,sourceSectionId:"sec1",sectionId:"sec2",enrollments:[source,selective,old],offerings:[course("a","sec1"),course("e","sec1","selective"),course("b","sec2","section"),course("c","sec2","selective")],expected:[{enrollmentId:"source",expectedRevision:2}]};
  const result=planCompatibilitySectionMove(fixture);
  assert.deepEqual(result.source.map(row=>row.id),["source"]);
  assert.deepEqual(result.creates.map(row=>row.offering.id),["b"]);
  assert.throws(()=>planCompatibilitySectionMove({...fixture,expected:[{enrollmentId:"source",expectedRevision:1}]}),/placement changed/);
  assert.throws(()=>planCompatibilitySectionMove({...fixture,enrollments:[source,selective,old,enrollment("historic","b","sec2",{status:"ended"})]}),/destination contains existing enrollment history/);
  assert.throws(()=>planCompatibilitySectionMove({...fixture,enrollments:[source,enrollment("wrong","a","sec1",{schoolId:"other"})]}),/ambiguous or official/);
  assert.throws(()=>planCompatibilitySectionMove({...fixture,enrollments:[source,enrollment("official","a","sec1",{registrationId:"registration"})]}),/ambiguous or official/);
  assert.throws(()=>planCompatibilitySectionMove({...fixture,offerings:[course("a","sec1"),course("e","sec1","selective"),course("c","sec2","selective")]}),/active non-selective classes/);
});

test("student placement transfer writes only after live school-admin, catalog and registration checks",()=>{
  const source=readFileSync(new URL("../functions/school-academics.js",import.meta.url),"utf8");
  const move=source.slice(source.indexOf('if(input.action==="move_student_section_placement")'),source.indexOf('if(input.action==="enroll_student_section")'));
  assert.match(move,/requireAdmin\(\)/);assert.match(move,/await db.runTransaction/);assert.match(move,/await checkWriteAuthority\(tx\)/);
  assert.match(move,/ctx.enrollmentMode==="canonical"/);assert.match(move,/active official registration exists/i);
  assert.ok(move.indexOf("const plan=planCompatibilitySectionMove")<move.indexOf("tx.update(doc.ref"));
  assert.match(move,/tx.create\(auditRef,audit\("student_section_placement_moved"/);
  assert.doesNotMatch(move,/tx.delete\(/);
});


test("section cards render separate school years and expose the correct adviser",async()=>{
  const {runInNewContext}=await import("node:vm");
  const source=readFileSync(new URL("../js/school-admin/classes-scheduling.mjs",import.meta.url),"utf8");
  const block=source.slice(source.indexOf("function renderSections("),source.indexOf("// A batch is a bounded sequence"));
  const make=(tag,cls,text="")=>({tag,cls,text,children:[],append(...children){this.children.push(...children);},replaceChildren(){this.children=[];},addEventListener(){},classList:{add(){}}});
  const host=make("div","");
  const model={advisories:[{sectionId:"s1",yearId:"y1",teacherUid:"u1",status:"active"},{sectionId:"s1",yearId:"y2",teacherUid:"u2",status:"active"}]};
  const teachers=new Map([["u1",{name:"First adviser"}],["u2",{name:"Second adviser"}]]);
  const row=(yearId,yearName,offeringId)=>({sectionId:"s1",sectionName:"Section A",yearId,yearName,offeringId,subjectName:"Mathematics",teacherUids:[]});
  runInNewContext('"use strict";\n'+block+"\nrenderSections(rows);",{el:()=>host,teacherMap:()=>teachers,model,make,
    button:(text,handler)=>make("button","",text),empty:text=>make("div","",text),adminLink:route=>route,
    rows:[row("y1","2026","c1"),row("y2","2027","c2")]});
  const cards=host.children[0].children;
  assert.equal(cards.length,2);
  assert.ok(cards[0].children.some(node=>node.text==="2026 · Adviser: First adviser"));
  assert.ok(cards[1].children.some(node=>node.text==="2027 · Adviser: Second adviser"));
  assert.match(source,/filter\(teacher=>!focusedTeacherUid\|\|teacher\.uid===focusedTeacherUid\)/);
  assert.doesNotMatch(source,/item\.classes\.slice\(0,8\)/);
  assert.match(source,/personRoute\(row\.personId\)/);
});


test("compatibility section returns restore only a move-ended record at the exact revision",()=>{
  const {planCompatibilitySectionMove,rowKey}=require("../functions/school-academics.js");
  const doc=(id,row)=>({id,data:()=>row});
  const common={schoolId:"school",personId:"person",yearId:"year",termId:"term",programId:"program"};
  const course=(id,sectionId)=>doc(id,{...common,sectionId,subjectId:"subject",status:"active",rosterMode:"legacy"});
  const source=doc("source",{...common,sectionId:"first",offeringId:"a",status:"active",revision:2});
  const targetKey=rowKey("person","b"),history={...common,sectionId:"second",offeringId:"b",subjectId:"subject",status:"ended",revision:4,
    endedByReconciliation:true,reconciliationType:"compatibility_section_move",sectionMoveEndedRevision:4};
  const fixture={...common,sourceSectionId:"first",sectionId:"second",offerings:[course("a","first"),course("b","second")],
    enrollments:[source,doc(targetKey,history)],expected:[{enrollmentId:"source",expectedRevision:2}]};
  assert.throws(()=>planCompatibilitySectionMove(fixture),/existing enrollment history/);
  const plan=planCompatibilitySectionMove({...fixture,allowReturn:true});
  assert.equal(plan.creates.length,0);assert.equal(plan.restores.length,1);assert.equal(plan.restores[0].prior.id,targetKey);
  for(const change of [{revision:5},{registrationId:"official"},{schoolId:"other"},{sectionMoveEndedRevision:3},
    {reconciliationType:"compatibility_section_placement"},{subjectId:"other"},{status:"active"}]){
    assert.throws(()=>planCompatibilitySectionMove({...fixture,allowReturn:true,enrollments:[source,doc(targetKey,{...history,...change})]}));
  }
  assert.throws(()=>planCompatibilitySectionMove({...fixture,allowReturn:true,enrollments:[source,doc("alternate",history)]}),/existing enrollment history/);
});

test("section roster and batch use existing authorities, stop at uncertainty and refresh",()=>{
  const source=readFileSync(new URL("../functions/school-academics.js",import.meta.url),"utf8");
  const ui=readFileSync(new URL("../js/school-admin/classes-scheduling.mjs",import.meta.url),"utf8");
  const roster=source.slice(source.indexOf('if(input.action==="section_placement_roster")'),source.indexOf('if(input.action==="move_student_section_placement")'));
  assert.match(roster,/requireAdmin\(\)/);
  assert.match(roster,/row\.rosterMode!=="selective"/);
  assert.match(roster,/ctx\.enrollmentMode==="canonical"/);
  assert.match(roster,/row\.yearId!==yearId\|\|row\.termId!==termId/);
  assert.match(roster,/registration\.gradeLevel!==gradeLevel/);
  assert.match(ui,/SECTION_BATCH_LIMIT=20/);
  assert.match(ui,/action:"change_registration_section",registrationId:row\.registrationId/);
  assert.match(ui,/scoped\("move_student_section_placement"/);
  assert.match(ui,/notAttempted=students\.length-index-1/);
  assert.match(ui,/await loadSectionRoster\(\)/);
  const canonical=readFileSync(new URL("../functions/school-enrollment.js",import.meta.url),"utf8");
  const move=canonical.slice(canonical.indexOf('if(input.action==="change_registration_section")'),canonical.indexOf('if(input.action==="preview_progression")'));
  assert.match(move,/await requireCurrentAdmin\(tx\)/);
  assert.match(move,/tx\.get\(db\.collection\(root\+"student_registrations"\)\.where\("personId","==",personId\)/);
  assert.match(move,/tx\.get\(db\.collection\(root\+"course_offerings"\)\.where\("sectionId","==",sectionId\)/);
  assert.match(move,/sourceGrade!==destinationGrade/);
  assert.match(move,/Another active official registration exists/);
  assert.doesNotMatch(move,/tx\.delete\(/);
});
