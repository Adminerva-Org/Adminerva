"use strict";
// Documentary registration clearance review, not a departmental balance,
// inventory record, official clearance certificate or enrollment/access gate.
const {createHash}=require("node:crypto");
const {FieldValue,FieldPath}=require("firebase-admin/firestore");
const {TenantAccessError,schoolEnrollmentMode}=require("./tenant-access.js");
const ACTIONS=new Set(["get_registration_clearance","record_registration_clearance","save_registration_clearance_policy","confirm_registration_clearance_review"]);
const STUDENT_ACTIONS=new Set(["list_my_clearance_registrations","get_my_registration_clearance","request_my_registration_clearance"]);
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
 const required=policy.requiredOffices.map(office=>items.filter(item=>item.office===office));
 const ready=policy.revision>0&&required.length>0&&required.every(matches=>matches.length===1&&matches[0].state==="documented_clear"&&!matches[0].stale&&Number.isSafeInteger(matches[0].revision)&&matches[0].revision>0);
 const token=digest([schoolId,personId,registrationId,basis,policy.revision,policy.requiredOffices,items.map(item=>[item.office,item.revision,item.state,item.stale])]);
 const revision=decision?.revision||0;
 return {ready,token,revision,state:decision?(ready&&decision.reviewToken===token?"confirmed":"outdated"):(ready?"ready":"pending")};
}
async function studentClearanceActor({db,ctx,read}){
 if(ctx.platformOverride||!ctx.roles.includes("student"))deny("permission-denied","Actual student school membership is required.");
 const root="schools/"+ctx.schoolId+"/";
 const [school,member,designation,platform]=await Promise.all([read(db.doc("platform_schools/"+ctx.schoolId)),read(db.doc(root+"memberships/"+ctx.uid)),read(db.doc("platform_test_accounts/"+ctx.uid)),read(db.doc("platform_admins/"+ctx.uid))]);
 const grant=member.data();
 if(!school.exists||!["active","pilot"].includes(school.data().state)||schoolEnrollmentMode(school.data())!=="canonical"||
    !member.exists||grant.schoolId!==ctx.schoolId||grant.status!=="active"||!grant.roles?.includes("student")||!valid(grant.personId)||
    grant.testStudentAccess===true||designation.data()?.kind==="student"||platform.data()?.status==="active")deny("permission-denied","Your verified student clearance access is unavailable.");
 const person=await read(db.doc(root+"people/"+grant.personId)),row=person.data();
 if(!person.exists||row.schoolId!==ctx.schoolId||row.kind!=="student"||row.status!=="active"||row.authUid!==ctx.uid||
    row.testAccount===true||row.source==="platform_test_student")deny("permission-denied","Your linked student identity is unavailable.");
 return grant.personId;
}
async function listMyClearanceRegistrations({db,ctx}){
 return db.runTransaction(async tx=>{
  const read=ref=>tx.get(ref),personId=await studentClearanceActor({db,ctx,read}),root="schools/"+ctx.schoolId+"/";
  const snap=await read(db.collection(root+"student_registrations").where("personId","==",personId).limit(101));
  if(snap.size>=101)deny("resource-exhausted","Ask the Registrar to review your registration history.");
  const rows=snap.docs.map(doc=>({id:doc.id,row:doc.data()}));
  if(rows.some(({id,row})=>!valid(id)||row.schoolId!==ctx.schoolId||row.personId!==personId))deny("data-loss","Registration history requires review.");
  const items=await Promise.all(rows.filter(({row})=>["active","ended"].includes(row.status)).map(async ({id,row})=>{
   if(![row.yearId,row.termId,row.programId,row.sectionId].every(valid))deny("data-loss","Registration history requires review.");
   const labels=await Promise.all([["academic_years",row.yearId],["terms",row.termId],["sections",row.sectionId]].map(async ([collection,key])=>{
    const doc=await read(db.doc(root+collection+"/"+key));return doc.exists&&doc.data().schoolId===ctx.schoolId?String(doc.data().name||doc.data().displayName||"").slice(0,120):"";
   }));
   return {registrationId:id,status:row.status,label:labels.filter(Boolean).join(" · ")||"Official registration"};
  }));
  return {schoolId:ctx.schoolId,items:items.sort((a,b)=>Number(b.status==="active")-Number(a.status==="active")||a.label.localeCompare(b.label)||a.registrationId.localeCompare(b.registrationId))};
 });
}
function studentProjection({schoolId,registrationId,items,policy,review,request}){
 return {schoolId,registrationId,enabled:policy.requiredOffices.length>0,reviewState:review.state,
  items:items.filter(item=>policy.requiredOffices.includes(item.office)).map(item=>({office:item.office,state:item.state})),
  requestState:request,canRequest:policy.requiredOffices.length>0&&review.state!=="confirmed"&&request!=="pending"};
}
async function registrationClearanceAction({db,ctx,input,requireMembership,studentMode=false}){
 if(studentMode?!STUDENT_ACTIONS.has(input.action):!ACTIONS.has(input.action))deny("invalid-argument","Unknown clearance operation.");
 if(studentMode&&input.action==="list_my_clearance_registrations")return listMyClearanceRegistrations({db,ctx});
 if(!studentMode&&(ctx.platformOverride||!ctx.roles.some(role=>["registrar","school_admin"].includes(role))))deny("permission-denied","Actual school Registrar or School Administrator access is required.");
 const {schoolId}=ctx,{registrationId}=input;
 if(!valid(registrationId)||(!studentMode&&!valid(input.personId)))deny("invalid-argument","Choose the exact official registration.");
 const root="schools/"+schoolId+"/",apply=input.action==="record_registration_clearance",change=apply?clearanceInput(input):null;
 const refs=OFFICES.map(office=>db.doc(root+"registration_clearance_evidence/"+digest([registrationId,office])));
 const policyRef=db.doc(root+"configuration/registration_clearance"),decisionRef=db.doc(root+"registration_clearance_reviews/"+registrationId);
 const policySave=input.action==="save_registration_clearance_policy",confirm=input.action==="confirm_registration_clearance_review";
 return db.runTransaction(async tx=>{
  const read=ref=>tx.get(ref);
  const personId=studentMode?await studentClearanceActor({db,ctx,read}):input.personId;
  if(!studentMode)await requireMembership(read);
  const requestRef=db.doc(root+"registration_clearance_requests/"+registrationId);
  const [school,person,registration,policyDoc,decisionDoc,requestDoc,...documents]=await Promise.all([
   read(db.doc("platform_schools/"+schoolId)),read(db.doc(root+"people/"+personId)),
   read(db.doc(root+"student_registrations/"+registrationId)),read(policyRef),read(decisionRef),read(requestRef),...refs.map(read)]);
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
  let policy=readPolicy(policyDoc,schoolId),decision=decisionDoc.exists?decisionDoc.data():null,request=requestDoc.exists?requestDoc.data():null;
  if(request&&(request.schoolId!==schoolId||request.personId!==personId||request.registrationId!==registrationId||!["pending","resolved"].includes(request.status)||!Number.isSafeInteger(request.revision)||request.revision<1))deny("data-loss","Clearance request requires reconciliation.");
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
  const requestCurrent=()=>request?.registrationBasis===basis&&request?.policyRevision===policy.revision;
  if(studentMode){
   if(input.action==="request_my_registration_clearance"){
    if(!policy.requiredOffices.length||review.state==="confirmed")deny("failed-precondition","A new review request is not needed.");
    if(!(request?.status==="pending"&&requestCurrent())){
     const revision=(request?.revision||0)+1,now=FieldValue.serverTimestamp(),payload={schoolId,personId,registrationId,registrationBasis:basis,policyRevision:policy.revision,status:"pending",revision,requestedAt:now};
     if(request)tx.update(requestRef,payload);else tx.create(requestRef,payload);
     tx.create(requestRef.collection("revisions").doc(String(revision)),payload);
     tx.create(db.collection(root+"student_records_audit").doc(),{schoolId,personId,registrationId,action:"student_clearance_review_requested",revision,actorUid:ctx.uid,createdAt:now});
     request=payload;
    }
   }
   return studentProjection({schoolId,registrationId,items,policy,review,request:request?(requestCurrent()?request.status:"outdated"):"none"});
  }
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
  if(confirm&&review.state==="confirmed"&&request?.status==="pending"&&requestCurrent()){
   const revision=request.revision+1,now=FieldValue.serverTimestamp(),payload={...request,status:"resolved",revision,resolvedAt:now,confirmedReviewRevision:review.revision,resolvedRegistrationBasis:basis,resolvedPolicyRevision:policy.revision};
   tx.update(requestRef,payload);tx.create(requestRef.collection("revisions").doc(String(revision)),payload);request=payload;
  }
  return {schoolId,personId,registrationId,basis,items,policy,review,requestState:request?(requestCurrent()?request.status:"outdated"):"none"};
 });
}
// Minimal office status for Registrar triage; never project internal references.
function clearanceQueueOfficeStates({schoolId,personId,registrationId,basis,policy,rows}){
 return policy.requiredOffices.map(office=>{
  const matches=rows.filter(row=>row&&row.office===office);
  if(!matches.length)return {office,state:"pending"};
  if(matches.length!==1)return {office,state:"review_required"};
  const row=matches[0];
  if(row.schoolId!==schoolId||row.personId!==personId||row.registrationId!==registrationId||
     !STATES.includes(row.state)||!Number.isSafeInteger(row.revision)||row.revision<1||
     typeof row.registrationBasis!=="string")return {office,state:"review_required"};
  return {office,state:row.registrationBasis===basis?row.state:"outdated"};
 });
}
async function listRegistrationClearanceRequests({db,ctx,input,requireMembership}){
 if(ctx.platformOverride||!ctx.roles.some(role=>["registrar","school_admin"].includes(role)))deny("permission-denied","Actual school Registrar or School Administrator access is required.");
 const {schoolId}=ctx,root="schools/"+schoolId+"/",cursor=input.cursor;
 if(cursor!==undefined&&!valid(cursor))deny("invalid-argument","Invalid clearance request cursor.");
 return db.runTransaction(async tx=>{
  const read=ref=>tx.get(ref);await requireMembership(read);
  const [school,policyDoc]=await Promise.all([read(db.doc("platform_schools/"+schoolId)),read(db.doc(root+"configuration/registration_clearance"))]);
  if(!school.exists||!["active","pilot"].includes(school.data().state)||schoolEnrollmentMode(school.data())!=="canonical")deny("failed-precondition","Clearance requires an active canonical school.");
  const policy=readPolicy(policyDoc,schoolId);
  let query=db.collection(root+"registration_clearance_requests").where("status","==","pending").orderBy(FieldPath.documentId()).limit(31);
  if(cursor)query=query.startAfter(cursor);
  const snap=await read(query),page=snap.docs.slice(0,30),items=[];let skipped=0;
  for(const doc of page){
   const row=doc.data();
   if(!valid(doc.id)||row.schoolId!==schoolId||row.registrationId!==doc.id||!valid(row.personId)||row.status!=="pending"){skipped++;continue;}
   const [person,registration]=await Promise.all([read(db.doc(root+"people/"+row.personId)),read(db.doc(root+"student_registrations/"+doc.id))]);
   const p=person.data(),r=registration.data();
   if(!person.exists||p.schoolId!==schoolId||p.kind!=="student"||p.testAccount===true||p.source==="platform_test_student"||
      !registration.exists||r.schoolId!==schoolId||r.personId!==row.personId||!["active","ended"].includes(r.status)){skipped++;continue;}
   if(p.authUid){if(!valid(p.authUid)){skipped++;continue;}const d=await read(db.doc("platform_test_accounts/"+p.authUid));if(d.data()?.kind==="student"){skipped++;continue;}}
   if(![r.yearId,r.termId,r.programId,r.sectionId].every(valid)||!Number.isSafeInteger(row.revision)||row.revision<1){skipped++;continue;}
   const basis=registrationBasis(r),registrationId=doc.id;
   const evidenceDocs=await Promise.all(policy.requiredOffices.map(office=>read(db.doc(root+"registration_clearance_evidence/"+digest([registrationId,office])))));
   const rows=evidenceDocs.flatMap((e,index)=>e.exists?[{...e.data(),office:e.data().office===policy.requiredOffices[index]?e.data().office:policy.requiredOffices[index],...(e.data().office!==policy.requiredOffices[index]?{revision:0}:{})}]:[]);
   const officeStates=clearanceQueueOfficeStates({schoolId,personId:row.personId,registrationId,basis,policy,rows});
   items.push({personId:row.personId,registrationId,displayName:String(p.displayName||"Student").slice(0,140),status:r.status,
    yearId:r.yearId,termId:r.termId,sectionId:r.sectionId,programId:r.programId,officeStates,
    requestState:row.registrationBasis===basis&&row.policyRevision===policy.revision?"pending":"outdated"});
  }
  return {schoolId,items,skipped,requiredOffices:policy.requiredOffices,nextCursor:snap.size>30?page.at(-1).id:null};
 });
}
module.exports={ACTIONS,STUDENT_ACTIONS,OFFICES,registrationBasis,clearanceInput,clearanceView,normalizeRequiredOffices,reviewProjection,studentProjection,studentClearanceActor,registrationClearanceAction,listRegistrationClearanceRequests,clearanceQueueOfficeStates};
