"use strict";
// A reviewed school reporting mapping is not a grade policy, curriculum
// assignment, official form, or permission to issue a credential.
const {createHash}=require("node:crypto");
const {FieldValue,FieldPath}=require("firebase-admin/firestore");
const {refFor:staffAppointmentRef}=require("./staff-appointments.js");
const {TenantAccessError}=require("./tenant-access.js");
const {levelFamily}=require("./school-academic-form-readiness.js");
const {normalizePaperLayout}=require("./school-document-template-drafts.js");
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
// Template signatory slots describe institutional form requirements only.
// They do not confer signature authority, resolve a staff appointment, or store signatures.
function normalizeSignatoryRequirements(input){
 if(!Array.isArray(input)||input.length>8)deny("invalid-argument","Review up to eight signatory slots from the applicable institutional template.");
 const seen=new Set();
 return input.map(value=>{const label=text(value,100),key=label.toLowerCase();
  if(seen.has(key))deny("invalid-argument","Signatory slot labels must be distinct.");seen.add(key);return label;});
}
// The school explicitly selects which configured slot follows the canonical
// adviser assignment. Do not infer it from a free-text title.
function normalizeAdviserSlots(input,slots){
 if(!Array.isArray(input)||input.length>1||input.some(slot=>!slots.includes(slot)))deny("invalid-argument","Select at most one existing signatory slot for student-specific adviser resolution.");
 return [...input];
}
function normalizeTemplateSource(input){
 if(input===null)return null;
 if(!input||typeof input!=="object"||Array.isArray(input))deny("invalid-argument","Review the applicable form source.");
 const result={issuingAuthority:text(input.issuingAuthority,160),version:text(input.version,100),sourceReference:text(input.sourceReference,400),reviewReason:text(input.reviewReason,500)};
 if(result.reviewReason.length<12)deny("invalid-argument","Document the template source review reason.");
 return result;
}
function advisoryPlacement({schoolId,personId,scope,registrations}){
 const rows=registrations.filter(r=>r.yearId===scope.yearId&&r.programId===scope.programId&&String(r.gradeLevel||"").trim()===scope.gradeLevel);
 if(!rows.length||rows.some(r=>r.schoolId!==schoolId||r.personId!==personId||!validId(r.sectionId)||!validId(r.termId)||!["active","ended"].includes(r.status)))return {state:"placement_review_required"};
 const active=rows.filter(r=>r.status==="active");
 if(!active.length)return {state:"historical_adviser_review_required"};
 if(new Set(rows.map(r=>r.sectionId)).size!==1||new Set(active.map(r=>r.termId)).size!==active.length)return {state:"placement_review_required"};
 return {state:"current_placement",sectionId:active[0].sectionId};
}
function advisoryGrant({schoolId,yearId,sectionId,sectionGrants,teacherGrants=null}){
 const active=sectionGrants.filter(r=>r.status==="active"&&r.yearId===yearId);
 const valid=r=>r.schoolId===schoolId&&validId(r.sectionId)&&validId(r.teacherUid)&&Number.isSafeInteger(r.revision)&&r.revision>0&&r.id===digest([yearId,r.sectionId,r.teacherUid]);
 if(sectionGrants.some(r=>r.schoolId!==schoolId||r.sectionId!==sectionId)||active.some(r=>!valid(r)))return {state:"adviser_review_required"};
 if(!active.length)return {state:"adviser_unassigned"};
 if(active.length!==1)return {state:"adviser_review_required"};
 const grant=active[0];
 if(teacherGrants!==null){
  const matches=teacherGrants.filter(r=>r.status==="active"&&r.yearId===yearId);
  if(teacherGrants.some(r=>r.schoolId!==schoolId||r.teacherUid!==grant.teacherUid)||matches.some(r=>!valid(r))||matches.length!==1||matches[0].id!==grant.id||matches[0].revision!==grant.revision)return {state:"adviser_review_required"};
 }
 return {state:"current_grant",teacherUid:grant.teacherUid,grantId:grant.id,grantRevision:grant.revision};
}
async function readAdviserCandidate({db,read,schoolId,personId,scope,registrations}){
 const placement=advisoryPlacement({schoolId,personId,scope,registrations});
 if(placement.state!=="current_placement")return placement;
 const root="schools/"+schoolId+"/",sectionId=placement.sectionId;
 const [sectionDoc,yearDoc,grants]=await Promise.all([read(db.doc(root+"sections/"+sectionId)),read(db.doc(root+"academic_years/"+scope.yearId)),read(db.collection(root+"section_advisers").where("sectionId","==",sectionId).limit(101))]);
 const section=sectionDoc.data(),year=yearDoc.data();
 if(year?.schoolId!==schoolId)return {state:"placement_review_required"};
 if(year.status!=="active")return {state:"historical_adviser_review_required"};
 if(section?.schoolId!==schoolId||section.programId!==scope.programId||String(section.gradeLevel||"").trim()!==scope.gradeLevel||section.status!=="active"||grants.size>=101)return {state:"placement_review_required"};
 const sectionGrants=grants.docs.map(d=>({...d.data(),id:d.id}));
 const args={schoolId,yearId:scope.yearId,sectionId,sectionGrants},candidate=advisoryGrant(args);
 if(candidate.state!=="current_grant")return candidate;
 const [teacherGrants,memberDoc]=await Promise.all([read(db.collection(root+"section_advisers").where("teacherUid","==",candidate.teacherUid).limit(201)),read(db.doc(root+"memberships/"+candidate.teacherUid))]);
 if(teacherGrants.size>=201)return {state:"adviser_review_required"};
 const verified=advisoryGrant({...args,teacherGrants:teacherGrants.docs.map(d=>({...d.data(),id:d.id}))});
 if(verified.state!=="current_grant")return verified;
 const member=memberDoc.data();
 if(member?.schoolId!==schoolId||member.status!=="active"||!member.roles?.includes("teacher")||!validId(member.personId))return {state:"adviser_review_required"};
 const staff=await readSignatoryStaff({db,read,schoolId,personId:member.personId,expectedUid:candidate.teacherUid});
 if(!staff)return {state:"adviser_review_required"};
 return {state:"current_adviser_candidate",sectionId,grantId:verified.grantId,grantRevision:verified.grantRevision,...staff};
}
// Scope-wide designations are explicit reviewed relationships to canonical
// staff appointments. They never resolve student-specific adviser authority.
function normalizeSignatoryAssignments(input,slots){
 if(!Array.isArray(input)||input.length>slots.length)deny("invalid-argument","Select only configured signatory slots.");
 const used=new Set(),people=new Set();
 return input.map(row=>{
  if(!slots.includes(row?.slot)||used.has(row.slot)||!validId(row.personId)||people.has(row.personId)||!Number.isSafeInteger(row.appointmentRevision)||row.appointmentRevision<1)
    deny("invalid-argument","Use distinct reviewed signatories and current appointment revisions.");
  used.add(row.slot);people.add(row.personId);return {slot:row.slot,personId:row.personId,appointmentRevision:row.appointmentRevision};
 }).sort((a,b)=>slots.indexOf(a.slot)-slots.indexOf(b.slot));
}
function signatoryStaffProjection({schoolId,personId,person,member,appointment}){
 if(!validId(personId)||person?.schoolId!==schoolId||person.kind!=="staff"||person.status!=="active"||!validId(person.authUid)||
    member?.schoolId!==schoolId||member.personId!==personId||member.status!=="active"||!Array.isArray(member.roles)||!member.roles.some(r=>["teacher","registrar","school_admin"].includes(r))||
    appointment?.schoolId!==schoolId||appointment.personId!==personId||appointment.status!=="active"||!Number.isSafeInteger(appointment.revision)||appointment.revision<1||
    !["faculty","non_teaching","both"].includes(appointment.classification)||!["none","middle","executive"].includes(appointment.managementLevel)||
    typeof person.displayName!=="string"||!person.displayName.trim())return null;
 return {personId,displayName:person.displayName,positionTitle:typeof appointment.positionTitle==="string"?appointment.positionTitle:"",appointmentRevision:appointment.revision};
}
async function readSignatoryStaff({db,read,schoolId,personId,appointment=null,expectedUid=null}){
 const root="schools/"+schoolId+"/";
 const [p,a]=await Promise.all([read(db.doc(root+"people/"+personId)),appointment?Promise.resolve(null):read(staffAppointmentRef(db,schoolId,personId))]);
 const person=p.data(),uid=person?.authUid;
 if(!validId(uid)||person.schoolId!==schoolId||(expectedUid!==null&&uid!==expectedUid))return null;
 const member=(await read(db.doc(root+"memberships/"+uid))).data();
 return signatoryStaffProjection({schoolId,personId,person,member,appointment:appointment||a?.data()});
}
function workingPrintLayout(value){
 if(value===null)return null;
 try{
  // The academic browser draft currently supports the three standard sizes.
  if(!["a4","letter","legal"].includes(value?.paperSize))throw Error("Unsupported paper size.");
  return normalizePaperLayout(value);
 }catch{deny("invalid-argument","Choose a standard paper size, orientation and valid 5–40 mm margins.");}
}
function storedMapping(doc,schoolId,scope){
 if(!doc.exists)return {revision:0,templateReference:"",periodEntries:[],subjectEntries:[],signatoryRequirements:[],signatoryAssignments:[],adviserSlots:[],templateSource:null,workingPrintLayout:null};
 const row=doc.data();
 if(row.schoolId!==schoolId||Object.keys(scope).some(key=>row[key]!==scope[key])||!Number.isSafeInteger(row.revision)||row.revision<1||
    typeof row.templateReference!=="string"||!row.templateReference.trim())deny("data-loss","Existing reporting mapping requires reconciliation.");
 const signatoryRequirements=Object.hasOwn(row,"signatoryRequirements")?normalizeSignatoryRequirements(row.signatoryRequirements):[];
 const adviserSlots=Object.hasOwn(row,"adviserSlots")?normalizeAdviserSlots(row.adviserSlots,signatoryRequirements):[];
 return {revision:row.revision,templateReference:row.templateReference,periodEntries:normalizeEntries(row.periodEntries,"period"),subjectEntries:normalizeEntries(row.subjectEntries,"subject"),signatoryRequirements,adviserSlots,
   templateSource:Object.hasOwn(row,"templateSource")?normalizeTemplateSource(row.templateSource):null,
   signatoryAssignments:Object.hasOwn(row,"signatoryAssignments")?normalizeSignatoryAssignments(row.signatoryAssignments,signatoryRequirements.filter(slot=>!adviserSlots.includes(slot))):[],
   workingPrintLayout:Object.hasOwn(row,"workingPrintLayout")?workingPrintLayout(row.workingPrintLayout):null};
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
  reviewedForCurrentPacket:issues.length===0,issues,signatoryRequirements:policy.signatoryRequirements||[],signatoryRequirementsState:policy.signatoryRequirements?.length?"requirements_recorded":"not_recorded",signatoryAuthorityVerified:false,adviserSlots:policy.adviserSlots||[],templateSource:policy.templateSource||null,templateSourceState:policy.templateSource?"school_source_review_recorded":"source_review_required",workingPrintLayout:policy.workingPrintLayout||null,officialFormMappingVerified:false};
}
async function readMapping({db,read,schoolId,personId,mode,group,rows,registrations,terms}){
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
 const projection=mappingProjection({scope,policy,terms:terms.filter(row=>row.yearId===scope.yearId&&row.programId===scope.programId),subjects,requiredTermIds,requiredSubjectIds});
 const resolved=await Promise.all(policy.signatoryAssignments.map(async assignment=>{
  const staff=await readSignatoryStaff({db,read,schoolId,personId:assignment.personId});
  return {...assignment,state:staff?.appointmentRevision===assignment.appointmentRevision?"current_designation":"appointment_review_required",displayName:staff?.displayName||null,positionTitle:staff?.positionTitle||null};
 }));
 const adviser=policy.adviserSlots.length?await readAdviserCandidate({db,read,schoolId,personId,scope,registrations}):null;
 const adviserSignatories=policy.adviserSlots.map(slot=>({...adviser,slot}));
 const fixedCount=policy.signatoryRequirements.length-policy.adviserSlots.length;
 const fixedReady=resolved.length===fixedCount&&resolved.every(r=>r.state==="current_designation");
 const adviserReady=!adviser||adviser.state==="current_adviser_candidate"&&!resolved.some(r=>r.personId===adviser.personId);
 return {...projection,signatoryAssignments:resolved,adviserSignatories,signatoryDesignationState:!policy.signatoryRequirements.length?"requirements_not_recorded":fixedReady&&adviserReady?(adviser?"packet_candidates_current":"scope_designations_current"):"designation_review_required"};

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
  // Older clients preserve previously reviewed slots. A changed template
  // cannot silently inherit signatory requirements without explicit review.
  const signatoryRequirements=Object.hasOwn(input,"signatoryRequirements")?normalizeSignatoryRequirements(input.signatoryRequirements):prior.signatoryRequirements;
  if(prior.signatoryRequirements.length&&templateReference!==prior.templateReference&&!Object.hasOwn(input,"signatoryRequirements"))deny("failed-precondition","Review the signatory requirements for the changed template.");
  const signatoryChanged=JSON.stringify(signatoryRequirements)!==JSON.stringify(prior.signatoryRequirements);
  const templateChanged=templateReference!==prior.templateReference;
  const adviserSlots=Object.hasOwn(input,"adviserSlots")?normalizeAdviserSlots(input.adviserSlots,signatoryRequirements):prior.adviserSlots.filter(slot=>signatoryRequirements.includes(slot));
  const adviserChanged=JSON.stringify(adviserSlots)!==JSON.stringify(prior.adviserSlots);
  const templateSource=Object.hasOwn(input,"templateSource")?normalizeTemplateSource(input.templateSource):templateChanged?null:prior.templateSource;
  const sourceChanged=JSON.stringify(templateSource)!==JSON.stringify(prior.templateSource);
  if(Object.hasOwn(input,"templateSource")&&(sourceChanged||templateChanged&&templateSource)&&input.confirmTemplateSourceReviewed!==true)deny("failed-precondition","Explicitly review the applicable source and document the review reason.");
  if(adviserChanged&&input.confirmSignatoryRequirementsReviewed!==true)deny("failed-precondition","Review the student-specific adviser slot before changing it.");
  // A template/slot change invalidates all existing scope designations, but
  // prior immutable mapping revisions retain them.
  const signatoryAssignments=signatoryChanged||templateChanged||adviserChanged||sourceChanged?[]:prior.signatoryAssignments;
  const layout=Object.hasOwn(input,"workingPrintLayout")?workingPrintLayout(input.workingPrintLayout):templateChanged||sourceChanged?null:prior.workingPrintLayout;
  const layoutChanged=JSON.stringify(layout)!==JSON.stringify(prior.workingPrintLayout);
  if(Object.hasOwn(input,"workingPrintLayout")&&(layoutChanged||(templateChanged||sourceChanged)&&layout)&&input.confirmWorkingPrintLayoutReviewed!==true)
   deny("failed-precondition","Review the academic working-draft print settings for the selected template.");
  if((signatoryChanged||(prior.signatoryRequirements.length>0&&templateReference!==prior.templateReference))&&input.confirmSignatoryRequirementsReviewed!==true)deny("failed-precondition","Explicitly review the required signatory slots before changing the slots or applicable template.");
  // Do not remove other students' mappings merely because a narrower packet was opened.
  if(prior.periodEntries.some(row=>!periodEntries.some(item=>item.termId===row.termId))||prior.subjectEntries.some(row=>!subjectEntries.some(item=>item.subjectId===row.subjectId)))deny("failed-precondition","Preserve previously reviewed mapping entries; use a deliberate catalog reconciliation workflow for removal.");
  const [termDocs,subjectDocs]=await Promise.all([Promise.all(periodEntries.map(row=>read(db.doc(root+"terms/"+row.termId)))),Promise.all(subjectEntries.map(row=>read(db.doc(root+"subjects/"+row.subjectId))))]);
  if(termDocs.some((doc,i)=>!own(doc,ctx.schoolId)||doc.data().yearId!==scope.yearId||doc.data().programId!==scope.programId||termBasis({...doc.data(),termId:periodEntries[i].termId})!==periodEntries[i].basis)||
     subjectDocs.some((doc,i)=>!own(doc,ctx.schoolId)||subjectBasis({...doc.data(),subjectId:subjectEntries[i].subjectId})!==subjectEntries[i].basis))deny("failed-precondition","Academic catalog changed or mapping ownership is inconsistent. Refresh before saving.");
  const revision=prior.revision+1,now=FieldValue.serverTimestamp(),payload={schoolId:ctx.schoolId,...scope,templateReference,periodEntries,subjectEntries,signatoryRequirements,signatoryAssignments,adviserSlots,templateSource,workingPrintLayout:layout,revision,reviewedByUid:ctx.uid,reviewedAt:now};
  if(priorDoc.exists)tx.update(ref,payload);else tx.create(ref,payload);
  tx.create(ref.collection("revisions").doc(String(revision)),payload);
  tx.create(db.collection(root+"student_records_audit").doc(),{schoolId:ctx.schoolId,action:"academic_form_mapping_reviewed",...scope,revision,signatoryRequirementsChanged:signatoryChanged,adviserSlotChanged:adviserChanged,templateSourceChanged:sourceChanged,workingPrintLayoutChanged:layoutChanged,actorUid:ctx.uid,createdAt:now});
  return {schoolId:ctx.schoolId,...scope,revision};
 });
}
async function academicSignatoryAction({db,ctx,input,requireMembership}){
 if(ctx.platformOverride||!ctx.roles?.includes("school_admin"))deny("permission-denied","Actual School Administrator authority is required to designate signatories.");
 const scope=mappingScope(input),root="schools/"+ctx.schoolId+"/",ref=db.doc(root+"academic_form_mappings/"+scopeId(scope));
 const saving=input.action==="save_academic_signatory_assignments";
 if(!Number.isSafeInteger(input.expectedRevision)||input.expectedRevision<1)deny("invalid-argument","Save the reviewed form mapping first.");
 return db.runTransaction(async tx=>{
  const read=ref=>tx.get(ref);await requireMembership(read);
  const [school,adminDoc,mapDoc]=await Promise.all([read(db.doc("platform_schools/"+ctx.schoolId)),read(db.doc(root+"memberships/"+ctx.uid)),read(ref)]);
  const admin=adminDoc.data(),institution=school.data();
  if(!["active","pilot"].includes(institution?.state)||institution?.tenantPurpose==="demo"||!own(adminDoc,ctx.schoolId)||admin.status!=="active"||!admin.roles?.includes("school_admin")||!validId(admin.personId))deny("permission-denied","Current non-demo School Administrator authority is required.");
  const actor=(await read(db.doc(root+"people/"+admin.personId))).data();
  if(actor?.schoolId!==ctx.schoolId||actor.kind!=="staff"||actor.status!=="active"||actor.authUid!==ctx.uid)deny("permission-denied","Linked administrator staff identity required.");
  const prior=storedMapping(mapDoc,ctx.schoolId,scope);
  if(prior.revision!==input.expectedRevision||!prior.signatoryRequirements.length)deny("failed-precondition","Refresh the reviewed form mapping and required signatory slots.");
  if(!saving){
   const cursor=input.cursor;
   if(cursor!=null&&!validId(cursor))deny("invalid-argument","Invalid staff candidate cursor.");
   let query=db.collection(root+"staff_appointments").where("status","==","active").orderBy(FieldPath.documentId()).limit(41);
   if(cursor)query=query.startAfter(cursor);
   const snap=await read(query),page=snap.docs.slice(0,40);
   const items=(await Promise.all(page.map(async d=>{
    if(d.data().schoolId!==ctx.schoolId||d.data().personId!==d.id)deny("data-loss","Staff appointment ownership requires reconciliation.");
    if(d.id===admin.personId)return null;
    return readSignatoryStaff({db,read,schoolId:ctx.schoolId,personId:d.id,appointment:d.data()});
   }))).filter(Boolean);
   return {schoolId:ctx.schoolId,...scope,revision:prior.revision,items,nextCursor:snap.docs.length>40?page.at(-1).id:null};
  }
  const reason=text(input.reason,500),assignments=normalizeSignatoryAssignments(input.assignments,prior.signatoryRequirements.filter(slot=>!prior.adviserSlots.includes(slot)));
  if(reason.length<12||input.confirmReviewed!==true)deny("invalid-argument","Document the school-wide designation reason and confirm review.");
  if(assignments.some(r=>r.personId===admin.personId))deny("permission-denied","An administrator cannot designate themselves.");
  const staff=await Promise.all(assignments.map(r=>readSignatoryStaff({db,read,schoolId:ctx.schoolId,personId:r.personId})));
  if(staff.some((r,i)=>!r||r.appointmentRevision!==assignments[i].appointmentRevision))deny("failed-precondition","Staff membership or appointment changed. Review current candidates.");
  if(JSON.stringify(assignments)===JSON.stringify(prior.signatoryAssignments))deny("failed-precondition","No designation changes to record.");
  const revision=prior.revision+1;
  if(!Number.isSafeInteger(revision))deny("resource-exhausted","Mapping revision limit reached.");
  const now=FieldValue.serverTimestamp(),payload={...mapDoc.data(),signatoryAssignments:assignments,revision,signatoryReviewedByUid:ctx.uid,signatoryReviewedByPersonId:admin.personId,signatoryReviewedAt:now,signatoryReviewReason:reason};
  tx.update(ref,payload);tx.create(ref.collection("revisions").doc(String(revision)),payload);
  tx.create(db.collection(root+"student_records_audit").doc(),{schoolId:ctx.schoolId,action:"academic_form_signatories_designated",...scope,revision,actorUid:ctx.uid,actorPersonId:admin.personId,reason,createdAt:now});
  return {schoolId:ctx.schoolId,...scope,revision,signatoryAssignments:assignments,signatoryAuthorityVerified:false};
 },saving?{}:{readOnly:true});
}
module.exports={mappingScope,scopeId,termBasis,subjectBasis,normalizeEntries,normalizeSignatoryRequirements,normalizeAdviserSlots,normalizeTemplateSource,advisoryPlacement,advisoryGrant,readAdviserCandidate,normalizeSignatoryAssignments,signatoryStaffProjection,workingPrintLayout,mappingProjection,readMapping,saveAcademicFormMapping,academicSignatoryAction};
