import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
const {academicPlacementMatches,releasedAcademicEvidence,currentLrnClaim,duplicateReleasedSubjects}=require("../functions/school-record-credentials.js");
const placement={yearId:"y",termId:"t",sectionId:"s",programId:"p",subjectId:"sub"};
const enrollment={...placement,schoolId:"school",personId:"learner",offeringId:"class",status:"ended"};
const registration={...placement,schoolId:"school",personId:"learner",status:"ended"};
const context={schoolId:"school",personId:"learner",offeringId:"class",placement,enrollment,registration};
test("academic packet rejects placement, person and school mismatches even for historical grades",()=>{
 assert.equal(academicPlacementMatches(context),true);
 for(const key of ["yearId","termId","sectionId","programId","subjectId","personId","schoolId","offeringId","status"]){
  assert.equal(academicPlacementMatches({...context,enrollment:{...enrollment,[key]:"wrong"}}),false,key);
 }
 for(const key of ["yearId","termId","sectionId","programId","personId","schoolId","status"]){
  assert.equal(academicPlacementMatches({...context,registration:{...registration,[key]:"wrong"}}),false,key);
 }
});
test("released academic result requires immutable matching finalization and grade provenance",()=>{
 const grade={...placement,schoolId:"school",personId:"learner",offeringId:"class",status:"finalized",finalizationRevision:2,finalGrade:91,sourceDigest:"digest",sheetRevision:4};
 const header={...placement,schoolId:"school",offeringId:"class",status:"finalized",revision:2,personIds:["learner"],sourceDigest:"digest",sheetRevision:4};
 const args={schoolId:"school",personId:"learner",offeringId:"class",placement,revision:2,grade,header};
 assert.equal(releasedAcademicEvidence(args),true);
 for(const change of [{header:null},{grade:null},{revision:3},{header:{...header,personIds:["other"]}},{header:{...header,personIds:["learner","learner"]}},{header:{...header,schoolId:"other"}},{header:{...header,sectionId:"other"}},{grade:{...grade,sourceDigest:"different"}},{grade:{...grade,sheetRevision:5}},{grade:{...grade,finalGrade:null}}])assert.equal(releasedAcademicEvidence({...args,...change}),false);
});
test("LRN verification requires an active claim belonging to the exact school person",()=>{
 const profile={schoolId:"school",personId:"learner",lrn:"001234567890",lrnState:"verified"};
 const claim={schoolId:"school",personId:"learner",status:"active"};
 assert.equal(currentLrnClaim(profile,claim,"school","learner"),true);
 for(const change of [null,{...claim,status:"superseded"},{...claim,schoolId:"other"},{...claim,personId:"other"}])assert.equal(currentLrnClaim(profile,change,"school","learner"),false);
});
test("multiple released offerings for the same period and subject remain unresolved instead of being silently deduplicated",()=>{
 const row={yearId:"y",termId:"t",subjectId:"sub",state:"released",offeringId:"class1"};
 assert.equal(duplicateReleasedSubjects([row,{...row,offeringId:"class2"}]).length,1);
 assert.equal(duplicateReleasedSubjects([row,{...row,termId:"t2"},{...row,state:"missing_released_grade"}]).length,0);
});
