"use strict";
// Review-only projection of a bounded exact student-number lookup.
function missingLrnReview({schoolId,studentNumber,claimExists,people,profile}){
 if(claimExists)return {state:"lrn_claim_review"};
 if(!Array.isArray(people)||people.length!==1)return {state:people?.length===0?"student_number_not_found":"student_number_ambiguous"};
 const p=people[0];
 if(p.schoolId!==schoolId||p.kind!=="student"||p.status!=="active"||p.studentNumber!==studentNumber||!p.personId)
  return {state:"student_number_conflict"};
 if(profile&&(profile.schoolId!==schoolId||profile.personId!==p.personId||
   !Number.isSafeInteger(profile.revision)||profile.revision<1))
  return {state:"profile_conflict"};
 if(profile&&(profile.lrn||!["unrecorded",undefined,null].includes(profile.lrnState)))
  return {state:"existing_lrn_review"};
 return {state:"missing_lrn_review",personId:p.personId,profileRevision:profile?.revision??0,applyAuthorized:false};
}
module.exports={missingLrnReview};
