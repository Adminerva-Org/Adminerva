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
 assert.match(ui,/if\(date\)await loadAttendance\(\{discard:true\}\)/);
 assert.match(ui,/loadedAttendance\.date!==el\("advisoryAttendanceDate"\)\.value/);
 assert.match(ui,/const date=loadedAttendance\.date,entries=loadedAttendance\.students\.map/);
 assert.match(server,/const latest=await roster\(tx\)/);
 assert.match(server,/Your school attendance authority changed/);
 assert.match(server,/rosterBasis:data\?"saved_entries":"current_active_placement"/);
});



test("monthly attendance dates respect leap years and reject invalid months",()=>{
 const {attendanceMonth,schoolToday}=require("../functions/school-attendance.js");
 assert.equal(attendanceMonth("2028-02").length,29);
 assert.equal(attendanceMonth("2026-02").length,28);
 assert.equal(attendanceMonth("2026-12").at(-1),"2026-12-31");
 assert.throws(()=>attendanceMonth("2026-13"),/invalid/i);
 assert.equal(schoolToday("Asia/Manila",new Date("2026-12-31T16:01:00Z")),"2027-01-01");
});
test("non-instruction days never overwrite saved marks, and future attendance is rejected",()=>{
 const {assertDayTypeChange}=require("../functions/school-attendance.js");
 const blank={a:{status:"unmarked",note:""}},present={a:{status:"present",note:""}};
 assert.doesNotThrow(()=>assertDayTypeChange(null,"holiday",blank,true,"2026-12-07","2026-12-06"));
 assert.throws(()=>assertDayTypeChange(null,"instruction",present,true,"2026-12-07","2026-12-06"),/Future/);
 assert.throws(()=>assertDayTypeChange({entries:present},"holiday",blank,true,"2026-12-06","2026-12-06"),/cannot be replaced/);
 assert.throws(()=>assertDayTypeChange(null,"suspension",present,true,"2026-12-06","2026-12-06"),/individual attendance/);
 assert.throws(()=>assertDayTypeChange({dayType:"holiday",entries:blank},"instruction",present,false,"2026-12-06","2026-12-06"),/monthly register/);
 assert.doesNotThrow(()=>assertDayTypeChange({dayType:"holiday",entries:blank},"instruction",present,true,"2026-12-06","2026-12-06"));
});
test("monthly register saves the full verified day, never the visible search results",()=>{
 const ui=readFileSync(new URL("../js/teacher/advisory.mjs",import.meta.url),"utf8");
 const html=readFileSync(new URL("../teacher-advisory.html",import.meta.url),"utf8");
 const server=readFileSync(new URL("../functions/school-attendance.js",import.meta.url),"utf8");
 assert.match(html,/type="month"/);
 assert.match(ui,/scopedAttendance\("section_month"/);
 assert.match(ui,/const date=loadedAttendance\.date,entries=loadedAttendance\.students\.map/);
 assert.match(ui,/row\.status==="unmarked"\?"present":row\.status/);
 assert.match(ui,/if\(result\.date!==date\|\|result\.sectionId!==current\.sectionId/);
 assert.match(server,/assertDayTypeChange\(prior,dayType,entries/);
 assert.match(server,/await db\.getAll\(\.\.\.refs\)/);
});


test("attendance cell tap cycles without marking a swipe or cancelled pointer",()=>{
 const ui=readFileSync(new URL("../js/teacher/advisory.mjs",import.meta.url),"utf8");
 const cycle=new Function(ui.slice(ui.indexOf("function cycleStatus("),ui.indexOf("function setCell("))+";return cycleStatus;")();
 assert.deepEqual(["present","absent","late","excused","unmarked"].map(cycle),["absent","late","excused","present","absent"]);
 const grid={scrollLeft:0,scrollTop:0},win={scrollX:0,scrollY:0},handlers={};
 const bind=new Function("el","window",ui.slice(ui.indexOf("function bindTap("),ui.indexOf("function undoEdit("))+";return bindTap;")(()=>grid,win);
 let count=0;bind({addEventListener:(name,fn)=>handlers[name]=fn},()=>count++);
 const pointer={isPrimary:true,button:0,pointerId:1,clientX:20,clientY:30};
 const click={detail:1,pointerType:"touch"};
 handlers.pointerdown(pointer);handlers.pointerup(pointer);handlers.click(click);assert.equal(count,1);
 handlers.pointerdown(pointer);handlers.pointermove({...pointer,clientX:40});handlers.pointerup(pointer);handlers.click(click);assert.equal(count,1);
 handlers.pointerdown(pointer);grid.scrollTop=20;handlers.pointerup(pointer);handlers.click(click);assert.equal(count,1);
 handlers.pointerdown(pointer);handlers.pointercancel();handlers.click(click);assert.equal(count,1);
 handlers.pointerdown(pointer);handlers.click(click);assert.equal(count,1);
 handlers.click({detail:0});assert.equal(count,2);
});
test("monthly totals exclude unsaved, section closure and school closure dates",()=>{
 const ui=readFileSync(new URL("../js/teacher/advisory.mjs",import.meta.url),"utf8");
 const totals=new Function(ui.slice(ui.indexOf("function monthlyTotals("),ui.indexOf("function csvCell("))+";return monthlyTotals;")();
 const day=(date,dayType,status)=>({date,dayType,students:[{personId:"p",status}]});
 const days=[day("2026-12-01","instruction","present"),day("2026-12-02","instruction","absent"),day("2026-12-03","holiday","unmarked"),day("2026-12-04","instruction","late"),day("2026-12-05","instruction","unmarked")];
 assert.deepEqual(totals(days,"p",{"2026-12-02":"suspension"}),{present:1,absent:0,late:1,excused:0,unmarked:1});
 assert.deepEqual(totals(days,"other"),{present:0,absent:0,late:0,excused:0,unmarked:0});
 const csv=new Function(ui.slice(ui.indexOf("function csvCell("),ui.indexOf("function reportRows("))+";return csvCell;")();
 assert.equal(csv("=1+1"),"\"'=1+1\"");
});
test("school-wide closures cannot overwrite an existing instructional attendance record",()=>{
 const {assertCalendarDeclaration,calendarRecord}=require("../functions/school-attendance.js");
 const {createHash}=require("node:crypto"),date="2026-12-07",row={schoolId:"s",date,yearId:"y",sectionId:"x",status:"active",dayType:"instruction"};
 const id=createHash("sha256").update(JSON.stringify(["y","x",date])).digest("hex");
 assert.throws(()=>assertCalendarDeclaration("holiday",[{id,data:()=>row}],"s",date),/Saved instructional/);
 assert.doesNotThrow(()=>assertCalendarDeclaration("instruction",[{id,data:()=>row}],"s",date));
 assert.throws(()=>assertCalendarDeclaration("suspension",[{id,data:()=>({...row,schoolId:"other"})}],"s",date),/scope/);
 assert.deepEqual(calendarRecord({exists:false},"s",date),{type:"instruction",revision:0});
});


test("attendance reporting dates use official period boundaries and exclude future dates",()=>{
 const {reportDates,reportPeriod}=require("../functions/school-attendance.js");
 assert.deepEqual(reportDates("2026-12-01","2026-12-31","2026-12-02"),["2026-12-01","2026-12-02"]);
 assert.equal(reportDates("2028-01-01","2028-12-31","2028-12-31").length,366);
 assert.deepEqual(reportDates("2026-12-10","2026-12-31","2026-12-02"),[]);
 assert.throws(()=>reportDates("2026-01-01","2027-12-31","2026-12-02"),/366/);
 assert.throws(()=>reportDates("2026-12-31","2026-12-01","2026-12-02"),/reversed/);
 assert.equal(reportPeriod({startDate:"2026-07-01",endDate:"2026-09-30"},{startDate:"2026-07-01",endDate:"2027-05-31"}),true);
 assert.equal(reportPeriod({startDate:"2026-06-01",endDate:"2026-09-30"},{startDate:"2026-07-01",endDate:"2027-05-31"}),false);
 assert.equal(reportPeriod({startDate:"2026-07-01"},{}),false);
});
test("attendance period summary preserves historical membership without inferring absences",()=>{
 const {summarizeAttendanceReport}=require("../functions/school-attendance.js");
 const p=(personId,status,note="")=>({personId,name:personId,status,note});
 const dates=["2026-12-01","2026-12-02","2026-12-03","2026-12-04","2026-12-05","2026-12-06"];
 const days=[
  {date:dates[0],dayType:"instruction",revision:2,students:[p("former","absent","verified"),p("current","unmarked")]},
  {date:dates[1],dayType:"instruction",revision:1,students:[p("current","present")]},
  {date:dates[2],dayType:"instruction",revision:1,students:[p("current","late")]},
  {date:dates[3],dayType:"holiday",revision:1,students:[p("current","unmarked")]}
 ];
 const args={dates,days,calendar:{[dates[2]]:"suspension",[dates[4]]:"holiday"},students:[p("current","unmarked"),p("new","unmarked")]};
 const result=summarizeAttendanceReport(args);
 assert.deepEqual(result.coverage,{instructionDays:2,nonInstructionDays:2,unrecordedDates:1,conflictDates:1,incompleteDays:1});
 assert.equal(result.students.find(s=>s.personId==="former").absent,1);
 assert.equal(result.students.find(s=>s.personId==="current").late,0);
 assert.equal(result.students.find(s=>s.personId==="current").unmarked,1);
 assert.equal(result.students.find(s=>s.personId==="new").absent,0);
 assert.deepEqual(result.history,[]);
 const history=summarizeAttendanceReport({...args,personId:"former"});
 assert.equal(history.students.length,1);
 assert.deepEqual(history.history,[{date:dates[0],status:"absent",note:"verified",revision:2}]);
 assert.throws(()=>summarizeAttendanceReport({...args,personId:"outside"}),/verified roster/);
});


test("historical corrections patch only original saved roster entries",()=>{
 const {prepareHistoricalCorrection}=require("../functions/school-attendance.js");
 const original={dayType:"instruction",entries:{former:{status:"absent",note:"old"},other:{status:"late",note:"retain"}},rosterSnapshot:{former:{name:"Former student"},other:{name:"Other student"}}};
 const result=prepareHistoricalCorrection(original,[{personId:"former",status:"excused",note:"verified"}]," Verified correction ");
 assert.deepEqual(result.changed,["former"]);
 assert.deepEqual(result.entries.former,{status:"excused",note:"verified"});
 assert.deepEqual(result.entries.other,original.entries.other);
 assert.equal(original.entries.former.status,"absent");
 assert.equal(result.reason,"Verified correction");
 assert.throws(()=>prepareHistoricalCorrection(original,[{personId:"new",status:"present"}],"reason"),/outside/);
 assert.throws(()=>prepareHistoricalCorrection(original,[{personId:"former",status:"present"}],""),/reason/);
 assert.throws(()=>prepareHistoricalCorrection({...original,dayType:"holiday"},[{personId:"former",status:"present"}],"reason"),/saved instructional/);
 assert.throws(()=>prepareHistoricalCorrection(original,[{personId:"former",status:"absent",note:"old"}],"reason"),/No attendance changes/);
});
test("special school days retain instructional semantics without creating attendance",()=>{
 const {calendarRecord}=require("../functions/school-attendance.js");
 const date="2026-12-12",row={schoolId:"s",date,type:"instruction",revision:2,specialInstruction:true};
 assert.deepEqual(calendarRecord({exists:true,data:()=>row},"s",date),{type:"instruction",revision:2,specialInstruction:true});
 assert.throws(()=>calendarRecord({exists:true,data:()=>({...row,type:"holiday"})},"s",date),/special-day/);
 assert.throws(()=>calendarRecord({exists:true,data:()=>({...row,schoolId:"other"})},"s",date),/institutional review/);
});
test("historical correction transaction retains revision archive and rechecks real School Admin",()=>{
 const source=readFileSync(new URL("../functions/school-attendance.js",import.meta.url),"utf8");
 const action=source.slice(source.indexOf('if(action==="correct_saved_day")'),source.indexOf('if(input.action==="save_section_day")'));
 assert.match(action,/!admin\|\|ctx\.platformOverride/);
 assert.match(action,/member\.data\(\)\.roles\.includes\("school_admin"\)/);
 assert.match(action,/revision!==expected/);
 assert.match(action,/prepareHistoricalCorrection\(prior,input\.changes,input\.reason\)/);
 assert.match(action,/tx\.create\(dayRef\.collection\("revisions"\)/);
 assert.match(action,/tx\.update\(dayRef,\{entries,revision:nextRevision/);
 assert.doesNotMatch(action,/await roster\(/);
});


test("recurring attendance schedules are effective-dated and never rewrite past dates",()=>{
 const {checkedWeekdays,weeklySchedule,updateWeeklySchedule,dayExpectation}=require("../functions/school-attendance.js");
 const empty=weeklySchedule({exists:false},"s");
 assert.equal(dayExpectation("2026-12-06",empty),"unknown");
 const first=updateWeeklySchedule(empty,"2026-12-07",[5,1,2,3,4],"2026-12-07");
 assert.deepEqual(first,{revision:1,versions:[{effectiveFrom:"2026-12-07",weekdays:[1,2,3,4,5]}]});
 assert.equal(dayExpectation("2026-12-06",first),"unknown");
 assert.equal(dayExpectation("2026-12-07",first),"expected");
 assert.equal(dayExpectation("2026-12-12",first),"not_expected");
 assert.equal(dayExpectation("2026-12-12",first,{type:"instruction",specialInstruction:true}),"expected");
 assert.equal(dayExpectation("2026-12-07",first,{type:"holiday"}),"closed");
 const next=updateWeeklySchedule(first,"2026-12-14",[1,2,3,4,5,6],"2026-12-08");
 assert.equal(dayExpectation("2026-12-12",next),"not_expected");
 assert.equal(dayExpectation("2026-12-19",next),"expected");
 assert.throws(()=>updateWeeklySchedule(next,"2026-12-07",[1],"2026-12-08"),/past/);
 assert.throws(()=>checkedWeekdays([1,1]),/distinct/);
 assert.throws(()=>checkedWeekdays([7]),/distinct/);
 assert.throws(()=>weeklySchedule({exists:true,data:()=>({schoolId:"other",...first})},"s"),/review/);
});
test("expected attendance coverage separates missing school days, unknown dates and saved instruction outside schedule",()=>{
 const {expectedCoverage}=require("../functions/school-attendance.js");
 const dates=["2026-12-01","2026-12-02","2026-12-03","2026-12-04","2026-12-05","2026-12-06","2026-12-07","2026-12-08"];
 const instruction=date=>({date,dayType:"instruction",students:[{status:"unmarked"}]});
 const days=[instruction(dates[0]),instruction(dates[2]),instruction(dates[3]),{date:dates[4],dayType:"holiday",students:[]}];
 const expectation=Object.fromEntries(dates.map((date,i)=>[date,["unknown","expected","expected","not_expected","expected","closed","not_expected","unknown"][i]]));
 assert.deepEqual(expectedCoverage(dates,days,expectation),{expected:2,recorded:1,missing:1,incomplete:1,notExpected:2,unknown:2,recordedOutsideSchedule:1,closures:2,conflicts:0});
});
test("weekly schedule changes remain school-admin-only, audited and revision guarded",()=>{
 const source=readFileSync(new URL("../functions/school-attendance.js",import.meta.url),"utf8");
 const action=source.slice(source.indexOf('if(action==="save_weekly_schedule")'),source.indexOf('if(action==="save_calendar_day")'));
 assert.match(action,/!admin\|\|ctx\.platformOverride/);
 assert.match(action,/prior\.revision!==expected/);
 assert.match(action,/tx\.create\(scheduleRef\.collection\("revisions"\)/);
 assert.match(action,/attendance_weekly_schedule_saved/);
 assert.doesNotMatch(action,/attendance_days\//);
});


test("SF2 preparation flags verified consecutive absences without filling missing dates",()=>{
 const ui=readFileSync(new URL("../js/teacher/advisory.mjs",import.meta.url),"utf8");
 const prepare=new Function(ui.slice(ui.indexOf("function sf2Preparation("),ui.indexOf("function renderSf2Preparation("))+";return sf2Preparation;")();
 const dates=Array.from({length:10},(_,i)=>"2026-12-"+String(i+1).padStart(2,"0"));
 const days=[0,1,2,5,6,8].map(i=>({date:dates[i],dayType:"instruction",students:[{personId:"p",name:"Learner",status:"absent"}]}));
 const month={month:"2026-12",dates,days,calendar:{[dates[4]]:"holiday"},expectations:Object.fromEntries(dates.map((d,i)=>[d,i===3?"not_expected":i===4?"closed":"expected"]))};
 const result=prepare(month,dates[9]);
 assert.equal(result.alerts.length,1);assert.equal(result.alerts[0].count,5);assert.equal(result.alerts[0].through,dates[6]);
 assert.equal(result.totals.missing,2);assert.equal(result.monthEnded,false);
 const missing={...month,days:days.filter(day=>day.date!==dates[2])};assert.deepEqual(prepare(missing,dates[9]).alerts,[]);
 const unknown={...month,expectations:{...month.expectations,[dates[3]]:"unknown"}};assert.deepEqual(prepare(unknown,dates[9]).alerts,[]);
 const excused={...month,days:days.map(day=>day.date===dates[1]?{...day,students:[{personId:"p",name:"Learner",status:"excused"}]}:day)};
 assert.deepEqual(prepare(excused,dates[9]).alerts,[]);assert.equal(prepare(excused,dates[9]).totals.excused,1);
});


test("tabular XLSX exports use real workbook parts and preserve identifiers and inert text",async()=>{
 const {buildTabularXlsx}=await import("../js/core/tabular-xlsx.mjs");
 const bytes=buildTabularXlsx([["Name","ID"],["=2+2","0000123"],["A&B <x>",7]],{headerRow:1,freezeColumns:1});
 const view=new DataView(bytes.buffer),decoder=new TextDecoder(),parts={};
 let p=0;
 while(view.getUint32(p,true)===0x04034b50){
  const length=view.getUint16(p+26,true),size=view.getUint32(p+18,true),start=p+30+length;
  parts[decoder.decode(bytes.slice(p+30,start))]=decoder.decode(bytes.slice(start,start+size));p=start+size;
 }
 assert.equal(view.getUint32(p,true),0x02014b50);
 assert.equal(view.getUint32(bytes.length-22,true),0x06054b50);
 assert.ok(parts["[Content_Types].xml"]);assert.ok(parts["xl/workbook.xml"]);assert.ok(parts["xl/styles.xml"]);
 const sheet=parts["xl/worksheets/sheet1.xml"];
 assert.match(sheet,/t="inlineStr"><is><t xml:space="preserve">0000123/);
 assert.match(sheet,/t="inlineStr"><is><t xml:space="preserve">=2\+2/);
 assert.doesNotMatch(sheet,/<f[ >]/);
 assert.match(sheet,/A&amp;B &lt;x&gt;/);
 assert.match(sheet,/<v>7<\/v>/);
});
test("SF2 draft exports only verified present as blank and leaves official denominators unresolved",()=>{
 const ui=readFileSync(new URL("../js/teacher/advisory.mjs",import.meta.url),"utf8");
 const draft=new Function(ui.slice(ui.indexOf("function sf2Preparation("),ui.indexOf("function renderSf2Preparation("))+ui.slice(ui.indexOf("function sf2DraftRows("),ui.indexOf("function openSf2Preview("))+";return sf2DraftRows;")();
 const dates=["2026-12-01","2026-12-02","2026-12-03","2026-12-04","2026-12-05","2026-12-06","2026-12-07"];
 const student={personId:"p",name:"Learner",studentNumber:"000123"};
 const day=(i,status)=>({date:dates[i],dayType:"instruction",students:[{...student,status}]});
 const month={month:"2026-12",dates,days:[day(0,"present"),day(1,"absent"),day(2,"excused"),day(3,"late")],calendar:{[dates[5]]:"holiday"},expectations:Object.fromEntries(dates.map((date,i)=>[date,i===5?"closed":"expected"]))};
 const rows=draft(month,{yearName:"Year",sectionName:"Section",students:[student,{personId:"new",name:"New learner",studentNumber:"002"}]},dates[5]);
 assert.deepEqual(rows.find(row=>Number.isInteger(row[0])&&row[1]==="Learner").slice(3,10),["","X","E","T","·","—","Upcoming"]);
 assert.deepEqual(rows.find(row=>row[1]==="New learner").slice(3,7),["N/A","N/A","N/A","N/A"]);
 assert.equal(rows.find(row=>row[1]==="Average daily attendance")[2],"Not verified");
 assert.equal(rows.find(row=>row[1]==="Adviser / school head certification")[2],"Not certified");
});


test("student officer marks contain exactly the current roster, no private notes or unmarked entries",()=>{
 const {officerMarks}=require("../functions/school-attendance.js"),students=[{personId:"a"},{personId:"b"}];
 assert.deepEqual(officerMarks([{personId:"a",status:"present"},{personId:"b",status:"late"}],students),{a:"present",b:"late"});
 assert.throws(()=>officerMarks([{personId:"a",status:"present"}],students),/exactly/);
 assert.throws(()=>officerMarks([{personId:"a",status:"present"},{personId:"b",status:"unmarked"}],students),/explicit/);
 assert.throws(()=>officerMarks([{personId:"a",status:"present"},{personId:"b",status:"late",note:"private"}],students),/no notes/);
 assert.throws(()=>officerMarks([{personId:"c",status:"present"}],students),/outside/);
});
test("student officer deliberate tap ignores swipes and cancelled gestures",()=>{
 const ui=readFileSync(new URL("../js/student/attendance-officer.mjs",import.meta.url),"utf8");
 const win={scrollY:0},listeners=new Map(),button={addEventListener:(name,fn)=>listeners.set(name,fn)};
 const bind=new Function("window",ui.slice(ui.indexOf("function deliberateTap("),ui.indexOf("function render("))+";return deliberateTap;")(win);
 let count=0;bind(button,()=>count++);
 const evt={pointerId:1,isPrimary:true,button:0,clientX:10,clientY:10,detail:1};
 const fire=(name,event=evt)=>listeners.get(name)(event);
 fire("pointerdown");fire("pointerup");fire("click");assert.equal(count,1);
 fire("pointerdown");fire("pointermove",{...evt,clientY:35});fire("pointerup");fire("click");assert.equal(count,1);
 fire("pointerdown");win.scrollY=100;fire("pointerup");fire("click");assert.equal(count,1);
 fire("pointerdown");fire("pointercancel");fire("click");assert.equal(count,1);
 fire("keydown",{key:"Enter"});fire("click",{detail:0});assert.equal(count,2);
});
test("attendance daily and monthly views retain a single canonical grid and official save control",()=>{
 const html=readFileSync(new URL("../teacher-advisory.html",import.meta.url),"utf8");
 const ui=readFileSync(new URL("../js/teacher/advisory.mjs",import.meta.url),"utf8");
 for(const id of ["advisoryAttendanceGrid","advisoryAttendanceSave","advisoryDailyView","advisoryMonthlyView","advisoryOfficerDialog","advisoryDraftFilter"]){
  assert.equal(html.split('id="'+id+'"').length-1,1);
 }
 assert.match(ui,/dailyView\?\(loadedAttendance\?\[loadedAttendance\.date\]:\[\]\):dateList/);
 assert.match(ui,/expectedDraftRevision===undefined\?\{\}:\{expectedDraftRevision\}/);
});

test("loaded student draft is reviewable without a second fetch, edit toggle or dirty flag",()=>{
 const ui=readFileSync(new URL("../js/teacher/advisory.mjs",import.meta.url),"utf8");
 const make=new Function(ui.slice(ui.indexOf("function applySubmittedDraft("),ui.indexOf("function renderRoster("))+`
 let loadedAttendance={date:"2026-12-07",draftPendingRevision:2},attendanceRevision=0,dayType="instruction",schoolToday="2026-12-07",attendanceRows=new Map([["a",{status:"unmarked",note:""}],["b",{status:"unmarked",note:""}]]),expectedDraftRevision,editing=true,attendanceDirty=true,undoStack=[{}],dailyView=false,exceptionsOnly=false;
 const canEdit=()=>true;
 return {apply:applySubmittedDraft,state:()=>({expectedDraftRevision,editing,attendanceDirty,undoStack,dailyView,exceptionsOnly,marks:[...attendanceRows.values()].map(row=>row.status)})};`);
 const fixture=make();
 assert.equal(fixture.apply({revision:1,marks:{a:"present",b:"absent"}}),false);
 assert.equal(fixture.apply({revision:2,marks:{a:"present",outsider:"absent"}}),false);
 assert.equal(fixture.apply({revision:2,marks:{a:"present",b:"absent"}}),true);
 assert.deepEqual(fixture.state(),{expectedDraftRevision:2,editing:false,attendanceDirty:false,undoStack:[],dailyView:true,exceptionsOnly:true,marks:["present","absent"]});
 const student=readFileSync(new URL("../js/student/attendance-officer.mjs",import.meta.url),"utf8");
 assert.doesNotMatch(student.slice(student.indexOf("async function submit()"),student.indexOf('el("officerSearch").addEventListener')),/confirm\(/);
 assert.doesNotMatch(ui,/advisoryReviewDraft/);
});
test("draft validity is bound to the exact current roster and allowed explicit marks",()=>{
 const {usableOfficerDraft}=require("../functions/school-attendance.js"),students=[{personId:"a"},{personId:"b"}];
 assert.equal(usableOfficerDraft({revision:1,marks:{a:"present",b:"late"}},students),true);
 assert.equal(usableOfficerDraft({revision:1,marks:{a:"present",b:"unmarked"}},students),false);
 assert.equal(usableOfficerDraft({revision:1,marks:{a:"present",c:"absent"}},students),false);
 assert.equal(usableOfficerDraft({revision:0,marks:{a:"present",b:"late"}},students),false);
});

test("faculty workload exposes reviewed staged demo teachers only to administrators, with assignments and advisories",async()=>{
 const {createSchoolAcademicsService}=require("../functions/school-academics.js");
 const schoolId="demo-one",prefix="schools/"+schoolId+"/",actor="school-admin",uid="staged-teacher",personId="staff-one",invitationId="a".repeat(48);
 const school={tenantPurpose:"demo",state:"draft",productionAuthorized:false,compatibilityMode:"v4_only",provisioningMode:"standard"};
 const staged={schoolId,status:"suspended",roles:["teacher"],personId,displayName:"Demo Teacher",demoPreparation:{status:"staged",personId,invitationId}};
 const reservation={kind:"demo",status:"reserved",staged:true,uid,schoolId,personId,role:"teacher",invitationId};
 const rows=new Map([["platform_schools/"+schoolId,school],[prefix+"memberships/"+actor,{schoolId,status:"active",roles:["school_admin"]}],
 [prefix+"memberships/"+uid,staged],[prefix+"memberships/ordinary",{schoolId,status:"active",roles:["teacher"],displayName:"Ordinary teacher"}],
 [prefix+"people/"+personId,{schoolId,kind:"staff",status:"active",authUid:uid}],
 [prefix+"invitations/"+invitationId,{schoolId,personId,requestedRole:"teacher",status:"demo_staged",stagedUid:uid,demoAdmissionReview:{status:"staged",uid,personId,role:"teacher"}}],
 ["platform_test_accounts/"+uid,reservation],
 [prefix+"course_offerings/course",{schoolId,status:"active",sectionId:"section-one",yearId:"year-one",primaryTeacherUid:uid}],
 [prefix+"staff_assignments/grant",{schoolId,status:"active",offeringId:"course",teacherUid:uid}],
 [prefix+"section_advisers/adviser",{schoolId,status:"active",teacherUid:uid,sectionId:"section-one",yearId:"year-one"}]]);
 const snap=path=>({id:path.split("/").at(-1),exists:rows.has(path),data:()=>rows.get(path)});
 const query=(path,filters=[],cap=Infinity)=>({where:(field,op,value)=>query(path,[...filters,[field,op,value]],cap),limit:n=>query(path,filters,n),
 get:async()=>{const docs=[...rows.keys()].filter(key=>key.startsWith(path+"/")&&key.split("/").length===path.split("/").length+1&&filters.every(([field,op,value])=>op==="=="?rows.get(key)[field]===value:op==="array-contains"&&rows.get(key)[field]?.includes(value))).slice(0,cap).map(snap);return {docs,size:docs.length};}});
 const db={doc:path=>({path,get:async()=>snap(path)}),collection:path=>query(path),getAll:async(...refs)=>refs.map(ref=>snap(ref.path))};
 const api=createSchoolAcademicsService({db});
 const request=who=>({auth:{uid:who,token:{email:who+"@example.test",email_verified:true}},data:{action:"faculty_workload",schoolId}});
 const model=await api(request(actor));
 assert.equal(model.preparationOnly,true);
 assert.deepEqual(model.teachers,[{uid,name:"Demo Teacher (demo setup only)",preparationOnly:true}]);
 assert.deepEqual(model.offerings[0].teacherUids,[uid]);assert.equal(model.offerings[0].primaryTeacherUid,uid);
 assert.equal(model.advisories.length,1);
 await assert.rejects(api(request(uid)),/reserved/);
 for(const invalid of [{...reservation,status:"retired"},{...reservation,schoolId:"other-school"},{...reservation,staged:false}]){
  rows.set("platform_test_accounts/"+uid,invalid);
  const blocked=await api(request(actor));
  assert.equal(blocked.teachers.length,0);assert.equal(blocked.advisories.length,0);
  assert.equal(blocked.offerings[0].invalidGrantCount,1);
 }
 rows.set("platform_test_accounts/"+uid,reservation);
 rows.set("platform_schools/"+schoolId,{state:"active",compatibilityMode:"v4_only",provisioningMode:"standard"});
 const ordinary=await api(request(actor));
 assert.equal(ordinary.preparationOnly,undefined);
 assert.deepEqual(ordinary.teachers,[{uid:"ordinary",name:"Ordinary teacher"}]);
 assert.equal(ordinary.advisories.length,0);assert.equal(ordinary.offerings[0].invalidGrantCount,1);
});

test("section capacity is an optional bounded planning target, not a verified count on conflicting or compatibility records",()=>{
 const {sectionCapacity,capacityComparison}=require("../functions/school-academics.js");
 assert.equal(sectionCapacity(null),null);assert.equal(sectionCapacity(15),15);assert.equal(sectionCapacity(120),120);
 for(const value of [0,1,14,121,1000,-1,15.5,"40",true,{},[]])assert.throws(()=>sectionCapacity(value),/whole number/);
 const section={plannedCapacity:40};
 assert.deepEqual(capacityComparison(section,38,0,true,0),{plannedCapacity:40,capacityState:"below_target",remainingPlaces:2});
 assert.equal(capacityComparison(section,40,0,true,0).capacityState,"at_target");
 assert.deepEqual(capacityComparison(section,43,0,true,0),{plannedCapacity:40,capacityState:"over_target",remainingPlaces:-3});
 for(const args of [[43,1,true,0],[43,0,false,0],[43,0,true,1],[null,0,true,0]])assert.equal(capacityComparison(section,...args).remainingPlaces,null);
 assert.equal(capacityComparison({},0,0,true,0).capacityState,"not_set");assert.equal(capacityComparison({plannedCapacity:"40"},0,0,true,0).capacityState,"invalid_target");
});


test("legacy out-of-range capacity targets require correction rather than silent clamping",()=>{
 const {capacityComparison}=require("../functions/school-academics.js");
 for(const plannedCapacity of [1,14,121,1000])assert.deepEqual(capacityComparison({plannedCapacity},40,0,true,0),{plannedCapacity:null,capacityState:"invalid_target",remainingPlaces:null});
 const backend=readFileSync(new URL("../functions/school-academics.js",import.meta.url),"utf8");
 const html=readFileSync(new URL("../school-academic-structure.html",import.meta.url),"utf8");
 assert.match(html,/name="plannedCapacity" type="number" min="15" max="120"/);
 assert.match(backend,/Population review authority changed/);
});


test("adviser coverage verifies year-wide uniqueness and active teacher membership before displaying period population",()=>{
 const {sectionAdviserCoverage,rowKey,sectionGradeDistribution}=require("../functions/school-academics.js");
 const scope={schoolId:"s",yearId:"y",canonical:true,invalidRows:0};
 const section=(sectionId,population,extra={})=>({sectionId,gradeLevel:"9",population,verifiedPeople:population,reviewCount:0,...extra});
 const grant=(sectionId,teacherUid,extra={})=>({id:rowKey("y",sectionId,teacherUid),schoolId:"s",yearId:"y",sectionId,teacherUid,status:"active",...extra});
 const members=[{id:"t",schoolId:"s",roles:["teacher"],status:"active"},{id:"u",schoolId:"s",roles:["teacher"],status:"inactive"}];
 const sections=[section("a",20),section("b",40),section("c",30)];
 const args={...scope,sections,members,grants:[grant("a","t"),grant("b","u")]};
 const rows=sectionAdviserCoverage(args);
 assert.deepEqual(rows.map(row=>[row.adviserState,row.advisoryPopulation]),[["assigned",20],["review_required",null],["unassigned",null]]);
 assert.equal(sectionAdviserCoverage({...args,grants:[...args.grants,grant("other-program","t")]} )[0].adviserState,"review_required");
 assert.equal(sectionAdviserCoverage({...args,grants:[grant("a","t",{id:"invalid"})]})[0].adviserState,"review_required");
 assert.equal(sectionAdviserCoverage({...args,canonical:false})[0].advisoryPopulation,null);
 assert.equal(sectionAdviserCoverage({...args,invalidRows:1})[0].advisoryPopulation,null);
 assert.deepEqual(sectionGradeDistribution(sections,scope),[{gradeLevel:"9",sectionCount:3,state:"comparable",minPopulation:20,maxPopulation:40,populationSpread:20}]);
 assert.deepEqual(sectionGradeDistribution([section("a",20),section("b",40,{reviewCount:1})],scope),[{gradeLevel:"9",sectionCount:2,state:"review_required",minPopulation:null,maxPopulation:null,populationSpread:null}]);
});
