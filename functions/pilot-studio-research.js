"use strict";
/**
 * First-party pilot research telemetry. Only explicitly designated test students
 * with a verified, active school membership can contribute observations.
 * Raw source, editor text, clipboard, filenames, terminal output and grades
 * are never accepted. Events are observational and never grading evidence.
 */
const {getSchoolContext,platformAuthority,checkedSchoolId,TenantAccessError}=require("./tenant-access.js");
const {createHash}=require("node:crypto");

const EVENT_TYPES=Object.freeze(["project_open","editor_activity","run_finished","cloud_saved"]);
const RUN_MODES=Object.freeze(["console","desktop","web","python","other"]);
const RUN_OUTCOMES=Object.freeze(["success","compile_error","runtime_error","cancelled","unknown"]);
const MAX_EVENTS_PER_DAY=600;
const RETENTION_DAYS=90;
const MAX_SCHOOLS=30;
const SAMPLE_LIMIT=500;
const DAY_MS=86400000;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function deny(code,message){throw new TenantAccessError(code,message);}
function validUuid(value){return typeof value==="string"&&UUID.test(value);}
function checkedEvent(value){
  if(!value||typeof value!=="object"||Array.isArray(value))deny("invalid-argument","Research event is invalid.");
  const keys=Object.keys(value);
  if(keys.some(key=>!["eventId","sessionId","projectId","type","mode","outcome","editCount"].includes(key)))
    deny("invalid-argument","Research events accept only approved metadata.");
  if(!validUuid(value.eventId)||!validUuid(value.sessionId))
    deny("invalid-argument","Research event identifiers are invalid.");
  const projectId=String(value.projectId||"");
  if(!/^[A-Za-z0-9_-]{1,160}$/.test(projectId))
    deny("invalid-argument","Research project reference is invalid.");
  if(!EVENT_TYPES.includes(value.type))deny("invalid-argument","Research event category is invalid.");
  if(value.type==="editor_activity"){
    if(!Number.isInteger(value.editCount)||value.editCount<1||value.editCount>250||
      value.mode!==undefined||value.outcome!==undefined)
      deny("invalid-argument","Editor observations must contain only a bounded change count.");
  }else if(value.type==="run_finished"){
    if(!RUN_MODES.includes(value.mode)||!RUN_OUTCOMES.includes(value.outcome)||value.editCount!==undefined)
      deny("invalid-argument","Execution observations must contain only approved run categories.");
  }else if(value.mode!==undefined||value.outcome!==undefined||value.editCount!==undefined){
    deny("invalid-argument","This research event contains unrelated details.");
  }
  return {
    schemaVersion:1,eventId:value.eventId.toLowerCase(),sessionId:value.sessionId.toLowerCase(),
    projectId,type:value.type,
    ...(value.type==="editor_activity"?{editCount:value.editCount}:{}),
    ...(value.type==="run_finished"?{mode:value.mode,outcome:value.outcome}:{})
  };
}

function createPilotStudioResearchService({db,FieldValue,Timestamp,now=Date.now}){
  if(!db||!FieldValue||!Timestamp)throw Error("Pilot research requires Firestore dependencies.");
  const designated=data=>data?.kind==="student"&&data?.status==="active";
  async function ownPrivacy(request,input,action){
    const owner=request?.auth?.uid;
    if(request?.auth?.token?.email_verified!==true||typeof owner!=="string"||!owner||owner.includes("/"))deny("unauthenticated","Sign in with a verified account.");
    if(Object.keys(input).some(key=>!(action==="privacy_status"?["action"]:["action","enabled"]).includes(key)))deny("invalid-argument","Choose your own research preference.");
    const ref=db.doc("platform_test_accounts/"+owner);
    if(action==="privacy_status"){
      const data=(await ref.get()).data();return {designated:designated(data),enabled:designated(data)&&data.researchOptOut!==true};
    }
    if(typeof input.enabled!=="boolean")deny("invalid-argument","Choose a research preference.");
    return db.runTransaction(async tx=>{
      const current=(await tx.get(ref)).data();
      if(!designated(current))deny("permission-denied","Only active designated test accounts can change this preference.");
      // The preference does not grant, retire or change the test designation.
      tx.set(ref,{...current,researchOptOut:!input.enabled,researchPreferenceUpdatedAt:FieldValue.serverTimestamp()});
      return {designated:true,enabled:input.enabled};
    });
  }
  async function eligible(request,schoolId){
    const context=await getSchoolContext({db,request,schoolId,roles:["student"]});
    if(context.platformOverride||!context.roles.includes("student"))return {context,enabled:false};
    const designation=await db.doc("platform_test_accounts/"+context.uid).get();
    const data=designation.exists?designation.data():null;
    return {context,enabled:designated(data)&&data.researchOptOut!==true,optedOut:designated(data)&&data.researchOptOut===true};
  }
  async function record(request){
    const input=request.data||{};
    const {context,enabled,optedOut}=await eligible(request,input.schoolId);
    if(optedOut)return {recorded:false,disabled:true};
    if(!enabled)deny("permission-denied","Pilot research is restricted to designated test accounts.");
    const event=checkedEvent(input.event),day=new Date(now()).toISOString().slice(0,10),
      prefix="schools/"+context.schoolId+"/",
      eventRef=db.doc(prefix+"pilot_research_events/"+context.uid+"_"+event.eventId),
      quotaRef=db.doc(prefix+"pilot_research_quotas/"+context.uid+"_"+day);
    return db.runTransaction(async tx=>{
      const designation=(await tx.get(db.doc("platform_test_accounts/"+context.uid))).data();
      if(!designated(designation))deny("permission-denied","Pilot research is restricted to designated test accounts.");
      if(designation.researchOptOut===true)return {recorded:false,disabled:true};
      const existing=await tx.get(eventRef);
      if(existing.exists)return {recorded:true,duplicate:true};
      const quota=await tx.get(quotaRef),count=Number(quota.data()?.count)||0;
      if(count>=MAX_EVENTS_PER_DAY)deny("resource-exhausted","Pilot activity recording reached its daily safety limit.");
      const at=now();
      tx.set(quotaRef,{ownerUid:context.uid,day,count:count+1,
        updatedAt:FieldValue.serverTimestamp(),expiresAt:Timestamp.fromMillis(at+RETENTION_DAYS*DAY_MS)});
      tx.create(eventRef,{
        ...event,ownerUid:context.uid,schoolId:context.schoolId,
        collectionSource:"designated_test_account",createdAt:FieldValue.serverTimestamp(),
        expiresAt:Timestamp.fromMillis(at+RETENTION_DAYS*DAY_MS)
      });
      return {recorded:true,duplicate:false};
    });
  }
  return async request=>{
    const input=request.data||{},action=String(input.action||"status");
    if(action==="privacy_status"||action==="set_research_collection")return ownPrivacy(request,input,action);
    if(action==="status"){
      const {enabled}=await eligible(request,input.schoolId);
      return {enabled,pilotOnly:true,consentPromptRequired:false};
    }
    if(action==="record")return record(request);
    deny("invalid-argument","Unknown pilot research operation.");
  };
}

/**
 * Summarize only sanitized metadata from the bounded event sample.
 * Distinct accounts, sessions and projects here are sample coverage, never
 * whole-cohort population counts. Do not return their raw identifiers.
 */
function summarizePilotEvents(events,{now=Date.now(),since=now-30*DAY_MS}={}){
  const types={},outcomes={},modes={},participants=new Set(),sessions=new Set(),projects=new Set(),days=new Map();
  let editChanges=0,firstAt=null,lastAt=null,valid=0;
  for(const event of events){
    const row=typeof event?.data==="function"?event.data():event;
    const stamp=row?.createdAt;
    const ms=typeof stamp?.toMillis==="function"?stamp.toMillis():
      stamp instanceof Date?stamp.getTime():NaN;
    if(!Number.isFinite(ms)||ms<since||ms>now||!EVENT_TYPES.includes(row?.type))continue;
    valid++;
    types[row.type]=(types[row.type]||0)+1;
    if(typeof row.ownerUid==="string")participants.add(row.ownerUid);
    if(typeof row.sessionId==="string"&&typeof row.ownerUid==="string")
      sessions.add(row.ownerUid+":"+row.sessionId);
    if(typeof row.projectId==="string"&&typeof row.ownerUid==="string")
      projects.add(row.ownerUid+":"+row.projectId);
    if(row.type==="editor_activity"&&Number.isInteger(row.editCount))
      editChanges+=Math.max(0,Math.min(250,row.editCount));
    if(row.type==="run_finished"){
      if(RUN_OUTCOMES.includes(row.outcome))outcomes[row.outcome]=(outcomes[row.outcome]||0)+1;
      if(RUN_MODES.includes(row.mode))modes[row.mode]=(modes[row.mode]||0)+1;
    }
    const day=new Date(ms).toISOString().slice(0,10);
    days.set(day,(days.get(day)||0)+1);
    firstAt=firstAt===null?ms:Math.min(firstAt,ms);
    lastAt=lastAt===null?ms:Math.max(lastAt,ms);
  }
  return {
    events:valid,observedAccounts:participants.size,observedSessions:sessions.size,
    observedProjects:projects.size,editorChanges:editChanges,
    eventsByType:types,runsByOutcome:outcomes,runsByMode:modes,
    dailyEvents:[...days].sort(([a],[b])=>a.localeCompare(b)).map(([day,count])=>({day,count})),
    firstObservedAt:firstAt,lastObservedAt:lastAt
  };
}

const COVERAGE_OFFERINGS=8,COVERAGE_ROSTER=250;
const safeId=value=>typeof value==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(value);
function coverageCounts(personIds,identities,observed){
  const accounts=new Set(),eligible=new Set(),optedOut=new Set(),sampled=new Set();
  for(const personId of new Set(personIds)){
    const identity=identities.get(personId);
    if(!identity?.uid)continue;
    accounts.add(identity.uid);
    if(identity.designated&&identity.optedOut)optedOut.add(identity.uid);
    if(identity.designated&&!identity.optedOut){
      eligible.add(identity.uid);
      if(observed.has(identity.uid))sampled.add(identity.uid);
    }
  }
  return {rosterPeople:new Set(personIds).size,linkedActiveAccounts:accounts.size,
    designatedEnabled:eligible.size,designatedOptedOut:optedOut.size,
    designatedObservedInSample:sampled.size};
}
const RECORD_LIMIT=1000;
const ORDINARY_SOURCES=["studio_submissions","github_evidence","assessment_submissions","student_grades","class_record_period_grades"];
function ordinaryRecordCoverage(rows,{schoolId,offeringId,personIds,source,truncated=false,observedPeople=null}){
 if(truncated)return {state:"capped",limit:RECORD_LIMIT,records:null,learners:null,revisedRecords:null};
 const people=new Set(personIds),seen=new Set();let records=0,revisedRecords=0;
 for(const row of rows){
  if(row.schoolId!==schoolId||row.offeringId!==offeringId||!people.has(row.personId))continue;
  if(source==="student_grades"&&row.status!=="published")continue;
  if(source==="class_record_period_grades"&&!(Number(row.finalizationRevision)>0))continue;
  if(!["student_grades","class_record_period_grades"].includes(source)&&
    (!(Number(row.currentVersion)>0)||!["submitted","reviewed","approved","reopened"].includes(row.status)))continue;
  records++;seen.add(row.personId);
  if(!["student_grades","class_record_period_grades"].includes(source)&&Number(row.currentVersion)>1)revisedRecords++;
 }
 if(observedPeople)for(const personId of seen)observedPeople.add(personId);
 return {state:"available",limit:RECORD_LIMIT,records,learners:seen.size,revisedRecords:["student_grades","class_record_period_grades"].includes(source)?null:revisedRecords};
}
function releasedGradeCoverage(rows,{schoolId,offeringId,personIds,revision,observedPeople=null}){
 if(!Number.isSafeInteger(revision)||revision<0)return {state:"unavailable",limit:RECORD_LIMIT,records:null,learners:null,revisedRecords:null};
 if(revision===0)return {state:"available",limit:RECORD_LIMIT,records:0,learners:0,revisedRecords:null};
 return ordinaryRecordCoverage(rows.filter(row=>Number(row.finalizationRevision)===revision),{schoolId,offeringId,personIds,source:"class_record_period_grades",observedPeople});
}
async function readReleasedGradeCoverage(db,root,schoolId,offeringId,personIds,observedPeople){
 const unavailable={state:"unavailable",limit:RECORD_LIMIT,records:null,learners:null,revisedRecords:null};
 const ref=db.doc(root+"class_record_finalizations/"+offeringId),current=await ref.get();
 if(!current.exists)return releasedGradeCoverage([],{schoolId,offeringId,personIds,revision:0});
 const header=current.data();
 if(header.schoolId!==schoolId||header.offeringId!==offeringId)return unavailable;
 const revision=Number(header.releasedRevision||0);
 if(!Number.isSafeInteger(revision)||revision<0)return unavailable;
 if(!revision)return releasedGradeCoverage([],{schoolId,offeringId,personIds,revision});
 const frozen=await ref.collection("revisions").doc(String(revision)).get();
 const data=frozen.data();
 if(!frozen.exists||data.schoolId!==schoolId||data.offeringId!==offeringId||Number(data.revision)!==revision||!Array.isArray(data.personIds)||data.personIds.length!==Number(data.studentCount)||data.personIds.some(id=>!safeId(id)))return unavailable;
 const eligible=[...new Set(data.personIds)].filter(id=>personIds.includes(id));
 if(eligible.length>RECORD_LIMIT)return {...unavailable,state:"capped"};
 const refs=eligible.map(id=>db.doc(root+"class_record_period_grades/"+createHash("sha256").update(JSON.stringify([offeringId,id])).digest("hex")+"/revisions/"+revision));
 const rows=[];
 for(let i=0;i<refs.length;i+=50){
  const docs=await db.getAll(...refs.slice(i,i+50),{fieldMask:["schoolId","offeringId","personId","finalizationRevision"]});
  for(const doc of docs){if(!doc.exists)return unavailable;rows.push(doc.data());}
 }
 const confirmed=new Set();
 const result=releasedGradeCoverage(rows,{schoolId,offeringId,personIds:eligible,revision,observedPeople:confirmed});
 if(result.learners!==eligible.length||result.records!==eligible.length)return unavailable;
 for(const id of confirmed)observedPeople?.add(id);
 return result;
}
const CONSISTENCY_FIELDS=["publishedTasks","tasksWithEvidence","submittedPairs","revisedPairs","publishedGradePairs","currentEvidenceGradePairs","olderVersionGradePairs","unmatchedGradePairs","ambiguousSubmissionPairs","ambiguousGradePairs"];
const SOURCE_BY_TYPE={studio:"studio_submissions",github:"github_evidence",text:"assessment_submissions",link:"assessment_submissions"};
const emptyConsistency=state=>({state,...Object.fromEntries(CONSISTENCY_FIELDS.map(key=>[key,null]))});
function assessmentConsistency({schoolId,offeringId,personIds,tasks,rowsBySource,states}){
 const sources=["assessments","studio_submissions","github_evidence","assessment_submissions","student_grades"];
 if(sources.some(source=>!states[source]||states[source]==="unavailable"))return emptyConsistency("unavailable");
 if(sources.some(source=>states[source]==="capped"))return emptyConsistency("capped");
 const people=new Set(personIds),scope=row=>row.schoolId===schoolId&&row.offeringId===offeringId;
 const catalog=new Map(tasks.filter(row=>scope(row)&&safeId(row.id)&&row.status==="deployed"&&row.published===true&&!["archived","cancelled"].includes(row.lifecycle)&&Object.hasOwn(SOURCE_BY_TYPE,row.submissionSource)).map(row=>[row.id,row.submissionSource]));
 const pair=row=>JSON.stringify([row.taskId,row.personId]),submissions=new Map(),grades=new Map(),taskEvidence=new Set();
 const append=(map,key,row)=>map.set(key,[...(map.get(key)||[]),row]);
 for(const source of sources.slice(1,4))for(const row of rowsBySource[source]||[]){
   const type=catalog.get(row.taskId);
   if(!scope(row)||!people.has(row.personId)||!type||SOURCE_BY_TYPE[type]!==source||!safeId(row.id)||!Number.isSafeInteger(row.currentVersion)||row.currentVersion<1||!["submitted","reviewed","approved","reopened"].includes(row.status))continue;
   if(source==="assessment_submissions"&&row.submissionSource!==type)continue;
   append(submissions,pair(row),row);taskEvidence.add(row.taskId);
 }
 for(const row of rowsBySource.student_grades||[]){
   if(scope(row)&&people.has(row.personId)&&catalog.has(row.taskId)&&row.status==="published")append(grades,pair(row),row);
 }
 const result={state:"available",...Object.fromEntries(CONSISTENCY_FIELDS.map(key=>[key,0])),publishedTasks:catalog.size,tasksWithEvidence:taskEvidence.size,submittedPairs:submissions.size,publishedGradePairs:grades.size};
 for(const items of submissions.values()){
   if(items.length>1)result.ambiguousSubmissionPairs++;
   else if(items[0].currentVersion>1)result.revisedPairs++;
 }
 for(const [key,items] of grades){
   if(items.length!==1){result.ambiguousGradePairs++;continue;}
   const grade=items[0],evidence=submissions.get(key)||[];
   if(evidence.length>1)continue;
   const row=evidence[0],type=catalog.get(grade.taskId);
   if(!row||grade.evidenceType!==type||grade.submissionId!==row.id||grade.studentUid!==row.studentUid||!Number.isSafeInteger(grade.submissionVersion)||grade.submissionVersion<1||grade.submissionVersion>row.currentVersion){result.unmatchedGradePairs++;continue;}
   if(grade.submissionVersion===row.currentVersion)result.currentEvidenceGradePairs++;
   else result.olderVersionGradePairs++;
 }
 return result;
}
// The configured invitation is a bounded availability window, not proof of
// approved research dates or an effective-dated participant roster.
const PERIOD_SOURCES=["studio_submissions","github_evidence","assessment_submissions","student_grades"];
function invitationEvidenceWindow(config,now){
 const start=config.startsAt,end=config.endsAt;
 if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<=0||end<=start||!Number.isSafeInteger(now))return {state:"unavailable",start:null,end:null,observedThrough:null};
 return {state:now<=start?"not_started":"available",start,end,observedThrough:Math.max(start,Math.min(now,end))};
}
// Optional UTC dates select an availability review, not a new study or consent record.
function reviewEvidenceWindow(input,config,now){
 if(input.evidenceStart===undefined&&input.evidenceEnd===undefined)return {...invitationEvidenceWindow(config,now),kind:"invitation"};
 const parse=value=>{if(typeof value!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(value))return NaN;const at=Date.parse(value+"T00:00:00Z");return Number.isFinite(at)&&new Date(at).toISOString().slice(0,10)===value?at:NaN;};
 const start=parse(input.evidenceStart),end=parse(input.evidenceEnd);
 if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<=0||end<=start||end-start>366*DAY_MS||start>now)deny("invalid-argument","Choose valid UTC dates spanning at most 366 days, with start no later than today and exclusive end after start.");
 return {...invitationEvidenceWindow({startsAt:start,endsAt:end},now),kind:"custom"};
}
const emptyPeriod=state=>({state,matchingRecords:null,learners:null,datedRecords:null,unknownTimestampRecords:null});
function invitationPeriodCoverage(rows,{schoolId,offeringId,personIds,source,window,state,observedPeople}){
 if(state!=="available")return emptyPeriod(state==="capped"?"capped":"unavailable");
 if(window.state!=="available")return emptyPeriod(window.state);
 const people=new Set(personIds),seen=new Set();let matchingRecords=0,datedRecords=0,unknownTimestampRecords=0;
 for(const row of rows){
   if(row.schoolId!==schoolId||row.offeringId!==offeringId||!people.has(row.personId))continue;
   if(source==="student_grades"?row.status!=="published":!Number.isSafeInteger(row.currentVersion)||row.currentVersion<1||!["submitted","reviewed","approved","reopened"].includes(row.status))continue;
   // Parent createdAt records initial creation, not last resubmission.
   // publishedAt is the currently recorded publication, not every publication.
   const stamp=source==="student_grades"?row.publishedAt:row.createdAt;
   const at=stamp?.toMillis?.();
   if(!Number.isSafeInteger(at)||at<=0){unknownTimestampRecords++;continue;}
   datedRecords++;
   if(at>=window.start&&at<window.observedThrough){matchingRecords++;seen.add(row.personId);}
 }
 for(const id of seen)observedPeople?.add(id);
 return {state:"available",matchingRecords,learners:seen.size,datedRecords,unknownTimestampRecords};
}
function cohortPeriodCoverage(offerings,observedBySource){
 const result={};
 for(const source of PERIOD_SOURCES){
   const rows=offerings.map(row=>row[source]),available=rows.filter(row=>row?.state==="available");
   const state=rows.some(row=>!row||row.state==="unavailable")?"unavailable":rows.some(row=>row.state==="capped")?"capped":rows.some(row=>row.state==="not_started")?"not_started":rows.length?"available":"unavailable";
   const complete=state==="available"&&available.length===rows.length;
   result[source]={...(complete?{state,matchingRecords:rows.reduce((n,row)=>n+row.matchingRecords,0),learners:observedBySource.get(source)?.size||0,datedRecords:rows.reduce((n,row)=>n+row.datedRecords,0),unknownTimestampRecords:rows.reduce((n,row)=>n+row.unknownTimestampRecords,0)}:emptyPeriod(state)),availableOfferings:available.length,totalOfferings:rows.length};
 }
 return result;
}
async function ordinaryOfferingCoverage(db,root,schoolId,offeringId,personIds,observedBySource,window,periodPeople){
 const result={},rowsBySource={},states={};
 for(const source of ORDINARY_SOURCES){
  try{
   if(source==="class_record_period_grades"){result[source]=await readReleasedGradeCoverage(db,root,schoolId,offeringId,personIds,observedBySource.get(source));continue;}
   const snap=await db.collection(root+source).where("offeringId","==",offeringId)
    .select("schoolId","offeringId","personId","status","currentVersion","taskId","studentUid","submissionSource","evidenceType","submissionId","submissionVersion","createdAt","publishedAt").limit(RECORD_LIMIT+1).get();
   const rows=snap.docs.map(doc=>({...doc.data(),id:doc.id}));
   result[source]=ordinaryRecordCoverage(rows,{schoolId,offeringId,personIds,source,truncated:snap.size>RECORD_LIMIT,observedPeople:observedBySource.get(source)});
   states[source]=result[source].state;rowsBySource[source]=rows;
  }catch{result[source]={state:"unavailable",limit:RECORD_LIMIT,records:null,learners:null,revisedRecords:null};states[source]="unavailable";}
 }
 let tasks=[];
 try{
   const snap=await db.collection(root+"assessments").where("offeringId","==",offeringId).select("schoolId","offeringId","status","published","lifecycle","submissionSource").limit(RECORD_LIMIT+1).get();
   states.assessments=snap.size>RECORD_LIMIT?"capped":"available";tasks=snap.docs.map(doc=>({...doc.data(),id:doc.id}));
 }catch{states.assessments="unavailable";}
 const period=Object.fromEntries(PERIOD_SOURCES.map(source=>[source,invitationPeriodCoverage(rowsBySource[source]||[],{schoolId,offeringId,personIds,source,window,state:states[source],observedPeople:periodPeople.get(source)})]));
 return {coverage:result,consistency:assessmentConsistency({schoolId,offeringId,personIds,tasks,rowsBySource,states}),period};
}
// Only aggregate counts leave the server. A single missing or capped offering makes the
// corresponding cohort total unknown; never sum per-offering learner counts.
function cohortAcademicCoverage(offerings,observedBySource){
 const result={};
 for(const source of ORDINARY_SOURCES){
  const rows=offerings.map(offering=>offering[source]);
  const available=rows.filter(row=>row?.state==="available");
  const state=rows.some(row=>!row||row.state==="unavailable")?"unavailable":rows.some(row=>row.state==="capped")?"capped":"available";
  const complete=rows.length>0&&state==="available"&&available.length===rows.length;
  const revisions=complete&&rows.every(row=>Number.isSafeInteger(row.revisedRecords));
  result[source]={state:complete?"available":state==="available"?"unavailable":state,limit:RECORD_LIMIT,
    records:complete?rows.reduce((sum,row)=>sum+row.records,0):null,
    learners:complete?(observedBySource.get(source)?.size||0):null,
    revisedRecords:revisions?rows.reduce((sum,row)=>sum+row.revisedRecords,0):null,
    availableOfferings:available.length,totalOfferings:rows.length};
 }
 return result;
}
function operationalAccountCoverage(personIds,identities,diagnostics,preferences,cutoff){
 const uids=new Set(personIds.map(id=>identities.get(id)?.uid).filter(Boolean));
 let diagnosticAccounts=0,browserDiagnosticsOff=0,optionalActivityEnabled=0;
 for(const uid of uids){
  const d=diagnostics.get(uid),pref=preferences.get(uid);
  const at=d?.updatedAt?.toMillis?.()||0;
  if(d?.ownerUid===uid&&at>=cutoff-30*DAY_MS&&at<=cutoff)diagnosticAccounts++;
  if(d?.ownerUid===uid&&d.browserCollectionEnabled===false)browserDiagnosticsOff++;
  if(pref?.ownerUid===uid&&pref.enabled===true)optionalActivityEnabled++;
 }
 return {linkedAccounts:uids.size,diagnosticAccounts,browserDiagnosticsOff,optionalActivityEnabled};
}
// Optional metadata sources must never conceal verified academic availability.
async function optionalCoverage(read){
 try{return {state:"available",value:await read()};}catch{return {state:"unavailable",value:null};}
}
function boundedCount(value){
 return Number.isSafeInteger(value)&&value>=0?value:null;
}
function coverageRoster(snap,schoolId,offeringId){
 const people=new Set();let invalidRows=0,duplicateRows=0;
 for(const doc of snap.docs){
  const row=doc.data();
  if(row.status!=="active")continue;
  if(row.schoolId!==schoolId||row.offeringId!==offeringId||!safeId(row.personId)){invalidRows++;continue;}
  if(people.has(row.personId))duplicateRows++;
  people.add(row.personId);
 }
 return {people:[...people],invalidRows,duplicateRows};
}
function availabilityCounts(personIds,identities,diagnostics,preferences,cutoff){
 const result=operationalAccountCoverage(personIds,identities,diagnostics.value||new Map(),preferences.value||new Map(),cutoff);
 return {...result,diagnosticState:diagnostics.state,preferenceState:preferences.state,
  diagnosticAccounts:diagnostics.state==="available"?result.diagnosticAccounts:null,
  browserDiagnosticsOff:diagnostics.state==="available"?result.browserDiagnosticsOff:null,
  optionalActivityEnabled:preferences.state==="available"?result.optionalActivityEnabled:null};
}
async function researchCoverage({db,request,authority,now}){
  const input=request.data||{};
  if(Object.keys(input).some(key=>!["action","schoolId","reason","evidenceStart","evidenceEnd"].includes(key)))deny("invalid-argument","Choose one school for the coverage check.");
  const schoolId=checkedSchoolId(input.schoolId),reason="Routine cohort evidence availability review";
  const root="schools/"+schoolId+"/",school=await db.doc("platform_schools/"+schoolId).get();
  if(!school.exists||!["active","pilot"].includes(school.data().state))deny("not-found","Choose an active school.");
  const config=(await db.doc(root+"research_studies/home_invitation").get()).data();
  if(!config||config.authorizationConfirmed!==true||!Array.isArray(config.offeringIds)||!config.offeringIds.length)
    return {state:"not_configured",schoolId};
  const until=now(),reviewWindow=reviewEvidenceWindow(input,config,until);
  const ids=[...new Set(config.offeringIds)];
  if(ids.length>COVERAGE_OFFERINGS||ids.some(id=>!safeId(id)))deny("resource-exhausted","This invitation requires a paginated coverage audit.");
  const [offerings,rosters]=await Promise.all([
    Promise.all(ids.map(id=>db.doc(root+"course_offerings/"+id).get())),
    Promise.all(ids.map(id=>db.collection(root+"enrollments").where("offeringId","==",id).where("status","==","active").limit(COVERAGE_ROSTER+1).get()))
  ]);
  if(rosters.some(s=>s.size>COVERAGE_ROSTER))deny("resource-exhausted","Class roster coverage exceeds the supported audit limit.");
  if(offerings.some(doc=>!doc.exists||doc.data().schoolId!==schoolId))deny("failed-precondition","Configured class ownership requires review.");
  const rosterChecks=rosters.map((snap,i)=>coverageRoster(snap,schoolId,ids[i]));
  const personLists=rosterChecks.map(row=>row.people);
  const peopleIds=[...new Set(personLists.flat())];
  if(peopleIds.length>COVERAGE_ROSTER)deny("resource-exhausted","Cohort exceeds 250 unique students; narrow or paginate the audit.");
  async function getMany(paths){
    const result=[];
    for(let i=0;i<paths.length;i+=50)result.push(...await db.getAll(...paths.slice(i,i+50).map(path=>db.doc(path))));
    return result;
  }
  const people=await getMany(peopleIds.map(id=>root+"people/"+id));
  const candidates=people.filter(d=>d.exists&&d.data().schoolId===schoolId&&d.data().kind==="student"&&d.data().status==="active"&&safeId(d.data().authUid));
  const uids=[...new Set(candidates.map(d=>d.data().authUid))];
  const [members,designationRead]=await Promise.all([getMany(uids.map(uid=>root+"memberships/"+uid)),optionalCoverage(()=>getMany(uids.map(uid=>"platform_test_accounts/"+uid)))]);
  const memberMap=new Map(members.map(d=>[d.id,d.data()])),designationMap=new Map((designationRead.value||[]).map(d=>[d.id,d.data()]));
  const identities=new Map();
  for(const person of candidates){
    const uid=person.data().authUid,member=memberMap.get(uid),designation=designationMap.get(uid);
    if(member?.schoolId!==schoolId||member.personId!==person.id||member.status!=="active"||!Array.isArray(member.roles)||!member.roles.includes("student"))continue;
    identities.set(person.id,{uid,designated:designation?.kind==="student"&&designation?.status==="active",optedOut:designation?.researchOptOut===true});
  }
  const since=until-30*DAY_MS;
  const query=db.collection(root+"pilot_research_events").where("createdAt",">=",new Date(since)).where("createdAt","<=",new Date(until));
  const sampleRead=await optionalCoverage(()=>query.orderBy("createdAt","desc").limit(SAMPLE_LIMIT+1).get()),sample=sampleRead.value;
  const observed=new Set((sample?.docs||[]).slice(0,SAMPLE_LIMIT).map(d=>d.data()).filter(row=>row.schoolId===schoolId&&row.collectionSource==="designated_test_account"&&EVENT_TYPES.includes(row.type)&&safeId(row.ownerUid)).map(row=>row.ownerUid));
  const linkedUids=[...new Set([...identities.values()].map(row=>row.uid))];
  const readMap=async paths=>new Map((await getMany(paths)).filter(d=>d.exists).map(d=>[d.id,d.data()]));
  const [diagnostics,preferences]=await Promise.all([optionalCoverage(()=>readMap(linkedUids.map(uid=>"platform_account_diagnostics/"+uid))),optionalCoverage(()=>readMap(linkedUids.map(uid=>"activity_preferences/"+uid)))]);
  const activePeople=new Set(people.filter(doc=>doc.exists&&doc.data().schoolId===schoolId&&doc.data().kind==="student"&&doc.data().status==="active").map(doc=>doc.id));
  const summarize=personIds=>{
    const counts=coverageCounts(personIds,identities,observed);
    return {...counts,activeDirectoryStudents:personIds.filter(id=>activePeople.has(id)).length,unverifiedPersonReferences:personIds.filter(id=>!activePeople.has(id)).length,
      designationState:designationRead.state,sampleState:sampleRead.state,
      designatedEnabled:designationRead.state==="available"?counts.designatedEnabled:null,
      designatedOptedOut:designationRead.state==="available"?counts.designatedOptedOut:null,
      designatedObservedInSample:designationRead.state==="available"&&sampleRead.state==="available"?counts.designatedObservedInSample:null,
      operational:availabilityCounts(personIds,identities,diagnostics,preferences,until)};
  };
  const ordinary=[],observedBySource=new Map(ORDINARY_SOURCES.map(source=>[source,new Set()]));
  const invitationWindow=invitationEvidenceWindow(config,until),periodPeople=new Map(PERIOD_SOURCES.map(source=>[source,new Set()]));
  // Read only narrow metadata; retain deduplication sets inside this request, never export identities.
  for(let i=0;i<ids.length;i++)ordinary.push(await ordinaryOfferingCoverage(db,root,schoolId,ids[i],personLists[i].filter(id=>activePeople.has(id)),observedBySource,reviewWindow,periodPeople));
  const result={state:"available",schoolId,generatedAt:until,windowStart:since,windowEnd:until,invitationWindow,reviewWindow,
    scheduledStart:Number.isFinite(config.startsAt)?config.startsAt:null,scheduledEnd:Number.isFinite(config.endsAt)?config.endsAt:null,
    invitationEnabled:config.enabled===true,studyId:safeId(config.studyId)?config.studyId:null,waveId:safeId(config.waveId)?config.waveId:null,
    sampleState:sampleRead.state,sampleEvents:sample?Math.min(sample.size,SAMPLE_LIMIT):null,sampleTruncated:sample?sample.size>SAMPLE_LIMIT:null,sampleLimit:SAMPLE_LIMIT,
    cohort:{...summarize(peopleIds),academicCoverage:cohortAcademicCoverage(ordinary.map(row=>row.coverage),observedBySource),datedPeriodCoverage:cohortPeriodCoverage(ordinary.map(row=>row.period),periodPeople),invalidRosterRows:rosterChecks.reduce((n,row)=>n+row.invalidRows,0),duplicateRosterRows:rosterChecks.reduce((n,row)=>n+row.duplicateRows,0)},
    offerings:offerings.map((doc,i)=>({label:String(doc.data().displayName||doc.data().name||doc.data().title||("Configured class "+(i+1))).slice(0,140),active:doc.data().status==="active",...summarize(personLists[i]),invalidRosterRows:rosterChecks[i].invalidRows,duplicateRosterRows:rosterChecks[i].duplicateRows,academicCoverage:ordinary[i].coverage,assessmentConsistency:ordinary[i].consistency,datedPeriodCoverage:ordinary[i].period})),
    note:"Ordinary enrolled learners are the cohort. Academic coverage counts current canonical records for selected offerings and verified active directory students referenced by active class relationships; not a date-limited study dataset or a consented participant list. Unverified person references and invalid/duplicate roster rows are reported separately. Cohort learner counts are deduplicated across offerings; record totals count separate offering records, not unique tasks. A capped or unavailable offering makes the corresponding cohort total unknown. Assessment consistency covers currently published, non-archived/non-cancelled canonical tasks and current roster learner-task pairs; it is not assignment completion or a historical study denominator. Matching metadata is not an immutable-version or score audit; older/ambiguous/unmatched grade references require school-authorized review, not automatic correction. Dated coverage separately counts existing submission parents created and current published-grade timestamps within the selected review interval (configured invitation by default, or explicit UTC dates) up to the snapshot, using [start,end) bounds; unknown timestamps are reported separately. It does not count all revisions/publications, withdrawn grades, historical rosters or prove research participation. Historical/legacy-only evidence may be absent; legacy custody/projection needs its own verified school-authorized reconciliation and is not inferred from root legacy collections. Diagnostic account availability is platform-wide, not class-attributed activity; optional activity preference is not proof of event collection or study consent. Designated test telemetry is separate. No raw grades, student identities, research codes or survey responses are returned."};
  await db.collection("platform_operations_audit").doc().set({action:"research_coverage_read",actorUid:authority.uid,schoolId,reason,reviewWindowKind:reviewWindow.kind,reviewWindowStart:reviewWindow.start,reviewWindowEnd:reviewWindow.end,createdAt:new Date(until)});
  return result;
}
async function platformPilotResearchOverview({db,request,now=Date.now}){
  const authority=await platformAuthority({db,request});
  if(!authority.platformAdmin)deny("permission-denied","Platform Administrator access is required.");
  if(request.data?.action==="research_coverage")return researchCoverage({db,request,authority,now});
  const schools=await db.collection("platform_schools").limit(MAX_SCHOOLS+1).get();
  if(schools.size>MAX_SCHOOLS)
    deny("resource-exhausted","The school registry exceeds pilot overview limits; add pagination before reporting.");
  const visible=schools.docs.filter(doc=>["draft","pilot","active"].includes(doc.data()?.state));
  const cutoff=now(),since=cutoff-30*DAY_MS;
  const results=[];
  for(const school of visible){
    const prefix="schools/"+school.id+"/";
    const names=["people","memberships","enrollments","assessments","studio_submissions","github_evidence","student_grades"];
    const counts=await Promise.all(names.map(name=>optionalCoverage(async()=>boundedCount((await db.collection(prefix+name).count().get()).data()?.count))));
    // The total is an exact count of the 30-day event window. Detailed process
    // statistics use a bounded recent sample and expose its coverage explicitly.
    const events=db.collection(prefix+"pilot_research_events")
      .where("createdAt",">=",new Date(since))
      .where("createdAt","<=",new Date(cutoff));
    const [totalRead,sampleRead]=await Promise.all([
      optionalCoverage(async()=>boundedCount((await events.count().get()).data()?.count)),
      optionalCoverage(()=>events.orderBy("createdAt","desc").limit(SAMPLE_LIMIT+1).get())
    ]);
    const totalEvents=totalRead.value;
    const sample=sampleRead.value?summarizePilotEvents(sampleRead.value.docs.slice(0,SAMPLE_LIMIT),{since,now:cutoff}):null;
    const truncated=totalEvents!==null&&sample?totalEvents>sample.events:null;
    results.push({
      schoolId:school.id,schoolName:String(school.data()?.displayName||school.id).slice(0,120),
      schoolState:school.data()?.state,counts:Object.fromEntries(names.map((name,index)=>[name,counts[index].value])),
      pilotSample:{
        windowDays:30,limit:SAMPLE_LIMIT,truncated,totalEvents,totalState:totalEvents===null?"unavailable":"available",sampleState:sampleRead.state,
        coveragePercent:totalEvents===null||!sample||sample.events>totalEvents?null:totalEvents>0?Math.round(sample.events/totalEvents*10000)/100:100,
        ...(sample||{})
      }
    });
  }
  // Legacy flat collections predate canonical school records. Report them
  // separately: some identities and assessments already project into V4.
  const legacyNames=["students","assessments","student_grades","student_submissions","assessment_evidence","activity_events"];
  const legacyValues=await Promise.all(legacyNames.map(name=>optionalCoverage(async()=>boundedCount((await db.collection(name).count().get()).data()?.count))));
  return {generatedAt:cutoff,schools:results,scope:"aggregate_only",
    legacySourceCounts:Object.fromEntries(legacyNames.map((name,index)=>[name,legacyValues[index].value])),
    note:"School and legacy source totals are counted separately because historical data can overlap with canonical projections. Pilot event totals use exact 30-day counts. Detailed process distributions are bounded to a recent 500-event sample per school with explicit coverage. No code, grades, names or participant identifiers are returned."};
}

async function cleanupPilotResearch({db,Timestamp,now=Date.now,maxPerSchool=400}){
  let removed=0,truncated=false,lastSchool=null;
  do{
    let schoolQuery=db.collection("platform_schools").orderBy("__name__").limit(MAX_SCHOOLS);
    if(lastSchool)schoolQuery=schoolQuery.startAfter(lastSchool);
    const schools=await schoolQuery.get();
    for(const school of schools.docs){
      for(const collectionName of ["pilot_research_events","pilot_research_quotas"]){
        const query=db.collection("schools/"+school.id+"/"+collectionName)
          .where("expiresAt","<=",Timestamp.fromMillis(now())).limit(maxPerSchool);
        const expired=await query.get();
        if(!expired.empty){
          for(let offset=0;offset<expired.docs.length;offset+=400){
            const batch=db.batch();
            for(const item of expired.docs.slice(offset,offset+400))batch.delete(item.ref);
            await batch.commit();
          }
          removed+=expired.size;
          if(expired.size===maxPerSchool)truncated=true;
        }
      }
    }
    if(schools.size<MAX_SCHOOLS)break;
    lastSchool=schools.docs.at(-1);
  }while(lastSchool);
  return {removed,truncated};
}

module.exports={
  EVENT_TYPES,RUN_MODES,RUN_OUTCOMES,MAX_EVENTS_PER_DAY,RETENTION_DAYS,checkedEvent,summarizePilotEvents,
  createPilotStudioResearchService,platformPilotResearchOverview,cleanupPilotResearch,coverageCounts,ordinaryRecordCoverage,operationalAccountCoverage,releasedGradeCoverage,optionalCoverage,coverageRoster,availabilityCounts,boundedCount,cohortAcademicCoverage,assessmentConsistency,invitationEvidenceWindow,reviewEvidenceWindow,invitationPeriodCoverage,cohortPeriodCoverage
};
