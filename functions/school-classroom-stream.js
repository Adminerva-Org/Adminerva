"use strict";
/**
 * Shared course-offering classroom stream.
 * Enrollment grants students read access. Teaching assignments grant teachers
 * classroom authority. Participation settings never change official enrollment,
 * academic access, submissions, grades, or Class Record data.
 */
const {FieldValue,FieldPath,Timestamp}=require("firebase-admin/firestore");
const {getSchoolContext,TenantAccessError}=require("./tenant-access.js");
const {rowKey,checkId}=require("./school-academics.js");
const {writeSchoolNotification}=require("./school-notifications.js");
const {mapKey}=require("./school-curriculum-alignment.js");

const PARTICIPATION=new Set(["teacher_only","comments_only","posts_comments"]);
function deny(code,message){throw new TenantAccessError(code,message)}
function clean(value,max=4000){return String(value??"").trim().slice(0,max)}
function safeUrl(value){
  const text=clean(value,1000);if(!text)return "";
  try{const url=new URL(text);if(!["http:","https:"].includes(url.protocol))throw Error();return url.toString();}
  catch{deny("invalid-argument","Classroom links must use http or https.");}
}
// Optional public material metadata, not a curriculum ID or private plan field.
function materialTopicLabel(kind,role,value,previous=""){
  if(kind!=="material"||role!=="teacher")return "";
  const candidate=value===undefined?previous:value;
  if(typeof candidate!=="string"||candidate.length>100)deny("invalid-argument","Enter a material topic of at most 100 characters.");
  return candidate.trim().replace(/\s+/g," ");
}
// References are public pointers, never copies of assessment content or grades.
function materialAssessmentId(kind,role,value,previous=""){
  if(kind!=="material"||role!=="teacher")return "";
  const id=value===undefined?previous:value;
  if(id==="")return "";
  return checkId(id,"Related assessment ID",128);
}
function isPublishedMaterialAssessment(row,schoolId,offeringId){
  return Boolean(row&&row.schoolId===schoolId&&row.offeringId===offeringId&&row.status==="deployed"&&row.published===true&&!["archived","cancelled"].includes(row.lifecycle));
}
function millis(value){return value?.toMillis?.()||null}
function teachingTeam(offering,teacherUids){
  const ids=[...new Set((teacherUids||[]).filter(Boolean))],
    configured=typeof offering?.primaryTeacherUid==="string"?offering.primaryTeacherUid:"";
  let primaryTeacherUid="",primarySource="none",primaryNeedsReview=false;
  if(configured&&ids.includes(configured)){
    primaryTeacherUid=configured;primarySource="explicit";
  }else if(ids.length===1){
    primaryTeacherUid=ids[0];primarySource=configured?"inferred_stale":"inferred";primaryNeedsReview=Boolean(configured);
  }else{
    primarySource=configured?"stale":ids.length?"missing":"none";
    primaryNeedsReview=ids.length>0||Boolean(configured);
  }
  return {primaryTeacherUid,primarySource,primaryNeedsReview};
}
// The canonical post shape is shared by ordinary Classroom and the explicitly
// opted-in restricted demo operation. Demo never sends ordinary notifications.
function classroomPostRecord({schoolId,offeringId,uid,personId,authorName,role,kind,title,body,linkUrl,pinned,now,topicLabel="",relatedTaskId=""}){
  return {schoolId,offeringId,authorUid:uid,authorPersonId:personId||null,authorName,
    authorRole:role,kind,title,body,linkUrl,pinned,...(kind==="material"&&role==="teacher"&&topicLabel?{topicLabel}:{}),...(kind==="material"&&role==="teacher"&&relatedTaskId?{relatedTaskId}:{}),status:"active",revision:1,createdAt:now,updatedAt:now};
}
async function readRestrictedDemoPosts({db,read,schoolId,offeringId}){
  const snap=await read(db.collection("schools/"+schoolId+"/classroom_posts")
    .where("schoolId","==",schoolId).where("offeringId","==",offeringId).where("status","==","active").limit(101));
  if(snap.size>100)deny("resource-exhausted","This classroom requires paginated access. Ask your administrator.");
  return snap.docs.filter(doc=>{
    const row=doc.data();
    return row.schoolId===schoolId&&row.offeringId===offeringId&&row.status==="active"&&row.authorRole==="teacher"&&
      ["announcement","material"].includes(row.kind);
  }).sort((a,b)=>Number(b.data().pinned===true)-Number(a.data().pinned===true)||
    (millis(b.data().createdAt)||0)-(millis(a.data().createdAt)||0)||a.id.localeCompare(b.id))
    .slice(0,20).map(doc=>{
      const row=doc.data();
      return {postId:doc.id,kind:row.kind,title:clean(row.title,160),body:clean(row.body,6000),
        authorName:clean(row.authorName,140)||"Teacher",createdAt:millis(row.createdAt),pinned:row.pinned===true};
    });
}
// This function is invoked only after the caller's exact demo policy, account,
// school and current offering grant have been checked in the same transaction.
async function prepareRestrictedDemoPost({db,read,schoolId,offeringId,binding,input}){
  if(binding.role!=="teacher")deny("permission-denied","Only an assigned demo teacher may publish.");
  if(!["announcement","material"].includes(input.kind)||typeof input.title!=="string"||typeof input.body!=="string"||
     input.title.length>160||input.body.length>6000||!input.title.trim()&&!input.body.trim()||
     typeof input.operationId!=="string"||!/^[a-f0-9-]{36}$/.test(input.operationId))
    deny("invalid-argument","Provide a valid text announcement or material and operation ID.");
  const title=input.title.trim(),body=input.body.trim();
  const id=require("node:crypto").createHash("sha256").update(JSON.stringify([schoolId,offeringId,binding.uid,input.operationId])).digest("hex");
  const prefix="schools/"+schoolId+"/",ref=db.doc(prefix+"classroom_posts/"+id);
  const [prior,person]=await Promise.all([read(ref),read(db.doc(prefix+"people/"+binding.personId))]);
  if(prior.exists){
    const row=prior.data();
    if(row.schoolId!==schoolId||row.offeringId!==offeringId||row.authorUid!==binding.uid||row.authorPersonId!==binding.personId||
       row.authorRole!=="teacher"||row.kind!==input.kind||row.title!==title||row.body!==body||row.status!=="active")
      deny("failed-precondition","This publishing operation has already been used. Refresh the classroom.");
    return {postId:id,status:"active",alreadyPublished:true};
  }
  if(!person.exists||person.data().schoolId!==schoolId||person.data().authUid!==binding.uid)
    deny("permission-denied","The staged teacher requires review.");
  const now=FieldValue.serverTimestamp(),record=classroomPostRecord({schoolId,offeringId,uid:binding.uid,personId:binding.personId,
    authorName:clean(person.data().displayName,140)||"Teacher",role:"teacher",kind:input.kind,title,body,linkUrl:"",pinned:false,now});
  return {postId:id,status:"active",ref,record,alreadyPublished:false};
}
function createSchoolClassroomStreamService({db}){
 return async request=>{
  const input=request.data||{};
  const ctx=await getSchoolContext({db,request,schoolId:input.schoolId,roles:["student","teacher","school_admin"]});
  const prefix="schools/"+ctx.schoolId+"/",offeringId=checkId(input.offeringId,"Course offering ID",330);
  const offeringRef=db.doc(prefix+"course_offerings/"+offeringId);
  const memberRef=db.doc(prefix+"memberships/"+ctx.uid);
  const posts=db.collection(prefix+"classroom_posts");
  const comments=db.collection(prefix+"classroom_comments");
  const settingsRef=db.doc(prefix+"classroom_settings/"+offeringId);

  async function validateMaterialAssessment(id,read=ref=>ref.get()){
    if(!id)return;
    const doc=await read(db.doc(prefix+"assessments/"+id));
    if(!doc.exists||!isPublishedMaterialAssessment(doc.data(),ctx.schoolId,offeringId))deny("failed-precondition","Choose a published assessment in this classroom.");
  }

  // A new material link is verified in the same transaction as publication.
  // Existing links remain pinned to the original official version.
  async function validateMaterialCurriculum(input,tx){
    if(!input||typeof input!=="object"||Array.isArray(input)||!Number.isSafeInteger(input.version)||input.version<1)
      deny("invalid-argument","Choose an official curriculum unit.");
    const unitId=checkId(input.unitId,"Curriculum unit ID",330);
    const [member,offering,grant]=await Promise.all([tx.get(memberRef),tx.get(offeringRef),tx.get(db.doc(prefix+"staff_assignments/"+rowKey(ctx.uid,offeringId)))]);
    const m=member.data(),o=offering.data(),g=grant.data();
    if(!m||m.schoolId!==ctx.schoolId||m.status!=="active"||!o||o.schoolId!==ctx.schoolId||o.status!=="active"||
      !(m.roles?.includes("school_admin")||m.roles?.includes("teacher")&&g?.schoolId===ctx.schoolId&&g.status==="active"&&g.teacherUid===ctx.uid&&g.offeringId===offeringId&&["subjectId","yearId","termId","sectionId"].every(k=>!g[k]||g[k]===o[k])))
      deny("permission-denied","Your classroom teaching authority changed.");
    const section=(await tx.get(db.doc(prefix+"sections/"+checkId(o.sectionId,"Section ID",330)))).data();
    if(!section||section.schoolId!==ctx.schoolId||section.status!=="active"||section.programId!==o.programId)
      deny("failed-precondition","The class curriculum context is unavailable.");
    const mapId=mapKey({...o,gradeLevel:section.gradeLevel});
    if(input.mapId!==mapId)deny("failed-precondition","Choose the official curriculum for this classroom.");
    const mapRef=db.doc(prefix+"curriculum_maps/"+mapId);
    const [head,publication]=await Promise.all([tx.get(mapRef),tx.get(mapRef.collection("versions").doc(String(input.version)))]);
    const h=head.data(),p=publication.data();
    if(!h||h.schoolId!==ctx.schoolId||h.mapId!==mapId||mapKey(h.scope)!==mapId||h.publishedVersion!==input.version||
      !p||p.schoolId!==ctx.schoolId||p.mapId!==mapId||p.version!==input.version||mapKey(p.scope)!==mapId)
      deny("failed-precondition","The official curriculum changed or is unavailable. Reload the unit choices.");
    const unit=p.content?.units?.find(u=>u.unitId===unitId);
    if(!unit)deny("invalid-argument","The selected unit is not in the official publication.");
    return {mapId,version:p.version,unitId,week:unit.week,unitTitle:unit.title};
  }

  async function access(){
    const [member,offering]=await Promise.all([memberRef.get(),offeringRef.get()]);
    if(!member.exists||member.data().schoolId!==ctx.schoolId||member.data().status!=="active")
      deny("permission-denied","Your school access changed. Refresh before continuing.");
    if(!offering.exists||offering.data().schoolId!==ctx.schoolId||offering.data().status!=="active")
      deny("not-found","This classroom is not active.");
    const roles=Array.isArray(member.data().roles)?member.data().roles:[],
      admin=roles.includes("school_admin"),teacher=roles.includes("teacher"),student=roles.includes("student");
    let canTeach=admin,canRead=admin,personId="",person=null;
    if(teacher&&!admin){
      const grant=await db.doc(prefix+"staff_assignments/"+rowKey(ctx.uid,offeringId)).get();
      canTeach=grant.exists&&grant.data().schoolId===ctx.schoolId&&grant.data().teacherUid===ctx.uid&&
        grant.data().offeringId===offeringId&&grant.data().status==="active";
      canRead=canRead||canTeach;
    }
    if(student){
      personId=String(member.data().personId||"");
      if(personId){
        checkId(personId,"Student person ID",128);
        const [enrollment,personDoc]=await Promise.all([
          db.doc(prefix+"enrollments/"+rowKey(personId,offeringId)).get(),
          db.doc(prefix+"people/"+personId).get()
        ]);
        const linked=personDoc.exists&&personDoc.data().schoolId===ctx.schoolId&&
          personDoc.data().kind==="student"&&personDoc.data().status==="active"&&
          personDoc.data().authUid===ctx.uid;
        canRead=canRead||(linked&&enrollment.exists&&enrollment.data().schoolId===ctx.schoolId&&
          enrollment.data().personId===personId&&enrollment.data().offeringId===offeringId&&
          enrollment.data().status==="active");
        if(linked)person=personDoc.data();
      }
    }
    if(!canRead)deny("permission-denied","You do not have access to this classroom.");
    const role=canTeach?"teacher":student?"student":"viewer";
    return {member:member.data(),offering:offering.data(),canTeach,personId,person,role,admin};
  }

  async function settings(authority){
    const doc=await settingsRef.get(),data=doc.exists?doc.data():{};
    const participationMode=PARTICIPATION.has(data.participationMode)?data.participationMode:"teacher_only";
    let muted=false;
    if(authority.personId){
      const mute=await db.doc(prefix+"classroom_mutes/"+rowKey(offeringId,authority.personId)).get();
      muted=mute.exists&&mute.data().schoolId===ctx.schoolId&&mute.data().offeringId===offeringId&&
        mute.data().personId===authority.personId&&mute.data().status==="active";
    }
    return {participationMode,revision:Number(data.revision||0),muted};
  }
  async function teacherRecipients(){
    const snap=await db.collection(prefix+"staff_assignments").where("offeringId","==",offeringId).limit(31).get();
    return [...new Set(snap.docs.filter(doc=>doc.data().schoolId===ctx.schoolId&&doc.data().status==="active")
      .map(doc=>doc.data().teacherUid).filter(Boolean))];
  }
  async function studentRecipients(){
    const enrollmentSnap=await db.collection(prefix+"enrollments").where("offeringId","==",offeringId).limit(101).get();
    if(enrollmentSnap.size===101)deny("resource-exhausted","Classroom notifications require paginated enrollment.");
    const enrollments=enrollmentSnap.docs.filter(doc=>doc.data().schoolId===ctx.schoolId&&doc.data().status==="active");
    const people=await Promise.all(enrollments.map(row=>db.doc(prefix+"people/"+row.data().personId).get()));
    return [...new Set(people.map(person=>person.exists&&person.data().schoolId===ctx.schoolId?
      person.data().authUid:null).filter(Boolean))];
  }
  async function notifyUids(uids,{id,title,body,type="announcement",sourceId,target}){
    await Promise.allSettled([...new Set(uids)].filter(uid=>uid&&uid!==ctx.uid).map(uid=>writeSchoolNotification({
      db,schoolId:ctx.schoolId,uid,id:id+"_"+uid.slice(0,16),title,body,type,sourceId,target
    })));
  }
  function authorName(authority){
    return clean(authority.person?.displayName||authority.member.displayName||authority.member.name||
      (authority.role==="student"?"Student":"Teacher"),140)||(authority.role==="student"?"Student":"Teacher");
  }
  function permissions(authority,config){
    return {
      canManage:authority.canTeach,
      canPost:authority.canTeach||(authority.role==="student"&&!config.muted&&config.participationMode==="posts_comments"),
      canComment:authority.canTeach||(authority.role==="student"&&!config.muted&&
        ["comments_only","posts_comments"].includes(config.participationMode))
    };
  }

  const authority=await access(),action=input.action||"list";

  // Versioned, opt-in pagination. Never use cursor content as authority.
  // Exact timestamp nanoseconds and document ID provide a deterministic tie-break.
  function readCursor(raw,postId=""){
    if(raw===undefined||raw===null)return null;
    if(typeof raw!=="object"||raw.version!==1||raw.schoolId!==ctx.schoolId||raw.offeringId!==offeringId||
       (raw.postId||"")!==postId||!Number.isInteger(raw.seconds)||raw.seconds<0||raw.seconds>253402300799||
       !Number.isInteger(raw.nanoseconds)||raw.nanoseconds<0||raw.nanoseconds>999999999||
       (!postId&&typeof raw.pinned!=="boolean"))
      deny("invalid-argument","Invalid classroom page cursor. Refresh the stream.");
    const id=checkId(raw.id,"Classroom page cursor ID",128);
    const time=new Timestamp(raw.seconds,raw.nanoseconds);
    return postId?[time,id]:[raw.pinned,time,id];
  }
  function nextCursor(doc,postId=""){
    if(!doc)return null;
    const row=doc.data(),time=row.createdAt;
    if(!time||!Number.isInteger(time.seconds)||!Number.isInteger(time.nanoseconds))
      deny("failed-precondition","Classroom entry has no valid creation timestamp.");
    return {version:1,schoolId:ctx.schoolId,offeringId,postId,id:doc.id,
      seconds:time.seconds,nanoseconds:time.nanoseconds,...(postId?{}:{pinned:row.pinned===true})};
  }
  function activeQuery(collection){
    return collection.where("schoolId","==",ctx.schoolId).where("offeringId","==",offeringId).where("status","==","active");
  }
  function commentView(doc){
    const item=doc.data();
    return {commentId:doc.id,body:item.body||"",authorName:item.authorName||"Class member",
      authorRole:item.authorRole||"student",authorUid:item.authorUid||"",
      createdAt:millis(item.createdAt),updatedAt:millis(item.updatedAt),revision:Number(item.revision||1),
      canDelete:authority.canTeach||item.authorUid===ctx.uid};
  }
  async function commentPage(postId,cursor,limit=20){
    let query=activeQuery(comments).where("postId","==",postId)
      .orderBy("createdAt","desc").orderBy(FieldPath.documentId(),"desc");
    const values=readCursor(cursor,postId);
    if(values)query=query.startAfter(...values);
    const snap=await query.limit(limit+1).get(),docs=snap.docs.slice(0,limit);
    return {comments:docs.map(commentView).reverse(),
      nextCommentCursor:snap.docs.length>limit?nextCursor(docs.at(-1),postId):null};
  }
  async function postPage(cursor){
    let query=activeQuery(posts).orderBy("pinned","desc").orderBy("createdAt","desc").orderBy(FieldPath.documentId(),"desc");
    const values=readCursor(cursor);
    if(values)query=query.startAfter(...values);
    const snap=await query.limit(21).get(),docs=snap.docs.slice(0,20);
    return {docs,nextPostCursor:snap.docs.length>20?nextCursor(docs.at(-1)):null};
  }
  if(action==="list_comments"){
    const postId=checkId(input.postId,"Classroom post ID",128),post=await posts.doc(postId).get();
    if(!post.exists||post.data().schoolId!==ctx.schoolId||post.data().offeringId!==offeringId||post.data().status!=="active")
      deny("not-found","Classroom post not found.");
    const config=await settings(authority),perm=permissions(authority,config);
    return {offeringId,postId,...await commentPage(postId,input.commentCursor),canComment:perm.canComment};
  }

  if(action==="list"){
    const config=await settings(authority),perm=permissions(authority,config);
    if(input.pageVersion!==undefined&&input.pageVersion!==1)deny("invalid-argument","Unsupported classroom pagination version.");
    const paged=input.pageVersion===1;
    const [postSnap,commentSnap,grantSnap,muteSnap,scheduleDoc]=await Promise.all([
      paged?postPage(input.postCursor):posts.where("offeringId","==",offeringId).limit(101).get(),
      paged?Promise.resolve(null):comments.where("offeringId","==",offeringId).limit(301).get(),
      db.collection(prefix+"staff_assignments").where("offeringId","==",offeringId).limit(31).get(),
      authority.canTeach?db.collection(prefix+"classroom_mutes").where("offeringId","==",offeringId).limit(101).get():Promise.resolve(null),
      db.doc(prefix+"class_schedules/"+offeringId).get()
    ]);
    if(!paged&&postSnap.size===101)deny("resource-exhausted","This classroom stream requires pagination.");
    if(!paged&&commentSnap.size===301)deny("resource-exhausted","Classroom comments require pagination.");
    if(muteSnap?.size===101)deny("resource-exhausted","Classroom mute records require pagination.");
    const activeComments=(commentSnap?.docs||[]).map(doc=>({id:doc.id,...doc.data()}))
      .filter(item=>item.schoolId===ctx.schoolId&&item.status==="active");
    const commentsByPost=new Map();
    for(const item of activeComments){
      const list=commentsByPost.get(item.postId)||[];
      list.push({
        commentId:item.id,body:item.body||"",authorName:item.authorName||"Class member",
        authorRole:item.authorRole||"student",authorUid:item.authorUid||"",
        createdAt:millis(item.createdAt),updatedAt:millis(item.updatedAt),
        revision:Number(item.revision||1),
        canDelete:authority.canTeach||item.authorUid===ctx.uid
      });commentsByPost.set(item.postId,list);
    }
    for(const list of commentsByPost.values())list.sort((a,b)=>(a.createdAt||0)-(b.createdAt||0));
    const commentPages=paged?new Map(await Promise.all(postSnap.docs.map(async doc=>[doc.id,await commentPage(doc.id,null,10)]))):null;
    const items=postSnap.docs.map(doc=>({id:doc.id,...doc.data()}))
      .filter(item=>item.schoolId===ctx.schoolId&&item.status==="active")
      .sort((a,b)=>paged?0:(millis(b.createdAt)||0)-(millis(a.createdAt)||0))
      .map(item=>({
        postId:item.id,kind:item.kind||"announcement",title:item.title||"",
        body:item.body||"",linkUrl:item.linkUrl||"",pinned:item.pinned===true,
        topicLabel:item.kind==="material"&&item.authorRole==="teacher"?clean(item.topicLabel,100):"",
        relatedTaskId:item.kind==="material"&&item.authorRole==="teacher"&&typeof item.relatedTaskId==="string"?item.relatedTaskId:"",
        curriculumUnit:item.kind==="material"&&item.authorRole==="teacher"&&item.curriculumUnit?{mapId:item.curriculumUnit.mapId,version:item.curriculumUnit.version,unitId:item.curriculumUnit.unitId,week:item.curriculumUnit.week,unitTitle:item.curriculumUnit.unitTitle}:null,
        authorName:item.authorName||"Teacher",authorRole:item.authorRole||"teacher",
        authorUid:item.authorUid||"",createdAt:millis(item.createdAt),updatedAt:millis(item.updatedAt),
        revision:Number(item.revision||1),comments:commentPages?.get(item.id)?.comments||commentsByPost.get(item.id)||[],
        ...(paged?{nextCommentCursor:commentPages.get(item.id)?.nextCommentCursor||null}:{}),
        canEdit:item.authorUid===ctx.uid&&(item.authorRole!=="student"||perm.canPost),
        canModerate:authority.canTeach||item.authorUid===ctx.uid
      }));
    const activeTeachers=grantSnap.docs.filter(doc=>doc.data().schoolId===ctx.schoolId&&doc.data().status==="active"),
      teacherUids=activeTeachers.map(doc=>doc.data().teacherUid),
      team=teachingTeam(authority.offering,teacherUids);
    const members=await Promise.all(activeTeachers.map(doc=>db.doc(prefix+"memberships/"+doc.data().teacherUid).get()));
    const teachers=members.map((member,index)=>{
      const grant=activeTeachers[index].data(),data=member.exists?member.data():null;
      return {uid:grant.teacherUid,name:data&&data.schoolId===ctx.schoolId?
        clean(data.displayName||data.name||"Teacher",140):"Teacher",
        role:grant.teacherUid===team.primaryTeacherUid?"primary":"co_teacher",
        current:grant.teacherUid===ctx.uid};
    }).sort((a,b)=>a.role===b.role?a.name.localeCompare(b.name,undefined,{sensitivity:"base"}):a.role==="primary"?-1:1);
    const mutedPersonIds=authority.canTeach&&muteSnap?muteSnap.docs.filter(doc=>{
      const row=doc.data();return row.schoolId===ctx.schoolId&&row.offeringId===offeringId&&row.status==="active";
    }).map(doc=>doc.data().personId).filter(Boolean):[];
    return {
      offeringId,materialTopicsVersion:1,materialAssessmentLinksVersion:1,materialCurriculumVersion:1,teachers,primaryTeacherUid:team.primaryTeacherUid,
      primarySource:team.primarySource,primaryNeedsReview:team.primaryNeedsReview,posts:items,...perm,
      ...(paged?{pageVersion:1,nextPostCursor:postSnap.nextPostCursor}:{}),
      viewer:{role:authority.role,personId:authority.personId||null,muted:config.muted},
      settings:{participationMode:config.participationMode,revision:config.revision},
      schedule:scheduleDoc.exists&&scheduleDoc.data().schoolId===ctx.schoolId&&scheduleDoc.data().status!=="archived"?{
        meetings:Array.isArray(scheduleDoc.data().meetings)?scheduleDoc.data().meetings:[],
        revision:Number(scheduleDoc.data().revision)||1
      }:{meetings:[],revision:0},
      mutedPersonIds
    };
  }

  if(action==="update_settings"){
    if(!authority.canTeach)deny("permission-denied","Only an assigned teacher or school administrator can change classroom participation.");
    const participationMode=String(input.participationMode||"");
    if(!PARTICIPATION.has(participationMode))deny("invalid-argument","Choose a supported classroom participation mode.");
    const expectedRevision=Number(input.expectedRevision);
    if(!Number.isInteger(expectedRevision)||expectedRevision<0)
      deny("invalid-argument","Refresh the classroom before changing participation settings.");
    const auditRef=db.collection(prefix+"classroom_audit").doc();
    let revision;
    await db.runTransaction(async tx=>{
      const current=await tx.get(settingsRef),data=current.exists?current.data():{},actual=Number(data.revision||0);
      if(actual!==expectedRevision)deny("failed-precondition","Classroom participation changed since you loaded it. Refresh and review the current setting.");
      revision=actual+1;
      const now=FieldValue.serverTimestamp(),payload={
        schoolId:ctx.schoolId,offeringId,participationMode,revision,
        updatedByUid:ctx.uid,updatedAt:now
      };
      if(current.exists)tx.update(settingsRef,payload);else tx.create(settingsRef,{...payload,createdByUid:ctx.uid,createdAt:now});
      tx.create(auditRef,{schoolId:ctx.schoolId,offeringId,actorUid:ctx.uid,
        action:"classroom_participation_updated",participationMode,revision,createdAt:now});
    });
    return {offeringId,participationMode,revision};
  }

  if(["mute_student","unmute_student"].includes(action)){
    if(!authority.canTeach)deny("permission-denied","Only an assigned teacher or school administrator can moderate classroom participation.");
    const personId=checkId(input.personId,"Student person ID",128),reason=clean(input.reason,500);
    if(reason.length<12)deny("invalid-argument","Explain the classroom moderation change in at least 12 characters.");
    const enrollmentRef=db.doc(prefix+"enrollments/"+rowKey(personId,offeringId)),
      personRef=db.doc(prefix+"people/"+personId),
      muteRef=db.doc(prefix+"classroom_mutes/"+rowKey(offeringId,personId)),
      auditRef=db.collection(prefix+"classroom_audit").doc(),
      muting=action==="mute_student";
    await db.runTransaction(async tx=>{
      const [enrollment,person,mute]=await Promise.all([tx.get(enrollmentRef),tx.get(personRef),tx.get(muteRef)]);
      if(!enrollment.exists||enrollment.data().schoolId!==ctx.schoolId||enrollment.data().offeringId!==offeringId||
        enrollment.data().personId!==personId||enrollment.data().status!=="active"||
        !person.exists||person.data().schoolId!==ctx.schoolId||person.data().kind!=="student"||person.data().status!=="active")
        deny("failed-precondition","Only an actively enrolled student can be moderated in this classroom.");
      const now=FieldValue.serverTimestamp(),prior=mute.exists?mute.data():null;
      if(muting){
        if(prior?.status==="active")return;
        const payload={schoolId:ctx.schoolId,offeringId,personId,status:"active",reason,
          revision:Number(prior?.revision||0)+1,updatedByUid:ctx.uid,updatedAt:now};
        if(mute.exists)tx.update(muteRef,{...payload,mutedByUid:ctx.uid,mutedAt:now});
        else tx.create(muteRef,{...payload,mutedByUid:ctx.uid,mutedAt:now,createdAt:now});
      }else{
        if(!mute.exists||prior?.status!=="active")deny("failed-precondition","This student is not currently muted.");
        tx.update(muteRef,{status:"ended",unmutedByUid:ctx.uid,unmutedAt:now,unmuteReason:reason,
          revision:Number(prior.revision||1)+1,updatedByUid:ctx.uid,updatedAt:now});
      }
      tx.create(auditRef,{schoolId:ctx.schoolId,offeringId,personId,actorUid:ctx.uid,
        action:muting?"classroom_student_muted":"classroom_student_unmuted",reason,createdAt:now});
    });
    return {offeringId,personId,muted:muting};
  }

  const config=await settings(authority),perm=permissions(authority,config);

  if(action==="create"){
    if(!perm.canPost)deny("permission-denied",config.muted?
      "Your classroom participation is muted. You can still read class activity.":
      "Students cannot create classroom posts in this class.");
    const student=authority.role==="student";
    const kind=student?"post":(["announcement","post","material"].includes(input.kind)?input.kind:"announcement");
    const title=clean(input.title,160),body=clean(input.body,6000),linkUrl=student?"":safeUrl(input.linkUrl);
    const topicLabel=materialTopicLabel(kind,student?"student":"teacher",input.topicLabel);
    const relatedTaskId=materialAssessmentId(kind,student?"student":"teacher",input.relatedTaskId);
    await validateMaterialAssessment(relatedTaskId);
    if(!body&&!title)deny("invalid-argument","Write a classroom post before publishing.");
    const postRef=posts.doc(),now=FieldValue.serverTimestamp(),name=authorName(authority);
    const record=classroomPostRecord({schoolId:ctx.schoolId,offeringId,uid:ctx.uid,personId:authority.personId,
      authorName:name,role:student?"student":"teacher",kind,title,body,linkUrl,pinned:student?false:input.pinned===true,now,topicLabel,relatedTaskId});
    let curriculumUnit=null;
    if(!student&&kind==="material"&&input.curriculumUnit!=null){
      await db.runTransaction(async tx=>{
        curriculumUnit=await validateMaterialCurriculum(input.curriculumUnit,tx);
        tx.create(postRef,{...record,curriculumUnit});
      });
    }else await postRef.create(record);
    if(student){
      await notifyUids(await teacherRecipients(),{
        id:"classroom_student_post_"+postRef.id,title:"New student classroom post",
        body:name+": "+(title||body).slice(0,220),type:"classroom",sourceId:postRef.id,
        target:"teacher-classroom.html?offeringId="+encodeURIComponent(offeringId)+"#class-stream"
      });
    }else{
      await notifyUids(await studentRecipients(),{
        id:"classroom_post_"+postRef.id,title:title||"New classroom announcement",
        body:body.slice(0,260),type:"announcement",sourceId:postRef.id,
        target:"student-subject.html?offeringId="+encodeURIComponent(offeringId)
      });
    }
    return {postId:postRef.id,status:"active",topicLabel,relatedTaskId,curriculumUnit};
  }

  if(action==="create_comment"){
    if(!perm.canComment)deny("permission-denied",config.muted?
      "Your classroom participation is muted. You can still read class activity.":
      "Student comments are disabled in this classroom.");
    const postId=checkId(input.postId,"Classroom post ID",128),postRef=posts.doc(postId),
      post=await postRef.get();
    if(!post.exists||post.data().schoolId!==ctx.schoolId||post.data().offeringId!==offeringId||post.data().status!=="active")
      deny("not-found","The classroom post is no longer available.");
    const body=clean(input.body,2000);if(!body)deny("invalid-argument","Write a comment before posting.");
    const commentRef=comments.doc(),now=FieldValue.serverTimestamp(),name=authorName(authority),student=authority.role==="student";
    await commentRef.create({
      schoolId:ctx.schoolId,offeringId,postId,authorUid:ctx.uid,authorPersonId:authority.personId||null,
      authorName:name,authorRole:student?"student":"teacher",body,status:"active",revision:1,createdAt:now,updatedAt:now
    });
    const recipient=post.data().authorUid;
    if(student){
      const teachers=await teacherRecipients();
      await notifyUids(teachers,{
        id:"classroom_comment_teacher_"+commentRef.id,title:"New student classroom comment",
        body:name+": "+body.slice(0,220),type:"classroom",sourceId:commentRef.id,
        target:"teacher-classroom.html?offeringId="+encodeURIComponent(offeringId)+"#class-stream"
      });
      if(recipient&&recipient!==ctx.uid&&!teachers.includes(recipient)){
        await notifyUids([recipient],{
          id:"classroom_comment_author_"+commentRef.id,title:"New comment on your classroom post",
          body:name+": "+body.slice(0,220),type:"classroom",sourceId:commentRef.id,
          target:"student-subject.html?offeringId="+encodeURIComponent(offeringId)+"#class-stream"
        });
      }
    }else if(recipient&&recipient!==ctx.uid){
      await notifyUids([recipient],{
        id:"classroom_comment_"+commentRef.id,title:"New teacher classroom comment",
        body:name+": "+body.slice(0,220),type:"classroom",sourceId:commentRef.id,
        target:"student-subject.html?offeringId="+encodeURIComponent(offeringId)+"#class-stream"
      });
    }
    return {commentId:commentRef.id,status:"active"};
  }

  if(action==="archive_comment"){
    const commentId=checkId(input.commentId,"Classroom comment ID",128),ref=comments.doc(commentId),current=await ref.get();
    if(!current.exists||current.data().schoolId!==ctx.schoolId||current.data().offeringId!==offeringId||
      current.data().status!=="active")deny("not-found","Classroom comment not found.");
    if(!authority.canTeach&&current.data().authorUid!==ctx.uid)
      deny("permission-denied","Only the comment author or a classroom teacher can remove this comment.");
    await ref.update({status:"archived",archivedAt:FieldValue.serverTimestamp(),archivedByUid:ctx.uid,
      updatedAt:FieldValue.serverTimestamp(),revision:Number(current.data().revision||1)+1});
    return {commentId,status:"archived"};
  }

  const postId=checkId(input.postId,"Classroom post ID",128),ref=posts.doc(postId);
  function expectedPostRevision(){
    const expected=Number(input.expectedRevision);
    if(!Number.isInteger(expected)||expected<1)
      deny("failed-precondition","Refresh the classroom before changing this post.");
    return expected;
  }
  if(action==="update"){
    const title=clean(input.title,160),body=clean(input.body,6000);
    if(!body&&!title)deny("invalid-argument","A classroom post cannot be empty.");
    const expected=expectedPostRevision();
    const revision=await db.runTransaction(async tx=>{
      const current=await tx.get(ref);
      if(!current.exists||current.data().schoolId!==ctx.schoolId||current.data().offeringId!==offeringId||
        current.data().status!=="active")deny("not-found","Classroom post not found. Refresh the stream.");
      const data=current.data(),studentPost=data.authorRole==="student";
      if(data.authorUid!==ctx.uid)
        deny("permission-denied","Only the post author can edit this classroom post.");
      if(studentPost&&!perm.canPost)
        deny("permission-denied","Student posting is no longer enabled for this classroom.");
      const actual=Number(data.revision||1);
      if(actual!==expected)
        deny("failed-precondition","This classroom post changed in another tab. Refresh before editing it again.");
      const next=actual+1,linkUrl=studentPost?"":safeUrl(input.linkUrl);
      const topicLabel=materialTopicLabel(data.kind,studentPost?"student":"teacher",input.topicLabel,typeof data.topicLabel==="string"?data.topicLabel:"");
      const previousTaskId=typeof data.relatedTaskId==="string"?data.relatedTaskId:"";
      const relatedTaskId=materialAssessmentId(data.kind,studentPost?"student":"teacher",input.relatedTaskId,previousTaskId);
      // Preserve an existing reference during unrelated edits (including pinning).
      // Only a newly selected assessment needs to be validated again.
      if(relatedTaskId!==previousTaskId)await validateMaterialAssessment(relatedTaskId,ref=>tx.get(ref));
      let curriculumUnit=data.curriculumUnit||null;
      if(data.kind==="material"&&!studentPost&&input.curriculumUnit!==undefined){
        if(curriculumUnit){
          const requested=input.curriculumUnit;
          if(!requested||["mapId","version","unitId"].some(k=>requested[k]!==curriculumUnit[k]))deny("failed-precondition","A published curriculum link is pinned. Archive and replace the material to correct it.");
        }else if(input.curriculumUnit!=null)curriculumUnit=await validateMaterialCurriculum(input.curriculumUnit,tx);
      }
      tx.update(ref,{title,body,linkUrl,pinned:studentPost?false:input.pinned===true,
        ...(data.kind==="material"&&!studentPost?{topicLabel,relatedTaskId,...(curriculumUnit?{curriculumUnit}:{})}:{}),
        revision:next,updatedAt:FieldValue.serverTimestamp()});
      return {revision:next,topicLabel,relatedTaskId,curriculumUnit};
    });
    return {postId,...revision,status:"active"};
  }

  if(action==="archive"){
    const expected=expectedPostRevision();
    const revision=await db.runTransaction(async tx=>{
      const current=await tx.get(ref);
      if(!current.exists||current.data().schoolId!==ctx.schoolId||current.data().offeringId!==offeringId||
        current.data().status!=="active")deny("not-found","Classroom post not found. Refresh the stream.");
      const data=current.data();
      if(!authority.canTeach&&data.authorUid!==ctx.uid)
        deny("permission-denied","Only the post author or a classroom teacher can remove this post.");
      const actual=Number(data.revision||1);
      if(actual!==expected)
        deny("failed-precondition","This classroom post changed in another tab. Refresh before removing it.");
      const next=actual+1;
      tx.update(ref,{status:"archived",archivedAt:FieldValue.serverTimestamp(),archivedByUid:ctx.uid,
        updatedAt:FieldValue.serverTimestamp(),revision:next});
      return next;
    });
    return {postId,revision,status:"archived"};
  }

  deny("invalid-argument","Unknown classroom stream operation.");
 };
}
module.exports={createSchoolClassroomStreamService,readRestrictedDemoPosts,prepareRestrictedDemoPost};
