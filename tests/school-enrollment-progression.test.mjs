import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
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
  assert.match(frontend,/exceeds 60 active registrations/);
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


test("registration browsing is paginated while progression reads the complete selected cohort",()=>{
  assert.match(source,/if\(input.action==="list_progression_cohort"\)/);
  assert.match(source,/where\("status","==","active"\)\.limit\(61\)/);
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
