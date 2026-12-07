"use strict";
/** Academic coordination is a scoped appointment, never a global role or teacher assignment. */
const {createHash}=require("node:crypto");
const {FieldPath}=require("firebase-admin/firestore");
const {getSchoolContext,TenantAccessError}=require("./tenant-access.js");
const ACTIONS=new Set(["coordinator_options","list_coordinator_appointments","my_coordinator_appointments","set_coordinator_appointment","end_coordinator_appointment"]);
const deny=(code,message)=>{throw new TenantAccessError(code,message);};
function id(value){if(typeof value!=="string"||!/^[-A-Za-z0-9_]{1,330}$/.test(value))deny("invalid-argument","Invalid academic scope identifier.");return value;}
function scopeKey({subjectId,yearId,termId}){return createHash("sha256").update(JSON.stringify([id(subjectId),id(yearId),id(termId)])).digest("hex");}
function activeRecord(data,schoolId){return data?.schoolId===schoolId&&data.status==="active";}
function actualRole(school,member,schoolId,role){
 if(!["active","pilot"].includes(school?.state)||!activeRecord(member,schoolId)||!Array.isArray(member.roles)||!member.roles.includes(role))deny("permission-denied","An actual active school membership is required.");
}
function expiryForTerm(term){
 const date=term?.endDate;
 if(typeof date!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(date))deny("failed-precondition","Configure the academic period end date before appointing a coordinator.");
 const ms=Date.parse(date+"T00:00:00.000Z");
 if(!Number.isFinite(ms)||new Date(ms).toISOString().slice(0,10)!==date)deny("failed-precondition","The academic period end date is invalid.");
 return ms+86400000;
}
function validateAppointment(appointment,ctx,scope,term,now=Date.now()){
 if(!activeRecord(appointment,ctx.schoolId)||appointment.coordinatorUid!==ctx.uid||
    ["subjectId","yearId","termId"].some(k=>appointment[k]!==scope[k])||
    !activeRecord(term,ctx.schoolId)||term.yearId!==scope.yearId||
    !Number.isFinite(appointment.expiresAtMs)||now>=appointment.expiresAtMs)
  deny("permission-denied","No current coordinator appointment grants this subject and academic period.");
 if(now>=expiryForTerm(term))deny("permission-denied","This academic period has ended.");
}
function summary(doc){const d=doc.data();return {appointmentId:doc.id,schoolId:d.schoolId,subjectId:d.subjectId,yearId:d.yearId,termId:d.termId,subjectName:d.subjectName,yearName:d.yearName,termName:d.termName,coordinatorUid:d.coordinatorUid,coordinatorName:d.coordinatorName,status:d.status,revision:d.revision,expiresAtMs:d.expiresAtMs};}
async function authorizeCoordinator({tx,db,ctx,scope}){
 const prefix="schools/"+ctx.schoolId+"/",key=scopeKey(scope);
 const [school,member,appointment,term]=await Promise.all([tx.get(db.doc("platform_schools/"+ctx.schoolId)),tx.get(db.doc(prefix+"memberships/"+ctx.uid)),tx.get(db.doc(prefix+"coordinator_appointments/"+key)),tx.get(db.doc(prefix+"terms/"+id(scope.termId)))]);
 actualRole(school.data(),member.data(),ctx.schoolId,"teacher");
 validateAppointment(appointment.data(),ctx,scope,term.data());
 return {appointmentId:key,appointmentRevision:appointment.data().revision};
}
async function handleCoordinator({db,request,FieldValue}){
 const input=request.data||{},action=input.action,own=action==="my_coordinator_appointments",role=own?"teacher":"school_admin";
 const ctx=await getSchoolContext({db,request,schoolId:input.schoolId,roles:[role]}),prefix="schools/"+ctx.schoolId+"/",root=db.collection(prefix+"coordinator_appointments");
 const schoolRef=db.doc("platform_schools/"+ctx.schoolId),actorRef=db.doc(prefix+"memberships/"+ctx.uid);
 const audit=db.collection(prefix+"planning_audit");
 async function authorize(tx){const [school,member]=await Promise.all([tx.get(schoolRef),tx.get(actorRef)]);actualRole(school.data(),member.data(),ctx.schoolId,role);}
 if(action==="coordinator_options"){
  await authorize({get:r=>r.get()});
  const snap=await db.collection(prefix+"memberships").where("roles","array-contains","teacher").limit(201).get();
  if(snap.size>200)deny("resource-exhausted","Teacher selection exceeds the current limit; directory search is required.");
  return {teachers:snap.docs.filter(d=>activeRecord(d.data(),ctx.schoolId)).map(d=>({uid:d.id,name:String(d.data().displayName||d.id).slice(0,180)})).sort((a,b)=>a.name.localeCompare(b.name))};
 }
 if(action==="list_coordinator_appointments"||own){
  return db.runTransaction(async tx=>{
   await authorize(tx);
   let q=(own?root.where("coordinatorUid","==",ctx.uid):root).orderBy(FieldPath.documentId());
   if(input.cursor)q=q.startAfter(id(input.cursor));
   const page=await tx.get(q.limit(51)),docs=page.docs.slice(0,50),rows=[];
   for(const d of docs){
    const data=d.data();if(data.schoolId!==ctx.schoolId)continue;
    if(own){
     if(data.coordinatorUid!==ctx.uid||data.status!=="active")continue;
     const term=await tx.get(db.doc(prefix+"terms/"+id(data.termId)));
     try{validateAppointment(data,ctx,data,term.data());}catch(error){if(error instanceof TenantAccessError)continue;throw error;}
    }
    rows.push(summary(d));
   }
   return {appointments:rows,nextCursor:page.size>50?docs.at(-1).id:null};
  });
 }
 const scope={subjectId:id(input.subjectId),yearId:id(input.yearId),termId:id(input.termId)},key=scopeKey(scope),ref=root.doc(key),expected=input.expectedRevision;
 if(!Number.isSafeInteger(expected)||expected<0)deny("invalid-argument","Current appointment revision is required.");
 return db.runTransaction(async tx=>{
  await authorize(tx);
  const old=await tx.get(ref),prior=old.data(),now=FieldValue.serverTimestamp();
  if(old.exists&&(prior.schoolId!==ctx.schoolId||scopeKey(prior)!==key))deny("failed-precondition","Appointment scope is inconsistent.");
  if((prior?.revision||0)!==expected)deny("failed-precondition","The appointment changed. Refresh before continuing.");
  if(action==="end_coordinator_appointment"){
   if(!prior||prior.status!=="active")deny("failed-precondition","No active appointment to end.");
   tx.create(ref.collection("revisions").doc(String(expected)),{...prior,archivedAt:now});
   tx.update(ref,{status:"ended",revision:expected+1,endedAt:now,endedBy:ctx.uid});
   tx.create(audit.doc(),{schoolId:ctx.schoolId,actorUid:ctx.uid,appointmentId:key,action:"coordinator_appointment_ended",revision:expected+1,createdAt:now});
   return {appointmentId:key,revision:expected+1,status:"ended"};
  }
  if(action!=="set_coordinator_appointment")deny("invalid-argument","Unknown coordinator operation.");
  const coordinatorUid=id(input.coordinatorUid);
  if(prior?.status==="active")deny("failed-precondition","End the existing appointment before assigning another coordinator.");
  const [subject,year,term,teacher]=await Promise.all([tx.get(db.doc(prefix+"subjects/"+scope.subjectId)),tx.get(db.doc(prefix+"academic_years/"+scope.yearId)),tx.get(db.doc(prefix+"terms/"+scope.termId)),tx.get(db.doc(prefix+"memberships/"+coordinatorUid))]);
  if(![subject,year,term].every(d=>activeRecord(d.data(),ctx.schoolId))||term.data().yearId!==scope.yearId)deny("failed-precondition","Choose an active subject and valid academic period.");
  if(!activeRecord(teacher.data(),ctx.schoolId)||!Array.isArray(teacher.data().roles)||!teacher.data().roles.includes("teacher"))deny("permission-denied","Select an active teacher in this school.");
  const expiresAtMs=expiryForTerm(term.data());
  if(Date.now()>=expiresAtMs)deny("failed-precondition","The academic period has ended.");
  const data={...scope,schoolId:ctx.schoolId,subjectName:String(subject.data().name||scope.subjectId).slice(0,180),yearName:String(year.data().name||scope.yearId).slice(0,180),termName:String(term.data().name||scope.termId).slice(0,180),coordinatorUid,coordinatorName:String(teacher.data().displayName||coordinatorUid).slice(0,180),status:"active",revision:expected+1,expiresAtMs,appointedAt:now,appointedBy:ctx.uid};
  if(old.exists){tx.create(ref.collection("revisions").doc(String(expected)),{...prior,archivedAt:now});tx.set(ref,data);}else tx.create(ref,data);
  tx.create(audit.doc(),{schoolId:ctx.schoolId,actorUid:ctx.uid,appointmentId:key,coordinatorUid,action:"coordinator_appointment_created",revision:data.revision,createdAt:now});
  return {appointmentId:key,revision:data.revision,status:"active"};
 });
}
module.exports={ACTIONS,handleCoordinator,scopeKey,validateAppointment,authorizeCoordinator,expiryForTerm};
