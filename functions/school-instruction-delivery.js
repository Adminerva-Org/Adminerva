"use strict";
/** Teacher-attested actual instruction, independent of review, attendance and mastery. */
const {createHash}=require("node:crypto");
const {FieldPath}=require("firebase-admin/firestore");
const {getSchoolContext,TenantAccessError}=require("./tenant-access.js");
const {requireReviewRole,validateLessonContext}=require("./school-planning-review.js");
const {authorizeCoordinator}=require("./school-planning-coordinators.js");
const {verifyLessonAlignment}=require("./school-curriculum-alignment.js");
const ACTIONS=new Set(["delivery_context","delivery_day","record_delivery","list_delivery","delivery_history"]);
const STATUSES=new Set(["conducted","partial","not_conducted","rescheduled","voided"]);
const deny=(code,message)=>{throw new TenantAccessError(code,message);};
const hash=parts=>createHash("sha256").update(JSON.stringify(parts)).digest("hex");
function id(value){if(typeof value!=="string"||!/^[-A-Za-z0-9_]{1,330}$/.test(value))deny("invalid-argument","Choose a verified school record.");return value;}
function dateKey(value){if(typeof value!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(value))deny("invalid-argument","Choose a valid instructional date.");const d=new Date(value+"T00:00:00Z");if(!Number.isFinite(d.getTime())||d.toISOString().slice(0,10)!==value)deny("invalid-argument","Choose a valid instructional date.");return value;}
function today(timezone,now=new Date()){
 try{const parts=Object.fromEntries(new Intl.DateTimeFormat("en-CA",{timeZone:timezone||"Asia/Manila",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(now).map(p=>[p.type,p.value]));return parts.year+"-"+parts.month+"-"+parts.day;}catch{deny("failed-precondition","School timezone needs review.");}
}
function clock(value){if(typeof value!=="string"||!/^([01]\d|2[0-3]):[0-5]\d$/.test(value))deny("invalid-argument","Choose a start time in HH:MM.");return value;}
function deliveryId(offeringId,date,startTime){return hash([id(offeringId),dateKey(date),clock(startTime)]);}
function dayScope(offeringId,date){return hash([id(offeringId),dateKey(date)]);}
function active(doc,schoolId){return doc.exists&&doc.data().schoolId===schoolId&&doc.data().status==="active";}
function dayMeetings(schedule,date){
 const day=["sun","mon","tue","wed","thu","fri","sat"][new Date(dateKey(date)+"T00:00:00Z").getUTCDay()];
 return (schedule?.meetings||[]).filter(m=>m.day===day).map(m=>({startTime:m.startTime,endTime:m.endTime,room:m.room||""})).sort((a,b)=>a.startTime.localeCompare(b.startTime));
}
function validateOutcome(input,alignment,day){
 const status=input.status,mode=input.mode;
 if(!STATUSES.has(status)||!["in_person","asynchronous","mixed"].includes(mode))deny("invalid-argument","Choose a delivery outcome and mode.");
 const note=input.note??"";
 if(typeof note!=="string"||note.length>1000)deny("invalid-argument","Delivery note is too long.");
 if(status==="voided"&&!note.trim())deny("invalid-argument","Explain why this record is voided.");
 const followUpDate=input.followUpDate?dateKey(input.followUpDate):null;
 if(followUpDate&&(status!=="rescheduled"||followUpDate<=day))deny("invalid-argument","Rescheduled date must follow the original meeting.");
 const selected=input.delivered??[];
 if(!Array.isArray(selected)||selected.length>80)deny("invalid-argument","Choose explicitly delivered competencies.");
 if(selected.length&&!["conducted","partial"].includes(status))deny("invalid-argument","Undelivered or voided meetings cannot claim delivered competencies.");
 const allowed=new Map((alignment?.selections||[]).map(c=>[JSON.stringify([c.unitId,c.code]),c])),seen=new Set(),delivered=[];
 for(const item of selected){
  const key=JSON.stringify([item?.unitId,item?.code]),official=allowed.get(key);
  if(!official||seen.has(key))deny("invalid-argument","Delivered competency must be selected from the saved lesson.");
  seen.add(key);delivered.push({unitId:official.unitId,code:official.code});
 }
 return {status,mode,note:note.trim(),followUpDate,delivered};
}
function view(doc){const d=doc.data();return {...d,deliveryId:doc.id,recordedAt:d.recordedAt?.toMillis?.()||null,updatedAt:d.updatedAt?.toMillis?.()||null,archivedAt:d.archivedAt?.toMillis?.()||null};}
async function handleDelivery({db,request,FieldValue}){
 const input=request.data||{},action=input.action,mode=input.scope==="school"?"school":input.scope==="coordinator"?"coordinator":"teacher";
 const role=mode==="school"?"school_admin":"teacher",ctx=await getSchoolContext({db,request,schoolId:input.schoolId,roles:[role]});
 const prefix="schools/"+ctx.schoolId+"/",offeringId=id(input.offeringId),ledger=db.collection(prefix+"instructional_delivery"),audit=db.collection(prefix+"planning_audit");
 if(action==="record_delivery"&&mode!=="teacher")deny("permission-denied","Only an assigned teacher may attest their instruction.");
 return db.runTransaction(async tx=>{
  const [school,member,offering,profile]=await Promise.all([tx.get(db.doc("platform_schools/"+ctx.schoolId)),tx.get(db.doc(prefix+"memberships/"+ctx.uid)),tx.get(db.doc(prefix+"course_offerings/"+offeringId)),tx.get(db.doc(prefix+"configuration/profile"))]);
  requireReviewRole(school.data(),member.data(),ctx.schoolId,role);
  if(!active(offering,ctx.schoolId))deny("not-found","Select an active class offering.");
  const row=offering.data(),scope={subjectId:id(row.subjectId),yearId:id(row.yearId),termId:id(row.termId),sectionId:id(row.sectionId),programId:id(row.programId)};
  if(mode==="coordinator")await authorizeCoordinator({tx,db,ctx,scope});
  if(mode==="teacher"){
   const assignment=await tx.get(db.doc(prefix+"staff_assignments/"+hash([ctx.uid,offeringId]))),a=assignment.data();
   if(!active(assignment,ctx.schoolId)||a.teacherUid!==ctx.uid||a.offeringId!==offeringId||Object.keys(scope).some(k=>a[k]&&a[k]!==scope[k]))deny("permission-denied","You are not assigned to this class.");
  }
  const schoolToday=today(profile.data()?.timezone);
  if(action==="delivery_context"){
   const term=await tx.get(db.doc(prefix+"terms/"+id(scope.termId))),p=term.data();
   if(!active(term,ctx.schoolId)||p.yearId!==scope.yearId||p.programId!==scope.programId)deny("failed-precondition","The academic period is unavailable.");
   return {today:schoolToday,startDate:p.startDate||null,endDate:p.endDate||null};
  }
  if(action==="list_delivery"){
   let q=ledger.where("offeringId","==",offeringId).orderBy(FieldPath.documentId());
   if(input.cursor)q=q.startAfter(id(input.cursor));
   const snap=await tx.get(q.limit(51)),docs=snap.docs.slice(0,50);
   return {today:schoolToday,records:docs.filter(d=>d.data().schoolId===ctx.schoolId&&d.data().offeringId===offeringId).map(view),nextCursor:snap.size>50?docs.at(-1).id:null};
  }
  if(action==="delivery_history"){
   const ref=ledger.doc(id(input.deliveryId)),doc=await tx.get(ref),data=doc.data();
   if(!data||data.schoolId!==ctx.schoolId||data.offeringId!==offeringId)deny("not-found","Delivery record unavailable.");
   let q=ref.collection("revisions").orderBy(FieldPath.documentId());if(input.cursor)q=q.startAfter(id(input.cursor));
   const snap=await tx.get(q.limit(51)),docs=snap.docs.slice(0,50);
   return {records:docs.filter(d=>d.data().schoolId===ctx.schoolId&&d.data().offeringId===offeringId).map(d=>({...view(d),deliveryId:ref.id})),nextCursor:snap.size>50?docs.at(-1).id:null};
  }
  const date=dateKey(input.date),[term,schedule]=await Promise.all([tx.get(db.doc(prefix+"terms/"+id(scope.termId))),tx.get(db.doc(prefix+"class_schedules/"+offeringId))]);
  const period=term.data(),calendar=schedule.data();
  if(!active(term,ctx.schoolId)||period.yearId!==scope.yearId||period.programId!==scope.programId)deny("failed-precondition","The academic period is unavailable.");
  if(date>schoolToday||period.startDate&&date<period.startDate||period.endDate&&date>period.endDate)deny("failed-precondition","Choose a non-future instructional date within this academic period.");
  const validSchedule=calendar?.schoolId===ctx.schoolId&&calendar.offeringId===offeringId&&calendar.status!=="archived"&&["yearId","termId","programId","sectionId","subjectId"].every(k=>calendar[k]===scope[k])?calendar:null;
  const meetings=dayMeetings(validSchedule,date),scopeKey=dayScope(offeringId,date);
  if(action==="delivery_day"){
   const snap=await tx.get(ledger.where("dayScope","==",scopeKey).limit(51));
   if(snap.size>50)deny("resource-exhausted","Delivery records for this date require review.");
   return {today:schoolToday,date,meetings,scheduleRevision:validSchedule?.revision||0,records:snap.docs.filter(d=>d.data().schoolId===ctx.schoolId&&d.data().offeringId===offeringId&&d.data().date===date).map(view)};
  }
  if(action!=="record_delivery")deny("invalid-argument","Unknown delivery operation.");
  const startTime=clock(input.startTime),key=deliveryId(offeringId,date,startTime),ref=ledger.doc(key),doc=await tx.get(ref),prior=doc.data(),expected=input.expectedRevision;
  if(!Number.isSafeInteger(expected)||expected<0||(prior?.revision||0)!==expected)deny("failed-precondition","Delivery record changed. Refresh the meeting before saving.");
  if(prior&&(prior.schoolId!==ctx.schoolId||prior.offeringId!==offeringId||prior.date!==date||prior.startTime!==startTime))deny("failed-precondition","Delivery record identity is inconsistent.");
  if(prior&&prior.recordedBy!==ctx.uid)deny("permission-denied","Another teacher recorded this meeting. Their record cannot be overwritten.");
  const resourceId=id(input.resourceId),lessonRevision=input.lessonRevision;
  if(!Number.isSafeInteger(lessonRevision)||lessonRevision<1)deny("invalid-argument","Choose a saved lesson revision.");
  if(prior&&prior.status!=="voided"&&(prior.resourceId!==resourceId||prior.lessonRevision!==lessonRevision))deny("failed-precondition","This meeting is already linked to another lesson revision. Correct or void its existing record first.");
  const resourceRef=db.doc(prefix+"teaching_resources/"+resourceId),resource=await tx.get(resourceRef),r=resource.data();
  if(!r||r.schoolId!==ctx.schoolId||r.ownerUid!==ctx.uid||r.kind!=="lesson")deny("not-found","An owned saved lesson is required.");
  let lesson=r;
  if(r.revision!==lessonRevision){const old=await tx.get(resourceRef.collection("revisions").doc(String(lessonRevision)));lesson=old.data();}
  if(!lesson||lesson.schoolId!==ctx.schoolId||lesson.ownerUid!==ctx.uid||lesson.kind!=="lesson"||lesson.revision!==lessonRevision)deny("not-found","Saved lesson revision unavailable.");
  validateLessonContext(lesson,row,ctx,offeringId);
  const alignment=await verifyLessonAlignment({db,tx,ctx,content:lesson.content});
  const outcome=validateOutcome(input,alignment,date);
  if(outcome.status==="voided"&&!prior)deny("failed-precondition","There is no delivery record to void.");
  const sessionIndex=input.sessionIndex;
  const sessions=lesson.content.plan.sessions;
  if(!Number.isSafeInteger(sessionIndex)||sessionIndex<0||sessionIndex>=sessions.length)deny("invalid-argument","Choose a session in this saved lesson.");
  const session=sessions[sessionIndex],sessionName=String(session?.session_name||"Session "+(sessionIndex+1)).slice(0,180);
  if(sessionName==="Session Flex"&&outcome.mode!=="asynchronous")deny("invalid-argument","Session Flex must be recorded as asynchronous instruction.");
  const matching=meetings.find(m=>m.startTime===startTime),slot=prior?prior.slot:matching?{...matching,source:"official_current_schedule",scheduleRevision:validSchedule.revision||0}:{startTime,endTime:null,room:"",source:"teacher_reported_unscheduled",scheduleRevision:null};
  if(!prior&&!matching&&input.unscheduled!==true)deny("failed-precondition","Select an official meeting or explicitly record an unscheduled session.");
  if(!prior&&matching&&input.expectedScheduleRevision!==(validSchedule.revision||0))deny("failed-precondition","The official timetable changed. Refresh before recording.");
  const now=FieldValue.serverTimestamp(),next={schoolId:ctx.schoolId,offeringId,...scope,date,dayScope:scopeKey,startTime,slot,resourceId,lessonRevision,lessonTitle:String(lesson.title||"Lesson").slice(0,180),sessionIndex,sessionName,alignment:alignment?{mapId:alignment.mapId,version:alignment.version}:null,planned:alignment?alignment.selections.map(({unitId,code})=>({unitId,code})):[],...outcome,recordedBy:ctx.uid,revision:expected+1,recordedAt:prior?.recordedAt||now,updatedAt:now};
  if(prior){
   const comparable=d=>{const {revision,recordedAt,updatedAt,...rest}=d;return rest;};
   if(JSON.stringify(comparable(prior))===JSON.stringify(comparable(next)))return {deliveryId:key,revision:expected,unchanged:true};
   tx.create(ref.collection("revisions").doc(String(expected)),{...prior,archivedAt:now});tx.set(ref,next);
  }else tx.create(ref,next);
  tx.create(audit.doc(),{schoolId:ctx.schoolId,actorUid:ctx.uid,offeringId,resourceId,lessonRevision,deliveryId:key,revision:next.revision,action:outcome.status==="voided"?"instruction_delivery_voided":prior?"instruction_delivery_corrected":"instruction_delivery_recorded",createdAt:now});
  return {deliveryId:key,revision:next.revision,status:outcome.status};
 });
}
module.exports={ACTIONS,handleDelivery,deliveryId,dayMeetings,validateOutcome,today};
