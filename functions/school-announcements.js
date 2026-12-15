"use strict";
const {FieldValue}=require("firebase-admin/firestore");
const {getSchoolContext,activeRoles,TenantAccessError,verifiedUid,platformAuthority}=require("./tenant-access.js");
const {audienceRoles,authorizedDisplayDepartments}=require("./staff-appointments.js");
const {mediaPublicationEnabled,reviewedMediaCatalog,reviewedMediaAsset}=require("./school-display-media.js");
// Independent gate; classroom media publication alone cannot authorize Info TV.
const infoMediaPublicationEnabled=(env=process.env)=>mediaPublicationEnabled(env)&&env.ADMINERVA_TV_INFO_MEDIA_PUBLICATION_ENABLED==="true";
const PROPOSAL_ACTIONS=new Set(["proposal_list","proposal_submit","proposal_withdraw","proposal_approve","proposal_reject"]);
const AUTHOR_ACTIONS=new Set(["proposal_list","proposal_submit","proposal_withdraw"]);
const AUDIENCES=new Set(["all","student","teacher","faculty","non_teaching","middle_management","registrar","school_admin","public_display"]);
const PAGE_SIZE=25;
const PRIORITIES=["urgent","important","normal"];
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
function normalizeAudiences(input){
  const selection=input.audiences===undefined?[input.audience]:input.audiences;
  if(!Array.isArray(selection)||!selection.length||selection.length>AUDIENCES.size||selection.some(value=>!AUDIENCES.has(value)))
    fail("invalid-argument","Choose a supported audience.");
  const values=[...new Set(selection)].sort();
  if(values.includes("public_display")&&values.length!==1)fail("invalid-argument","Public Displays must be selected separately from internal audiences.");
  return values.includes("all")?["all"]:values;
}
const PUBLIC_DISPLAY_TYPES=new Set(["classroom","lobby","faculty","registrar","finance","canteen","library","school_store","school_admin"]);
function publicDisplayTargets(value,display){
  if(value==null)return null; // Legacy public notice: all public information displays.
  if(!display||!Array.isArray(value)||value.length<1||value.length>PUBLIC_DISPLAY_TYPES.size||
     value.some(type=>type!=="all"&&!PUBLIC_DISPLAY_TYPES.has(type))||
     (value.includes("all")&&value.length!==1)||new Set(value).size!==value.length)
    fail("invalid-argument","Choose all public displays or one or more supported public information departments.");
  return [...value].sort();
}
function publicEvent(value,display,expiresAt,scheduledAt){
  if(value==null)return null;
  if(!display||typeof value!=="object"||Array.isArray(value)||Object.keys(value).sort().join(",")!=="endsAt,startsAt")
    fail("invalid-argument","Event dates are available only for approved Public Displays.");
  const startsAt=deadline(value.startsAt,"event start"),endsAt=deadline(value.endsAt,"event end");
  if(startsAt===null||endsAt===null||startsAt>=endsAt||endsAt-startsAt>31*86400000||expiresAt===null||expiresAt>endsAt||(scheduledAt!==null&&scheduledAt>=endsAt))
    fail("invalid-argument","Choose an event start and end (maximum 31 days), with a display deadline no later than the event end.");
  return {startsAt,endsAt};
}
function content(input){
  const audiences=normalizeAudiences(input),priority=input.priority??"normal",pinned=input.pinned??false,notify=input.notify??false;
  if(!PRIORITIES.includes(priority)||typeof pinned!=="boolean"||typeof notify!=="boolean")fail("invalid-argument","Choose a valid priority and display setting.");
  const expiresAt=deadline(input.expiresAt,"announcement deadline"),tickerUntil=deadline(input.tickerUntil,"ticker end"),scheduledAt=deadline(input.scheduledAt,"publication time");
  if(scheduledAt!==null&&((expiresAt!==null&&expiresAt<=scheduledAt)||(tickerUntil!==null&&tickerUntil<=scheduledAt)))fail("invalid-argument","Deadline and ticker end must follow scheduled publication.");
  if(expiresAt!==null&&tickerUntil!==null&&tickerUntil>expiresAt)fail("invalid-argument","Ticker end cannot be after the announcement deadline.");
  const display=audiences[0]==="public_display";
  if(display&&(expiresAt===null||notify||tickerUntil!==null||pinned))fail("invalid-argument","Public Displays require an announcement deadline and cannot use internal notification, ticker or pin settings.");
  return {title:text(input.title,display?100:160,"Title"),body:text(input.body,display?300:6000,"Message"),audiences,expiresAt,tickerUntil,priority,pinned,notify,scheduledAt,publicEvent:publicEvent(input.publicEvent,display,expiresAt,scheduledAt),publicDisplayTargets:publicDisplayTargets(input.publicDisplayTargets,display)};
}
function proposalFields(input,departments,now){
  const fields=content({...input,audiences:["public_display"],pinned:false,notify:false,tickerUntil:null,scheduledAt:null,priority:"normal",publicEvent:null});
  if(!fields.publicDisplayTargets?.length||fields.publicDisplayTargets.some(type=>!departments.includes(type)))fail("permission-denied","Choose only your assigned display departments.");
  validatePublication(fields,now);
  return fields;
}
function proposalOwned(row,uid,departments){
  return row?.proposalAuthorUid===uid&&rowAudiences(row).join(",")==="public_display"&&Array.isArray(row.publicDisplayTargets)&&row.publicDisplayTargets.length>0&&row.publicDisplayTargets.every(type=>departments.includes(type));
}
function rowAudiences(row){return Array.isArray(row?.audiences)?row.audiences:[row?.audience].filter(value=>AUDIENCES.has(value));}
function audienceMatches(row,roles){return row?.status==="published"&&rowAudiences(row).some(value=>value!=="public_display"&&(value==="all"||roles.includes(value)));}
function canRead(row,roles,now=Date.now()){return audienceMatches(row,roles)&&(row.expiresAt==null||row.expiresAt>now);}
function validatePublication(fields,now){
  if(fields.scheduledAt!==null&&fields.scheduledAt<=now)fail("invalid-argument","Choose a future publication time or publish now.");
  if(fields.expiresAt!==null&&fields.expiresAt<=now)fail("invalid-argument","Announcement deadline must be in the future.");
  if(fields.tickerUntil!==null&&fields.tickerUntil<=now)fail("invalid-argument","Ticker end must be in the future.");
}
function project(doc,manage=false){
  const row=doc.data();
  return {announcementId:doc.id,title:row.title,body:row.body,audiences:rowAudiences(row),status:row.status,priority:row.priority||"normal",pinned:row.pinned===true,notify:row.notify===true,
    publishedAt:row.publishedAt?.toMillis?.()??null,expiresAt:row.expiresAt??null,tickerUntil:row.tickerUntil??null,
    ...(manage?{...(row.mediaAssetId!=null?{mediaAssetId:row.mediaAssetId}:{}),publicEvent:row.publicEvent??null,publicDisplayTargets:row.publicDisplayTargets??null,scheduledAt:row.scheduledAt??null,blockedReason:row.blockedReason??null,revision:row.revision,updatedAt:row.updatedAt?.toMillis?.()??null,...(row.proposalAuthorUid?{departmentProposal:true,reviewReason:row.reviewReason??null,reviewOutcome:row.reviewOutcome??null}:{})}: {})};
}
function createSchoolAnnouncementsService({db,stamp=()=>FieldValue.serverTimestamp(),now=Date.now,scope="school",infoMediaEnabled=()=>infoMediaPublicationEnabled()}){
  return async request=>{
    const input=request.data||{},action=input.action||"list";
    if(!["list","get","ticker","notifications","manage","create","update","publish","archive","set_pin","return_to_draft"].includes(action)&&!PROPOSAL_ACTIONS.has(action))fail("invalid-argument","Unknown announcement action.");
    const platform=scope==="platform";
    if(platform&&PROPOSAL_ACTIONS.has(action))fail("permission-denied","Department proposals require school membership.");
    if(platform&&(input.schoolId!=null||input.platformMode!=null))fail("invalid-argument","Platform announcements do not use a school or assistance context.");
    const ctx=platform?{uid:verifiedUid(request),schoolId:null}:await getSchoolContext({db,request,schoolId:input.schoolId});
    if(ctx.platformOverride)fail("permission-denied","School communications require an actual school membership, not a platform role preview or assistance session.");
    const root=platform?"platform_announcements/broadcasts/":"schools/"+ctx.schoolId+"/",collection=db.collection(root+"school_announcements");
    const adminAction=!["list","get","ticker","notifications"].includes(action);
    // Platform-wide readers are verified signed-in accounts, not anonymous website visitors.
    // Management requires the canonical explicit platform grant, including a transactional revocation check.
    if(platform&&adminAction){
      const authority=await platformAuthority({db,request});
      if(!authority.platformAdmin||authority.authoritySource!=="platform_admin_grant")
        fail("permission-denied","An active System Administrator grant is required.");
    }
    const fieldsFor=input=>{
      const fields=content(input);
      if(platform&&(fields.audiences.length!==1||fields.audiences[0]!=="all"))fail("invalid-argument","Platform broadcasts currently target all verified signed-in users.");
      return fields;
    };
    return db.runTransaction(async tx=>{
      let roles=[],canManage=false,departments=[];
      if(platform){
        const grant=(await tx.get(db.doc("platform_admins/"+ctx.uid))).data();
        canManage=grant?.status==="active"&&grant?.role==="platform_admin";
        if(adminAction&&!canManage)fail("permission-denied","An active System Administrator grant is required.");
      }else{
        const [school,member]=await Promise.all([tx.get(db.doc("platform_schools/"+ctx.schoolId)),tx.get(db.doc(root+"memberships/"+ctx.uid))]);
        const membership=member.data();roles=activeRoles(membership);
        if(!["active","pilot"].includes(school.data()?.state)||membership?.schoolId!==ctx.schoolId||!roles.length)
          fail("permission-denied","Your school access has changed.");
        canManage=roles.includes("school_admin");
        if(AUTHOR_ACTIONS.has(action)){
          if(canManage)fail("permission-denied","Use the School Administrator announcement workflow.");
          departments=await authorizedDisplayDepartments({db,tx,schoolId:ctx.schoolId,uid:ctx.uid,membership});
          if(!departments.length)fail("permission-denied","An active departmental display assignment is required.");
        }else if(adminAction&&!canManage)fail("permission-denied","Only a School Administrator can manage school announcements.");
        if(!adminAction)roles=await audienceRoles({db,tx,schoolId:ctx.schoolId,uid:ctx.uid,membership,roles});
      }
      const inScope=row=>row?.schoolId===ctx.schoolId&&(!platform||row.scope==="platform");
      const currentTime=now();
      async function mediaFields(fields,row=null){
        // Older clients may edit ordinary text notices, but cannot silently remove or republish an attachment.
        if(!Object.prototype.hasOwnProperty.call(input,"mediaAssetId")){
          if(row?.mediaAssetId!=null)fail("failed-precondition","Review or remove the existing poster before saving.");
          return fields;
        }
        const assetId=input.mediaAssetId;
        if(assetId===null)return row?.mediaAssetId!=null?{...fields,mediaAssetId:null}:fields;
        if(platform||!canManage||fields.audiences.join(",")!=="public_display"||!fields.publicDisplayTargets?.length||fields.publicDisplayTargets.includes("classroom")||fields.scheduledAt!==null)
          fail("invalid-argument","Posters require explicit information-display destinations and immediate publication.");
        if(infoMediaEnabled()!==true)fail("failed-precondition","Info TV poster publication is not enabled.");
        if(typeof assetId!=="string"||! /^[a-f0-9]{64}$/.test(assetId))fail("invalid-argument","Choose an exact reviewed poster.");
        await reviewedMediaAsset({db,tx,schoolId:ctx.schoolId,assetId});
        return {...fields,mediaAssetId:assetId};
      }
      if(action==="proposal_list"){
        let query=collection.where("proposalAuthorUid","==",ctx.uid);
        if(input.cursor){
          const cursor=await tx.get(collection.doc(id(input.cursor)));
          if(!cursor.exists||!inScope(cursor.data())||cursor.data().proposalAuthorUid!==ctx.uid)fail("failed-precondition","Refresh your proposals.");
          query=query.startAfter(cursor);
        }
        const page=await tx.get(query.limit(PAGE_SIZE+1)),docs=page.docs.slice(0,PAGE_SIZE);
        if(docs.some(doc=>!inScope(doc.data())||doc.data().proposalAuthorUid!==ctx.uid))fail("failed-precondition","Proposal scope could not be verified.");
        return {schoolId:ctx.schoolId,departments,items:docs.filter(doc=>proposalOwned(doc.data(),ctx.uid,departments)).map(doc=>project(doc,true)),nextCursor:page.docs.length>PAGE_SIZE?docs.at(-1).id:null,serverNow:currentTime};
      }
      if(action==="notifications"){
        // Live projection, never a per-recipient copy or push payload.
        const page=await tx.get(collection.where("status","==","published")
          .where("audiences","array-contains-any",["all",...roles]).where("notify","==",true)
          .orderBy("publishedAt","desc").limit(30));
        const items=page.docs.filter(doc=>inScope(doc.data())&&canRead(doc.data(),roles,currentTime))
          .map(doc=>{const row=doc.data();return {announcementId:doc.id,title:row.title,priority:row.priority||"normal",
            publishedAt:row.publishedAt?.toMillis?.()??null,expiresAt:row.expiresAt??null};});
        return {scope,schoolId:ctx.schoolId,serverNow:currentTime,items};
      }
      if(action==="ticker"){
        const items=[];
        for(const priority of PRIORITIES){
          if(items.length===12)break;
          const result=await tx.get(collection.where("status","==","published").where("audiences","array-contains-any",["all",...roles])
            .where("priority","==",priority).where("tickerUntil",">",currentTime).orderBy("tickerUntil","asc").limit(12-items.length));
          items.push(...result.docs.filter(doc=>inScope(doc.data())&&canRead(doc.data(),roles,currentTime))
            .map(doc=>({announcementId:doc.id,title:doc.data().title,priority,tickerUntil:doc.data().tickerUntil,expiresAt:doc.data().expiresAt??null})));
        }
        return {scope,schoolId:ctx.schoolId,serverNow:currentTime,items};
      }
      if(action==="list"||action==="manage"){
        const manage=action==="manage",audiences=["all",...roles];
        const filter=input.statusFilter??"all";
        if(manage&&!["all","draft","scheduled","blocked","published","archived","pending_review"].includes(filter))fail("invalid-argument","Choose a supported lifecycle filter.");
        let query=manage?(filter==="all"?collection:collection.where("status","==",filter)).orderBy("updatedAt","desc"):
          collection.where("status","==","published").where("audiences","array-contains-any",audiences).orderBy("pinned","desc").orderBy("publishedAt","desc");
        if(input.cursor){
          const cursor=await tx.get(collection.doc(id(input.cursor)));
          if(!cursor.exists||!inScope(cursor.data())||(!manage&&!audienceMatches(cursor.data(),roles))||(manage&&filter!=="all"&&cursor.data().status!==filter))
            fail("failed-precondition","The announcement list changed. Refresh from the beginning.");
          query=query.startAfter(cursor);
        }
        const page=await tx.get(query.limit(PAGE_SIZE+1));
        const docs=page.docs.slice(0,PAGE_SIZE);
        if(docs.some(doc=>!inScope(doc.data())||(!manage&&!audienceMatches(doc.data(),roles))))
          fail("failed-precondition","Announcement scope could not be verified.");
        let mediaCatalog;
        if(manage&&!platform&&canManage&&infoMediaEnabled()===true){try{mediaCatalog=await reviewedMediaCatalog({db,tx,schoolId:ctx.schoolId});}catch{/* Text notices remain available if media registry needs review. */}}
        return {items:docs.filter(doc=>manage||canRead(doc.data(),roles,currentTime)).map(doc=>project(doc,manage)),serverNow:currentTime,nextCursor:page.docs.length>PAGE_SIZE?docs.at(-1).id:null,canManage,...(mediaCatalog?{mediaCatalog}:{})};
      }
      const ref=collection.doc(id(input.announcementId)),snap=await tx.get(ref),row=snap.data();
      if(snap.exists&&!inScope(row))fail("not-found","Announcement not found.");
      if(action==="get"){
        if(!snap.exists||!canRead(row,roles,currentTime))fail("not-found","Announcement not found.");
        return {item:project(snap),serverNow:currentTime};
      }
      let next;
      if(PROPOSAL_ACTIONS.has(action)){
        const allowed=action==="proposal_submit"?["action","schoolId","announcementId","title","body","expiresAt","publicDisplayTargets"]:
          ["action","schoolId","announcementId","expectedRevision",...(action==="proposal_reject"?["reason"]:[])];
        if(Object.keys(input).some(key=>!allowed.includes(key)))fail("invalid-argument","Unsupported proposal property.");
        if(action==="proposal_submit"){
          const fields=proposalFields(input,departments,currentTime);
          if(snap.exists){
            const original=(await tx.get(ref.collection("revisions").doc("1"))).data();
            if(proposalOwned(row,ctx.uid,departments)&&original?.action==="proposal_submit"&&original.actorUid===ctx.uid&&
              ["title","body","expiresAt"].every(key=>original[key]===fields[key])&&JSON.stringify(original.publicDisplayTargets)===JSON.stringify(fields.publicDisplayTargets))
              return {announcementId:ref.id,revision:row.revision,status:row.status,replayed:true};
            fail("already-exists","This announcement identifier is already in use.");
          }
          next={scope,schoolId:ctx.schoolId,...fields,status:"pending_review",proposalAuthorUid:ctx.uid,revision:1,createdBy:ctx.uid,createdAt:stamp(),updatedBy:ctx.uid,updatedAt:stamp()};
        }else{
          if(!snap.exists||!row.proposalAuthorUid||row.status!=="pending_review")fail("failed-precondition","This proposal is not pending review.");
          if(!Number.isSafeInteger(input.expectedRevision)||input.expectedRevision!==row.revision)fail("failed-precondition","This announcement changed. Refresh before retrying.");
          if(action==="proposal_withdraw"&&!proposalOwned(row,ctx.uid,departments))fail("permission-denied","Only the assigned proposal author can withdraw it.");
          if(action==="proposal_approve"){
            const author=row.proposalAuthorUid;
            if(typeof author!=="string"||!/^[A-Za-z0-9_-]{1,128}$/.test(author))fail("failed-precondition","Proposal author needs review.");
            const member=(await tx.get(db.doc(root+"memberships/"+author))).data();
            const assigned=await authorizedDisplayDepartments({db,tx,schoolId:ctx.schoolId,uid:author,membership:member});
            if(!activeRoles(member).length||!proposalOwned(row,author,assigned))fail("failed-precondition","The author's department assignment changed. Reject this proposal.");
            if(author===ctx.uid)fail("permission-denied","A different School Administrator must review this proposal.");
            // Approve the exact submitted content, never caller-supplied replacement fields.
            const fields=proposalFields(row,assigned,currentTime);
            if(row.mediaAssetId!=null||row.pinned!==false||row.notify!==false||row.tickerUntil!==null||row.scheduledAt!==null||row.publicEvent!==null||row.priority!=="normal")fail("failed-precondition","Proposal settings need review.");
            next={...row,...fields,status:"published",publishedAt:stamp(),publishedBy:ctx.uid,reviewOutcome:"approved",reviewedBy:ctx.uid,reviewedAt:stamp()};
          }else{
            next={...row,status:"archived",archivedAt:stamp(),archivedBy:ctx.uid,reviewOutcome:action==="proposal_reject"?"rejected":"withdrawn",...(action==="proposal_reject"?{reviewReason:text(input.reason,300,"Review reason"),reviewedBy:ctx.uid,reviewedAt:stamp()}:{})};
          }
          next.revision=row.revision+1;next.updatedAt=stamp();next.updatedBy=ctx.uid;
        }
      }else if(action==="create"){
        const fields=await mediaFields(fieldsFor(input));
        if(typeof input.publish!=="boolean")fail("invalid-argument","Choose Save draft or Publish.");
        const status=input.publish?(fields.scheduledAt!==null?"scheduled":"published"):"draft";
        if(snap.exists){
          // A timed-out creation can be retried without making another bulletin.
          const original=await tx.get(ref.collection("revisions").doc("1"));
          const first=original.data();
          if(first?.actorUid===ctx.uid&&first?.status===status&&Object.keys(fields).every(key=>key==="audiences"?JSON.stringify(rowAudiences(first))===JSON.stringify(fields[key]):["publicEvent","publicDisplayTargets"].includes(key)?JSON.stringify(first[key]??null)===JSON.stringify(fields[key]):first[key]===fields[key]))
            return {announcementId:ref.id,revision:row.revision,status:row.status,replayed:true};
          fail("already-exists","This announcement identifier is already in use.");
        }
        if(input.publish)validatePublication(fields,currentTime);
        next={scope,schoolId:ctx.schoolId,...fields,status,revision:1,createdBy:ctx.uid,createdAt:stamp(),updatedAt:stamp(),updatedBy:ctx.uid};
        if(status==="published"){next.publishedAt=stamp();next.publishedBy=ctx.uid;}
        if(status==="scheduled")next.scheduledBy=ctx.uid;
      }else{
        if(!snap.exists)fail("not-found","Announcement not found.");
        if(row.status==="pending_review")fail("failed-precondition","Use the explicit proposal approval or rejection workflow.");
        if(!Number.isSafeInteger(input.expectedRevision)||input.expectedRevision!==row.revision)
          fail("failed-precondition","This announcement changed. Refresh before retrying.");
        if(action==="return_to_draft"){
          if(!["scheduled","blocked"].includes(row.status))fail("failed-precondition","Only scheduled or blocked announcements can return to draft.");
          next={...row,status:"draft",scheduledAt:null,scheduledBy:null,blockedReason:null};
        }else if(action==="set_pin"){
          if(row.status!=="published"||(row.expiresAt!=null&&row.expiresAt<=currentTime))fail("failed-precondition","Only active published notices can be pinned or unpinned.");
          if(rowAudiences(row).includes("public_display"))fail("failed-precondition","Public display notices cannot be pinned to the internal bulletin board.");
          if(typeof input.pinned!=="boolean")fail("invalid-argument","Choose a valid pin setting.");
          if(row.pinned===input.pinned)return {announcementId:ref.id,revision:row.revision,status:row.status};
          next={...row,pinned:input.pinned};
        }else if(action==="archive"){
          if(!["draft","published","scheduled","blocked"].includes(row.status))fail("failed-precondition","This announcement is already archived.");
          next={...row,status:"archived",archivedAt:stamp(),archivedBy:ctx.uid};
        }else{
          if(row.status!=="draft")fail("failed-precondition","Published and archived announcements are immutable. Create a correction instead.");
          next={...row,...await mediaFields(fieldsFor(input),row)};
          if(action==="publish"){validatePublication(next,currentTime);next.status=next.scheduledAt!==null?"scheduled":"published";if(next.status==="published"){next.publishedAt=stamp();next.publishedBy=ctx.uid;}else next.scheduledBy=ctx.uid;}
        }
        next.revision=row.revision+1;next.updatedAt=stamp();next.updatedBy=ctx.uid;
      }
      const revision={scope,schoolId:ctx.schoolId,title:next.title,body:next.body,audiences:rowAudiences(next),status:next.status,
        expiresAt:next.expiresAt??null,tickerUntil:next.tickerUntil??null,priority:next.priority||"normal",pinned:next.pinned===true,notify:next.notify===true,scheduledAt:next.scheduledAt??null,publicEvent:next.publicEvent??null,publicDisplayTargets:next.publicDisplayTargets??null,revision:next.revision,actorUid:ctx.uid,action,recordedAt:stamp(),...(next.mediaAssetId!==undefined?{mediaAssetId:next.mediaAssetId}:{}),...(next.proposalAuthorUid?{proposalAuthorUid:next.proposalAuthorUid,reviewOutcome:next.reviewOutcome??null,reviewReason:next.reviewReason??null}:{})};
      tx.create(ref.collection("revisions").doc(String(next.revision)),revision);
      if(snap.exists)tx.set(ref,next);else tx.create(ref,next);
      return {announcementId:ref.id,revision:next.revision,status:next.status};
    });
  };
}
module.exports={createSchoolAnnouncementsService,createPlatformAnnouncementsService:options=>createSchoolAnnouncementsService({...options,scope:"platform"}),canRead,content,normalizeAudiences,publicEvent,publicDisplayTargets,infoMediaPublicationEnabled};
