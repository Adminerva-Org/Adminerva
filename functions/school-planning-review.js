"use strict";
/** Explicit, immutable lesson-review submissions. No access to private teacher drafts. */
const {createHash}=require("node:crypto");
const {FieldPath}=require("firebase-admin/firestore");
const {TenantAccessError,getSchoolContext}=require("./tenant-access.js");
const {scopeKey,authorizeCoordinator}=require("./school-planning-coordinators.js");
const {verifyLessonAlignment}=require("./school-curriculum-alignment.js");
const deny=(code,message)=>{throw new TenantAccessError(code,message)};
const ACTIONS=new Set(["submit_review","list_reviews","get_review","decide_review"]);
function requireReviewRole(school,member,schoolId,role){
 if(!school||!["active","pilot"].includes(school.state)||!member||
    member.schoolId!==schoolId||member.status!=="active"||
    !Array.isArray(member.roles)||!member.roles.includes(role))
  deny("permission-denied","An active school appointment is required for this review action.");
}
function checkedId(value,label,max=330){
 if(typeof value!=="string"||!value||value.length>max||!/^[-A-Za-z0-9_]+$/.test(value))
  deny("invalid-argument","Invalid "+label+".");
 return value;
}
function reviewId(resourceId,revision){
 if(!Number.isSafeInteger(revision)||revision<1)deny("invalid-argument","Select a saved lesson revision.");
 return createHash("sha256").update(JSON.stringify([resourceId,revision])).digest("hex");
}
function validateSubmission(resource,offering,assignments,ctx,offeringId,revision){
 if(!resource||resource.schoolId!==ctx.schoolId||resource.ownerUid!==ctx.uid||
    resource.kind!=="lesson"||resource.status!=="active")
  deny("not-found","An active lesson owned by you is required.");
 if(resource.revision!==revision)deny("failed-precondition","The lesson changed. Reload before submitting.");
 if(!offering||offering.schoolId!==ctx.schoolId||offering.status!=="active"||
    !offering.subjectId||!offering.yearId||!offering.termId)
  deny("failed-precondition","Select an active class with a verified academic context.");
 if(!assignments.some(a=>a.schoolId===ctx.schoolId&&a.teacherUid===ctx.uid&&
    a.offeringId===offeringId&&a.status==="active"&&
    ["subjectId","yearId","termId","sectionId"].every(k=>!a[k]||a[k]===offering[k])))
  deny("permission-denied","You are not assigned to this class.");
}
function validateLessonContext(resource,offering,ctx,offeringId){
 const plan=resource.content?.schema==="adminerva-school-lesson-v1"?resource.content.plan:null;
 if(!plan||!Array.isArray(plan.sessions)||!plan.sessions.length||!plan.weekly_overview||
    plan.school_id!==ctx.schoolId||plan.offering_id!==offeringId||
    plan.class_context?.schoolId!==ctx.schoolId||plan.class_context?.offeringId!==offeringId||
    ["subjectId","yearId","termId","sectionId"].some(key=>plan.class_context?.[key]!==offering[key]))
  deny("failed-precondition","Attach the matching assigned class to the lesson and save the revision before submitting.");
}
function decisionPatch(review,ctx,decision,feedback,coordinator=false){
 if(!review||review.schoolId!==ctx.schoolId)deny("not-found","Review is unavailable.");
 if(review.ownerUid===ctx.uid)deny("permission-denied","You cannot review your own submitted lesson.");
 if(review.status!=="submitted"&&(coordinator||review.status!=="endorsed"))deny("failed-precondition","This submission has already been reviewed.");
 if(!(coordinator?["endorsed","changes_requested"]:["approved","changes_requested"]).includes(decision))deny("invalid-argument","Choose a review decision.");
 if(typeof feedback!=="string"||feedback.length>4000||
    (decision==="changes_requested"&&!feedback.trim()))
  deny("invalid-argument","Provide feedback when requesting changes (maximum 4000 characters).");
 return {status:decision,feedback:feedback.trim(),reviewerUid:ctx.uid};
}
function summary(doc){
 const {content,...rest}=doc.data();
 return {...rest,reviewId:doc.id,
  ...(rest.coordinatorDecision?{coordinatorDecision:{...rest.coordinatorDecision,reviewedAt:rest.coordinatorDecision.reviewedAt?.toMillis?.()||null}}:{}),
  submittedAt:rest.submittedAt?.toMillis?.()||null,reviewedAt:rest.reviewedAt?.toMillis?.()||null};
}
async function handlePlanningReview({db,request,FieldValue}){
 const input=request.data||{},action=input.action;
 const coordinator=input.scope==="coordinator"&&action!=="submit_review";
 const role=coordinator?"teacher":action==="submit_review"?"teacher":action==="decide_review"?"school_admin":input.scope==="school"?"school_admin":"teacher";
 const ctx=await getSchoolContext({db,request,schoolId:input.schoolId,roles:[role]});
 // Platform overrides are not school appointments; verify real membership even for a platform account.
 const prefix="schools/"+ctx.schoolId+"/",schoolRef=db.doc("platform_schools/"+ctx.schoolId),
  memberRef=db.doc(prefix+"memberships/"+ctx.uid),reviews=db.collection(prefix+"planning_reviews"),
  audit=db.collection(prefix+"planning_audit");
 async function authorize(tx){
  const [school,member]=await Promise.all([tx.get(schoolRef),tx.get(memberRef)]);
  requireReviewRole(school.data(),member.data(),ctx.schoolId,role);
  return member.data();
 }
 if(action==="list_reviews"){
  if(coordinator){
   const scope={subjectId:input.subjectId,yearId:input.yearId,termId:input.termId},key=scopeKey(scope);
   return db.runTransaction(async tx=>{
    await authorizeCoordinator({tx,db,ctx,scope});
    let q=reviews.where("reviewScopeKey","==",key).orderBy(FieldPath.documentId());
    if(input.cursor)q=q.startAfter(checkedId(input.cursor,"review cursor",128));
    const snap=await tx.get(q.limit(51)),docs=snap.docs.slice(0,50);
    return {reviews:docs.filter(d=>{const row=d.data();return row.schoolId===ctx.schoolId&&["subjectId","yearId","termId"].every(k=>row[k]===scope[k]);}).map(summary),nextCursor:snap.size>50?docs.at(-1).id:null,truncated:snap.size>50};
   });
  }
  await authorize({get:ref=>ref.get()});
  // Bounded, explicit school/own scope. Never query the private teaching_resources collection.
  let query=(role==="school_admin"?reviews:reviews.where("ownerUid","==",ctx.uid)).orderBy(FieldPath.documentId());
  if(input.cursor)query=query.startAfter(checkedId(input.cursor,"review cursor",128));
  const snap=await query.limit(51).get(),docs=snap.docs.slice(0,50);
  return {reviews:docs.filter(d=>d.data().schoolId===ctx.schoolId&&
    (role==="school_admin"||d.data().ownerUid===ctx.uid)).map(summary)
    .sort((a,b)=>(b.submittedAt||0)-(a.submittedAt||0)),nextCursor:snap.size>50?docs.at(-1).id:null,truncated:snap.size>50};
 }
 if(action==="submit_review"){
  const resourceId=checkedId(input.resourceId,"resource ID",128),revision=input.expectedRevision,
   offeringId=checkedId(input.offeringId,"class offering"),id=reviewId(resourceId,revision),
   ref=reviews.doc(id),resourceRef=db.doc(prefix+"teaching_resources/"+resourceId),
   offeringRef=db.doc(prefix+"course_offerings/"+offeringId),
   assignmentRef=db.doc(prefix+"staff_assignments/"+createHash("sha256").update(JSON.stringify([ctx.uid,offeringId])).digest("hex"));
  return db.runTransaction(async tx=>{
   const member=await authorize(tx);
   const [previous,resource,offering,assignments]=await Promise.all([
    tx.get(ref),tx.get(resourceRef),tx.get(offeringRef),tx.get(assignmentRef)]);
   if(previous.exists){
    const p=previous.data();
    if(p.schoolId===ctx.schoolId&&p.ownerUid===ctx.uid&&p.resourceId===resourceId&&p.offeringId===offeringId&&p.revision===revision)
     return {reviewId:id,status:p.status,alreadySubmitted:true};
    deny("failed-precondition","This lesson revision already has a different review submission.");
   }
   const data=resource.data(),course=offering.data();
   validateSubmission(data,course,assignments.exists?[assignments.data()]:[],ctx,offeringId,revision);
   validateLessonContext(data,course,ctx,offeringId);
   const verifiedAlignment=await verifyLessonAlignment({db,tx,ctx,content:data.content});
   const curriculumAlignment=verifiedAlignment?{mapId:verifiedAlignment.mapId,version:verifiedAlignment.version,selections:verifiedAlignment.selections.map(({unitId,code})=>({unitId,code}))}:null;
   const frozenContent=verifiedAlignment?{...data.content,plan:{...data.content.plan,curriculum_alignment:verifiedAlignment}}:data.content;
   const now=FieldValue.serverTimestamp();
   tx.create(ref,{schoolId:ctx.schoolId,ownerUid:ctx.uid,ownerName:String(member.displayName||ctx.uid).slice(0,180),resourceId,revision,offeringId,
    subjectId:course.subjectId,yearId:course.yearId,termId:course.termId,sectionId:course.sectionId||null,reviewScopeKey:scopeKey(course),
    title:data.title,curriculumAlignment,lessonSummary:{subject:String(data.content.plan.subject_title||"").slice(0,180),year:String(data.content.plan.school_year||"").slice(0,80),term:String(data.content.plan.academic_term||"").slice(0,120),week:String(data.content.plan.course_week||"").slice(0,80)},content:frozenContent,status:"submitted",submittedAt:now});
   tx.create(audit.doc(),{schoolId:ctx.schoolId,resourceId,reviewId:id,revision,
    actorUid:ctx.uid,action:"lesson_review_submitted",createdAt:now});
   return {reviewId:id,status:"submitted",alreadySubmitted:false};
  });
 }
 const id=checkedId(input.reviewId,"review ID",128),ref=reviews.doc(id);
 if(action==="get_review"){
  return db.runTransaction(async tx=>{
   await authorize(tx);
   const doc=await tx.get(ref),data=doc.data();
   if(!data||data.schoolId!==ctx.schoolId||(!coordinator&&role!=="school_admin"&&data.ownerUid!==ctx.uid))
    deny("not-found","Review is unavailable.");
   if(coordinator)await authorizeCoordinator({tx,db,ctx,scope:data});
   return {...summary(doc),content:data.content};
  });
 }
 if(action==="decide_review"){
  return db.runTransaction(async tx=>{
   await authorize(tx);
   const doc=await tx.get(ref),data=doc.data();
   if(!data||data.schoolId!==ctx.schoolId)deny("not-found","Review is unavailable.");
   const appointment=coordinator?await authorizeCoordinator({tx,db,ctx,scope:data}):null;
   const patch=decisionPatch(data,ctx,input.decision,input.feedback??"",coordinator),now=FieldValue.serverTimestamp();
   tx.update(ref,{...patch,reviewedAt:now,...(coordinator?{coordinatorDecision:{...patch,...appointment,reviewedAt:now}}:{})});
   tx.create(audit.doc(),{schoolId:ctx.schoolId,resourceId:data.resourceId,reviewId:id,
    revision:data.revision,actorUid:ctx.uid,action:"lesson_review_"+patch.status,...(appointment||{}),createdAt:now});
   return {reviewId:id,status:patch.status};
  });
 }
 deny("invalid-argument","Unknown lesson review action.");
}
module.exports={ACTIONS,handlePlanningReview,requireReviewRole,reviewId,validateSubmission,validateLessonContext,decisionPatch};
