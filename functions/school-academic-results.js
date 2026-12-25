"use strict";
// Shared school academic-result policy for SF9 and SF10. Read-only derived
// previews, not Class Record mutations, official grades or progression decisions.
const {createHash}=require("node:crypto");
const {FieldValue}=require("firebase-admin/firestore");
const {TenantAccessError}=require("./tenant-access.js");
const {termBasis,subjectBasis}=require("./school-academic-form-mapping.js");
const validId=v=>typeof v==="string"&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(v);
const validBasis=v=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v);
const own=(doc,schoolId)=>doc.exists&&doc.data().schoolId===schoolId;
const deny=(code,message)=>{throw new TenantAccessError(code,message);};
const scopeKey=scope=>createHash("sha256").update(JSON.stringify([scope.yearId,scope.programId,scope.gradeLevel])).digest("hex");
function resultScope(input){
 const {yearId,programId}=input,gradeLevel=String(input.gradeLevel||"").trim();
 if(!validId(yearId)||!validId(programId)||!/^(?:[1-9]|1[0-2])$/.test(gradeLevel))deny("invalid-argument","Choose an exact academic year, program and grade level.");
 return {yearId,programId,gradeLevel};
}
function normalizePolicy(input){
 const reference=typeof input.reference==="string"?input.reference.trim():"",summaryMode=input.summaryMode,subjectRounding=input.subjectRounding,averageRounding=input.averageRounding;
 if(!reference||reference.length>240||/[\x00-\x1f\x7f]/.test(reference)||!["annual","by_period"].includes(summaryMode)||![subjectRounding,averageRounding].every(v=>["whole","two_decimals"].includes(v)))deny("invalid-argument","Review the aggregation reference, reporting scope and rounding policy.");
 if(!Array.isArray(input.rules)||!input.rules.length||input.rules.length>150)deny("invalid-argument","Review 1–150 subject requirements.");
 const seen=new Set();
 const rules=input.rules.map(rule=>{
  if(!validId(rule?.subjectId)||seen.has(rule.subjectId)||!validBasis(rule.subjectBasis)||!["required","enrolled_only"].includes(rule.applicability)||typeof rule.includeInAverage!=="boolean"||
     !Array.isArray(rule.terms)||!rule.terms.length||rule.terms.length>50)deny("invalid-argument","Review each subject's applicability, periods and average inclusion.");
  seen.add(rule.subjectId);
  const termIds=new Set(),terms=rule.terms.map(term=>{
   if(!validId(term?.termId)||termIds.has(term.termId)||!validBasis(term.basis))deny("invalid-argument","Choose unique reviewed academic periods.");
   termIds.add(term.termId);return {termId:term.termId,basis:term.basis};
  }).sort((a,b)=>a.termId.localeCompare(b.termId));
  return {subjectId:rule.subjectId,subjectBasis:rule.subjectBasis,applicability:rule.applicability,includeInAverage:rule.includeInAverage,terms};
 }).sort((a,b)=>a.subjectId.localeCompare(b.subjectId));
 if(!rules.some(rule=>rule.includeInAverage))deny("invalid-argument","At least one reviewed subject must contribute to the average.");
 return {reference,summaryMode,subjectRounding,averageRounding,rules};
}
function storedPolicy(doc,schoolId,scope){
 if(!doc.exists)return {revision:0,reference:"",summaryMode:"",subjectRounding:"",averageRounding:"",rules:[]};
 const row=doc.data();
 if(row.schoolId!==schoolId||Object.keys(scope).some(key=>row[key]!==scope[key])||!Number.isSafeInteger(row.revision)||row.revision<1)deny("data-loss","Academic result policy ownership or revision is inconsistent.");
 return {revision:row.revision,...normalizePolicy(row)};
}
function roundedMean(values,rounding){
 // Released period final grades are integer percentages. Average rounded
 // subject results in integer hundredths, then round once at each declared step.
 if(!values.length||values.some(v=>!Number.isFinite(v)||v<0||v>100||Math.abs(v*100-Math.round(v*100))>1e-6))return null;
 const sum=values.reduce((total,v)=>total+Math.round(v*100),0),unit=rounding==="whole"?100:1;
 return Math.floor((2*sum+values.length*unit)/(2*values.length*unit))*unit/100;
}
function resultProjection({scope,policy,terms,subjects,group,rows,sourceComplete}){
 const termMap=new Map(terms.map(row=>[row.termId,row])),subjectMap=new Map(subjects.map(row=>[row.subjectId,row])),ruleMap=new Map(policy.rules.map(row=>[row.subjectId,row]));
 const issues=[],results=[],averages=[];
 const termIds=[...new Set([...group.periods.map(row=>row.termId),...policy.rules.flatMap(rule=>rule.terms.map(term=>term.termId))])];
 const candidateTerms=termIds.map(termId=>{const row=termMap.get(termId);return {termId,label:row?.name||termId,basis:row?termBasis(row):null,sequence:row?.sequence||null};}).sort((a,b)=>(a.sequence||99)-(b.sequence||99)||a.termId.localeCompare(b.termId));
 const subjectIds=[...new Set([...rows.map(row=>row.subjectId).filter(validId),...ruleMap.keys()])];
 const candidates=subjectIds.map(subjectId=>{
  const row=subjectMap.get(subjectId),rule=ruleMap.get(subjectId),basis=row?subjectBasis(row):null;
  const state=!row?"unavailable":!rule?"unmapped":rule.subjectBasis!==basis||rule.terms.some(term=>!termMap.has(term.termId)||termBasis(termMap.get(term.termId))!==term.basis)?"stale":"reviewed";
  if(state!=="reviewed")issues.push((row?.name||subjectId)+" — "+state+" aggregation rule.");
  return {subjectId,label:row?.name||subjectId,basis,state,rule:rule||null};
 });
 if(!policy.revision)issues.push("No shared school-reviewed aggregation policy exists for this academic scope.");
 if(!sourceComplete)issues.push("Resolve source academic evidence blockers before deriving general averages.");
 const groupTermIds=new Set(group.periods.map(row=>row.termId));
 if(!groupTermIds.size)issues.push("No verified reporting periods are available.");
 const configured=group.periods.map(row=>termMap.get(row.termId));
 if(configured.some(term=>!term||!Number.isSafeInteger(term.sequence)||term.sequence<1||term.sequence>12)||new Set(configured.map(term=>term?.sequence)).size!==configured.length||configured.map(term=>term?.sequence).sort((a,b)=>a-b).some((sequence,index)=>sequence!==index+1))issues.push("Academic period configuration has missing or competing sequences.");
 if(!rows.length)issues.push("No class result evidence is available.");
 if(rows.some(row=>!validId(row.subjectId)||!validId(row.termId)))issues.push("Unresolved subject or period evidence exists.");
 if(group.periods.some(row=>row.state==="no_registration"||row.state==="no_class_evidence"||row.state==="incomplete_evidence")&&policy.summaryMode==="annual")issues.push("Annual registration or released-period coverage is incomplete.");
 for(const candidate of candidates){
  const rule=candidate.rule;if(candidate.state!=="reviewed")continue;
  const evidence=rows.filter(row=>row.subjectId===rule.subjectId),expected=new Set(rule.terms.map(row=>row.termId));
  const active=rule.applicability==="required"||evidence.length>0;
  if(!active)continue; // Explicit enrolled-only optional subject, not a failed/missing required subject.
  if(rule.terms.some(term=>!groupTermIds.has(term.termId)))issues.push(candidate.label+" — expected period is outside the verified academic group.");
  if(evidence.some(row=>!expected.has(row.termId)))issues.push(candidate.label+" — released or enrolled result outside the reviewed subject periods.");
  const batches=policy.summaryMode==="annual"?[{periodId:null,termIds:[...expected]}]:[...expected].map(termId=>({periodId:termId,termIds:[termId]}));
  for(const batch of batches){
   // For enrolled-only per-period subjects, absence in a particular semester
   // is not a requirement. Annual electives require all their reviewed periods.
   if(policy.summaryMode==="by_period"&&rule.applicability==="enrolled_only"&&!evidence.some(row=>row.termId===batch.periodId))continue;
   const selected=batch.termIds.map(termId=>evidence.filter(row=>row.termId===termId));
   const usable=selected.every(list=>list.length===1&&list[0].state==="released"&&Number.isSafeInteger(list[0].finalGrade)&&list[0].finalGrade>=0&&list[0].finalGrade<=100&&Number.isSafeInteger(list[0].releasedRevision)&&list[0].releasedRevision>0&&typeof list[0].sourceDigest==="string"&&list[0].sourceDigest.length>0&&validId(list[0].gradeRecordId));
   const exact=usable&&batch.termIds.every(termId=>groupTermIds.has(termId))&&!evidence.some(row=>!expected.has(row.termId));
   const grade=exact?roundedMean(selected.map(list=>list[0].finalGrade),policy.subjectRounding):null;
   if(grade===null)issues.push(candidate.label+" — missing, competing or unresolved released results"+(batch.periodId?" for "+(termMap.get(batch.periodId)?.name||batch.periodId):"")+".");
   results.push({subjectId:rule.subjectId,label:candidate.label,periodId:batch.periodId,termIds:batch.termIds,includeInAverage:rule.includeInAverage,state:grade===null?"review_required":"derived_preview",grade,
    sources:grade===null?[]:selected.map(list=>{const row=list[0];return {termId:row.termId,offeringId:row.offeringId,gradeRecordId:row.gradeRecordId,releasedRevision:row.releasedRevision,sourceDigest:row.sourceDigest,finalGrade:row.finalGrade,...(row.computationEvidenceDigest?{computationEvidenceDigest:row.computationEvidenceDigest,computationAssignmentRevision:row.computationAssignmentRevision}:{})};})});
  }
 }
 const uniqueIssues=[...new Set(issues)],periods=policy.summaryMode==="annual"?[null]:group.periods.map(row=>row.termId);
 for(const periodId of periods){
  const included=results.filter(row=>row.periodId===periodId&&row.includeInAverage);
  const coverage=periodId===null?group.periods.length>0&&group.periods.every(row=>row.state==="released_evidence"):group.periods.some(row=>row.termId===periodId&&row.state==="released_evidence");
  // Conservative: no average for a packet with any unresolved source, rule,
  // competing grade or required subject. A smaller verified scope can be used later.
  const grade=coverage&&!uniqueIssues.length&&included.length&&included.every(row=>row.grade!==null)?roundedMean(included.map(row=>row.grade),policy.averageRounding):null;
  averages.push({periodId,label:periodId===null?"Annual":termMap.get(periodId)?.name||periodId,subjectCount:included.length,grade,state:grade===null?"review_required":"derived_preview"});
 }
 return {...scope,policy:{revision:policy.revision,reference:policy.reference,summaryMode:policy.summaryMode,subjectRounding:policy.subjectRounding,averageRounding:policy.averageRounding},candidateTerms,candidates,results,averages,issues:uniqueIssues,officialResult:false};
}
async function readAcademicResults({db,read,schoolId,group,rows,registrations,terms,sourceComplete}){
 if(!/^(?:[1-9]|1[0-2])$/.test(String(group.gradeLevel||"")))return null;
 const scope=resultScope(group),root="schools/"+schoolId+"/",policy=storedPolicy(await read(db.doc(root+"academic_result_policies/"+scopeKey(scope))),schoolId,scope);
 const ids=new Set(registrations.filter(row=>row.yearId===scope.yearId&&row.programId===scope.programId&&String(row.gradeLevel||"").trim()===scope.gradeLevel).map(row=>row.registrationId));
 const evidence=rows.filter(row=>ids.has(row.registrationId)),subjectIds=[...new Set([...evidence.map(row=>row.subjectId).filter(validId),...policy.rules.map(rule=>rule.subjectId)])];
 if(subjectIds.length>150)deny("resource-exhausted","Academic result subject scope exceeds safe preparation limits.");
 const docs=await Promise.all(subjectIds.map(id=>read(db.doc(root+"subjects/"+id))));
 const subjects=docs.flatMap((doc,i)=>own(doc,schoolId)?[{...doc.data(),subjectId:subjectIds[i]}]:[]);
 return resultProjection({scope,policy,terms:terms.filter(term=>term.yearId===scope.yearId&&term.programId===scope.programId),subjects,group,rows:evidence,sourceComplete});
}
async function saveAcademicResultPolicy({db,ctx,input,requireMembership}){
 if(ctx.platformOverride||!ctx.roles.includes("school_admin"))deny("permission-denied","Actual School Administrator authority is required for shared academic result policy.");
 const scope=resultScope(input),policy=normalizePolicy(input),root="schools/"+ctx.schoolId+"/",ref=db.doc(root+"academic_result_policies/"+scopeKey(scope));
 if(input.confirmPolicyReviewed!==true||!Number.isSafeInteger(input.expectedRevision)||input.expectedRevision<0)deny("invalid-argument","Confirm the reviewed school-wide computation rules.");
 return db.runTransaction(async tx=>{
  const read=ref=>tx.get(ref);await requireMembership(read);
  const [school,member,year,program,priorDoc]=await Promise.all([read(db.doc("platform_schools/"+ctx.schoolId)),read(db.doc(root+"memberships/"+ctx.uid)),read(db.doc(root+"academic_years/"+scope.yearId)),read(db.doc(root+"academic_programs/"+scope.programId)),read(ref)]);
  if(!school.exists||!["active","pilot"].includes(school.data().state)||!own(member,ctx.schoolId)||member.data().status!=="active"||!member.data().roles?.includes("school_admin"))deny("permission-denied","Actual School Administrator membership changed.");
  if(!own(year,ctx.schoolId)||!own(program,ctx.schoolId))deny("not-found","Academic year or program is unavailable in this school.");
  const prior=storedPolicy(priorDoc,ctx.schoolId,scope);
  if(prior.revision!==input.expectedRevision)deny("failed-precondition","Academic result policy changed. Refresh before saving.");
  if(prior.rules.some(rule=>!policy.rules.some(next=>next.subjectId===rule.subjectId)))deny("failed-precondition","Preserve existing subject rules for other learners in this scope.");
  const termIds=[...new Set(policy.rules.flatMap(rule=>rule.terms.map(term=>term.termId)))];
  if(termIds.length>50)deny("invalid-argument","Too many reporting periods in this policy.");
  const [subjectDocs,termDocs]=await Promise.all([Promise.all(policy.rules.map(rule=>read(db.doc(root+"subjects/"+rule.subjectId)))),Promise.all(termIds.map(id=>read(db.doc(root+"terms/"+id))))]);
  const termMap=new Map(termIds.map((id,i)=>[id,termDocs[i]]));
  if(policy.rules.some((rule,i)=>!own(subjectDocs[i],ctx.schoolId)||subjectBasis({...subjectDocs[i].data(),subjectId:rule.subjectId})!==rule.subjectBasis||rule.terms.some(term=>{
   const doc=termMap.get(term.termId);return !own(doc,ctx.schoolId)||doc.data().yearId!==scope.yearId||doc.data().programId!==scope.programId||termBasis({...doc.data(),termId:term.termId})!==term.basis;
  })))deny("failed-precondition","Academic catalog or source ownership changed. Refresh before saving.");
  const revision=prior.revision+1,now=FieldValue.serverTimestamp(),payload={schoolId:ctx.schoolId,...scope,...policy,revision,reviewedByUid:ctx.uid,reviewedAt:now};
  if(priorDoc.exists)tx.update(ref,payload);else tx.create(ref,payload);
  tx.create(ref.collection("revisions").doc(String(revision)),payload);
  tx.create(db.collection(root+"student_records_audit").doc(),{schoolId:ctx.schoolId,...scope,revision,action:"academic_result_policy_reviewed",actorUid:ctx.uid,createdAt:now});
  return {schoolId:ctx.schoolId,...scope,revision};
 });
}
module.exports={resultScope,scopeKey,normalizePolicy,roundedMean,resultProjection,readAcademicResults,saveAcademicResultPolicy};
