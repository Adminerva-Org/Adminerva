import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";

const require=createRequire(import.meta.url);
const {progressionGradeValid}=require("../functions/school-enrollment.js");
const source=readFileSync(new URL("../functions/school-enrollment.js",import.meta.url),"utf8");

test("numeric promotion advances exactly one grade while retention stays in grade",()=>{
  assert.equal(progressionGradeValid("promotion","7","8"),true);
  assert.equal(progressionGradeValid("promotion","7","9"),false);
  assert.equal(progressionGradeValid("promotion","7","7"),false);
  assert.equal(progressionGradeValid("retention","7","7"),true);
  assert.equal(progressionGradeValid("retention","7","8"),false);
  assert.equal(progressionGradeValid("graduation","12",null),true);
});

test("progression requires released Class Record final grades",()=>{
  assert.match(source,/class_record_finalizations/);
  assert.match(source,/releasedRevision/);
  assert.match(source,/class_record_period_grades/);
  assert.match(source,/final_grade_not_released/);
  assert.match(source,/A registration-owned class does not yet have the student's released Final Grade/);
});

test("progression preserves source registration and creates linked next placement",()=>{
  assert.match(source,/endReasonType:"progression",progressionType/);
  assert.match(source,/previousRegistrationId:registrationId,progressionType/);
  assert.match(source,/progressedToRegistrationId/);
  assert.match(source,/student_registration_progressed/);
  assert.match(source,/enrollmentSource:"official_progression"/);
});

test("graduated or progressed registrations cannot be directly restored",()=>{
  assert.match(source,/if\(restoring&&data\.progressionType\)/);
  assert.match(source,/progressed or graduated registration cannot be restored directly/);
});


test("promotion into a student-login grade requires canonical identity readiness",()=>{
  assert.match(source,/targetStudentEmailRequired=gradeRequiresStudentEmail\(targetGrade\)/);
  assert.match(source,/student_identity_required/);
  assert.match(source,/activation email or link their verified account in People & Access/);
  assert.match(source,/accountResponsibility:targetStudentEmailRequired\?"student":"guardian"/);
});

test("progression final-grade gate requires the released revision to match the student's finalized grade",()=>{
  assert.match(source,/gradeData\.status==="finalized"/);
  assert.match(source,/Number\(gradeData\.finalizationRevision\)===releasedRevision/);
});


test("student placement history is derived from canonical registrations and registrar audit records",()=>{
  assert.match(source,/if\(input\.action==="student_history"\)/);
  assert.match(source,/student_registrations/);
  assert.match(source,/directory_audit/);
  assert.match(source,/activeRegistrationCount/);
  assert.match(source,/progressedToRegistrationId/);
  assert.doesNotMatch(source.slice(
    source.indexOf('if(input.action==="student_history")'),
    source.indexOf('if(input.action==="list_registrations")')
  ),/student_grades|class_record_period_grades/);
});


test("progression blocks mismatched canonical registration rosters",()=>{
  assert.match(source,/registration_roster_mismatch/);
  assert.match(source,/registration_course_count_mismatch/);
  assert.match(source,/row\.registrationId===registrationId/);
});

test("placement history includes the initial registration audit event",()=>{
  assert.match(source,/\^student_\(\?:registration_\|registered_\)/);
});


test("cohort progression reuses individual preview and audited progression transactions",()=>{
  const frontend=readFileSync(new URL("../js/school-admin/enrollment.mjs",import.meta.url),"utf8");
  assert.match(frontend,/mapLimit\(candidates,4/);
  assert.match(frontend,/perform\("preview_progression",payload\)/);
  assert.match(frontend,/perform\("progress_registration",\{\.\.\.row\.payload,reason\}\)/);
  assert.match(frontend,/Each registration will be committed and audited independently/);
  assert.match(frontend,/paginated:true/);
  assert.match(frontend,/Apply|apply/);
});

test("cohort preview is invalidated when canonical registrations refresh",()=>{
  const frontend=readFileSync(new URL("../js/school-admin/enrollment.mjs",import.meta.url),"utf8");
  assert.match(frontend,/Registration data changed\. Preview the cohort again/);
  assert.match(frontend,/cohortPreview=null/);
  assert.match(frontend,/cohortForm\(\)\.reset\(\)/);
});


test("year-end progression is blocked before the final configured academic period",()=>{
  assert.match(source,/where\("yearId","==",source\.yearId\)/);
  assert.match(source,/source_period_not_final/);
  assert.match(source,/last active academic period configured for this year and program/);
});


test("advance returning admission is consumed by grade-gated progression instead of parallel enrollment",()=>{
  assert.match(source,/returning_application_not_ready/);
  assert.match(source,/returning_placement_mismatch/);
  assert.match(source,/expectedAdmissionRevision/);
  assert.match(source,/tx.update\(review.admissionRef,\{status:"enrolled"/);
  assert.match(source,/applicationId:review.admissionApplication\?\.applicationId\|\|null/);
  assert.match(source,/A prior academic year still has an active registration/);
});


test("registration browsing and progression use bounded pages with a fail-closed legacy client limit",()=>{
  assert.match(source,/if\(input.action==="list_progression_cohort"\)/);
  assert.match(source,/base\.limit\(61\)/);
  assert.match(source,/base\.orderBy\(FieldPath\.documentId\(\)\)\.limit\(pageSize\+1\)/);
  assert.match(source,/nextCursor:snap\.size>pageSize\?page\.at\(-1\)\.id:null/);
  assert.match(source,/if\(input.action==="list_legacy_candidates"\)/);
  assert.match(source,/liveEnrollments\.size===101/);
  assert.match(source,/Active legacy enrollments changed after preview/);
  const frontend=readFileSync(new URL("../js/school-admin/enrollment.mjs",import.meta.url),"utf8");
  assert.match(frontend,/perform\("list_progression_cohort"/);
});


const {recordedPlacementReview}=require("../functions/school-enrollment.js");
const placement={yearId:"year",termId:"term",programId:"program",sectionId:"section"};
const record=(id,fields={})=>({registrationId:id,...placement,revision:1,status:"active",createdAt:100,...fields});
const event=(id,action,createdAt,fields={})=>({auditId:id+createdAt,registrationId:id,action,createdAt,...placement,...fields});
test("recorded lifecycle preserves end and restoration gaps without claiming effective dates",()=>{
  const result=recordedPlacementReview([record("a",{revision:3})],[
    event("a","student_registered_and_enrolled",100),event("a","student_registration_ended",200),event("a","student_registration_restored",300)
  ]);
  assert.equal(result.basis,"recorded_lifecycle_only");assert.equal(result.officialEffectiveDatesVerified,false);
  assert.equal(result.consistentCount,1);
  assert.deepEqual(result.registrations[0].intervals,[{recordedFrom:100,recordedUntil:200},{recordedFrom:300,recordedUntil:null}]);
});
test("section move connects the old and new placement without overlapping recorded intervals",()=>{
  const result=recordedPlacementReview([record("a",{revision:2,status:"ended"}),record("b",{sectionId:"new",createdAt:200})],[
    event("a","student_registered_and_enrolled",100),
    event("b","student_registration_section_changed",200,{previousRegistrationId:"a",fromSectionId:"section",toSectionId:"new"})
  ]);
  assert.equal(result.consistentCount,2);
  assert.equal(result.registrations[0].intervals[0].recordedUntil,200);
  assert.equal(result.registrations[1].intervals[0].recordedFrom,200);
});
test("progression connects separate academic years using the exact audited source and target",()=>{
  const result=recordedPlacementReview([record("a",{revision:2,status:"ended"}),record("b",{yearId:"next",termId:"next-term",sectionId:"next-section",createdAt:200})],[
    event("a","student_registered_and_enrolled",100),
    event("a","student_registration_progressed",200,{targetRegistrationId:"b",fromYearId:"year",fromTermId:"term",fromProgramId:"program",fromSectionId:"section",toYearId:"next",toTermId:"next-term",toProgramId:"program",toSectionId:"next-section"})
  ]);
  assert.equal(result.consistentCount,2);
});
test("missing events, capped reads, mismatched placements and invalid timestamps never yield intervals",()=>{
  const opening=event("a","student_registered_and_enrolled",100);
  for(const result of [
    recordedPlacementReview([record("a",{revision:2})],[opening]),
    recordedPlacementReview([record("a")],[opening],{complete:false}),
    recordedPlacementReview([record("a")],[{...opening,sectionId:"other"}]),
    recordedPlacementReview([record("a")],[{...opening,createdAt:null}]),
    recordedPlacementReview([record("a",{status:"ended"})],[opening]),
    recordedPlacementReview([record("a",{revision:2})],[opening,event("a","student_registration_restored",100)])
  ]){
    assert.equal(result.reviewCount,1);assert.deepEqual(result.registrations[0].intervals,[]);
  }
});
test("overlapping same-period placements require review for both records",()=>{
  const result=recordedPlacementReview([record("a"),record("b",{sectionId:"other",createdAt:150})],[
    event("a","student_registered_and_enrolled",100),event("b","student_registered_and_enrolled",150,{sectionId:"other"})
  ]);
  assert.equal(result.reviewCount,2);assert.ok(result.registrations.every(row=>row.intervals.length===0));
});


const {validateEffectivePlacementDates}=require("../functions/school-enrollment.js");
const dateBounds={startDate:"2026-06-01",endDate:"2027-03-31",today:"2026-12-07"};
const reviewed=(registrationId,intervals)=>({registrationId,state:"audit_consistent",intervals});
test("effective date review verifies the entire academic period with explicit inclusive dates",()=>{
  const records=[reviewed("a",[{recordedFrom:100,recordedUntil:200}]),reviewed("b",[{recordedFrom:200,recordedUntil:null}])];
  const entries=[{registrationId:"a",intervals:[{firstDate:"2026-06-01",lastDate:"2026-07-31"}]},{registrationId:"b",intervals:[{firstDate:"2026-08-01",lastDate:null}]}];
  assert.deepEqual(validateEffectivePlacementDates({...dateBounds,records,entries}),entries);
  for(const bad of [
    [entries[0]], [entries[0],entries[0]],
    [entries[0],{...entries[1],intervals:[{firstDate:"2026-07-31",lastDate:null}]}],
    [entries[0],{...entries[1],intervals:[{firstDate:"2027-01-01",lastDate:null}]}],
    [entries[0],{...entries[1],intervals:[{firstDate:"2026-08-01",lastDate:"2026-09-01"}]}],
    [{...entries[0],intervals:[{firstDate:"2026-06-01",lastDate:null}]},entries[1]],
    [{...entries[0],intervals:[{firstDate:"2026-05-31",lastDate:"2026-07-31"}]},entries[1]],
    [{...entries[0],intervals:[{firstDate:"2026-06-31",lastDate:"2026-07-31"}]},entries[1]]
  ])assert.throws(()=>validateEffectivePlacementDates({...dateBounds,records,entries:bad}));
  assert.throws(()=>validateEffectivePlacementDates({...dateBounds,records:[{...records[0],state:"review_required"},records[1]],entries}));
});
test("restoration requires separate non-overlapping reviewed enrollment intervals",()=>{
  const records=[reviewed("a",[{recordedFrom:100,recordedUntil:200},{recordedFrom:300,recordedUntil:null}])];
  const entries=[{registrationId:"a",intervals:[{firstDate:"2026-06-01",lastDate:"2026-07-01"},{firstDate:"2026-08-01",lastDate:null}]}];
  assert.deepEqual(validateEffectivePlacementDates({...dateBounds,records,entries}),entries);
  assert.throws(()=>validateEffectivePlacementDates({...dateBounds,records,entries:[{registrationId:"a",intervals:[{firstDate:"2026-06-01",lastDate:"2026-08-01"},{firstDate:"2026-08-01",lastDate:null}]}]}));
});
test("attestation is revision-bound, requires school membership, and preserves prior evidence in the transaction",()=>{
  assert.match(source,/if\(ctx\.platformOverride\)deny\("permission-denied","A school Registrar or School Administrator membership is required for official date review/);
  assert.match(source,/await requireCurrentAdmin\(tx\);\s*const review=await effectiveDateContext/);
  assert.match(source,/review\.token!==input\.token/);
  assert.match(source,/row\.prior\.lifecycleRevision===row\.revision/);
  assert.match(source,/previousReviews:prior,changes,createdAt:now/);
  assert.match(source,/\{effectiveDateReview:evidence\}/);
});


// Exercise the actual callable with a small transactional document adapter.
function placementServiceFixture(){
  const root="schools/review-school/",personId="learner",registrationId="registration";
  const rows=new Map(Object.entries({
    "platform_schools/review-school":{state:"active",compatibilityMode:"v4_only"},
    [root+"memberships/registrar"]:{schoolId:"review-school",status:"active",roles:["registrar"]},
    [root+"memberships/teacher"]:{schoolId:"review-school",status:"active",roles:["teacher"]},
    "platform_admins/platform":{status:"active",role:"platform_admin"},
    [root+"configuration/profile"]:{schoolId:"review-school",timezone:"Asia/Manila"},
    [root+"academic_years/year"]:{schoolId:"review-school",startDate:"2020-06-01",endDate:"2021-03-31"},
    [root+"terms/term"]:{schoolId:"review-school",yearId:"year",programId:"program",startDate:"2020-06-01",endDate:"2021-03-31"},
    [root+"sections/section"]:{schoolId:"review-school",programId:"program",name:"Section A"},
    [root+"people/"+personId]:{schoolId:"review-school",kind:"student",displayName:"Fixture student"},
    [root+"student_registrations/"+registrationId]:{schoolId:"review-school",personId,...placement,status:"active",revision:1,createdAt:100},
    [root+"directory_audit/registered"]:{schoolId:"review-school",personId,registrationId,...placement,action:"student_registered_and_enrolled",createdAt:100}
  }));
  let sequence=0,beforeTransaction=null;
  const snapshot=path=>({id:path.split("/").at(-1),ref:doc(path),exists:rows.has(path),data:()=>rows.get(path)});
  const doc=path=>({path,id:path.split("/").at(-1),get:async()=>snapshot(path)});
  const collection=(path,filters=[],cap=Infinity,cursor=null)=>({
    doc:(id)=>doc(path+"/"+(id||"audit-"+(++sequence))),
    where:(field,op,value)=>collection(path,[...filters,[field,value]],cap,cursor),
    limit:n=>collection(path,filters,n,cursor),select:()=>collection(path,filters,cap,cursor),
    orderBy:()=>collection(path,filters,cap,cursor),startAfter:id=>collection(path,filters,cap,id),
    get:async()=>{const docs=[...rows.keys()].filter(k=>k.startsWith(path+"/")&&!k.slice(path.length+1).includes("/")&&filters.every(([field,value])=>rows.get(k)[field]===value)).sort().filter(k=>!cursor||k.split("/").at(-1)>cursor).slice(0,cap).map(snapshot);return {docs,size:docs.length};}
  });
  const db={doc,collection,runTransaction:async fn=>{
    if(beforeTransaction){beforeTransaction();beforeTransaction=null;}
    const writes=[];
    const result=await fn({get:ref=>ref.get(),update:(ref,value)=>writes.push([ref.path,{...rows.get(ref.path),...value}]),create:(ref,value)=>writes.push([ref.path,value])});
    for(const [path,value] of writes)rows.set(path,value);
    return result;
  }};
  const service=require("../functions/school-enrollment.js").createSchoolEnrollmentService({db});
  const call=(action,extra={},uid="registrar")=>service({auth:{uid,token:{email_verified:true,email:uid+"@example.test"}},data:{schoolId:"review-school",personId,yearId:"year",termId:"term",action,...extra}});
  return {call,rows,root,registrationId,onTransaction:fn=>{beforeTransaction=fn;}};
}
test("official date callable binds evidence to exact revision, rejects stale writes and preserves lifecycle",async()=>{
  const h=placementServiceFixture(),preview=await h.call("preview_effective_placement_dates");
  assert.equal(preview.current,false);
  const data={token:preview.token,evidenceReference:"Official register R-1",reason:"Verified official register",entries:[{registrationId:h.registrationId,intervals:[{firstDate:"2020-06-05",lastDate:null}]}]};
  const receipt=await h.call("save_effective_placement_dates",data);
  const path=h.root+"student_registrations/"+h.registrationId,row=h.rows.get(path);
  assert.equal(row.revision,1);assert.equal(row.createdAt,100);assert.equal(row.status,"active");
  assert.equal(row.effectiveDateReview.reviewId,receipt.reviewId);
  assert.equal((await h.call("preview_effective_placement_dates")).current,true);
  await assert.rejects(h.call("save_effective_placement_dates",data),/changed/);
  const next=await h.call("preview_effective_placement_dates");
  const correction=await h.call("save_effective_placement_dates",{...data,token:next.token,entries:[{registrationId:h.registrationId,intervals:[{firstDate:"2020-06-06",lastDate:null}]}]});
  assert.equal(h.rows.get(h.root+"directory_audit/"+correction.reviewId).previousReviews[0].review.reviewId,receipt.reviewId);
  h.rows.set(path,{...h.rows.get(path),revision:2,status:"ended"});
  await assert.rejects(h.call("preview_effective_placement_dates"),/conflicting registration history/);
});
test("official date callable denies teacher, platform override, other school and revoked membership",async()=>{
  const h=placementServiceFixture();
  for(const uid of ["teacher","platform"])await assert.rejects(h.call("preview_effective_placement_dates",{},uid),e=>e.code==="permission-denied");
  await assert.rejects(h.call("preview_effective_placement_dates",{schoolId:"other-school"}),e=>e.code==="permission-denied");
  const preview=await h.call("preview_effective_placement_dates");
  h.onTransaction(()=>h.rows.set(h.root+"memberships/registrar",{schoolId:"review-school",status:"suspended",roles:["registrar"]}));
  await assert.rejects(h.call("save_effective_placement_dates",{token:preview.token,evidenceReference:"Official register",reason:"Verified official register",entries:[{registrationId:h.registrationId,intervals:[{firstDate:"2020-06-05",lastDate:null}]}]}),e=>e.code==="permission-denied");
  assert.equal(h.rows.get(h.root+"student_registrations/"+h.registrationId).effectiveDateReview,undefined);
});


test("historical candidate review never treats missing or stale date evidence as non-enrollment",async()=>{
  const h=placementServiceFixture(),scope={sectionId:"section",date:"2020-06-04"};
  let result=await h.call("historical_section_roster_review",scope);
  assert.equal(result.items[0].state,"review_required");
  assert.equal(result.items[0].registerPreparation.state,"review_required");
  assert.equal(result.officialRosterVerified,false);assert.equal(result.attendanceDenominatorAvailable,false);
  const preview=await h.call("preview_effective_placement_dates");
  const receipt=await h.call("save_effective_placement_dates",{token:preview.token,evidenceReference:"Official register",reason:"Verified register",entries:[{registrationId:h.registrationId,intervals:[{firstDate:"2020-06-05",lastDate:null}]}]});
  result=await h.call("historical_section_roster_review",scope);
  assert.equal(result.items[0].state,"not_enrolled_on_date");
  result=await h.call("historical_section_roster_review",{...scope,date:"2020-06-05"});
  assert.equal(result.items[0].state,"eligible");assert.equal(result.items[0].reviewId,receipt.reviewId);
  result=await h.call("historical_section_roster_review",{...scope,date:"2021-03-31"});
  assert.equal(result.items[0].state,"eligible");
  const auditPath=h.root+"directory_audit/"+receipt.reviewId;
  h.rows.set(auditPath,{...h.rows.get(auditPath),changes:[]});
  result=await h.call("historical_section_roster_review",{...scope,date:"2020-06-05"});
  assert.equal(result.items[0].state,"review_required");
  await assert.rejects(h.call("historical_section_roster_review",scope,"teacher"),e=>e.code==="permission-denied");
  await assert.rejects(h.call("historical_section_roster_review",scope,"platform"),e=>e.code==="permission-denied");
  await assert.rejects(h.call("historical_section_roster_review",{...scope,date:"2021-04-01"}),e=>e.code==="invalid-argument");
});
test("historical placement date resolver keeps restored gaps and inclusive endpoints distinct",()=>{
  const {resolveEffectivePlacementOnDate}=require("../functions/school-enrollment.js");
  const review={current:true,startDate:"2020-06-01",endDate:"2021-03-31",today:"2021-03-31",records:[{registrationId:"r",revision:3,prior:{reviewId:"review",lifecycleRevision:3,intervals:[{firstDate:"2020-06-05",lastDate:"2020-07-01"},{firstDate:"2020-08-01",lastDate:null}]}}]};
  assert.equal(resolveEffectivePlacementOnDate(review,"2020-07-01","r").state,"eligible");
  assert.equal(resolveEffectivePlacementOnDate(review,"2020-07-02","r").state,"not_enrolled_on_date");
  assert.equal(resolveEffectivePlacementOnDate(review,"2020-08-01","r").state,"eligible");
  assert.equal(resolveEffectivePlacementOnDate({...review,current:false},"2020-08-01","r").state,"review_required");
  assert.equal(resolveEffectivePlacementOnDate(review,"2020-08-01","unknown").state,"review_required");
});


test("SF1 core readiness uses school-owned canonical profile, LRN claim and guardian contact without exposing private values",async()=>{
  const h=placementServiceFixture(),root=h.root,personId="learner",lrn="123456789012";
  h.rows.set(root+"people/"+personId,{schoolId:"review-school",kind:"student",displayName:"Canonical student",studentNumber:"S-001",birthDate:"2010-01-01"});
  h.rows.set(root+"student_registrar_profiles/"+personId,{schoolId:"review-school",personId,lrn,lrnState:"verified",sex:"female",birthPlace:"Fixture province",addressLine:"Fixture address",barangay:"Fixture barangay",cityMunicipality:"Fixture city",province:"Fixture province"});
  const {legalNameIdentityBasis}=require("../functions/school-student-records.js");
  const person=h.rows.get(root+"people/"+personId),profilePath=root+"student_registrar_profiles/"+personId;
  h.rows.set(profilePath,{...h.rows.get(profilePath),legalNameReview:{state:"verified",givenName:"Fixture",familyName:"Learner",middleNameState:"none",suffixState:"none",evidenceReference:"Private evidence R-1",verifiedAt:123,verifiedByUid:"registrar",identityBasis:legalNameIdentityBasis(person)}});
  const claimId=createHash("sha256").update(JSON.stringify(["lrn",lrn])).digest("hex");
  h.rows.set(root+"student_lrn_claims/"+claimId,{schoolId:"review-school",personId,status:"active"});
  h.rows.set(root+"guardian_relationships/relationship",{schoolId:"review-school",studentPersonId:personId,guardianContactId:"contact",relationship:"Guardian",isPrimary:true,status:"active"});
  h.rows.set(root+"guardian_contacts/contact",{schoolId:"review-school",status:"active",displayName:"Fixture guardian",mobile:"09123456789"});
  h.rows.set(root+"sections/section",{...h.rows.get(root+"sections/section"),gradeLevel:"7"});
  h.rows.set(root+"student_registrations/"+h.registrationId,{...h.rows.get(root+"student_registrations/"+h.registrationId),gradeLevel:"7",displayName:"Old snapshot"});
  const scope={sectionId:"section",date:"2020-06-05"};
  let result=await h.call("historical_section_roster_review",scope),item=result.items[0];
  assert.equal(item.displayName,"Canonical student");
  assert.equal(item.registerPreparation.state,"core_fields_available");
  assert.equal(item.registerPreparation.officialFormReady,false);
  assert.equal(item.state,"review_required");
  for(const privateValue of [lrn,"Fixture address","09123456789","Fixture guardian","2010-01-01","Private evidence R-1"])assert.equal(JSON.stringify(result).includes(privateValue),false);
  h.rows.set(root+"people/"+personId,{...person,displayName:"Corrected canonical student"});
  result=await h.call("historical_section_roster_review",scope);
  assert.ok(result.items[0].registerPreparation.issues.includes("legal_name_review"));
  h.rows.set(root+"student_lrn_claims/"+claimId,{schoolId:"review-school",personId:"other",status:"active"});
  result=await h.call("historical_section_roster_review",scope);
  assert.ok(result.items[0].registerPreparation.issues.includes("lrn_review"));
  h.rows.set(root+"guardian_contacts/contact",{schoolId:"other-school",status:"active",displayName:"Other school contact",mobile:"09123456789"});
  result=await h.call("historical_section_roster_review",scope);
  assert.ok(result.items[0].registerPreparation.issues.includes("guardian_contact_review"));
  assert.equal(JSON.stringify(result).includes("Other school contact"),false);
});


test("saved attendance membership compares only canonical scoped saved rows, not marks or notes",async()=>{
  const h=placementServiceFixture(),scope={sectionId:"section",date:"2020-06-05"};
  let result=await h.call("historical_section_roster_review",scope);
  assert.equal(result.items[0].attendanceComparison,"no_saved_day");
  const preview=await h.call("preview_effective_placement_dates");
  await h.call("save_effective_placement_dates",{token:preview.token,evidenceReference:"Official register",reason:"Verified register",entries:[{registrationId:h.registrationId,intervals:[{firstDate:"2020-06-05",lastDate:null}]}]});
  const path=h.root+"attendance_days/"+createHash("sha256").update(JSON.stringify(["year","section",scope.date])).digest("hex");
  const day={schoolId:"review-school",yearId:"year",sectionId:"section",date:scope.date,status:"active",dayType:"instruction",revision:2,entries:{learner:{status:"absent",note:"Private attendance note"},otherLearner:{status:"present",note:"Other private note"}}};
  h.rows.set(path,day);
  result=await h.call("historical_section_roster_review",scope);
  assert.equal(result.items[0].attendanceComparison,"eligible_row_saved");
  assert.equal(result.attendanceComparison.revision,2);assert.equal(result.attendanceComparison.savedRowCount,2);
  assert.equal(result.attendanceComparison.completeReconciliation,false);
  for(const value of ["Private attendance note","Other private note","otherLearner",'"absent"','"present"'])assert.equal(JSON.stringify(result).includes(value),false);
  h.rows.set(path,{...day,entries:{otherLearner:{status:"present"}}});
  result=await h.call("historical_section_roster_review",scope);
  assert.equal(result.items[0].attendanceComparison,"eligible_row_missing");
  h.rows.set(path,{...day,schoolId:"other-school"});
  result=await h.call("historical_section_roster_review",scope);
  assert.equal(result.items[0].attendanceComparison,"unavailable");
  assert.equal(result.attendanceComparison.savedRowCount,null);
  h.rows.set(path,{...day,dayType:"holiday",entries:{}});
  result=await h.call("historical_section_roster_review",scope);
  assert.equal(result.items[0].attendanceComparison,"saved_non_instruction");
  assert.equal(result.attendanceDenominatorAvailable,false);
});
test("working register export contains scope and coverage warnings, rejects changed pages, and allowlists private data",async()=>{
  const {appendCandidatePage,registerWorkingRows}=await import("../js/school-admin/register-working-report.mjs");
  const {buildTabularXlsx}=await import("../js/core/tabular-xlsx.mjs");
  const scope={schoolId:"review-school",yearId:"year",termId:"term",sectionId:"section",date:"2020-06-05"};
  const result={...scope,officialRosterVerified:false,attendanceDenominatorAvailable:false,asOf:1591315200000,invalidRecords:1,nextCursor:"r1",attendanceComparison:{revision:2},items:[{registrationId:"r1",personId:"p1",studentNumber:"001",displayName:"=1+1",state:"eligible",registerPreparation:{state:"review_required",issues:["lrn_review"]},attendanceComparison:"eligible_row_saved",lrn:"PRIVATE-LRN",guardian:"PRIVATE-GUARDIAN",note:"PRIVATE-NOTE"}]};
  const first=appendCandidatePage(null,result,scope),rows=registerWorkingRows(first);
  assert.match(rows[0][0],/INTERNAL WORKING COPY/);assert.match(rows[4][1],/PARTIAL/);
  assert.equal(rows[8][0],"001");assert.equal(rows[8][1],"=1+1");assert.equal(rows[8][6],2);
  assert.equal(JSON.stringify(rows).includes("PRIVATE-"),false);
  assert.throws(()=>appendCandidatePage(first,{...result,nextCursor:null},scope),/pages changed/);
  assert.throws(()=>appendCandidatePage(first,{...result,schoolId:"other",nextCursor:null,items:[]},scope),/scope/);
  const last=appendCandidatePage(first,{...result,nextCursor:null,invalidRecords:0,items:[{...result.items[0],registrationId:"r2",state:"review_required"}]},scope);
  assert.equal(last.records.length,2);assert.equal(last.invalidRecords,1);assert.match(registerWorkingRows(last)[4][1],/completeness NOT verified/);
  const bytes=buildTabularXlsx(rows,{sheetName:"Internal review",headerRow:8,freezeColumns:2});
  const zipText=new TextDecoder().decode(bytes);
  assert.match(zipText,/t="inlineStr"/);assert.match(zipText,/=1\+1/);assert.doesNotMatch(zipText,/<f>/);
  assert.equal(zipText.includes("PRIVATE-"),false);
});


test("movement review distinguishes recorded event time from attested enrollment boundaries and restoration gaps",()=>{
  const {registrationMovementReview}=require("../functions/school-enrollment.js");
  const registrations=[record("a",{revision:3})],events=[event("a","student_registered_and_enrolled",100),event("a","student_registration_ended",200,{endReasonType:"withdrawal"}),event("a","student_registration_restored",300)];
  const history={complete:true,registrations,events,placementReview:recordedPlacementReview(registrations,events)};
  const unverified=registrationMovementReview(history,null,"a","2026-06-15");
  assert.equal(unverified.state,"effective_dates_required");
  assert.deepEqual(unverified.events.map(row=>row.type),["registration_opened","withdrawal","registration_restored"]);
  assert.ok(unverified.events.every(row=>row.enrollmentDate===null));
  const review={current:true,records:[{registrationId:"a",revision:3,prior:{intervals:[{firstDate:"2026-06-01",lastDate:"2026-06-30"},{firstDate:"2026-07-05",lastDate:null}]}}]};
  const verified=registrationMovementReview(history,review,"a","2026-06-30");
  assert.equal(verified.state,"verified_enrollment_boundaries");assert.equal(verified.events.length,2);
  assert.equal(verified.events[1].enrollmentDate,"2026-06-30");assert.equal(verified.events[1].dateBasis,"last_enrolled_day");
  assert.equal(registrationMovementReview(history,review,"a","2026-07-05").events.at(-1).type,"registration_restored");
  assert.equal(registrationMovementReview({...history,complete:false},review,"a","2026-07-05").state,"review_required");
});
test("movement review verifies reciprocal section replacement and progression links, never guesses transfer-in",()=>{
  const {registrationMovementReview}=require("../functions/school-enrollment.js");
  const registrations=[record("a",{revision:2,status:"ended",endReasonType:"section_change",replacedByRegistrationId:"b"}),record("b",{sectionId:"new",createdAt:200,revision:2,status:"ended",previousRegistrationId:"a",progressedToRegistrationId:"c",endReasonType:"progression",progressionType:"promotion"}),record("c",{yearId:"next",termId:"next-term",sectionId:"next-section",createdAt:300,previousRegistrationId:"b"})];
  const events=[event("a","student_registered_and_enrolled",100),event("b","student_registration_section_changed",200,{previousRegistrationId:"a",fromSectionId:"section",toSectionId:"new"}),event("b","student_registration_progressed",300,{progressionType:"promotion",targetRegistrationId:"c",fromYearId:"year",fromTermId:"term",fromProgramId:"program",fromSectionId:"new",toYearId:"next",toTermId:"next-term",toProgramId:"program",toSectionId:"next-section"})];
  const history={complete:true,registrations,events,placementReview:recordedPlacementReview(registrations,events)};
  assert.deepEqual(registrationMovementReview(history,null,"a","2026-06-30").events.map(row=>row.type),["registration_opened","section_change_out"]);
  assert.deepEqual(registrationMovementReview(history,null,"b","2026-06-30").events.map(row=>row.type),["section_change_in","promotion_out"]);
  assert.deepEqual(registrationMovementReview(history,null,"c","2026-06-30").events.map(row=>row.type),["promotion_in"]);
  const conflict={...history,registrations:registrations.map(row=>row.registrationId==="b"?{...row,previousRegistrationId:"wrong"}:row)};
  assert.equal(registrationMovementReview(conflict,null,"a","2026-06-30").state,"review_required");
});
test("historical candidate callable exposes only movement classification and enrollment boundary",async()=>{
  const h=placementServiceFixture(),scope={sectionId:"section",date:"2020-06-05"};
  const initial=await h.call("historical_section_roster_review",scope);
  assert.equal(initial.items[0].movement.state,"effective_dates_required");
  assert.equal(initial.items[0].movement.events[0].type,"registration_opened");
  const preview=await h.call("preview_effective_placement_dates");
  await h.call("save_effective_placement_dates",{token:preview.token,evidenceReference:"Private evidence reference",reason:"Private attestation reason",entries:[{registrationId:h.registrationId,intervals:[{firstDate:"2020-06-05",lastDate:null}]}]});
  const verified=await h.call("historical_section_roster_review",scope);
  assert.equal(verified.items[0].movement.state,"verified_enrollment_boundaries");
  assert.equal(verified.items[0].movement.events[0].enrollmentDate,"2020-06-05");
  assert.equal(JSON.stringify(verified).includes("Private evidence reference"),false);
  assert.equal(JSON.stringify(verified).includes("Private attestation reason"),false);
});
test("movement working copy uses allowlisted event labels and does not imply official transfer dates",async()=>{
  const {movementLabels}=await import("../js/school-admin/register-working-report.mjs");
  const labels=movementLabels({state:"verified_enrollment_boundaries",complete:true,events:[{type:"transfer_out",dateBasis:"last_enrolled_day",enrollmentDate:"2026-06-30",recordedAt:200,reason:"Private transfer reason"}]});
  assert.match(labels[0],/Transfer out · Last enrolled day: 2026-06-30/);
  assert.equal(JSON.stringify(labels).includes("Private transfer reason"),false);
  assert.match(movementLabels({state:"effective_dates_required",events:[{type:"registration_opened",recordedAt:100}]})[0],/unverified/);
});


test("reverse saved roster review distinguishes missing selected-period candidates from unresolved identity, without marks or cross-school data",async()=>{
  const h=placementServiceFixture(),scope={sectionId:"section",date:"2020-06-05"};
  const path=h.root+"attendance_days/"+createHash("sha256").update(JSON.stringify(["year","section",scope.date])).digest("hex");
  assert.equal((await h.call("historical_saved_roster_review",scope)).state,"not_saved");
  const day={schoolId:"review-school",yearId:"year",sectionId:"section",date:scope.date,status:"active",dayType:"instruction",revision:3,entries:{learner:{status:"present"},savedOnly:{status:"absent",note:"Private note"},foreign:{status:"late"},missing:{status:"excused"}}};
  h.rows.set(path,day);
  h.rows.set(h.root+"people/savedOnly",{schoolId:"review-school",kind:"student",displayName:"Saved learner",studentNumber:"002"});
  h.rows.set(h.root+"people/foreign",{schoolId:"other-school",kind:"student",displayName:"Foreign private identity"});
  let result=await h.call("historical_saved_roster_review",scope);
  assert.equal(result.state,"reviewed");assert.equal(result.savedRowCount,4);assert.equal(result.matchedSavedCount,1);assert.equal(result.unmatchedSavedCount,3);
  assert.equal(result.unresolvedIdentityCount,2);assert.equal(result.omittedDetailCount,0);assert.equal(result.items.length,1);
  assert.equal(result.items[0].personId,"savedOnly");assert.equal(result.attendanceDenominatorAvailable,false);
  for(const value of ["Foreign private identity",'"foreign"','"missing"',"Private note",'"absent"','"present"'])assert.equal(JSON.stringify(result).includes(value),false);
  h.rows.set(h.root+"student_registrations/otherPeriod",{...h.rows.get(h.root+"student_registrations/"+h.registrationId),personId:"savedOnly",termId:"different"});
  result=await h.call("historical_saved_roster_review",scope);
  assert.equal(result.unmatchedSavedCount,3);
  h.rows.set(h.root+"student_registrations/conflict",{...h.rows.get(h.root+"student_registrations/"+h.registrationId),schoolId:"other-school"});
  result=await h.call("historical_saved_roster_review",scope);
  assert.equal(result.state,"candidate_conflict");assert.equal(result.unmatchedSavedCount,null);assert.deepEqual(result.items,[]);
  await assert.rejects(h.call("historical_saved_roster_review",scope,"teacher"),e=>e.code==="permission-denied");
  await assert.rejects(h.call("historical_saved_roster_review",scope,"platform"),e=>e.code==="permission-denied");
});
test("reverse scan fails closed at registration cap and detects invalid day ownership",async()=>{
  const h=placementServiceFixture(),scope={sectionId:"section",date:"2020-06-05"};
  const path=h.root+"attendance_days/"+createHash("sha256").update(JSON.stringify(["year","section",scope.date])).digest("hex");
  const day={schoolId:"review-school",yearId:"year",sectionId:"section",date:scope.date,status:"active",dayType:"instruction",revision:1,entries:{learner:{status:"present"}}};
  h.rows.set(path,day);
  for(let i=0;i<500;i++)h.rows.set(h.root+"student_registrations/extra"+i,{...h.rows.get(h.root+"student_registrations/"+h.registrationId)});
  let result=await h.call("historical_saved_roster_review",scope);
  assert.equal(result.state,"candidate_limit");assert.equal(result.candidateScanComplete,false);assert.equal(result.unmatchedSavedCount,null);
  h.rows.set(path,{...day,schoolId:"other-school"});
  result=await h.call("historical_saved_roster_review",scope);
  assert.equal(result.state,"unavailable");assert.equal(result.savedRowCount,null);
});
test("reverse working report preserves selected-period limitation and rejects changed scope or invalid counts",async()=>{
  const {appendCandidatePage,attachReverseReview,registerWorkingRows}=await import("../js/school-admin/register-working-report.mjs");
  const scope={schoolId:"school",yearId:"year",termId:"term",sectionId:"section",date:"2020-06-05"};
  const page={...scope,officialRosterVerified:false,attendanceDenominatorAvailable:false,asOf:1591315200000,invalidRecords:0,nextCursor:"r1",attendanceComparison:{revision:3},items:[]};
  const report=appendCandidatePage(null,page,scope);
  const reverse={...scope,state:"reviewed",officialRosterVerified:false,attendanceDenominatorAvailable:false,asOf:1591315200000,candidateScanComplete:true,attendanceRevision:3,savedRowCount:2,candidateRecordCount:1,matchedSavedCount:1,unmatchedSavedCount:1,unresolvedIdentityCount:0,omittedDetailCount:0,items:[{personId:"p2",displayName:"Saved only",studentNumber:"002",state:"saved_row_without_selected_period_candidate",note:"PRIVATE-NOTE"}]};
  const joined=attachReverseReview(report,reverse),rows=registerWorkingRows(joined);
  assert.match(rows[6][1],/Candidate presence is not enrollment eligibility/);
  assert.equal(rows.at(-1)[2],"Saved row only");assert.match(rows.at(-1)[3],/eligibility unresolved/);
  assert.equal(JSON.stringify(rows).includes("PRIVATE-NOTE"),false);
  assert.throws(()=>attachReverseReview(report,{...reverse,schoolId:"other"}),/scope/);
  assert.throws(()=>attachReverseReview(report,{...reverse,unmatchedSavedCount:2}),/coverage/);
  assert.equal(appendCandidatePage(joined,{...page,nextCursor:null,attendanceComparison:{revision:4}},scope).reverseReview,null);
});


test("annual registration coverage deduplicates person IDs and separates overlapping placements from ending records",()=>{
  const {summarizeAnnualRegistrations}=require("../functions/school-enrollment.js");
  const schoolId="school",yearId="year",programs=new Map([["p",{schoolId,name:"Program"}]]),terms=new Map([["t1",{schoolId,yearId,programId:"p",name:"First"}],["t2",{schoolId,yearId,programId:"p",name:"Second"}]]),sections=new Map([["s1",{schoolId,programId:"p",gradeLevel:"7",name:"A"}],["s2",{schoolId,programId:"p",gradeLevel:"7",name:"B"}]]);
  const row={schoolId,yearId,programId:"p",termId:"t1",sectionId:"s1",gradeLevel:"7",personId:"learner",status:"active"};
  const result=summarizeAnnualRegistrations([row,{...row,status:"ended",endReasonType:"section_change"},{...row,termId:"t2",sectionId:"s2"},{...row,sectionId:"missing"},{...row,personId:"other",status:"ended",endReasonType:"progression",progressionType:"promotion"},{...row,personId:"invalid",schoolId:"foreign"},{...row,personId:"third",status:"ended",endReasonType:"progression",progressionType:"withdrawal"}],{schoolId,yearId,terms,programs,sections});
  assert.equal(result.recordCount,7);assert.equal(result.distinctPersonIds,3);
  assert.equal(result.distinctWithActiveRecord,1);assert.equal(result.distinctWithEndedRecord,3);assert.equal(result.distinctWithBoth,1);
  assert.equal(result.duplicateActivePersonPeriods,1);assert.equal(result.invalidRecords,1);assert.equal(result.unresolvedPlacementRecords,1);
  assert.equal(result.endings.section_change,1);assert.equal(result.endings.promotion,1);assert.equal(result.endings.unclassified,1);
  assert.equal(result.byProgram[0].distinctPersonIds,3);assert.equal(result.bySection.reduce((sum,row)=>sum+row.distinctPersonIds,0),4);
  assert.equal(result.officialHistoricalHeadcount,false);assert.equal(result.canonicalIdentityOwnershipVerified,false);
});
test("annual registration coverage callable is school scoped and withholds capped or conflicting scans",async()=>{
  const h=placementServiceFixture();
  h.rows.set(h.root+"academic_programs/program",{schoolId:"review-school",name:"Program"});
  h.rows.set(h.root+"sections/section",{...h.rows.get(h.root+"sections/section"),gradeLevel:"7"});
  h.rows.set(h.root+"student_registrations/"+h.registrationId,{...h.rows.get(h.root+"student_registrations/"+h.registrationId),gradeLevel:"7",displayName:"Private student name"});
  let result=await h.call("annual_registration_coverage");
  assert.equal(result.state,"reviewed");assert.equal(result.coverage.distinctPersonIds,1);
  assert.equal(result.coverage.bySection[0].distinctPersonIds,1);
  assert.equal(JSON.stringify(result).includes("Private student name"),false);
  assert.equal(JSON.stringify(result).includes('"learner"'),false);
  await assert.rejects(h.call("annual_registration_coverage",{},"teacher"),e=>e.code==="permission-denied");
  await assert.rejects(h.call("annual_registration_coverage",{},"platform"),e=>e.code==="permission-denied");
  h.rows.set(h.root+"academic_programs/foreign",{schoolId:"other",name:"Private foreign program"});
  result=await h.call("annual_registration_coverage");
  assert.equal(result.state,"configuration_conflict");assert.equal(result.coverage,null);assert.equal(JSON.stringify(result).includes("Private foreign program"),false);
  h.rows.delete(h.root+"academic_programs/foreign");
  for(let i=0;i<5000;i++)h.rows.set(h.root+"student_registrations/extra"+i,{...h.rows.get(h.root+"student_registrations/"+h.registrationId)});
  result=await h.call("annual_registration_coverage");
  assert.equal(result.state,"limit");assert.equal(result.coverage,null);
});


test("progression evidence binds exact released revisions, roster, identity, decision and destination",()=>{
  const {progressionEvidenceToken}=require("../functions/school-enrollment.js");
  const completion=[{offeringId:"math",subjectId:"s1",ready:true,releasedRevision:2,gradeDigest:"a"},{offeringId:"science",subjectId:"s2",ready:true,releasedRevision:1,gradeDigest:"b"}];
  const scope={schoolId:"school",personId:"learner",registrationId:"registration",sourceRevision:3,progressionType:"promotion",target:{registrationId:"next"},completion};
  const token=progressionEvidenceToken(scope);
  assert.match(token,/^[a-f0-9]{64}$/);
  assert.equal(progressionEvidenceToken({...scope,completion:[...completion].reverse()}),token);
  for(const change of [{schoolId:"other"},{personId:"other"},{sourceRevision:4},{progressionType:"retention"},{target:{registrationId:"different"}},{completion:[{...completion[0],releasedRevision:3},completion[1]]},{completion:[{...completion[0],gradeDigest:"changed"},completion[1]]}])
    assert.notEqual(progressionEvidenceToken({...scope,...change}),token);
  assert.equal(progressionEvidenceToken({...scope,completion:[completion[0],completion[0]]}),null);
  assert.equal(progressionEvidenceToken({...scope,completion:[{...completion[0],ready:false}]}),null);
});
test("progression commit checks reviewed evidence and captures references without copying grades",()=>{
  const frontend=readFileSync(new URL("../js/school-admin/enrollment.mjs",import.meta.url),"utf8");
  assert.match(source,/input.expectedEvidenceToken!==review.evidenceToken/);
  assert.match(source,/typeof gradeData.finalGrade==="number"&&Number.isFinite\(gradeData.finalGrade\)/);
  assert.match(source,/gradeData.sectionId===source.sectionId/);
  assert.match(source,/gradeEvidence:review.completion.map\(row=>\(\{offeringId:row.offeringId,subjectId:row.subjectId,releasedRevision:row.releasedRevision\}\)\)/);
  assert.equal((frontend.match(/expectedEvidenceToken:preview.evidenceToken/g)||[]).length,2);
  assert.match(frontend,/not revalidated/);
});


test("annual progression coverage distinguishes captured references, legacy, conflicts and orphan audits",()=>{
  const {summarizeProgressionCoverage}=require("../functions/school-enrollment.js");
  const scope={schoolId:"school",yearId:"year"};
  const row={...scope,registrationId:"r",personId:"learner",programId:"p",termId:"t",sectionId:"s",status:"ended",endReasonType:"progression",progressionType:"promotion",progressedToRegistrationId:"next"};
  const audit={schoolId:"school",fromYearId:"year",registrationId:"r",personId:"learner",action:"student_registration_progressed",progressionType:"promotion",fromProgramId:"p",fromTermId:"t",fromSectionId:"s",targetRegistrationId:"next",completedCourseCount:1,gradeEvidenceVersion:1,gradeEvidenceToken:"a".repeat(64),gradeEvidence:[{offeringId:"o",subjectId:"sub",releasedRevision:2}]};
  const summarize=(rows,events)=>summarizeProgressionCoverage(rows,events,scope);
  let result=summarize([row],[audit]);
  assert.deepEqual(result.outcomes.promotion,{stored:1,captured:1,legacy:0,conflict:0});assert.equal(result.currentGradesRevalidated,false);
  assert.equal(JSON.stringify(result).includes("learner"),false);
  const {gradeEvidenceVersion,gradeEvidenceToken,gradeEvidence,...legacy}=audit;
  assert.equal(summarize([row],[legacy]).outcomes.promotion.legacy,1);
  for(const events of [[],[audit,audit],[{...audit,personId:"other"}],[{...audit,targetRegistrationId:"wrong"}],[{...audit,gradeEvidence:[]}],[{...audit,gradeEvidence:[{...gradeEvidence[0],releasedRevision:0}]}]])
    assert.equal(summarize([row],events).outcomes.promotion.conflict,1);
  assert.equal(summarize([row],[{...audit,schoolId:"foreign"}]).state,"scope_conflict");
  assert.equal(summarize([],[audit]).unmatchedAuditRecords,1);
  assert.equal(summarize([{...row,progressionType:"unknown"}],[audit]).unclassifiedRecords,1);
  const graduated={...row,progressionType:"graduation",graduated:true,progressedToRegistrationId:null};
  assert.equal(summarize([graduated],[{...audit,progressionType:"graduation",targetRegistrationId:null}]).outcomes.graduation.captured,1);
});
test("annual progression callable returns scoped aggregates only",async()=>{
  const h=placementServiceFixture(),path=h.root+"student_registrations/"+h.registrationId;
  h.rows.set(h.root+"academic_programs/program",{schoolId:"review-school",name:"Program"});
  h.rows.set(h.root+"sections/section",{...h.rows.get(h.root+"sections/section"),gradeLevel:"7"});
  h.rows.set(path,{...h.rows.get(path),status:"ended",gradeLevel:"7",endReasonType:"progression",progressionType:"graduation",graduated:true});
  h.rows.set(h.root+"directory_audit/progressed",{schoolId:"review-school",fromYearId:"year",fromProgramId:"program",fromTermId:"term",fromSectionId:"section",registrationId:h.registrationId,personId:"learner",action:"student_registration_progressed",progressionType:"graduation",targetRegistrationId:null,completedCourseCount:1,gradeEvidenceVersion:1,gradeEvidenceToken:"b".repeat(64),gradeEvidence:[{offeringId:"privateOffering",subjectId:"privateSubject",releasedRevision:1}],reason:"Private decision reason"});
  let result=await h.call("annual_registration_coverage");
  assert.equal(result.progressionCoverage.outcomes.graduation.captured,1);
  for(const secret of ["privateOffering","privateSubject","Private decision reason","learner","b".repeat(64)])assert.equal(JSON.stringify(result).includes(secret),false);
  h.rows.set(h.root+"directory_audit/foreign",{schoolId:"foreign",fromYearId:"year",action:"student_registration_progressed"});
  result=await h.call("annual_registration_coverage");assert.equal(result.state,"reviewed");assert.equal(result.progressionCoverage.state,"scope_conflict");assert.equal(result.progressionCoverage.outcomes,null);
});


test("cross-period classification never counts unresolved or overlapping candidates as enrolled",()=>{
  const {classifyAnnualPlacementDate:classify}=require("../functions/school-enrollment.js");
  const eligible={state:"reviewed",eligibleCount:1},outside={state:"outside_period"},not={state:"reviewed",eligibleCount:0};
  assert.equal(classify([eligible,outside]),"eligible");
  assert.equal(classify([eligible,eligible]),"overlap");
  assert.equal(classify([eligible,{state:"review_required"}]),"review_required");
  assert.equal(classify([eligible,{state:"unavailable"}]),"unavailable");
  assert.equal(classify([not,outside]),"not_enrolled_on_date");
  assert.equal(classify([outside]),"no_period_records");
});
test("school population review validates school role, dates, directory identity and current attestation",async()=>{
  const h=placementServiceFixture(),registration=h.root+"student_registrations/"+h.registrationId;
  h.rows.set(registration,{...h.rows.get(registration),gradeLevel:"7"});
  h.rows.set(h.root+"sections/section",{...h.rows.get(h.root+"sections/section"),gradeLevel:"7"});
  const date="2020-06-10";
  let result=await h.call("historical_school_population_review",{date});
  assert.equal(result.items[0].state,"review_required");
  const preview=await h.call("preview_effective_placement_dates");
  await h.call("save_effective_placement_dates",{token:preview.token,evidenceReference:"Private official source",reason:"Private evidence reason",entries:[{registrationId:h.registrationId,intervals:[{firstDate:"2020-06-05",lastDate:null}]}]});
  h.rows.set(h.root+"people/empty",{schoolId:"review-school",kind:"student",displayName:"No registration"});
  h.rows.set(h.root+"people/foreign",{schoolId:"other",kind:"student",displayName:"Foreign private name"});
  result=await h.call("historical_school_population_review",{date});
  assert.equal(result.items.find(item=>item.personId==="learner").state,"eligible");
  assert.equal(result.items.find(item=>item.personId==="empty").state,"no_year_records");
  assert.equal(result.invalidPeople,1);assert.equal(result.officialPopulationVerified,false);
  for(const secret of ["Private official source","Private evidence reason","Foreign private name"])assert.equal(JSON.stringify(result).includes(secret),false);
  await assert.rejects(h.call("historical_school_population_review",{date},"teacher"),e=>e.code==="permission-denied");
  await assert.rejects(h.call("historical_school_population_review",{date},"platform"),e=>e.code==="permission-denied");
  await assert.rejects(h.call("historical_school_population_review",{date:"2019-01-01"}),e=>e.code==="invalid-argument");
  h.rows.set(registration,{...h.rows.get(registration),revision:2});
  result=await h.call("historical_school_population_review",{date});
  assert.equal(result.items.find(item=>item.personId==="learner").state,"review_required");
});


test("population class enrollment coverage distinguishes unlinked, conflicting and unknown-year references",()=>{
  const {populationEnrollmentCoverage:coverage}=require("../functions/school-enrollment.js");
  const scope={schoolId:"school",personId:"learner",yearId:"year"};
  const registration={registrationId:"r",yearId:"year",programId:"p",termId:"t",sectionId:"s",status:"active"};
  const history={complete:true,registrations:[registration]};
  const row={...scope,programId:"p",termId:"t",sectionId:"s",registrationId:"r",status:"active"};
  assert.deepEqual(coverage([row,{...row,registrationId:null},{...row,sectionId:"wrong"},{...row,yearId:null},{...row,yearId:"other"}],history,scope),{state:"review_required",matched:1,unlinked:1,conflicting:1,unknownYear:1});
  assert.equal(coverage([row],history,scope).state,"reviewed");
  assert.equal(coverage([row],{...history,registrations:[{...registration,status:"ended"}]},scope).conflicting,1);
  assert.deepEqual(coverage([{...row,schoolId:"foreign"}],history,scope),{state:"scope_conflict"});
  assert.deepEqual(coverage(Array(251).fill(row),history,scope),{state:"limit"});
  assert.deepEqual(coverage([], {...history,complete:false},scope),{state:"history_incomplete"});
});
test("school population review surfaces class-reference exceptions without disclosing enrollment IDs",async()=>{
  const h=placementServiceFixture();
  h.rows.set(h.root+"enrollments/privateClassReference",{schoolId:"review-school",personId:"learner",yearId:"year",programId:"program",termId:"term",sectionId:"section",status:"active",registrationId:null});
  let result=await h.call("historical_school_population_review",{date:"2020-06-10"});
  const item=result.items.find(item=>item.personId==="learner");
  assert.equal(item.enrollmentCoverage.unlinked,1);assert.equal(item.enrollmentCoverage.state,"review_required");
  assert.equal(JSON.stringify(result).includes("privateClassReference"),false);
  h.rows.set(h.root+"enrollments/foreignClass",{schoolId:"other",personId:"learner",yearId:"year"});
  result=await h.call("historical_school_population_review",{date:"2020-06-10"});
  assert.deepEqual(result.items.find(item=>item.personId==="learner").enrollmentCoverage,{state:"scope_conflict"});
});


test("enrollment review fails closed on school, person and academic-coordinate conflicts",()=>{
  const {assertReviewOwnership}=require("../functions/school-enrollment.js");
  const row={schoolId:"school",personId:"student",status:"active",yearId:"year",termId:"term",sectionId:"section"};
  const snap=(...rows)=>({docs:rows.map(value=>({data:()=>value}))});
  assert.doesNotThrow(()=>assertReviewOwnership(snap(row),"school",{personId:"student",status:"active"}));
  for(const bad of [{schoolId:"other"},{personId:"other"},{status:"ended"},{yearId:"other"},{termId:"other"},{sectionId:"other"}]){
    const {schoolId,...expected}=row;
    assert.throws(()=>assertReviewOwnership(snap(row,{...row,...bad}),schoolId,expected),/ownership or academic scope could not be verified/);
  }
  const candidate=source.slice(source.indexOf('if(input.action==="student_candidate")'),source.indexOf("async function readStudentHistory"));
  assert.match(candidate,/assertReviewOwnership\(registrations,ctx\.schoolId,\{personId,status:"active"\}\)/);
  assert.match(candidate,/assertReviewOwnership\(enrollments,ctx\.schoolId,\{personId,status:"active"\}\)/);
  const progression=source.slice(source.indexOf("async function reviewProgression"),source.indexOf('if(input.action==="registrar_overview")'));
  assert.match(progression,/assertReviewOwnership\(enrollmentSnap/);
  assert.match(progression,/assertReviewOwnership\(offeringSnap/);
  assert.match(progression,/assertReviewOwnership\(termSnap/);
  assert.match(progression,/assertReviewOwnership\(targetOfferingSnap/);
});

test("returning handoff reviews misplaced linked classes and dashboard queue resets old pages",()=>{
  const ui=readFileSync(new URL("../js/school-admin/enrollment.mjs",import.meta.url),"utf8");
  assert.match(ui,/row\.registrationId===reg\.registrationId&&row\.yearId===reg\.yearId&&row\.termId===reg\.termId&&row\.sectionId===reg\.sectionId/);
  assert.match(ui,/selectedApplications\.clear\(\);applications=\[\];applicationCursor=null;renderApplications\(\);showEnrollmentView\("applications"\)/);
  assert.match(ui,/run=requestVersions\.applications\+1/);
  assert.match(ui,/finally\{if\(run===requestVersions\.applications\)\{applicationBusy=false;renderApplications\(\);\}\}/);
});


test("cohort page review scopes preview, prevents stale replay and keeps subsequent pages explicit",()=>{
  const ui=readFileSync(new URL("../js/school-admin/enrollment.mjs",import.meta.url),"utf8");
  const html=readFileSync(new URL("../school-enrollment.html",import.meta.url),"utf8");
  assert.match(html,/id="en-cohort-next"[^>]*hidden disabled/);
  assert.match(ui,/result\.paginated!==true/);
  assert.match(ui,/result\.items\.length>30/);
  assert.match(ui,/preview\?\.registrationId!==item\.registrationId/);
  assert.match(ui,/cohortPreview\.attempted=true;setSaving\(true\)/);
  assert.match(ui,/cohortLoading\|\|!cohortPreview\|\|cohortPreview\.attempted/);
  assert.match(ui,/Continue without applying the ready students on this page/);
  assert.match(ui,/loadRegistrations\(\{preserveCohort:true\}\)/);
  assert.match(ui,/failed or unconfirmed/);
  assert.match(ui,/row\.programId===sourceProgram/);
});


test("cohort apply binds the reviewed scope and validates the exact progression receipt before marking success",()=>{
  const ui=readFileSync(new URL("../js/school-admin/enrollment.mjs",import.meta.url),"utf8");
  const block=ui.slice(ui.indexOf('get("en-cohort-apply").addEventListener'),ui.indexOf("function automaticOfferings"));
  assert.match(block,/lease=picker\.scope\.lease\(\)/);
  assert.match(block,/picker\.scope\.assertLease\(lease\)/);
  assert.match(block,/receipt\?\.registrationId!==row\.item\.registrationId/);
  assert.match(block,/receipt\.targetRegistrationId!==/);
  assert.match(block,/receipt\.revision!==row\.payload\.expectedRevision\+1/);
  assert.match(ui,/Review student file/);
});


test("reverse identity coverage counts orphan and conflicting references without counting people",()=>{
  const {summarizeDirectoryReferenceCoverage:coverage}=require("../functions/school-enrollment.js");
  const scope={schoolId:"school",yearId:"year"};
  const row={...scope,personId:"learner"};
  const people=new Map([["learner",{schoolId:"school",kind:"student"}],["staff",{schoolId:"school",kind:"staff"}],["foreign",{schoolId:"other",kind:"student"}]]);
  assert.deepEqual(coverage([row,row,{...row,personId:"missing"},{...row,personId:null},{...row,personId:"staff"},{...row,personId:"foreign"},{...row,schoolId:"other"},{...row,yearId:"other"}],people,scope),{records:8,matched:2,missingPerson:1,invalidPersonReference:1,wrongPersonKind:1,scopeConflict:3});
});
test("annual reverse identity callable is school scoped and returns aggregates only",async()=>{
  const h=placementServiceFixture();
  h.rows.set(h.root+"student_registrations/orphan",{schoolId:"review-school",yearId:"year",personId:"missingPrivatePerson"});
  h.rows.set(h.root+"enrollments/foreignReference",{schoolId:"review-school",yearId:"year",personId:"foreignPrivatePerson"});
  h.rows.set(h.root+"people/foreignPrivatePerson",{schoolId:"foreign",kind:"student",displayName:"Foreign private name"});
  let result=await h.call("annual_directory_reference_coverage");
  assert.equal(result.state,"reviewed");assert.equal(result.registrations.matched,1);assert.equal(result.registrations.missingPerson,1);
  assert.equal(result.enrollments.scopeConflict,1);assert.equal(result.officialPopulationVerified,false);
  for(const secret of ["missingPrivatePerson","foreignPrivatePerson","Foreign private name","foreignReference"])assert.equal(JSON.stringify(result).includes(secret),false);
  await assert.rejects(h.call("annual_directory_reference_coverage",{},"teacher"),e=>e.code==="permission-denied");
  await assert.rejects(h.call("annual_directory_reference_coverage",{},"platform"),e=>e.code==="permission-denied");
  for(let i=0;i<5000;i++)h.rows.set(h.root+"people/extra"+i,{schoolId:"review-school",kind:"student"});
  result=await h.call("annual_directory_reference_coverage");assert.equal(result.state,"directory_limit");assert.equal(result.registrations,null);assert.equal(result.enrollments,null);
});


test("section return review requires exact unchanged registration, roster and audited move revisions",()=>{
 const {sectionReturnEvidence}=require("../functions/school-enrollment.js");
 const scope={schoolId:"s",personId:"p",yearId:"y",termId:"t",programId:"pr",sectionId:"a",sourceSectionId:"b",registrationId:"current",targetRegistrationId:"prior"};
 const source={revision:1,gradeLevel:"9"},prior={schoolId:"s",personId:"p",yearId:"y",termId:"t",programId:"pr",sectionId:"a",gradeLevel:"9",status:"ended",endReasonType:"section_change",replacedByRegistrationId:"current",revision:2,sectionMoveEndedRevision:2,courseCount:1};
 const audit={...scope,action:"student_registration_section_changed",registrationId:"current",previousRegistrationId:"prior",fromSectionId:"a",toSectionId:"b",sourceEndedRevision:2,targetRegistrationRevision:1};
 const doc=(id,row)=>({id,data:()=>row});
 const course=doc("class",{subjectId:"subject"}),enrollment={schoolId:"s",personId:"p",yearId:"y",termId:"t",programId:"pr",sectionId:"a",registrationId:"prior",offeringId:"class",subjectId:"subject",status:"ended",endReasonType:"section_change",endedByRegistrationId:"prior",replacedByRegistrationId:"current",revision:2,sectionMoveEndedRevision:2};
 const canonicalId=createHash("sha256").update(JSON.stringify(["p","class"])).digest("hex");
 const args={...scope,source,prior,audits:[audit],targets:[course],enrollments:[doc(canonicalId,enrollment)]};
 assert.deepEqual(sectionReturnEvidence(args),[]);
 for(const change of [{prior:{...prior,revision:3}},{source:{...source,revision:2}},{audits:[]},{audits:[audit,audit]},{enrollments:[]},{enrollments:[doc(canonicalId,{...enrollment,registrationId:"other"})]}])assert.ok(sectionReturnEvidence({...args,...change}).length>0);
});


test("paired section return preserves both registration intervals and original creation lineage",()=>{
  const {registrationMovementReview,validateEffectivePlacementDates}=require("../functions/school-enrollment.js");
  const registrations=[record("a",{revision:3,status:"active"}),record("b",{sectionId:"new",createdAt:200,revision:2,status:"ended",previousRegistrationId:"a",endReasonType:"section_change",replacedByRegistrationId:"a"})];
  const events=[event("a","student_registered_and_enrolled",100),event("b","student_registration_section_changed",200,{previousRegistrationId:"a",fromSectionId:"section",toSectionId:"new",sourceEndedRevision:2,targetRegistrationRevision:1}),event("a","student_registration_section_changed",300,{previousRegistrationId:"b",fromSectionId:"new",toSectionId:"section",sourceEndedRevision:2,targetRegistrationRevision:3,returnedToPreviousSection:true,reversesAuditId:"b200"})];
  const placementReview=recordedPlacementReview(registrations,events),history={complete:true,registrations,events,placementReview};
  assert.equal(placementReview.consistentCount,2);
  assert.deepEqual(placementReview.registrations[0].intervals,[{recordedFrom:100,recordedUntil:200},{recordedFrom:300,recordedUntil:null}]);
  assert.deepEqual(placementReview.registrations[1].intervals,[{recordedFrom:200,recordedUntil:300}]);
  assert.deepEqual(registrationMovementReview(history,null,"a","2026-07-30").events.map(x=>x.type),["registration_opened","section_change_out","section_return_in"]);
  assert.deepEqual(registrationMovementReview(history,null,"b","2026-07-30").events.map(x=>x.type),["section_change_in","section_return_out"]);
  const entries=[{registrationId:"a",intervals:[{firstDate:"2026-06-01",lastDate:"2026-06-10"},{firstDate:"2026-06-21",lastDate:null}]},{registrationId:"b",intervals:[{firstDate:"2026-06-11",lastDate:"2026-06-20"}]}];
  assert.deepEqual(validateEffectivePlacementDates({records:placementReview.registrations,entries,startDate:"2026-06-01",endDate:"2026-08-31",today:"2026-07-30"}),entries);
  const oldReview={current:true,records:[{registrationId:"a",revision:2,prior:{intervals:[entries[0].intervals[0]]}}]};
  assert.equal(registrationMovementReview(history,oldReview,"a","2026-07-30").state,"effective_dates_required");
  const currentReview={current:true,records:entries.map((entry,i)=>({registrationId:entry.registrationId,revision:registrations[i].revision,prior:{intervals:entry.intervals}}))};
  assert.equal(registrationMovementReview(history,currentReview,"a","2026-07-30").events.at(-1).enrollmentDate,"2026-06-21");
  assert.throws(()=>validateEffectivePlacementDates({records:placementReview.registrations,entries:[entries[0],{...entries[1],intervals:[{firstDate:"2026-06-10",lastDate:"2026-06-20"}]}],startDate:"2026-06-01",endDate:"2026-08-31",today:"2026-07-30"}),/overlap/);
  for(const change of [{reversesAuditId:"wrong"},{targetRegistrationRevision:2},{sourceEndedRevision:3},{returnedToPreviousSection:false},{fromSectionId:"other"}]){
    const broken=recordedPlacementReview(registrations,[...events.slice(0,2),{...events[2],...change}]);
    assert.equal(broken.consistentCount,0);
  }
});

test("section-return working report distinguishes returns from ordinary transfers",async()=>{
 const {movementLabels}=await import("../js/school-admin/register-working-report.mjs");
 const labels=movementLabels({state:"effective_dates_required",events:[{type:"section_return_in",recordedAt:300},{type:"section_return_out",recordedAt:300}]});
 assert.match(labels[0],/Section return in/);assert.match(labels[1],/Section return out/);
});


function sectionReturnFixture(){
 const h=placementServiceFixture(),root=h.root,schoolId="review-school",personId="learner";
 const key=(...parts)=>createHash("sha256").update(JSON.stringify(parts)).digest("hex");
 const from=key(personId,"year","term","section"),to=key(personId,"year","term","new");
 const row=(sectionId)=>({schoolId,yearId:"year",termId:"term",programId:"program",sectionId});
 h.rows.delete(root+"student_registrations/"+h.registrationId);
 h.rows.set(root+"directory_audit/registered",{...row("section"),personId,registrationId:from,action:"student_registered_and_enrolled",createdAt:100});
 h.rows.set(root+"directory_audit/move",{schoolId,personId,registrationId:to,previousRegistrationId:from,yearId:"year",termId:"term",programId:"program",fromSectionId:"section",toSectionId:"new",action:"student_registration_section_changed",sourceEndedRevision:2,targetRegistrationRevision:1,createdAt:200});
 h.rows.set(root+"student_registrations/"+from,{...row("section"),personId,gradeLevel:"9",status:"ended",revision:2,sectionMoveEndedRevision:2,endReasonType:"section_change",replacedByRegistrationId:to,courseCount:1,createdAt:100,endedAt:200});
 h.rows.set(root+"student_registrations/"+to,{...row("new"),personId,gradeLevel:"9",status:"active",revision:1,previousRegistrationId:from,courseCount:1,createdAt:200});
 h.rows.set(root+"student_registration_slots/"+key(personId,"year","term"),{...row("new"),personId,registrationId:to,status:"active",revision:2});
 for(const id of ["section","new"])h.rows.set(root+"sections/"+id,{schoolId,programId:"program",gradeLevel:"9",status:"active"});
 h.rows.set(root+"people/"+personId,{schoolId,kind:"student",status:"active",displayName:"Fixture student"});
 h.rows.set(root+"academic_years/year",{...h.rows.get(root+"academic_years/year"),status:"active"});
 h.rows.set(root+"terms/term",{...h.rows.get(root+"terms/term"),status:"active"});
 h.rows.set(root+"academic_programs/program",{schoolId,status:"active"});
 for(const [sectionId,offeringId] of [["section","class-a"],["new","class-b"]]){
   h.rows.set(root+"course_offerings/"+offeringId,{...row(sectionId),status:"active",rosterMode:"section",subjectId:"math"});
   const original=sectionId==="section";
   h.rows.set(root+"enrollments/"+key(personId,offeringId),{...row(sectionId),personId,offeringId,subjectId:"math",registrationId:original?from:to,status:original?"ended":"active",revision:original?2:1,...(original?{endReasonType:"section_change",endedByRegistrationId:from,replacedByRegistrationId:to,sectionMoveEndedRevision:2}:{})});
 }
 const payload={registrationId:to,expectedRevision:1,sectionId:"section",targetOfferingIds:["class-a"],reason:"Approved correction of section placement"};
 return {...h,from,to,payload,key,personId,schoolId};
}
test("controlled return preview is non-mutating and apply restores exact relationship IDs with paired audit",async()=>{
 const h=sectionReturnFixture(),before=JSON.stringify([...h.rows]);
 const review=await h.call("review_section_return",h.payload);
 assert.equal(review.canApply,true,JSON.stringify(review.blockers));assert.match(review.returnToken,/^[a-f0-9]{64}$/);
 assert.equal(JSON.stringify([...h.rows]),before);
 const receipt=await h.call("apply_section_return",{...h.payload,returnToken:review.returnToken});
 assert.equal(receipt.registrationId,h.from);assert.equal(receipt.restoredCourses,1);assert.equal(receipt.revision,3);
 const old=h.rows.get(h.root+"student_registrations/"+h.from),current=h.rows.get(h.root+"student_registrations/"+h.to);
 assert.equal(old.status,"active");assert.equal(old.createdAt,100);assert.equal(old.revision,3);
 assert.equal(current.status,"ended");assert.equal(current.previousRegistrationId,h.from);
 const restored=h.rows.get(h.root+"enrollments/"+h.key(h.personId,"class-a"));
 assert.equal(restored.status,"active");assert.equal(restored.registrationId,h.from);assert.equal(restored.revision,3);
 assert.equal(h.rows.get(h.root+"enrollments/"+h.key(h.personId,"class-b")).status,"ended");
 const audit=[...h.rows.values()].find(row=>row.returnedToPreviousSection===true);
 assert.equal(audit.reversesAuditId,"move");assert.equal(audit.targetRegistrationRevision,3);
 await assert.rejects(h.call("apply_section_return",{...h.payload,returnToken:review.returnToken}),/active registration/);
});
test("return blocks detected academic evidence, stale review and unauthorized mutation",async()=>{
 for(const collection of ["student_grades","assessment_submissions","studio_submissions","github_evidence","class_record_scores","class_record_cell_states"]){
   const h=sectionReturnFixture();
   h.rows.set(h.root+collection+"/evidence",{schoolId:h.schoolId,personId:h.personId,offeringId:"class-a",privatePayload:"retain"});
   const before=JSON.stringify([...h.rows]),review=await h.call("review_section_return",h.payload);
   assert.equal(review.canApply,false,collection);assert.equal(review.returnToken,null);assert.equal(JSON.stringify([...h.rows]),before);
   await assert.rejects(h.call("apply_section_return",{...h.payload,returnToken:"a".repeat(64)}),/reconciliation/);
   assert.equal(JSON.stringify([...h.rows]),before);
 }
 const h=sectionReturnFixture(),review=await h.call("review_section_return",h.payload);
 for(const uid of ["teacher","platform"])await assert.rejects(h.call("apply_section_return",{...h.payload,returnToken:review.returnToken},uid),e=>e.code==="permission-denied");
 h.rows.set(h.root+"course_offerings/class-a",{...h.rows.get(h.root+"course_offerings/class-a"),revision:2});
 const before=JSON.stringify([...h.rows]);
 await assert.rejects(h.call("apply_section_return",{...h.payload,returnToken:review.returnToken}),/changed/);
 assert.equal(JSON.stringify([...h.rows]),before);
});


test("reviewed fresh-destination move uses canonical transaction and blocks stale evidence",async()=>{
 const setup=()=>{
  const h=sectionReturnFixture(),root=h.root,schoolId=h.schoolId;
  h.rows.set(root+"sections/third",{schoolId,programId:"program",gradeLevel:"9",status:"active"});
  h.rows.set(root+"course_offerings/class-c",{schoolId,yearId:"year",termId:"term",programId:"program",sectionId:"third",status:"active",rosterMode:"section",subjectId:"math"});
  return {...h,payload:{...h.payload,sectionId:"third",targetOfferingIds:["class-c"]}};
 };
 const h=setup(),before=JSON.stringify([...h.rows]),review=await h.call("review_section_move",h.payload);
 assert.equal(review.canApply,true,JSON.stringify(review.blockers));assert.match(review.moveToken,/^[a-f0-9]{64}$/);
 assert.equal(JSON.stringify([...h.rows]),before);
 for(const uid of ["teacher","platform"])await assert.rejects(h.call("apply_reviewed_section_move",{...h.payload,moveToken:review.moveToken},uid),e=>e.code==="permission-denied");
 assert.equal(JSON.stringify([...h.rows]),before);
 const receipt=await h.call("apply_reviewed_section_move",{...h.payload,moveToken:review.moveToken});
 assert.equal(receipt.previousRegistrationId,h.to);assert.equal(receipt.registrationId,review.targetRegistrationId);
 assert.equal(receipt.schoolId,h.schoolId);assert.equal(receipt.sectionId,"third");
 assert.equal(h.rows.get(h.root+"student_registrations/"+h.to).status,"ended");
 assert.equal(h.rows.get(h.root+"student_registrations/"+h.from).createdAt,100);
 assert.equal(h.rows.get(h.root+"enrollments/"+h.key(h.personId,"class-c")).registrationId,receipt.registrationId);
 const stale=setup(),checked=await stale.call("review_section_move",stale.payload);
 stale.rows.set(stale.root+"class_record_scores/new-score",{schoolId:stale.schoolId,personId:stale.personId,offeringId:"class-b"});
 const retained=JSON.stringify([...stale.rows]);
 await assert.rejects(stale.call("apply_reviewed_section_move",{...stale.payload,moveToken:checked.moveToken}),/reconciliation/);
 assert.equal(JSON.stringify([...stale.rows]),retained);
 const blocked=setup();blocked.rows.set(blocked.root+"assessment_submissions/example",{schoolId:blocked.schoolId,personId:blocked.personId,offeringId:"class-c"});
 assert.equal((await blocked.call("review_section_move",blocked.payload)).canApply,false);
 const prior=sectionReturnFixture();await assert.rejects(prior.call("review_section_move",prior.payload),/ended registration history/);
});


test("progression cannot consume a pending correction, unverified official revision or inactive exact calculation",()=>{
 const {progressionReleaseCurrent}=require("../functions/school-enrollment.js");
 const head={schoolId:"s",releasedRevision:2};
 assert.equal(progressionReleaseCurrent(head,"s","o",2),true);
 for(const change of [{academicRecordReview:{state:"pending_review"}},{academicRecordReview:null},{gradeComputation:"exact_table_v1"},{officialRecording:null},{schoolId:"other"},{releasedRevision:1}])assert.equal(progressionReleaseCurrent({...head,...change},"s","o",2),false);
 const submissionId=createHash("sha256").update(JSON.stringify(["o",2])).digest("hex");
 const governed={...head,offeringId:"o",revision:2,sourceDigest:"digest",officialRecording:{schoolId:"s",offeringId:"o",finalizationRevision:2,sourceDigest:"digest",submissionId}};
 assert.equal(progressionReleaseCurrent(governed,"s","o",2),true);
 for(const changed of [{...governed,revision:3},{...governed,officialRecording:{...governed.officialRecording,origin:"approved_grade_correction"}},{...governed,officialRecording:{...governed.officialRecording,submissionId:"wrong"}},{...governed,officialRecording:{...governed.officialRecording,sourceDigest:"wrong"}}])assert.equal(progressionReleaseCurrent(changed,"s","o",2),false);
});


test("progression requires verified correction evidence matching the released pointer",()=>{
 const {progressionReleaseCurrent}=require("../functions/school-enrollment.js");
 const submissionId=createHash("sha256").update(JSON.stringify(["o",2])).digest("hex"),digest="a".repeat(64);
 const head={schoolId:"s",offeringId:"o",revision:2,releasedRevision:2,sourceDigest:"digest",correctedReleaseDigest:digest,officialRecording:{schoolId:"s",offeringId:"o",finalizationRevision:2,sourceDigest:"digest",submissionId,origin:"approved_grade_correction"}};
 assert.equal(progressionReleaseCurrent(head,"s","o",2),false);
 assert.equal(progressionReleaseCurrent(head,"s","o",2,{releaseDigest:"other"}),false);
 assert.equal(progressionReleaseCurrent(head,"s","o",2,{releaseDigest:digest,closureRevision:8}),true);
 assert.equal(progressionReleaseCurrent({...head,academicRecordReview:null},"s","o",2,{releaseDigest:digest,closureRevision:8}),false);
});


test("progression cannot consume a frozen grade without official recording",()=>{
 const {progressionReleaseCurrent}=require("../functions/school-enrollment.js");
 const head={schoolId:"s",releasedRevision:2};
 assert.equal(progressionReleaseCurrent(head,"s","o",2),true);
 assert.equal(progressionReleaseCurrent({...head,submissionFreeze:{state:"locked"}},"s","o",2),false);
 assert.equal(progressionReleaseCurrent({...head,submissionFreeze:null},"s","o",2),false);
});
