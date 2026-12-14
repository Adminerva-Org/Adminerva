"use strict";
// Inactive exact-table candidate revisions belong to an existing grading scheme.
// No candidate is eligible for ordinary policy resolution or subject assignment.
const {createHash}=require("node:crypto");
const {FieldValue}=require("firebase-admin/firestore");
const {TenantAccessError}=require("./tenant-access.js");
const {normalizeAcademicTable}=require("./school-academic-transmutation.js");
const deny=(code,message)=>{throw new TenantAccessError(code,message);};
const id=v=>typeof v==="string"&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(v);
const positive=v=>Number.isSafeInteger(v)&&v>0;
const actions=new Set(["get_exact_scheme_candidate","save_exact_scheme_candidate","approve_exact_scheme_candidate"]);
function normalizeCandidate(input,scheme,cleanSettings){
 const source=typeof input?.source==="string"?input.source.trim():"";
 if(source.length<8||source.length>300)deny("invalid-argument","Identify the institutional source, edition and section.");
 let academicTable;try{academicTable=normalizeAcademicTable(input.academicTable);}catch{deny("invalid-argument","Provide a complete valid exact transmutation table.");}
 const settings=cleanSettings(scheme.settings);
 const weights=settings.categoryWeights;
 if(!weights.length||weights.reduce((sum,row)=>sum+Math.round(row.weight*1000),0)!==100000)deny("failed-precondition","The base scheme must have complete category weights.");
 return {source,academicTable,categoryWeights:weights,baseComputation:settings.gradeComputation,applicability:scheme.applicability||{}};
}
function canonical(value){return Array.isArray(value)?value.map(canonical):value&&typeof value==="object"?Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])])):value;}
const digest=(scope,revision,policy)=>createHash("sha256").update(JSON.stringify(canonical([scope,revision,policy]))).digest("hex");
function validHead(row,scope){
 return !!row&&Object.keys(scope).every(k=>row[k]===scope[k])&&positive(row.revision)&&positive(row.draftRevision)&&row.draftRevision<=row.revision&&(row.approvedRevision===null||positive(row.approvedRevision)&&row.approvedRevision<=row.draftRevision);
}
function validDraft(row,scope,revision){
 if(!row||Object.keys(scope).some(k=>row[k]!==scope[k])||row.revision!==revision||!positive(revision)||!positive(row.baseSchemeRevision)||!id(row.configuredByPersonId)||!row.policy)return false;
 try{return row.digest===digest({...scope,baseSchemeRevision:row.baseSchemeRevision},revision,row.policy)&&JSON.stringify(canonical(normalizeAcademicTable(row.policy.academicTable)))===JSON.stringify(canonical(row.policy.academicTable));}catch{return false;}
}
function validApproval(a,row,scope){
 return !!a&&!!row&&Object.keys(scope).every(k=>a[k]===scope[k])&&a.policyRevision===row.revision&&a.baseSchemeRevision===row.baseSchemeRevision&&a.policyDigest===row.digest&&positive(a.approvalRevision)&&a.approvalRevision>row.revision&&id(a.approvedByPersonId)&&a.approvedByPersonId!==row.configuredByPersonId;
}
async function exactSchemeOperation({db,ctx,prefix,input,cleanSettings,environment=process.env}){
 if(ctx.platformOverride||!ctx.roles?.includes("school_admin"))deny("permission-denied","Actual School Administrator authority required.");
 if(environment.ADMINERVA_ENABLE_EXACT_SCHEME_CANDIDATES!=="true")deny("failed-precondition","Exact grading policy candidate review is not enabled.");
 if(prefix!=="schools/"+ctx.schoolId+"/"||!id(input.schemeId)||!actions.has(input.action))deny("invalid-argument","Choose an exact school grading scheme.");
 const scope={schoolId:ctx.schoolId,schemeId:input.schemeId},schemeRef=db.doc(prefix+"grading_schemes/"+input.schemeId),ref=schemeRef.collection("exact_table_candidate").doc("current");
 return db.runTransaction(async tx=>{
  const [schoolDoc,memberDoc,schemeDoc,headDoc]=await Promise.all([tx.get(db.doc("platform_schools/"+ctx.schoolId)),tx.get(db.doc(prefix+"memberships/"+ctx.uid)),tx.get(schemeRef),tx.get(ref)]);
  const member=memberDoc.data(),scheme=schemeDoc.data(),head=headDoc.data();
  if(!["active","pilot"].includes(schoolDoc.data()?.state)||member?.schoolId!==ctx.schoolId||member.status!=="active"||!member.roles?.includes("school_admin")||!id(member.personId))deny("permission-denied","Active school administrator membership required.");
  const person=(await tx.get(db.doc(prefix+"people/"+member.personId))).data();
  if(person?.schoolId!==ctx.schoolId||person.kind!=="staff"||person.status!=="active"||person.authUid!==ctx.uid)deny("permission-denied","Linked staff identity required.");
  if(scheme?.schoolId!==ctx.schoolId||scheme.status!=="active"||!positive(scheme.revision))deny("failed-precondition","Active school grading scheme required.");
  if(head&&!validHead(head,scope))deny("data-loss","Candidate pointer requires reconciliation.");
  const readDraft=async revision=>{const row=(await tx.get(ref.collection("revisions").doc(String(revision)))).data();if(!validDraft(row,scope,revision))deny("data-loss","Candidate revision requires reconciliation.");return row;};
  const draft=head?await readDraft(head.draftRevision):null;
  let approved=null;
  if(head?.approvedRevision!=null){
   const row=head.approvedRevision===head.draftRevision?draft:await readDraft(head.approvedRevision);
   const receipt=(await tx.get(ref.collection("approvals").doc(String(head.approvedRevision)))).data();
   if(!validApproval(receipt,row,scope)||receipt.approvalRevision>head.revision)deny("data-loss","Candidate approval requires reconciliation.");
   approved={revision:row.revision,baseSchemeRevision:row.baseSchemeRevision,policy:row.policy,digest:row.digest,approvalRevision:receipt.approvalRevision,stale:row.baseSchemeRevision!==scheme.revision};
  }
  const project=row=>row?{revision:row.revision,baseSchemeRevision:row.baseSchemeRevision,policy:row.policy,digest:row.digest,stale:row.baseSchemeRevision!==scheme.revision,canApprove:row.configuredByPersonId!==member.personId&&row.baseSchemeRevision===scheme.revision&&head.approvedRevision!==row.revision}:null;
  if(input.action==="get_exact_scheme_candidate")return {...scope,revision:head?.revision||0,baseSchemeRevision:scheme.revision,draft:project(draft),approved,assignable:false};
  const reason=typeof input.reason==="string"?input.reason.trim():"";
  if(input.expectedRevision!==(head?.revision||0)||input.expectedSchemeRevision!==scheme.revision||input.confirmReviewed!==true||reason.length<8||reason.length>500)deny("failed-precondition","Review the current candidate and base scheme, then document the decision.");
  const revision=(head?.revision||0)+1,stamp=FieldValue.serverTimestamp();
  let action,policyRevision;
  if(input.action==="save_exact_scheme_candidate"){
   const policy=normalizeCandidate(input.policy,scheme,cleanSettings),row={...scope,baseSchemeRevision:scheme.revision,revision,policy,configuredByPersonId:member.personId,reason,createdAt:stamp};
   row.digest=digest({...scope,baseSchemeRevision:scheme.revision},revision,policy);
   tx.create(ref.collection("revisions").doc(String(revision)),row);
   tx.set(ref,{...scope,revision,draftRevision:revision,approvedRevision:head?.approvedRevision??null,updatedAt:stamp});
   action="exact_scheme_candidate_saved";policyRevision=revision;
  }else{
   if(!draft||draft.baseSchemeRevision!==scheme.revision||head.approvedRevision===draft.revision||input.expectedDraftRevision!==draft.revision||input.expectedDigest!==draft.digest)deny("failed-precondition","Review the current unchanged draft before approving.");
   if(draft.configuredByPersonId===member.personId)deny("permission-denied","An independent school administrator must approve the candidate.");
   const normalized=normalizeCandidate(draft.policy,scheme,cleanSettings);
   if(digest({...scope,baseSchemeRevision:scheme.revision},draft.revision,normalized)!==draft.digest)deny("data-loss","Base policy evidence changed.");
   tx.create(ref.collection("approvals").doc(String(draft.revision)),{...scope,baseSchemeRevision:scheme.revision,policyRevision:draft.revision,approvalRevision:revision,approvedByPersonId:member.personId,policyDigest:draft.digest,reason,createdAt:stamp});
   tx.update(ref,{revision,approvedRevision:draft.revision,updatedAt:stamp});
   action="exact_scheme_candidate_approved";policyRevision=draft.revision;
  }
  tx.create(db.collection(prefix+"grading_scheme_audit").doc(),{...scope,action,revision,policyRevision,baseSchemeRevision:scheme.revision,actorUid:ctx.uid,actorPersonId:member.personId,reason,createdAt:stamp});
  return {...scope,revision,policyRevision,state:action,assignable:false};
 });
}
// Re-read immutable approval and current base scheme in the caller's transaction.
// This is a read-only handoff; neither the candidate nor the active assignment is changed.
async function readApprovedExactCandidate({db,tx,prefix,schoolId,schemeId,scheme,expectedCandidateRevision,expectedCandidateDigest,cleanSettings}){
 if(prefix!=="schools/"+schoolId+"/"||!id(schemeId)||scheme?.schoolId!==schoolId||scheme.status!=="active"||!positive(scheme.revision)||!positive(expectedCandidateRevision)||typeof expectedCandidateDigest!=="string"||!expectedCandidateDigest)deny("invalid-argument","Review an exact approved school scheme candidate.");
 const scope={schoolId,schemeId},ref=db.doc(prefix+"grading_schemes/"+schemeId).collection("exact_table_candidate").doc("current");
 const head=(await tx.get(ref)).data();
 if(!validHead(head,scope)||head.approvedRevision!==expectedCandidateRevision)deny("failed-precondition","The approved candidate changed or is unavailable.");
 const [draftDoc,approvalDoc]=await Promise.all([tx.get(ref.collection("revisions").doc(String(expectedCandidateRevision))),tx.get(ref.collection("approvals").doc(String(expectedCandidateRevision)))]);
 const row=draftDoc.data(),receipt=approvalDoc.data();
 if(!validDraft(row,scope,expectedCandidateRevision)||!validApproval(receipt,row,scope)||receipt.approvalRevision>head.revision)deny("data-loss","Approved candidate evidence requires reconciliation.");
 if(row.baseSchemeRevision!==scheme.revision||row.digest!==expectedCandidateDigest)deny("failed-precondition","The candidate or its base scheme changed. Review the current approved version.");
 const policy=normalizeCandidate(row.policy,scheme,cleanSettings);
 if(digest({...scope,baseSchemeRevision:scheme.revision},row.revision,policy)!==row.digest)deny("data-loss","Base grading policy evidence changed.");
 return {revision:row.revision,approvalRevision:receipt.approvalRevision,digest:row.digest,baseSchemeRevision:scheme.revision,policy};
}
module.exports={actions,normalizeCandidate,digest,validHead,validDraft,validApproval,exactSchemeOperation,readApprovedExactCandidate};
