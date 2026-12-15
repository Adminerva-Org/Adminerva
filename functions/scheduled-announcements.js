"use strict";
const {FieldValue}=require("firebase-admin/firestore");
const {activeRoles}=require("./tenant-access.js");
// A scheduled publication is an approved immutable notice, not a future permission grant.
async function activateScheduledNotice({db,ref,now=Date.now(),stamp=()=>FieldValue.serverTimestamp()}){
  return db.runTransaction(async tx=>{
    const snap=await tx.get(ref),row=snap.data();
    if(!row||row.status!=="scheduled"||!Number.isSafeInteger(row.scheduledAt)||row.scheduledAt>now)return "skipped";
    const parts=ref.path.split("/"),school=parts.length===4&&parts[0]==="schools"&&parts[2]==="school_announcements"&&row.schoolId===parts[1]&&row.scope==="school";
    const platform=parts.length===4&&parts[0]==="platform_announcements"&&parts[1]==="broadcasts"&&parts[2]==="school_announcements"&&row.scope==="platform"&&row.schoolId===null;
    let allowed=false;
    if(typeof row.scheduledBy==="string"&&row.scheduledBy&&!row.scheduledBy.includes("/")){
      if(school){
        const [institution,member,grant]=await Promise.all([tx.get(db.doc("platform_schools/"+row.schoolId)),tx.get(db.doc("schools/"+row.schoolId+"/memberships/"+row.scheduledBy)),tx.get(db.doc("platform_admins/"+row.scheduledBy))]);
        const m=member.data(),g=grant.data();
        allowed=["active","pilot"].includes(institution.data()?.state)&&m?.schoolId===row.schoolId&&activeRoles(m).includes("school_admin")&&!(g?.status==="active"&&g?.role==="platform_admin");
      }else if(platform){
        const g=(await tx.get(db.doc("platform_admins/"+row.scheduledBy))).data();
        allowed=g?.status==="active"&&g?.role==="platform_admin";
      }
    }
    let eventInvalid=row.mediaAssetId!=null;
    if(row.publicEvent!=null||row.publicDisplayTargets!=null){
      try{
        const display=school&&Array.isArray(row.audiences)&&row.audiences.length===1&&row.audiences[0]==="public_display";
        const policy=require("./school-announcements.js");
        policy.publicEvent(row.publicEvent,display,row.expiresAt,row.scheduledAt);
        policy.publicDisplayTargets(row.publicDisplayTargets,display);
      }
      catch{eventInvalid=true;}
    }
    const reason=!allowed?"Publisher authority or school access changed":eventInvalid?"Public display settings require review":row.expiresAt!=null&&row.expiresAt<=now?"Announcement deadline elapsed before publication":null;
    const status=reason?"blocked":"published",revision=row.revision+1;
    const next={...row,status,revision,updatedAt:stamp(),updatedBy:row.scheduledBy,blockedReason:reason};
    if(!reason){next.publishedAt=stamp();next.publishedBy=row.scheduledBy;}
    tx.create(ref.collection("revisions").doc(String(revision)),{schoolId:row.schoolId,scope:row.scope,title:row.title,body:row.body,audiences:row.audiences,status,revision,
      priority:row.priority,pinned:row.pinned,notify:row.notify,expiresAt:row.expiresAt,tickerUntil:row.tickerUntil,scheduledAt:row.scheduledAt,publicEvent:row.publicEvent??null,publicDisplayTargets:row.publicDisplayTargets??null,
      ...(row.mediaAssetId!==undefined?{mediaAssetId:row.mediaAssetId}:{}),actorUid:row.scheduledBy,action:reason?"scheduled_publication_blocked":"scheduled_publication",blockedReason:reason,recordedAt:stamp()});
    tx.set(ref,next);return status;
  });
}
async function runScheduledAnnouncements({db,now=Date.now()}){
  const due=await db.collectionGroup("school_announcements").where("status","==","scheduled").where("scheduledAt","<=",now).orderBy("scheduledAt","asc").limit(50).get();
  const summary={scanned:due.size,published:0,blocked:0,skipped:0,failed:0};
  // Individual failures do not prevent other due notices from being considered.
  for(const doc of due.docs){try{const status=await activateScheduledNotice({db,ref:doc.ref,now});summary[status]++;}catch{summary.failed++;}}
  if(summary.failed)throw Error("Scheduled announcements: "+summary.failed+" activation(s) failed; retry on next run.");
  return summary;
}
module.exports={activateScheduledNotice,runScheduledAnnouncements};
