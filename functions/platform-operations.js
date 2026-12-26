"use strict";
/** Recovered Operations Center incident lifecycle, using the canonical diagnostic reader.
 * No telemetry emitter, academic data or additional event store. */
const {createHash}=require("node:crypto");
const {platformAuthority,checkedSchoolId,TenantAccessError,isDemoIdentityReservation}=require("./tenant-access.js");
const {SERVICE_CATALOG,SEVERITIES,INCIDENT_STATES,ACTIONS,fail,required,optional,docId,timestamp,enumValue,incidentOwner,parseResolutionReview,recordedResolutionReview,recordedHandover,recordedPrevention,incidentSummary}=require("./platform-operations-model.js");
const {deriveInsights,readJobs}=require("./platform-operations-insights.js");
const {runCompiler}=require("./studio-compiler-relay.js");
const {readMonitoring,updateMonitoring}=require("./platform-operations-monitor.js");
const {readDirectoryMetrics}=require("./platform-directory-metrics.js");
const {readPlatformAudit,readPrivilegedAccess,readSecurityEvents,inspectAccount,readContinuityReview,readMonitoringHistory,previewMonitoringRollback,readIntegrationReview,readCapacityReview,readBudgetReview,readInstitutionResources,readResourceTrends,readDeploymentReadiness,readInstitutionOversight,readDirectoryGovernance,readPolicyGovernance,readComplianceReadiness,readJobExecutionReview,readRolloutGovernance,readSupportEscalation}=require("./platform-governance-read.js");
const INCIDENTS="platform_operations_incidents";
// Ordinary access is still audited by action, actor, scope and time. A typed note is reserved for consequential changes.
const ROUTINE_PURPOSE="Routine platform operations review";
const clean=(v,max=120)=>typeof v==="string"?v.trim().slice(0,max):"";
function createPlatformOperationsService({db,auth,diagnostics,FieldValue,fetcher=fetch,now=Date.now,cloudMetrics=async()=>({state:"not_configured",metrics:[]}),billingMetrics=async()=>({state:"not_configured",series:[]})}){
 const configuration=reader=>{try{const value=reader.configuration?.();return ["disabled","incomplete","configured"].includes(value)?value:"unknown";}catch{return "unknown";}};
 const audit=({action,uid,schoolId="",resourceId="",reason=""})=>({action,actorUid:uid,schoolId,resourceId,reason,createdAt:FieldValue.serverTimestamp()});
 const assertRevision=(expected,actual)=>{if(!Number.isInteger(expected)||expected!==actual)fail("failed-precondition","Incident changed; refresh before saving.");};
 async function assertSchool(id){const doc=await db.doc("platform_schools/"+checkedSchoolId(id)).get();if(!doc.exists)fail("not-found","School is not registered.");return doc;}
 async function overview(request,input,uid){
   const purpose=ROUTINE_PURPOSE;
   const windowHours=input.windowHours??24;
   if(![24,168,720,1440].includes(windowHours))fail("invalid-argument","Choose a supported monitoring window.");
   const names=["impact","trends","incidents","health","jobs","monitoring"];
   const [diagnosticRead,...otherReads]=await Promise.allSettled([
     diagnostics.overviewSample(request,{reason:purpose,windowHours}),
     db.collection(INCIDENTS).orderBy("updatedAt","desc").limit(51).get(),
     db.doc("platform_operations/latest_probe").get(),readJobs(db,now()),readMonitoring(db)
   ]);
   const diagnosticReads=diagnosticRead.status==="fulfilled"?diagnosticRead.value:[diagnosticRead,diagnosticRead];
   const reads=[...diagnosticReads,...otherReads];
   const sources=Object.fromEntries(reads.map((read,i)=>[names[i],read.status==="fulfilled"?"available":"unavailable"]));
   const [impact,trends,incidents,health,jobs,monitoring]=reads.map(read=>read.status==="fulfilled"?read.value:null);
   return {sources,integrations:{infrastructure:configuration(cloudMetrics),billing:configuration(billingMetrics),presence:"not_implemented"},impact,trends,insights:impact&&trends?deriveInsights(impact,trends,now()):null,jobs,monitoring,incidents:incidents?incidents.docs.slice(0,50).map(incidentSummary):null,incidentsTruncated:incidents?incidents.size>50:null,health:health?.exists?health.data():null,generatedAt:now()};
 }
  async function createIncident(uid,input,request){
    const title=required(input.title,"Incident title",6,150);
    const description=required(input.description,"Incident description",12,750);
    const severity=enumValue(input.severity,SEVERITIES,"severity");
    const serviceId=optional(input.serviceId,50);
    if(serviceId&&!SERVICE_CATALOG.some(s=>s.id===serviceId))
      fail("invalid-argument","Select a registered service.");
    const schoolId=input.schoolId?checkedSchoolId(input.schoolId):"";
    if(schoolId)await assertSchool(schoolId);
    let evidence=null;
    if(input.fingerprint){
      if(typeof input.fingerprint!=="string"||!/^[a-f0-9]{20}$/.test(input.fingerprint))fail("invalid-argument","Invalid diagnostic signature.");
      const sample=await diagnostics.service({...request,data:{action:"global_impact",reason:"Incident evidence verification",windowHours:input.windowHours??24}});
      const cluster=sample.clusters.find(item=>item.key===input.fingerprint);
      if(!cluster)fail("failed-precondition","Pattern is no longer in the bounded sample. Refresh before creating an incident.");
      evidence={fingerprint:cluster.key,module:cluster.module,action:cluster.action,errorCode:cluster.errorCode,severity:cluster.severity,observedAccounts:cluster.observedAccounts,observedEvents:cluster.observedEvents,firstAt:cluster.firstAt,lastAt:cluster.lastAt,windowHours:sample.windowHours,truncated:sample.truncated,eventsSampled:sample.eventsSampled};
    }
    const ref=evidence?db.doc(INCIDENTS+"/pattern_"+evidence.fingerprint):db.collection(INCIDENTS).doc(),at=now();
    const row={title,description,severity,serviceId,schoolId,source:"manual",
      status:"open",revision:1,createdAt:at,cycleOpenedAt:at,updatedAt:at,createdByUid:uid,...(evidence?{diagnosticEvidence:evidence}:{})};
    await db.runTransaction(async tx=>{
      const previous=await tx.get(ref);
      if(previous.exists)fail("failed-precondition","An incident for this diagnostic signature already exists; open or reopen that incident.");
      tx.create(ref,row);
      tx.create(db.collection(INCIDENTS+"/"+ref.id+"/history").doc(),{
        transition:"created",from:"",to:"open",note:"Manual incident recorded.",at,actorUid:uid
      });
      tx.create(db.collection("platform_operations_audit").doc(),audit({
        action:"incident_created",uid,schoolId,resourceId:ref.id,reason:"Manual incident entry"
      }));
    });
    return {incident:incidentSummary({id:ref.id,data:()=>row})};
  }
  async function changeIncident(uid,input){
    const id=docId(input.incidentId),transition=String(input.transition||"");
    if(!Object.hasOwn(ACTIONS,transition))fail("invalid-argument","Unknown incident transition.");
    const ref=db.doc(INCIDENTS+"/"+id),at=now(),note=["acknowledge","investigate"].includes(transition)?(transition==="acknowledge"?"Incident acknowledged":"Investigation started"):required(input.note,"Resolution or reopening note",12,500);
    if(input.resolutionReview!==undefined&&transition!=="resolve")fail("invalid-argument","Resolution evidence belongs to the resolution transition.");
    const review=input.resolutionReview===undefined?null:parseResolutionReview(input.resolutionReview);
    let changed;
    await db.runTransaction(async tx=>{
      const record=await tx.get(ref);
      if(!record.exists)fail("not-found","The incident no longer exists.");
      const before=record.data(),to=ACTIONS[transition];
      if(!INCIDENT_STATES.has(before.status))fail("failed-precondition","Incident state requires administrator review.");
      assertRevision(input.revision,before.revision||1);
      const allowed={open:["acknowledge","investigate","resolve"],acknowledged:["investigate","resolve"],investigating:["resolve"],resolved:["reopen"]};
      if(!allowed[before.status].includes(transition))
        fail("failed-precondition","This transition is not valid for the current incident status.");
      const patch={status:to,revision:(before.revision||1)+1,updatedAt:at,
        ...(to==="acknowledged"?{acknowledgedAt:at}:{}),
        ...(to==="resolved"?{resolvedAt:at,assignedUid:null,handoverReview:null,resolutionReview:review?{...review,at,revision:(before.revision||1)+1}:null}:{}),
        ...(to==="open"?{resolvedAt:null,acknowledgedAt:null,assignedUid:null,cycleOpenedAt:at,handoverReview:null,resolutionReview:null}:{}),
        lastNote:note};
      tx.update(ref,patch);
      tx.create(db.collection(INCIDENTS+"/"+id+"/history").doc(),{
        transition,from:before.status,to,note,at,actorUid:uid,
        ...(["resolved","open"].includes(to)?{assignmentFrom:incidentOwner(before.assignedUid).uid,assignmentTo:null}:{}),
        ...(to==="resolved"&&review?{resolutionReview:patch.resolutionReview}:{})
      });
      tx.create(db.collection("platform_operations_audit").doc(),audit({
        action:"incident_"+transition,uid,schoolId:before.schoolId||"",resourceId:id,reason:note
      }));
      changed={id,...before,...patch};
    });
    return {incident:incidentSummary({id,data:()=>changed})};
  }
  async function changeIncidentOwnership(uid,input){
    if(input.schoolId||input.platformViewSchool||input.platformAssistMode||input.platformTestMode||input.assignedUid!==undefined)fail("invalid-argument","Use the platform incident workspace and self-claim or release only.");
    const id=docId(input.incidentId),action=input.ownershipAction;
    if(!["claim","release"].includes(action)||incidentOwner(uid).state!=="assigned")fail("invalid-argument","Choose a valid ownership action.");
    const note=required(input.reason,"Ownership reason",12,300),at=now(),ref=db.doc(INCIDENTS+"/"+id);
    if(input.nextAction!==undefined&&action!=="release")fail("invalid-argument","Handover instructions belong to ownership release.");
    const nextAction=input.nextAction===undefined?null:required(input.nextAction,"Handover next action",12,500);
    let changed;
    await db.runTransaction(async tx=>{
      const [grant,record]=await Promise.all([tx.get(db.doc("platform_admins/"+uid)),tx.get(ref)]);
      // Recheck the explicit grant inside the transaction. Legacy owner authority
      // alone does not establish an accountable case assignee.
      if(!grant.exists||grant.data()?.role!=="platform_admin"||grant.data()?.status!=="active")fail("permission-denied","An active explicit Platform Administrator grant is required for ownership.");
      if(!record.exists)fail("not-found","The incident no longer exists.");
      const before=record.data(),ownership=incidentOwner(before.assignedUid);
      if(!["open","acknowledged","investigating"].includes(before.status)||ownership.state==="invalid")fail("failed-precondition","Incident ownership or lifecycle requires review.");
      assertRevision(input.revision,before.revision||1);
      if(action==="claim"&&ownership.state!=="unassigned")fail("failed-precondition","Incident already has an owner. Review before changing ownership.");
      if(action==="release"&&ownership.state!=="assigned")fail("failed-precondition","Incident is not assigned.");
      // Another explicitly authorized platform administrator can release a stale
      // owner with a reason, but cannot silently transfer it to a third party.
      const assignedUid=action==="claim"?uid:null,patch={assignedUid,revision:(before.revision||1)+1,updatedAt:at,...(action==="release"?{handoverReview:nextAction?{nextAction,at,revision:(before.revision||1)+1}:null}:{})};
      tx.update(ref,patch);
      tx.create(db.collection(INCIDENTS+"/"+id+"/history").doc(),{transition:"ownership_"+action,from:before.status,to:before.status,note,at,actorUid:uid,assignmentFrom:ownership.uid,assignmentTo:assignedUid,...(action==="release"&&nextAction?{handoverReview:patch.handoverReview}:{})});
      tx.create(db.collection("platform_operations_audit").doc(),audit({action:"incident_ownership_"+action,uid,schoolId:before.schoolId||"",resourceId:id,reason:note}));
      changed={id,...before,...patch};
    });
    return {incident:incidentSummary({id,data:()=>changed})};
  }
  // A reminder is a generic account-owned inbox item, never an access grant,
  // push delivery or a copy of incident/school data.
  const escalationKey=(...parts)=>createHash("sha256").update(JSON.stringify(parts)).digest("hex");
  const preferenceRef=uid=>db.doc("platform_operations/escalation_preference_"+escalationKey(uid));
  const explicitGrant=doc=>doc.exists&&doc.data()?.role==="platform_admin"&&doc.data()?.status==="active";
  const nonDemo=doc=>!doc.exists||!isDemoIdentityReservation(doc.data());
  function escalationPreference(doc,uid){
    if(!doc.exists)return {state:"not_configured",enabled:false,revision:0};
    const d=doc.data();
    if(d?.schema!=="platform_incident_reminders_v1"||d.ownerUid!==uid||typeof d.enabled!=="boolean"||!Number.isSafeInteger(d.revision)||d.revision<1)return {state:"invalid",enabled:false,revision:null};
    return {state:"recorded",enabled:d.enabled,revision:d.revision};
  }
  function noEscalationScope(input){
    if(["schoolId","reviewSchoolId","targetUid","recipientUid","assignedUid","recipients","channel","title","body","target"].some(key=>Object.hasOwn(input,key)))fail("invalid-argument","Incident reminders use the verified workspace and existing assigned owner only.");
  }
  async function verifyEscalationIdentity(uid){
    let found;
    try{found=await auth.getUsers([{uid}]);}catch{fail("unavailable","Recipient identity could not be verified.");}
    if(!Array.isArray(found?.users)||!Array.isArray(found?.notFound)||found.users.length!==1||found.notFound.length!==0||found.users[0]?.uid!==uid||found.users[0].disabled!==false||found.users[0].emailVerified!==true)fail("failed-precondition","Recipient identity is not verified and enabled.");
  }
  async function readEscalationPreference(uid,input){
    noEscalationScope(input);
    const [grant,demo,pref]=await Promise.all([db.doc("platform_admins/"+uid).get(),db.doc("platform_test_accounts/"+uid).get(),preferenceRef(uid).get()]);
    if(!explicitGrant(grant)||!nonDemo(demo))fail("permission-denied","An active explicit Platform Administrator grant is required.");
    return {preference:escalationPreference(pref,uid),channel:"in_app_only",automaticDelivery:false};
  }
  async function updateEscalationPreference(uid,input){
    noEscalationScope(input);
    if(typeof input.enabled!=="boolean"||input.confirm!==true)fail("invalid-argument","Explicitly confirm your own in-app reminder preference.");
    const reason=required(input.reason,"Preference change reason",12,300),ref=preferenceRef(uid);
    let preference;
    await db.runTransaction(async tx=>{
      const [grant,demo,doc]=await Promise.all([tx.get(db.doc("platform_admins/"+uid)),tx.get(db.doc("platform_test_accounts/"+uid)),tx.get(ref)]);
      if(!explicitGrant(grant)||!nonDemo(demo))fail("permission-denied","An active explicit Platform Administrator grant is required.");
      const old=escalationPreference(doc,uid);
      if(old.revision===null||input.revision!==old.revision||old.revision>=Number.MAX_SAFE_INTEGER)fail("failed-precondition","Preference changed or requires review. Reload before saving.");
      preference={state:"recorded",enabled:input.enabled,revision:old.revision+1};
      tx.set(ref,{schema:"platform_incident_reminders_v1",ownerUid:uid,enabled:preference.enabled,revision:preference.revision,updatedAt:now()});
      tx.create(db.collection("platform_operations_audit").doc(),audit({action:"incident_reminder_preference_changed",uid,reason}));
    });
    return {preference,channel:"in_app_only",automaticDelivery:false};
  }
  const reminderPolicyRef=()=>db.doc("platform_operations/escalation_policy");
  function reminderPolicy(doc){
    if(!doc.exists)return {state:"default",revision:0,manualEnabled:true,cooldownMinutes:30};
    const d=doc.data();
    if(d?.schema!=="platform_reminder_policy_v1"||typeof d.manualEnabled!=="boolean"||!Number.isSafeInteger(d.revision)||d.revision<1||!Number.isSafeInteger(d.cooldownMinutes)||d.cooldownMinutes<30||d.cooldownMinutes>1440)
      return {state:"invalid",revision:null,manualEnabled:false,cooldownMinutes:null};
    return {state:"recorded",revision:d.revision,manualEnabled:d.manualEnabled,cooldownMinutes:d.cooldownMinutes};
  }
  async function readReminderPolicy(uid,input){
    noEscalationScope(input);
    const [grant,demo,doc]=await Promise.all([db.doc("platform_admins/"+uid).get(),db.doc("platform_test_accounts/"+uid).get(),reminderPolicyRef().get()]);
    if(!explicitGrant(grant)||!nonDemo(demo))fail("permission-denied","An active explicit Platform Administrator grant is required.");
    return {policy:reminderPolicy(doc),channel:"in_app_only",automaticDelivery:false};
  }
  async function updateReminderPolicy(uid,input){
    noEscalationScope(input);
    if(input.confirm!==true||typeof input.manualEnabled!=="boolean"||!Number.isSafeInteger(input.cooldownMinutes)||input.cooldownMinutes<30||input.cooldownMinutes>1440)
      fail("invalid-argument","Confirm manual-only policy with a cooldown from 30 to 1440 minutes.");
    const reason=required(input.reason,"Policy change reason",12,300),ref=reminderPolicyRef();
    let policy;
    await db.runTransaction(async tx=>{
      const [grant,demo,doc]=await Promise.all([tx.get(db.doc("platform_admins/"+uid)),tx.get(db.doc("platform_test_accounts/"+uid)),tx.get(ref)]);
      if(!explicitGrant(grant)||!nonDemo(demo))fail("permission-denied","An active explicit Platform Administrator grant is required.");
      const old=reminderPolicy(doc);
      if(old.revision===null||old.revision>=Number.MAX_SAFE_INTEGER||input.revision!==old.revision)fail("failed-precondition","Reminder policy changed or requires review. Reload before saving.");
      policy={state:"recorded",revision:old.revision+1,manualEnabled:input.manualEnabled,cooldownMinutes:input.cooldownMinutes};
      tx.set(ref,{schema:"platform_reminder_policy_v1",manualEnabled:policy.manualEnabled,cooldownMinutes:policy.cooldownMinutes,revision:policy.revision,updatedAt:now()});
      tx.create(db.collection("platform_operations_audit").doc(),audit({action:"incident_reminder_policy_changed",uid,reason}));
    });
    return {policy,channel:"in_app_only",automaticDelivery:false};
  }
  function reminderRefs(id,revision,recipient){
    const eventId="platform_reminder_"+escalationKey(id,revision,recipient);
    return {eventId,history:db.doc(INCIDENTS+"/"+id+"/history/reminder_"+revision),ack:db.doc(INCIDENTS+"/"+id+"/history/reminder_ack_"+revision),notification:db.doc("notifications/"+recipient+"/items/"+eventId)};
  }
  function reminderEvidence(refs,receipt,inbox,ack,recipient,at){
    const empty={state:"not_queued",queuedAt:null,readMarkerAt:null,acknowledgedAt:null};
    if(!receipt.exists&&!inbox.exists&&!ack.exists)return empty;
    const r=receipt.data(),n=inbox.data(),a=ack.data(),queuedAt=timestamp(r?.at);
    if(!receipt.exists||!inbox.exists||r?.transition!=="reminder_queued"||r.notificationKey!==refs.eventId||!queuedAt||queuedAt>at||
       n?.type!=="platform_incident"||n.title!=="Platform operations reminder"||n.body!=="Review your assigned work in Operations Center."||n.target!=="platform-operations.html")
      return {...empty,state:"unverified"};
    const readMarkerAt=timestamp(n.readAt),ackAt=timestamp(a?.at);
    if((n.readAt!=null&&(!readMarkerAt||readMarkerAt<queuedAt||readMarkerAt>at))||
       (ack.exists&&(a?.transition!=="reminder_acknowledged"||a.notificationKey!==refs.eventId||a.actorUid!==recipient||!ackAt||ackAt<queuedAt||ackAt>at)))
      return {...empty,state:"unverified"};
    return {state:ack.exists?"acknowledged":readMarkerAt?"read_marker_recorded":"queued",queuedAt,readMarkerAt:readMarkerAt||null,acknowledgedAt:ack.exists?ackAt:null};
  }
  async function currentReminderEvidence(id,row,uid){
    const owner=incidentOwner(row?.assignedUid);
    if(owner.state!=="assigned"||!Number.isSafeInteger(row.revision)||row.revision<1||!["open","acknowledged","investigating"].includes(row.status))return {state:"not_applicable",canAcknowledge:false};
    const refs=reminderRefs(id,row.revision,owner.uid);
    try{
      const [receipt,inbox,ack]=await Promise.all([refs.history.get(),refs.notification.get(),refs.ack.get()]);
      const evidence=reminderEvidence(refs,receipt,inbox,ack,owner.uid,now());
      return {...evidence,canAcknowledge:uid===owner.uid&&["queued","read_marker_recorded"].includes(evidence.state)};
    }catch{return {state:"unavailable",canAcknowledge:false};}
  }
  // Explicit bounded report; no polling, owner names, notification keys or inbox contents.
  async function readReminderEffectiveness(uid,input){
    noEscalationScope(input);
    const reason=required(input.reason,"Review reason",12,300),at=now();
    const [grant,demo]=await Promise.all([db.doc("platform_admins/"+uid).get(),db.doc("platform_test_accounts/"+uid).get()]);
    if(!explicitGrant(grant)||!nonDemo(demo))fail("permission-denied","An active explicit Platform Administrator grant is required.");
    const snap=await db.collection(INCIDENTS).orderBy("updatedAt","desc").limit(51).get();
    if(!Array.isArray(snap.docs)||snap.docs.length>51)fail("unavailable","Incident sample unavailable.");
    const counts={active:0,resolved:0,unverified:0,assigned:0,unassigned:0,ownershipUnknown:0,urgentUnassigned:0};
    const reminders={not_queued:0,queued:0,read_marker_recorded:0,acknowledged:0,unverified:0,unavailable:0,not_applicable:0};
    const sample=snap.docs.slice(0,50),seen=new Set(),eligible=[];
    for(const doc of sample){
      const row=doc.data()||{},id=doc.id,updated=timestamp(row.updatedAt);
      if(typeof id!=="string"||!/^[A-Za-z0-9_-]{1,120}$/.test(id)||seen.has(id)||!INCIDENT_STATES.has(row.status)||!SEVERITIES.has(row.severity)||!updated||updated>at){counts.unverified++;continue;}
      seen.add(id);
      if(row.status==="resolved"){counts.resolved++;continue;}
      counts.active++;
      const owner=incidentOwner(row.assignedUid);
      if(owner.state==="assigned")counts.assigned++;
      else if(owner.state==="unassigned"){counts.unassigned++;if(["high","critical"].includes(row.severity))counts.urgentUnassigned++;}
      else counts.ownershipUnknown++;
      if(owner.state==="assigned"&&["high","critical"].includes(row.severity)&&Number.isSafeInteger(row.revision)&&row.revision>=1)eligible.push({id,row});
      else reminders.not_applicable++;
    }
    // Sequential groups cap concurrent exact document reads; maximum 150 reminder reads.
    for(let i=0;i<eligible.length;i+=5){
      const group=await Promise.all(eligible.slice(i,i+5).map(async ({id,row})=>{
        const evidence=await currentReminderEvidence(id,row,uid);
        return Object.hasOwn(reminders,evidence.state)?evidence.state:"unverified";
      }));
      for(const state of group)reminders[state]++;
    }
    await db.collection("platform_operations_audit").add(audit({action:"incident_reminder_effectiveness_viewed",uid,reason}));
    return {coverage:"bounded_current_incident_revision_sample",observedAt:at,scanned:sample.length,truncated:snap.docs.length>50,counts,reminders,verifiedInboxItems:reminders.queued+reminders.read_marker_recorded+reminders.acknowledged,explicitAcknowledgements:reminders.acknowledged,deviceDeliveryVerified:false,viewingVerified:false,historicalDeliveryRateVerified:false};
  }
  async function acknowledgeIncidentReminder(uid,input){
    noEscalationScope(input);
    if(input.confirm!==true)fail("invalid-argument","Explicitly acknowledge the reminder after reviewing the incident.");
    const id=docId(input.incidentId),revision=input.revision;
    if(!Number.isSafeInteger(revision)||revision<1)fail("invalid-argument","Review the current incident revision.");
    const ref=db.doc(INCIDENTS+"/"+id),refs=reminderRefs(id,revision,uid),at=now();
    let result;
    await db.runTransaction(async tx=>{
      const [grant,demo,record,receipt,inbox,ack]=await Promise.all([tx.get(db.doc("platform_admins/"+uid)),tx.get(db.doc("platform_test_accounts/"+uid)),tx.get(ref),tx.get(refs.history),tx.get(refs.notification),tx.get(refs.ack)]);
      if(!explicitGrant(grant)||!nonDemo(demo))fail("permission-denied","An active explicit Platform Administrator grant is required.");
      if(!record.exists)fail("not-found","The incident no longer exists.");
      const row=record.data();assertRevision(revision,row.revision);
      if(row.assignedUid!==uid||!["open","acknowledged","investigating"].includes(row.status))fail("permission-denied","Only the current assigned owner may acknowledge this reminder.");
      const evidence=reminderEvidence(refs,receipt,inbox,ack,uid,at);
      if(evidence.state==="acknowledged"){result={state:"already_acknowledged",incidentRevision:revision,acknowledgedAt:evidence.acknowledgedAt};return;}
      if(!["queued","read_marker_recorded"].includes(evidence.state))fail("failed-precondition","No verified reminder receipt for this incident revision.");
      tx.create(refs.ack,{transition:"reminder_acknowledged",from:row.status,to:row.status,note:"Assigned owner explicitly acknowledged reminder; incident lifecycle unchanged.",at,actorUid:uid,notificationKey:refs.eventId});
      tx.create(db.collection("platform_operations_audit").doc(),audit({action:"incident_reminder_acknowledged",uid,schoolId:row.schoolId||"",resourceId:id,reason:"Assigned owner acknowledged incident reminder"}));
      result={state:"acknowledged",incidentRevision:revision,acknowledgedAt:at};
    });
    return result;
  }
  async function queueIncidentReminder(uid,input){
    noEscalationScope(input);
    if(input.confirm!==true)fail("invalid-argument","Confirm the generic in-app reminder.");
    const id=docId(input.incidentId),reason=required(input.reason,"Reminder reason",12,300),ref=db.doc(INCIDENTS+"/"+id);
    const observed=await ref.get();
    if(!observed.exists)fail("not-found","The incident no longer exists.");
    const candidate=observed.data(),recipient=incidentOwner(candidate?.assignedUid);
    if(recipient.state!=="assigned"||!["high","critical"].includes(candidate.severity)||!["open","acknowledged","investigating"].includes(candidate.status))fail("failed-precondition","An active high or critical incident with an assigned owner is required.");
    if(!Number.isSafeInteger(candidate.revision)||candidate.revision<1)fail("failed-precondition","Incident revision requires review.");
    assertRevision(input.revision,candidate.revision);
    // Auth identity is checked immediately before the transaction; the explicit
    // grants, demo restrictions, recipient preference and case revision are re-read inside it.
    await verifyEscalationIdentity(recipient.uid);
    const at=now(),refs=reminderRefs(id,input.revision,recipient.uid),{eventId,history,notification}=refs;
    let result;
    await db.runTransaction(async tx=>{
      const [senderGrant,senderDemo,recipientGrant,recipientDemo,pref,record,receipt,inbox,policyDoc,ack]=await Promise.all([
        tx.get(db.doc("platform_admins/"+uid)),tx.get(db.doc("platform_test_accounts/"+uid)),
        tx.get(db.doc("platform_admins/"+recipient.uid)),tx.get(db.doc("platform_test_accounts/"+recipient.uid)),
        tx.get(preferenceRef(recipient.uid)),tx.get(ref),tx.get(history),tx.get(notification),tx.get(reminderPolicyRef()),tx.get(refs.ack)
      ]);
      if(!explicitGrant(senderGrant)||!nonDemo(senderDemo))fail("permission-denied","An active explicit Platform Administrator grant is required.");
      if(!explicitGrant(recipientGrant)||!nonDemo(recipientDemo))fail("failed-precondition","The assigned owner is not eligible for reminders.");
      if(!record.exists)fail("not-found","The incident no longer exists.");
      const row=record.data();
      assertRevision(input.revision,row.revision);
      if(row.assignedUid!==recipient.uid||!["high","critical"].includes(row.severity)||!["open","acknowledged","investigating"].includes(row.status))fail("failed-precondition","Incident ownership or lifecycle changed. Refresh before retrying.");
      if(receipt.exists||inbox.exists||ack.exists){
        if(["queued","read_marker_recorded","acknowledged"].includes(reminderEvidence(refs,receipt,inbox,ack,recipient.uid,at).state)) {result={state:"already_queued",channel:"in_app_only",incidentRevision:row.revision};return;}
        fail("failed-precondition","Reminder evidence requires review. No duplicate was created.");
      }
      const policy=reminderPolicy(policyDoc);
      if(!policy.manualEnabled)fail("failed-precondition","Manual reminders are paused or the policy requires review.");
      if(!escalationPreference(pref,recipient.uid).enabled)fail("failed-precondition","The assigned owner has not opted in to incident reminders.");
      if(row.lastReminderAt!==undefined&&row.lastReminderAt!==null){
        if(!Number.isSafeInteger(row.lastReminderAt)||row.lastReminderAt<=0||row.lastReminderAt>at)fail("failed-precondition","Reminder history requires review.");
        if(at-row.lastReminderAt<policy.cooldownMinutes*60000)fail("resource-exhausted","Wait "+policy.cooldownMinutes+" minutes between reminders for the same incident.");
      }
      tx.create(notification,{type:"platform_incident",title:"Platform operations reminder",body:"Review your assigned work in Operations Center.",target:"platform-operations.html",createdAt:FieldValue.serverTimestamp(),readAt:null});
      tx.create(history,{transition:"reminder_queued",from:row.status,to:row.status,note:"Generic in-app reminder queued. Receipt does not verify viewing or push delivery.",at,actorUid:uid,notificationKey:eventId});
      tx.update(ref,{lastReminderAt:at});
      tx.create(db.collection("platform_operations_audit").doc(),audit({action:"incident_reminder_queued",uid,schoolId:row.schoolId||"",resourceId:id,reason}));
      result={state:"queued",channel:"in_app_only",incidentRevision:row.revision};
    });
    return result;
  }
  // Planning only: nothing consumes this record to interrupt traffic or change access.
  const maintenanceRef=()=>db.doc("platform_operations/maintenance_plan");
  const maintenanceChecks=["assessment","studio","grades","finance","scope","recovery"];
  const maintenanceComponents=["frontend","backend","platform_infrastructure"];
  const maintenanceStates=["draft","submitted","planning_approved","cancelled"];
  function validPlanChecks(value){
    return value&&typeof value==="object"&&!Array.isArray(value)&&Object.keys(value).length===maintenanceChecks.length&&maintenanceChecks.every(k=>Object.hasOwn(value,k)&&typeof value[k]==="string"&&value[k].trim().length>=12&&value[k].length<=500);
  }
  const noticeStates=["prepared","reported_sent","reported_acknowledged"];
  const readinessStates=["not_verified","limitations","operator_reviewed"];
  const validObservation=v=>typeof v==="string"&&v.trim().length>=12&&v.length<=500;
  function projectMaintenanceEvidence(p,at){
    const validAt=v=>Number.isSafeInteger(v)&&v>=p.createdAt&&v<=p.updatedAt&&v<=at;
    const validActor=v=>incidentOwner(v).state==="assigned";
    const raw=p.notices??[],seen=new Set(),notices=[];
    if(!Array.isArray(raw)||raw.length>20)return null;
    for(const n of raw){
      try{checkedSchoolId(n?.schoolId);}catch{return null;}
      if(seen.has(n.schoolId)||!noticeStates.includes(n.state)||!validObservation(n.reference)||!validAt(n.at)||!validActor(n.actorUid))return null;
      seen.add(n.schoolId);notices.push({schoolId:n.schoolId,state:n.state,reference:n.reference,at:n.at,actorUid:n.actorUid,deliveryVerified:false,acknowledgementVerified:false});
    }
    let readiness=null,closeout=null;
    if(p.readinessReview!=null){
      const v=p.readinessReview;
      if(!validAt(v.at)||v.at>=p.startAt||!validActor(v.actorUid)||v.actorUid===p.authorUid||!v.areas||Object.keys(v.areas).length!==maintenanceChecks.length||!maintenanceChecks.every(k=>Object.hasOwn(v.areas,k)&&readinessStates.includes(v.areas[k]?.state)&&validObservation(v.areas[k]?.note)))return null;
      readiness={at:v.at,actorUid:v.actorUid,areas:Object.fromEntries(maintenanceChecks.map(k=>[k,{state:v.areas[k].state,note:v.areas[k].note}])),activeWorkVerified:false};
    }
    if(p.closeout!=null){
      const v=p.closeout;
      if(!validAt(v.at)||v.at<p.endAt||!validActor(v.actorUid)||!["not_performed","reported_performed","unknown"].includes(v.outcome)||!["not_verified","operator_check_reported","not_applicable"].includes(v.recovery)||!validObservation(v.note)||!validObservation(v.followup)||(v.recovery==="not_applicable")!==(v.outcome==="not_performed")||(v.recovery==="operator_check_reported"&&v.outcome!=="reported_performed"))return null;
      closeout={at:v.at,actorUid:v.actorUid,outcome:v.outcome,recovery:v.recovery,note:v.note,followup:v.followup,recoveryVerified:false};
    }
    return {notices,readiness,closeout};
  }
  function maintenanceView(doc,at){
    const empty={state:"not_recorded",revision:0,maintenanceExecutable:false,activeWorkVerified:false};
    if(!doc.exists)return empty;
    const p=doc.data();
    const invalid={...empty,state:"unverified",revision:null};
    if(p?.schema!=="platform_maintenance_plan_v1"||!maintenanceStates.includes(p.state)||!Number.isSafeInteger(p.revision)||p.revision<1||
       !maintenanceComponents.includes(p.component)||!Number.isSafeInteger(p.startAt)||!Number.isSafeInteger(p.endAt)||p.startAt<=0||p.endAt<=p.startAt||p.endAt-p.startAt>8*3600000||
       typeof p.summary!=="string"||p.summary.trim().length<12||p.summary.length>500||incidentOwner(p.authorUid).state!=="assigned"||
       !Number.isSafeInteger(p.createdAt)||p.createdAt<=0||p.createdAt>at||!Number.isSafeInteger(p.updatedAt)||p.updatedAt<p.createdAt||p.updatedAt>at||
       (["submitted","planning_approved"].includes(p.state)&&!validPlanChecks(p.checks))||
       (p.state==="planning_approved"&&(incidentOwner(p.reviewerUid).state!=="assigned"||p.reviewerUid===p.authorUid||!Number.isSafeInteger(p.reviewedAt)||p.reviewedAt<p.createdAt||p.reviewedAt>p.updatedAt||p.riskReview?.activeUrgent!==0||!Number.isSafeInteger(p.riskReview?.activeObserved)||p.riskReview.activeObserved<0||p.riskReview.activeObserved>150)))
      return invalid;
    const evidence=projectMaintenanceEvidence(p,at);if(!evidence)return invalid;
    return {state:p.state,revision:p.revision,component:p.component,...evidence,startAt:p.startAt,endAt:p.endAt,summary:p.summary,authorUid:p.authorUid,
      checks:validPlanChecks(p.checks)?Object.fromEntries(maintenanceChecks.map(k=>[k,p.checks[k]])):null,reviewerUid:p.state==="planning_approved"?p.reviewerUid:null,
      reviewedAt:p.state==="planning_approved"?p.reviewedAt:null,activeObserved:p.state==="planning_approved"?p.riskReview.activeObserved:null,
      expired:at>=p.endAt,maintenanceExecutable:false,activeWorkVerified:false};
  }
  function checkMaintenanceInput(input){
    if(["schoolId","reviewSchoolId","targetUid","recipientUid","execution","activate","override"].some(k=>Object.hasOwn(input,k)))fail("invalid-argument","Maintenance planning is platform-wide and cannot activate or override service controls.");
  }
  function validateWindow(startAt,endAt,at){
    if(!Number.isSafeInteger(startAt)||!Number.isSafeInteger(endAt)||startAt<at+30*60000||startAt>at+90*86400000||endAt<=startAt||endAt-startAt>8*3600000)
      fail("invalid-argument","Choose a future window at least 30 minutes ahead, within 90 days and at most eight hours long.");
  }
  async function readMaintenancePlan(uid,input){
    checkMaintenanceInput(input);
    const reason=required(input.reason,"Review reason",12,300),at=now();
    const [grant,demo,doc]=await Promise.all([db.doc("platform_admins/"+uid).get(),db.doc("platform_test_accounts/"+uid).get(),maintenanceRef().get()]);
    if(!explicitGrant(grant)||!nonDemo(demo))fail("permission-denied","An active explicit Platform Administrator grant is required.");
    await db.collection("platform_operations_audit").add(audit({action:"maintenance_plan_viewed",uid,reason}));
    return {plan:maintenanceView(doc,at),observedAt:at,scope:"platform_planning_only"};
  }
  async function changeMaintenancePlan(uid,input){
    checkMaintenanceInput(input);
    if(input.confirm!==true||!["draft","submit","approve","cancel","record_notice","record_readiness","record_closeout"].includes(input.planAction))fail("invalid-argument","Confirm a planning-only maintenance action.");
    const reason=required(input.reason,"Planning decision reason",12,300),at=now(),ref=maintenanceRef();
    let result;
    await db.runTransaction(async tx=>{
      const [grant,demo,doc]=await Promise.all([tx.get(db.doc("platform_admins/"+uid)),tx.get(db.doc("platform_test_accounts/"+uid)),tx.get(ref)]);
      if(!explicitGrant(grant)||!nonDemo(demo))fail("permission-denied","An active explicit Platform Administrator grant is required.");
      const old=maintenanceView(doc,at),action=input.planAction;
      if(old.revision===null||old.revision>=Number.MAX_SAFE_INTEGER||input.revision!==old.revision)fail("failed-precondition","Maintenance plan changed or requires review. Reload before saving.");
      let next;
      if(action==="draft"){
        if(!["not_recorded","cancelled"].includes(old.state)&&!old.expired)fail("failed-precondition","A current plan already exists; cancel or complete its planning window before replacing it.");
        validateWindow(input.startAt,input.endAt,at);
        if(!maintenanceComponents.includes(input.component))fail("invalid-argument","Choose a registered planning component.");
        next={schema:"platform_maintenance_plan_v1",state:"draft",component:input.component,startAt:input.startAt,endAt:input.endAt,summary:required(input.summary,"Maintenance purpose",12,500),authorUid:uid,createdAt:at,checks:null};
      }else{
        if(old.state==="not_recorded"||old.state==="cancelled"||(old.expired&&action!=="record_closeout"))fail("failed-precondition","No current maintenance plan for this action.");
        next={...doc.data()};
        if(action==="submit"){
          if(old.state!=="draft"||old.authorUid!==uid)fail("permission-denied","Only the draft author can submit the plan.");
          validateWindow(old.startAt,old.endAt,at);
          if(!validPlanChecks(input.checks))fail("invalid-argument","Record all six continuity and recovery review observations.");
          next.state="submitted";next.checks=Object.fromEntries(maintenanceChecks.map(k=>[k,input.checks[k].trim()]));
        }else if(action==="approve"){
          if(old.state!=="submitted")fail("failed-precondition","Submit the plan before independent review.");
          if(old.authorUid===uid)fail("permission-denied","A different explicit Platform Administrator must review this plan.");
          validateWindow(old.startAt,old.endAt,at);
          // Bounded exact active-state queries; a cap, unavailable source or urgent
          // incident blocks approval. This is not a live school activity check.
          const active=await Promise.all(["open","acknowledged","investigating"].map(status=>tx.get(db.collection(INCIDENTS).where("status","==",status).limit(51))));
          let activeObserved=0;
          for(const snap of active){
            if(!Array.isArray(snap.docs)||snap.docs.length>50)fail("failed-precondition","Active incident coverage is incomplete; planning approval blocked.");
            for(const record of snap.docs){const row=record.data();if(!SEVERITIES.has(row?.severity)||["high","critical"].includes(row.severity))fail("failed-precondition","Urgent or unverified active incident evidence blocks planning approval.");activeObserved++;}
          }
          next.state="planning_approved";next.reviewerUid=uid;next.reviewedAt=at;next.riskReview={activeObserved,activeUrgent:0};
        }else if(action==="record_notice"){
          if(!["submitted","planning_approved"].includes(old.state)||at>=old.startAt)fail("failed-precondition","Record planned communications before the window starts.");
          const schoolId=checkedSchoolId(input.noticeSchoolId),school=await tx.get(db.doc("platform_schools/"+schoolId));
          if(!school.exists||!["active","pilot"].includes(school.data()?.state)||school.data()?.tenantPurpose==="demo")fail("failed-precondition","Select an existing active or pilot non-demo institution.");
          if(!noticeStates.includes(input.noticeState))fail("invalid-argument","Choose a reported communication state.");
          const notices=Array.isArray(next.notices)?next.notices.slice():[],index=notices.findIndex(n=>n.schoolId===schoolId);
          const previous=index<0?-1:noticeStates.indexOf(notices[index].state);
          if(noticeStates.indexOf(input.noticeState)!==previous+1)fail("failed-precondition","Record communication stages in order; reload before updating.");
          if(index<0&&notices.length>=20)fail("resource-exhausted","At most 20 institutions in this planning record.");
          const entry={schoolId,state:input.noticeState,reference:required(input.reference,"Communication evidence reference or limitation",12,500),at,actorUid:uid};
          if(index<0)notices.push(entry);else notices[index]=entry;
          next.notices=notices;
        }else if(action==="record_readiness"){
          if(old.state!=="planning_approved"||at>=old.startAt||uid===old.authorUid)fail("failed-precondition","Independent readiness observation requires an approved plan before its window.");
          const areas=input.areas;
          if(!areas||typeof areas!=="object"||Array.isArray(areas)||Object.keys(areas).length!==maintenanceChecks.length||!maintenanceChecks.every(k=>Object.hasOwn(areas,k)&&readinessStates.includes(areas[k]?.state)&&validObservation(areas[k]?.note)))fail("invalid-argument","Record all six readiness observations and limitations.");
          next.readinessReview={at,actorUid:uid,areas:Object.fromEntries(maintenanceChecks.map(k=>[k,{state:areas[k].state,note:areas[k].note.trim()}]))};
        }else if(action==="record_closeout"){
          if(old.state!=="planning_approved"||!old.expired||old.closeout)fail("failed-precondition","Closeout requires an expired approved plan without a recorded closeout.");
          if(!["not_performed","reported_performed","unknown"].includes(input.outcome)||!["not_verified","operator_check_reported","not_applicable"].includes(input.recovery)||(input.recovery==="not_applicable")!==(input.outcome==="not_performed")||(input.recovery==="operator_check_reported"&&input.outcome!=="reported_performed"))fail("invalid-argument","Record an appropriate reported outcome and recovery observation.");
          next.closeout={at,actorUid:uid,outcome:input.outcome,recovery:input.recovery,note:required(input.note,"Post-window evidence or limitation",12,500),followup:required(input.followup,"Follow-up or remaining limitation",12,500)};
        }else next.state="cancelled";
      }
      next.revision=old.revision+1;next.updatedAt=at;
      tx.set(ref,next);
      tx.create(db.collection("platform_operations_audit").doc(),{...audit({action:"maintenance_plan_"+action,uid,resourceId:"maintenance_plan",reason}),planRevision:next.revision,planSnapshot:next});
      result=maintenanceView({exists:true,data:()=>next},at);
    });
    return {plan:result,observedAt:at,scope:"platform_planning_only"};
  }
  async function changePreventiveAction(uid,input){
    noEscalationScope(input);
    if(input.confirm!==true||!["plan","complete"].includes(input.preventionAction))fail("invalid-argument","Confirm the preventive action change.");
    const id=docId(input.incidentId),ref=db.doc(INCIDENTS+"/"+id),at=now(),note=required(input.note,"Preventive action or completion observation",12,500);
    let result;
    await db.runTransaction(async tx=>{
      const [grant,demo,record]=await Promise.all([tx.get(db.doc("platform_admins/"+uid)),tx.get(db.doc("platform_test_accounts/"+uid)),tx.get(ref)]);
      if(!explicitGrant(grant)||!nonDemo(demo))fail("permission-denied","An active explicit Platform Administrator grant is required.");
      if(!record.exists)fail("not-found","The incident no longer exists.");
      const row=record.data(),old=recordedPrevention(row);
      if(!INCIDENT_STATES.has(row.status)||!Number.isSafeInteger(row.revision)||row.revision<1)fail("failed-precondition","Incident requires review.");
      assertRevision(input.revision,row.revision);
      if(old.revision===null||old.revision>=Number.MAX_SAFE_INTEGER||input.preventionRevision!==old.revision)fail("failed-precondition","Preventive action changed or requires review.");
      const planning=input.preventionAction==="plan";
      if(planning&&(row.status!=="resolved"||old.state==="pending"))fail("failed-precondition","Plan prevention after resolution and complete any outstanding action first.");
      if(!planning&&old.state!=="pending")fail("failed-precondition","No pending preventive action.");
      const next=planning?{state:"pending",revision:old.revision+1,plannedAt:at,resolutionRevision:row.revision,action:note,completedAt:null,completionNote:null}:{...old,state:"completed",revision:old.revision+1,completedAt:at,completionNote:note};
      // Separate revision avoids resetting lifecycle age or invalidating reminder receipts.
      tx.update(ref,{preventiveAction:next,updatedAt:at});
      tx.create(db.collection(INCIDENTS+"/"+id+"/history").doc(),{transition:planning?"prevention_planned":"prevention_completed",from:row.status,to:row.status,note,at,actorUid:uid,preventionRevision:next.revision});
      tx.create(db.collection("platform_operations_audit").doc(),audit({action:planning?"incident_prevention_planned":"incident_prevention_completed",uid,schoolId:row.schoolId||"",resourceId:id,reason:note}));
      result={prevention:next,incidentRevision:row.revision};
    });
    return result;
  }
  async function incidentHistory(uid,input){
    const purpose="Routine incident history review";
    const byPattern=input.fingerprint!==undefined;
    if(byPattern&&(input.incidentId!==undefined||typeof input.fingerprint!=="string"||!/^[a-f0-9]{20}$/.test(input.fingerprint)))fail("invalid-argument","Choose one valid incident ID or diagnostic signature.");
    const id=byPattern?"pattern_"+input.fingerprint:docId(input.incidentId),incident=await db.doc(INCIDENTS+"/"+id).get();
    if(!incident.exists&&!byPattern)fail("not-found","The incident no longer exists.");
    if(incident.exists&&byPattern&&incident.data()?.diagnosticEvidence?.fingerprint!==input.fingerprint)fail("failed-precondition","Incident signature requires administrator review.");
    await db.collection("platform_operations_audit").add(audit({action:"incident_history_viewed",uid,schoolId:incident.data()?.schoolId||"",resourceId:id,reason:purpose}));
    if(!incident.exists)return {incidentId:id,incident:null,history:[],historyTruncated:false};
    const snapshot=await db.collection(INCIDENTS+"/"+id+"/history").orderBy("at","desc").limit(31).get();
    const summary=incidentSummary(incident);
    if(!INCIDENT_STATES.has(incident.data()?.status))summary.status="unknown";
    return {incidentId:id,incident:summary,prevention:recordedPrevention(incident.data()),resolutionReview:recordedResolutionReview(incident.data()),handoverReview:recordedHandover(incident.data()),reminder:await currentReminderEvidence(id,incident.data(),uid),historyTruncated:snapshot.docs.length>30,history:snapshot.docs.slice(0,30).map(event=>{
      const row=event.data()||{};
      return {id:event.id,transition:clean(row.transition,32),from:clean(row.from,24),
        to:clean(row.to,24),note:clean(row.note,500),at:timestamp(row.at),
        ...(Object.hasOwn(row,"assignmentFrom")?{assignmentFrom:incidentOwner(row.assignmentFrom).uid,assignmentTo:incidentOwner(row.assignmentTo).uid}:{}),
        ...(row.transition==="resolve"&&row.resolutionReview?{resolutionReview:recordedResolutionReview({status:"resolved",resolvedAt:row.at,revision:row.resolutionReview.revision,resolutionReview:row.resolutionReview})}:{}),
        ...(row.transition==="ownership_release"&&row.handoverReview?{handoverReview:recordedHandover({status:"open",updatedAt:row.at,revision:row.handoverReview.revision,handoverReview:row.handoverReview})}:{})};
    })};
  }

 async function runProbes(uid,input){
   const purpose="Manual platform service check";
   const lease=db.doc("platform_operations/probe_lease"),at=now();
   await db.runTransaction(async tx=>{
     const old=await tx.get(lease);
     if(Number(old.data()?.nextAt||0)>at)fail("resource-exhausted","Wait one minute between platform probes.");
     tx.set(lease,{nextAt:at+60000});
     tx.create(db.collection("platform_operations_audit").doc(),audit({action:"service_probes_requested",uid,reason:purpose}));
   });
   const services=await probeServices({db,auth,fetcher,now});
   const result={at:now(),startedAt:at,services};
   await db.runTransaction(async tx=>{
     const latest=db.doc("platform_operations/latest_probe"),old=await tx.get(latest);
     if(Number(old.data()?.startedAt||0)<=at)tx.set(latest,result);
   });
   return result;
 }
 return async request=>{
   const authority=await platformAuthority({db,request});
   if(!authority.platformAdmin)throw new TenantAccessError("permission-denied","Verified System Administrator access is required.");
   const input=request.data||{},uid=authority.uid;
   if(input.platformViewSchool||input.platformAssistMode||input.platformTestMode)fail("invalid-argument","Exit the school workspace before reviewing platform operations.");
   switch(input.action||"overview"){
     case "overview":return overview(request,input,uid);
     case "acceptance_check":{
       if(input.schoolId!==undefined||input.reviewSchoolId!==undefined)fail("invalid-argument","Acceptance is platform-wide.");
       await db.collection("platform_operations_audit").add(audit({action:"platform_acceptance_checked",uid,reason:"Authenticated platform workspace acceptance check"}));
       return {contract:"platform-operations-acceptance-v1",authoritySource:authority.authoritySource,observedAt:now(),auditRecorded:true};
     }
     case "governance_audit":
     case "governance_security":
     case "governance_access":{
       // These reviews are global; do not silently interpret a school-scoped request as global.
       if(input.schoolId||input.platformViewSchool||input.platformAssistMode||input.platformTestMode)fail("invalid-argument","Exit the school workspace before reviewing platform governance.");
       const action=input.action,reason=action==="governance_access"?ROUTINE_PURPOSE:required(input.reason,"Investigation reason",12,300);
       const result=action==="governance_audit"?await readPlatformAudit(db):action==="governance_security"?await readSecurityEvents(db):await readPrivilegedAccess(db,auth);
       await db.collection("platform_operations_audit").add(audit({action:action+"_viewed",uid,reason}));
       return result;
     }
     case "governance_permission":
     case "governance_session":
     case "governance_recovery":{
       if(input.schoolId||input.platformViewSchool||input.platformAssistMode||input.platformTestMode)fail("invalid-argument","Exit the school workspace before reviewing platform governance.");
       const reason=required(input.reason,"Investigation reason",12,300),mode=input.action.slice("governance_".length);
       const result=await inspectAccount(db,auth,{targetUid:input.targetUid,reviewSchoolId:input.reviewSchoolId,mode,now:now()});
       await db.collection("platform_operations_audit").add({...audit({action:input.action+"_viewed",uid,schoolId:result.schoolId||"",reason}),targetUid:result.uid});
       return result;
     }
     case "governance_backup":
     case "governance_disaster":
     case "governance_config_history":
     case "governance_rollback_preview":{
       if(input.schoolId||input.platformViewSchool||input.platformAssistMode||input.platformTestMode)fail("invalid-argument","Exit the school workspace before reviewing platform governance.");
       const reason=required(input.reason,"Investigation reason",12,300),action=input.action,at=now();
       const schoolReview=["governance_backup","governance_disaster"].includes(action);
       if(!schoolReview&&input.reviewSchoolId!==undefined)fail("invalid-argument","Monitoring configuration is platform-wide.");
       const result=schoolReview?await readContinuityReview(db,{reviewSchoolId:input.reviewSchoolId,mode:action.slice("governance_".length),now:at}):action==="governance_config_history"?await readMonitoringHistory(db,at):await previewMonitoringRollback(db,{auditId:input.auditId,expectedRevision:input.expectedRevision,now:at});
       await db.collection("platform_operations_audit").add(audit({action:action+"_viewed",uid,schoolId:result.schoolId||"",resourceId:result.auditId||"",reason}));
       return result;
     }
     case "governance_integrations":
     case "governance_dependencies":
     case "governance_capacity":
     case "governance_budget":{
       if(input.schoolId||input.reviewSchoolId!==undefined||input.platformViewSchool||input.platformAssistMode||input.platformTestMode)fail("invalid-argument","Exit the school workspace before reviewing platform governance.");
       const reason=required(input.reason,"Investigation reason",12,300),action=input.action,at=now();
       const result=action==="governance_capacity"?await readCapacityReview(cloudMetrics,at):action==="governance_budget"?await readBudgetReview(db,billingMetrics,at):await readIntegrationReview(db,cloudMetrics,billingMetrics,at);
       await db.collection("platform_operations_audit").add(audit({action:action+"_viewed",uid,reason}));
       return result;
     }
     case "governance_institution_usage":
     case "governance_institution_quotas":
     case "governance_trends":
     case "governance_deployment_readiness":{
       if(input.schoolId||input.platformViewSchool||input.platformAssistMode||input.platformTestMode)fail("invalid-argument","Exit the school workspace before reviewing platform governance.");
       const reason=required(input.reason,"Investigation reason",12,300),action=input.action,at=now(),schoolReview=["governance_institution_usage","governance_institution_quotas"].includes(action);
       if(!schoolReview&&input.reviewSchoolId!==undefined)fail("invalid-argument","This review is platform-wide.");
       const result=schoolReview?await readInstitutionResources(db,{reviewSchoolId:input.reviewSchoolId,now:at}):action==="governance_trends"?await readResourceTrends(cloudMetrics,at):await readDeploymentReadiness(db,at);
       await db.collection("platform_operations_audit").add(audit({action:action+"_viewed",uid,schoolId:result.schoolId||"",reason}));
       return result;
     }
     case "governance_school_readiness":
     case "governance_school_health":
     case "governance_school_modules":
     case "governance_school_comparison":{
       if(input.schoolId||input.platformViewSchool||input.platformAssistMode||input.platformTestMode)fail("invalid-argument","Exit the school workspace before reviewing platform governance.");
       const reason=required(input.reason,"Investigation reason",12,300),action=input.action;
       const result=await readInstitutionOversight(db,{reviewSchoolId:input.reviewSchoolId,comparisonSchoolId:input.comparisonSchoolId,mode:action.slice("governance_school_".length),now:now()});
       await db.collection("platform_operations_audit").add(audit({action:action+"_viewed",uid,schoolId:result.schoolId,resourceId:result.comparisonSchoolId||"",reason}));
       return result;
     }
     case "governance_data_integrity":
     case "governance_data_identity":
     case "governance_data_privacy":
     case "governance_data_retention":{
       if(input.schoolId||input.platformViewSchool||input.platformAssistMode||input.platformTestMode||input.comparisonSchoolId!==undefined)fail("invalid-argument","Exit the school workspace and select one institution.");
       const reason=required(input.reason,"Investigation reason",12,300),action=input.action,mode=action.slice("governance_data_".length),options={reviewSchoolId:input.reviewSchoolId,mode,now:now()};
       const result=["integrity","identity"].includes(mode)?await readDirectoryGovernance(db,request,options):await readPolicyGovernance(db,options);
       await db.collection("platform_operations_audit").add(audit({action:action+"_viewed",uid,schoolId:result.schoolId,reason}));
       return result;
     }
     case "governance_compliance":
     case "governance_jobs":
     case "governance_rollout":
     case "governance_support":{
       if(input.schoolId||input.platformViewSchool||input.platformAssistMode||input.platformTestMode||input.comparisonSchoolId!==undefined)fail("invalid-argument","Exit the school workspace before reviewing platform governance.");
       const reason=required(input.reason,"Investigation reason",12,300),action=input.action,at=now(),schoolReview=["governance_compliance","governance_rollout"].includes(action);
       if(!schoolReview&&input.reviewSchoolId!==undefined)fail("invalid-argument","This review is platform-wide.");
       const opts={reviewSchoolId:input.reviewSchoolId,now:at};
       const result=action==="governance_compliance"?await readComplianceReadiness(db,opts):action==="governance_rollout"?await readRolloutGovernance(db,opts):action==="governance_jobs"?await readJobExecutionReview(db,at):await readSupportEscalation(db,at);
       await db.collection("platform_operations_audit").add(audit({action:action+"_viewed",uid,schoolId:result.schoolId||"",reason}));
       return result;
     }
     case "directory_metrics":{
       await db.collection("platform_operations_audit").add(audit({action:"directory_metrics_viewed",uid,reason:ROUTINE_PURPOSE}));
       return readDirectoryMetrics({db,auth,now});
     }
     case "billing_metrics":{
       const hours=input.windowHours??24;if(![24,168,720,1440].includes(hours))fail("invalid-argument","Choose a supported monitoring window.");
       await db.collection("platform_operations_audit").add(audit({action:"billing_metrics_viewed",uid,reason:ROUTINE_PURPOSE}));
       return billingMetrics(hours);
     }
     case "infrastructure_metrics":{
       const hours=input.windowHours??24;if(![24,168,720,1440].includes(hours))fail("invalid-argument","Choose a supported monitoring window.");
       await db.collection("platform_operations_audit").add(audit({action:"infrastructure_metrics_viewed",uid,reason:ROUTINE_PURPOSE}));
       return cloudMetrics(hours);
     }
     case "create_incident":return createIncident(uid,input,request);
     case "change_incident":return changeIncident(uid,input);
     case "change_incident_ownership":return changeIncidentOwnership(uid,input);
     case "maintenance_plan":
     case "change_maintenance_plan":{
       if(authority.authoritySource!=="platform_admin_grant")fail("permission-denied","An active explicit Platform Administrator grant is required.");
       return input.action==="maintenance_plan"?readMaintenancePlan(uid,input):changeMaintenancePlan(uid,input);
     }
     case "change_preventive_action":{
       if(authority.authoritySource!=="platform_admin_grant")fail("permission-denied","An active explicit Platform Administrator grant is required.");
       return changePreventiveAction(uid,input);
     }
     case "escalation_preference":
     case "update_escalation_preference":
     case "queue_incident_reminder":
     case "escalation_policy":
     case "update_escalation_policy":
     case "acknowledge_incident_reminder":
     case "reminder_effectiveness":{
       if(authority.authoritySource!=="platform_admin_grant")fail("permission-denied","An active explicit Platform Administrator grant is required.");
       return input.action==="reminder_effectiveness"?readReminderEffectiveness(uid,input):input.action==="escalation_preference"?readEscalationPreference(uid,input):input.action==="update_escalation_preference"?updateEscalationPreference(uid,input):input.action==="escalation_policy"?readReminderPolicy(uid,input):input.action==="update_escalation_policy"?updateReminderPolicy(uid,input):input.action==="acknowledge_incident_reminder"?acknowledgeIncidentReminder(uid,input):queueIncidentReminder(uid,input);
     }
     case "incident_history":return incidentHistory(uid,input);
     case "run_probes":return runProbes(uid,input);
     case "update_monitoring":return updateMonitoring({db,FieldValue,uid,input,purpose:required(input.reason,"Investigation reason",12,300)});
     default:fail("invalid-argument","Unknown Operations Center action.");
   }
 };
}
const ENDPOINTS=Object.freeze({
  github_status:"https://www.githubstatus.com/api/v2/status.json",
  google_cloud_status:"https://status.cloud.google.com/incidents.json",
  cloudflare_status:"https://www.cloudflarestatus.com/api/v2/status.json"
});
const MAX_PROBE_DURATION=4000;
function timeoutSignal(ms){return typeof AbortSignal!=="undefined"&&typeof AbortSignal.timeout==="function"?AbortSignal.timeout(ms):undefined;}
function stateFromIndicator(value){
  if(value==="none")return "healthy";
  if(value==="minor"||value==="maintenance")return "degraded";
  if(value==="major"||value==="critical")return "unavailable";
  return "degraded";
}
async function vendorProbe(id,fetcher,now){
  const start=now();
  try{
    const response=await fetcher(ENDPOINTS[id],{
      headers:{accept:"application/json"},signal:timeoutSignal(MAX_PROBE_DURATION)
    });
    if(!response.ok)return {id,state:"unavailable",latencyMs:now()-start,source:"public_status",note:"Public status endpoint did not respond successfully."};
    const body=await response.json();
    if(id==="google_cloud_status"){
      if(!Array.isArray(body))throw Error("Invalid status feed");
      const incidents=body;
      const active=incidents.filter(item=>{
        const end=Date.parse(item?.end||"");
        return !item?.end||!Number.isFinite(end)||end>now();
      });
      const unavailable=active.some(item=>item?.status_impact==="SERVICE_OUTAGE"||item?.severity==="high");
      return {id,state:active.length?(unavailable?"unavailable":"degraded"):"healthy",
        latencyMs:now()-start,source:"public_status",
        note:active.length?
          active.length+" active Google Cloud public incident"+(active.length===1?"":"s")+"; this does not verify the school Gemini key.":
          "No active incident in the Google Cloud public incident feed; school Gemini credentials are checked separately."};
    }
    const indicator=body?.status?.indicator;
    if(!["none","minor","maintenance","major","critical"].includes(indicator))throw Error("Invalid status feed");
    return {id,state:stateFromIndicator(indicator),latencyMs:now()-start,
      source:"public_status",note:"Vendor-wide status only; individual Adminerva credentials are not checked."};
  }catch{
    return {id,state:"unavailable",latencyMs:now()-start,source:"public_status",
      note:"Public status probe failed; this does not prove the Adminerva integration is down."};
  }
}
async function probeJudge0(fetcher,now){
  const start=now();let httpStatus=null;
  const observedFetch=async(url,options)=>{const response=await fetcher(url,options);httpStatus=response.status??null;return response;};
  try{
    const result=await runCompiler({language_id:62,source_code:"public class Main { public static void main(String[] args) { System.out.println(42); } }",stdin:"",cpu_time_limit:5,wall_time_limit:10},{fetchImpl:observedFetch,signal:timeoutSignal(38000)});
    const verified=result.status.id===3&&String(result.stdout||"").trim()==="42";
    return {id:"judge0_execution",state:verified?"healthy":"degraded",latencyMs:now()-start,source:"synthetic_execution",note:verified?"Synthetic Java program returned 42. Student assessment execution is not verified.":"Compiler returned a result but synthetic Java output did not match."};
  }catch(error){
    return {id:"judge0_execution",state:error.code==="resource-exhausted"?"degraded":"unavailable",latencyMs:now()-start,source:"synthetic_execution",note:"Synthetic Java execution was not confirmed"+(Number.isInteger(httpStatus)?" (last HTTP "+httpStatus+")":"")+". No student source sent."};
  }
}
async function probeServices({db,auth,fetcher=fetch,now=Date.now}){
  const probes=await Promise.all([
    (async()=>{
      const start=now();
      try{await db.doc("platform_operations/control").get();
        return {id:"firestore",state:"healthy",latencyMs:now()-start,source:"internal_read",note:"A single platform Firestore read succeeded."};
      }catch{return {id:"firestore",state:"unavailable",latencyMs:now()-start,source:"internal_read",note:"Platform Firestore read failed."};}
    })(),
    (async()=>{
      const start=now();
      try{await auth.listUsers(1);
        return {id:"firebase_auth",state:"healthy",latencyMs:now()-start,source:"admin_sdk",
          note:"Admin SDK identity list request succeeded; browser login is not probed."};
      }catch{return {id:"firebase_auth",state:"unavailable",latencyMs:now()-start,source:"admin_sdk",
        note:"Identity service request failed or lacks permission."};}
    })(),
    ...Object.keys(ENDPOINTS).map(id=>vendorProbe(id,fetcher,now)),probeJudge0(fetcher,now)
  ]);
  for(const service of SERVICE_CATALOG.filter(s=>s.category==="unmonitored"))
    probes.push({id:service.id,state:"not_monitored",latencyMs:null,source:"not_configured",note:service.source});
  return probes;
}

module.exports={createPlatformOperationsService,probeServices,vendorProbe,probeJudge0};
