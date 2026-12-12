"use strict";
// School-owned documentary evidence of historical completion. Not a registration,
// grade, certificate issuance, account grant, or authority to retire access.
const {createHash}=require("node:crypto");
const {FieldValue,FieldPath}=require("firebase-admin/firestore");
const {TenantAccessError}=require("./tenant-access.js");
const ACTIONS=new Set(["list_historical_alumni_for_person","list_historical_alumni","save_historical_alumni","review_historical_alumni"]);
const LEVELS={elementary:"Elementary",junior_high:"Junior High School",senior_high:"Senior High School",legacy_secondary:"Historical secondary (pre-K–12)"};
function deny(code,message){throw new TenantAccessError(code,message);}
const valid=value=>typeof value==="string"&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value);
function id(value){if(!valid(value))deny("invalid-argument","Invalid school record identifier.");return value;}
function field(value,label,max,min=1){const out=typeof value==="string"?value.trim():"";if(out.length<min||out.length>max)deny("invalid-argument","Review "+label+".");return out;}
function historicalDetails(input,currentYear=new Date().getUTCFullYear()){
 const level=input?.level;
 if(!Object.hasOwn(LEVELS,level))deny("invalid-argument","Choose the recorded education level.");
 const year=field(input.schoolYear,"documented school year",9),parts=/^(\d{4})-(\d{4})$/.exec(year);
 if(!parts||Number(parts[1])<1900||Number(parts[2])!==Number(parts[1])+1||Number(parts[2])>currentYear+1)deny("invalid-argument","Use the documented consecutive school years (YYYY-YYYY).");
 const outcome=input.outcome;
 if(!["graduation","completion"].includes(outcome))deny("invalid-argument","Choose the outcome exactly as recorded.");
 return {level,schoolYear:year,outcome,programName:field(input.programName,"program",120,0),sectionName:field(input.sectionName,"section",120,0),
  sourceType:field(input.sourceType,"source type",100),sourceReference:field(input.sourceReference,"document or register reference",180),recordedName:field(input.recordedName,"name on source",180)};
}
const historicalKey=(personId,level)=>createHash("sha256").update(JSON.stringify(["historical_alumni",personId,level])).digest("hex");
function conflictsWithCanonical(rows,level){
 const grades={elementary:[6],junior_high:[10],senior_high:[12],legacy_secondary:[10,12]}[level]||[];
 return rows.some(row=>{
  if(row.graduated!==true&&row.progressionType!=="graduation")return false;
  const match=/^(?:grade\s*)?(\d{1,2})$/i.exec(String(row.gradeLevel||"").trim());
  return !match||grades.includes(Number(match[1]));
 });
}
function reviewState(prior,next,confirmed){
 const transitions={recorded:["verified","archived"],verified:["recorded","archived"],archived:["recorded"]};
 if(!Object.hasOwn(transitions,prior)||!transitions[prior].includes(next))deny("failed-precondition","This evidence cannot move to that state.");
 if(next==="verified"&&confirmed!==true)deny("invalid-argument","Confirm that the authentic school source and person identity were reviewed.");
 return next;
}
function personAllowed(p,schoolId,designation){
 return p?.schoolId===schoolId&&p.kind==="student"&&["active","archived"].includes(p.status)&&p.testAccount!==true&&p.source!=="platform_test_student"&&designation?.kind!=="student";
}
function view(doc,p,active){
 const row=doc.data();return {recordId:doc.id,personId:row.personId,displayName:p.displayName||"Student",studentNumber:p.studentNumber||"",level:row.level,levelLabel:LEVELS[row.level]||"",schoolYear:row.schoolYear,
 outcome:row.outcome,programName:row.programName||"",sectionName:row.sectionName||"",sourceType:row.sourceType,sourceReference:row.sourceReference,recordedName:row.recordedName,
 state:row.state,revision:Number(row.revision)||1,currentEnrollment:active?"active_registration":"no_active_registration",accountLinked:Boolean(p.authUid)};
}
async function historicalAlumniAction({db,ctx,input,requireMembership}){
 if(ctx.platformOverride)deny("permission-denied","Actual school Registrar or School Admin membership is required.");
 const schoolId=ctx.schoolId,root="schools/"+schoolId+"/",collection=db.collection(root+"student_historical_alumni");
 await requireMembership(ref=>ref.get());
 async function basis(personId,read){
  const [person,regs]=await Promise.all([read(db.doc(root+"people/"+personId)),read(db.collection(root+"student_registrations").where("personId","==",personId).limit(501))]);
  const p=person.data();
  if(!person.exists||!personAllowed(p,schoolId,null)||regs.size===501||regs.docs.some(d=>d.data().schoolId!==schoolId||d.data().personId!==personId))return null;
  if(p.authUid){if(!valid(p.authUid))return null;const d=await read(db.doc("platform_test_accounts/"+p.authUid));if(!personAllowed(p,schoolId,d.data()))return null;}
  const registrations=regs.docs.map(d=>d.data());
  return {p,registrations,active:registrations.some(r=>r.status==="active")};
 }
 if(input.action==="list_historical_alumni"||input.action==="list_historical_alumni_for_person"){
  const own=input.action==="list_historical_alumni_for_person",personId=own?id(input.personId):null,pageSize=30;
  let query=own?collection.where("personId","==",personId):collection.where("state","==","verified");
  if(!own&&input.schoolYear){const year=field(input.schoolYear,"school year",9);if(!/^\d{4}-\d{4}$/.test(year))deny("invalid-argument","Invalid school year filter.");query=query.where("schoolYear","==",year);}
  if(!own&&input.level){if(!Object.hasOwn(LEVELS,input.level))deny("invalid-argument","Invalid level filter.");query=query.where("level","==",input.level);}
  query=query.orderBy(FieldPath.documentId()).limit(pageSize+1);
  if(input.cursor)query=query.startAfter(id(input.cursor));
  const snap=await query.get(),page=snap.docs.slice(0,pageSize);let reviewCount=0;
  const result=await Promise.all(page.map(async doc=>{
   const row=doc.data();if(row.schoolId!==schoolId||!valid(row.personId)||(own&&row.personId!==personId)||!Object.hasOwn(LEVELS,row.level)||historicalKey(row.personId,row.level)!==doc.id||!["recorded","verified","archived"].includes(row.state))return null;
   const b=await basis(row.personId,ref=>ref.get());if(!b)return null;
   const overlap=conflictsWithCanonical(b.registrations,row.level);
   if(overlap&&!own)return null;
   return {...view(doc,b.p,b.active),canonicalConflict:overlap};
  }));
  reviewCount=result.filter(row=>row===null).length;
  return {schoolId,items:result.filter(Boolean),reviewCount,nextCursor:snap.size>pageSize?page.at(-1).id:null};
 }
 const personId=id(input.personId),expected=input.expectedRevision,reason=field(input.reason,"institutional reason",500,12),saving=input.action==="save_historical_alumni";
 if(!Number.isSafeInteger(expected)||expected<0)deny("invalid-argument","Refresh the evidence revision.");
 const details=saving?historicalDetails(input.details):null,recordId=saving?historicalKey(personId,details.level):id(input.recordId),ref=collection.doc(recordId);
 if(saving&&input.recordId&&input.recordId!==recordId)deny("failed-precondition","Education level identifies the record; archive incorrect evidence and record the correct level.");
 return db.runTransaction(async tx=>{
  await requireMembership(ref=>tx.get(ref));
  const [b,stored]=await Promise.all([basis(personId,ref=>tx.get(ref)),tx.get(ref)]);
  if(!b)deny("failed-precondition","Review the school person and complete registration history first.");
  const prior=stored.exists?stored.data():null;
  if(prior&&(prior.schoolId!==schoolId||prior.personId!==personId||historicalKey(personId,prior.level)!==recordId))deny("data-loss","Historical graduation evidence ownership requires review.");
  if((Number(prior?.revision)||0)!==expected)deny("failed-precondition","Evidence changed. Reopen before saving.");
  let update;
  if(saving){
   if(prior?.state==="archived")deny("failed-precondition","Restore archived evidence before correcting it.");
   if(conflictsWithCanonical(b.registrations,details.level))deny("failed-precondition","Canonical graduation evidence for this level already exists or requires reconciliation.");
   update={...details,state:"recorded",verifiedAt:null,verifiedByUid:null};
  }else{
   if(!prior)deny("not-found","Historical evidence not found.");
   const next=reviewState(prior.state,input.state,input.confirmSourceReviewed);
   if(next==="verified"&&conflictsWithCanonical(b.registrations,prior.level))deny("failed-precondition","Canonical graduation evidence requires reconciliation before verification.");
   if(next==="verified")historicalDetails(prior);
   update={state:next,verifiedAt:next==="verified"?FieldValue.serverTimestamp():null,verifiedByUid:next==="verified"?ctx.uid:null};
  }
  const now=FieldValue.serverTimestamp(),revision=expected+1,payload={...update,schoolId,personId,revision,updatedAt:now,updatedByUid:ctx.uid};
  if(prior)tx.update(ref,payload);else tx.create(ref,{...payload,createdAt:now,createdByUid:ctx.uid});
  const history={...(prior||{}),...payload};delete history.createdAt;delete history.updatedAt;delete history.verifiedAt;
  tx.create(ref.collection("revisions").doc(String(revision)),{...history,actorUid:ctx.uid,reason,createdAt:now});
  tx.create(db.collection(root+"student_records_audit").doc(),{schoolId,personId,actorUid:ctx.uid,action:saving?"historical_alumni_evidence_saved":"historical_alumni_evidence_"+update.state,recordId,revision,reason,createdAt:now});
  return {schoolId,personId,recordId,revision,state:update.state};
 });
}
module.exports={ACTIONS,historicalAlumniAction,historicalDetails,historicalKey,conflictsWithCanonical,reviewState,personAllowed};
