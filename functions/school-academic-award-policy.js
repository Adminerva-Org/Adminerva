"use strict";
// Institution-owned award criteria. Session snapshots pin an immutable policy
// revision; policy amendments never rewrite an existing session.
const {createHash}=require("node:crypto");
const {FieldValue}=require("firebase-admin/firestore");
const {TenantAccessError}=require("./tenant-access.js");
const {activeAssignment}=require("./school-academic-authority.js");
const hash=(...v)=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
const deny=(code,message)=>{throw new TenantAccessError(code,message);};
const id=v=>typeof v==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(v)&&!/^__.*__$/.test(v);
const positive=v=>Number.isSafeInteger(v)&&v>0;
const integerGrade=v=>Number.isInteger(v)&&v>=0&&v<=100;
const averageUnits=v=>typeof v==="number"&&Number.isFinite(v)&&v>=0&&v<=100&&Math.abs(v*100-Math.round(v*100))<1e-8?Math.round(v*100):null;
const actions=new Set(["get_academic_award_policy","save_academic_award_policy","list_academic_award_approvers"]);
const awardPolicyRef=(db,prefix,programId,termId)=>db.doc(prefix+"academic_award_policies/"+hash(programId,termId));
function normalizeAwards(raw){
 if(!Array.isArray(raw)||raw.length>10)deny("invalid-argument","Configure up to ten distinct academic awards.");
 const seen=new Set();
 return raw.map(a=>{
  const name=typeof a?.name==="string"?a.name.trim():"",avg=averageUnits(a?.minimumAverage);
  if(!name||name.length>80||seen.has(name.toLowerCase())||avg===null||!integerGrade(a.minimumSubjectGrade))deny("invalid-argument","Each award needs a unique name, average (up to two decimal places) and minimum subject grade.");
  seen.add(name.toLowerCase());
  const acceptableConductRatings=a.acceptableConductRatings??[];
  if(!Array.isArray(acceptableConductRatings)||acceptableConductRatings.length>8||acceptableConductRatings.some(v=>typeof v!=="string"||!v.trim()||v.trim().length>60)||new Set(acceptableConductRatings.map(v=>v.trim().toLowerCase())).size!==acceptableConductRatings.length)deny("invalid-argument","Configure distinct permitted conduct ratings.");
  const limit=v=>v===null||v===undefined?null:Number.isInteger(v)&&v>=0&&v<=366?v:deny("invalid-argument","Attendance limits must be whole numbers between zero and 366.");
  const minimumConductGrade=a.minimumConductGrade??null;if(minimumConductGrade!==null&&!integerGrade(minimumConductGrade))deny("invalid-argument","Minimum conduct grade must be a whole number between zero and 100.");
  return {name,minimumAverage:avg/100,minimumSubjectGrade:a.minimumSubjectGrade,...(a.minimumConductGrade!==undefined?{minimumConductGrade}:{}),acceptableConductRatings:acceptableConductRatings.map(v=>v.trim()),maximumAbsences:limit(a.maximumAbsences),maximumLateDays:limit(a.maximumLateDays)};
 });
}
function normalizePolicy(input){
 const awards=normalizeAwards(input.awards);
 if(input.averageMethod!=="equal_subject_unrounded_v1"||input.selectionMode!=="one_per_period"||!awards.length||!id(input.approverPersonId))deny("invalid-argument","Choose an explicit award calculation method, one recognition per period, at least one award and an independent approver.");
 return {awards,averageMethod:input.averageMethod,selectionMode:input.selectionMode,approverPersonId:input.approverPersonId};
}
function canonical(value){if(Array.isArray(value))return value.map(canonical);if(value&&typeof value==="object")return Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])]));return value;}
function validPolicy(row,scope){
 if(!row||Object.keys(scope).some(k=>row[k]!==scope[k])||!positive(row.revision))return false;
 try{return JSON.stringify(canonical(normalizePolicy(row)))===JSON.stringify(canonical({awards:row.awards,averageMethod:row.averageMethod,selectionMode:row.selectionMode,approverPersonId:row.approverPersonId}));}catch{return false;}
}
function compatibleConduct(awards,values,scale){
 return awards.every(a=>!a.acceptableConductRatings.length||(values.length>0&&scale.length>0&&a.acceptableConductRatings.every(r=>scale.includes(r))));
}
function evaluateAward({award,grades,conduct,attendance,attendanceContext,periodEndDate}){
 const reasons=[];
 const complete=Array.isArray(grades)&&grades.length>0&&grades.every(g=>integerGrade(g.finalGrade)&&id(g.subjectId))&&new Set(grades.map(g=>g.subjectId)).size===grades.length;
 const avg=averageUnits(award.minimumAverage);
 if(!complete||avg===null)reasons.push("incomplete_grade_evidence");
 else{
  if(grades.reduce((s,g)=>s+g.finalGrade,0)*100<avg*grades.length)reasons.push("average_below_minimum");
  if(grades.some(g=>g.finalGrade<award.minimumSubjectGrade))reasons.push("subject_below_minimum");
 }
 if(award.acceptableConductRatings.length){
  if(!conduct?.current||conduct.state!=="approved"||!Array.isArray(conduct.ratings)||!conduct.ratings.length)reasons.push("approved_conduct_required");
  else if(conduct.ratings.some(r=>!award.acceptableConductRatings.includes(r.rating)))reasons.push("conduct_requirement_not_met");
 }
 if(award.minimumConductGrade!=null){
  if(!conduct?.current||conduct.state!=="approved"||!integerGrade(conduct.result?.grade)||conduct.result?.complete!==true)reasons.push("approved_numeric_conduct_required");
  else if(conduct.result.grade<award.minimumConductGrade)reasons.push("conduct_grade_below_minimum");
 }
 if(award.maximumAbsences!==null||award.maximumLateDays!==null){
  const c=attendanceContext?.coverage;
  const coverageReady=attendanceContext?.state==="available"&&typeof periodEndDate==="string"&&attendanceContext.through===periodEndDate&&c&&Number.isInteger(c.expected)&&c.expected>0&&c.recorded===c.expected&&["missing","incomplete","unknown","recordedOutsideSchedule","conflicts"].every(k=>c[k]===0)&&attendance&&["present","late","absent","excused","unmarked","notOnSavedRoster"].every(k=>Number.isInteger(attendance[k])&&attendance[k]>=0)&&attendance.unmarked===0&&attendance.notOnSavedRoster===0;
  if(!coverageReady)reasons.push("complete_period_attendance_required");
  else{
   if(award.maximumAbsences!==null&&attendance.absent>award.maximumAbsences)reasons.push("absence_limit_exceeded");
   if(award.maximumLateDays!==null&&attendance.late>award.maximumLateDays)reasons.push("late_limit_exceeded");
  }
 }
 return {name:award.name,eligible:reasons.length===0,reasons};
}
async function approverAuthority({db,tx,prefix,schoolId,programId,personId,now=Date.now()}){
 if(!id(personId))return null;
 const get=async p=>(await tx.get(db.doc(prefix+p))).data(),person=await get("people/"+personId);
 if(person?.schoolId!==schoolId||person.kind!=="staff"||person.status!=="active"||!id(person.authUid))return null;
 const [member,appointment,authority]=await Promise.all([get("memberships/"+person.authUid),get("staff_appointments/"+personId),get("staff_appointments/"+personId+"/academic_approval_authority/current")]);
 if(member?.personId!==personId)return null;
 const args={schoolId,uid:person.authUid,person,member,appointment,authority,now};
 return activeAssignment({...args,kind:"principal",scopeId:null})||activeAssignment({...args,kind:"shs_coordinator",scopeId:programId});
}
async function awardPolicyOperation({db,ctx,prefix,input,environment=process.env}){
 if(ctx.platformOverride||!ctx.roles?.includes("school_admin"))deny("permission-denied","Actual School Administrator authority required.");
 if(environment.ADMINERVA_ENABLE_DELIBERATION!=="true")deny("failed-precondition","Academic award configuration is not enabled.");
 const {programId,termId,yearId}=input;if(![programId,termId,yearId].every(id))deny("invalid-argument","Select an exact school year, program and period.");
 const scope={schoolId:ctx.schoolId,programId,termId,yearId},ref=awardPolicyRef(db,prefix,programId,termId);
 return db.runTransaction(async tx=>{
  const get=async path=>(await tx.get(db.doc(prefix+path))).data(),school=(await tx.get(db.doc("platform_schools/"+ctx.schoolId))).data(),member=await get("memberships/"+ctx.uid);
  if(!["active","pilot"].includes(school?.state)||member?.schoolId!==ctx.schoolId||member.status!=="active"||!member.roles?.includes("school_admin")||!id(member.personId))deny("permission-denied","Actual school administrator membership required.");
  const [person,year,program,term,priorDoc]=await Promise.all([get("people/"+member.personId),get("academic_years/"+yearId),get("academic_programs/"+programId),get("terms/"+termId),tx.get(ref)]);
  if(person?.schoolId!==ctx.schoolId||person.status!=="active"||person.kind!=="staff"||person.authUid!==ctx.uid)deny("permission-denied","Linked school staff identity required.");
  if(![year,program,term].every(r=>r?.schoolId===ctx.schoolId&&r.status==="active")||term.yearId!==yearId||term.programId!==programId)deny("failed-precondition","Academic award policy scope unavailable.");
  const prior=priorDoc.data();if(prior&&!validPolicy(prior,scope))deny("data-loss","Award policy requires reconciliation.");
  if(input.action==="get_academic_award_policy")return {...scope,policy:prior?{revision:prior.revision,...normalizePolicy(prior)}:null};
  if(input.action==="list_academic_award_approvers"){
   const staff=await tx.get(db.collection(prefix+"people").where("kind","==","staff").limit(101));if(staff.size>100)deny("resource-exhausted","Staff candidate discovery requires pagination.");
   const candidates=[];for(const d of staff.docs){if(d.id===member.personId)continue;const a=await approverAuthority({db,tx,prefix,schoolId:ctx.schoolId,programId,personId:d.id});if(a)candidates.push({personId:d.id,name:String(d.data().displayName||"Staff").slice(0,160),authority:a.kind});}
   return {...scope,candidates};
  }
  if(input.action!=="save_academic_award_policy")deny("invalid-argument","Unknown award policy operation.");
  const reason=typeof input.reason==="string"?input.reason.trim():"",policy=normalizePolicy(input);
  if(input.expectedRevision!==(prior?.revision||0)||input.confirmReviewed!==true||reason.length<8||reason.length>500)deny("failed-precondition","Review the current award policy and document the institutional decision.");
  if(policy.approverPersonId===member.personId||!await approverAuthority({db,tx,prefix,schoolId:ctx.schoolId,programId,personId:policy.approverPersonId}))deny("permission-denied","Choose an independent staff member with current program or school academic authority.");
  const revision=(prior?.revision||0)+1,stamp=FieldValue.serverTimestamp(),record={...scope,...policy,revision,configuredByPersonId:member.personId,reason,updatedAt:stamp};
  tx.set(ref,record);tx.create(ref.collection("revisions").doc(String(revision)),record);
  tx.create(db.collection(prefix+"class_record_audit").doc(),{...scope,revision,action:"academic_award_policy_configured",workflow:"academic_awards",auditSchemaVersion:1,awardCount:policy.awards.length,actorUid:ctx.uid,actorPersonId:member.personId,createdAt:stamp});
  return {...scope,policy:{...policy,revision}};
 });
}
module.exports={actions,awardPolicyRef,normalizeAwards,normalizePolicy,validPolicy,compatibleConduct,evaluateAward,approverAuthority,awardPolicyOperation};
