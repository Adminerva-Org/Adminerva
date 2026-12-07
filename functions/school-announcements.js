"use strict";
const {FieldValue}=require("firebase-admin/firestore");
const {getSchoolContext,activeRoles,TenantAccessError}=require("./tenant-access.js");
const AUDIENCES=new Set(["all","student","teacher","registrar","school_admin"]);
const PAGE_SIZE=25;
function fail(code,message){throw new TenantAccessError(code,message);}
function id(value){if(typeof value!=="string"||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value))fail("invalid-argument","Invalid announcement identifier.");return value.toLowerCase();}
function text(value,max,label){
  if(typeof value!=="string"||!value.trim()||value.trim().length>max)fail("invalid-argument",label+" must contain 1–"+max+" characters.");
  return value.trim();
}
function deadline(value,label){
  if(value===undefined||value===null)return null;
  if(!Number.isSafeInteger(value)||value<=0||value>8640000000000000)fail("invalid-argument","Invalid "+label+".");
  return value;
}
function content(input){
  if(!AUDIENCES.has(input.audience))fail("invalid-argument","Choose a supported audience.");
  const expiresAt=deadline(input.expiresAt,"announcement deadline"),tickerUntil=deadline(input.tickerUntil,"ticker end");
  if(expiresAt!==null&&tickerUntil!==null&&tickerUntil>expiresAt)fail("invalid-argument","Ticker end cannot be after the announcement deadline.");
  return {title:text(input.title,160,"Title"),body:text(input.body,6000,"Message"),audience:input.audience,expiresAt,tickerUntil};
}
function audienceMatches(row,roles){return row?.status==="published"&&(row.audience==="all"||roles.includes(row.audience));}
function canRead(row,roles,now=Date.now()){return audienceMatches(row,roles)&&(row.expiresAt==null||row.expiresAt>now);}
function validatePublication(fields,now){
  if(fields.expiresAt!==null&&fields.expiresAt<=now)fail("invalid-argument","Announcement deadline must be in the future.");
  if(fields.tickerUntil!==null&&fields.tickerUntil<=now)fail("invalid-argument","Ticker end must be in the future.");
}
function project(doc,manage=false){
  const row=doc.data();
  return {announcementId:doc.id,title:row.title,body:row.body,audience:row.audience,status:row.status,
    publishedAt:row.publishedAt?.toMillis?.()??null,expiresAt:row.expiresAt??null,tickerUntil:row.tickerUntil??null,
    ...(manage?{revision:row.revision,updatedAt:row.updatedAt?.toMillis?.()??null}: {})};
}
function createSchoolAnnouncementsService({db,stamp=()=>FieldValue.serverTimestamp(),now=Date.now}){
  return async request=>{
    const input=request.data||{},action=input.action||"list";
    if(!["list","get","ticker","manage","create","update","publish","archive"].includes(action))fail("invalid-argument","Unknown announcement action.");
    const ctx=await getSchoolContext({db,request,schoolId:input.schoolId});
    if(ctx.platformOverride)fail("permission-denied","School communications require an actual school membership, not a platform role preview or assistance session.");
    const root="schools/"+ctx.schoolId+"/",collection=db.collection(root+"school_announcements");
    const adminAction=!["list","get","ticker"].includes(action);
    return db.runTransaction(async tx=>{
      const [school,member]=await Promise.all([tx.get(db.doc("platform_schools/"+ctx.schoolId)),tx.get(db.doc(root+"memberships/"+ctx.uid))]);
      const membership=member.data(),roles=activeRoles(membership);
      if(!["active","pilot"].includes(school.data()?.state)||membership?.schoolId!==ctx.schoolId||!roles.length)
        fail("permission-denied","Your school access has changed.");
      if(adminAction&&!roles.includes("school_admin"))fail("permission-denied","Only a School Administrator can manage school announcements.");
      const currentTime=now();
      if(action==="ticker"){
        const result=await tx.get(collection.where("status","==","published").where("audience","in",["all",...roles])
          .where("tickerUntil",">",currentTime).orderBy("tickerUntil","asc").limit(12));
        const items=result.docs.filter(doc=>doc.data().schoolId===ctx.schoolId&&canRead(doc.data(),roles,currentTime))
          .map(doc=>({announcementId:doc.id,title:doc.data().title,tickerUntil:doc.data().tickerUntil,expiresAt:doc.data().expiresAt??null}));
        return {schoolId:ctx.schoolId,serverNow:currentTime,items};
      }
      if(action==="list"||action==="manage"){
        const manage=action==="manage",audiences=["all",...roles];
        let query=manage?collection.orderBy("updatedAt","desc"):
          collection.where("status","==","published").where("audience","in",audiences).orderBy("publishedAt","desc");
        if(input.cursor){
          const cursor=await tx.get(collection.doc(id(input.cursor)));
          if(!cursor.exists||cursor.data().schoolId!==ctx.schoolId||(!manage&&!audienceMatches(cursor.data(),roles)))
            fail("failed-precondition","The announcement list changed. Refresh from the beginning.");
          query=query.startAfter(cursor);
        }
        const page=await tx.get(query.limit(PAGE_SIZE+1));
        const docs=page.docs.slice(0,PAGE_SIZE);
        if(docs.some(doc=>doc.data().schoolId!==ctx.schoolId||(!manage&&!audienceMatches(doc.data(),roles))))
          fail("failed-precondition","Announcement scope could not be verified.");
        return {items:docs.filter(doc=>manage||canRead(doc.data(),roles,currentTime)).map(doc=>project(doc,manage)),serverNow:currentTime,nextCursor:page.docs.length>PAGE_SIZE?docs.at(-1).id:null,canManage:roles.includes("school_admin")};
      }
      const ref=collection.doc(id(input.announcementId)),snap=await tx.get(ref),row=snap.data();
      if(snap.exists&&row.schoolId!==ctx.schoolId)fail("not-found","Announcement not found.");
      if(action==="get"){
        if(!snap.exists||!canRead(row,roles,currentTime))fail("not-found","Announcement not found.");
        return {item:project(snap),serverNow:currentTime};
      }
      let next;
      if(action==="create"){
        const fields=content(input);
        if(typeof input.publish!=="boolean")fail("invalid-argument","Choose Save draft or Publish.");
        const status=input.publish?"published":"draft";
        if(snap.exists){
          // A timed-out creation can be retried without making another bulletin.
          const original=await tx.get(ref.collection("revisions").doc("1"));
          const first=original.data();
          if(first?.actorUid===ctx.uid&&first?.status===status&&Object.keys(fields).every(key=>first[key]===fields[key]))
            return {announcementId:ref.id,revision:row.revision,status:row.status,replayed:true};
          fail("already-exists","This announcement identifier is already in use.");
        }
        if(input.publish)validatePublication(fields,currentTime);
        next={schoolId:ctx.schoolId,...fields,status,revision:1,createdBy:ctx.uid,createdAt:stamp(),updatedAt:stamp(),updatedBy:ctx.uid};
        if(input.publish){next.publishedAt=stamp();next.publishedBy=ctx.uid;}
      }else{
        if(!snap.exists)fail("not-found","Announcement not found.");
        if(!Number.isSafeInteger(input.expectedRevision)||input.expectedRevision!==row.revision)
          fail("failed-precondition","This announcement changed. Refresh before retrying.");
        if(action==="archive"){
          if(!["draft","published"].includes(row.status))fail("failed-precondition","This announcement is already archived.");
          next={...row,status:"archived",archivedAt:stamp(),archivedBy:ctx.uid};
        }else{
          if(row.status!=="draft")fail("failed-precondition","Published and archived announcements are immutable. Create a correction instead.");
          next={...row,...content(input)};
          if(action==="publish"){validatePublication(next,currentTime);next.status="published";next.publishedAt=stamp();next.publishedBy=ctx.uid;}
        }
        next.revision=row.revision+1;next.updatedAt=stamp();next.updatedBy=ctx.uid;
      }
      const revision={schoolId:ctx.schoolId,title:next.title,body:next.body,audience:next.audience,status:next.status,
        expiresAt:next.expiresAt??null,tickerUntil:next.tickerUntil??null,revision:next.revision,actorUid:ctx.uid,action,recordedAt:stamp()};
      tx.create(ref.collection("revisions").doc(String(next.revision)),revision);
      if(snap.exists)tx.set(ref,next);else tx.create(ref,next);
      return {announcementId:ref.id,revision:next.revision,status:next.status};
    });
  };
}
module.exports={createSchoolAnnouncementsService,canRead,content};
