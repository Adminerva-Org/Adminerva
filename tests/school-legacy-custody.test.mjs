import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
const {custodyId,custodyRef,validCustody,historicalTeacherLead,authorizedTeacherCustody,originalSections,custodySourceDigest,verifiedOriginalMaximum,custodyMaximum}=
  require("../functions/school-legacy-custody.js");
const {rowKey}=require("../functions/school-academics.js");
const {sameRecoveryCohort,markRecoveryOverlaps}=require("../functions/school-class-record-admin.js");
const {historicalMapping,mappingMatches,historicalPublishedGrades}=require("../functions/school-class-record-historical.js");
const schoolId="mcs-manila",assessmentId="legacy-ui-xml",offeringId="grade11-programming",
  teacherUid="original-teacher",adminUid="school-admin",oldOwner="historical-custodian";
const task={title:"Mini PETA 1 — UI/XML",ownerUid:oldOwner,maxScore:20,subject:"Computer Programming",
  ownershipBasis:"legacy-administrator-custody-not-original-author",
  deployments:[{section:"St. Carlo Acutis"}]};
const grant={schoolId,assessmentId,offeringId,teacherUid,
  originalOwnerUid:oldOwner,originalTitle:task.title,originalSubject:task.subject,
  originalMaxScore:20,originalSection:"St. Carlo Acutis",sourceDigest:custodySourceDigest(task),
  verifiedLegacyStudentIds:["legacy-one","legacy-two"],status:"active",
  reviewedBySchoolAdminUid:adminUid,reviewReason:"Teacher and original cohort verified"};
const prefix="schools/"+schoolId+"/";
const docs=new Map([
  [prefix+"legacy_assessment_custody/"+custodyId(assessmentId,offeringId),grant],
  [prefix+"staff_assignments/"+rowKey(teacherUid,offeringId),
    {schoolId,teacherUid,offeringId,status:"active"}],
  [prefix+"course_offerings/"+offeringId,{schoolId,status:"active",primaryTeacherUid:teacherUid}],
  [prefix+"memberships/"+teacherUid,{schoolId,status:"active",roles:["teacher"]}]
]);
const db={
  doc:path=>({path,get:async()=>({exists:docs.has(path),data:()=>docs.get(path),ref:{path}})}),
  collection:path=>({
    where:(field,op,id)=>{
      assert.equal(path,prefix+"staff_assignments");assert.equal(field,"offeringId");
      assert.equal(op,"==");
      return {limit:n=>({get:async()=>{
        const records=[...docs.entries()].filter(([key,value])=>key.startsWith(path+"/")&&
          value?.offeringId===id).slice(0,n);
        return {size:records.length,docs:records.map(([key,data])=>({id:key.split("/").at(-1),data:()=>data}))};
      }})};
    }
  })
};
test("historical custody is deterministic and restricted to the original pilot school",()=>{
  assert.equal(custodyId(assessmentId,offeringId),custodyId(assessmentId,offeringId));
  assert.notEqual(custodyId(assessmentId,offeringId),custodyId(assessmentId,"different-class"));
  assert.equal(custodyRef(db,schoolId,assessmentId,offeringId).path,
    prefix+"legacy_assessment_custody/"+custodyId(assessmentId,offeringId));
  assert.throws(()=>custodyRef(db,"other-school",assessmentId,offeringId));
  assert.deepEqual(originalSections({...task,targetSections:["St. Carlo Acutis"]}),["St. Carlo Acutis"]);
});
test("school custody must be explicitly approved and preserve unchanged original source metadata",()=>{
  const args={schoolId,assessmentId,offeringId,teacherUid,task,section:grant.originalSection};
  assert.equal(validCustody(grant,args),true);
  assert.equal(validCustody(grant,{...args,task:{...task,evalCriteria:"Changed source rubric"}}),false);
  assert.equal(validCustody({...grant,sourceDigest:"f".repeat(64)},args),false);
  assert.equal(validCustody(grant,{...args,task:{...task,ownershipBasis:""}}),false,
    "an ordinary private teacher-created assessment can never be delegated administratively");
  for(const [key,val] of [
    ["status","revoked"],["schoolId","other-school"],["teacherUid","another-teacher"],
    ["originalOwnerUid","different-owner"],["originalTitle","Different task"],
    ["originalMaxScore",25],["originalSubject","Other course"],
    ["originalSection","Other section"],["reviewedBySchoolAdminUid",teacherUid]
  ])assert.equal(validCustody({...grant,[key]:val},args),false,key+" must not be accepted");
  assert.equal(validCustody({...grant,verifiedLegacyStudentIds:["legacy-one","legacy-one"]},args),false);
  assert.equal(validCustody({...grant,verifiedLegacyStudentIds:[]},args),false);
  assert.equal(validCustody(grant,{...args,section:"St. Philip the Apostle"}),false);
});
test("delegated V4 Review & Grade requires an active school teacher appointment and membership",async()=>{
  const opts={db,schoolId,teacherUid,assessmentId,offeringId,task};
  const access=await authorizedTeacherCustody(opts);
  assert.equal(access.grant.verifiedLegacyStudentIds.length,2);
  assert.equal(await authorizedTeacherCustody({...opts,schoolId:"other-school"}).catch(()=>null),null);
  assert.equal(await authorizedTeacherCustody({...opts,teacherUid:"stranger"}),null);
  const key=prefix+"staff_assignments/"+rowKey(teacherUid,offeringId);
  docs.set(key,{...docs.get(key),status:"archived"});
  assert.equal(await authorizedTeacherCustody(opts),null);
  docs.set(key,{schoolId,teacherUid,offeringId,status:"active"});
});
test("historical custody matches Class Record inferred Primary Teacher but fails closed on conflicts",async()=>{
  const opts={db,schoolId,teacherUid,assessmentId,offeringId,task};
  const key=prefix+"course_offerings/"+offeringId;
  const extra=prefix+"staff_assignments/"+rowKey("another-teacher",offeringId);
  const original=docs.get(key);
  try {
    assert.ok(await authorizedTeacherCustody(opts));
    docs.set(key,{...original,primaryTeacherUid:""});
    assert.equal((await historicalTeacherLead({db,schoolId,offeringId,offering:docs.get(key)})).primarySource,"inferred");
    assert.ok(await authorizedTeacherCustody(opts),"sole active teacher is already Primary in Class Record");
    docs.set(extra,{schoolId,teacherUid:"another-teacher",offeringId,status:"active"});
    assert.equal(await authorizedTeacherCustody(opts),null,"two teachers with no explicit lead are ambiguous");
    docs.set(key,{...original,primaryTeacherUid:"another-teacher"});
    assert.equal(await authorizedTeacherCustody(opts),null,"an explicit active different teacher takes precedence");
    docs.set(extra,{schoolId,teacherUid:"another-teacher",offeringId,status:"ended"});
    assert.equal((await historicalTeacherLead({db,schoolId,offeringId,offering:docs.get(key)})).primarySource,"inferred_stale");
    assert.ok(await authorizedTeacherCustody(opts),"stale explicit teacher has no active appointment");
  } finally {docs.set(key,original);docs.delete(extra);}
});
test("Class Record historical linkage cannot be forged from another original owner",()=>{
  const offering={yearId:"year",termId:"q3",sectionId:"section",subjectId:"course"};
  const labels={yearName:"AY 2026",termName:"Q3",sectionName:"St. Carlo Acutis",
    subjectName:"Computer Programming 1"};
  const args={task,taskId:assessmentId,schoolId,ownerUid:teacherUid,offering,offeringId,labels,
    sourceSectionName:"St. Carlo Acutis",verifiedSection:true,verifiedSubject:true};
  assert.equal(historicalMapping(args),null);
  const mapping=historicalMapping({...args,custodyGrant:grant});
  assert.equal(mapping.ownerUid,teacherUid);
  assert.equal(mapping.originalOwnerUid,undefined,"custodian UID is not exposed through Class Record");
  assert.equal(mapping.custodyGrantId,custodyId(assessmentId,offeringId));
  assert.equal(mappingMatches(mapping,schoolId,offeringId,offering),true);
  assert.equal(historicalMapping({...args,custodyGrant:{...grant,status:"revoked"}}),null);
  assert.equal(historicalMapping({...args,custodyGrant:{...grant,originalSection:"Another section"}}),null);
});

test("original historical grades project only from an active custody grant and verified student identity",async()=>{
 const offering={yearId:"year",termId:"q3",sectionId:"section",subjectId:"course"};
 const labels={yearName:"AY 2026",termName:"Q3",sectionName:"St. Carlo Acutis",
   subjectName:"Computer Programming 1"};
 const mapping=historicalMapping({task,taskId:assessmentId,schoolId,ownerUid:teacherUid,
   offering,offeringId,labels,sourceSectionName:"St. Carlo Acutis",
   verifiedSection:true,custodyGrant:grant});
 const columns=[{kind:"assessment",assessmentSource:"legacy_historical",columnId:"mp1",
   taskId:assessmentId,historicalMapping:mapping,maxPoints:20}];
 const roster=[{personId:"person-one",authUid:"auth-one",legacyStudentIds:["legacy-one"]}];
 const saved=new Map([
   ["assessments/"+assessmentId,task],
   [prefix+"legacy_assessment_custody/"+custodyId(assessmentId,offeringId),grant],
   ["student_grades/legacy-one_"+assessmentId,{taskId:assessmentId,studentId:"legacy-one",
     section:"St. Carlo Acutis",score:17,maxScore:20,published:true}]
 ]);
 const dataSource={
   doc:path=>({path,get:async()=>({exists:saved.has(path),data:()=>saved.get(path)})}),
   getAll:async(...refs)=>refs.map(ref=>({
     exists:saved.has(ref.path),data:()=>saved.get(ref.path)
   }))
 };
 const args={db:dataSource,schoolId,offeringId,offering,columns,roster};
 const published=await historicalPublishedGrades(args);
 assert.equal(published.length,1);
 assert.equal(published[0].awarded,17);
 assert.equal(published[0].personId,"person-one");
 saved.set(prefix+"legacy_assessment_custody/"+custodyId(assessmentId,offeringId),
   {...grant,status:"revoked"});
 assert.deepEqual(await historicalPublishedGrades(args),[],
   "a revoked grant can never continue projecting original grades");
 saved.set(prefix+"legacy_assessment_custody/"+custodyId(assessmentId,offeringId),grant);
 saved.set("student_grades/legacy-one_"+assessmentId,{
   taskId:assessmentId,studentId:"legacy-one",section:"Another section",
   score:17,maxScore:20,published:true
 });
 assert.deepEqual(await historicalPublishedGrades(args),[],
   "a different original student section cannot be used to populate this class");
});


test("sectionless original assessment projects only independently approved exact student identities",async()=>{
 const source={...task,deployments:[],subject:""};
 const scoped={...grant,originalSubject:"",originalSection:"",sectionProof:"assessment_student_identity",
   verifiedPersonCount:2,sourceDigest:custodySourceDigest(source)};
 const offering={yearId:"year",termId:"q3",sectionId:"section",subjectId:"course"};
 const labels={yearName:"AY 2026",termName:"Q3",sectionName:"Current SIS class",subjectName:"Computer Programming 4"};
 const args={task:source,taskId:assessmentId,schoolId,ownerUid:teacherUid,offering,offeringId,labels,
   verifiedSection:true,custodyGrant:scoped};
 assert.equal(historicalMapping({...args,custodyGrant:null}),null);
 assert.equal(validCustody(scoped,{schoolId,assessmentId,offeringId,teacherUid,task:source}),true);
 assert.equal(validCustody(scoped,{schoolId,assessmentId,offeringId,teacherUid,task:{...source,targetSections:["Old class"]}}),false);
 const mapping=historicalMapping(args);
 assert.equal(mapping.sectionProof,"assessment_student_identity");
 const columns=[{kind:"assessment",assessmentSource:"legacy_historical",columnId:"mp1",
   taskId:assessmentId,historicalMapping:mapping,maxPoints:20}];
 const roster=[{personId:"p1",authUid:"auth1",legacyStudentIds:["legacy-one"]},{personId:"p3",authUid:"auth3",legacyStudentIds:["legacy-three"]}];
 const saved=new Map([
   ["assessments/"+assessmentId,source],
   [prefix+"legacy_assessment_custody/"+custodyId(assessmentId,offeringId),scoped],
   ["student_grades/legacy-one_"+assessmentId,{taskId:assessmentId,studentId:"legacy-one",score:17,maxScore:20,published:false}],
   ["student_grades/legacy-three_"+assessmentId,{taskId:assessmentId,studentId:"legacy-three",score:20,maxScore:20,published:true}]
 ]);
 const db={doc:path=>({path,get:async()=>({exists:saved.has(path),data:()=>saved.get(path)})}),
   getAll:async(...refs)=>refs.map(ref=>({exists:saved.has(ref.path),data:()=>saved.get(ref.path)}))};
 const input={db,schoolId,offeringId,offering,columns,roster};
 assert.deepEqual(await historicalPublishedGrades(input),[]);
 const grades=await historicalPublishedGrades({...input,acceptSavedLegacy:true});
 assert.equal(grades.length,1);assert.equal(grades[0].personId,"p1");assert.equal(grades[0].awarded,17);
 assert.equal(grades[0].legacyAccepted,true);
});


test("missing original maximum is recovered only from consistent recorded maxima",()=>{
 const source={...task};delete source.maxScore;
 const grades=[{taskId:assessmentId,studentId:"legacy-one",score:12,maxScore:20},{taskId:assessmentId,studentId:"legacy-two",score:17,maxScore:20}];
 const ids=["legacy-one","legacy-two"];
 assert.deepEqual(verifiedOriginalMaximum(source,grades,assessmentId,ids),{maximum:20,proof:"consistent_original_grade_maxima"});
 assert.equal(verifiedOriginalMaximum(source,grades,assessmentId,["legacy-one"]),null);
 assert.equal(verifiedOriginalMaximum(source,[...grades,{taskId:assessmentId,studentId:"legacy-three",score:15,maxScore:25}],assessmentId,ids),null);
 assert.equal(verifiedOriginalMaximum(source,grades.map(({maxScore,...grade})=>grade),assessmentId,ids),null);
 assert.equal(verifiedOriginalMaximum({...source,maxScore:0},grades,assessmentId,ids),null);
 assert.deepEqual(verifiedOriginalMaximum(task,grades,assessmentId,ids),{maximum:20,proof:"original_assessment"});
 const recovered={...grant,maximumProof:"consistent_original_grade_maxima",sourceDigest:custodySourceDigest(source)};
 assert.equal(validCustody(recovered,{schoolId,assessmentId,offeringId,teacherUid,task:source}),true);
 assert.equal(custodyMaximum(source,recovered),20);
 assert.equal(custodyMaximum(source,null),null);
 assert.equal(validCustody({...recovered,maximumProof:undefined},{schoolId,assessmentId,offeringId,teacherUid,task:source}),false);
});


test("multi-class historical recovery is scoped to exact academic period, subject, teacher and school",()=>{
 const anchor={schoolId,yearId:"2026",termId:"sem2",subjectId:"programming4",primaryTeacherUid:teacherUid,status:"active"};
 assert.equal(sameRecoveryCohort(anchor,{...anchor,sectionId:"other-section"},schoolId),true);
 for(const change of [{schoolId:"other-school"},{yearId:"2025"},{termId:"sem1"},{subjectId:"programming2"},
   {primaryTeacherUid:"other-teacher"},{status:"archived"}]){
   assert.equal(sameRecoveryCohort(anchor,{...anchor,...change},schoolId),false);
 }
 assert.equal(sameRecoveryCohort({...anchor,termId:""},anchor,schoolId),false);
});
test("multi-class recovery with overlapping canonical people blocks both classes and removes identity arrays",()=>{
 const rows=[
  {offeringId:"a",eligible:true,matchedPersonIds:["p1","p2"]},
  {offeringId:"b",eligible:true,matchedPersonIds:["p2","p3"]},
  {offeringId:"c",eligible:true,matchedPersonIds:["p4"]},
  {offeringId:"d",eligible:false,matchedPersonIds:["p4"],status:"maximum_reconciliation_required"}
 ];
 const result=markRecoveryOverlaps(rows);
 assert.equal(result[0].status,"overlapping_class_rosters");
 assert.equal(result[1].eligible,false);
 assert.equal(result[2].eligible,true);
 assert.equal(result[3].status,"maximum_reconciliation_required");
 assert.ok(result.every(row=>!("matchedPersonIds" in row)));
});

test("issued teacher-owned pre-V4 source needs independent verified grade/roster custody proof",()=>{
 const {originalOwnerUid,historicalCustodianRecord,validCustody,custodySourceDigest}=
   require("../functions/school-legacy-custody.js");
 const source={title:"Q3 Mini PETA 1 — Mobile App UI Prototype",ownerUID:"original-legacy-owner",
   subject:"Computer Programming",maxScore:20,targetSections:["Original Class"]};
 assert.equal(originalOwnerUid(source),"original-legacy-owner");
 assert.equal(historicalCustodianRecord(source),false);
 assert.equal(originalOwnerUid({...source,ownerUid:"other-owner"}),null,
   "conflicting original owner fields must fail closed");
 const scope={schoolId:"mcs-manila",assessmentId:"original-mp1",offeringId:"q3-offering",teacherUid:"current-teacher",task:source};
 const grant={
   status:"active",schoolId:scope.schoolId,assessmentId:scope.assessmentId,offeringId:scope.offeringId,
   teacherUid:scope.teacherUid,reviewedBySchoolAdminUid:"independent-admin",
   originalOwnerUid:"original-legacy-owner",originalTitle:source.title,originalSubject:source.subject,
   originalSection:"Original Class",sectionProof:"original_deployed_section",
   originalMaxScore:20,sourceDigest:custodySourceDigest(source),
   verifiedLegacyStudentIds:["legacy-s1","legacy-s2"],verifiedPersonCount:2,
   ownershipProof:"verified_original_roster_grades"
 };
 assert.equal(validCustody(grant,scope),true);
 assert.equal(validCustody({...grant,ownershipProof:undefined},scope),false,
   "a teacher-owned original cannot receive ordinary legacy-custodian delegation");
 assert.equal(validCustody({...grant,verifiedPersonCount:1},scope),false);
 assert.equal(validCustody({...grant,reviewedBySchoolAdminUid:scope.teacherUid},scope),false);
 assert.equal(validCustody(grant,{...scope,task:{...source,ownerUID:"another-owner"}}),false);
 assert.equal(validCustody(grant,{...scope,schoolId:"another-school"}),false);
});

test("historical custody preview and approval use the canonical Class Record lead without duplicating a teacher assignment",()=>{
 const {readFileSync}=require("node:fs");
 const admin=readFileSync("functions/school-class-record-admin.js","utf8");
 const custody=readFileSync("functions/school-legacy-custody.js","utf8");
 const classRecord=readFileSync("functions/school-class-record.js","utf8");
 const ui=readFileSync("js/school-admin/class-record-oversight.mjs","utf8");
 assert.match(admin,/historicalTeacherLead\(\{db,schoolId:ctx\.schoolId,offeringId,offering:classData\}\)/);
 assert.match(admin,/historicalTeacherLead\(\{db,schoolId:ctx\.schoolId,offeringId,offering:classRecord\.data\(\),tx\}\)/);
 assert.match(admin,/selectedSnapshot=\{id:anchorId,data:/);
 assert.doesNotMatch(admin,/classRecord\.data\(\)\.primaryTeacherUid!==teacherUid/);
 assert.match(custody,/teachingLead\(offering\.primaryTeacherUid,active\.map/);
 assert.match(classRecord,/resolveClassLead\(offering,activeTeacherUids\)/);
 assert.match(ui,/originalSearchStatus\.textContent="Original assessment verified/);
 assert.match(ui,/el\("cro-legacy-find-classes"\)\.click\(\)/);
 assert.match(ui,/let resolvedOriginal=null/);
 assert.match(admin,/approvalAllowed:teacherUid!==ctx\.uid/);
 assert.match(ui,/row\.eligible&&row\.approvalAllowed!==false/);
 assert.match(ui,/if\(resolvedOriginal&&generation===custodyGeneration&&custodyOffering\.value\)/);
});

test("verified historical custody uses evidence-based one-click approval and preserves independent authorization",()=>{
 const {readFileSync}=require("node:fs");
 const backend=readFileSync("functions/school-class-record-admin.js","utf8");
 const ui=readFileSync("js/school-admin/class-record-oversight.mjs","utf8");
 const page=readFileSync("school-class-records.html","utf8");
 assert.match(backend,/const reason="Verified historical source "/);
 assert.match(backend,/verifiedPeople\.size\+" of "\+roster\.length/);
 assert.match(backend,/teacherUid===ctx\.uid/);
 assert.match(backend,/tx\.get\(db\.doc\(prefix\+"memberships\/"\+ctx\.uid\)\)/);
 assert.match(backend,/custodySourceDigest\(task\.data\(\)\)/);
 assert.match(backend,/action:"legacy_assessment_custody_approved"/);
 assert.doesNotMatch(backend,/input\.confirmTitle/);
 assert.doesNotMatch(backend,/Document the original teacher and section custody proof/);
 assert.doesNotMatch(page,/id="cro-legacy-title"/);
 assert.doesNotMatch(page,/id="cro-legacy-approve-many"/);
 assert.match(page,/Approve verified class access/);
 assert.match(page,/id="cro-legacy-revoke-details"/);
 assert.match(ui,/approveMatchedClass\(row,result\)/);
 assert.match(ui,/row\.approvalAllowed===false/);
 assert.match(ui,/await scoped\("approve_legacy_custody",custodyFields\(\)\)/);
 assert.doesNotMatch(ui,/confirmTitle/);
 assert.doesNotMatch(ui,/selectedRecoveryClasses/);
 assert.match(ui,/await scoped\("revoke_legacy_custody",\{\.\.\.custodyFields\(\),reason\}\)/);
});

test("the sole School Administrator can approve their own class only with original graded evidence",()=>{
 const {validCustody,custodySourceDigest}=require("../functions/school-legacy-custody.js");
 const issued={title:"Q3 Mini PETA 1 — Mobile App UI Prototype",ownerUID:"former-account",
   maxScore:20,subject:"Computer Programming",targetSections:["St. Isidore of Seville"]};
 const args={schoolId:"mcs-manila",assessmentId:"legacy-mini-peta-1",
   offeringId:"class-verified",teacherUid:"current-school-admin",task:issued};
 const approved={schoolId:args.schoolId,assessmentId:args.assessmentId,offeringId:args.offeringId,
   teacherUid:args.teacherUid,reviewedBySchoolAdminUid:args.teacherUid,
   selfApprovedBySchoolAdmin:true,selfApprovalGradePersonCount:34,
   rosterCount:45,verifiedPersonCount:34,
   ownershipProof:"verified_original_roster_grades",
   originalOwnerUid:"former-account",originalTitle:issued.title,
   originalSubject:issued.subject,originalSection:"St. Isidore of Seville",
   originalMaxScore:20,sourceDigest:custodySourceDigest(issued),
   verifiedLegacyStudentIds:["verified-one","verified-two"],status:"active"};
 assert.equal(validCustody(approved,args),true,"verified issued original allows audited School Admin self-approval");
 assert.equal(validCustody({...approved,selfApprovedBySchoolAdmin:false},args),false);
 assert.equal(validCustody({...approved,selfApprovalGradePersonCount:14},args),false,
   "45-person class requires at least 15 distinct original graded learners");
 assert.equal(validCustody({...approved,ownershipProof:"legacy_custodian"},args),false);
 assert.equal(validCustody({...approved,verifiedPersonCount:13},args),false);
 assert.equal(validCustody({...approved,rosterCount:0},args),false);
 assert.equal(validCustody({...approved,originalOwnerUid:"other-user"},args),false);
 assert.equal(validCustody({...approved,sourceDigest:"x".repeat(64)},args),false);
 assert.equal(validCustody({...approved,schoolId:"other-school"},args),false);
 assert.equal(validCustody({...approved,status:"revoked"},args),false);
});
test("self-approval is school-admin verified, audited and never bypasses graded source integrity",()=>{
 const {readFileSync}=require("node:fs");
 const admin=readFileSync("functions/school-class-record-admin.js","utf8");
 const client=readFileSync("js/school-admin/class-record-oversight.mjs","utf8");
 assert.doesNotMatch(admin,/A different active School Administrator must approve custody/);
 assert.match(admin,/const selfApproval=teacherUid===ctx\.uid/);
 assert.match(admin,/selfApprovalSourceReady=verifiedSelfApprovalSource\(ownershipProof,/);
 assert.match(admin,/selfApproval&&currentIssuerPeople\.size!==issuedGradePeople\.size/);
 assert.match(admin,/freshProof\.size!==sourceProof\.size/);
 assert.match(admin,/selfApprovedBySchoolAdmin:selfApproval/);
 assert.match(admin,/approvalMode:preview\.approvalMode/);
 assert.match(admin,/approver\.data\(\)\.roles\?\.includes\("school_admin"\)/);
 assert.match(client,/ready for your School Administrator approval/);
 assert.doesNotMatch(client,/Another School Administrator must approve custody/);
});

test("audited original submissions may support own-class historical access without inventing a numeric grade",()=>{
 const {validCustody,custodySourceDigest}=require("../functions/school-legacy-custody.js");
 const task={title:"Q3 Mini PETA 1 — Mobile App UI Prototype",
   ownerUID:"historic-teacher",subject:"Computer Programming",maxScore:20,
   targetSections:["St. Isidore of Seville"]};
 const scope={schoolId:"mcs-manila",assessmentId:"original-mini-one",
   offeringId:"current-comprog",teacherUid:"dual-role-school-admin",task};
 const grant={status:"active",schoolId:scope.schoolId,assessmentId:scope.assessmentId,
   offeringId:scope.offeringId,teacherUid:scope.teacherUid,
   reviewedBySchoolAdminUid:scope.teacherUid,selfApprovedBySchoolAdmin:true,
   ownershipProof:"verified_original_roster_grades",rosterCount:45,
   verifiedPersonCount:34,selfApprovalGradePersonCount:0,
   selfApprovalSourceProof:"original_submissions_or_grades",selfApprovalSourcePersonCount:34,
   originalOwnerUid:"historic-teacher",originalTitle:task.title,originalSubject:task.subject,
   originalSection:"St. Isidore of Seville",originalMaxScore:20,
   sourceDigest:custodySourceDigest(task),
   verifiedLegacyStudentIds:["original-student-1","original-student-2"]};
 assert.equal(validCustody(grant,scope),true,"34 verified original submissions can prove an issued assessment");
 assert.equal(validCustody({...grant,selfApprovalSourcePersonCount:14},scope),false,
   "fewer than 15 of 45 learners cannot establish issuance");
 assert.equal(validCustody({...grant,selfApprovalSourceProof:null},scope),false,
   "zero numeric grades cannot use the older grade-only proof path");
 assert.equal(validCustody({...grant,verifiedPersonCount:3},scope),false);
 assert.equal(validCustody({...grant,originalOwnerUid:"unrelated"},scope),false);
 assert.equal(validCustody({...grant,selfApprovedBySchoolAdmin:false},scope),false);
 assert.equal(validCustody({...grant,schoolId:"another-school"},scope),false);
 assert.equal(validCustody({...grant,status:"revoked"},scope),false);
});
test("submission-backed custody retains transaction checks and reports source/grade counts separately",()=>{
 const {readFileSync}=require("node:fs");
 const admin=readFileSync("functions/school-class-record-admin.js","utf8");
 const ui=readFileSync("js/school-admin/class-record-oversight.mjs","utf8");
 assert.match(admin,/issuedSourcePeople\.size>=required/);
 assert.match(admin,/tx\.get\(db\.collection\("assessment_evidence"\)/);
 assert.match(admin,/tx\.get\(db\.collection\("student_submissions"\)/);
 assert.match(admin,/tx\.get\(db\.collection\("activity_grades"\)/);
 assert.match(admin,/freshSourcePeople\.size<required/);
 assert.match(admin,/verifiedOriginalGradeStudentCount:issuedGradePeople\.size/);
 assert.match(admin,/verifiedOriginalSourceStudentCount:issuedSourcePeople\.size/);
 assert.match(ui,/unique student\(s\) with original submissions or grades/);
 assert.match(ui,/self_approval_source_evidence_required/);
});

test("legacy administrator-custody original with 26 of 35 verified sources can be approved by the only School Admin",()=>{
 const {verifiedSelfApprovalSource,validCustody,custodySourceDigest}=
   require("../functions/school-legacy-custody.js");
 const historical={title:"Q3 Mini PETA 1 — Mobile App UI Prototype",
   ownerUid:"original-account",subject:"Computer Programming",maxScore:20,
   ownershipBasis:"legacy-administrator-custody-not-original-author",
   deployments:[{section:"St. Carlo Acutis"}]};
 const args={schoolId:"mcs-manila",assessmentId:"historical-example-id",
   offeringId:"actual-class",teacherUid:"school-admin-teacher",task:historical};
 const proof={status:"active",schoolId:args.schoolId,assessmentId:args.assessmentId,
   offeringId:args.offeringId,teacherUid:args.teacherUid,
   reviewedBySchoolAdminUid:args.teacherUid,selfApprovedBySchoolAdmin:true,
   ownershipProof:"legacy_custodian",selfApprovalSourceProof:"original_submissions_or_grades",
   rosterCount:35,verifiedPersonCount:27,selfApprovalSourcePersonCount:26,
   selfApprovalGradePersonCount:24,originalOwnerUid:historical.ownerUid,
   originalTitle:historical.title,originalSubject:historical.subject,
   originalSection:"St. Carlo Acutis",originalMaxScore:20,
   sourceDigest:custodySourceDigest(historical),
   verifiedLegacyStudentIds:["old-student-1","old-student-2"]};
 assert.equal(verifiedSelfApprovalSource("legacy_custodian",26,35),true);
 assert.equal(verifiedSelfApprovalSource("verified_original_roster_grades",26,35),true);
 assert.equal(verifiedSelfApprovalSource("legacy_custodian",11,35),false);
 assert.equal(verifiedSelfApprovalSource("legacy_custodian",36,35),false);
 assert.equal(verifiedSelfApprovalSource("unverified",26,35),false);
 assert.equal(validCustody(proof,args),true,"valid verified original must not be blocked by custody type");
 assert.equal(validCustody({...proof,selfApprovalSourcePersonCount:11},args),false);
 assert.equal(validCustody({...proof,verifiedPersonCount:11},args),false);
 assert.equal(validCustody({...proof,ownershipProof:"verified_original_roster_grades"},args),false,
   "the grant cannot impersonate a different historical ownership classification");
 assert.equal(validCustody({...proof,selfApprovalSourceProof:null},args),false,
   "old grade-only self-approval cannot be forged for a custodian source");
 assert.equal(validCustody({...proof,originalSection:"St. Isidore of Seville"},args),false);
 assert.equal(validCustody({...proof,schoolId:"another-school"},args),false);
 assert.equal(validCustody({...proof,teacherUid:"other-teacher"},args),false);
 assert.equal(validCustody({...proof,status:"revoked"},args),false);
 assert.equal(validCustody(proof,{...args,task:{...historical,ownershipBasis:""}}),false);
});
test("school-admin preview and transaction share the custody proof policy",()=>{
 const {readFileSync}=require("node:fs");
 const source=readFileSync("functions/school-class-record-admin.js","utf8");
 assert.match(source,/selfApprovalSourceReady=verifiedSelfApprovalSource\(ownershipProof,/);
 assert.match(source,/!verifiedSelfApprovalSource\(ownershipProof,freshSourcePeople\.size,roster\.length\)/);
 assert.match(source,/issuanceVerified=ownershipProof==="legacy_custodian"\|\|/);
 assert.match(source,/approver\.data\(\)\.roles\?\.includes\("school_admin"\)/);
});
