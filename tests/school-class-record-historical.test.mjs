import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
const {HISTORICAL_SOURCE,historicalSubjectMatches,historicalSections,historicalMapping,verifiedHistoricalSectionMapping,mappingMatches,projectedGrade,
  resolveHistoricalRoster,historicalPublishedGrades,historicalManualScore,historicalManualEligible}=require("../functions/school-class-record-historical.js");
const {cleanColumns,matchesAssessmentTitle,canDiscloseAssessmentSource,legacyRepositoryDeploymentSections,legacyRepositoryMetadataCandidate,exactAssessmentSearchId,exactCustodyCandidate}=require("../functions/school-class-record.js");
const schoolId="mcs-manila",offeringId="offering-q3",ownerUid="teacher1";
const offering={schoolId,yearId:"year",termId:"q3",sectionId:"section",subjectId:"subject"};
const labels={yearName:"2026-2027",termName:"Quarter 3",sectionName:"Section A",subjectName:"Computer Programming"};
const task={ownerUid,subject:"Computer Programming",deployments:[{section:"Section A"}],maxScore:20};
const args={task,taskId:"legacy-task",schoolId,ownerUid,offering,offeringId,labels};
const mapping=historicalMapping(args);
const row={studentId:"old_student",taskId:"legacy-task",section:"Section A",published:true,score:17,maxScore:20,gradeVersion:3};
const column={columnId:"col1",kind:"assessment",taskId:"legacy-task",assessmentSource:HISTORICAL_SOURCE,
  label:"Historical activity",category:"Performance Task",maxPoints:20,historicalMapping:mapping};
test("earlier assessment title finder recognizes Mini PETA variants without unrelated matches",()=>{
  assert.equal(matchesAssessmentTitle("Mini PETA 1","Mini PETA #1 — UI/XML"),true);
  assert.equal(matchesAssessmentTitle("UI XML","Mini PETA 1: UI / XML"),true);
  assert.equal(matchesAssessmentTitle("Mini PETA 1","Mini PETA 2 — UI/XML"),false);
  assert.equal(matchesAssessmentTitle("Mini PETA 1","Mini PETA 10 — UI/XML"),false);
  assert.equal(matchesAssessmentTitle("UI/XML","Q3 Mini PETA — UI Interaction"),false);
  assert.equal(matchesAssessmentTitle("", "Mini PETA 1"),false);
  assert.equal(matchesAssessmentTitle("@@", "Mini PETA 1"),false);
});
test("earlier assessment source search cannot disclose another teacher or school",()=>{
  const school={schoolId,ownerUid,reviewerUid:"different-reviewer"};
  assert.equal(canDiscloseAssessmentSource("school_assessment",school,schoolId,ownerUid),true);
  assert.equal(canDiscloseAssessmentSource("school_assessment",school,schoolId,"different-reviewer"),true);
  assert.equal(canDiscloseAssessmentSource("school_assessment",school,schoolId,"stranger"),false);
  assert.equal(canDiscloseAssessmentSource("school_assessment",school,"other-school",ownerUid),false);
  assert.equal(canDiscloseAssessmentSource("imported_blueprint",school,schoolId,ownerUid),true);
  assert.equal(canDiscloseAssessmentSource("imported_blueprint",school,schoolId,"different-reviewer"),false);
  assert.equal(canDiscloseAssessmentSource("original_assessment",task,schoolId,ownerUid),true);
  assert.equal(canDiscloseAssessmentSource("original_assessment",task,"other-school",ownerUid),false);
  assert.equal(canDiscloseAssessmentSource("original_assessment",{...task,schoolId:"other-school"},schoolId,ownerUid),false);
  assert.equal(canDiscloseAssessmentSource("original_assessment",task,schoolId,"stranger"),false);
  assert.equal(canDiscloseAssessmentSource("unknown",school,schoolId,ownerUid),false);
});

test("pre-owner Repository Management assessments are diagnosable only with verified original student sections",()=>{
  // The Oct 2026 v1 author saved title/targetSections/createdAt but no
  // ownerUid, subject or maxScore. This source may not be graded or linked.
  const v1={
    title:"Mini PETA #1 — UI/XML",
    targetSections:["11 TechPro - St. Carlo Acutis"],
    type:"Mini PETA"
  };
  const section="11 techpro - st. carlo acutis";
  const verified=new Map([[section,new Set(["person1","person2"])]]);
  const args={task:v1,schoolId,titleQuery:"Mini PETA 1",
    originalSectionPeople:verified,rosterSize:35,currentTeacherUid:ownerUid};
  assert.deepEqual(legacyRepositoryDeploymentSections(v1),["11 TechPro - St. Carlo Acutis"]);
  const match=legacyRepositoryMetadataCandidate(args);
  assert.equal(match.title,v1.title);
  assert.equal(match.maximum,null);
  assert.equal(match.originalOwnerStatus,"owner_not_recorded");
  assert.deepEqual(match.originalSections,["11 TechPro - St. Carlo Acutis"]);
  assert.equal(legacyRepositoryMetadataCandidate({...args,task:{...v1,schoolId:"another-school"}}),null);
  assert.equal(legacyRepositoryMetadataCandidate({...args,titleQuery:"Mini PETA 2"}),null);
  assert.equal(legacyRepositoryMetadataCandidate({...args,task:{...v1,ownerUid}}),null);
  assert.equal(legacyRepositoryMetadataCandidate({...args,task:{...v1,deployments:[],targetSections:[]}}),null,
    "undelivered preparation resources cannot appear in diagnostics");
  assert.equal(legacyRepositoryMetadataCandidate({...args,originalSectionPeople:
    new Map([[section,new Set(["person1"])]])}),null,"one student cannot identify a cohort of 35");
  assert.equal(legacyRepositoryMetadataCandidate({...args,originalSectionPeople:
    new Map([["another section",new Set(["person1","person2"])]])}),null);
  assert.equal(legacyRepositoryMetadataCandidate({...args,task:{...v1,schemaVersion:3}}),null);
});
test("legacy diagnostic never confuses different historical owners with teacher authorization",()=>{
  const legacy={
    title:"Mini PETA 1 — XML",
    deployments:[{section:"11 TechPro - St. Carlo Acutis"}],
    ownerUid:"older_login_uid"
  };
  const section=new Map([["11 techpro - st. carlo acutis",new Set(["p1","p2"])]]);
  const input={task:legacy,schoolId,titleQuery:"Mini PETA 1",
    originalSectionPeople:section,rosterSize:35,currentTeacherUid:ownerUid};
  const found=legacyRepositoryMetadataCandidate(input);
  assert.equal(found.originalOwnerStatus,"different_account");
  assert.equal(found.title,legacy.title);
  assert.equal(found.ownerUid,undefined,"historical owner IDs must never be disclosed in diagnostic summaries");
  assert.equal(found.canGrade,undefined,"candidate metadata is not a grade permission");
  assert.equal(legacyRepositoryMetadataCandidate({...input,schoolId:"another-school"}),null);
  assert.equal(legacyRepositoryMetadataCandidate({...input,task:{...legacy,ownerUid:ownerUid}}),null);
  assert.equal(legacyRepositoryMetadataCandidate({...input,task:{...legacy,deployments:[]}}),null);
});

test("historical link needs the original owner, verified school, section, subject and explicit period",()=>{
  assert.equal(mapping.termId,"q3");
  assert.equal(historicalMapping({...args,schoolId:"school-b"}),null);
  assert.equal(historicalMapping({...args,task:{...task,schoolId:"school-b"}}),null);
  assert.equal(historicalMapping({...args,ownerUid:"other"}),null);
  assert.equal(historicalMapping({...args,labels:{...labels,sectionName:"Section B"}}),null);
  assert.equal(historicalMapping({...args,labels:{...labels,subjectName:"Different subject"}}),null);
  assert.equal(historicalMapping({...args,labels:{...labels,termName:""}}),null);
  assert.equal(mappingMatches(mapping,schoolId,offeringId,{...offering,termId:"q2"}),false);
});
test("historical generic course title maps narrowly to official Computer Programming 1/2",()=>{
  for(const subject of ["Computer Programming","Computer Programming 1","Computer Programming 2","computer programming i"," COMPUTER   PROGRAMMING II "])
    assert.equal(historicalSubjectMatches("Computer Programming",subject),true,subject);
  for(const subject of ["Computer Science","Computer Programming 3","Computer Programming Advanced","Computer Programming 2 Laboratory","Computer Programming 2 / Science",""])
    assert.equal(historicalSubjectMatches("Computer Programming",subject),false,subject);
  assert.equal(historicalSubjectMatches("Computer Programming 1","Computer Programming 2"),false);
  assert.equal(historicalSubjectMatches("Science","Computer Programming 2"),false);
  const officialCourse={...args,labels:{...labels,subjectName:"Computer Programming 2"}};
  assert.ok(historicalMapping(officialCourse),"verified owner/section may use the known legacy catalog alias");
  assert.equal(historicalMapping({...officialCourse,ownerUid:"unrelated-owner"}),null);
  assert.equal(historicalMapping({...officialCourse,schoolId:"unrelated-school"}),null);
  assert.equal(historicalMapping({...officialCourse,labels:{...officialCourse.labels,sectionName:"another section"}}),null);
});

test("the original section is never guessed from a different SIS label",()=>{
  const moved={...task,deployments:[{section:"Original Grade 12 - St. Peter"}]};
  assert.deepEqual(historicalSections(moved),["Original Grade 12 - St. Peter"]);
  assert.equal(historicalMapping({...args,task:moved}),null);
  assert.equal(historicalMapping({...args,task:moved,sourceSectionName:"Original Grade 12 - St. Peter"}),null);
  assert.equal(historicalMapping({...args,task:moved,sourceSectionName:"Another Grade 12",verifiedSection:true}),null);
  const verified=historicalMapping({...args,task:moved,
    sourceSectionName:"Original Grade 12 - St. Peter",verifiedSection:true});
  assert.equal(verified.sectionName,"Original Grade 12 - St. Peter");
  assert.equal(verified.offeringSectionName,"Section A");
});
test("section remapping requires multiple uniquely verified student identities from the original class",async()=>{
  const oldSection="Original Grade 12 - St. Peter";
  const moved={...task,deployments:[{section:oldSection}]};
  const canonicalRoster=[
    {personId:"p1",authUid:"u1",legacyStudentIds:["old1"]},
    {personId:"p2",authUid:"u2",legacyStudentIds:["old2"]},
    {personId:"p3",authUid:"u3",legacyStudentIds:["old3"]},
    {personId:"p4",authUid:"u4",legacyStudentIds:["old4"]},
    {personId:"p5",authUid:"u5",legacyStudentIds:["old5"]},
    {personId:"p6",authUid:"u6",legacyStudentIds:["old6"]}
  ];
  const rows=new Map([["old1",{section:oldSection}],["old2",{section:oldSection}],
    ["old3",{section:"Another Section"}],["old4",{section:"Another Section"}]]);
  const db={doc:path=>({path}),getAll:async(...refs)=>refs.map(ref=>{
    const value=rows.get(ref.path.split("/").at(-1));
    return {exists:Boolean(value),data:()=>value};
  })};
  const input={db,schoolId,roster:canonicalRoster,task:moved,taskId:"legacy-task",ownerUid,
    offering,offeringId,labels,sourceSectionName:oldSection};
  const verified=await verifiedHistoricalSectionMapping(input);
  assert.equal(verified.sectionName,oldSection);
  assert.equal(verified.identityProof,"original_student_section");
  assert.equal(verified.identityVerifiedCount,2);
  rows.delete("old2");
  assert.equal(await verifiedHistoricalSectionMapping(input),null);
  assert.equal(await verifiedHistoricalSectionMapping({...input,schoolId:"foreign-school"}),null);
  assert.equal(await verifiedHistoricalSectionMapping({...input,ownerUid:"different-owner"}),null);
  assert.equal(await verifiedHistoricalSectionMapping({...input,sourceSectionName:"Unknown Section"}),null);
  const ambiguous=[{personId:"p1",authUid:"u1",legacyStudentIds:["old1"]},
    {personId:"p2",authUid:"u2",legacyStudentIds:["old1"]},...canonicalRoster.slice(2)];
  assert.equal(await verifiedHistoricalSectionMapping({...input,roster:ambiguous}),null);
});
test("section-verified historical grades still read only the original publication and section",async()=>{
  const oldSection="Original Grade 12 - St. Peter";
  const original={...task,deployments:[{section:oldSection}]};
  const verified=historicalMapping({...args,task:original,sourceSectionName:oldSection,verifiedSection:true});
  const sourceColumn={...column,historicalMapping:verified};
  const saved=new Map([
    ["assessments/legacy-task",original],
    ["student_grades/old_student_legacy-task",{...row,section:oldSection}]
  ]);
  const db={doc:path=>({path,get:async()=>({exists:saved.has(path),data:()=>saved.get(path)})}),
    getAll:async(...refs)=>Promise.all(refs.map(ref=>ref.get()))};
  const roster=[{personId:"p1",authUid:"u1",legacyStudentIds:["old_student"]}];
  const input={db,schoolId,offering,offeringId,columns:[sourceColumn],roster};
  assert.equal((await historicalPublishedGrades(input))[0].awarded,17);
  saved.set("student_grades/old_student_legacy-task",{...row,section:"Section A"});
  assert.deepEqual(await historicalPublishedGrades(input),[]);
});

test("a different original subject requires explicit teacher attestation AND verified original students",async()=>{
  const original={...task,subject:"Legacy Computer Programming II"};
  const previous={...args,task:original};
  assert.equal(historicalMapping(previous),null,"a mismatched subject cannot auto-link");
  assert.equal(await verifiedHistoricalSectionMapping({
    db:{},schoolId,roster:[],task:original,taskId:"legacy-task",ownerUid,
    offering,offeringId,labels,sourceSectionName:"Section A"}),null);
  const roster=[{personId:"p1",authUid:"u1",legacyStudentIds:["old1"]},
    {personId:"p2",authUid:"u2",legacyStudentIds:["old2"]},
    {personId:"p3",authUid:"u3",legacyStudentIds:["old3"]}];
  const rows=new Map([["old1",{section:"Section A"}],["old2",{section:"Section A"}]]);
  const db={doc:path=>({path}),getAll:async(...refs)=>refs.map(ref=>{
    const data=rows.get(ref.path.split("/").at(-1));
    return {exists:Boolean(data),data:()=>data};
  })};
  const options={db,schoolId,roster,task:original,taskId:"legacy-task",ownerUid,
    offering,offeringId,labels,sourceSectionName:"Section A"};
  assert.equal(await verifiedHistoricalSectionMapping(options),null);
  assert.equal(await verifiedHistoricalSectionMapping({...options,confirmOriginalSubject:"Another Subject"}),null);
  assert.equal(await verifiedHistoricalSectionMapping({...options,ownerUid:"other",confirmOriginalSubject:original.subject}),null);
  assert.equal(await verifiedHistoricalSectionMapping({...options,schoolId:"other-school",confirmOriginalSubject:original.subject}),null);
  const mapped=await verifiedHistoricalSectionMapping({...options,confirmOriginalSubject:original.subject});
  assert.equal(mapped.subjectProof,"teacher_confirmed_original_subject_with_roster");
  assert.equal(mapped.originalSubjectName,original.subject);
  assert.equal(mapped.identityVerifiedCount,2);
  const padded={...original,subject:"  "+original.subject+"  "};
  const paddedMap=await verifiedHistoricalSectionMapping({
    ...options,task:padded,confirmOriginalSubject:original.subject
  });
  assert.equal(paddedMap?.originalSubjectName,original.subject,
    "whitespace in legacy subject labels does not invalidate an explicit exact confirmation");
  rows.delete("old2");
  assert.equal(await verifiedHistoricalSectionMapping({...options,confirmOriginalSubject:original.subject}),null,
    "one student among three is below the minimum verified-person threshold");
});
test("subject-reviewed grades remain restricted to the original source subject, student and publication",async()=>{
  const original={...task,subject:"Legacy Computer Programming II"};
  const mapped={...historicalMapping({...args,task:original,verifiedSubject:true}),
    identityProof:"original_student_section",identityVerifiedCount:2,
    subjectProof:"teacher_confirmed_original_subject_with_roster"};
  const sourceColumn={...column,historicalMapping:mapped};
  const records=new Map([["assessments/legacy-task",original],["student_grades/old_student_legacy-task",row]]);
  const db={doc:path=>({path,get:async()=>({exists:records.has(path),data:()=>records.get(path)})}),
    getAll:async(...refs)=>Promise.all(refs.map(ref=>ref.get()))};
  const roster=[{personId:"p1",authUid:"u1",legacyStudentIds:["old_student"]}];
  const input={db,schoolId,offeringId,offering,columns:[sourceColumn],roster};
  assert.equal((await historicalPublishedGrades(input))[0].awarded,17);
  records.set("assessments/legacy-task",{...original,subject:"Changed after assignment"});
  assert.deepEqual(await historicalPublishedGrades(input),[]);
  records.set("assessments/legacy-task",original);
  records.set("student_grades/old_student_legacy-task",{...row,published:false});
  assert.deepEqual(await historicalPublishedGrades(input),[]);
  records.set("student_grades/old_student_legacy-task",{...row,section:"Foreign Section"});
  assert.deepEqual(await historicalPublishedGrades(input),[]);
  const fakeMapping={...mapped,subjectProof:null};
  records.set("student_grades/old_student_legacy-task",row);
  assert.deepEqual(await historicalPublishedGrades({...input,columns:[{...sourceColumn,historicalMapping:fakeMapping}]}),[]);
});

test("layout stores only server-generated mapping and rejects unconfirmed or duplicate historical links",()=>{
  const available=new Map([[HISTORICAL_SOURCE+":legacy-task",{sourceType:HISTORICAL_SOURCE,taskId:"legacy-task",
    title:"Original task",maxPoints:20,linkable:true,historicalMapping:mapping}]]);
  assert.throws(()=>cleanColumns([column],available),/Confirm the selected academic year/);
  const confirmed={...column,confirmHistoricalOffering:offeringId,historicalMapping:{schoolId:"school-b"}};
  const result=cleanColumns([confirmed],available)[0];
  assert.deepEqual(result.historicalMapping,mapping);
  assert.equal("confirmHistoricalOffering" in result,false);
  assert.throws(()=>cleanColumns([confirmed,{...confirmed,columnId:"col2",assessmentSource:"legacy_personalized"}],available),/same assessment/);
  assert.deepEqual(cleanColumns([{...result,label:"Updated"}],new Map(),[result])[0].historicalMapping,mapping);
});
test("only published original grade rows with exact learner, assessment and section are projected",()=>{
  const query={taskId:"legacy-task",studentId:"old_student",sectionName:"Section A"};
  assert.equal(projectedGrade(row,query).awarded,17);
  assert.equal(projectedGrade({...row,score:0},query).awarded,0);
  for(const patch of [{published:false},{taskId:"another"},{studentId:"another"},{section:"Section B"},{score:null},{score:21},{score:-1}])
    assert.equal(projectedGrade({...row,...patch},query),null);
});
test("ambiguous canonical legacy IDs cannot attach scores to two roster people",async()=>{
  const roster=[{personId:"p1",authUid:"u1",legacyStudentIds:["same","unique"]},
    {personId:"p2",authUid:"u2",legacyStudentIds:["same"]}];
  const mapped=await resolveHistoricalRoster({db:{},schoolId,roster});
  assert.equal(mapped.has("same"),false);
  assert.equal(mapped.get("unique"),"p1");
});
test("original read-through never reads unrelated legacy grades or creates a duplicate grade",async()=>{
  const reads=[],records=new Map([["assessments/legacy-task",task],["student_grades/old_student_legacy-task",row],
    ["student_grades/other_student_legacy-task",{...row,studentId:"other_student",section:"Section B"}]]);
  const db={doc:path=>({path,get:async()=>{reads.push(path);return {exists:records.has(path),data:()=>records.get(path)};}}),
    getAll:async(...refs)=>Promise.all(refs.map(ref=>ref.get()))};
  const roster=[{personId:"person1",authUid:"new_uid",legacyStudentIds:["old_student"]},
    {personId:"person2",authUid:"uid2",legacyStudentIds:["other_student"]}];
  const input={db,schoolId,offeringId,offering,columns:[column],roster};
  const results=await historicalPublishedGrades(input);
  assert.equal(results.length,1);
  assert.equal(results[0].personId,"person1");
  assert.equal(results[0].awarded,17);
  assert.deepEqual(reads,["assessments/legacy-task","student_grades/old_student_legacy-task","student_grades/other_student_legacy-task"]);
  reads.length=0;
  assert.deepEqual(await historicalPublishedGrades({...input,schoolId:"school-b"}),[]);
  assert.deepEqual(await historicalPublishedGrades({...input,offering:{...offering,termId:"q2"}}),[]);
  assert.deepEqual(reads,[]);
  records.set("student_grades/old_student_legacy-task",{...row,published:false});
  assert.deepEqual(await historicalPublishedGrades(input),[]);
});

test("historical private grade preview is owner-only and never becomes a published result",async()=>{
  const records=new Map([["assessments/legacy-task",task],
    ["student_grades/old_student_legacy-task",{...row,published:false}]]);
  const db={doc:path=>({path,get:async()=>({exists:records.has(path),data:()=>records.get(path)})}),
    getAll:async(...refs)=>Promise.all(refs.map(ref=>ref.get()))};
  const roster=[{personId:"p1",authUid:"u1",legacyStudentIds:["old_student"]}];
  const input={db,schoolId,offeringId,offering,columns:[column],roster};
  const diagnostics=[];
  assert.deepEqual(await historicalPublishedGrades({...input,diagnosticRows:diagnostics,viewerUid:ownerUid}),[]);
  assert.deepEqual(diagnostics,[{columnId:column.columnId,personId:"p1",status:"private_draft",awarded:17,total:20}]);
  const other=[];
  assert.deepEqual(await historicalPublishedGrades({...input,diagnosticRows:other,viewerUid:"other-teacher"}),[]);
  assert.equal(other[0].status,"missing_grade");
  assert.equal(other[0].awarded,undefined);
  assert.deepEqual(await historicalPublishedGrades(input),[]);
  records.set("student_grades/old_student_legacy-task",row);
  const published=[];
  assert.equal((await historicalPublishedGrades({...input,diagnosticRows:published,viewerUid:ownerUid}))[0].awarded,17);
  assert.equal(published[0].status,"published");
});
test("earlier grade IDs and omitted legacy section/maximum are recovered only with original evidence",async()=>{
  const old={...row,section:null,maxScore:null};
  const records=new Map([["assessments/legacy-task",task],
    ["assessment_evidence/old_student_legacy-task",{assessmentId:"legacy-task",studentId:"old_student",section:"Section A"}]]);
  let candidates=[old,{...row,studentId:"foreign_student"}];
  const db={doc:path=>({path,get:async()=>({exists:records.has(path),data:()=>records.get(path)})}),
    getAll:async(...refs)=>Promise.all(refs.map(ref=>ref.get())),
    collection:name=>({where:(field,op,value)=>{assert.equal(name,"student_grades");assert.equal(field,"taskId");assert.equal(value,"legacy-task");
      return {limit:()=>({get:async()=>({size:candidates.length,docs:candidates.map(data=>({data:()=>data}))})})};}})};
  const roster=[{personId:"p1",authUid:"u1",legacyStudentIds:["old_student"]}];
  const input={db,schoolId,offeringId,offering,columns:[column],roster};
  const output=await historicalPublishedGrades(input);
  assert.equal(output.length,1);assert.equal(output[0].awarded,17);assert.equal(output[0].total,20);
  records.set("assessment_evidence/old_student_legacy-task",{assessmentId:"legacy-task",studentId:"foreign_student",section:"Section A"});
  const missing=[];
  assert.deepEqual(await historicalPublishedGrades({...input,diagnosticRows:missing,viewerUid:ownerUid}),[]);
  assert.equal(missing[0].status,"section_mismatch");
  candidates=[row,{...row,score:18}];
  const ambiguous=[];
  assert.deepEqual(await historicalPublishedGrades({...input,diagnosticRows:ambiguous,viewerUid:ownerUid}),[]);
  assert.equal(ambiguous[0].status,"ambiguous_grade");
  candidates=[row];
  records.set("student_grades/old_student_legacy-task",{...row,published:false});
  assert.deepEqual(await historicalPublishedGrades(input),[],"canonical private grade must not be replaced by an older published row");
});
test("unmapped historical learners are diagnosed without manufacturing zero scores",async()=>{
  const db={doc:path=>({get:async()=>({exists:path==="assessments/legacy-task",data:()=>task})})};
  const diagnostics=[];
  const results=await historicalPublishedGrades({db,schoolId,offeringId,offering,columns:[column],
    roster:[{personId:"p1",authUid:""}],diagnosticRows:diagnostics,viewerUid:ownerUid});
  assert.deepEqual(results,[]);
  assert.equal(diagnostics[0].status,"identity_unmapped");
  assert.equal(diagnostics[0].awarded,undefined);
});

test("legacy migration accepts saved historical numeric grades without changing publication",async()=>{
  const privateRow={...row,published:false,reviewRequired:true};
  const records=new Map([["assessments/legacy-task",task],["student_grades/old_student_legacy-task",privateRow]]);
  const db={doc:path=>({path,get:async()=>({exists:records.has(path),data:()=>records.get(path)})}),
    getAll:async(...refs)=>Promise.all(refs.map(ref=>ref.get()))};
  const roster=[{personId:"p1",authUid:"u1",legacyStudentIds:["old_student"]}];
  const input={db,schoolId,offeringId,offering,columns:[column],roster};
  const diagnostics=[];
  const accepted=await historicalPublishedGrades({...input,acceptSavedLegacy:true,diagnosticRows:diagnostics,viewerUid:ownerUid});
  assert.equal(accepted[0].awarded,17);
  assert.equal(accepted[0].legacyAccepted,true);
  assert.equal(diagnostics[0].status,"legacy_accepted");
  assert.equal(privateRow.published,false);
  assert.deepEqual(await historicalPublishedGrades(input),[],"student/default path remains published-only");
  assert.deepEqual(await historicalPublishedGrades({...input,acceptSavedLegacy:false}),[],"strict school mode");
  assert.deepEqual(await historicalPublishedGrades({...input,schoolId:"other-school",acceptSavedLegacy:true}),[]);
  assert.deepEqual(await historicalPublishedGrades({...input,columns:[{...column,assessmentSource:"school"}],acceptSavedLegacy:true}),[]);
  records.set("student_grades/old_student_legacy-task",{...privateRow,pending:2});
  assert.deepEqual(await historicalPublishedGrades({...input,acceptSavedLegacy:true}),[],"unresolved rubric points are not a completed score");
  records.set("student_grades/old_student_legacy-task",{...privateRow,score:0});
  assert.equal((await historicalPublishedGrades({...input,acceptSavedLegacy:true}))[0].awarded,0);
  records.set("student_grades/old_student_legacy-task",{...privateRow,published:true});
  const published=await historicalPublishedGrades({...input,acceptSavedLegacy:true});
  assert.equal(published[0].legacyAccepted,undefined);
});


test("exact assessment ID lookup preserves Firestore case and rejects path injection",()=>{
  assert.equal(exactAssessmentSearchId("AbCdEfGhIjKlMnOpQrSt"),"AbCdEfGhIjKlMnOpQrSt");
  assert.equal(exactAssessmentSearchId("id: Legacy-MP1"),"Legacy-MP1");
  assert.equal(exactAssessmentSearchId("Q3 Mini PETA 1"),"");
  assert.throws(()=>exactAssessmentSearchId("id: ../assessments"));
  assert.throws(()=>exactAssessmentSearchId("id: __private__"));
});
test("exact custody discovery requires verified class cohort and original grade evidence",async()=>{
  const assessmentId="AbCdEfGhIjKlMnOpQrSt",schoolId="mcs-manila";
  const task={ownerUid:"legacy-admin",ownershipBasis:"legacy-administrator-custody-not-original-author",
    title:"Original UI/XML",schemaVersion:2,maxScore:20,deployments:[{section:"St. Philip"}]};
  const identities=new Map([["s1","p1"],["s2","p2"]]);
  const records=[{taskId:assessmentId,studentId:"s1",score:0}];
  const db={doc:path=>path,getAll:async(...paths)=>paths.map(()=>({exists:true,data:()=>({section:"St. Philip"})})),
    collection:name=>({where:()=>({limit:()=>({get:async()=>({size:name==="student_grades"?records.length:0,
      docs:name==="student_grades"?records.map(row=>({data:()=>row})):[]})})})})};
  const opts={db,schoolId,assessmentId,task,identities,rosterSize:6};
  assert.equal((await exactCustodyCandidate(opts)).assessmentId,assessmentId);
  assert.equal(await exactCustodyCandidate({...opts,rosterSize:9}),null);
  assert.equal(await exactCustodyCandidate({...opts,schoolId:"other-school"}),null);
  assert.equal(await exactCustodyCandidate({...opts,task:{...task,ownershipBasis:""}}),null);
  records.length=0;
  assert.equal(await exactCustodyCandidate(opts),null);
});


test("exact ID discovery for a sectionless source requires assessment-specific proof for enough distinct roster people",async()=>{
 const schoolId="mcs-manila",assessmentId="ExampleLegacyId",identities=new Map([["s1","p1"],["s2","p2"],["s3","p3"]]);
 const task={title:"Original UI/XML",ownerUid:"old-admin",ownershipBasis:"legacy-administrator-custody",maxScore:20};
 const grades=[{taskId:assessmentId,studentId:"s1",score:0},{taskId:assessmentId,studentId:"s2",score:19}];
 const db={collection:name=>({where:()=>({limit:()=>({get:async()=>({size:name==="student_grades"?grades.length:0,
   docs:name==="student_grades"?grades.map(row=>({data:()=>row})):[]})})})})};
 const input={db,schoolId,assessmentId,task,identities,rosterSize:6};
 const match=await exactCustodyCandidate(input);
 assert.equal(match.sectionProof,"assessment_student_identity");assert.deepEqual(match.originalSections,[]);
 assert.equal(await exactCustodyCandidate({...input,rosterSize:9}),null);
 grades[1].studentId="s1";
 assert.equal(await exactCustodyCandidate(input),null);
});


test("Class Record recovers exact-ID activity grades only when the primary grade is absent",async()=>{
 const records=new Map([["assessments/legacy-task",task]]);
 let activityRows=[{...row,published:false,score:0},{...row,studentId:"other",score:12},{...row,taskId:undefined,activity:"same title"}];
 const db={doc:path=>({path,get:async()=>({exists:records.has(path),data:()=>records.get(path)})}),
  getAll:async(...refs)=>Promise.all(refs.map(ref=>ref.get())),
  collection:name=>({where:()=>({limit:()=>({get:async()=>{
   const rows=name==="activity_grades"?activityRows:[];return {size:rows.length,docs:rows.map(data=>({data:()=>data}))};
  }})})})};
 const roster=[{personId:"p1",authUid:"u1",legacyStudentIds:["old_student"]}];
 const input={db,schoolId,offeringId,offering,columns:[column],roster,acceptSavedLegacy:true};
 const results=await historicalPublishedGrades(input);
 assert.equal(results.length,1);assert.equal(results[0].awarded,0);
 assert.equal(results[0].legacyAccepted,true);
 assert.deepEqual(await historicalPublishedGrades({...input,acceptSavedLegacy:false}),[]);
 records.set("student_grades/old_student_legacy-task",{...row,published:false,score:15});
 assert.equal((await historicalPublishedGrades(input))[0].awarded,15);
 records.set("student_grades/old_student_legacy-task",{...row,score:null});
 assert.deepEqual(await historicalPublishedGrades(input),[]);
 records.delete("student_grades/old_student_legacy-task");
 activityRows=[row,{...row,score:18}];
 assert.deepEqual(await historicalPublishedGrades(input),[]);
 activityRows=[row,{...row,score:null}];
 assert.deepEqual(await historicalPublishedGrades(input),[],"invalid duplicates must not be silently ignored");
 activityRows=[{...row,schoolId:"foreign-school"}];
 assert.deepEqual(await historicalPublishedGrades(input),[],"foreign school rows are not projected");
});
test("sectionless custody can discover exact earlier student receipt and activity grade proof",async()=>{
 const assessmentId="OriginalLegacy",schoolId="mcs-manila",sha="a".repeat(40);
 const task={title:"Original UI/XML",ownerUid:"old-admin",ownershipBasis:"legacy-administrator-custody",maxScore:20};
 const receipt={studentId:"s1",assessmentId,submittedByUid:"old-uid",revisionSha:sha,repoUrl:"https://github.com/learner/project",section:"A",submittedAt:{toMillis:()=>1000}};
 const collections={student_submissions:[{id:"s1_"+assessmentId+"_"+sha,data:()=>receipt}],activity_grades:[{data:()=>({taskId:assessmentId,studentId:"s2",score:0,maxScore:20})}]};
 const db={collection:name=>({where:()=>({limit:()=>({get:async()=>({size:(collections[name]||[]).length,docs:collections[name]||[]})})})})};
 const identities=new Map([["s1","p1"],["s2","p2"]]);
 const input={db,schoolId,assessmentId,task,identities,rosterSize:4};
 assert.equal((await exactCustodyCandidate(input)).sectionProof,"assessment_student_identity");
 receipt.revisionSha="invalid";
 assert.equal(await exactCustodyCandidate(input),null);
});

test("grade-backed search finds an ownerless original Mini PETA #1 despite other owned sources",async()=>{
 const {findGradeBackedOriginalSources,matchesOriginalTitle,validHistoricalScore}=
   require("../functions/school-legacy-source-discovery.js");
 assert.equal(matchesOriginalTitle("Q3 Mini Peta 1","Q3 Mini PETA #1 — Mobile UI/XML"),true);
 assert.equal(matchesOriginalTitle("Q3 Mini Peta 1","Q3 Mini PETA 10 — Another task"),false);
 assert.equal(validHistoricalScore({score:0,maxScore:20}),true);
 assert.equal(validHistoricalScore({score:null,maxScore:20}),false);
 assert.equal(validHistoricalScore({score:true,maxScore:20}),false);
 assert.equal(validHistoricalScore({score:21,maxScore:20}),false);
 const originals=new Map([
  ["legacy-mini-one",{title:"Q3 Mini PETA #1 — Mobile UI/XML",type:"Mini PETA",targetSections:[]}],
  ["legacy-mini-ten",{title:"Q3 Mini PETA #10 — Another task"}],
  ["legacy-private",{title:"Q3 Mini PETA #1 — Other teacher preparation",ownerUid:"private-teacher"}],
  ["legacy-other-school",{title:"Q3 Mini PETA #1 — Foreign school",schoolId:"other-school"}]
 ]);
 const grades=[
  {taskId:"legacy-mini-one",studentId:"s1",score:0,maxScore:20},
  {taskId:"legacy-mini-one",studentId:"s2",score:18,maxScore:20},
  {taskId:"legacy-mini-one",studentId:"s3",score:17,maxScore:20},
  {taskId:"legacy-mini-ten",studentId:"s1",score:10,maxScore:20},
  {taskId:"legacy-mini-ten",studentId:"s2",score:12,maxScore:20},
  {taskId:"legacy-private",studentId:"s1",score:19,maxScore:20},
  {taskId:"legacy-private",studentId:"s2",score:20,maxScore:20},
  {taskId:"legacy-other-school",studentId:"s1",score:12,maxScore:20},
  {taskId:"legacy-other-school",studentId:"s2",score:12,maxScore:20},
  {taskId:"orphan-task",studentId:"s1",score:10,maxScore:20},
  {taskId:"orphan-task",studentId:"s2",score:10,maxScore:20},
  {taskId:"legacy-mini-one",studentId:"unverified-other-school-learner",score:20,maxScore:20},
  {taskId:"legacy-mini-one",studentId:"s3",score:18,maxScore:20,schoolId:"foreign-school"}
 ];
 const db={
   collection:name=>({where:(field,op,ids)=>{
     assert.equal(name,"student_grades");assert.equal(field,"studentId");assert.equal(op,"in");
     assert.ok(ids.length<=10);
     return {limit:limit=>({get:async()=>{
       const rows=grades.filter(data=>ids.includes(data.studentId)).slice(0,limit);
       return {size:rows.length,docs:rows.map(data=>({data:()=>data}))};
     }})};
   }}),
   doc:path=>({get:async()=>{
     const data=originals.get(path.replace(/^assessments\//,""));
     return {exists:!!data,data:()=>data};
   }})
 };
 const identities=new Map([["s1","p1"],["s2","p2"],["s3","p3"]]);
 const found=await findGradeBackedOriginalSources({db,schoolId,titleQuery:"Mini PETA 1",identities,rosterSize:6,currentTeacherUid:"teacher1"});
 assert.deepEqual(found.candidates.map(row=>row.assessmentId),["legacy-mini-one"]);
 const adminFound=await findGradeBackedOriginalSources({db,schoolId,
   titleQuery:"Mini PETA 1",identities,rosterSize:6,currentTeacherUid:"teacher1",
   allowVerifiedTeacherOwned:true});
 assert.deepEqual(adminFound.candidates.map(row=>row.assessmentId).sort(),["legacy-mini-one","legacy-private"]);
 assert.equal(adminFound.candidates.find(row=>row.assessmentId==="legacy-private").originalOwnerStatus,
   "issued_teacher_owned_original");

 assert.equal(found.candidates[0].verifiedPeople,3);
 assert.equal(found.candidates[0].originalOwnerStatus,"owner_not_recorded");
 assert.equal(found.missingOriginalCount,1);
 assert.equal(found.candidates[0].task.ownerUid,undefined);
 assert.equal((await findGradeBackedOriginalSources({db,schoolId,titleQuery:"Mini PETA 10",identities,rosterSize:6})).candidates[0].assessmentId,"legacy-mini-ten");
 await assert.rejects(findGradeBackedOriginalSources({db,schoolId:"other-school",titleQuery:"Mini PETA 1",identities,rosterSize:6}));
 const weak=await findGradeBackedOriginalSources({db,schoolId,titleQuery:"Mini PETA 1",identities:new Map([["s1","p1"]]),rosterSize:6});
 assert.equal(weak.candidates.length,0,"one historical student cannot prove a six-learner cohort");
});
test("original grade-backed search is wired into both teacher Class Record and School Admin custody tools",()=>{
 const {readFileSync}=require("node:fs");
 const teacher=readFileSync("functions/school-class-record.js","utf8");
 const admin=readFileSync("functions/school-class-record-admin.js","utf8");
 const ui=readFileSync("js/school-admin/class-record-oversight.mjs","utf8");
 const html=readFileSync("school-class-records.html","utf8");
 assert.match(teacher,/findGradeBackedOriginalSources\(/);
 assert.match(teacher,/exactCustodyCandidate\(/);
 assert.doesNotMatch(teacher,/!\[\.\.\.found\.values\(\)\]\.some\(item=>item\.sourceType==="original_assessment"\)\)/);
 assert.match(admin,/input\.action==="find_legacy_custody_sources"/);
 assert.match(admin,/ctx\.platformOverride/);
 assert.match(admin,/const selfApproval=teacherUid===ctx\.uid/);
 assert.match(admin,/selfApprovalSourceReady=verifiedSelfApprovalSource\(ownershipProof,/);
 assert.doesNotMatch(admin,/anchor\.primaryTeacherUid===ctx\.uid\|\|/);
 assert.match(ui,/find_legacy_custody_sources/);
 assert.match(html,/id="cro-legacy-search-title"/);
 assert.match(html,/id="cro-legacy-search-results"/);
});

test("exact original ID can be inspected without a Primary Teacher or source-title match",()=>{
 const {readFileSync}=require("node:fs");
 const backend=readFileSync("functions/school-class-record-admin.js","utf8");
 const ui=readFileSync("js/school-admin/class-record-oversight.mjs","utf8");
 const markup=readFileSync("school-class-records.html","utf8");
 assert.match(backend,/input\.action==="inspect_legacy_custody_source"/);
 assert.match(backend,/db\.doc\("assessments\/"\+assessmentId\)\.get\(\)/);
 assert.match(backend,/ownerMatchesSignedInAdmin/);
 assert.match(backend,/!original\.exists\|\|!validOrigin\(original\.data\(\),ctx\.schoolId\)/);
 assert.match(backend,/input\.action==="find_legacy_custody_sources"/);
 assert.doesNotMatch(backend,/!offering\.exists\|\|offering\.data\(\)\.schoolId!==ctx\.schoolId\|\|[\s\S]{0,45}primaryTeacherUid\)/);
 assert.match(ui,/inspect_legacy_custody_source/);
 assert.match(ui,/renderExactOriginal\(result\)/);
 assert.match(markup,/Find original assessment by title or ID/);
 assert.doesNotMatch(markup,/aqcM5nWUUUlsktHz2HSj/,"do not hardcode the pilot teacher's assessment ID");
});

test("teacher-owned original ID is recoverable only with sufficient issued evidence from the verified class",async()=>{
 const schoolId="mcs-manila",assessmentId="IssuedPreV4MiniPeta1";
 const task={title:"Q3 Mini PETA 1 — Mobile App UI Prototype",ownerUID:"prior-teacher-account",
   maxScore:20,deployments:[{section:"St. Isidore of Seville"}]};
 const identities=new Map([["s1","p1"],["s2","p2"],["s3","p3"],["s4","p4"]]);
 const submissions=[
   {studentId:"s1",assessmentId,submittedAt:1710000000},
   {studentId:"s2",assessmentId,submittedAt:1710000000},
   {studentId:"s3",assessmentId,submittedAt:1710000000}
 ];
 const db={doc:path=>({path}),
   getAll:async(...ids)=>ids.map(()=>({exists:true,data:()=>({section:"St. Isidore of Seville"})})),
   collection:name=>({where:()=>({limit:()=>({get:async()=>{
     const rows=name==="assessment_evidence"?submissions:[];
     return {size:rows.length,docs:rows.map(data=>({data:()=>data}))};
   }})})})};
 const input={db,schoolId,assessmentId,task,identities,rosterSize:6};
 const found=await exactCustodyCandidate(input);
 assert.equal(found.assessmentId,assessmentId);
 assert.deepEqual(found.originalSections,["St. Isidore of Seville"]);
 assert.equal(found.canGrade,false,"discovery never grants grade access");
 submissions.splice(1);
 assert.equal(await exactCustodyCandidate(input),null,
   "one submitted learner cannot disclose another teacher's unpublished preparation");
 assert.equal(await exactCustodyCandidate({...input,schoolId:"another-school"}),null);
});

test("exact historical source found by ID can be offered directly to the same Class Record layout",()=>{
 const {readFileSync}=require("node:fs");
 const service=readFileSync("functions/school-class-record.js","utf8");
 const ui=readFileSync("js/class-record/class-record.mjs","utf8");
 const page=readFileSync("class-record.html","utf8");
 // Both finding and saving the column must resolve the live source through
 // one canonical, scoped owned/custody query. The direct result is only a UI
 // option: a separate client-supplied source cannot authorize the save.
 assert.match(service,/async function ownedHistoricalAssessments\(offering,labels,requestedIds=\[\]\)/);
 assert.match(service,/const requested=\[\.\.\.new Set\(requestedIds\.map/);
 assert.match(service,/db\.doc\("assessments\/"\+taskId\)\.get\(\)/);
 assert.match(service,/!doc\.exists\|\|!validOrigin\(doc\.data\(\),ctx\.schoolId\)/);
 assert.match(service,/const delegation=owned\?null:await authorizedTeacherCustody/);
 assert.match(service,/if\(owned\|\|delegation\)\s+candidates\.set/);
 assert.match(service,/ownedHistoricalAssessments\(selectedOffering,labels,\[exactId\]\)/);
 assert.match(service,/classSource=\{/);
 assert.match(service,/alreadyLinked=existing\.some/);
 assert.match(service,/availableAssessments\(offering,labels,requestedHistoricalIds\)/);
 assert.match(service,/const priorColumnIds=new Set\(priorColumns\.map/);
 assert.match(service,/cleanColumns\(input\.columns,assessmentMap,previousColumns\)/);
 assert.match(service,/historicalMapping\(\{task:originalData/);
 assert.match(service,/validCustody\(granted,/);
 assert.match(ui,/function selectFoundHistoricalSource\(task\)/);
 assert.match(ui,/populateAssessmentOptions\(HISTORICAL_SOURCE,task\.taskId\)/);
 assert.match(ui,/Use in this Class Record/);
 assert.match(ui,/if\(result\.exactId&&candidates\.length===1\)/);
 assert.match(ui,/item\.alreadyLinked/);
 assert.match(page,/id="cr-assessment"/);
 assert.doesNotMatch(service,/aqcM5nWUUUlsktHz2HSj/);
 assert.doesNotMatch(ui,/aqcM5nWUUUlsktHz2HSj/);
});

test("explicit historical person links do not require a current login",async()=>{
 const roster=[{personId:"no-login",authUid:"",legacyStudentIds:["old1"]},{personId:"unlinked",authUid:"",legacyStudentIds:[]},{personId:"a",authUid:"",legacyStudentIds:["duplicate"]},{personId:"b",authUid:"uid",legacyStudentIds:["duplicate"]}];
 const ids=await resolveHistoricalRoster({db:{},schoolId,roster});
 assert.equal(ids.get("old1"),"no-login");assert.equal(ids.has("duplicate"),false);assert.equal(ids.size,1);
});

test("verified account-owned class and club profiles resolve without modifying identity or access",async()=>{
 const email="learner@example.edu",uid="uid",personId="p1",root="schools/"+schoolId+"/";
 const classId=email+"_SectionA",clubId=email+"_Club";
 const records=new Map([
  [root+"memberships/"+uid,{schoolId,personId,status:"active",roles:["student"]}],
  [root+"people/"+personId,{schoolId,kind:"student",status:"active",authUid:uid}],
  ["students/"+classId,{email,section:"Section A",status:"active"}],
  ["students/"+clubId,{email,section:"Club",status:"active"}],
  ["student_access/"+uid,{ownerUid:uid,email,studentIds:[classId,clubId],profiles:[
    {id:classId,accountUid:uid,section:"Section A"},{id:clubId,accountUid:uid,section:"Club"}]}]
 ]);
 const snap=(path,data)=>({id:path.split("/").at(-1),exists:data!==undefined,data:()=>data});
 const db={doc:path=>({get:async()=>snap(path,records.get(path))}),
   collection:path=>({where:(field,op,value)=>({limit:n=>({get:async()=>{
    const docs=[...records].filter(([key,data])=>key.startsWith(path+"/")&&
     (op==="array-contains"?Array.isArray(data[field])&&data[field].includes(value):data[field]===value))
     .slice(0,n).map(([key,data])=>snap(key,data));
    return {docs,size:docs.length};
   }})})})};
 const roster=[{personId,authUid:uid,legacyStudentIds:[]}];
 const resolveUsers=async()=>[{uid,email,emailVerified:true}];
 const args={db,schoolId,roster,resolveUsers};
 assert.deepEqual([...await resolveHistoricalRoster(args)],[[classId,personId],[clubId,personId]]);
 records.set(root+"people/conflict",{schoolId,legacyStudentIds:[clubId]});
 assert.deepEqual([...await resolveHistoricalRoster(args)],[[classId,personId]]);
 records.delete(root+"people/conflict");
 records.set("students/duplicate",{email,section:"Section A",status:"active"});
 assert.deepEqual([...await resolveHistoricalRoster(args)],[[clubId,personId]]);
 records.delete("students/duplicate");
 records.get("student_access/"+uid).ownerUid="wrong";
 assert.equal((await resolveHistoricalRoster(args)).size,0);
 records.get("student_access/"+uid).ownerUid=uid;
 assert.equal((await resolveHistoricalRoster({...args,resolveUsers:async()=>[{uid,email,emailVerified:false}]})).size,0);
});

test("teacher-recorded historical score uses exact school, offering, person and linked column, never supersedes an original",()=>{
 const record={schoolId,offeringId,columnId:column.columnId,personId:"p1",assessmentId:column.taskId,
   scoreBasis:"historical_manual",score:14,maxPoints:Number(column.maxPoints),revision:1,updatedAt:123};
 const args={column,schoolId,offeringId,personId:"p1",record,diagnostic:{status:"identity_unmapped"}};
 const saved=historicalManualScore(args);
 assert.equal(saved.awarded,14);assert.equal(saved.historicalManual,true);
 assert.equal(historicalManualScore({...args,record:{...record,score:0}}).awarded,0);
 for(const patch of [{schoolId:"other"},{offeringId:"other"},{personId:"p2"},{columnId:"other"},{assessmentId:"other"},{scoreBasis:"manual"},{score:null},{score:"14"},{score:true},{score:-1},{score:21},{maxPoints:40},{revision:0}]){
   assert.equal(historicalManualScore({...args,record:{...record,...patch}}),null);
 }
 for(const status of ["source_unavailable","private_draft","unresolved_points","ambiguous_grade","invalid_grade","maximum_mismatch"]){
   assert.equal(historicalManualScore({...args,diagnostic:{status}}),null);
 }
 assert.equal(historicalManualScore({...args,diagnostic:{status:"outside_custody"}}).awarded,14);
 assert.equal(historicalManualEligible({status:"outside_custody"}),true);
 assert.equal(historicalManualScore({...args,diagnostic:{status:"outside_custody"},original:{awarded:19}}),null);
 assert.equal(historicalManualScore({...args,original:{awarded:19}}),null);
 assert.equal(historicalManualScore({...args,column:{...column,archived:true}}),null);
 assert.equal(historicalManualScore({...args,column:{...column,kind:"manual"}}),null);
});
test("private original grade presence suppresses the fallback without disclosing the private score",async()=>{
 const records=new Map([["assessments/legacy-task",task],["student_grades/old_student_legacy-task",{...row,published:false}]]);
 const db={doc:path=>({get:async()=>({exists:records.has(path),data:()=>records.get(path)})}),getAll:async(...refs)=>Promise.all(refs.map(ref=>ref.get()))};
 const diagnosticRows=[];
 const grades=await historicalPublishedGrades({db,schoolId,offeringId,offering,columns:[column],roster:[{personId:"p1",authUid:"u1",legacyStudentIds:["old_student"]}],diagnosticRows,reportPrivatePresence:true});
 assert.equal(grades.length,0);
 assert.equal(diagnosticRows[0].status,"private_draft");
 assert.equal(diagnosticRows[0].awarded,undefined);
});


test("grade lifecycle audit adds academic scope and release transition without grade payloads or correction claims",()=>{
 const {gradeLifecycleAuditContext}=require("../functions/school-class-record.js");
 const value=gradeLifecycleAuditContext({yearId:"year",termId:"q3",programId:"shs",sectionId:"section",subjectId:"ict",studentName:"private",finalGrade:74},{previousReleasedRevision:2,releasedRevision:3});
 assert.deepEqual(value,{auditSchemaVersion:1,workflow:"class_record_grade_lifecycle",yearId:"year",termId:"q3",programId:"shs",sectionId:"section",subjectId:"ict",actorAuthority:"primary_teacher",previousReleasedRevision:2,releasedRevision:3});
 const withdrawal=gradeLifecycleAuditContext({yearId:"year",termId:"bad/path"},{previousReleasedRevision:3,releasedRevision:0,actorIsPlatform:true});
 assert.equal(withdrawal.releasedRevision,0);assert.equal(withdrawal.actorAuthority,"platform_assist");assert.equal(Object.hasOwn(withdrawal,"termId"),false);
 assert.equal(gradeLifecycleAuditContext({}, {previousReleasedRevision:-1,releasedRevision:NaN}).previousReleasedRevision,null);
});


test("grade submission requires complete matching immutable grade evidence",()=>{
 const {gradeSubmissionEvidenceMatches}=require("../functions/school-class-record.js");
 const scope={yearId:"y",termId:"t",subjectId:"sub",sectionId:"s"};
 const common={...scope,schoolId:"school",offeringId:"class",status:"finalized",sheetRevision:4,sourceDigest:"digest"};
 const header={...common,revision:2,personIds:["a","b"],studentCount:2},grades=["a","b"].map(personId=>({...common,personId,finalizationRevision:2,finalGrade:90}));
 const args={schoolId:"school",offeringId:"class",offering:scope,revision:2,sheetRevision:4,sourceDigest:"digest",head:header,header,grades};
 assert.equal(gradeSubmissionEvidenceMatches(args),true);
 for(const change of [{grades:grades.slice(0,1)},{grades:[grades[1],grades[0]]},{head:{...header,revision:3}},{header:{...header,personIds:["a","a"]}},{grades:[{...grades[0],finalGrade:null},grades[1]]},{grades:[{...grades[0],schoolId:"other"},grades[1]]},{grades:[{...grades[0],sourceDigest:"wrong"},grades[1]]}])assert.equal(gradeSubmissionEvidenceMatches({...args,...change}),false);
});

const {gradeApprovalStages,nextGradeApproval,validApprovalPolicy}=require("../functions/school-class-record.js");
test("configured approval stages are explicit and preserve independent reviewers",()=>{
  assert.deepEqual(gradeApprovalStages(false),["sac","principal","registrar"]);
  assert.deepEqual(gradeApprovalStages(true),["sac","shs_coordinator","principal","registrar"]);
  assert.throws(()=>gradeApprovalStages("true"));
  const base={teacherPersonId:"teacher",state:"submitted_for_review",revision:1,approval:{requiresShsCoordinator:true,stageIndex:0,reviewers:[]}};
  assert.throws(()=>nextGradeApproval(base,"teacher","approve",""));
  let row={...base,...nextGradeApproval(base,"sac","approve","")};
  assert.equal(row.approval.stageIndex,1);
  assert.throws(()=>nextGradeApproval(row,"sac","approve",""));
  assert.throws(()=>nextGradeApproval(row,"coordinator","return","short"));
  const returned=nextGradeApproval(row,"coordinator","return","Correct the evidence.");
  assert.equal(returned.state,"returned_for_correction");
  assert.throws(()=>nextGradeApproval({...row,...returned},"principal","approve",""));
  for(const actor of ["coordinator","principal","registrar"])row={...row,...nextGradeApproval(row,actor,"approve","")};
  assert.equal(row.state,"approval_chain_complete");
  assert.equal(row.revision,5);
  assert.throws(()=>nextGradeApproval(row,"other","approve",""));
});
test("approval policies cannot cross school, program or academic period",()=>{
  const policy={schoolId:"a",programId:"p",termId:"t",revision:1,requiresShsCoordinator:false,opensAt:1,dueAt:2};
  assert.equal(validApprovalPolicy(policy,"a","p","t"),true);
  for(const scope of [["b","p","t"],["a","q","t"],["a","p","u"]])assert.equal(validApprovalPolicy(policy,...scope),false);
  assert.equal(validApprovalPolicy({...policy,requiresShsCoordinator:"false"},"a","p","t"),false);
  assert.equal(validApprovalPolicy({...policy,dueAt:1},"a","p","t"),false);
});

const {queueStage,gradeApprovalProjection}=require("../functions/school-class-record.js");
test("grade queue stage is fail-closed and excludes submitting and previous reviewers",()=>{
  const row={schoolId:"school",offeringId:"class",yearId:"year",termId:"term",programId:"program",sectionId:"section",subjectId:"subject",teacherPersonId:"teacher",finalizationRevision:2,revision:2,state:"submitted_for_review",approval:{requiresShsCoordinator:true,stageIndex:1,reviewers:["sac"],dueAt:123,late:true}};
  assert.equal(queueStage(row,"school","coordinator"),"shs_coordinator");
  assert.equal(queueStage(row,"other","coordinator"),null);
  assert.equal(queueStage(row,"school","teacher"),null);
  assert.equal(queueStage(row,"school","sac"),null);
  assert.equal(queueStage({...row,approval:{...row.approval,stageIndex:2}},"school","principal"),null);
  assert.equal(queueStage({...row,state:"returned_for_correction"},"school","coordinator"),null);
  const projection=gradeApprovalProjection(row);
  assert.equal(projection.currentStage,"shs_coordinator");
  assert.equal(projection.completedStages,1);
  assert.equal(projection.late,true);
  assert.equal("reviewers" in projection,false);
  assert.equal(gradeApprovalProjection({...row,approval:null}).currentStage,null);
});

const {officialApprovalHistoryMatches}=require("../functions/school-class-record.js");
test("official recording readiness requires exact independent approval history",()=>{
  const scope={schoolId:"school",offeringId:"class",yearId:"year",termId:"term",programId:"program",sectionId:"section",subjectId:"subject",finalizationRevision:2,sourceDigest:"digest"};
  const row={...scope,teacherPersonId:"teacher",revision:4,state:"approval_chain_complete",approval:{requiresShsCoordinator:false,policyRevision:1,stageIndex:3,reviewers:["sac","principal","registrar"]}};
  const stages=["sac","principal","registrar"],decisions=stages.map((stage,i)=>({...scope,submissionId:"submission",policyRevision:1,revision:i+2,stage,decision:"approve",actorAuthority:stage,actorPersonId:stage,previousState:"submitted_for_review",state:i===2?"approval_chain_complete":"submitted_for_review"}));
  assert.equal(officialApprovalHistoryMatches(row,decisions,"school","submission"),true);
  assert.equal(officialApprovalHistoryMatches(row,decisions.slice(1),"school","submission"),false);
  assert.equal(officialApprovalHistoryMatches(row,[{...decisions[0],sourceDigest:"different"},...decisions.slice(1)],"school","submission"),false);
  assert.equal(officialApprovalHistoryMatches(row,[{...decisions[0],schoolId:"foreign"},...decisions.slice(1)],"school","submission"),false);
  assert.equal(officialApprovalHistoryMatches(row,[{...decisions[0],decision:"return"},...decisions.slice(1)],"school","submission"),false);
  assert.equal(officialApprovalHistoryMatches({...row,approval:{...row.approval,reviewers:["sac","sac","registrar"]}},decisions,"school","submission"),false);
  assert.equal(queueStage(row,"school","registrar"),"recording");
  assert.equal(queueStage(row,"school","principal"),null);
});

async function recordingEvidenceFixture({verify,compute}){
  const scope={schoolId:"school",offeringId:"class",yearId:"year",termId:"term",programId:"program",sectionId:"section",subjectId:"subject"};
  const offering={...scope,status:"active"},prefix="schools/school/",base={schoolId:"school",status:"active"};
  const columns=[{columnId:"c",label:"Quiz",category:"Written",kind:"assessment",taskId:"quiz",assessmentSource:"school",maxPoints:10,archived:false}];
  const settings={gradeComputation:"raw_weighted",categoryWeights:[{category:"Written",weight:100}]};
  const roster=[{personId:"student",name:"Student"}],publishedGrades=[{sourceType:"school",taskId:"quiz",personId:"student",awarded:8,total:10,revision:1,publishedAt:100}];
  const snapshot=compute({columns,settings,roster,manualScores:[],publishedGrades,cellStates:[]});
  if(!snapshot.ready)throw Error("Fixture finalization is not ready");
  const records=new Map([
    ["terms/term",{...base,yearId:"year",programId:"program",periodType:"quarter"}],["sections/section",{...base,programId:"program"}],
    ["academic_programs/program",base],["subjects/subject",base],["academic_years/year",base],["people/student",{...base,kind:"student",displayName:"Student"}],
    ["assessments/quiz",{...scope,status:"deployed"}]
  ]);
  const grade={...scope,status:"published",...publishedGrades[0]};
  const queries=new Map([["enrollments",[{id:"enrollment",data:{...scope,status:"active",personId:"student"}}]],["student_grades",[{id:"grade",data:grade}]],["class_record_scores",[]],["class_record_cell_states",[]],
    ["grading_schemes",[{id:"scheme",data:{...base,name:"Scheme",revision:1,settings,applicability:{}}}]]]);
  const doc=(id,value)=>({id,exists:value!==undefined,data:()=>value});
  const db={doc:path=>({path}),collection:path=>({where:()=>({limit:()=>({query:path})}),limit:()=>({query:path})})};
  let reads=0;
  const tx={get:async target=>{reads++;if(target.path){const key=target.path.slice(prefix.length);return doc(key,records.get(key));}
    const rows=queries.get(target.query.slice(prefix.length))||[];return {size:rows.length,docs:rows.map(x=>doc(x.id,x.data))};}};
  const args={db,tx,schoolId:"school",prefix,offeringId:"class",offering,sheet:{columns},header:{sourceDigest:snapshot.sourceDigest,appliedSchemeId:"scheme",appliedSchemeRevision:1},grades:snapshot.grades};
  const run=()=>verify(args);
  let checks=0;
  const ok=value=>{if(!value)throw Error("Recording evidence check failed");checks++;};
  const rejects=async fn=>{let rejected=false;try{await fn();}catch{rejected=true;}ok(rejected);};
  ok(await run()===snapshot.sourceDigest);
  ok(reads>0);
  grade.awarded=7;await rejects(run);grade.awarded=8;
  grade.revision=2;await rejects(run);grade.revision=1;
  grade.schoolId="foreign";await rejects(run);grade.schoolId="school";
  queries.get("student_grades").push({id:"duplicate",data:{...grade}});await rejects(run);queries.get("student_grades").pop();
  records.set("people/student",{...base,kind:"staff"});await rejects(run);records.set("people/student",{...base,kind:"student",displayName:"Student"});
  queries.get("enrollments")[0].data.status="withdrawn";await rejects(run);queries.get("enrollments")[0].data.status="active";
  queries.get("grading_schemes")[0].data.revision=2;await rejects(run);queries.get("grading_schemes")[0].data.revision=1;
  columns[0].assessmentSource="historical";await rejects(run);columns[0].assessmentSource="school";
  ok(await run()===snapshot.sourceDigest);
  return checks;
}

test("canonical recording readiness revalidates live source evidence and rejects drift",async()=>{
  const {verifyCanonicalOfficialSources:verify,computePeriodSnapshot:compute}=require("../functions/school-class-record.js");
  assert.equal(await recordingEvidenceFixture({verify,compute}),11);
});

const {officialRecordingEnabled,assertGradeUnlocked,officialRecordingMatches}=require("../functions/school-class-record.js");
test("official recording activation is deployment and policy gated; recorded head cannot be ordinarily mutated",()=>{
  const on={ADMINERVA_ENABLE_OFFICIAL_GRADE_RECORDING:"true"},enabled={officialRecordingEnabled:true};
  assert.equal(officialRecordingEnabled(enabled,enabled,{}),false);
  assert.equal(officialRecordingEnabled(enabled,{},on),false);
  assert.equal(officialRecordingEnabled({},enabled,on),false);
  assert.equal(officialRecordingEnabled(enabled,enabled,on),true);
  assert.doesNotThrow(()=>assertGradeUnlocked(null));
  assert.doesNotThrow(()=>assertGradeUnlocked({schoolId:"school",revision:2}));
  assert.throws(()=>assertGradeUnlocked({officialRecording:null}));
  assert.throws(()=>assertGradeUnlocked({officialRecording:{}}));
  assert.equal(officialRecordingMatches({schoolId:"school",offeringId:"class",revision:2,sourceDigest:"digest",officialRecording:{schoolId:"school",offeringId:"class",finalizationRevision:2,sourceDigest:"digest",submissionId:"wrong",policyRevision:1,recordedByPersonId:"registrar"}},"school","class"),false);
});

const {normalizeProposal,correctionStage,nextCorrectionDecision,caseScopeMatches,sameEvidence}=require("../functions/school-grade-corrections.js");
test("formal correction proposal and approval are independent of official application",()=>{
  const stages=["sac","principal","registrar"],proposal={reasonCategory:"calculation_encoding_error",reason:"Correct a score encoding error.",evidenceNote:"Original quiz and score revision reviewed.",columnId:"quiz",proposedFinalGrade:86};
  assert.equal(normalizeProposal(proposal).proposedFinalGrade,86);
  assert.throws(()=>normalizeProposal({...proposal,reasonCategory:"unknown"}));
  assert.throws(()=>normalizeProposal({...proposal,evidenceNote:""}));
  assert.throws(()=>normalizeProposal({...proposal,proposedFinalGrade:101}));
  const row={state:"submitted_for_review",requesterPersonId:"teacher",revision:1,stageIndex:0,reviewers:[]};
  assert.equal(correctionStage(row,"teacher",stages),null);
  assert.throws(()=>nextCorrectionDecision(row,"teacher",stages,"approve",""));
  assert.throws(()=>nextCorrectionDecision(row,"sac",stages,"return","short"));
  const a={...row,...nextCorrectionDecision(row,"sac",stages,"approve","")};
  assert.equal(correctionStage(a,"sac",stages),null);
  const b={...a,...nextCorrectionDecision(a,"principal",stages,"approve","")};
  const c={...b,...nextCorrectionDecision(b,"registrar",stages,"approve","")};
  assert.equal(c.state,"approved_pending_application");
  assert.equal(c.revision,4);
  assert.equal(correctionStage(c,"other",stages),null);
  assert.equal(nextCorrectionDecision(a,"principal",stages,"return","Review supporting evidence").state,"returned_for_correction");
  const e={columnId:"quiz",kind:"assessment",taskId:"quiz",sourceId:"grade",sourceRevision:1,score:8,maxPoints:10};
  assert.equal(sameEvidence(e,{...e}),true);
  assert.equal(sameEvidence(e,{...e,sourceRevision:2}),false);
  assert.equal(sameEvidence(e,{...e,score:9}),false);
  const scope={schoolId:"school",offeringId:"class",personId:"student",officialRevision:1,yearId:"year",termId:"term",programId:"program",sectionId:"section",subjectId:"subject"};
  assert.equal(caseScopeMatches(scope,"school","class","student",1,scope),true);
  assert.equal(caseScopeMatches(scope,"other","class","student",1,scope),false);
  assert.equal(caseScopeMatches(scope,"school","class","student",2,scope),false);
});

function manualCorrectionFixture(compute){
  const inputs={columns:[{columnId:"c",kind:"manual",label:"Quiz",maxPoints:10,category:"Written"}],settings:{gradeComputation:"raw_weighted",categoryWeights:[{category:"Written",weight:100}]},roster:[{personId:"a",name:"A"},{personId:"b",name:"B"}],manualScores:[{columnId:"c",personId:"a",score:8,revision:1},{columnId:"c",personId:"b",score:7,revision:1}],publishedGrades:[],cellStates:[]};
  const snapshot=compute(inputs),header={sourceDigest:snapshot.sourceDigest},evidence={kind:"manual",columnId:"c",score:8,maxPoints:10,sourceRevision:1};
  return {inputs,snapshot,header,grades:snapshot.grades,personId:"a",evidence,proposedManualScore:9,proposedFinalGrade:90,computePeriodSnapshot:compute};
}
function correctionApplicationChecks({planManualCorrection,applicationEnabled,applicationStage,applicationHistoryMatches,computePeriodSnapshot}){
  const args=manualCorrectionFixture(computePeriodSnapshot);
  let n=0;const ck=v=>{if(!v)throw Error("application assertion "+n);n++;},throws=fn=>{let yes=false;try{fn();}catch{yes=true;}ck(yes);};
  const plan=planManualCorrection(args);
  ck(plan.snapshot.grades.find(g=>g.personId==="a").finalGrade===90);
  ck(plan.snapshot.grades.find(g=>g.personId==="b").finalGrade===70);
  ck(plan.proposal.sourceRevision===2);ck(plan.proposal.sourceDigest!==args.snapshot.sourceDigest);ck(args.inputs.manualScores[0].score===8);
  throws(()=>planManualCorrection({...args,proposedFinalGrade:91}));
  throws(()=>planManualCorrection({...args,proposedManualScore:11}));
  throws(()=>planManualCorrection({...args,proposedManualScore:8}));
  throws(()=>planManualCorrection({...args,header:{sourceDigest:"different"}}));
  throws(()=>planManualCorrection({...args,evidence:{...args.evidence,sourceRevision:2}}));
  throws(()=>planManualCorrection({...args,grades:args.grades.map(g=>g.personId==="b"?{...g,finalGrade:71}:g)}));
  const env={ADMINERVA_ENABLE_OFFICIAL_GRADE_RECORDING:"true",ADMINERVA_ENABLE_GRADE_CORRECTION_APPLICATION:"true"},policy={officialRecordingEnabled:true},receipt={approval:policy};
  ck(applicationEnabled(policy,receipt,env));ck(!applicationEnabled(policy,receipt,{}));ck(!applicationEnabled({},receipt,env));ck(!applicationEnabled(policy,{},env));
  const stages=["sac","principal","registrar"],scope={schoolId:"school",caseId:"case",offeringId:"class",personId:"a",officialRevision:1,officialSourceDigest:args.snapshot.sourceDigest,policyRevision:1,yearId:"year",termId:"term",programId:"program",sectionId:"section",subjectId:"subject"};
  const proposal={reasonCategory:"calculation_encoding_error",reason:"Correct an encoding error.",evidenceNote:"Verified source score."};
  const row={...scope,...proposal,evidence:{...args.evidence,sourceId:"score",taskId:null},originalFinalGrade:80,proposedFinalGrade:90,requesterPersonId:"teacher",proposalRevision:3,revision:6,state:"approved_pending_application",stageIndex:3,reviewers:stages,applicationProposal:plan.proposal};
  const events=[{...scope,action:"academic_grade_correction_resubmitted",revision:3,state:"submitted_for_review",actorPersonId:"teacher",originalFinalGrade:80,proposedFinalGrade:90,proposal,evidence:row.evidence,applicationProposal:plan.proposal},...stages.map((stage,i)=>({...scope,action:"academic_grade_correction_decided",revision:i+4,stage,actorAuthority:stage,actorPersonId:stage,decision:"approve",sourceStale:false,applicationSourceDigest:plan.proposal.sourceDigest,previousState:"submitted_for_review",state:i===2?"approved_pending_application":"submitted_for_review"}))];
  ck(applicationStage(row,"registrar",stages)==="application");ck(applicationStage(row,"principal",stages)===null);ck(applicationStage(row,"teacher",stages)===null);
  ck(applicationHistoryMatches(row,events,stages));ck(!applicationHistoryMatches(row,events.slice(1),stages));
  ck(!applicationHistoryMatches(row,[events[0],{...events[1],applicationSourceDigest:"changed"},...events.slice(2)],stages));
  ck(!applicationHistoryMatches(row,[events[0],{...events[1],schoolId:"foreign"},...events.slice(2)],stages));
  ck(!applicationHistoryMatches(row,[events[0],{...events[1],decision:"return"},...events.slice(2)],stages));
  ck(!applicationHistoryMatches({...row,reviewers:["sac","sac","registrar"]},events,stages));
  return n;
}

test("manual grade correction application recomputes one student's result and requires exact approved history",()=>{
  const {computePeriodSnapshot}=require("../functions/school-class-record.js");
  const correction=require("../functions/school-grade-corrections.js");
  assert.equal(correctionApplicationChecks({...correction,computePeriodSnapshot}),24);
});

test("subject grading policy pins exact scheme and requires valid weight totals; freeze fails closed",async()=>{
 const g=require("../functions/school-grade-governance.js"),{cleanSettings}=require("../functions/school-class-record.js");
 const fence=require("../functions/school-grade-write-fence.js");
 for(const key of ["freezeMatches","assertSubmissionWritable","assertOfferingGradeWritable"])assert.equal(g[key],fence[key],`${key} must use the shared grade write fence`);
 const policy={submissionFreezeEnabled:true},env={ADMINERVA_ENABLE_SUBMISSION_FREEZE:"true"};
 assert.equal(g.submissionFreezeEnabled(policy,env),true);assert.equal(g.submissionFreezeEnabled(policy,{}),false);assert.equal(g.submissionFreezeEnabled({},env),false);
 const id="a".repeat(64),lock={schoolId:"s",offeringId:"o",submissionId:id,finalizationRevision:1,sourceDigest:"d",subjectAssignmentRevision:1,state:"locked"},head={schoolId:"s",offeringId:"o",revision:1,sourceDigest:"d",submissionFreeze:lock};
 assert.equal(g.freezeMatches(head,"s","o",id,"d"),true);assert.equal(g.freezeMatches(head,"foreign","o",id,"d"),false);
 assert.throws(()=>g.assertSubmissionWritable(head,"s","o"));assert.throws(()=>g.assertSubmissionWritable({...head,submissionFreeze:null},"s","o"));
 assert.throws(()=>g.assertSubmissionWritable({...head,submissionFreeze:{...lock,state:"returned"}},"s","o"));
 assert.doesNotThrow(()=>g.assertSubmissionWritable({...head,submissionFreeze:{...lock,state:"returned",returnDecisionRevision:2,returnedByPersonId:"sac"}},"s","o"));
 assert.doesNotThrow(()=>g.assertSubmissionWritable({schoolId:"s",offeringId:"o"},"s","o"));
 const settings={gradeComputation:"raw_weighted",categoryWeights:[{category:"Written",weight:25},{category:"Performance",weight:50},{category:"Exam",weight:25}]};
 assert.equal(g.validatePinnedSettings(settings,cleanSettings).categoryWeights.length,3);
 assert.throws(()=>g.validatePinnedSettings({...settings,categoryWeights:[{category:"Written",weight:99.999}]},cleanSettings));
 assert.throws(()=>g.validatePinnedSettings({...settings,gradeComputation:"unsupported"},cleanSettings));
 const row={schoolId:"s",subjectId:"subject",termId:"term",yearId:"year",revision:1,schemeId:"scheme",schemeRevision:2,schemeName:"Policy",settings};
 assert.equal(g.subjectPolicyMatches(row,row),true);assert.equal(g.subjectPolicyMatches(row,{...row,termId:"foreign"}),false);
 const doc={exists:true,data:()=>row},db={doc:()=>({get:async()=>doc})};
 const assigned=await g.readSubjectPolicy({db,prefix:"schools/s/",schoolId:"s",offering:row,cleanSettings});
 assert.equal(assigned.settings.appliedSchemeRevision,2);assert.equal(assigned.policy.subjectAssignmentRevision,1);
});

test("transactional offering guard rejects locked, official and mismatched grade evidence",async()=>{
 const {assertOfferingGradeWritable}=require("../functions/school-grade-governance.js");
 const schoolId="school-a",offeringId="offering-a",submissionId="a".repeat(64);
 const lock={schoolId,offeringId,submissionId,finalizationRevision:1,sourceDigest:"digest",subjectAssignmentRevision:1,state:"locked"};
 const head={schoolId,offeringId,revision:1,sourceDigest:"digest",submissionFreeze:lock};
 const readPaths=[];
 const check=async data=>assertOfferingGradeWritable({
  db:{doc:path=>path},tx:{get:async path=>{readPaths.push(path);return {data:()=>data};}},
  schoolId,offeringId
 });
 await check(undefined);
 await check({schoolId,offeringId});
 await assert.rejects(check(head),/locked/);
 await assert.rejects(check({...head,schoolId:"foreign-school"}),/ownership/);
 await assert.rejects(check({...head,offeringId:"foreign-offering"}),/ownership/);
 await assert.rejects(check({...head,submissionFreeze:{...lock,state:"returned"}}),/reconciliation/);
 const returned={...head,submissionFreeze:{...lock,state:"returned",returnDecisionRevision:2,returnedByPersonId:"sac"}};
 await check(returned);
 await assert.rejects(check({...returned,officialRecording:{revision:1}}),/Official grades are locked/);
 assert.equal(readPaths.length,8);
 assert.ok(readPaths.every(path=>path==="schools/school-a/class_record_finalizations/offering-a"));
});

test("final-grade requests need not invent a source score adjustment",()=>{
 const {normalizeProposal,officialGradeEvidence,sameEvidence}=require("../functions/school-grade-corrections.js");
 const request={reasonCategory:"calculation_encoding_error",reason:"Verify recording against approved computation.",evidenceNote:"Reviewed official final grade and supporting records.",proposedFinalGrade:86};
 assert.equal(normalizeProposal(request).columnId,null);
 assert.equal(normalizeProposal({...request,columnId:""}).columnId,null);
 assert.equal(normalizeProposal({...request,columnId:"column-a"}).columnId,"column-a");
 assert.throws(()=>normalizeProposal({...request,proposedManualScore:18}),/exact score column/);
 assert.throws(()=>normalizeProposal({...request,columnId:"../foreign"}));
 assert.throws(()=>normalizeProposal({...request,proposedFinalGrade:100.1}));
 const args={grade:{finalGrade:85},officialRevision:2,sourceDigest:"digest-a"};
 const evidence=officialGradeEvidence(args);
 assert.equal(evidence.kind,"official_grade");
 assert.equal(evidence.finalGrade,85);
 assert.equal(evidence.columnId,null);
 assert.equal(evidence.score,undefined);
 assert.ok(sameEvidence(evidence,officialGradeEvidence(args)));
 assert.ok(!sameEvidence(evidence,officialGradeEvidence({...args,officialRevision:3})));
 assert.ok(!sameEvidence(evidence,officialGradeEvidence({...args,sourceDigest:"digest-b"})));
 assert.ok(!sameEvidence(evidence,officialGradeEvidence({...args,grade:{finalGrade:86}})));
});

function governanceIntegrityChecks({computePeriodSnapshot:compute,computedGradeMatches,policyImpact,planEncodingCorrection}){
  let n=0;const ck=value=>{if(!value)throw Error("Governance integrity check "+(n+1));n++;};
  const columns=[{columnId:"a",kind:"manual",label:"Quiz",category:"Written",maxPoints:10},{columnId:"b",kind:"manual",label:"Quiz 2",category:"written",maxPoints:20},{columnId:"c",kind:"assessment",taskId:"task",assessmentSource:"school",label:"Performance",category:"Performance",maxPoints:20}];
  const settings={gradeComputation:"raw_weighted",categoryWeights:[{category:"Written",weight:30},{category:"Performance",weight:70}]};
  const input={columns,settings,roster:[{personId:"p",name:"Learner"}],manualScores:[{columnId:"a",personId:"p",score:0,revision:1},{columnId:"b",personId:"p",score:20,revision:1}],publishedGrades:[{taskId:"task",sourceType:"school",personId:"p",awarded:18,total:20,revision:1}],cellStates:[]};
  const snapshot=compute(input);ck(snapshot.ready);ck(snapshot.grades[0].finalGrade===83);ck(snapshot.grades[0].categoryScores[0].max===30);
  const blocked=(patch,type)=>{const result=compute({...input,...patch});ck(!result.ready&&result.blockers.some(b=>b.type===type));};
  blocked({manualScores:[{...input.manualScores[0],score:null},input.manualScores[1]]},"missing_score");
  blocked({manualScores:[{...input.manualScores[0],score:"0"},input.manualScores[1]]},"missing_score");
  blocked({publishedGrades:[{...input.publishedGrades[0],awarded:null}]},"missing_score");
  blocked({publishedGrades:[{...input.publishedGrades[0],total:null}]},"assessment_max_changed");
  blocked({publishedGrades:[{...input.publishedGrades[0],total:NaN}]},"assessment_max_changed");
  blocked({manualScores:[...input.manualScores,input.manualScores[0]]},"duplicate_source");
  blocked({publishedGrades:[...input.publishedGrades,input.publishedGrades[0]]},"duplicate_source");
  blocked({roster:[...input.roster,input.roster[0]]},"duplicate_roster");
  blocked({columns:[...columns,{...columns[2],columnId:"d"}]},"duplicate_assessment");
  blocked({columns:[{...columns[0],maxPoints:0},...columns.slice(1)]},"invalid_column");
  blocked({manualScores:[{...input.manualScores[0],score:10.0000001},input.manualScores[1]]},"invalid_score");
  blocked({settings:{...settings,categoryWeights:[{category:"Written",weight:29.999},{category:"Performance",weight:70}]}},"invalid_weight_total");
  blocked({settings:{...settings,gradeComputation:"unknown"}},"unsupported_computation");
  const exempt={columnId:"a",personId:"p",status:"exempt",revision:1};
  ck(compute({...input,cellStates:[exempt]}).grades[0].finalGrade===93);
  blocked({cellStates:[exempt,{columnId:"b",personId:"p",status:"not_applicable",revision:1}]},"empty_category_after_exclusions");
  blocked({cellStates:[{...exempt,status:"incomplete"}]},"incomplete_score");
  ck(compute({...input,settings:{...settings,gradeComputation:"deped_60_100"}}).grades[0].finalGrade===93);
  ck(computedGradeMatches(snapshot.grades[0],{...snapshot.grades[0]}));
  ck(!computedGradeMatches(snapshot.grades[0],{...snapshot.grades[0],periodGrade:83.1}));
  ck(!computedGradeMatches(snapshot.grades[0],{...snapshot.grades[0],categoryScores:[]}));
  const current={settings:{...settings,appliedSchemeId:"scheme",appliedSchemeRevision:2}},head={...current.settings,revision:1};
  const key=s=>JSON.stringify([s.gradeComputation,s.categoryWeights]);
  const impact=policyImpact({offerings:[{offeringId:"class1",current,head},{offeringId:"class2",current:{settings:{...settings,appliedSchemeId:"other",appliedSchemeRevision:1}},head:null},{offeringId:"class3",current,head:{...head,appliedSchemeRevision:1}}],settings,schemeId:"scheme",schemeRevision:2,settingsCoreKey:key});
  ck(impact.offeringCount===3);ck(impact.finalizedCount===2);ck(impact.changedCount===1);ck(impact.blockedCount===1);ck(impact.rows[0].compatible&&!impact.rows[2].compatible);
  const old={...snapshot.grades[0],finalGrade:82},args={snapshot,header:{sourceDigest:snapshot.sourceDigest,revision:3},grades:[old],personId:"p",proposedFinalGrade:83};
  const encoding=planEncodingCorrection(args);ck(encoding?.proposal.kind==="encoding");ck(encoding.proposal.sourceDigest===snapshot.sourceDigest);ck(encoding.proposal.sourceRevision===3);
  ck(!planEncodingCorrection({...args,proposedFinalGrade:84}));
  ck(!planEncodingCorrection({...args,grades:snapshot.grades}));
  ck(!planEncodingCorrection({...args,header:{...args.header,sourceDigest:"different"}}));
  ck(!planEncodingCorrection({...args,grades:[{...old,periodGrade:82}]}));
  ck(!planEncodingCorrection({...args,snapshot:{...snapshot,ready:false}}));
  return n;
}
test("canonical computation, reviewed policy impact and encoding-only correction preserve grade integrity",()=>{
  const {computePeriodSnapshot,computedGradeMatches}=require("../functions/school-class-record.js");
  const {policyImpact}=require("../functions/school-grade-governance.js");
  const {planEncodingCorrection}=require("../functions/school-grade-corrections.js");
  assert.equal(governanceIntegrityChecks({computePeriodSnapshot,computedGradeMatches,policyImpact,planEncodingCorrection}),36);
});

async function subjectMigrationFixture({subjectPolicyOperation,cleanSettings}){
  const schoolId="school",prefix="schools/school/",ctx={schoolId,uid:"admin",platformOverride:false},settings={gradeComputation:"raw_weighted",categoryWeights:[{category:"Written",weight:100}]};
  const active={schoolId,status:"active"},offering={...active,subjectId:"subject",termId:"term",yearId:"year",programId:"program"};
  const scheme={...active,name:"Reviewed policy",revision:2,settings,applicability:{}};
  const records=new Map([["platform_schools/school",{state:"active"}],[prefix+"memberships/admin",{...active,roles:["school_admin"],personId:"staff"}],[prefix+"people/staff",{...active,authUid:"admin",kind:"staff"}],[prefix+"subjects/subject",active],[prefix+"terms/term",{...active,yearId:"year",programId:"program",periodType:"quarter"}],[prefix+"grading_schemes/scheme",scheme]]);
  const queries=new Map([[prefix+"course_offerings",[{id:"class",value:offering}]],[prefix+"grading_schemes",[{id:"scheme",value:scheme}]]]);
  const writes=[],doc=(id,value)=>({id,exists:value!==undefined,data:()=>value});
  const db={doc:path=>({path}),collection:path=>{const q={path,query:true,where:()=>q,limit:()=>q,doc:()=>({path:path+"/audit"})};return q;},runTransaction:async fn=>{const pending=[];const value=await fn({get:async ref=>ref.query?{size:(queries.get(ref.path)||[]).length,docs:(queries.get(ref.path)||[]).map(x=>doc(x.id,x.value))}:doc(ref.path,records.get(ref.path)),create:(ref,value)=>pending.push({ref,value})});for(const w of pending){writes.push(w);records.set(w.ref.path,w.value);}return value;}};
  let current={settings:{...settings,appliedSchemeId:"scheme",appliedSchemeRevision:2}};
  const opts={db,ctx,prefix,cleanSettings,settingsCoreKey:s=>JSON.stringify([s.gradeComputation,s.categoryWeights]),resolveSchoolGradingPolicy:async()=>current};
  const payload={subjectId:"subject",termId:"term",schemeId:"scheme",expectedSchemeRevision:2};
  const preview=()=>subjectPolicyOperation({...opts,input:{...payload,action:"preview_subject_grading_policy"}});
  const assign=digest=>subjectPolicyOperation({...opts,input:{...payload,action:"assign_subject_grading_policy",expectedRevision:0,expectedImpactDigest:digest,confirmReviewed:true,reason:"Reviewed subject policy migration."}});
  let n=0;const ck=v=>{if(!v)throw Error("Migration assertion "+(n+1));n++;};const reject=async(fn,code)=>{let observed;try{await fn();}catch(e){observed=e.code;}ck(observed===code);};
  const first=await preview();ck(first.impact.offeringCount===1&&first.impact.blockedCount===0);ck(writes.length===0);
  records.set(prefix+"class_record_finalizations/class",{...offering,offeringId:"class",revision:1,sourceDigest:"frozen",...settings,appliedSchemeId:"other",appliedSchemeRevision:1});
  const blocked=await preview();ck(blocked.impact.blockedCount===1);
  await reject(()=>assign(first.impactDigest),"failed-precondition");
  await reject(()=>assign(blocked.impactDigest),"failed-precondition");ck(writes.length===0);
  records.delete(prefix+"class_record_finalizations/class");
  await reject(()=>subjectPolicyOperation({...opts,ctx:{...ctx,platformOverride:true},input:{...payload,action:"preview_subject_grading_policy"}}),"permission-denied");
  records.set(prefix+"memberships/admin",{...active,roles:["teacher"],personId:"staff"});await reject(preview,"permission-denied");
  records.set(prefix+"memberships/admin",{...active,roles:["school_admin"],personId:"staff"});
  offering.schoolId="foreign";await reject(preview,"data-loss");offering.schoolId=schoolId;
  const ready=await preview();const result=await assign(ready.impactDigest);
  ck(result.assignment.schemeRevision===2);ck(writes.length===3);ck(writes[0].ref.path===prefix+"subjects/subject/grading_policy_periods/term");ck(writes[1].ref.path===writes[0].ref.path+"/revisions/1"&&writes[1].value.assignmentDigest===writes[0].value.assignmentDigest&&writes[2].value.migrationImpact.impactDigest===ready.impactDigest);
  await reject(()=>assign(ready.impactDigest),"failed-precondition");
  return n;
}
test("subject migration requires current scope, compatible finalizations and a reviewed impact digest",async()=>{
  const {subjectPolicyOperation}=require("../functions/school-grade-governance.js");
  const {cleanSettings}=require("../functions/school-class-record.js");
  assert.equal(await subjectMigrationFixture({subjectPolicyOperation,cleanSettings}),14);
});

test("canonical published Gradebook projection preserves a real zero and rejects invalid or ambiguous evidence",()=>{
 const {projectPublishedSchoolGrades,linkedAssessmentScore}=require("../functions/published-assessment-score.js");
 const row={schoolId:"school",offeringId:"offering",taskId:"task",personId:"person",status:"published",awarded:0,total:10,pending:0,revision:1};
 const scope={schoolId:row.schoolId,offeringId:row.offeringId,taskIds:new Set([row.taskId]),personIds:new Set([row.personId])};
 assert.deepEqual(projectPublishedSchoolGrades([row],scope),[row]);
 assert.equal(linkedAssessmentScore(row,10),0);
 assert.equal(linkedAssessmentScore(row,9),null);
 for(const patch of [{awarded:null},{awarded:"0"},{awarded:11},{pending:1},{revision:0},{status:"draft"},{offeringId:"other"},{schoolId:"other"}]){
  assert.equal(projectPublishedSchoolGrades([{...row,...patch}],scope).length,0);
 }
 assert.equal(projectPublishedSchoolGrades([row,{...row,revision:2}],scope).length,0);
});


test("recorded grade release replays the complete independent approval chain, recording event and configured lock",()=>{
 const {recordedApprovalReleaseMatches}=require("../functions/school-class-record.js");
 const scope={schoolId:"school",offeringId:"class",yearId:"year",termId:"term",programId:"program",sectionId:"section",subjectId:"subject"};
 const submissionId=require("node:crypto").createHash("sha256").update(JSON.stringify(["class",2])).digest("hex"),sourceDigest="digest";
 const recording={schoolId:"school",offeringId:"class",submissionId,finalizationRevision:2,sourceDigest,policyRevision:1,recordedByPersonId:"registrar",recordedByUid:"registrar-uid"};
 const lock={schoolId:"school",offeringId:"class",submissionId,finalizationRevision:2,sourceDigest,subjectAssignmentRevision:1,schemeId:"scheme",schemeRevision:1,state:"locked"};
 const head={...scope,revision:2,sheetRevision:3,studentCount:1,sourceDigest,officialRecording:recording,submissionFreeze:lock};
 const approval={requiresShsCoordinator:false,policyRevision:1,stageIndex:3,reviewers:["sac","principal","registrar"],officialRecordingEnabled:true,submissionFreezeEnabled:true};
 const submission={...scope,revision:5,finalizationRevision:2,sheetRevision:3,studentCount:1,teacherPersonId:"teacher",sourceDigest,state:"officially_recorded",approval,officialRecording:recording,submissionFreeze:lock};
 const decisions=approval.reviewers.map((stage,i)=>({...scope,submissionId,finalizationRevision:2,sourceDigest,policyRevision:1,revision:i+2,stage,decision:"approve",actorAuthority:stage,actorPersonId:stage,previousState:"submitted_for_review",state:i===2?"approval_chain_complete":"submitted_for_review"}));
 const recordingEvent={...scope,...recording,action:"academic_final_grades_officially_recorded",revision:5,actorAuthority:"registrar",actorUid:"registrar-uid",actorPersonId:"registrar",studentCount:1};
 const args={head,submission,decisions,recordingEvent,schoolId:"school",offeringId:"class"};
 assert.equal(recordedApprovalReleaseMatches(args),true);
 const {programId:omittedProgram,...legacyHead}=head;
 assert.equal(recordedApprovalReleaseMatches({...args,head:legacyHead,offering:{programId:"program"}}),true);
 assert.equal(recordedApprovalReleaseMatches({...args,head:legacyHead,offering:{programId:"other"}}),false);
 assert.equal(recordedApprovalReleaseMatches({...args,head,offering:{programId:"other"}}),false);
 for(const change of [{decisions:decisions.slice(1)},{decisions:[{...decisions[0],actorPersonId:"other"},...decisions.slice(1)]},{recordingEvent:{...recordingEvent,programId:"other"}},{recordingEvent:{...recordingEvent,actorUid:"other"}},{recordingEvent:{...recordingEvent,studentCount:2}},{submission:{...submission,studentCount:2}},{submission:{...submission,officialRecording:{...recording,recordedByUid:"other"}}},{head:{...head,submissionFreeze:{...lock,state:"returned"}}},{head:{...head,submissionFreeze:null}},{submission:{...submission,submissionFreeze:{...lock,schemeRevision:2}}},{schoolId:"other"}])assert.equal(recordedApprovalReleaseMatches({...args,...change}),false);
 const {submissionFreeze:unused,...unlockedHead}=head,{submissionFreeze:unused2,...unlockedSubmission}=submission;
 assert.equal(recordedApprovalReleaseMatches({...args,head:unlockedHead,submission:{...unlockedSubmission,approval:{...approval,submissionFreezeEnabled:false}}}),true);
 assert.equal(recordedApprovalReleaseMatches({...args,submission:{...submission,approval:{...approval,submissionFreezeEnabled:false}}}),false);
});


test("formal correction preserves unique roster identities before and after recomputation",()=>{
 const {sameCorrectionRoster,planManualCorrection,planEncodingCorrection}=require("../functions/school-grade-corrections.js");
 const {computePeriodSnapshot}=require("../functions/school-class-record.js");
 const args=manualCorrectionFixture(computePeriodSnapshot),before=args.grades;
 assert.equal(sameCorrectionRoster(before,[...before].reverse(),"a"),true);
 for(const rows of [[before[0],before[0]],[before[0]],[before[0],{...before[1],personId:"foreign"}],[before[0],null]])assert.equal(sameCorrectionRoster(before,rows,"a"),false);
 assert.equal(sameCorrectionRoster(before,before,"missing"),false);
 assert.throws(()=>planManualCorrection({...args,snapshot:{...args.snapshot,grades:[before[0],before[0]]}}),/Original official evidence/);
 const valid=planManualCorrection(args);
 assert.throws(()=>planManualCorrection({...args,computePeriodSnapshot:()=>({...valid.snapshot,grades:[valid.snapshot.grades[0],valid.snapshot.grades[0]]})}),/requested final grade/);
 assert.throws(()=>planManualCorrection({...args,computePeriodSnapshot:()=>({...valid.snapshot,grades:valid.snapshot.grades.map(g=>g.personId==="b"?{...g,finalGrade:71}:g)})}),/another student's grade/);
 assert.equal(planEncodingCorrection({snapshot:args.snapshot,header:{sourceDigest:args.snapshot.sourceDigest,revision:1},grades:[before[0],before[0]],personId:"a",proposedFinalGrade:80}),null);
});


test("applied correction reconciliation binds both immutable revisions and refuses unrelated grade changes",()=>{
 const {appliedCorrectionMatches}=require("../functions/school-grade-corrections.js");
 const hash=(...v)=>require("node:crypto").createHash("sha256").update(JSON.stringify(v)).digest("hex");
 const scope={schoolId:"s",offeringId:"o",yearId:"y",termId:"t",programId:"p",sectionId:"sec",subjectId:"sub"};
 const stages=["sac","principal","registrar"],caseId=hash("o","a",1),proposal={reasonCategory:"calculation_encoding_error",reason:"Verified correction",evidenceNote:"Original calculation verified"};
 const row={...scope,...proposal,caseId,personId:"a",officialRevision:1,officialSourceDigest:"old",policyRevision:1,requiresShsCoordinator:false,requesterPersonId:"teacher",originalFinalGrade:80,proposedFinalGrade:81,
  evidence:{kind:"official_grade",sourceRevision:1,finalGrade:80},applicationProposal:{kind:"encoding",sourceDigest:"old",sourceRevision:1,verifiedFinalGrade:81},proposalRevision:1,revision:5,state:"applied",stageIndex:3,reviewers:stages,appliedRevision:2,appliedSourceDigest:"old",appliedByPersonId:"registrar"};
 const eventScope={...scope,caseId,personId:"a",officialRevision:1,officialSourceDigest:"old",policyRevision:1};
 const events=[{...eventScope,action:"academic_grade_correction_requested",revision:1,state:"submitted_for_review",actorPersonId:"teacher",originalFinalGrade:80,proposedFinalGrade:81,proposal,evidence:row.evidence,applicationProposal:row.applicationProposal},...stages.map((stage,i)=>({...eventScope,action:"academic_grade_correction_decided",revision:i+2,stage,actorAuthority:stage,actorPersonId:stage,decision:"approve",sourceStale:false,applicationSourceDigest:"old",previousState:"submitted_for_review",state:i===2?"approved_pending_application":"submitted_for_review"}))];
 const correction={caseId,personId:"a",previousOfficialRevision:1,appliedRevision:2,policyRevision:1};
 const priorHeader={...scope,revision:1,sheetRevision:3,sourceDigest:"old",studentCount:2,personIds:["a","b"]};
 const header={...priorHeader,revision:2,correction};
 const officialRecording={schoolId:"s",offeringId:"o",submissionId:hash("o",2),finalizationRevision:2,sourceDigest:"old",policyRevision:1,recordedByPersonId:"registrar",recordedByUid:"uid",origin:"approved_grade_correction",correctionCaseId:caseId};
 const head={...header,officialRecording,releasedRevision:1,academicRecordReview:{state:"pending_review",caseId,personId:"a",revision:2}};
 const receipt={...scope,state:"officially_recorded",revision:1,origin:officialRecording.origin,correctionCaseId:caseId,previousSubmissionId:hash("o",1),finalizationRevision:2,sourceDigest:"old",sheetRevision:3,studentCount:2,teacherPersonId:"teacher",approval:{policyRevision:1,requiresShsCoordinator:false,officialRecordingEnabled:true,stageIndex:3,reviewers:stages},officialRecording};
 const appliedEvent={...eventScope,action:"academic_grade_correction_applied",state:"applied",revision:5,actorAuthority:"registrar",actorPersonId:"registrar",actorUid:"uid",appliedRevision:2,appliedSourceDigest:"old",originalFinalGrade:80,correctedFinalGrade:81,academicRecordReviewRequired:true,previousReleasedRevision:1,applicationKind:"encoding",rawScoresChanged:false};
 const previousGrades=[{...scope,personId:"a",finalGrade:80,sourceDigest:"old",finalizationRevision:1},{...scope,personId:"b",finalGrade:90,sourceDigest:"old",finalizationRevision:1}];
 const grades=previousGrades.map(g=>({...g,finalizationRevision:2,finalGrade:g.personId==="a"?81:g.finalGrade}));
 const args={row,head,header,priorHeader,receipt,appliedEvent,previousGrades,grades,events,stages};
 assert.equal(appliedCorrectionMatches(args),true);
 for(const change of [{grades:[grades[0],{...grades[1],finalGrade:91}]},{grades:[grades[0],grades[0]]},{head:{...head,releasedRevision:2}},{appliedEvent:{...appliedEvent,actorUid:"other"}},{receipt:{...receipt,previousSubmissionId:"other"}},{events:events.slice(1)},{header:{...header,programId:"other"}}])assert.equal(appliedCorrectionMatches({...args,...change}),false);
});


test("corrected release receipts bind grade values and renewed academic closure",async()=>{
 const {buildCorrectedReleaseReceipt,correctedReleaseMatches,correctedClosureMatches,readCorrectedAcademicRelease}=require("../functions/school-corrected-release-evidence.js");
 const hash=(...v)=>require("node:crypto").createHash("sha256").update(JSON.stringify(v)).digest("hex");
 const scope={schoolId:"s",offeringId:"o",yearId:"y",termId:"t",programId:"p",sectionId:"sec",subjectId:"math"},caseId=hash("o","a",1),sessionId=hash("y","p","t","sec");
 const row={...scope,caseId,personId:"a",revision:5,officialRevision:1,appliedRevision:2,officialSourceDigest:"old",appliedSourceDigest:"new",policyRevision:1};
 const correction={caseId,personId:"a",previousOfficialRevision:1,appliedRevision:2,policyRevision:1};
 const header={...scope,status:"finalized",revision:2,sheetRevision:3,sourceDigest:"new",studentCount:2,personIds:["a","b"],correction};
 const grades=["a","b"].map((personId,i)=>({...scope,personId,status:"finalized",finalizationRevision:2,sheetRevision:3,sourceDigest:"new",finalGrade:85+i}));
 const receipt=buildCorrectedReleaseReceipt({row,head:{releasedRevision:1},header,grades,actorPersonId:"registrar",actorUid:"uid",deliberation:{sessionId,revision:6,state:"open",previousClosedRevision:5}});
 const head={...header,releasedRevision:2,correctedReleaseDigest:receipt.digest,officialRecording:{schoolId:"s",offeringId:"o",origin:"approved_grade_correction",correctionCaseId:caseId,submissionId:hash("o",2),finalizationRevision:2,sourceDigest:"new",policyRevision:1}};
 const args={head,header,grade:grades[0],receipt,scope};
 assert.equal(correctedReleaseMatches(args),true);
 assert.equal(correctedReleaseMatches({...args,grade:grades[1]}),true);
 for(const change of [{head:{...head,academicRecordReview:null}},{head:{...head,releasedRevision:1}},{receipt:{...receipt,caseRevision:6}},{grade:{...grades[0],finalGrade:99}},{header:{...header,personIds:["a","a"]}},{scope:{...scope,schoolId:"other"}}])assert.equal(correctedReleaseMatches({...args,...change}),false);
 const ss={schoolId:"s",yearId:"y",termId:"t",programId:"p",sectionId:"sec",sessionId};
 const session={...ss,state:"closed",revision:8,closedRevision:8,evidenceDigest:"new-evidence"},closure={...ss,revision:8,evidenceDigest:"new-evidence",studentBindings:[{personId:"a",registrationId:"reg",reviewRevision:7,contextDigest:"ctx",gradeBindings:[{offeringId:"o",subjectId:"math",revision:2,sourceDigest:"new"}]}]};
 const closureArgs={receipt,scope,session,closure,personId:"a",registrationId:"reg"};
 assert.equal(correctedClosureMatches(closureArgs),true);
 assert.equal(correctedClosureMatches({...closureArgs,session:{...session,state:"open"}}),false);
 assert.equal(correctedClosureMatches({...closureArgs,session:{...session,closedRevision:5},closure:{...closure,revision:5}}),false);
 assert.equal(correctedClosureMatches({...closureArgs,registrationId:"other"}),false);
 const map=new Map([["class_record_finalizations/o/corrected_releases/2",receipt],["academic_deliberations/"+sessionId,session],["academic_deliberations/"+sessionId+"/closures/8",closure],["academic_deliberations/"+sessionId+"/student_reviews/a/revisions/7",{...ss,personId:"a",revision:7,contextDigest:"ctx",evidenceDigest:"new-evidence"}]]);
 const readArgs={...args,get:async path=>map.get(path),personId:"a",registrationId:"reg"};
 assert.deepEqual(await readCorrectedAcademicRelease(readArgs),{releaseDigest:receipt.digest,closureRevision:8});
 map.delete("academic_deliberations/"+sessionId+"/student_reviews/a/revisions/7");
 assert.equal(await readCorrectedAcademicRelease(readArgs),null);
});
