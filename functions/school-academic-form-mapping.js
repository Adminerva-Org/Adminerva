"use strict";
// A reviewed school reporting mapping is not a grade policy, curriculum
// assignment, official form, or permission to issue a credential.
const {createHash}=require("node:crypto");
const {FieldValue}=require("firebase-admin/firestore");
const {TenantAccessError}=require("./tenant-access.js");
const {levelFamily}=require("./school-academic-form-readiness.js");
const digest=value=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
const validId=value=>typeof value==="string"&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value);
const own=(doc,schoolId)=>doc.exists&&doc.data().schoolId===schoolId;
function deny(code,message){throw new TenantAccessError(code,message);}
function text(value,max,required=true){
 const result=typeof value==="string"?value.trim():"";
 if((required&&!result)||result.length>max||/[\x00-\x1f\x7f]/.test(result))deny("invalid-argument","Review the reporting mapping labels and template reference.");
 return result;
}
function mappingScope(input){
 const {mode,yearId,programId}=input,gradeLevel=String(input.gradeLevel||"").trim();
 if(!["sf9","sf10"].includes(mode)||!validId(yearId)||!validId(programId)||!/^(?:[1-9]|1[0-2])$/.test(gradeLevel))deny("invalid-argument","Choose an exact supported form, year, program and grade level.");
 return {mode,yearId,programId,gradeLevel};
}
function scopeId(scope){return digest([scope.mode,scope.yearId,scope.programId,scope.gradeLevel]);}
function termBasis(row){return digest([row.schoolId,row.termId,row.yearId,row.programId,row.name,row.periodType,row.sequence,row.status,row.startDate||null,row.endDate||null,row.revision||1]);}
function subjectBasis(row){return digest([row.schoolId,row.subjectId,row.name,row.status,row.revision||1]);}
function normalizeEntries(entries,kind){
 if(!Array.isArray(entries)||entries.length>(kind==="period"?50:150))deny("invalid-argument","Reporting mapping exceeds its safe entry limit.");
 const key=kind==="period"?"termId":"subjectId",seen=new Set(),slots=new Set();
 return entries.map(entry=>{
  if(!validId(entry?.[key])||seen.has(entry[key]))deny("invalid-argument","Use unique canonical mapping identifiers.");
  seen.add(entry[key]);
  const basis=entry.basis;
  if(typeof basis!=="string"||!/^[a-f0-9]{64}$/.test(basis))deny("invalid-argument","Refresh the current academic catalog before reviewing.");
  if(kind==="period"){
   const slot=text(entry.slot,80),normalized=slot.toLowerCase();
   if(slots.has(normalized))deny("invalid-argument","Reporting period labels must be unique in this form scope.");
   slots.add(normalized);return {termId:entry.termId,basis,slot};
  }
  return {subjectId:entry.subjectId,basis,classification:text(entry.classification,80),reportLabel:text(entry.reportLabel,160)};
 }).sort((a,b)=>a[key].localeCompare(b[key]));
}
function storedMapping(doc,schoolId,scope){
 if(!doc.exists)return {revision:0,templateReference:"",periodEntries:[],subjectEntries:[]};
 const row=doc.data();
 if(row.schoolId!==schoolId||Object.keys(scope).some(key=>row[key]!==scope[key])||!Number.isSafeInteger(row.revision)||row.revision<1||
    typeof row.templateReference!=="string"||!row.templateReference.trim())deny("data-loss","Existing reporting mapping requires reconciliation.");
 return {revision:row.revision,templateReference:row.templateReference,periodEntries:normalizeEntries(row.periodEntries,"period"),subjectEntries:normalizeEntries(row.subjectEntries,"subject")};
}
function mappingProjection({scope,policy,terms,subjects,requiredTermIds,requiredSubjectIds}){
 const termMap=new Map(terms.map(row=>[row.termId,row])),subjectMap=new Map(subjects.map(row=>[row.subjectId,row]));
 const mappedTerms=new Map(policy.periodEntries.map(row=>[row.termId,row])),mappedSubjects=new Map(policy.subjectEntries.map(row=>[row.subjectId,row]));
 const issues=[];
 const termIds=[...new Set([...requiredTermIds,...mappedTerms.keys()])],subjectIds=[...new Set([...requiredSubjectIds,...mappedSubjects.keys()])];
 const periodEntries=termIds.map(termId=>{
  const row=termMap.get(termId),saved=mappedTerms.get(termId),basis=row?termBasis(row):null;
  const state=!row?"unavailable":!saved?"unmapped":saved.basis!==basis?"stale":"reviewed";
  if(requiredTermIds.includes(termId)&&state!=="reviewed")issues.push("Period "+(row?.name||termId)+" requires reporting-slot review.");
  return {termId,label:row?.name||termId,sequence:row?.sequence||null,periodType:row?.periodType||"",basis,slot:saved?.slot||"",state,required:requiredTermIds.includes(termId)};
 });
 const subjectEntries=subjectIds.map(subjectId=>{
  const row=subjectMap.get(subjectId),saved=mappedSubjects.get(subjectId),basis=row?subjectBasis(row):null;
  const state=!row?"unavailable":!saved?"unmapped":saved.basis!==basis?"stale":"reviewed";
  if(requiredSubjectIds.includes(subjectId)&&state!=="reviewed")issues.push("Subject "+(row?.name||subjectId)+" requires classification and reporting-label review.");
  return {subjectId,label:row?.name||subjectId,basis,classification:saved?.classification||"",reportLabel:saved?.reportLabel||"",state,required:requiredSubjectIds.includes(subjectId)};
 });
 if(!policy.revision)issues.push("No school-reviewed template mapping exists for this form scope.");
 if(!requiredTermIds.length||!requiredSubjectIds.length)issues.push("No complete period and subject candidate scope is available.");
 return {...scope,formFamily:levelFamily(scope.gradeLevel),revision:policy.revision,templateReference:policy.templateReference,periodEntries,subjectEntries,
  reviewedForCurrentPacket:issues.length===0,issues,officialFormMappingVerified:false};
}
async function readMapping({db,read,schoolId,mode,group,rows,registrations,terms}){
 if(!/^(?:[1-9]|1[0-2])$/.test(String(group.gradeLevel||"")))return null;
 const scope=mappingScope({mode,...group}),root="schools/"+schoolId+"/";
 const ref=db.doc(root+"academic_form_mappings/"+scopeId(scope)),policy=storedMapping(await read(ref),schoolId,scope);
 const regIds=new Set(registrations.filter(row=>row.yearId===scope.yearId&&row.programId===scope.programId&&String(row.gradeLevel||"").trim()===scope.gradeLevel).map(row=>row.registrationId));
 const requiredSubjectIds=[...new Set(rows.filter(row=>regIds.has(row.registrationId)&&validId(row.subjectId)).map(row=>row.subjectId))];
 const requiredTermIds=group.periods.map(row=>row.termId);
 const subjectIds=[...new Set([...requiredSubjectIds,...policy.subjectEntries.map(row=>row.subjectId)])];
 if(subjectIds.length>150)deny("resource-exhausted","Reporting mapping subject scope requires reconciliation.");
 const subjectDocs=await Promise.all(subjectIds.map(id=>read(db.doc(root+"subjects/"+id))));
 const subjects=subjectDocs.flatMap((doc,index)=>own(doc,schoolId)?[{...doc.data(),subjectId:subjectIds[index]}]:[]);
 return mappingProjection({scope,policy,terms:terms.filter(row=>row.yearId===scope.yearId&&row.programId===scope.programId),subjects,requiredTermIds,requiredSubjectIds});
}
async function saveAcademicFormMapping({db,ctx,input,requireMembership}){
 if(ctx.platformOverride||!ctx.roles.includes("school_admin"))deny("permission-denied","Actual School Administrator authority is required to review school-wide form mappings.");
 const scope=mappingScope(input),root="schools/"+ctx.schoolId+"/",ref=db.doc(root+"academic_form_mappings/"+scopeId(scope));
 const templateReference=text(input.templateReference,240),periodEntries=normalizeEntries(input.periodEntries,"period"),subjectEntries=normalizeEntries(input.subjectEntries,"subject");
 if(input.confirmTemplateReviewed!==true||!Number.isSafeInteger(input.expectedRevision)||input.expectedRevision<0||!periodEntries.length||!subjectEntries.length)deny("invalid-argument","Review the applicable template and mapping before saving.");
 return db.runTransaction(async tx=>{
  const read=ref=>tx.get(ref);await requireMembership(read);
  const [school,member,year,program,priorDoc]=await Promise.all([read(db.doc("platform_schools/"+ctx.schoolId)),read(db.doc(root+"memberships/"+ctx.uid)),read(db.doc(root+"academic_years/"+scope.yearId)),read(db.doc(root+"academic_programs/"+scope.programId)),read(ref)]);
  if(!school.exists||!["active","pilot"].includes(school.data().state)||!own(member,ctx.schoolId)||member.data().status!=="active"||!member.data().roles?.includes("school_admin"))deny("permission-denied","Actual School Administrator membership changed.");
  if(!own(year,ctx.schoolId)||!own(program,ctx.schoolId))deny("not-found","Academic year or program is unavailable in this school.");
  const prior=storedMapping(priorDoc,ctx.schoolId,scope);
  if(prior.revision!==input.expectedRevision)deny("failed-precondition","Reporting mapping changed. Refresh before saving.");
  // Do not remove other students' mappings merely because a narrower packet was opened.
  if(prior.periodEntries.some(row=>!periodEntries.some(item=>item.termId===row.termId))||prior.subjectEntries.some(row=>!subjectEntries.some(item=>item.subjectId===row.subjectId)))deny("failed-precondition","Preserve previously reviewed mapping entries; use a deliberate catalog reconciliation workflow for removal.");
  const [termDocs,subjectDocs]=await Promise.all([Promise.all(periodEntries.map(row=>read(db.doc(root+"terms/"+row.termId)))),Promise.all(subjectEntries.map(row=>read(db.doc(root+"subjects/"+row.subjectId))))]);
  if(termDocs.some((doc,i)=>!own(doc,ctx.schoolId)||doc.data().yearId!==scope.yearId||doc.data().programId!==scope.programId||termBasis({...doc.data(),termId:periodEntries[i].termId})!==periodEntries[i].basis)||
     subjectDocs.some((doc,i)=>!own(doc,ctx.schoolId)||subjectBasis({...doc.data(),subjectId:subjectEntries[i].subjectId})!==subjectEntries[i].basis))deny("failed-precondition","Academic catalog changed or mapping ownership is inconsistent. Refresh before saving.");
  const revision=prior.revision+1,now=FieldValue.serverTimestamp(),payload={schoolId:ctx.schoolId,...scope,templateReference,periodEntries,subjectEntries,revision,reviewedByUid:ctx.uid,reviewedAt:now};
  if(priorDoc.exists)tx.update(ref,payload);else tx.create(ref,payload);
  tx.create(ref.collection("revisions").doc(String(revision)),payload);
  tx.create(db.collection(root+"student_records_audit").doc(),{schoolId:ctx.schoolId,action:"academic_form_mapping_reviewed",...scope,revision,actorUid:ctx.uid,createdAt:now});
  return {schoolId:ctx.schoolId,...scope,revision};
 });
}
module.exports={mappingScope,scopeId,termBasis,subjectBasis,normalizeEntries,mappingProjection,readMapping,saveAcademicFormMapping};
