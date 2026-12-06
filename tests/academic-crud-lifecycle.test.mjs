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

test("atomic compatibility move preserves selective classes and earlier periods; rejects stale, conflicting or historic rows",()=>{
  const {planCompatibilitySectionMove}=require("../functions/school-academics.js");
  const doc=(id,row)=>({id,data:()=>row});
  const scope={schoolId:"s1",personId:"p1",yearId:"y1",termId:"t1",programId:"pr1"};
  const course=(id,sectionId,rosterMode="legacy",overrides={})=>doc(id,{...scope,sectionId,subjectId:id,status:"active",rosterMode,...overrides});
  const enrollment=(id,offeringId,sectionId,overrides={})=>doc(id,{...scope,offeringId,sectionId,status:"active",revision:2,...overrides});
  const source=enrollment("source","a","sec1"),selective=enrollment("elective","e","sec1"),old=enrollment("prior","old","sec1",{termId:"prior",status:"ended"});
  const fixture={...scope,sourceSectionId:"sec1",sectionId:"sec2",enrollments:[source,selective,old],offerings:[course("a","sec1"),course("e","sec1","selective"),course("b","sec2","section"),course("c","sec2","selective")],expected:[{enrollmentId:"source",expectedRevision:2}]};
  const result=planCompatibilitySectionMove(fixture);
  assert.deepEqual(result.source.map(row=>row.id),["source"]);
  assert.deepEqual(result.creates.map(row=>row.offering.id),["b"]);
  assert.throws(()=>planCompatibilitySectionMove({...fixture,expected:[{enrollmentId:"source",expectedRevision:1}]}),/placement changed/);
  assert.throws(()=>planCompatibilitySectionMove({...fixture,enrollments:[source,selective,old,enrollment("historic","b","sec2",{status:"ended"})]}),/existing enrollment history/);
  assert.throws(()=>planCompatibilitySectionMove({...fixture,enrollments:[source,enrollment("wrong","a","sec1",{schoolId:"other"})]}),/ambiguous or official/);
  assert.throws(()=>planCompatibilitySectionMove({...fixture,enrollments:[source,enrollment("official","a","sec1",{registrationId:"registration"})]}),/ambiguous or official/);
  assert.throws(()=>planCompatibilitySectionMove({...fixture,offerings:[course("a","sec1"),course("e","sec1","selective"),course("c","sec2","selective")]}),/active non-selective classes/);
});
test("compatibility move revalidates destination and authorization before ending any reviewed row",()=>{
  const source=readFileSync(new URL("../functions/school-academics.js",import.meta.url),"utf8");
  const move=source.slice(source.indexOf('if(input.action==="move_student_section_placement")'),source.indexOf('if(input.action==="enroll_student_section")'));
  assert.match(move,/requireAdmin\(\)/);assert.match(move,/await checkWriteAuthority\(tx\)/);
  assert.match(move,/ctx.enrollmentMode==="canonical"/);assert.match(move,/active official registration exists/i);
  assert.ok(move.indexOf("const targetDocs=await")<move.indexOf("tx.update(doc.ref"));
  assert.match(move,/destination classes changed after review/);assert.match(move,/tx.create\(auditRef,audit\("student_section_placement_moved"/);
  assert.doesNotMatch(move,/tx.delete\(/);
});

test("population counts distinct placement references, not subject rows or login accounts",()=>{
 const {summarizeSectionPopulation}=require("../functions/school-academics.js");
 const scope={schoolId:"s",yearId:"y",termId:"t",programId:"pr"};
 const sections=["a","b","empty"].map(id=>({...scope,id,name:id,status:"active"}));
 const offerings=[["x","a"],["y","a"],["z","b"],["e","b","selective"]].map(([id,sectionId,rosterMode="section"])=>({...scope,id,sectionId,rosterMode,status:"active"}));
 const row=(personId,offeringId,sectionId,extra={})=>({...scope,personId,offeringId,sectionId,status:"active",...extra});
 const people=["p","q","unplaced"].map(id=>({id,schoolId:"s",kind:"student",status:"active"}));
 const result=summarizeSectionPopulation({...scope,canonical:false,sections,offerings,people,relationships:[row("p","x","a"),row("p","y","a"),row("p","z","b"),row("q","x","a"),row("missing","z","b"),row("unplaced","e","b"),row("q","z","b",{schoolId:"other"})]});
 assert.equal(result.distinctPlacedPeople,3);assert.equal(result.verifiedPlacedPeople,2);
 assert.equal(result.activeDirectoryStudents,3);assert.equal(result.conflictingPeople,1);assert.equal(result.invalidPeople,1);assert.equal(result.invalidRows,1);
 assert.equal(result.sections.find(x=>x.sectionId==="a").population,2);
 assert.equal(result.sections.find(x=>x.sectionId==="empty").population,null);
 const canonical=summarizeSectionPopulation({...scope,canonical:true,sections,offerings,people,relationships:[row("p",null,"a"),row("p",null,"a"),row("q",null,"empty")]});
 assert.equal(canonical.distinctPlacedPeople,2);assert.equal(canonical.sections.find(x=>x.sectionId==="a").reviewCount,1);
 assert.equal(canonical.sections.find(x=>x.sectionId==="empty").population,1);
});
test("section coverage is keyed by section, year and period and population requests are scope-bound",()=>{
 const source=readFileSync(new URL("../js/school-admin/classes-scheduling.mjs",import.meta.url),"utf8");
 assert.match(source,/host\.replaceChildren\(\);const groups=new Map\(\),teachers=teacherMap\(\)/);
 assert.match(source,/JSON\.stringify\(\[row\.sectionId,row\.yearId,row\.termId\]\)/);
 assert.match(source,/if\(turn!==populationRun\)return/);
 assert.match(source,/result\.schoolId!==picker\.scope\.current\?\.schoolId/);
});

test("class workspace keeps roster controls hidden until verified and separates timetable failures",()=>{
 const source=readFileSync(new URL("../js/school-admin/classes-scheduling.mjs",import.meta.url),"utf8");
 assert.match(source,/staff\.replaceChildren\(\);const teacherRows=/);
 assert.match(source,/if\(!item\|\|!roster\)\{el\("csDetail"\)\.hidden=true/);
 assert.match(source,/Promise\.allSettled\(\[scoped\("faculty_workload"\),scopedSchedule\("admin_overview"\)\]\)/);
 assert.match(source,/scheduleAvailable=scheduleResult\?\.schoolId===schoolId/);
 assert.match(source,/if\(!item\|\|busy\|\|!scheduleAvailable\|\|!roster\)return/);
 assert.match(source,/overviewReady&&scheduleAvailable\?classes\.filter/);
});

test("saved attendance retains historical students and rejects partial or changed rosters",()=>{
 const {assertRosterForSave,savedAttendanceRows,savedRosterChanged}=require("../functions/school-attendance.js");
 const ids=new Set(["a","b"]);
 assert.doesNotThrow(()=>assertRosterForSave(ids,ids,{a:{},b:{}},null));
 assert.throws(()=>assertRosterForSave(ids,ids,{a:{}},null),/incomplete/);
 assert.throws(()=>assertRosterForSave(ids,new Set(["a","c"]),{a:{},b:{}},null),/roster changed/);
 const day={entries:{a:{status:"absent"},b:{status:"present"}},rosterSnapshot:{a:{name:"Former student"}}};
 const current=[{personId:"b",name:"Remaining"},{personId:"c",name:"New"}];
 assert.equal(savedRosterChanged(day.entries,current),true);
 assert.deepEqual(savedAttendanceRows(day,current).map(row=>row.personId),["a","b"]);
 assert.throws(()=>assertRosterForSave(new Set(["b","c"]),new Set(["b","c"]),{b:{},c:{}},day),/Historical attendance is preserved/);
});
test("attendance loads before editing and binds saves to the verified date and school context",()=>{
 const ui=readFileSync(new URL("../js/teacher/advisory.mjs",import.meta.url),"utf8"),server=readFileSync(new URL("../functions/school-attendance.js",import.meta.url),"utf8");
 assert.match(ui,/setBusy\(false\);await loadAttendance\(\{discard:true\}\)/);
 assert.match(ui,/loadedAttendance\.date!==el\("advisoryAttendanceDate"\)\.value/);
 assert.match(ui,/const date=loadedAttendance\.date,entries=loadedAttendance\.students\.map/);
 assert.match(server,/const latest=await roster\(tx\)/);
 assert.match(server,/Your school attendance authority changed/);
 assert.match(server,/rosterBasis:data\?"saved_entries":"current_active_placement"/);
});


test("advisory bulk marking preserves exceptions and notes, including filtered-out students",()=>{
 const ui=readFileSync(new URL("../js/teacher/advisory.mjs",import.meta.url),"utf8");
 const start=ui.indexOf('el("advisoryAttendanceAllPresent").addEventListener("click"');
 const end=ui.indexOf('el("advisoryAttendanceSave").addEventListener("click"',start);
 assert.ok(start>=0&&end>start);
 const handlers={},status={textContent:""},el=id=>id==="advisoryAttendanceStatus"?status:{addEventListener:(event,handler)=>{handlers[id]=handler;}};
 const students=["a","b","c","d","e"].map(personId=>({personId}));
 const attendanceRows=new Map([["a",{status:"unmarked",note:"check"}],["b",{status:"absent",note:"called home"}],["c",{status:"late",note:"8:15"}],["d",{status:"excused",note:"approved"}],["e",{status:"present",note:""}]]);
 const loadedAttendance={students,readOnly:false};let edits=0;
 const register=new Function("el","current","busy","loadedAttendance","attendanceRows","markAttendanceDirty","renderAttendanceRows",ui.slice(start,end));
 register(el,{},false,loadedAttendance,attendanceRows,()=>edits++,()=>{});
 handlers.advisoryAttendanceAllPresent();
 assert.deepEqual([...attendanceRows.values()].map(row=>row.status),["present","absent","late","excused","present"]);
 assert.equal(attendanceRows.get("b").note,"called home");
 assert.equal(edits,1);
 handlers.advisoryAttendanceClear();
 assert.ok([...attendanceRows.values()].every(row=>row.status==="unmarked"));
 assert.equal(attendanceRows.get("a").note,"check");
 assert.equal(attendanceRows.get("d").note,"approved");
 loadedAttendance.readOnly=true;
 handlers.advisoryAttendanceAllPresent();assert.equal(edits,2);
 assert.ok([...attendanceRows.values()].every(row=>row.status==="unmarked"));
});
test("advisory filtering is view-only and does not narrow the official save roster",()=>{
 const ui=readFileSync(new URL("../js/teacher/advisory.mjs",import.meta.url),"utf8");
 const nodes=[{dataset:{personId:"a",search:"ana 123"},style:{}},{dataset:{personId:"b",search:"ben 456"},style:{}}];
 const controls={advisoryAttendanceSearch:{value:""},advisoryAttendanceFilter:{value:"absent"},advisoryAttendanceRows:{querySelectorAll:()=>nodes},advisoryAttendanceMatches:{}};
 const attendanceRows=new Map([["a",{status:"absent"}],["b",{status:"present"}]]);
 const start=ui.indexOf("function applyAttendanceFilter()"),end=ui.indexOf("function resetAttendanceFilter()",start);
 assert.ok(start>=0&&end>start);
 const apply=new Function("el","attendanceRows","loadedAttendance",ui.slice(start,end)+";applyAttendanceFilter();");
 apply(id=>controls[id],attendanceRows,{students:[{},{}]});
 assert.equal(nodes[0].hidden,false);assert.equal(nodes[1].hidden,true);assert.equal(controls.advisoryAttendanceMatches.textContent,"Showing 1 of 2 students");
 controls.advisoryAttendanceSearch.value="456";apply(id=>controls[id],attendanceRows,{students:[{},{}]});
 assert.ok(nodes.every(node=>node.hidden));assert.equal(attendanceRows.size,2);
 assert.match(ui,/const date=loadedAttendance\.date,entries=loadedAttendance\.students\.map/);
});
