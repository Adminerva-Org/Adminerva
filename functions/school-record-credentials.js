"use strict";
// A document draft is not a statutory form. Preserve the canonical grade
// revision and source references; never calculate or overwrite grades here.
const {createHash}=require("node:crypto");
const {releasedComputationEvidenceMatches}=require("./school-grade-computation-evidence.js");
const {readCorrectedAcademicRelease}=require("./school-corrected-release-evidence.js");
const {FieldValue}=require("firebase-admin/firestore");
const {TenantAccessError}=require("./tenant-access.js");
const {externalView}=require("./school-external-academic-records.js");
const {periodCoverage,formReadiness}=require("./school-academic-form-readiness.js");
const {academicIdentityProjection}=require("./school-legal-identity.js");
const {readDeliberationRecordContext:canonicalDeliberationReader}=require("./school-deliberation-record-context.js");
const {readMapping,saveAcademicFormMapping,academicSignatoryAction}=require("./school-academic-form-mapping.js");
const {readAcademicResults,saveAcademicResultPolicy}=require("./school-academic-results.js");
const ACTIONS=new Set(["academic_record_years","academic_record_packet","review_academic_document_evidence","record_academic_document_evidence_review","save_academic_form_mapping","list_academic_signatory_candidates","save_academic_signatory_assignments","save_academic_result_policy","get_certificate_template","save_certificate_template","prepare_enrollment_certificate","get_enrollment_certificate","issue_enrollment_certificate","revoke_enrollment_certificate","verify_enrollment_certificate","record_good_moral_attestation","withdraw_good_moral_attestation"]);
// A working packet fingerprint identifies the evidence snapshot, not an issued form.
function academicPacketFingerprint(packet){
 const {generatedAt,packetFingerprint,...evidence}=packet;
 return hash("academic_record_working_snapshot_v1",evidence);
}
// Evidence review belongs to the existing request; it is not issuance or approval.
function academicRequestMode(type){return type==="report_card"?"sf9":type==="transcript_of_records"?"sf10":null;}
function academicReviewDigest(record){
 const {digest,createdAt,...basis}=record;return hash("academic_document_evidence_review_v1",basis);
}
function academicReviewMatches(record,request,requestId){
 try{
  return Boolean(record&&request&&record.version===1&&record.schoolId===request.schoolId&&record.personId===request.personId&&record.requestId===requestId&&record.mode===academicRequestMode(request.type)&&record.type===request.type&&
    (record.mode==="sf9"?typeof record.yearId==="string"&&!!record.yearId:record.yearId===null)&&
    Number.isSafeInteger(record.revision)&&record.revision>=2&&record.revision<=request.revision&&typeof record.actorUid==="string"&&!!record.actorUid&&typeof record.actorPersonId==="string"&&!!record.actorPersonId&&
    typeof record.reason==="string"&&record.reason.length>=12&&record.reason.length<=500&&/^[a-f0-9]{64}$/.test(record.packetFingerprint||"")&&record.officialFormReady===false&&record.state==="evidence_reviewed"&&
    Array.isArray(record.blockers)&&record.blockers.every(x=>typeof x==="string")&&Array.isArray(record.remainingReview)&&record.remainingReview.every(x=>typeof x==="string")&&
    Array.isArray(record.gradeBindings)&&record.gradeBindings.length<=250&&new Set(record.gradeBindings.map(x=>x.offeringId)).size===record.gradeBindings.length&&
    record.gradeBindings.every(x=>typeof x.offeringId==="string"&&!!x.offeringId&&Number.isSafeInteger(x.releasedRevision)&&x.releasedRevision>0&&typeof x.sourceDigest==="string"&&!!x.sourceDigest)&&
    record.digest===academicReviewDigest(record));
 }catch{return false;}
}
function academicReviewState(review,packet){
 if(!review)return "not_reviewed";
 if(review.schoolId!==packet.schoolId||review.personId!==packet.personId||review.mode!==packet.mode||review.yearId!==packet.yearId)return "different_scope";
 return review.packetFingerprint===packet.packetFingerprint?"current_evidence_review":"outdated_evidence_review";
}
function academicReleaseHold(head){
 return Boolean(head&&(Object.hasOwn(head,"academicRecordReview")||(head.officialRecording?.origin==="approved_grade_correction"&&!/^[a-f0-9]{64}$/.test(head.correctedReleaseDigest||""))));
}
function canonicalValue(value){
  if(Array.isArray(value))return value.map(canonicalValue);
  if(value&&typeof value==="object")return Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonicalValue(value[key])]));
  return value;
}
const hash=(...parts)=>createHash("sha256").update(JSON.stringify(canonicalValue(parts))).digest("hex");
const certificateDigest=value=>hash(value);
function deny(code,message){throw new TenantAccessError(code,message);}
function id(raw,max=128){if(typeof raw!=="string"||!new RegExp("^[A-Za-z0-9][A-Za-z0-9_-]{0,"+(max-1)+"}$").test(raw))deny("invalid-argument","Invalid record identifier.");return raw;}
function str(raw,label,max=160,required=true){const s=typeof raw==="string"?raw.trim():"";if((required&&!s)||s.length>max)deny("invalid-argument","Review "+label+".");return s;}
function revision(value,min=1){if(!Number.isSafeInteger(value)||value<min)deny("invalid-argument","Refresh the record before continuing.");return value;}
function own(doc,schoolId){return doc.exists&&doc.data().schoolId===schoolId;}
const CREDENTIAL_TYPES=Object.freeze({
  certificate_of_enrollment:{prefix:"COE",title:"Certificate of Enrollment"},
  graduation_certificate:{prefix:"GRAD",title:"Certificate of Graduation"},
  transfer_certificate:{prefix:"TRF",title:"Certificate of Transfer-out"},
  good_moral_certificate:{prefix:"GMC",title:"Certificate of Good Moral Character"}
});
function credentialType(type="certificate_of_enrollment"){
  if(!Object.hasOwn(CREDENTIAL_TYPES,type))deny("invalid-argument","Choose an institutional certificate type.");
  return type;
}
function eligibleRegistration(type,row){
  if(!row)return false;
  if(type==="certificate_of_enrollment")return row.status==="active";
  if(type==="graduation_certificate")return row.status==="ended"&&row.endReasonType==="progression"&&row.progressionType==="graduation";
  if(type==="transfer_certificate")return row.status==="ended"&&row.endReasonType==="transfer_out";
  if(type==="good_moral_certificate")return row.status==="active"||(row.status==="ended"&&["transfer_out","progression","withdrawal"].includes(row.endReasonType));
  return false;
}
function certificateReference(schoolId,requestId,type){
 return CREDENTIAL_TYPES[credentialType(type)].prefix+"-"+hash(schoolId,requestId).slice(0,32).toUpperCase();
}
function certificateSnapshotMatches(row,snapshot,digest){
 return Boolean(snapshot&&typeof snapshot==="object"&&typeof digest==="string"&&certificateDigest(snapshot)===digest&&
  typeof snapshot.registrationId==="string"&&snapshot.registrationId&&
  (!row.requestedRegistrationId||row.requestedRegistrationId===snapshot.registrationId)&&
  (row.type==="certificate_of_enrollment"?(!snapshot.type||snapshot.type===row.type):snapshot.type===row.type));
}
function issuedCertificateMatches(row,schoolId,requestId){
 return Boolean(row.schoolId===schoolId&&row.generationMode==="institutional"&&row.status==="released"&&
  Object.hasOwn(CREDENTIAL_TYPES,row.type)&&["issued","revoked"].includes(row.credentialState||"issued")&&
  row.releaseReference===certificateReference(schoolId,requestId,row.type)&&
  certificateSnapshotMatches(row,row.issuedCertificate,row.issuedDigest));
}
function graduationAuditMatches({schoolId,personId,registrationId,registration,audits}){
 if(registration.schoolId!==schoolId||registration.personId!==personId||
    !eligibleRegistration("graduation_certificate",registration)||registration.graduated!==true||registration.progressedToRegistrationId||
    !Array.isArray(audits)||audits.length!==1)return false;
 const row=audits[0];
 return row.schoolId===schoolId&&row.personId===personId&&row.registrationId===registrationId&&
  row.action==="student_registration_progressed"&&row.progressionType==="graduation"&&!row.targetRegistrationId&&
  row.fromYearId===registration.yearId&&row.fromProgramId===registration.programId&&row.fromTermId===registration.termId&&row.fromSectionId===registration.sectionId;
}
// Report a recorded progression decision, not a newly calculated eligibility result.
function academicProgressionContext({schoolId,personId,registrationId,registration,audits,rows,target}){
 const base={registrationId,yearId:registration.yearId||null,termId:registration.termId||null,sectionId:registration.sectionId||null};
 const unresolved={...base,state:"review_required",outcome:null};
 if(registration.schoolId!==schoolId||registration.personId!==personId)return unresolved;
 if(registration.status==="active"&&!registration.progressedToRegistrationId&&!registration.graduated&&(!registration.progressionType||Boolean(registration.previousRegistrationId)&&["promotion","retention"].includes(registration.progressionType)))return {...base,state:"active_registration",outcome:null};
 if(registration.status==="ended"&&registration.endReasonType!=="progression"&&!registration.progressedToRegistrationId&&!registration.graduated&&(!registration.progressionType||Boolean(registration.previousRegistrationId)&&["promotion","retention"].includes(registration.progressionType)))return {...base,state:"historical_placement",outcome:null};
 const outcome=registration.progressionType;
 if(registration.status!=="ended"||registration.endReasonType!=="progression"||!["promotion","retention","graduation"].includes(outcome)||audits.length!==1)return unresolved;
 const event=audits[0],targetId=registration.progressedToRegistrationId||null;
 if(event.schoolId!==schoolId||event.personId!==personId||event.registrationId!==registrationId||event.action!=="student_registration_progressed"||event.progressionType!==outcome||
    event.fromYearId!==registration.yearId||event.fromProgramId!==registration.programId||event.fromTermId!==registration.termId||event.fromSectionId!==registration.sectionId||
    (event.targetRegistrationId||null)!==targetId||event.gradeEvidenceVersion!==1||!/^[a-f0-9]{64}$/.test(event.gradeEvidenceToken||"")||
    !Array.isArray(event.gradeEvidence)||!event.gradeEvidence.length||event.gradeEvidence.length>100||event.completedCourseCount!==event.gradeEvidence.length)return unresolved;
 if(outcome==="graduation"){
   if(!graduationAuditMatches({schoolId,personId,registrationId,registration,audits})||target)return unresolved;
 }else if(!targetId||registration.graduated===true||!target||target.schoolId!==schoolId||target.personId!==personId||target.previousRegistrationId!==registrationId||
    target.yearId!==event.toYearId||target.programId!==event.toProgramId||target.termId!==event.toTermId||target.sectionId!==event.toSectionId||
    String(target.gradeLevel||"")!==String(event.toGradeLevel||"")||!["active","ended"].includes(target.status))return unresolved;
 const evidence=event.gradeEvidence,linked=rows.filter(r=>r.registrationId===registrationId);
 if(new Set(evidence.map(g=>g.offeringId)).size!==evidence.length||new Set(linked.map(g=>g.offeringId)).size!==linked.length||linked.length!==evidence.length||
    evidence.some(g=>typeof g.offeringId!=="string"||!g.offeringId||!Number.isSafeInteger(g.releasedRevision)||g.releasedRevision<1||!linked.some(r=>r.state==="released"&&r.offeringId===g.offeringId&&r.subjectId===g.subjectId&&r.releasedRevision===g.releasedRevision)))
    return {...base,state:"grade_evidence_changed",outcome:null};
 return {...base,state:"recorded_decision_matches_release_references",outcome,targetRegistrationId:targetId,gradeEvidenceToken:event.gradeEvidenceToken,gradeEvidence:evidence.map(g=>({offeringId:g.offeringId,subjectId:g.subjectId,releasedRevision:g.releasedRevision})).sort((a,b)=>a.offeringId.localeCompare(b.offeringId))};
}
function certificateTemplate(input){
  return {signatoryName:str(input.signatoryName,"signatory name"),signatoryTitle:str(input.signatoryTitle,"signatory title",100),
    schoolAddress:str(input.schoolAddress,"school address",220,false),schoolIdentifier:str(input.schoolIdentifier,"school identifier",80,false)};
}
function releasedGrade(row,schoolId,personId,offeringId,releasedRevision){
  return Boolean(row&&row.schoolId===schoolId&&row.personId===personId&&row.offeringId===offeringId&&row.status==="finalized"&&
    Number(row.finalizationRevision)===releasedRevision&&typeof row.finalGrade==="number"&&Number.isFinite(row.finalGrade));
}
// Evidence must refer to the exact official school placement. Never infer
// ownership from a matching subject, section label or student's name.
function academicPlacementMatches({schoolId,personId,offeringId,placement,enrollment,registration}){
 const dimensions=["yearId","termId","sectionId","programId"];
 return Boolean(placement&&enrollment&&registration&&enrollment.schoolId===schoolId&&registration.schoolId===schoolId&&
  enrollment.personId===personId&&registration.personId===personId&&enrollment.offeringId===offeringId&&
  ["active","ended"].includes(registration.status)&&["active","ended"].includes(enrollment.status)&&
  dimensions.every(key=>typeof placement[key]==="string"&&placement[key]&&enrollment[key]===placement[key]&&registration[key]===placement[key])&&
  typeof placement.subjectId==="string"&&placement.subjectId&&enrollment.subjectId===placement.subjectId);
}
function releasedAcademicEvidence({schoolId,personId,offeringId,placement,revision,grade,header}){
 const dimensions=["yearId","termId","subjectId","sectionId"];
 return Boolean(Number.isSafeInteger(revision)&&revision>0&&releasedGrade(grade,schoolId,personId,offeringId,revision)&&
  header?.schoolId===schoolId&&header.offeringId===offeringId&&header.status==="finalized"&&header.revision===revision&&
  Array.isArray(header.personIds)&&header.personIds.filter(id=>id===personId).length===1&&
  dimensions.every(key=>grade[key]===placement[key]&&header[key]===placement[key])&&
  typeof header.sourceDigest==="string"&&header.sourceDigest.length>0&&grade.sourceDigest===header.sourceDigest&&
  Number.isSafeInteger(header.sheetRevision)&&grade.sheetRevision===header.sheetRevision);
}
function currentLrnClaim(profile,claim,schoolId,personId){
 return Boolean(profile?.schoolId===schoolId&&profile.personId===personId&&profile.lrnState==="verified"&&/^\d{12}$/.test(profile.lrn||"")&&
  claim?.schoolId===schoolId&&claim.personId===personId&&claim.status==="active");
}
function duplicateReleasedSubjects(rows){
 const groups=new Map();
 for(const row of rows){
  if(row.state!=="released")continue;
  const key=JSON.stringify([row.yearId,row.termId,row.subjectId]);
  if(!groups.has(key))groups.set(key,[]);
  groups.get(key).push(row);
 }
 return [...groups.values()].filter(group=>group.length>1);
}
// Count distinct verified class offerings, never raw enrollment documents.
// courseCount is a minimum canonical roster count; selective/historical classes can add evidence.
function registrationEvidenceCoverage(registrationId,registration,enrollments,rows){
 const expected=registration.courseCount;
 const owned=enrollments.filter(row=>row.registrationId===registrationId);
 const ids=new Set(),issues=[];
 if(!Number.isSafeInteger(expected)||expected<1)issues.push("Recorded class count requires review.");
 for(const row of owned){
  if(typeof row.offeringId!=="string"||!row.offeringId||ids.has(row.offeringId)||
     !["active","ended"].includes(row.status)||
     ["schoolId","personId","yearId","termId","sectionId","programId"].some(key=>row[key]!==registration[key])){
   issues.push("Class ownership is missing, duplicated or inconsistent.");continue;
  }
  ids.add(row.offeringId);
 }
 const verified=rows.filter(row=>row.registrationId===registrationId&&ids.has(row.offeringId)&&row.state==="released");
 const releasedCount=new Set(verified.map(row=>row.offeringId)).size;
 if(ids.size<expected||!ids.size)issues.push("Incomplete canonical class coverage.");
 if(releasedCount!==ids.size)issues.push("Not all linked classes have verified released results.");
 return {expectedCount:Number.isSafeInteger(expected)&&expected>0?expected:null,linkedCount:ids.size,releasedCount,issues:[...new Set(issues)]};
}
async function registrarCredentialAction({db,ctx,input,requireMembership,student,readDeliberationRecordContext=canonicalDeliberationReader}){
  const root="schools/"+ctx.schoolId+"/",schoolRef=db.doc("platform_schools/"+ctx.schoolId),
    memberRef=db.doc(root+"memberships/"+ctx.uid);
  const templateRef=type=>db.doc(root+"configuration/registrar_"+(type==="certificate_of_enrollment"?"enrollment_certificate":credentialType(type)));
  await requireMembership(ref=>ref.get());
  const audit=(personId,action,extra={})=>({schoolId:ctx.schoolId,personId,actorUid:ctx.uid,action,...extra,createdAt:FieldValue.serverTimestamp()});
  function template(doc){
    if(!doc.exists)return {revision:0,signatoryName:"",signatoryTitle:"",schoolAddress:"",schoolIdentifier:""};
    if(!own(doc,ctx.schoolId)||!Number.isSafeInteger(doc.data().revision)||doc.data().revision<1)deny("data-loss","Certificate template ownership or revision is inconsistent.");
    return {revision:doc.data().revision,...certificateTemplate(doc.data())};
  }
  async function bounded(query,max,label,read=ref=>ref.get()){
    const snap=await read(query.limit(max+1));if(snap.size>max)deny("resource-exhausted",label+" exceeds the safe preparation limit. Select a narrower academic year or contact the Registrar.");
    return snap.docs.filter(doc=>own(doc,ctx.schoolId));
  }
  async function label(read,collection,recordId){
    if(!recordId)return "";
    const doc=await read(db.doc(root+collection+"/"+id(recordId,330)));
    return own(doc,ctx.schoolId)?String(doc.data().name||recordId).slice(0,160):"";
  }
  if(input.action==="save_academic_result_policy")return saveAcademicResultPolicy({db,ctx,input,requireMembership});
  if(input.action==="save_academic_form_mapping")return saveAcademicFormMapping({db,ctx,input,requireMembership});
  if(["list_academic_signatory_candidates","save_academic_signatory_assignments"].includes(input.action))return academicSignatoryAction({db,ctx,input,requireMembership});
  if(input.action==="academic_record_years"){
    const personId=id(input.personId);await student(personId);
    return db.runTransaction(async tx=>{
      const read=ref=>tx.get(ref);await requireMembership(read);await student(personId,read);
      const snap=await read(db.collection(root+"student_registrations").where("personId","==",personId).limit(101));
      if(snap.size>100)deny("resource-exhausted","Registration history exceeds the safe academic-year review limit.");
      if(snap.docs.some(doc=>!own(doc,ctx.schoolId)||doc.data().personId!==personId))
        deny("data-loss","Registration history ownership requires reconciliation.");
      const years=[...new Set(snap.docs.map(doc=>doc.data().yearId).filter(Boolean))];
      return {items:await Promise.all(years.map(async yearId=>({yearId,label:await label(read,"academic_years",yearId)||yearId})))};
    },{readOnly:true});
  }
  async function readAcademicPacket(tx,selection){
    const read=ref=>tx.get(ref);
    await requireMembership(read);
    const personId=id(selection.personId),yearId=selection.yearId?id(selection.yearId):null,mode=selection.mode;
    if(!["sf9","sf10"].includes(mode)||(mode==="sf9"&&!yearId))deny("invalid-argument","Choose an academic record type and academic year for SF9 preparation.");
    const a=await student(personId,read),profile=await read(db.doc(root+"student_registrar_profiles/"+personId));
    if(profile.exists&&(!own(profile,ctx.schoolId)||profile.data().personId!==personId))deny("data-loss","Student profile ownership mismatch.");
    const q=collection=>{let query=db.collection(root+collection).where("personId","==",personId);if(yearId)query=query.where("yearId","==",yearId);return query;};
    // Do not silently discard corrupt or foreign ownership from the evidence packet.
    const packetRows=async(query,max,label)=>{const snap=await read(query.limit(max+1));if(snap.size>max)deny("resource-exhausted",label+" exceeds the safe preparation limit. Select a narrower academic year.");if(snap.docs.some(doc=>!own(doc,ctx.schoolId)||doc.data().personId!==personId))deny("data-loss",label+" ownership requires reconciliation.");return snap.docs;};
    const [registrations,enrollments,gradeDocs]=await Promise.all([
      packetRows(q("student_registrations"),100,"Registration history"),
      packetRows(q("enrollments"),250,"Class enrollment history"),
      packetRows(q("class_record_period_grades"),250,"Grade history")
    ]);
    const blockers=[],gradeMap=new Map(),ambiguousGradeIds=new Set(),enrollmentMap=new Map(),ambiguousEnrollmentIds=new Set(),registrationMap=new Map(registrations.map(doc=>[doc.id,doc.data()]));
    for(const doc of enrollments){
      const row=doc.data();
      if(typeof row.offeringId!=="string"||!row.offeringId){blockers.push("A class enrollment has no canonical offering reference.");continue;}
      if(enrollmentMap.has(row.offeringId))ambiguousEnrollmentIds.add(row.offeringId);else enrollmentMap.set(row.offeringId,row);
    }
    for(const doc of gradeDocs){
      const row=doc.data();
      if(typeof row.offeringId!=="string"||!row.offeringId){blockers.push("A grade record has no canonical offering reference.");continue;}
      if(gradeMap.has(row.offeringId)||doc.id!==hash(row.offeringId,personId))ambiguousGradeIds.add(row.offeringId);if(!gradeMap.has(row.offeringId)||doc.id===hash(row.offeringId,personId))gradeMap.set(row.offeringId,doc);
    }
    if(!registrations.length)blockers.push("No official registration history in the selected scope.");
    const profileData=profile.exists?profile.data():null;
    const claim=profileData&&/^\d{12}$/.test(profileData.lrn||"")?await read(db.doc(root+"student_lrn_claims/"+hash("lrn",profileData.lrn))):null;
    const lrnVerified=currentLrnClaim(profileData,claim?.exists?claim.data():null,ctx.schoolId,personId);
    if(!lrnVerified)blockers.push("Verified learner reference number or its active identity claim is missing or inconsistent.");
    // Include historical grade records even after section movement or ended enrollment.
    // Do not treat an ended class without a grade as completed.
    const offeringIds=[...new Set([...enrollmentMap.keys(),...gradeMap.keys()])];
    if(offeringIds.length>250)deny("resource-exhausted","Academic evidence scope exceeds 250 class offerings. Select a single academic year.");
    const rows=await Promise.all(offeringIds.map(async offeringId=>{
      id(offeringId,330);
      const finalizationRef=db.doc(root+"class_record_finalizations/"+offeringId);
      const [offering,finalization]=await Promise.all([read(db.doc(root+"course_offerings/"+offeringId)),read(finalizationRef)]);
      const enrollment=enrollmentMap.get(offeringId),gradeDoc=gradeMap.get(offeringId),revision=own(finalization,ctx.schoolId)?Number(finalization.data().releasedRevision)||0:0;
      const placement=own(offering,ctx.schoolId)?offering.data():gradeDoc?.data()||enrollment||{};
      const [yearName,termName,subjectName,sectionName]=await Promise.all([
        label(read,"academic_years",placement.yearId),label(read,"terms",placement.termId),
        label(read,"subjects",placement.subjectId),label(read,"sections",placement.sectionId)]);
      const base={offeringId,yearId:placement.yearId||"",termId:placement.termId||"",subjectId:placement.subjectId||"",sectionId:placement.sectionId||"",
        yearName,termName,subjectName,sectionName,registrationId:enrollment?.registrationId||null,enrollmentStatus:enrollment?.status||"not_found"};
      if(ambiguousGradeIds.has(offeringId)||ambiguousEnrollmentIds.has(offeringId))return {...base,state:"ambiguous_evidence",releasedRevision:null,finalGrade:null};
      if((yearId&&placement.yearId!==yearId)||!yearName||!termName||!subjectName||!sectionName||!own(offering,ctx.schoolId))
        return {...base,state:"unresolved_placement",releasedRevision:null,finalGrade:null};
      if(!enrollment||!enrollment.registrationId||!registrationMap.has(enrollment.registrationId))
        return {...base,state:"unresolved_registration",releasedRevision:null,finalGrade:null};
      const reg=registrationMap.get(enrollment.registrationId);
      if(!academicPlacementMatches({schoolId:ctx.schoolId,personId,offeringId,placement,enrollment,registration:reg}))
        return {...base,state:"unresolved_registration",releasedRevision:null,finalGrade:null};
      if(!Number.isSafeInteger(revision)||revision<1||!gradeDoc)return {...base,state:"missing_released_grade",releasedRevision:null,finalGrade:null};
      // Read immutable released versions even when the mutable head happens to
      // have the same revision. A newer unreleased head is never a report result.
      const [evidence,headerDoc]=await Promise.all([read(gradeDoc.ref.collection("revisions").doc(String(revision))),read(finalizationRef.collection("revisions").doc(String(revision)))]);
      const grade=evidence.exists?evidence.data():null,header=headerDoc.exists?headerDoc.data():null;
      if(academicReleaseHold(finalization.data()))return {...base,state:"academic_record_reconciliation_required",releasedRevision:revision,finalGrade:null};
      if(finalization.data().offeringId!==offeringId||!releasedAcademicEvidence({schoolId:ctx.schoolId,personId,offeringId,placement,revision,grade,header})||!releasedComputationEvidenceMatches(header,grade,finalization.data()))
        return {...base,state:"unresolved_released_revision",releasedRevision:revision,finalGrade:null};
      const head=finalization.data(),corrected=head.officialRecording?.origin==="approved_grade_correction"||Object.hasOwn(head,"correctedReleaseDigest")||Object.hasOwn(header,"correction");
      const correctedEvidence=corrected?await readCorrectedAcademicRelease({get:async path=>(await read(db.doc(root+path))).data(),head,header,grade,personId,registrationId:enrollment.registrationId,
        scope:{schoolId:ctx.schoolId,offeringId,yearId:placement.yearId,termId:placement.termId,programId:placement.programId,sectionId:placement.sectionId,subjectId:placement.subjectId}}):null;
      if(corrected&&!correctedEvidence)return {...base,state:"academic_record_reconciliation_required",releasedRevision:revision,finalGrade:null};
      return {...base,state:"released",releasedRevision:revision,gradeRecordId:gradeDoc.id,sourceDigest:header.sourceDigest,sheetRevision:header.sheetRevision,finalGrade:grade.finalGrade,
        ...(correctedEvidence?{correctedReleaseDigest:correctedEvidence.releaseDigest,correctedClosureRevision:correctedEvidence.closureRevision}:{}),
        ...(header.computationEvidence?{computationEvidenceDigest:header.computationEvidence.digest,computationAssignmentRevision:header.computationEvidence.assignmentRevision}:{}),
        initialGrade:Number.isFinite(grade.initialGrade)?grade.initialGrade:null,periodGrade:Number.isFinite(grade.periodGrade)?grade.periodGrade:null};
    }));
    const enrollmentRows=enrollments.map(doc=>doc.data());
    const registrationCoverage=registrations.map(doc=>{
      const reg=doc.data(),coverage=registrationEvidenceCoverage(doc.id,reg,enrollmentRows,rows);
      for(const issue of coverage.issues)blockers.push("Registration "+doc.id+": "+issue);
      return {registrationId:doc.id,yearId:reg.yearId||null,termId:reg.termId||null,...coverage};
    });
    const conflicts=duplicateReleasedSubjects(rows);
    for(const group of conflicts)blockers.push("Multiple released class results for "+(group[0].subjectName||group[0].subjectId)+" in "+group[0].yearName+" / "+group[0].termName+". Review section changes or duplicate subject evidence; no result has been automatically selected.");
    const unresolved=rows.filter(row=>row.state!=="released").length;
    if(unresolved)blockers.push(unresolved+" class result(s) have unresolved placement or released-grade evidence.");
    if(!rows.length)blockers.push("No local class result evidence found.");
    // External year labels are not interchangeable with canonical year IDs.
    // Only an all-year SF10 working packet includes verified previous-school records.
    let externalRecords=[];
    if(mode==="sf10"&&!yearId){
      const external=await packetRows(db.collection(root+"student_external_academic_records").where("personId","==",personId),100,"Previous-school evidence");
      const retained=external.filter(doc=>doc.data().state!=="archived");
      externalRecords=retained.filter(doc=>doc.data().state==="verified").map(externalView);
      if(retained.some(doc=>doc.data().state!=="verified"))blockers.push("Some previous-school academic evidence remains unverified and is excluded from the working results.");
      if(own(profile,ctx.schoolId)&&profile.data().previousSchool&&!externalRecords.length)blockers.push("Previous school is recorded; no verified previous-school academic evidence is available.");
    }
    const years=[...new Set(registrations.map(doc=>doc.data().yearId).filter(Boolean))];
    // Reuse canonical term catalog; no calendar inferred from quarter/semester labels.
    const scopes=new Map();
    for(const doc of registrations){
      const row=doc.data();
      if(row.yearId&&row.programId)scopes.set(JSON.stringify([row.yearId,row.programId]),[id(row.yearId),id(row.programId)]);
    }
    if(scopes.size>40)deny("resource-exhausted","Academic period coverage exceeds the safe scope. Select a single academic year.");
    const terms=(await Promise.all([...scopes.values()].map(async ([year,program])=>{
      const snap=await read(db.collection(root+"terms").where("yearId","==",year).where("programId","==",program).limit(51));
      if(snap.size>50)deny("resource-exhausted","Academic period configuration requires reconciliation.");
      if(snap.docs.some(doc=>!own(doc,ctx.schoolId)||doc.data().yearId!==year||doc.data().programId!==program))deny("data-loss","Academic period ownership requires reconciliation.");
      return snap.docs.map(doc=>({...doc.data(),termId:doc.id}));
    }))).flat();
    const registrationRows=registrations.map(doc=>({...doc.data(),registrationId:doc.id}));
    const periods=periodCoverage({schoolId:ctx.schoolId,registrations:registrationRows,terms,rows});
    const mappings=(await Promise.all(periods.groups.map(group=>readMapping({db,read,schoolId:ctx.schoolId,personId,mode,group,rows,registrations:registrationRows,terms})))).filter(Boolean);
    const academicResults=(await Promise.all(periods.groups.map(group=>readAcademicResults({db,read,schoolId:ctx.schoolId,group,rows,registrations:registrationRows,terms,sourceComplete:blockers.length===0})))).filter(Boolean);
    const progressed=registrationRows.some(r=>r.endReasonType==="progression"||r.progressedToRegistrationId||r.graduated);
    const movementAudits=progressed?await packetRows(db.collection(root+"directory_audit").where("personId","==",personId),500,"Progression audit history"):[];
    const progression=await Promise.all(registrationRows.map(async reg=>{
      const audits=movementAudits.map(doc=>doc.data()).filter(e=>e.action==="student_registration_progressed"&&e.registrationId===reg.registrationId);
      const target=reg.progressedToRegistrationId?await read(db.doc(root+"student_registrations/"+id(reg.progressedToRegistrationId,330))):null;
      return academicProgressionContext({schoolId:ctx.schoolId,personId,registrationId:reg.registrationId,registration:reg,audits,rows,target:target?.exists?target.data():null});
    }));
    // The same read transaction binds grade, identity and reviewed historical
    // deliberation evidence. No unavailable attendance is treated as zero.
    const deliberationContext=typeof readDeliberationRecordContext==="function"?await readDeliberationRecordContext({db,ctx,personId,registrations:registrationRows.map(r=>r.registrationId),tx}):[];
    if(!Array.isArray(deliberationContext)||deliberationContext.length>registrationRows.length||new Set(deliberationContext.map(r=>r.registrationId)).size!==deliberationContext.length||
      deliberationContext.some(r=>{const reg=registrationMap.get(r.registrationId);return !reg||r.schoolId!==ctx.schoolId||["yearId","programId","termId","sectionId"].some(k=>r[k]!==reg[k]);}))deny("data-loss","Deliberation context scope requires reconciliation.");
    const identity=academicIdentityProjection({person:a.data,profile:profileData,lrnVerified});
    const readiness=formReadiness({mode,yearId,periods,sourceComplete:blockers.length===0,lrnVerified,profile:profileData,person:a.data,externalRecords});
    const closedContext=deliberationContext.filter(r=>r.state==="closed_review_context");
    readiness.deliberationContextState=typeof readDeliberationRecordContext!=="function"?"integration_pending":closedContext.length?"historical_review_context_available":deliberationContext.length?"review_required":"no_verified_context";
    readiness.deliberationReviewCount=closedContext.length;
    readiness.deliberationScopeCount=registrationRows.length;
    readiness.deliberationIssues=["Attendance and conduct form fields require current authorized review; historical closure context is not an official form.",
      ...deliberationContext.filter(r=>r.state!=="closed_review_context").map(r=>"Registration "+r.registrationId+": deliberation context requires review ("+r.state+").")];
    readiness.identityFieldsAvailable=identity.state==="fields_available";
    readiness.identityIssues=identity.blockers;
    readiness.progressionIssues=progression.filter(r=>["review_required","grade_evidence_changed"].includes(r.state)).map(r=>"Registration "+r.registrationId+": recorded progression evidence requires reconciliation.");
    readiness.aggregationPreviewComplete=academicResults.length>0&&academicResults.length===periods.groups.length&&academicResults.every(group=>group.averages.length>0&&group.averages.every(row=>row.grade!==null));
    readiness.mappingReviewComplete=mappings.length>0&&mappings.length===periods.groups.length&&mappings.every(mapping=>mapping.reviewedForCurrentPacket);
    readiness.mappingIssues=mappings.flatMap(mapping=>mapping.issues);
    const layouts=mappings.map(m=>m.workingPrintLayout);
    readiness.workingPrintLayout=mappings.length>0&&mappings.length===periods.groups.length&&layouts.every(l=>l&&JSON.stringify(l)===JSON.stringify(layouts[0]))?layouts[0]:null;
    readiness.workingPrintLayoutState=readiness.workingPrintLayout?"consistent_working_layout":layouts.some(Boolean)?"mixed_or_incomplete_layout":"default_working_layout";
    readiness.templateSourceReviewsRecorded=mappings.length>0&&mappings.length===periods.groups.length&&mappings.every(m=>m.templateSourceState==="school_source_review_recorded");
    readiness.officialTemplateVerified=false;
    readiness.templateSourceIssues=[...(readiness.templateSourceReviewsRecorded?[]:["Record issuing authority, form version and source reference for every applicable form scope."]),"Institution-recorded source metadata is not verified statutory layout evidence. Official issuance remains unavailable."];
    readiness.signatoryRequirementsRecorded=mappings.length>0&&mappings.length===periods.groups.length&&mappings.every(m=>m.signatoryRequirementsState==="requirements_recorded");
    readiness.signatoryDesignationsCurrent=readiness.signatoryRequirementsRecorded&&mappings.every(m=>["scope_designations_current","packet_candidates_current"].includes(m.signatoryDesignationState));
    readiness.signatoryAuthorityVerified=false;
    readiness.signatoryIssues=[...(readiness.signatoryRequirementsRecorded?[]:["Review the signatory slots required by each applicable institutional form template."]),
      ...(readiness.signatoryDesignationsCurrent?[]:["Review missing or changed staff designations; resolve student-specific roles separately."]),
      "Document-specific signature and issuance authority remain unverified."];
    const packet={schoolId:ctx.schoolId,mode,personId,yearId,studentName:a.data.displayName||"",studentNumber:a.data.studentNumber||"",
      lrnVerified,identity,progression,deliberationContext,academicYears:years,
      rows:rows.sort((a,b)=>a.yearName.localeCompare(b.yearName)||a.termName.localeCompare(b.termName)||a.subjectName.localeCompare(b.subjectName)),
      externalRecords,blockers:[...new Set(blockers)],registrationCoverage,periods,mappings,academicResults,readiness,completeWithinScope:blockers.length===0,officialForm:false,generatedAt:Date.now()};
    return {...packet,packetFingerprint:academicPacketFingerprint(packet)};
  }
  if(input.action==="academic_record_packet")return db.runTransaction(tx=>readAcademicPacket(tx,input),{readOnly:true});
  if(["review_academic_document_evidence","record_academic_document_evidence_review"].includes(input.action)){
    if(ctx.platformOverride)deny("permission-denied","Actual school Registrar membership is required.");
    const saving=input.action==="record_academic_document_evidence_review",requestId=id(input.requestId),personId=id(input.personId),expected=revision(input.expectedRevision),
      yearId=input.yearId?id(input.yearId):null,requestRef=db.doc(root+"student_document_requests/"+requestId);
    return db.runTransaction(async tx=>{
      const read=ref=>tx.get(ref);
      await requireMembership(read);
      const [school,member,requestDoc]=await Promise.all([read(schoolRef),read(memberRef),read(requestRef)]),m=member.data(),request=requestDoc.data();
      if(!["active","pilot"].includes(school.data()?.state)||!own(member,ctx.schoolId)||m.status!=="active"||!m.roles?.includes("registrar")||typeof m.personId!=="string"||!m.personId)
        deny("permission-denied","An active school Registrar is required for document evidence review.");
      const actor=await read(db.doc(root+"people/"+id(m.personId)));
      if(!own(actor,ctx.schoolId)||actor.data().kind!=="staff"||actor.data().status!=="active"||actor.data().authUid!==ctx.uid)deny("permission-denied","Linked Registrar staff identity required.");
      const mode=academicRequestMode(request?.type);
      if(!own(requestDoc,ctx.schoolId)||request.personId!==personId||!mode||request.generationMode!=="external")deny("not-found","Academic document request not found.");
      if(request.revision!==expected||!["in_review","ready","released"].includes(request.status))deny("failed-precondition","Refresh the document request before reviewing evidence.");
      if(mode==="sf9"&&!yearId||mode==="sf10"&&yearId)deny("invalid-argument","Choose the exact report card year, or all years for permanent-record evidence.");
      const packet=await readAcademicPacket(tx,{personId,mode,yearId});
      const history=await read(requestRef.collection("academic_evidence_reviews").orderBy("revision","desc").limit(51));
      if(history.size>50)deny("resource-exhausted","Evidence review history exceeds the safe review limit.");
      const rows=history.docs.map(doc=>{const row=doc.data();if(doc.id!==String(row.revision)||!academicReviewMatches(row,request,requestId))deny("data-loss","Academic document evidence review history requires reconciliation.");return row;});
      const latest=rows[0]||null,pointer=request.academicEvidenceReview||null;
      if(rows.some((r,i)=>i>0&&(r.revision>=rows[i-1].revision||r.yearId!==latest.yearId||r.mode!==latest.mode)))
        deny("data-loss","Academic document review revisions or scope require reconciliation.");
      if(Object.hasOwn(request,"academicEvidenceReview")&&(!pointer||!latest||pointer.revision!==latest.revision||pointer.digest!==latest.digest)||!pointer&&latest)
        deny("data-loss","Academic document evidence review pointer requires reconciliation.");
      const summary={schoolId:ctx.schoolId,personId,requestId,requestRevision:expected,requestStatus:request.status,mode,yearId,packetFingerprint:packet.packetFingerprint,
        officialFormReady:false,canIssue:false,evidenceReviewState:academicReviewState(latest,packet),
        blockers:[...new Set([...packet.blockers,...packet.readiness.blockers,...(packet.readiness.identityIssues||[]),...(packet.readiness.progressionIssues||[]),...(packet.readiness.deliberationIssues||[]),...(packet.readiness.signatoryIssues||[]),...(packet.readiness.templateSourceIssues||[]),...(packet.readiness.mappingReviewComplete?[]:["Reporting mapping requires review."]),...(packet.readiness.aggregationPreviewComplete?[]:["Final academic result preparation requires review."])])],
        remainingReview:packet.readiness.remainingReview,
        history:rows.map(r=>({revision:r.revision,yearId:r.yearId,packetFingerprint:r.packetFingerprint,digest:r.digest,reason:r.reason,createdAt:r.createdAt?.toMillis?.()||null,state:r===latest?academicReviewState(r,packet):"superseded_evidence_review"})),
        externalReleaseReference:request.status==="released"?request.releaseReference||null:null};
      if(!saving)return summary;
      if(request.status!=="in_review")deny("failed-precondition","Only an in-review request may receive a new evidence review. Return a ready request to review first; released external requests remain historical.");
      const reason=str(input.reason,"evidence review reason",500);
      if(input.confirmReviewed!==true||reason.length<12||input.expectedPacketFingerprint!==packet.packetFingerprint)deny("failed-precondition","Review the current packet and document the evidence review reason.");
      if(rows.length>=50)deny("resource-exhausted","Evidence review history has reached the safe limit; review the request with the Registrar.");
      if(summary.evidenceReviewState==="different_scope")deny("failed-precondition","This request is bound to its previously reviewed academic year. Use a separate request for another year.");
      if(latest&&summary.evidenceReviewState==="current_evidence_review")deny("failed-precondition","This exact evidence is already reviewed for this request.");
      const nextRevision=expected+1,now=FieldValue.serverTimestamp();
      if(!Number.isSafeInteger(nextRevision))deny("resource-exhausted","Document review revision limit reached.");
      const record={version:1,schoolId:ctx.schoolId,personId,requestId,type:request.type,mode,yearId,revision:nextRevision,packetFingerprint:packet.packetFingerprint,
        actorUid:ctx.uid,actorPersonId:m.personId,reason,state:"evidence_reviewed",officialFormReady:false,blockers:summary.blockers,remainingReview:summary.remainingReview,
        gradeBindings:packet.rows.filter(r=>r.state==="released").map(r=>({offeringId:r.offeringId,releasedRevision:r.releasedRevision,sourceDigest:r.sourceDigest,...(r.correctedReleaseDigest?{correctedReleaseDigest:r.correctedReleaseDigest,correctedClosureRevision:r.correctedClosureRevision}: {})})).sort((a,b)=>a.offeringId.localeCompare(b.offeringId))};
      record.digest=academicReviewDigest(record);
      if(!academicReviewMatches(record,{...request,revision:nextRevision},requestId))deny("data-loss","Evidence review record could not be verified.");
      tx.create(requestRef.collection("academic_evidence_reviews").doc(String(nextRevision)),{...record,createdAt:now});
      tx.update(requestRef,{academicEvidenceReview:{revision:nextRevision,digest:record.digest},revision:nextRevision,updatedAt:now,updatedByUid:ctx.uid});
      tx.create(db.collection(root+"student_records_audit").doc(),audit(personId,"academic_document_evidence_reviewed",{requestId,revision:nextRevision,packetFingerprint:record.packetFingerprint,reviewDigest:record.digest,reason}));
      return {schoolId:ctx.schoolId,personId,requestId,requestRevision:nextRevision,reviewDigest:record.digest,packetFingerprint:record.packetFingerprint,state:"evidence_reviewed",canIssue:false};
    },saving?{}:{readOnly:true});
  }
  if(input.action==="get_certificate_template"){const type=credentialType(input.type);return {type,...template(await templateRef(type).get())};}
  if(input.action==="save_certificate_template"){
    const type=credentialType(input.type),ref=templateRef(type),details=certificateTemplate(input),expected=revision(input.expectedRevision,0),reason=str(input.reason,"change reason",500);
    if(reason.length<8)deny("invalid-argument","Record a template change reason.");
    await db.runTransaction(async tx=>{
      await requireMembership(ref=>tx.get(ref));
      const [member,current]=await Promise.all([tx.get(memberRef),tx.get(ref)]);
      if(!own(member,ctx.schoolId)||!member.data().roles?.includes("school_admin"))deny("permission-denied","Only a verified School Administrator may configure signatories.");
      const previous=template(current);if(previous.revision!==expected)deny("failed-precondition","Template changed. Refresh.");
      const now=FieldValue.serverTimestamp(),payload={schoolId:ctx.schoolId,...details,revision:expected+1,updatedAt:now,updatedByUid:ctx.uid};
      if(current.exists)tx.update(ref,payload);else tx.create(ref,payload);
      tx.create(db.collection(root+"student_records_audit").doc(),audit(null,"certificate_template_saved",{type,reason,revision:expected+1}));
    });
    return {type,...details,revision:expected+1};
  }
  if(input.action==="verify_enrollment_certificate"){
    const reference=str(input.reference,"certificate reference",100).toUpperCase();
    if(!/^(COE|GRAD|TRF|GMC)-[A-Z0-9]{20,64}$/.test(reference))deny("invalid-argument","Enter the certificate's Adminerva reference.");
    const snap=await db.collection(root+"student_document_requests").where("releaseReference","==",reference).limit(2).get();
    if(snap.size!==1||!own(snap.docs[0],ctx.schoolId)||snap.docs[0].data().generationMode!=="institutional")return {state:"not_found"};
    const row=snap.docs[0].data();if(row.status!=="released"||!row.issuedCertificate)return {state:"not_found"};
    if(!issuedCertificateMatches(row,ctx.schoolId,snap.docs[0].id))deny("data-loss","Certificate snapshot or reference integrity check failed.");
    await db.collection(root+"student_records_audit").add(audit(row.personId,"enrollment_certificate_reference_checked",{requestId:snap.docs[0].id}));
    return {state:row.credentialState==="revoked"?"revoked":"recorded",reference,issuedAt:row.issuedAt?.toMillis?.()||null,
      studentName:row.issuedCertificate.studentName,yearName:row.issuedCertificate.yearName,termName:row.issuedCertificate.termName,
      type:row.type,signatureVerified:false};
  }
  const requestId=id(input.requestId),requestRef=db.doc(root+"student_document_requests/"+requestId);
  function checkRequest(doc){
    if(!own(doc,ctx.schoolId)||!Object.hasOwn(CREDENTIAL_TYPES,doc.data().type)||doc.data().generationMode!=="institutional")
      deny("not-found","Institutional certificate request not found.");
    return doc.data();
  }
  async function snapshot(row,registrationId,read){
    const type=credentialType(row.type);
    if(row.requestedRegistrationId&&row.requestedRegistrationId!==registrationId)deny("failed-precondition","Use the original official registration linked to this request.");
    const personId=id(row.personId),[person,school,config,reg]=await Promise.all([
      read(db.doc(root+"people/"+personId)),read(schoolRef),read(templateRef(type)),read(db.doc(root+"student_registrations/"+id(registrationId)))
    ]);
    if(!own(person,ctx.schoolId)||person.data().kind!=="student"||!["active","archived"].includes(person.data().status)||
       !own(reg,ctx.schoolId)||reg.data().personId!==personId||!eligibleRegistration(type,reg.data())||
       (type==="certificate_of_enrollment"&&person.data().status!=="active"))
      deny("failed-precondition","The selected official registration is not eligible for this certificate.");
    if(type==="graduation_certificate"){
      const auditSnap=await read(db.collection(root+"directory_audit").where("registrationId","==",registrationId).where("action","==","student_registration_progressed").limit(2));
      if(!graduationAuditMatches({schoolId:ctx.schoolId,personId,registrationId,registration:reg.data(),audits:auditSnap.docs.map(doc=>doc.data())}))
        deny("failed-precondition","Graduation decision evidence requires Registrar reconciliation before preparing or issuing the certificate.");
    }
    if(type==="good_moral_certificate"){
      const attestation=row.moralAttestation;
      if(!attestation||attestation.status!=="approved"||attestation.registrationId!==registrationId||attestation.registrationRevision!==(Number(reg.data().revision)||1)||attestation.personRevision!==(Number(person.data().revision)||1))
        deny("failed-precondition","A current School Administrator attestation of the authorized office's documented approval is required.");
    }
    if(!school.exists||!["active","pilot"].includes(school.data().state))deny("failed-precondition","School is not active.");
    const t=template(config);if(!t.revision)deny("failed-precondition","School Administrator must configure the certificate signatory first.");
    const r=reg.data(),[yearName,termName,programName,sectionName]=await Promise.all([
      label(read,"academic_years",r.yearId),label(read,"terms",r.termId),label(read,"academic_programs",r.programId),label(read,"sections",r.sectionId)]);
    if(!yearName||!termName||!programName||!sectionName)deny("failed-precondition","Official placement labels are incomplete.");
    return {templateRevision:t.revision,registrationId,registrationRevision:Number(r.revision)||1,personRevision:Number(person.data().revision)||1,
      schoolName:str(school.data().displayName||school.data().name,"school name"),schoolAddress:t.schoolAddress,schoolIdentifier:t.schoolIdentifier,
      studentName:str(person.data().displayName,"student name"),studentNumber:person.data().studentNumber||"",yearName,termName,programName,sectionName,
      gradeLevel:r.gradeLevel||"",purpose:row.purpose||"",signatoryName:t.signatoryName,signatoryTitle:t.signatoryTitle,
      ...(type==="certificate_of_enrollment"?{}:{type,title:CREDENTIAL_TYPES[type].title,registrationOutcome:r.endReasonType||"active",...(type==="good_moral_certificate"?{attestationReference:row.moralAttestation.reference,attestationOffice:row.moralAttestation.office,attestationRevision:row.moralAttestation.revision}:{})})};
  }
  if(input.action==="get_enrollment_certificate"){
    const row=checkRequest(await requestRef.get());
    await student(id(row.personId));
    if(row.status==="released"&&row.issuedCertificate){
      if(!issuedCertificateMatches(row,ctx.schoolId,requestId))deny("data-loss","Certificate snapshot or reference integrity check failed.");
      return {schoolId:ctx.schoolId,personId:row.personId,requestId,type:row.type,state:row.credentialState||"issued",reference:row.releaseReference,issuedAt:row.issuedAt?.toMillis?.()||null,certificate:row.issuedCertificate,revision:Number(row.revision)||1};
    }
    if(row.certificateDraft&&!certificateSnapshotMatches(row,row.certificateDraft,row.certificateDraftDigest))
      deny("data-loss","Certificate draft integrity check failed. Reconcile the request before release.");
    const placementSnap=await db.collection(root+"student_registrations").where("personId","==",row.personId).limit(101).get();
    if(placementSnap.size>100)deny("resource-exhausted","Official placements exceed the safe preparation limit.");
    if(placementSnap.docs.some(doc=>!own(doc,ctx.schoolId)||doc.data().personId!==row.personId))
      deny("data-loss","Official placement ownership requires reconciliation.");
    const placements=placementSnap.docs.filter(doc=>eligibleRegistration(row.type,doc.data())&&(!row.requestedRegistrationId||doc.id===row.requestedRegistrationId));
    return {schoolId:ctx.schoolId,personId:row.personId,requestId,type:row.type,state:row.status,revision:Number(row.revision)||1,certificate:row.certificateDraft||null,attestation:row.moralAttestation?{status:row.moralAttestation.status,registrationId:row.moralAttestation.registrationId,reference:row.moralAttestation.reference,office:row.moralAttestation.office}:null,
      placements:await Promise.all(placements.map(async doc=>({registrationId:doc.id,label:[await label(ref=>ref.get(),"academic_years",doc.data().yearId),await label(ref=>ref.get(),"terms",doc.data().termId),await label(ref=>ref.get(),"sections",doc.data().sectionId)].join(" · ")})))};
  }
  const expected=revision(input.expectedRevision);
  if(input.action==="withdraw_good_moral_attestation"){
    const reason=str(input.reason,"withdrawal reason",500);
    if(reason.length<12)deny("invalid-argument","Document the withdrawal of authorized office approval.");
    await db.runTransaction(async tx=>{
      await requireMembership(ref=>tx.get(ref));
      const [member,requestDoc]=await Promise.all([tx.get(memberRef),tx.get(requestRef)]);
      const row=checkRequest(requestDoc);
      if(!own(member,ctx.schoolId)||!member.data().roles?.includes("school_admin"))deny("permission-denied","Only a verified School Administrator can withdraw office approval.");
      if(row.type!=="good_moral_certificate"||!["in_review","ready"].includes(row.status)||Number(row.revision)!==expected||row.moralAttestation?.status!=="approved")
        deny("failed-precondition","Refresh the pending Good Moral request before withdrawing approval. Revoke issued certificates separately.");
      const now=FieldValue.serverTimestamp(),attestation={...row.moralAttestation,status:"withdrawn",withdrawnByUid:ctx.uid,withdrawnAt:now,revision:expected+1};
      tx.update(requestRef,{moralAttestation:attestation,certificateDraft:FieldValue.delete(),certificateDraftDigest:FieldValue.delete(),status:"in_review",revision:expected+1,updatedAt:now,updatedByUid:ctx.uid});
      tx.create(requestRef.collection("certificate_revisions").doc(String(expected+1)),{schoolId:ctx.schoolId,personId:row.personId,state:"attestation_withdrawn",attestation,createdAt:now,actorUid:ctx.uid});
      tx.create(db.collection(root+"student_records_audit").doc(),audit(row.personId,"good_moral_attestation_withdrawn",{requestId,reason,revision:expected+1}));
    });
    return {revision:expected+1,state:"in_review"};
  }
  if(input.action==="record_good_moral_attestation"){
    const registrationId=id(input.registrationId),reference=str(input.reference,"authorized office reference",150),office=str(input.office,"authorized office",120),reason=str(input.reason,"review reason",500);
    if(reason.length<12||input.confirmSourceReviewed!==true)deny("invalid-argument","Confirm documented approval from the authorized office.");
    await db.runTransaction(async tx=>{
      await requireMembership(ref=>tx.get(ref));
      const [member,requestDoc,reg]=await Promise.all([tx.get(memberRef),tx.get(requestRef),tx.get(db.doc(root+"student_registrations/"+registrationId))]);
      const row=checkRequest(requestDoc);
      if(!own(member,ctx.schoolId)||!member.data().roles?.includes("school_admin"))deny("permission-denied","A verified School Administrator must record the authorized office approval.");
      if(row.type!=="good_moral_certificate"||!["in_review","ready"].includes(row.status)||Number(row.revision)!==expected)deny("failed-precondition","Refresh the Good Moral request before recording approval.");
      const person=await student(id(row.personId),ref=>tx.get(ref));
      if(!own(reg,ctx.schoolId)||reg.data().personId!==row.personId||!eligibleRegistration(row.type,reg.data()))deny("failed-precondition","Select an eligible official registration.");
      const now=FieldValue.serverTimestamp(),attestation={status:"approved",registrationId,registrationRevision:Number(reg.data().revision)||1,personRevision:Number(person.data.revision)||1,reference,office,revision:expected+1,recordedByUid:ctx.uid,recordedAt:now};
      tx.update(requestRef,{moralAttestation:attestation,certificateDraft:FieldValue.delete(),certificateDraftDigest:FieldValue.delete(),status:"in_review",revision:expected+1,updatedAt:now});
      tx.create(requestRef.collection("certificate_revisions").doc(String(expected+1)),{schoolId:ctx.schoolId,personId:row.personId,state:"attested",attestation,createdAt:now,actorUid:ctx.uid});
      tx.create(db.collection(root+"student_records_audit").doc(),audit(row.personId,"good_moral_attestation_recorded",{requestId,reason,revision:expected+1}));
    });return {revision:expected+1,state:"in_review"};
  }
  if(input.action==="prepare_enrollment_certificate"){
    const registrationId=id(input.registrationId);
    let draft;
    await db.runTransaction(async tx=>{
      await requireMembership(ref=>tx.get(ref));
      const row=checkRequest(await tx.get(requestRef));
      if(Number(row.revision)!==expected||!["in_review","ready"].includes(row.status))deny("failed-precondition","Start review and refresh the request.");
      draft=await snapshot(row,registrationId,ref=>tx.get(ref));
      const now=FieldValue.serverTimestamp();
      tx.update(requestRef,{certificateDraft:draft,certificateDraftDigest:certificateDigest(draft),status:"in_review",revision:expected+1,updatedAt:now,updatedByUid:ctx.uid});
      tx.create(requestRef.collection("certificate_revisions").doc(String(expected+1)),{schoolId:ctx.schoolId,personId:row.personId,state:"draft",certificate:draft,digest:certificateDigest(draft),createdAt:now,actorUid:ctx.uid});
      tx.create(db.collection(root+"student_records_audit").doc(),audit(row.personId,"enrollment_certificate_prepared",{requestId,revision:expected+1}));
    });
    return {certificate:draft,revision:expected+1,state:"in_review"};
  }
  if(input.action==="issue_enrollment_certificate"){
    const reason=str(input.reason,"release confirmation",500);
    if(reason.length<12||input.confirmRelease!==true)deny("invalid-argument","Confirm that the certificate is ready for institutional release.");
    let issued,reference;
    await db.runTransaction(async tx=>{
      await requireMembership(ref=>tx.get(ref));
      const row=checkRequest(await tx.get(requestRef));
      if(Number(row.revision)!==expected||row.status!=="ready"||!row.certificateDraft)deny("failed-precondition","Prepare and approve the certificate before release.");
      if(!certificateSnapshotMatches(row,row.certificateDraft,row.certificateDraftDigest))
        deny("data-loss","Certificate draft integrity check failed. Prepare and approve a new draft.");
      issued=await snapshot(row,row.certificateDraft.registrationId,ref=>tx.get(ref));
      reference=certificateReference(ctx.schoolId,requestId,row.type);
      if(certificateDigest(issued)!==row.certificateDraftDigest)deny("failed-precondition","Source registration, student or template changed. Prepare and approve a new draft.");
      const now=FieldValue.serverTimestamp();
      tx.update(requestRef,{status:"released",credentialState:"issued",issuedCertificate:issued,issuedDigest:certificateDigest(issued),releaseReference:reference,
        issuedAt:now,issuedByUid:ctx.uid,releasedAt:now,releasedByUid:ctx.uid,revision:expected+1,updatedAt:now,updatedByUid:ctx.uid});
      tx.create(requestRef.collection("certificate_revisions").doc(String(expected+1)),{schoolId:ctx.schoolId,personId:row.personId,state:"issued",certificate:issued,digest:certificateDigest(issued),reference,createdAt:now,actorUid:ctx.uid});
      tx.create(db.collection(root+"student_records_audit").doc(),audit(row.personId,"enrollment_certificate_issued",{type:row.type,requestId,reference,reason,revision:expected+1}));
    });
    return {state:"issued",reference,certificate:issued,revision:expected+1};
  }
  if(input.action==="revoke_enrollment_certificate"){
    const reason=str(input.reason,"revocation reason",500);if(reason.length<12)deny("invalid-argument","Record the reason for revocation.");
    await db.runTransaction(async tx=>{
      await requireMembership(ref=>tx.get(ref));
      const row=checkRequest(await tx.get(requestRef));
      if(Number(row.revision)!==expected||row.status!=="released"||row.credentialState!=="issued")deny("failed-precondition","Only a current issued certificate can be revoked.");
      const now=FieldValue.serverTimestamp();
      tx.update(requestRef,{credentialState:"revoked",revokedAt:now,revokedByUid:ctx.uid,revocationReason:reason,revision:expected+1,updatedAt:now});
      tx.create(db.collection(root+"student_records_audit").doc(),audit(row.personId,"enrollment_certificate_revoked",{requestId,reason,revision:expected+1}));
    });
    return {state:"revoked",revision:expected+1};
  }
  deny("invalid-argument","Unknown institutional record action.");
}
module.exports={ACTIONS,academicPacketFingerprint,academicReleaseHold,academicRequestMode,academicReviewDigest,academicReviewMatches,academicReviewState,academicProgressionContext,registrarCredentialAction,releasedGrade,certificateTemplate,certificateDigest,CREDENTIAL_TYPES,eligibleRegistration,academicPlacementMatches,releasedAcademicEvidence,currentLrnClaim,duplicateReleasedSubjects,registrationEvidenceCoverage,certificateReference,certificateSnapshotMatches,issuedCertificateMatches,graduationAuditMatches};
