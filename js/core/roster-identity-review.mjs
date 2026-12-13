/** Read-only roster identity review through existing authorized Registrar callables.
 * Caller supplies a verified school lease and an authenticated callable adapter.
 * Never persists source data, grants access, creates an identity or authorizes apply.
 */
const id=v=>typeof v==="string"&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(v);
const lrn=v=>typeof v==="string"&&/^\d{12}$/.test(v);
const number=v=>typeof v==="string"&&v.length>0&&v.length<=80&&v.trim()===v;
const counts=(rows,field,valid)=>{
 const map=new Map();
 for(const row of rows)if(valid(row?.[field]))map.set(row[field],(map.get(row[field])||0)+1);
 return map;
};
export async function reviewRosterIdentities({schoolId,rows,stillCurrent,read,inspectCandidate}={}){
 if(!id(schoolId)||!Array.isArray(rows)||rows.length<1||rows.length>50||typeof stillCurrent!=="function"||typeof read!=="function"||(inspectCandidate!==undefined&&typeof inspectCandidate!=="function"))
  throw Error("Invalid bounded roster review context.");
 const check=()=>{if(stillCurrent(schoolId)!==true)throw Error("School review context changed.");};
 const invoke=async(action,details)=>{
  check();const value=await read({schoolId,action,...details});check();return value;
 };
 check();
 const lrns=counts(rows,"lrn",lrn),numbers=counts(rows,"studentNumber",number),out=[];
 for(let index=0;index<rows.length;index++){
  check();
  const row=rows[index],result={rowIndex:index+1,state:"identity_review_required",applyAuthorized:false};
  if(!lrn(row?.lrn)||!number(row?.studentNumber)){
   out.push({...result,state:"missing_or_invalid_identifiers"});continue;
  }
  if(lrns.get(row.lrn)>1||numbers.get(row.studentNumber)>1){
   out.push({...result,state:"duplicate_source_identifier"});continue;
  }
  // Permission, transport or integrity errors abort the whole batch. No partial success is emitted.
  const found=await invoke("find_student_by_lrn",{lrn:row.lrn});
  if(found?.state==="not_found"){out.push({...result,state:"lrn_not_found"});continue;}
  if(found?.state!=="found"||!id(found.personId))throw Error("Invalid Registrar lookup response.");
  if(found.studentNumber!==row.studentNumber){out.push({...result,state:"identifier_conflict"});continue;}
  const profile=await invoke("get_registrar_profile",{personId:found.personId});
  if(profile?.schoolId!==schoolId||profile?.personId!==found.personId)throw Error("Registrar profile context mismatch.");
  if(profile.profile?.lrn!==row.lrn||profile.profile?.lrnState!=="verified"||!Number.isSafeInteger(profile.revision)||profile.revision<1){
   out.push({...result,state:"verified_profile_required"});continue;
  }
  const readiness=await invoke("student_record_readiness",{personId:found.personId});
  if(readiness?.personId!==found.personId||!Array.isArray(readiness.issues)||typeof readiness.partial!=="boolean")throw Error("Invalid Registrar readiness response.");
  if(readiness.partial||readiness.issues.some(i=>i?.level==="conflict"||["lrn_missing","lrn_unverified","student_number_missing","identity_incomplete","legal_name_review","activation_pending","no_registration"].includes(i?.code))){
   out.push({...result,state:"canonical_record_review_required"});continue;
  }
  const details=inspectCandidate?await inspectCandidate({row,personId:found.personId,invoke}):undefined;
  check();
  out.push({...result,state:"identity_candidate_needs_pilot_placement_review",...(details?{details}:{})});
 }
 check();
 return {schoolId,rows:out,productionWrites:false,applyAuthorized:false};
}
