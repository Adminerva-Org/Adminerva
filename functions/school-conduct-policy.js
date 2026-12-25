"use strict";
// Versioned school-owned numeric rubric, using the existing deliberation callable.
// No tenant presets, no import of historical student data.
const {createHash}=require("node:crypto");
const {FieldValue}=require("firebase-admin/firestore");
const {TenantAccessError}=require("./tenant-access.js");
const {normalizeNumericConductRubric,calculateNumericConduct}=require("./school-numeric-conduct-rubric.js");
const {validAttendanceEvidence}=require("./school-conduct-attendance-evidence.js");
const deny=(code,message)=>{throw new TenantAccessError(code,message);};
const id=v=>typeof v==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(v)&&!/^__.*__$/.test(v);
const positive=v=>Number.isSafeInteger(v)&&v>0;
const hash=(...v)=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
const countBasedEnabled=environment=>environment.ADMINERVA_ENABLE_COUNT_BASED_CONDUCT==="true";
const actions=new Set(["get_conduct_policy","save_conduct_policy_draft","approve_conduct_policy"]);
const policyRef=(db,prefix,programId,termId)=>db.doc(prefix+"conduct_policies/"+hash(programId,termId));
function canonical(v){return Array.isArray(v)?v.map(canonical):v&&typeof v==="object"?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;}
const equal=(a,b)=>JSON.stringify(canonical(a))===JSON.stringify(canonical(b));
function normalizePolicy(raw){
 const source=typeof raw?.source==="string"?raw.source.trim():"";
 if(source.length<8||source.length>300||!["zero_unexcused","perfect_attendance"].includes(raw?.zeroCountRule))deny("invalid-argument","Specify the approved source reference and zero-count interpretation.");
 const rubric=normalizeNumericConductRubric(raw.rubric);
 if(rubric.criteria.some(c=>c.kind==="verified_count"&&c.bands[0].points!==c.maximumPoints))deny("invalid-argument","The verified zero-count band must match its maximum score.");
 if(new Set(rubric.criteria.map(c=>c.label.toLowerCase())).size!==rubric.criteria.length||rubric.criteria.some(c=>c.label.length>80)||rubric.criteria.length>12||rubric.letterBands.length<2||rubric.letterBands.length>8||new Set(rubric.letterBands.map(b=>b.code.trim().toLowerCase())).size!==rubric.letterBands.length||rubric.letterBands.some(b=>b.code!==b.code.trim()))deny("invalid-argument","Use distinct labels, at most twelve criteria and at most eight letter bands for the shared conduct workspace.");
 return {source,zeroCountRule:raw.zeroCountRule,rubric};
}
function validRevision(row,scope,revision){
 if(!row||!positive(revision)||row.revision!==revision||Object.keys(scope).some(k=>row[k]!==scope[k]))return false;
 try{return equal(normalizePolicy(row),{source:row.source,zeroCountRule:row.zeroCountRule,rubric:row.rubric});}catch{return false;}
}
function validHead(row,scope){
 return Boolean(row&&Object.keys(scope).every(k=>row[k]===scope[k])&&positive(row.revision)&&positive(row.draftRevision)&&row.draftRevision<=row.revision&&(row.activeRevision===null||positive(row.activeRevision)&&row.activeRevision<=row.draftRevision));
}
async function readPinnedPolicy({db,tx,prefix,scope,revision,requireActive=false}){
 const ref=policyRef(db,prefix,scope.programId,scope.termId);
 if(requireActive){
  const head=(await tx.get(ref)).data();
  if(!head){if(revision!=null)deny("failed-precondition","No approved conduct rubric exists.");return null;}
  if(!validHead(head,scope))deny("data-loss","Conduct policy pointer requires reconciliation.");
  if(head.activeRevision===null){if(revision!=null)deny("failed-precondition","Conduct rubric is still a draft.");return null;}
  if(revision!==head.activeRevision)deny("failed-precondition","Review the current approved conduct policy revision.");
 }
 if(revision==null)return null;
 if(!positive(revision))deny("invalid-argument","Select an exact conduct policy revision.");
 const [snapshot,approval]=await Promise.all([tx.get(ref.collection("revisions").doc(String(revision))),tx.get(ref.collection("approvals").doc(String(revision)))]);
 const row=snapshot.data(),a=approval.data();
 if(!validRevision(row,scope,revision)||!a||Object.keys(scope).some(k=>a[k]!==scope[k])||a.policyRevision!==revision||!positive(a.approvalRevision)||!id(a.approvedByPersonId)||a.policyDigest!==hash(canonical(normalizePolicy(row))))deny("data-loss","Approved conduct policy revision requires reconciliation.");
 return {revision,...normalizePolicy(row)};
}
async function conductPolicyOperation({db,ctx,prefix,input,environment=process.env}){
 if(ctx.platformOverride||!ctx.roles?.includes("school_admin"))deny("permission-denied","Actual School Administrator authority required.");
 if(environment.ADMINERVA_ENABLE_DELIBERATION!=="true")deny("failed-precondition","Conduct policy rollout is not enabled.");
 const {yearId,programId,termId}=input;
 if(![yearId,programId,termId].every(id)||prefix!=="schools/"+ctx.schoolId+"/")deny("invalid-argument","Select an exact school year, program and period.");
 const scope={schoolId:ctx.schoolId,yearId,programId,termId},ref=policyRef(db,prefix,programId,termId);
 return db.runTransaction(async tx=>{
  const get=async path=>(await tx.get(db.doc(prefix+path))).data(),school=(await tx.get(db.doc("platform_schools/"+ctx.schoolId))).data(),member=await get("memberships/"+ctx.uid);
  if(!["active","pilot"].includes(school?.state)||member?.schoolId!==ctx.schoolId||member.status!=="active"||!member.roles?.includes("school_admin")||!id(member.personId))deny("permission-denied","Actual school administrator membership required.");
  const [person,year,program,term,headDoc]=await Promise.all([get("people/"+member.personId),get("academic_years/"+yearId),get("academic_programs/"+programId),get("terms/"+termId),tx.get(ref)]);
  if(person?.schoolId!==ctx.schoolId||person.kind!=="staff"||person.status!=="active"||person.authUid!==ctx.uid)deny("permission-denied","Linked school staff identity required.");
  if(![year,program,term].every(r=>r?.schoolId===ctx.schoolId&&r.status==="active")||term.yearId!==yearId||term.programId!==programId)deny("failed-precondition","Conduct policy scope unavailable.");
  const head=headDoc.data();
  if(head&&!validHead(head,scope))deny("data-loss","Conduct policy pointer requires reconciliation.");
  const draft=head?(await tx.get(ref.collection("revisions").doc(String(head.draftRevision)))).data():null;
  if(head&&!validRevision(draft,scope,head.draftRevision))deny("data-loss","Conduct draft requires reconciliation.");
  const active=head?.activeRevision==null?null:await readPinnedPolicy({db,tx,prefix,scope,revision:head.activeRevision});
  if(input.action==="get_conduct_policy")return {...scope,countBasedApprovalAvailable:countBasedEnabled(environment),revision:head?.revision||0,draft:draft?{revision:draft.revision,...normalizePolicy(draft)}:null,active};
  const reason=typeof input.reason==="string"?input.reason.trim():"";
  if(input.expectedRevision!==(head?.revision||0)||input.confirmReviewed!==true||reason.length<8||reason.length>500)deny("failed-precondition","Review the exact policy revision and document the decision.");
  const revision=(head?.revision||0)+1,stamp=FieldValue.serverTimestamp();
  let eventAction;
  if(input.action==="save_conduct_policy_draft"){
   const policy=normalizePolicy(input.policy);
   tx.create(ref.collection("revisions").doc(String(revision)),{...scope,...policy,revision,configuredByPersonId:member.personId,reason,createdAt:stamp});
   tx.set(ref,{...scope,revision,draftRevision:revision,activeRevision:head?.activeRevision??null,updatedAt:stamp});
   eventAction="conduct_policy_draft_saved";
  }else if(input.action==="approve_conduct_policy"){
   if(!head||input.expectedDraftRevision!==head.draftRevision||head.activeRevision===head.draftRevision)deny("failed-precondition","Select an unapproved current draft.");
   const policy=normalizePolicy(draft);
   if(policy.rubric.criteria.some(c=>c.kind==="verified_count")&&(!countBasedEnabled(environment)||policy.zeroCountRule!=="zero_unexcused"))deny("failed-precondition","Count-based conduct rollout and explicit zero-unexcused policy approval are required; perfect-attendance rules remain draft-only.");
   tx.create(ref.collection("approvals").doc(String(head.draftRevision)),{...scope,policyRevision:head.draftRevision,approvalRevision:revision,approvedByPersonId:member.personId,policyDigest:hash(canonical(policy)),reason,createdAt:stamp});
   tx.update(ref,{revision,activeRevision:head.draftRevision,updatedAt:stamp});
   eventAction="conduct_policy_approved";
  }else deny("invalid-argument","Unknown conduct policy action.");
  tx.create(db.collection(prefix+"class_record_audit").doc(),{...scope,revision,action:eventAction,workflow:"conduct_policy",auditSchemaVersion:1,actorUid:ctx.uid,actorPersonId:member.personId,createdAt:stamp});
  return {...scope,revision,state:eventAction};
 });
}
function numericResult(policy,marks,observed,evidence=null){
 if(!policy)deny("failed-precondition","Approved numeric conduct policy required.");
 const behavioral=policy.rubric.criteria.filter(c=>c.kind==="observed_indicators"),countBased=policy.rubric.criteria.some(c=>c.kind==="verified_count");
 if(countBased&&(!evidence||!validAttendanceEvidence(evidence,{schoolId:evidence.schoolId,yearId:evidence.yearId,programId:evidence.programId,termId:evidence.termId,sectionId:evidence.sectionId},evidence.personId,evidence.registrationId,policy)))deny("failed-precondition","Verified attendance classification is required.");
 if(!countBased&&evidence)deny("invalid-argument","Unexpected attendance evidence.");
 if(!marks||typeof marks!=="object"||Array.isArray(marks)||Object.keys(marks).length!==behavioral.length||behavioral.some(c=>!Object.hasOwn(marks,c.id)))deny("invalid-argument","Review every configured behavioral criterion.");
 if(behavioral.some(c=>!observed.some(o=>o.value===c.label&&["observed_strength","needs_support"].includes(o.observation))))deny("failed-precondition","Every behavioral criterion requires documented observation evidence.");
 const result=calculateNumericConduct(policy.rubric,{observations:marks,counts:evidence?.counts||{}});
 if(!result.complete)deny("failed-precondition","Every observable indicator must be reviewed; unknown evidence cannot be scored.");
 return {policyRevision:policy.revision,marks,result,...(evidence?{attendanceEvidence:evidence}:{}),ratings:[{value:"Overall conduct",rating:result.letter}]};
}
function numericCurrent(row,policy,observationDigest,observed,evidence=null){
 if(!row||!policy||row.policyRevision!==policy.revision||row.observationDigest!==observationDigest||!positive(row.revision)||!id(row.adviserPersonId)||!["submitted","approved","returned"].includes(row.state)||row.state==="approved"&&(!id(row.approvedByPersonId)||row.approvedByPersonId===row.adviserPersonId))return false;
 try{const calculated=numericResult(policy,row.marks,observed,evidence);return equal(calculated.result,row.result)&&equal(calculated.ratings,row.ratings)&&equal(calculated.attendanceEvidence||null,row.attendanceEvidence||null); }catch{return false;}
}
module.exports={actions,countBasedEnabled,policyRef,normalizePolicy,validRevision,validHead,readPinnedPolicy,conductPolicyOperation,equal,numericResult,numericCurrent};
