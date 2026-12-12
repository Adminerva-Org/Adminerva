"use strict";
// Documentary registration clearance review, not a departmental balance,
// inventory record, official clearance certificate or enrollment/access gate.
const {createHash}=require("node:crypto");
const {FieldValue}=require("firebase-admin/firestore");
const {TenantAccessError,schoolEnrollmentMode}=require("./tenant-access.js");
const ACTIONS=new Set(["get_registration_clearance","record_registration_clearance","save_registration_clearance_policy","confirm_registration_clearance_review"]);
const OFFICES=["registrar","finance","library","property"];
const STATES=["documented_clear","documented_hold","pending"];
const valid=value=>typeof value==="string"&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value);
const digest=parts=>createHash("sha256").update(JSON.stringify(parts)).digest("hex");
function deny(code,message){throw new TenantAccessError(code,message);}
function registrationBasis(row){
 return digest([row.schoolId,row.personId,row.yearId,row.termId,row.programId,row.sectionId,row.status,row.endReasonType||"",row.progressionType||"",row.revision||1]);
}
function clearanceInput(input){
 if(!OFFICES.includes(input.office)||!STATES.includes(input.state)||!Number.isSafeInteger(input.expectedRevision)||input.expectedRevision<0||
    typeof input.expectedBasis!=="string"||!/^[a-f0-9]{64}$/.test(input.expectedBasis))deny("invalid-argument","Choose the office and current reviewed record.");
 const reference=typeof input.reference==="string"?input.reference.trim():"";
 if(input.state==="pending"?reference!=="":(!/^[A-Za-z0-9][A-Za-z0-9._:/-]{2,119}$/.test(reference)||input.confirmOfficeEvidence!==true))
  deny("invalid-argument","Enter a non-sensitive office reference and confirm documented evidence, or reset to pending.");
 return {office:input.office,state:input.state,reference};
}
function clearanceView(row,basis,office){
 if(!row)return {office,state:"pending",recordedState:"pending",revision:0,reference:"",stale:false};
 const stale=row.registrationBasis!==basis;
 return {office,state:stale?"pending":row.state,recordedState:row.state,revision:row.revision,reference:row.reference,stale};
}
function normalizeRequiredOffices(value){
 if(!Array.isArray(value)||value.length>OFFICES.length||new Set(value).size!==value.length||value.some(office=>!OFFICES.includes(office)))deny("invalid-argument","Choose the required clearance offices.");
 return OFFICES.filter(office=>value.includes(office));
}
function readPolicy(doc,schoolId){
 if(!doc.exists)return {revision:0,requiredOffices:[]};
 const row=doc.data();
 if(row.schoolId!==schoolId||!Number.isSafeInteger(row.revision)||row.revision<1)deny("data-loss","Registration clearance policy requires reconciliation.");
 return {revision:row.revision,requiredOffices:normalizeRequiredOffices(row.requiredOffices)};
}
function reviewProjection({schoolId,personId,registrationId,basis,policy,items,decision}){
 const required=items.filter(item=>policy.requiredOffices.includes(item.office));
 const ready=policy.revision>0&&required.length>0&&required.every(item=>item.state==="documented_clear"&&!item.stale);
 const token=digest([schoolId,personId,registrationId,basis,policy.revision,policy.requiredOffices,items.map(item=>[item.office,item.revision,item.state,item.stale])]);
 const revision=decision?.revision||0;
 return {ready,token,revision,state:decision?(ready&&decision.reviewToken===token?"confirmed":"outdated"):(ready?"ready":"pending")};
}
async function registrationClearanceAction({db,ctx,input,requireMembership}){
 if(ctx.platformOverride||!ctx.roles.some(role=>["registrar","school_admin"].includes(role)))deny("permission-denied","Actual school Registrar or School Administrator access is required.");
 const {schoolId}=ctx,{personId,registrationId}=input;
 if(!valid(personId)||!valid(registrationId))deny("invalid-argument","Choose the exact official registration.");
 const root="schools/"+schoolId+"/",apply=input.action==="record_registration_clearance",change=apply?clearanceInput(input):null;
 const refs=OFFICES.map(office=>db.doc(root+"registration_clearance_evidence/"+digest([registrationId,office])));
 const policyRef=db.doc(root+"configuration/registration_clearance"),decisionRef=db.doc(root+"registration_clearance_reviews/"+registrationId);
 const policySave=input.action==="save_registration_clearance_policy",confirm=input.action==="confirm_registration_clearance_review";
 return db.runTransaction(async tx=>{
  const read=ref=>tx.get(ref);
  await requireMembership(read);
  const [school,person,registration,policyDoc,decisionDoc,...documents]=await Promise.all([
   read(db.doc("platform_schools/"+schoolId)),read(db.doc(root+"people/"+personId)),
   read(db.doc(root+"student_registrations/"+registrationId)),read(policyRef),read(decisionRef),...refs.map(read)]);
  if(!school.exists||!["active","pilot"].includes(school.data().state)||schoolEnrollmentMode(school.data())!=="canonical")deny("failed-precondition","Clearance review requires an active canonical school.");
  const p=person.data(),r=registration.data();
  if(!person.exists||p.schoolId!==schoolId||p.kind!=="student"||!["active","archived"].includes(p.status)||
     !registration.exists||r.schoolId!==schoolId||r.personId!==personId||!["active","ended"].includes(r.status)||
     ![r.yearId,r.termId,r.programId,r.sectionId].every(valid))deny("not-found","The official registration was not found in this school.");
  if(p.testAccount===true||p.source==="platform_test_student")deny("failed-precondition","Controlled test students are excluded from institutional clearance.");
  if(p.authUid){
   if(!valid(p.authUid))deny("failed-precondition","Review the linked account first.");
   const designation=await read(db.doc("platform_test_accounts/"+p.authUid));
   if(designation.data()?.kind==="student")deny("failed-precondition","Controlled test students are excluded from institutional clearance.");
  }
  const basis=registrationBasis(r);
  const rows=documents.map((doc,index)=>{
   if(!doc.exists)return null;
   const row=doc.data();
   if(row.schoolId!==schoolId||row.personId!==personId||row.registrationId!==registrationId||row.office!==OFFICES[index]||
      !STATES.includes(row.state)||!Number.isSafeInteger(row.revision)||row.revision<1||typeof row.reference!=="string"||
      typeof row.registrationBasis!=="string")deny("data-loss","Existing clearance evidence requires reconciliation.");
   return row;
  });
  let policy=readPolicy(policyDoc,schoolId),decision=decisionDoc.exists?decisionDoc.data():null;
  if(decision&&(decision.schoolId!==schoolId||decision.personId!==personId||decision.registrationId!==registrationId||
      !Number.isSafeInteger(decision.revision)||decision.revision<1||typeof decision.reviewToken!=="string"))deny("data-loss","Clearance review history requires reconciliation.");
  if(policySave){
   const member=await read(db.doc(root+"memberships/"+ctx.uid)),grant=member.data();
   if(!ctx.roles.includes("school_admin")||!member.exists||grant.schoolId!==schoolId||grant.status!=="active"||!grant.roles?.includes("school_admin"))deny("permission-denied","Only an actual School Administrator can change school-wide clearance requirements.");
   const requiredOffices=normalizeRequiredOffices(input.requiredOffices);
   if(input.confirmSchoolPolicy!==true||input.expectedPolicyRevision!==policy.revision)deny("failed-precondition","Confirm the school-wide change against the current policy.");
   if(JSON.stringify(requiredOffices)!==JSON.stringify(policy.requiredOffices)){
    const revision=policy.revision+1,now=FieldValue.serverTimestamp(),payload={schoolId,requiredOffices,revision,updatedByUid:ctx.uid,updatedAt:now};
    if(policyDoc.exists)tx.update(policyRef,payload);else tx.create(policyRef,payload);
    tx.create(policyRef.collection("revisions").doc(String(revision)),payload);
    tx.create(db.collection(root+"student_records_audit").doc(),{schoolId,action:"registration_clearance_policy_saved",previousOffices:policy.requiredOffices,requiredOffices,revision,actorUid:ctx.uid,createdAt:now});
    policy={requiredOffices,revision};
   }
  }
  if(apply){
   const index=OFFICES.indexOf(change.office),prior=rows[index];
   if(input.expectedBasis!==basis||input.expectedRevision!==(prior?.revision||0))deny("failed-precondition","Registration or office evidence changed. Refresh before recording.");
   const revision=(prior?.revision||0)+1,now=FieldValue.serverTimestamp();
   const payload={schoolId,personId,registrationId,registrationBasis:basis,...change,revision,recordedByUid:ctx.uid,recordedAt:now};
   if(prior)tx.update(refs[index],payload);else tx.create(refs[index],payload);
   tx.create(refs[index].collection("revisions").doc(String(revision)),payload);
   tx.create(db.collection(root+"student_records_audit").doc(),{schoolId,personId,registrationId,office:change.office,
    action:"registration_clearance_evidence_recorded",previousState:prior?.state||null,state:change.state,revision,actorUid:ctx.uid,createdAt:now});
   rows[index]=payload;
  }
  const items=OFFICES.map((office,index)=>clearanceView(rows[index],basis,office));
  let review=reviewProjection({schoolId,personId,registrationId,basis,policy,items,decision});
  if(confirm){
   if(input.confirmReview!==true||input.expectedReviewToken!==review.token||input.expectedReviewRevision!==review.revision||!review.ready)deny("failed-precondition","Current required office evidence and policy must be reviewed before confirmation.");
   if(review.state!=="confirmed"){
    const revision=review.revision+1,now=FieldValue.serverTimestamp();
    const payload={schoolId,personId,registrationId,registrationBasis:basis,policyRevision:policy.revision,requiredOffices:policy.requiredOffices,
     officeRevisions:items.map(item=>({office:item.office,revision:item.revision})),reviewToken:review.token,revision,confirmedByUid:ctx.uid,confirmedAt:now};
    if(decision)tx.update(decisionRef,payload);else tx.create(decisionRef,payload);
    tx.create(decisionRef.collection("revisions").doc(String(revision)),payload);
    tx.create(db.collection(root+"student_records_audit").doc(),{schoolId,personId,registrationId,action:"registration_clearance_review_confirmed",revision,policyRevision:policy.revision,actorUid:ctx.uid,createdAt:now});
    decision=payload;
    review=reviewProjection({schoolId,personId,registrationId,basis,policy,items,decision});
   }
  }
  return {schoolId,personId,registrationId,basis,items,policy,review};
 });
}
module.exports={ACTIONS,OFFICES,registrationBasis,clearanceInput,clearanceView,normalizeRequiredOffices,reviewProjection,registrationClearanceAction};
