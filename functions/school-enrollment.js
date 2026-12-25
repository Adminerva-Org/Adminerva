"use strict";
/**
 * School-scoped Enrollment & Registration.
 *
 * School Admin operates this during the current phase; the record model is
 * intentionally registrar-ready. Online applicants and onsite/manual entries
 * converge here before official student/person/class records are created.
 */
const {assertOfferingGradeWritable}=require("./school-grade-governance.js");
const {FieldValue,FieldPath}=require("firebase-admin/firestore");
const {createHash}=require("node:crypto");
const {readCorrectedAcademicRelease,gradeDigest:correctedGradeDigest}=require("./school-corrected-release-evidence.js");
const {getSchoolContext,TenantAccessError}=require("./tenant-access.js");
const {ACTIONS:ADMISSION_DOCUMENT_ACTIONS,admissionDocumentAction}=require("./school-admission-documents.js");
const {rosterEmailHash,normalizedRosterEmail}=require("./school-roster-identity.js");
const {guardianContactIdForEmail,guardianRelationshipId}=require("./school-guardian-identity.js");
const {readAccountReadiness}=require("./student-account-readiness.js");
const {legalNameReviewCurrent}=require("./school-student-records.js");

const EMAIL_TYPES=new Set(["personal","institutional"]);
const APPLICATION_REVIEW_TRANSITIONS={
  submitted:new Set(["needs_information","accepted","rejected"]),
  needs_information:new Set(["submitted","accepted","rejected"]),
  accepted:new Set(["needs_information","rejected"]),
  rejected:new Set(),
  withdrawn:new Set(),
  enrolled:new Set()
};
function canReviewApplication(from,to){
  return Object.hasOwn(APPLICATION_REVIEW_TRANSITIONS,from)&&APPLICATION_REVIEW_TRANSITIONS[from].has(to);
}
const REQUIREMENT_STATES=new Set(["missing","received","verified"]);
const ADMISSION_TYPES=["new","returning","transferee"];
function normalizeClearanceTypes(value){
  if(!Array.isArray(value)||value.some(type=>!ADMISSION_TYPES.includes(type))||new Set(value).size!==value.length)
    deny("invalid-argument","Choose valid applicant types for clearance.");
  return ADMISSION_TYPES.filter(type=>value.includes(type));
}
function enrollmentClearanceReady(row,policy){
  const type=ADMISSION_TYPES.includes(row?.applicationType)?row.applicationType:"new";
  if(!policy.requiredTypes.includes(type))return true;
  const clearance=row?.enrollmentClearance;
  return Boolean(row?.status==="accepted"&&clearance?.state==="cleared"&&clearance.policyRevision===policy.revision&&
    clearance.applicationRevision===(Number(row.revision)||1)&&typeof clearance.reference==="string"&&clearance.reference.trim());
}
function summarizeActivePlacements(rows,sections,scope){
  const people=new Map(),counts=new Map();let invalidRecords=0,activeRegistrationCount=0,unresolvedLearners=0,duplicateLearners=0;
  for(const row of rows){
    if(row.schoolId!==scope.schoolId||row.yearId!==scope.yearId||row.termId!==scope.termId||row.status!=="active"){invalidRecords++;continue;}
    activeRegistrationCount++;
    if(typeof row.personId!=="string"||!(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/).test(row.personId)){invalidRecords++;continue;}
    const records=people.get(row.personId)||[];records.push(row);people.set(row.personId,records);
  }
  for(const records of people.values()){
    if(records.length!==1){duplicateLearners++;continue;}
    const row=records[0],section=sections.get(row.sectionId);
    if(!section||section.schoolId!==scope.schoolId||section.programId!==scope.programId||row.programId!==scope.programId||
       String(row.gradeLevel||"")!==String(section.gradeLevel||"")){unresolvedLearners++;continue;}
    counts.set(row.sectionId,(counts.get(row.sectionId)||0)+1);
  }
  const bySection=[...counts].map(([sectionId,learnerCount])=>{const section=sections.get(sectionId);return {sectionId,sectionName:String(section.name||sectionId).slice(0,160),gradeLevel:String(section.gradeLevel||""),learnerCount};}).sort((a,b)=>a.gradeLevel.localeCompare(b.gradeLevel,undefined,{numeric:true})||a.sectionName.localeCompare(b.sectionName));
  const grades=new Map();for(const row of bySection)grades.set(row.gradeLevel,(grades.get(row.gradeLevel)||0)+row.learnerCount);
  return {activeRegistrationCount,uniqueLearners:people.size,assignedLearners:people.size-duplicateLearners-unresolvedLearners,duplicateLearners,unresolvedLearners,invalidRecords,
    byGrade:[...grades].map(([gradeLevel,learnerCount])=>({gradeLevel,learnerCount})),bySection};
}

// Annual coverage is distinct canonical person IDs, not a point-in-time headcount.
// Program/grade totals can overlap because a learner may have several placements.
function summarizeAnnualRegistrations(rows,{schoolId,yearId,terms,programs,sections}){
  const all=new Set(),active=new Set(),ended=new Set(),periodPeople=new Map(),programPeople=new Map(),gradePeople=new Map(),byPersonPeriod=new Map(),sectionPeople=new Map();
  let invalidRecords=0,unresolvedPlacementRecords=0,activeRecords=0,endedRecords=0;
  const endings={withdrawal:0,transfer_out:0,registration_cancelled:0,section_change:0,promotion:0,retention:0,graduation:0,other:0,unclassified:0};
  const add=(map,id,personId)=>{if(!map.has(id))map.set(id,new Set());map.get(id).add(personId);};
  for(const row of rows){
    if(row.schoolId!==schoolId||row.yearId!==yearId||!["active","ended"].includes(row.status)||typeof row.personId!=="string"||!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(row.personId)){invalidRecords++;continue;}
    all.add(row.personId);
    if(row.status==="active"){active.add(row.personId);activeRecords++;}
    else{
      ended.add(row.personId);endedRecords++;
      const outcome=row.endReasonType==="progression"?row.progressionType:row.endReasonType;
      endings[(row.endReasonType==="progression"?["promotion","retention","graduation"].includes(outcome):["withdrawal","transfer_out","registration_cancelled","section_change","other"].includes(outcome))?outcome:"unclassified"]++;
    }
    if(row.status==="active"&&typeof row.termId==="string"&&row.termId){const key=JSON.stringify([row.personId,row.termId]);byPersonPeriod.set(key,(byPersonPeriod.get(key)||0)+1);}
    const term=terms.get(row.termId),program=programs.get(row.programId),section=sections.get(row.sectionId);
    if(!term||term.schoolId!==schoolId||term.yearId!==yearId||term.programId!==row.programId||
       !program||program.schoolId!==schoolId||!section||section.schoolId!==schoolId||section.programId!==row.programId||
       !String(row.gradeLevel||"").trim()||String(row.gradeLevel)!==String(section.gradeLevel||"")){unresolvedPlacementRecords++;continue;}
    add(periodPeople,row.termId,row.personId);add(programPeople,row.programId,row.personId);add(gradePeople,String(row.gradeLevel),row.personId);
    add(sectionPeople,row.sectionId,row.personId);
  }
  const mapRows=(map,fn)=>[...map].map(([id,people])=>({...fn(id),distinctPersonIds:people.size}));
  const duplicateActivePersonPeriods=[...byPersonPeriod.values()].filter(count=>count>1).length;
  return {basis:"stored_year_registration_records",officialHistoricalHeadcount:false,canonicalIdentityOwnershipVerified:false,
    recordCount:rows.length,validRecordCount:activeRecords+endedRecords,distinctPersonIds:all.size,activeRecordCount:activeRecords,endedRecordCount:endedRecords,
    distinctWithActiveRecord:active.size,distinctWithEndedRecord:ended.size,distinctWithBoth:[...active].filter(id=>ended.has(id)).length,
    duplicateActivePersonPeriods,invalidRecords,unresolvedPlacementRecords,endings,
    byProgram:mapRows(programPeople,id=>({programId:id,name:String(programs.get(id).name||id).slice(0,160)})).sort((a,b)=>a.name.localeCompare(b.name)),
    byGrade:mapRows(gradePeople,id=>({gradeLevel:id})).sort((a,b)=>a.gradeLevel.localeCompare(b.gradeLevel,undefined,{numeric:true})),
    byPeriod:mapRows(periodPeople,id=>({termId:id,name:String(terms.get(id).name||id).slice(0,160),programId:terms.get(id).programId,programName:String(programs.get(terms.get(id).programId)?.name||terms.get(id).programId).slice(0,160)})).sort((a,b)=>a.programName.localeCompare(b.programName)||a.name.localeCompare(b.name)),
    bySection:mapRows(sectionPeople,id=>({sectionId:id,name:String(sections.get(id).name||id).slice(0,160),gradeLevel:String(sections.get(id).gradeLevel||""),programId:sections.get(id).programId})).sort((a,b)=>a.gradeLevel.localeCompare(b.gradeLevel,undefined,{numeric:true})||a.name.localeCompare(b.name))};
}

// Recorded decision evidence coverage only; not a new grade store or official SF5.
function summarizeProgressionCoverage(registrations,audits,{schoolId,yearId}){
  const validId=value=>typeof value==="string"&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value);
  const types=["promotion","retention","graduation"];
  const outcomes=Object.fromEntries(types.map(type=>[type,{stored:0,captured:0,legacy:0,conflict:0}]));
  if(audits.some(row=>row.schoolId!==schoolId||row.fromYearId!==yearId))return {state:"scope_conflict",outcomes:null};
  const byRegistration=new Map();
  let unmatchedAuditRecords=0,unclassifiedRecords=0;
  for(const audit of audits){
    if(audit.action!=="student_registration_progressed")continue;
    if(!byRegistration.has(audit.registrationId))byRegistration.set(audit.registrationId,[]);
    byRegistration.get(audit.registrationId).push(audit);
  }
  const seen=new Set();
  for(const row of registrations){
    if(row.schoolId!==schoolId||row.yearId!==yearId||row.status!=="ended"||row.endReasonType!=="progression")continue;
    if(!types.includes(row.progressionType)){unclassifiedRecords++;continue;}
    const counts=outcomes[row.progressionType];counts.stored++;
    const events=byRegistration.get(row.registrationId)||[];
    seen.add(row.registrationId);
    const event=events[0];
    const targetOk=row.progressionType==="graduation"?row.graduated===true&&!row.progressedToRegistrationId&&!event?.targetRegistrationId:
      validId(row.progressedToRegistrationId)&&row.progressedToRegistrationId!==row.registrationId&&event?.targetRegistrationId===row.progressedToRegistrationId;
    if(!validId(row.registrationId)||!validId(row.personId)||events.length!==1||!targetOk||
       event.personId!==row.personId||event.progressionType!==row.progressionType||
       event.fromProgramId!==row.programId||event.fromTermId!==row.termId||event.fromSectionId!==row.sectionId||
       !validId(row.programId)||!validId(row.termId)||!validId(row.sectionId)){
      counts.conflict++;continue;
    }
    if(event.gradeEvidenceVersion==null&&event.gradeEvidence==null&&event.gradeEvidenceToken==null){counts.legacy++;continue;}
    const evidence=event.gradeEvidence;
    if(event.gradeEvidenceVersion!==1||typeof event.gradeEvidenceToken!=="string"||!/^[a-f0-9]{64}$/.test(event.gradeEvidenceToken)||
       !Array.isArray(evidence)||!evidence.length||evidence.length!==event.completedCourseCount||
       evidence.some(item=>!validId(item?.offeringId)||!validId(item?.subjectId)||!Number.isSafeInteger(item?.releasedRevision)||item.releasedRevision<1)||
       new Set(evidence.map(item=>item.offeringId)).size!==evidence.length){counts.conflict++;continue;}
    counts.captured++;
  }
  for(const [id,events] of byRegistration)if(!seen.has(id))unmatchedAuditRecords+=events.length;
  return {state:"reviewed",outcomes,unmatchedAuditRecords,unclassifiedRecords,currentGradesRevalidated:false};
}

// Reverse coverage is a record-reference diagnostic, not an enrollment headcount.
function summarizeDirectoryReferenceCoverage(rows,people,{schoolId,yearId}){
  const validId=value=>typeof value==="string"&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value);
  const counts={records:rows.length,matched:0,missingPerson:0,invalidPersonReference:0,wrongPersonKind:0,scopeConflict:0};
  for(const row of rows){
    if(row.schoolId!==schoolId||row.yearId!==yearId){counts.scopeConflict++;continue;}
    if(!validId(row.personId)){counts.invalidPersonReference++;continue;}
    const person=people.get(row.personId);
    if(!person){counts.missingPerson++;continue;}
    if(person.schoolId!==schoolId){counts.scopeConflict++;continue;}
    if(person.kind!=="student"){counts.wrongPersonKind++;continue;}
    counts.matched++;
  }
  return counts;
}

function admissionType(value){
  if(!ADMISSION_TYPES.includes(value))deny("invalid-argument","Choose a valid applicant type.");
  return value;
}
function normalizeRequirementTemplate(value){
  if(!Array.isArray(value)||value.length>24)deny("invalid-argument","Enter up to 24 required document names.");
  const seen=new Set();
  return value.map(raw=>{
    const label=text(raw,"Requirement name",100),key=label.toLocaleLowerCase("en");
    if(seen.has(key))deny("invalid-argument","Requirement names must be unique.");
    seen.add(key);return label;
  });
}
function templateCovered(rows,labels){
  if(!Array.isArray(rows)||!Array.isArray(labels))return false;
  const names=new Set(rows.map(row=>String(row?.label||"").trim().toLocaleLowerCase("en")));
  return labels.every(label=>names.has(label.toLocaleLowerCase("en")));
}
function pendingRequirementsReady(row,template){
  return admissionRequirementsReady(row)&&Number(row.requirementsTemplateRevision||0)===template.revision&&
    templateCovered(row.requirements,template.labels);
}
function normalizeAdmissionRequirements(value,noRequirements){
  if(!Array.isArray(value)||value.length>24)
    deny("invalid-argument","Enter up to 24 admission requirements.");
  if(typeof noRequirements!=="boolean"||(!value.length&&!noRequirements)||(value.length&&noRequirements))
    deny("invalid-argument","List the applicable requirements or explicitly confirm none apply.");
  const seen=new Set();
  return value.map(item=>{
    const label=text(item?.label,"Requirement name",100),state=item?.status;
    const normalized=label.toLocaleLowerCase("en");
    if(seen.has(normalized)||!REQUIREMENT_STATES.has(state))
      deny("invalid-argument","Requirements must have unique names and valid statuses.");
    seen.add(normalized);return {label,status:state};
  });
}
function admissionRequirementsReady(row){
  if(row?.requirementsReviewed!==true||!Array.isArray(row.requirements)||
    (row.admissionDocuments||[]).some(item=>item.state==="pending"))return false;
  if(!row.requirements.length)return row.noRequirements===true;
  return row.noRequirements===false&&row.requirements.length<=24&&
    row.requirements.every(item=>typeof item?.label==="string"&&item.label.trim()&&item.status==="verified");
}
function isReviewedApplicationRevision(row,revision){
  return row?.status==="accepted"&&admissionRequirementsReady(row)&&Number.isSafeInteger(revision)&&revision>=1&&
    (Number(row.revision)||1)===revision;
}
const REGISTRATION_END_TYPES=new Set(["withdrawal","transfer_out","registration_cancelled","other"]);
const PROGRESSION_TYPES=new Set(["promotion","retention","graduation"]);

function deny(code,message){throw new TenantAccessError(code,message)}
function checkId(value,label="Identifier",max=330){
  if(typeof value!=="string"||value.length>max||
    !new RegExp("^[A-Za-z0-9][A-Za-z0-9_-]{0,"+(max-1)+"}$").test(value))
    deny("invalid-argument",label+" is invalid.");
  return value;
}
function text(value,label,max=140){
  const out=typeof value==="string"?value.trim():"";
  if(!out||out.length>max)deny("invalid-argument",label+" is required and must be shorter.");
  return out;
}
function optionalText(value,max=80){
  const out=typeof value==="string"?value.trim():"";
  if(out.length>max)deny("invalid-argument","Optional student information is too long.");
  return out||null;
}
function millis(value){
  if(!value)return null;
  if(typeof value.toMillis==="function")return value.toMillis();
  const numeric=Number(value);
  return Number.isFinite(numeric)?numeric:null;
}

// Audit timestamps describe when Adminerva recorded a lifecycle change, not the
// school's legal effective enrollment date. Never use these intervals as an
// attendance denominator or as proof of enrollment on a historical school day.
// Marked moves bind both lifecycle revisions. A return reverses one exact
// earlier move, rather than replacing immutable creation/lineage pointers.
function markedSectionMove(event){
 return ["sourceEndedRevision","targetRegistrationRevision","returnedToPreviousSection","reversesAuditId"].some(field=>Object.hasOwn(event,field));
}
function sectionMoveAuditValid(event,rows,events){
 const from=rows.get(event.previousRegistrationId),to=rows.get(event.registrationId);
 if(!from||!to||from===to||from.sectionId===to.sectionId||
    from.yearId!==event.yearId||to.yearId!==event.yearId||from.termId!==event.termId||to.termId!==event.termId||
    from.programId!==event.programId||to.programId!==event.programId||from.sectionId!==event.fromSectionId||to.sectionId!==event.toSectionId||
    !Number.isSafeInteger(event.sourceEndedRevision)||event.sourceEndedRevision<2||event.sourceEndedRevision>from.revision||
    !Number.isSafeInteger(event.targetRegistrationRevision)||event.targetRegistrationRevision<1||event.targetRegistrationRevision>to.revision)return false;
 if(event.returnedToPreviousSection===true){
   if(typeof event.reversesAuditId!=="string"||!event.reversesAuditId||event.targetRegistrationRevision<3)return false;
   const matches=events.filter(row=>row.auditId===event.reversesAuditId);
   if(matches.length!==1)return false;
   const prior=matches[0];
   return prior.action==="student_registration_section_changed"&&prior.createdAt<event.createdAt&&
      prior.registrationId===event.previousRegistrationId&&prior.previousRegistrationId===event.registrationId&&
      prior.yearId===event.yearId&&prior.termId===event.termId&&prior.programId===event.programId&&
      prior.fromSectionId===event.toSectionId&&prior.toSectionId===event.fromSectionId&&
      prior.targetRegistrationRevision===event.sourceEndedRevision-1&&prior.sourceEndedRevision===event.targetRegistrationRevision-1;
 }
 return (event.returnedToPreviousSection===undefined||event.returnedToPreviousSection===false)&&
    !event.reversesAuditId&&event.targetRegistrationRevision===1&&to.createdAt===event.createdAt&&to.previousRegistrationId===from.registrationId;
}
function recordedPlacementReview(registrations,events,{complete=true}={}){
  const byId=new Map(registrations.map(row=>[row.registrationId,row]));
  const transitions=new Map(registrations.map(row=>[row.registrationId,[]]));
  const add=(registrationId,kind,event,yearId,termId,sectionId,programId,revision=null,linked=true)=>{
    const row=byId.get(registrationId);
    if(!row)return;
    transitions.get(registrationId).push({kind,at:event.createdAt,auditId:event.auditId,revision,
      matches:linked&&[yearId,termId,sectionId,programId].every(value=>typeof value==="string"&&value.length>0)&&row.yearId===yearId&&row.termId===termId&&row.sectionId===sectionId&&row.programId===programId});
  };
  for(const event of events){
    const {action,registrationId,previousRegistrationId,targetRegistrationId}=event;
    if(action==="student_registered_and_enrolled"||action==="student_registration_restored"||action==="student_registration_ended"){
      add(registrationId,action==="student_registration_ended"?"end":action==="student_registration_restored"?"restore":"register",event,event.yearId,event.termId,event.sectionId,event.programId);
    }else if(action==="student_registration_section_changed"){
      const marked=markedSectionMove(event),linked=!marked||sectionMoveAuditValid(event,byId,events);
      add(previousRegistrationId,"end",event,event.yearId,event.termId,event.fromSectionId,event.programId,marked?event.sourceEndedRevision:null,linked);
      add(registrationId,event.returnedToPreviousSection===true?"restore":"register",event,event.yearId,event.termId,event.toSectionId,event.programId,marked?event.targetRegistrationRevision:null,linked);
    }else if(action==="student_registration_progressed"){
      add(registrationId,"end",event,event.fromYearId,event.fromTermId,event.fromSectionId,event.fromProgramId);
      if(targetRegistrationId)add(targetRegistrationId,"register",event,event.toYearId,event.toTermId,event.toSectionId,event.toProgramId);
    }
  }
  const reviews=registrations.map(row=>{
    const steps=transitions.get(row.registrationId).sort((a,b)=>(a.at||0)-(b.at||0)),issues=[];
    if(!complete)issues.push("History scan is incomplete.");
    if(!Number.isSafeInteger(row.revision)||row.revision<1||steps.length!==row.revision)issues.push("Lifecycle audit count does not match the registration revision.");
    if(!steps.length||steps[0].kind!=="register"||steps[0].at!==row.createdAt)issues.push("Original registration creation is not confirmed by its audit.");
    let open=null,last=null;const intervals=[];
    for(const [index,step] of steps.entries()){
      if(!Number.isFinite(step.at)||step.at<=0||!step.matches||last!==null&&step.at<=last||
         step.revision!==null&&step.revision!==index+1||index>0&&step.kind==="register"){
        issues.push("A lifecycle event has an invalid timestamp, placement or sequence.");break;
      }
      if(step.kind==="end"){
        if(open===null){issues.push("A registration ended without a confirmed open interval.");break;}
        intervals.push({recordedFrom:open,recordedUntil:step.at});open=null;
      }else{
        if(open!==null){issues.push("A registration was opened twice without an intervening end.");break;}
        open=step.at;
      }
      last=step.at;
    }
    if(!["active","ended"].includes(row.status)||(row.status==="active")!==(open!==null))issues.push("Recorded lifecycle does not match the current registration state.");
    if(open!==null)intervals.push({recordedFrom:open,recordedUntil:null});
    return {registrationId:row.registrationId,state:issues.length?"review_required":"audit_consistent",
      issues:[...new Set(issues)],intervals:issues.length?[]:intervals};
  });
  // A student cannot occupy two official sections in the same academic period.
  const conflicts=new Set();
  for(let i=0;i<reviews.length;i++)for(let j=i+1;j<reviews.length;j++){
    const a=reviews[i],b=reviews[j],left=registrations[i],right=registrations[j];
    if(left.yearId!==right.yearId||left.termId!==right.termId)continue;
    if(a.intervals.some(x=>b.intervals.some(y=>x.recordedFrom<(y.recordedUntil??Infinity)&&y.recordedFrom<(x.recordedUntil??Infinity)))){
      conflicts.add(a.registrationId);conflicts.add(b.registrationId);
    }
  }
  for(const row of reviews)if(conflicts.has(row.registrationId)){
    row.state="review_required";row.issues.push("Recorded official placements overlap in the same academic period.");row.intervals=[];
  }
  return {basis:"recorded_lifecycle_only",officialEffectiveDatesVerified:false,complete,
    consistentCount:reviews.filter(row=>row.state==="audit_consistent").length,
    reviewCount:reviews.filter(row=>row.state==="review_required").length,registrations:reviews};
}


// Registrar attestation records official enrollment dates, not actual attendance.
// Both endpoints are inclusive; null lastDate means the recorded interval remains open.
// Keep a separate evidence revision from the canonical registration lifecycle revision.
function validPlacementDate(value){
  if(typeof value!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
  const date=new Date(value+"T00:00:00Z");
  return Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===value;
}
function validateEffectivePlacementDates({records,entries,startDate,endDate,today}){
  if(![startDate,endDate,today].every(validPlacementDate)||startDate>endDate)
    deny("failed-precondition","Configure verified academic period dates and school date before attestation.");
  if(!Array.isArray(records)||!records.length||records.length>20||
     records.some(row=>row.state!=="audit_consistent"||!Array.isArray(row.intervals)||!row.intervals.length)||
     records.reduce((sum,row)=>sum+row.intervals.length,0)>40)
    deny("failed-precondition","Complete a consistent bounded placement history before attesting dates.");
  if(!Array.isArray(entries)||entries.length!==records.length)
    deny("invalid-argument","Review every registration in this academic period together.");
  const byId=new Map(entries.map(row=>[row?.registrationId,row]));
  if(byId.size!==records.length)deny("invalid-argument","Duplicate registration in date review.");
  const all=[],normalized=records.map(record=>{
    const entry=byId.get(record.registrationId);
    if(!entry||!Array.isArray(entry.intervals)||entry.intervals.length!==record.intervals.length)
      deny("invalid-argument","Provide dates for every recorded enrollment interval.");
    const intervals=entry.intervals.map((row,index)=>{
      const firstDate=row?.firstDate,lastDate=row?.lastDate===null?null:row?.lastDate;
      const open=record.intervals[index].recordedUntil===null;
      if(!validPlacementDate(firstDate)||firstDate<startDate||firstDate>endDate||firstDate>today||
         (open?lastDate!==null:!validPlacementDate(lastDate)||lastDate<firstDate||lastDate>endDate||lastDate>today))
        deny("invalid-argument","Enter valid enrollment dates within the academic period; only a recorded open interval may omit its last date.");
      const effectiveEnd=lastDate??endDate;
      all.push({firstDate,lastDate:effectiveEnd,registrationId:record.registrationId});
      return {firstDate,lastDate};
    });
    for(let i=1;i<intervals.length;i++)
      if(!intervals[i-1].lastDate||intervals[i].firstDate<=intervals[i-1].lastDate)
        deny("invalid-argument","Restored intervals must follow the prior interval without overlap.");
    return {registrationId:record.registrationId,intervals};
  });
  all.sort((a,b)=>a.firstDate.localeCompare(b.firstDate)||a.lastDate.localeCompare(b.lastDate));
  for(let i=1;i<all.length;i++)if(all[i].firstDate<=all[i-1].lastDate)
    deny("invalid-argument","Official enrollment dates overlap within the academic period.");
  return normalized;
}


// Consume only a current, whole-period attestation. A missing or stale
// attestation is unknown, never equivalent to not enrolled on the date.
function sameEffectiveIntervals(a,b){
  return Array.isArray(a)&&Array.isArray(b)&&a.length===b.length&&a.every((row,i)=>row?.firstDate===b[i]?.firstDate&&row?.lastDate===b[i]?.lastDate);
}
function resolveEffectivePlacementOnDate(review,date,registrationId){
  const unresolved={state:"review_required",reviewId:null};
  if(!review?.current||!validPlacementDate(date)||date<review.startDate||date>review.endDate||date>review.today)return unresolved;
  const record=review.records.find(row=>row.registrationId===registrationId);
  if(!record?.prior?.reviewId||record.prior.lifecycleRevision!==record.revision)return unresolved;
  const eligible=record.prior.intervals.some(interval=>date>=interval.firstDate&&date<=(interval.lastDate??review.endDate));
  return {state:eligible?"eligible":"not_enrolled_on_date",reviewId:record.prior.reviewId};
}


// Cross-period review treats an unresolved period as unknown even when another
// period has a verified eligible registration. Never infer a missing placement.
function classifyAnnualPlacementDate(periods,date){
  if(!periods.length)return "no_period_records";
  if(periods.some(period=>period.state==="unavailable"))return "unavailable";
  if(periods.some(period=>period.state==="review_required"))return "review_required";
  const relevant=periods.filter(period=>period.state!=="outside_period");
  if(!relevant.length)return "no_period_records";
  const eligible=relevant.reduce((sum,period)=>sum+period.eligibleCount,0);
  return eligible>1?"overlap":eligible===1?"eligible":"not_enrolled_on_date";
}

// Compare stored instructional enrollment references with institutional placement.
 // An unlinked course may be intentional (e.g. selective roster); never auto-end it.
function populationEnrollmentCoverage(rows,history,{schoolId,personId,yearId}){
  if(!history.complete)return {state:"history_incomplete"};
  if(rows.length>250)return {state:"limit"};
  if(rows.some(row=>row.schoolId!==schoolId||row.personId!==personId))return {state:"scope_conflict"};
  const byId=new Map(history.registrations.map(row=>[row.registrationId,row]));
  const counts={matched:0,unlinked:0,conflicting:0,unknownYear:0};
  for(const row of rows){
    if(!row.yearId){counts.unknownYear++;continue;}
    if(row.yearId!==yearId)continue;
    if(!["active","ended"].includes(row.status)){counts.conflicting++;continue;}
    if(!row.registrationId){counts.unlinked++;continue;}
    const registration=byId.get(row.registrationId);
    if(!registration||["yearId","termId","programId","sectionId"].some(field=>!row[field]||row[field]!==registration[field])||
       (row.status==="active"&&registration.status!=="active")){counts.conflicting++;continue;}
    counts.matched++;
  }
  return {state:counts.unlinked||counts.conflicting||counts.unknownYear?"review_required":"reviewed",...counts};
}

// SF1 preparation is a diagnostic for existing canonical fields only. Do not
// infer name components, religion, ethnicity, parent relationships or old addresses.
function schoolRegisterCoreIssues({schoolId,personId,person,profile,claim,guardians,contact,date,sectionGrade,registrationGrade}){
  const issues=[],hasText=value=>typeof value==="string"&&Boolean(value.trim());
  if(!person||person.schoolId!==schoolId||person.kind!=="student")return ["identity_ownership"];
  if(!hasText(person.displayName)||!validPlacementDate(person.birthDate)||person.birthDate>=date)issues.push("identity_details");
  if(!hasText(person.studentNumber))issues.push("student_number_missing");
  if(!profile||profile.schoolId!==schoolId||profile.personId!==personId)return [...issues,"registrar_profile_missing_or_conflicting"];
  if(!legalNameReviewCurrent(profile.legalNameReview,person))issues.push("legal_name_review");
  if(typeof profile.lrn!=="string"||!/^\d{12}$/.test(profile.lrn)||profile.lrnState!=="verified"||
     !claim||claim.schoolId!==schoolId||claim.personId!==personId||claim.status!=="active")issues.push("lrn_review");
  if(!["male","female"].includes(profile.sex)||!hasText(profile.birthPlace))issues.push("demographic_details");
  if(![profile.addressLine,profile.barangay,profile.cityMunicipality,profile.province].every(hasText))issues.push("address_details");
  if(!hasText(String(sectionGrade||""))||String(sectionGrade)!==String(registrationGrade||""))issues.push("grade_placement_review");
  const primary=guardians?.filter(row=>row.status==="active"&&row.isPrimary===true)||[];
  if(!Array.isArray(guardians)||guardians.some(row=>row.schoolId!==schoolId||row.studentPersonId!==personId)||
     primary.length!==1||!hasText(primary[0]?.relationship)||!contact||contact.schoolId!==schoolId||contact.status!=="active"||
     !hasText(contact.displayName)||!hasText(contact.mobile))issues.push("guardian_contact_review");
  return issues;
}


// Compare registration eligibility with the presence of a saved advisory row.
// No attendance marks, notes, or other students' identifiers are disclosed.
function savedAttendanceMembership(snapshot,scope){
  if(!snapshot.exists)return {state:"not_saved",revision:null,people:new Set()};
  const day=snapshot.data()||{},type=day.dayType??"instruction";
  if(day.schoolId!==scope.schoolId||day.yearId!==scope.yearId||day.sectionId!==scope.sectionId||day.date!==scope.date||
     day.status!=="active"||!Number.isSafeInteger(day.revision)||day.revision<1||!["instruction","holiday","suspension"].includes(type)||
     !day.entries||typeof day.entries!=="object"||Array.isArray(day.entries)||Object.keys(day.entries).length>220)
    return {state:"unavailable",revision:null,people:new Set()};
  const ids=Object.keys(day.entries);
  if(ids.some(id=>!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(id))||
     type!=="instruction"&&ids.length||type==="instruction"&&(!ids.length||ids.some(id=>!["unmarked","present","late","absent","excused"].includes(day.entries[id]?.status))))
    return {state:"unavailable",revision:null,people:new Set()};
  return {state:type==="instruction"?"saved_instruction":"saved_non_instruction",revision:day.revision,people:new Set(ids)};
}
function compareSavedAttendanceMembership(eligibility,membership,personId){
  if(!membership||membership.state==="unavailable")return "unavailable";
  if(membership.state==="not_saved")return "no_saved_day";
  if(membership.state==="saved_non_instruction")return "saved_non_instruction";
  if(membership.state!=="saved_instruction")return "unavailable";
  const present=membership.people.has(personId);
  // Registration-level negative evidence is not proof that another registration
  // for this person in this section/period is also ineligible.
  if(eligibility==="eligible")return present?"eligible_row_saved":"eligible_row_missing";
  return present?"saved_row_needs_period_review":"no_saved_row_for_candidate";
}


// Movement evidence is registration-side: opening / restoration dates are first
// enrolled days, closing dates are last enrolled days, NOT inferred transfer dates.
function registrationMovementReview(history,review,registrationId,throughDate){
  const unresolved={state:"review_required",events:[],complete:false};
  const rows=history?.registrations||[],row=rows.find(item=>item.registrationId===registrationId);
  const byId=new Map(rows.map(item=>[item.registrationId,item]));
  const lifecycle=new Map((history?.placementReview?.registrations||[]).map(item=>[item.registrationId,item]));
  const consistent=lifecycle.get(registrationId);
  if(!history?.complete||!row||consistent?.state!=="audit_consistent"||!validPlacementDate(throughDate))return unresolved;
  const current=review?.current&&review.records.find(item=>item.registrationId===registrationId&&item.revision===row.revision);
  const intervals=consistent.intervals,events=[];
  const find=(at,opening)=>history.events.filter(event=>{
    if(event.createdAt!==at)return false;
    if(opening)return ["student_registered_and_enrolled","student_registration_restored","student_registration_section_changed"].includes(event.action)&&event.registrationId===registrationId||
      event.action==="student_registration_progressed"&&event.targetRegistrationId===registrationId;
    return event.action==="student_registration_ended"&&event.registrationId===registrationId||
      event.action==="student_registration_section_changed"&&event.previousRegistrationId===registrationId||
      event.action==="student_registration_progressed"&&event.registrationId===registrationId;
  });
  for(const [index,interval] of intervals.entries()){
    for(const opening of [true,false]){
      const at=opening?interval.recordedFrom:interval.recordedUntil;
      if(at===null)continue;
      const matching=find(at,opening);
      if(matching.length!==1)return unresolved;
      const event=matching[0];
      let type,relatedRegistrationId=null;
      if(event.action==="student_registered_and_enrolled")type="registration_opened";
      else if(event.action==="student_registration_restored")type="registration_restored";
      else if(event.action==="student_registration_ended"){
        if(!["withdrawal","transfer_out","registration_cancelled","other"].includes(event.endReasonType))return unresolved;
        if(index===intervals.length-1&&row.status==="ended"&&row.endReasonType!==event.endReasonType)return unresolved;
        type=event.endReasonType;
      }else if(event.action==="student_registration_section_changed"){
        relatedRegistrationId=opening?event.previousRegistrationId:event.registrationId;
        const other=byId.get(relatedRegistrationId);
        if(!other||other.registrationId===registrationId||lifecycle.get(relatedRegistrationId)?.state!=="audit_consistent")return unresolved;
        if(markedSectionMove(event)){
          if(!sectionMoveAuditValid(event,byId,history.events))return unresolved;
          // For the last closing event, the current terminal relationship must
          // still agree; earlier boundaries are established by the paired audit.
          if(!opening&&index===intervals.length-1&&row.status==="ended"&&
             (row.endReasonType!=="section_change"||row.replacedByRegistrationId!==relatedRegistrationId))return unresolved;
        }else if(opening?row.previousRegistrationId!==relatedRegistrationId||other.replacedByRegistrationId!==registrationId:row.replacedByRegistrationId!==relatedRegistrationId||other.previousRegistrationId!==registrationId)return unresolved;
        type=event.returnedToPreviousSection===true?(opening?"section_return_in":"section_return_out"):(opening?"section_change_in":"section_change_out");
      }else if(event.action==="student_registration_progressed"){
        if(!["promotion","retention","graduation"].includes(event.progressionType))return unresolved;
        relatedRegistrationId=opening?event.registrationId:event.targetRegistrationId;
        if(opening||event.progressionType!=="graduation"){
          const other=byId.get(relatedRegistrationId);
          if(!other||other.registrationId===registrationId||lifecycle.get(relatedRegistrationId)?.state!=="audit_consistent"||
             (opening?row.previousRegistrationId!==relatedRegistrationId||other.progressedToRegistrationId!==registrationId:row.progressedToRegistrationId!==relatedRegistrationId||other.previousRegistrationId!==registrationId))return unresolved;
        }else if(relatedRegistrationId)return unresolved;
        if(!opening&&(row.endReasonType!=="progression"||row.progressionType!==event.progressionType))return unresolved;
        type=event.progressionType+(opening?"_in":"_out");
      }else return unresolved;
      const date=current?(opening?current.prior.intervals[index]?.firstDate:current.prior.intervals[index]?.lastDate):null;
      if(date&&date>throughDate)continue;
      events.push({type,recordedAt:at,enrollmentDate:date||null,dateBasis:opening?"first_enrolled_day":"last_enrolled_day",auditId:event.auditId,relatedRegistrationId:relatedRegistrationId||null});
    }
  }
  return {state:current?"verified_enrollment_boundaries":"effective_dates_required",events,complete:Boolean(current)};
}

function normalizedEmail(value,label,required=true){
  const out=typeof value==="string"?value.trim().toLowerCase():"";
  if(!out&&!required)return null;
  if(!out||out.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(out))
    deny("invalid-argument","Enter a valid "+label.toLowerCase()+".");
  return out;
}
function academicDate(value,label){
  const out=text(value,label,10);
  if(!/^\d{4}-\d{2}-\d{2}$/.test(out))deny("invalid-argument",label+" must use YYYY-MM-DD.");
  const parsed=new Date(out+"T00:00:00Z");
  if(Number.isNaN(parsed.getTime())||parsed.toISOString().slice(0,10)!==out||parsed.getTime()>=Date.now())
    deny("invalid-argument","Enter a valid "+label.toLowerCase()+" in the past.");
  return out;
}
function gradeRequiresStudentEmail(level){
  const raw=String(level||"").trim().toLowerCase();
  if(raw==="sned_jhs")return true;
  return /^\d+$/.test(raw)&&Number(raw)>=7;
}
function key(...parts){
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}
// A decision is tied to the exact released grade evidence reviewed by the
// Registrar. The digest is not a grade copy and must not be used as a score.
function progressionEvidenceToken({schoolId,registrationId,personId,sourceRevision,progressionType,target,completion}){
  if(!Array.isArray(completion)||!completion.length||completion.some(row=>!row.ready||!Number.isSafeInteger(row.releasedRevision)||row.releasedRevision<1||typeof row.gradeDigest!=="string"))return null;
  const sorted=completion.map(row=>[row.offeringId,row.subjectId,row.releasedRevision,row.gradeDigest]).sort((a,b)=>a[0].localeCompare(b[0]));
  if(new Set(sorted.map(row=>row[0])).size!==sorted.length)return null;
  return key("progression_evidence_v1",schoolId,registrationId,personId,sourceRevision,progressionType,target?.registrationId||null,sorted);
}

// A pending correction must never be interpreted as a completed progression result.
function progressionReleaseCurrent(head,schoolId,offeringId,releasedRevision,correctedEvidence=null){
 if(!head||head.schoolId!==schoolId||!Number.isSafeInteger(releasedRevision)||releasedRevision<1||
    head.releasedRevision!==releasedRevision||Object.hasOwn(head,"academicRecordReview")||head.gradeComputation==="exact_table_v1")return false;
 if(Object.hasOwn(head,"correctedReleaseDigest")||head.officialRecording?.origin==="approved_grade_correction"){
   if(!correctedEvidence||correctedEvidence.releaseDigest!==head.correctedReleaseDigest||!/^[a-f0-9]{64}$/.test(head.correctedReleaseDigest||""))return false;
 }
 if(!Object.hasOwn(head,"officialRecording"))return !Object.hasOwn(head,"correctedReleaseDigest")&&!Object.hasOwn(head,"submissionFreeze");
 const recorded=head.officialRecording;
 return Boolean(recorded&&head.offeringId===offeringId&&head.revision===releasedRevision&&recorded.schoolId===schoolId&&
   recorded.offeringId===offeringId&&recorded.finalizationRevision===releasedRevision&&typeof head.sourceDigest==="string"&&head.sourceDigest&&
   recorded.sourceDigest===head.sourceDigest&&recorded.submissionId===key(offeringId,releasedRevision)&&
   (recorded.origin!=="approved_grade_correction"?!Object.hasOwn(head,"correctedReleaseDigest"):Boolean(correctedEvidence)));
}
function assertReviewOwnership(snapshot,schoolId,expected={}){
  for(const doc of snapshot.docs){
    const row=doc.data();
    if(row.schoolId!==schoolId||Object.entries(expected).some(([field,value])=>row[field]!==value))
      deny("data-loss","Enrollment review contains records whose ownership or academic scope could not be verified.");
  }
}
function registrationOwnsEnrollment(registrationId,enrollment,offering){
  if(!enrollment||typeof enrollment!=="object")return false;
  if(enrollment.registrationId)return enrollment.registrationId===registrationId;
  return Boolean(offering&&offering.rosterMode!=="selective");
}
// A return review never reopens a registration. It establishes the exact
// previous move basis without altering original creation/progression lineage.
function sectionReturnEvidence({schoolId,personId,yearId,termId,programId,sectionId,sourceSectionId,registrationId,targetRegistrationId,source,prior,audits,targets,enrollments}){
 const blockers=[];
 if(!prior||prior.schoolId!==schoolId||prior.personId!==personId||prior.yearId!==yearId||prior.termId!==termId||
    prior.programId!==programId||prior.sectionId!==sectionId||prior.status!=="ended"||prior.endReasonType!=="section_change"||
    prior.progressionType||prior.progressedToRegistrationId||prior.replacedByRegistrationId!==registrationId||
    (prior.applicationId||null)!==(source.applicationId||null)||
    !Number.isSafeInteger(prior.sectionMoveEndedRevision)||prior.sectionMoveEndedRevision<2||prior.sectionMoveEndedRevision!==prior.revision||
    String(prior.gradeLevel||"").trim().toLowerCase()!==String(source.gradeLevel||"").trim().toLowerCase())
   blockers.push("The previous registration is not an unchanged, explicitly recorded section move.");
 const moves=audits.filter(row=>row.action==="student_registration_section_changed"&&row.previousRegistrationId===targetRegistrationId&&row.registrationId===registrationId&&
    row.sourceEndedRevision===prior?.revision&&row.targetRegistrationRevision===source.revision);
 if(moves.length!==1||moves.some(row=>row.schoolId!==schoolId||row.personId!==personId||row.yearId!==yearId||row.termId!==termId||row.programId!==programId||row.fromSectionId!==sectionId||row.toSectionId!==sourceSectionId))
   blockers.push("The exact previous move audit and revisions cannot be verified.");
 const ids=new Set(targets.map(doc=>doc.id)),owned=enrollments.filter(doc=>doc.data().registrationId===targetRegistrationId);
 if(!Number.isSafeInteger(prior?.courseCount)||prior.courseCount!==targets.length||owned.length!==targets.length||
    owned.some(doc=>!ids.has(doc.data().offeringId)))blockers.push("Previous official class coverage differs from the current destination roster.");
 for(const course of targets){
   const related=enrollments.filter(doc=>doc.data().offeringId===course.id),row=related[0]?.data();
   if(related.length!==1||related[0].id!==key(personId,course.id)||!row||row.schoolId!==schoolId||row.personId!==personId||
      row.registrationId!==targetRegistrationId||row.yearId!==yearId||row.termId!==termId||row.programId!==programId||
      row.sectionId!==sectionId||row.subjectId!==course.data().subjectId||row.status!=="ended"||row.endReasonType!=="section_change"||
      row.endedByRegistrationId!==targetRegistrationId||row.replacedByRegistrationId!==registrationId||
      !Number.isSafeInteger(row.sectionMoveEndedRevision)||row.sectionMoveEndedRevision<2||row.sectionMoveEndedRevision!==row.revision){
     blockers.push("One or more previous class relationships require historical reconciliation.");break;
   }
 }
 return [...new Set(blockers)];
}
// Resolve the complete same-period roster from the transaction snapshot.
function planCanonicalSectionChange({schoolId,personId,registrationId,sourceSectionId,sectionId,yearId,termId,programId,enrollments,sourceOfferings,targetOfferings,reviewedTargetIds}){
  const matchesPeriod=row=>row.yearId===yearId&&row.termId===termId;
  const targets=targetOfferings.filter(doc=>{
    const row=doc.data();return row.schoolId===schoolId&&row.status==="active"&&matchesPeriod(row)&&
      row.programId===programId&&row.sectionId===sectionId&&row.rosterMode!=="selective";
  });
  if(!targets.length||targets.length>60)deny("failed-precondition","Choose a section with 1–60 active automatic-roster classes.");
  if(targets.some(doc=>!doc.data().subjectId))deny("failed-precondition","A destination class has no verified subject.");
  const targetIds=new Set(targets.map(doc=>doc.id));
  if(reviewedTargetIds&&(reviewedTargetIds.length!==targets.length||reviewedTargetIds.some(id=>!targetIds.has(id))))
    deny("failed-precondition","The destination classes changed after review. Refresh before moving.");
  const byId=new Map(sourceOfferings.map(doc=>[doc.id,doc.data()]));
  const oldEnrollments=[],seenSource=new Set();
  for(const doc of enrollments){
    const row=doc.data();
    if(row.status!=="active"||!matchesPeriod(row))continue;
    const course=byId.get(row.offeringId);
    if(row.schoolId!==schoolId||row.personId!==personId||!course||course.schoolId!==schoolId||
      !matchesPeriod(course)||course.sectionId!==row.sectionId||course.programId!==programId)
      deny("failed-precondition","An active class relationship has inconsistent placement metadata. Review before moving.");
    if(course.rosterMode==="selective"){
      if(row.registrationId)deny("failed-precondition","A selective class has official registration ownership. Review its history before moving.");
      continue;
    }
    if(row.sectionId===sourceSectionId){
      if(!registrationOwnsEnrollment(registrationId,row,course)||seenSource.has(row.offeringId))
        deny("failed-precondition","An active class has conflicting registration ownership or duplicate enrollment. Review its history.");
      seenSource.add(row.offeringId);oldEnrollments.push(doc);
    }else if(row.sectionId!==sectionId||!targetIds.has(row.offeringId)||doc.id!==key(personId,row.offeringId)||row.registrationId)
      deny("failed-precondition","An active automatic class belongs to an inconsistent destination or another section. Review placement before moving.");
  }
  for(const offering of targets){
    const related=enrollments.filter(doc=>doc.data().offeringId===offering.id);
    if(related.some(doc=>doc.id!==key(personId,offering.id)))
      deny("failed-precondition","An alternate target enrollment key requires historical review.");
    if(related.some(doc=>doc.data().status!=="active"))
      deny("failed-precondition","The target section contains ended subject-enrollment history. Review before moving.");
  }
  return {oldEnrollments,targets};
}
function progressionGradeValid(type,sourceLevel,targetLevel){
  const source=String(sourceLevel||"").trim().toLowerCase(),
    target=String(targetLevel||"").trim().toLowerCase();
  if(type==="graduation")return true;
  if(!source||!target)return false;
  if(type==="retention")return source===target;
  if(type!=="promotion"||source===target)return false;
  if(/^\d+$/.test(source)&&/^\d+$/.test(target))
    return Number(target)===Number(source)+1;
  return true;
}
function legacyImportPersonId(email){
  const identity=createHash("sha256").update("student\0email:"+email).digest("hex");
  return "imp_"+identity.slice(0,40);
}
function standardSchool(data){
  return data?.compatibilityMode==="v4_only" &&
    (data?.provisioningMode||"standard")==="standard";
}
function publicReference(applicationId){
  return "APP-"+String(applicationId||"").slice(0,10).toUpperCase();
}
function admissionApplicationId({schoolId,yearId,displayName,birthDate,guardianEmail}){
  // Retain the public intake key so an identical walk-in and online submission converge.
  return createHash("sha256").update([schoolId,yearId,displayName.toLowerCase(),birthDate,guardianEmail].join("\0")).digest("hex").slice(0,48);
}
function acceptedIdentityMatches(app,details){
  return ["displayName","birthDate","guardianName","guardianRelationship","guardianEmail","guardianMobile","studentEmail","studentEmailType"]
    .every(field=>String(app[field]||"").trim()===String(details[field]||"").trim())&&
    (!app.studentNumber||app.studentNumber===details.studentNumber)&&
    (!app.personId||app.personId===details.personId);
}
function applicationReference(doc){
  const stored=typeof doc.data().reference==="string"?doc.data().reference.trim():"";
  if(stored)return stored.slice(0,80);
  // Public applications created before references were persisted came only
  // from the historical MCS intake adapter. Preserve what those applicants saw.
  if(doc.data().source==="online")return "MCS-"+String(doc.id||"").slice(0,10).toUpperCase();
  return publicReference(doc.id);
}
function guardianPersonId({displayName,birthDate,guardianEmail}){
  return "reg_"+createHash("sha256")
    .update(["guardian-managed",displayName.toLowerCase(),birthDate,guardianEmail].join("\0"))
    .digest("hex").slice(0,40);
}

function createSchoolEnrollmentService({db}){
  return async request=>{
    const input=request.data||{};
    const ctx=await getSchoolContext({
      db,request,schoolId:input.schoolId,roles:["school_admin","registrar"],allowDraftAdmin:true
    });
    const root="schools/"+ctx.schoolId+"/";
    const schoolRef=db.doc("platform_schools/"+ctx.schoolId);
    const adminRef=db.doc(root+"memberships/"+ctx.uid);
    const school=await schoolRef.get();
    if(!school.exists||!["draft","pilot","active"].includes(school.data().state)||!standardSchool(school.data()))
      deny("failed-precondition",
        "Enrollment & Registration requires a standard canonical school workspace. This school's compatibility workflow remains unchanged.");

    async function movementAcademicBlockers(tx,personId,person,ids){
      const blockers=[];
          const gradeDocs=await Promise.all(ids.flatMap(id=>[tx.get(db.doc(root+"class_record_finalizations/"+id)),tx.get(db.doc(root+"class_record_period_grades/"+key(id,personId)))]));
          if(gradeDocs.some(doc=>doc.exists))blockers.push("Existing class finalization or student final-grade evidence requires academic review before automated movement.");
          // External historical assessment mappings may not have a canonical
          // student grade row yet. Do not infer absence of evidence in that case.
          const historicalLinks=await Promise.all(ids.map(id=>tx.get(db.collection(root+"class_record_historical_links").where("offeringId","==",id).limit(1))));
          if(historicalLinks.some(snap=>snap.size>0))blockers.push("Historical assessment mappings require academic review before automated movement.");
          // This first return path is deliberately limited to evidence-free cases.
          // Query both canonical person identity and verified account identity
          // where supported; do not migrate, delete or rewrite academic evidence.
          const evidenceKinds=["class_record_scores","class_record_cell_states","student_grades","assessment_submissions","studio_submissions","github_evidence","class_record_period_grades"];
          const evidenceQueries=evidenceKinds.map(kind=>tx.get(db.collection(root+kind).where("personId","==",personId).limit(501)));
          const linkedUid=person.data().authUid||null;
          if(linkedUid){
            const member=await tx.get(db.doc(root+"memberships/"+checkId(linkedUid,"Student account",128)));
            if(!member.exists||member.data().schoolId!==ctx.schoolId||member.data().personId!==personId||!member.data().roles?.includes("student"))blockers.push("The linked student account requires identity reconciliation.");
            for(const kind of ["student_grades","assessment_submissions","studio_submissions","github_evidence"])evidenceQueries.push(tx.get(db.collection(root+kind).where("studentUid","==",linkedUid).limit(501)));
          }
          const evidence=await Promise.all(evidenceQueries),affected=new Set(ids);
          if(evidence.some(snap=>snap.size>=501))blockers.push("Student academic evidence exceeds the bounded movement review.");
          if(evidence.some(snap=>snap.docs.some(doc=>{const row=doc.data();return row.schoolId!==ctx.schoolId||!row.offeringId||affected.has(row.offeringId)||row.personId&&row.personId!==personId;})))
            blockers.push("Existing or ambiguous assessment, submission or Class Record evidence requires academic review.");

      return {blockers,linkedUid};
    }
    async function requireCurrentAdmin(tx){
      if(ctx.platformOverride)return;
      const [currentSchool,member]=await Promise.all([tx.get(schoolRef),tx.get(adminRef)]);
      if(!currentSchool.exists||!["draft","pilot","active"].includes(currentSchool.data().state)||
         !standardSchool(currentSchool.data())||!member.exists||
         member.data().schoolId!==ctx.schoolId||member.data().status!=="active"||
         !Array.isArray(member.data().roles)||
         !member.data().roles.some(role=>["school_admin","registrar"].includes(role)))
        deny("permission-denied","School enrollment authority changed. Refresh before saving.");
    }

    if(ADMISSION_DOCUMENT_ACTIONS.has(input.action))return admissionDocumentAction({db,ctx,input});
    if(ctx.platformOverride&&["register_student","bind_returning_application","correct_application"].includes(input.action)&&String(input.platformMode||"").toLowerCase()!=="assist")
      deny("failed-precondition","System Admin preview is read-only. Choose Assist school for audited changes.");
    const templateRef=type=>db.doc(root+"configuration/admission_requirements_"+admissionType(type));
    function readTemplate(doc,type){
      if(!doc.exists)return {type,revision:0,labels:[]};
      const row=doc.data();
      if(row.schoolId!==ctx.schoolId||row.type!==type||!Number.isSafeInteger(row.revision)||row.revision<1)
        deny("failed-precondition","Admission requirements configuration needs administrator review.");
      return {type,revision:row.revision,labels:normalizeRequirementTemplate(row.labels)};
    }
    async function requireTemplateAdmin(tx){
      // A platform-wide grant is not a school membership for institutional policy changes.
      const [currentSchool,member]=await Promise.all([tx.get(schoolRef),tx.get(adminRef)]);
      if(!currentSchool.exists||!["draft","pilot","active"].includes(currentSchool.data().state)||
         !standardSchool(currentSchool.data())||!member.exists||member.data().schoolId!==ctx.schoolId||
         member.data().status!=="active"||!Array.isArray(member.data().roles)||
         !member.data().roles.includes("school_admin"))
        deny("permission-denied","A verified School Administrator membership is required to change admission templates.");
    }

    const clearanceRef=db.doc(root+"configuration/enrollment_clearance");
    function readClearancePolicy(doc){
      if(!doc.exists)return {revision:0,requiredTypes:[]};
      const row=doc.data();
      if(row.schoolId!==ctx.schoolId||!Number.isSafeInteger(row.revision)||row.revision<1)
        deny("data-loss","Enrollment clearance policy requires review.");
      return {revision:row.revision,requiredTypes:normalizeClearanceTypes(row.requiredTypes)};
    }
    if(input.action==="get_enrollment_clearance_policy")return readClearancePolicy(await clearanceRef.get());
    if(input.action==="save_enrollment_clearance_policy"){
      const requiredTypes=normalizeClearanceTypes(input.requiredTypes),expectedRevision=input.expectedRevision,reason=text(input.reason,"Change reason",500);
      if(!Number.isSafeInteger(expectedRevision)||expectedRevision<0||reason.length<8)deny("invalid-argument","Refresh policy and record the change reason.");
      await db.runTransaction(async tx=>{
        await requireTemplateAdmin(tx);const current=await tx.get(clearanceRef),prior=readClearancePolicy(current);
        if(prior.revision!==expectedRevision)deny("failed-precondition","Clearance policy changed. Refresh.");
        const now=FieldValue.serverTimestamp(),revision=expectedRevision+1,payload={schoolId:ctx.schoolId,requiredTypes,revision,updatedAt:now,updatedByUid:ctx.uid};
        if(current.exists)tx.update(clearanceRef,payload);else tx.create(clearanceRef,payload);
        tx.create(db.collection(root+"directory_audit").doc(),{schoolId:ctx.schoolId,actorUid:ctx.uid,action:"enrollment_clearance_policy_saved",previousTypes:prior.requiredTypes,requiredTypes,revision,reason,createdAt:now});
      });
      return {requiredTypes,revision:expectedRevision+1};
    }
    if(input.action==="record_enrollment_clearance"){
      const applicationId=checkId(input.applicationId,"Application ID",128),expectedRevision=input.expectedRevision,expectedPolicyRevision=input.expectedPolicyRevision,
        state=input.state,reference=optionalText(input.reference,150),reason=text(input.reason,"Clearance reason",500);
      if(!Number.isSafeInteger(expectedRevision)||expectedRevision<1||!Number.isSafeInteger(expectedPolicyRevision)||expectedPolicyRevision<1||
         !["cleared","held"].includes(state)||reason.length<8||(state==="cleared"&&(!reference||input.confirmSourceReviewed!==true)))
        deny("invalid-argument","Refresh the application and confirm documented clearance or hold.");
      const ref=db.doc(root+"enrollment_applications/"+applicationId);
      await db.runTransaction(async tx=>{
        await requireTemplateAdmin(tx);
        const [current,config]=await Promise.all([tx.get(ref),tx.get(clearanceRef)]),policy=readClearancePolicy(config);
        if(!current.exists||current.data().schoolId!==ctx.schoolId||!isReviewedApplicationRevision(current.data(),expectedRevision))
          deny("failed-precondition","Clearance can only be recorded for the current accepted application.");
        const row=current.data(),type=ADMISSION_TYPES.includes(row.applicationType)?row.applicationType:"new";
        if(policy.revision!==expectedPolicyRevision||!policy.requiredTypes.includes(type))deny("failed-precondition","Clearance policy changed or does not apply. Refresh.");
        const revision=expectedRevision+1,now=FieldValue.serverTimestamp(),enrollmentClearance={state,reference:reference||null,policyRevision:policy.revision,applicationRevision:revision,recordedByUid:ctx.uid,recordedAt:now};
        tx.update(ref,{enrollmentClearance,revision,updatedAt:now});
        tx.create(db.collection(root+"directory_audit").doc(),{schoolId:ctx.schoolId,actorUid:ctx.uid,applicationId,personId:row.personId||null,action:"enrollment_clearance_recorded",
          state,reference:reference||null,policyRevision:policy.revision,previousState:row.enrollmentClearance?.state||null,reason,revision,createdAt:now});
      });
      return {applicationId,revision:expectedRevision+1,state};
    }
    if(input.action==="get_admission_templates"){
      const docs=await Promise.all(ADMISSION_TYPES.map(type=>templateRef(type).get()));
      return {templates:ADMISSION_TYPES.map((type,index)=>readTemplate(docs[index],type))};
    }
    if(input.action==="save_admission_template"){
      const type=admissionType(input.type),labels=normalizeRequirementTemplate(input.labels),
        expectedRevision=input.expectedRevision,reason=text(input.reason,"Change reason",500);
      if(!Number.isSafeInteger(expectedRevision)||expectedRevision<0||reason.length<8)
        deny("invalid-argument","Review the template revision and record a change reason.");
      const ref=templateRef(type),auditRef=db.collection(root+"directory_audit").doc();
      await db.runTransaction(async tx=>{
        await requireTemplateAdmin(tx);
        const current=await tx.get(ref),previous=readTemplate(current,type);
        if(previous.revision!==expectedRevision)
          deny("failed-precondition","The admission template changed. Refresh before saving.");
        const revision=previous.revision+1,now=FieldValue.serverTimestamp();
        const payload={schoolId:ctx.schoolId,type,labels,revision,updatedByUid:ctx.uid,updatedAt:now};
        if(current.exists)tx.update(ref,payload);else tx.create(ref,{...payload,createdAt:now,createdByUid:ctx.uid});
        tx.create(auditRef,{schoolId:ctx.schoolId,actorUid:ctx.uid,action:"admission_template_saved",
          applicationType:type,previousLabels:previous.labels,labels,reason,revision,createdAt:now});
      });
      return {type,labels,revision:expectedRevision+1};
    }

    async function reviewProgression(raw,tx=null){
      const read=ref=>tx?tx.get(ref):ref.get(),
        registrationId=checkId(raw.registrationId,"Registration ID",128),
        expectedRevision=Number(raw.expectedRevision),
        progressionType=String(raw.progressionType||"").trim().toLowerCase();
      if(!Number.isSafeInteger(expectedRevision)||expectedRevision<1)
        deny("invalid-argument","Refresh this registration before reviewing progression.");
      if(!PROGRESSION_TYPES.has(progressionType))
        deny("invalid-argument","Choose promotion, retention or graduation.");
      const registrationRef=db.doc(root+"student_registrations/"+registrationId),
        registration=await read(registrationRef);
      if(!registration.exists||registration.data().schoolId!==ctx.schoolId)
        deny("not-found","The student registration was not found.");
      const source=registration.data(),sourceRevision=Number(source.revision)||1;
      if(sourceRevision!==expectedRevision)
        deny("failed-precondition","This registration changed after you opened it. Refresh before reviewing progression.");
      if(source.status!=="active")
        deny("failed-precondition","Only an active registration can be progressed.");
      const personId=checkId(source.personId,"Person ID",128),
        personRef=db.doc(root+"people/"+personId),
        enrollmentQuery=db.collection(root+"enrollments").where("personId","==",personId).where("status","==","active").limit(251),
        offeringQuery=db.collection(root+"course_offerings").where("sectionId","==",source.sectionId).where("yearId","==",source.yearId).where("termId","==",source.termId).limit(251),
        termQuery=db.collection(root+"terms").where("yearId","==",source.yearId).limit(51),
        [person,enrollmentSnap,offeringSnap,termSnap]=await Promise.all([
          read(personRef),read(enrollmentQuery),read(offeringQuery),read(termQuery)
        ]);
      if(!person.exists||person.data().schoolId!==ctx.schoolId||person.data().kind!=="student"||
         person.data().status!=="active")
        deny("failed-precondition","The student directory record must be active before progression.");
      if(enrollmentSnap.size===251||offeringSnap.size===251||termSnap.size===51)
        deny("resource-exhausted","Progression review requires pagination before this student can be processed safely.");
      assertReviewOwnership(enrollmentSnap,ctx.schoolId,{personId,status:"active"});
      assertReviewOwnership(offeringSnap,ctx.schoolId,{yearId:source.yearId,termId:source.termId,sectionId:source.sectionId});
      assertReviewOwnership(termSnap,ctx.schoolId,{yearId:source.yearId});
      const offeringMap=new Map(offeringSnap.docs.filter(doc=>doc.data().schoolId===ctx.schoolId)
        .map(doc=>[doc.id,doc])),
        sourceEnrollments=enrollmentSnap.docs.filter(doc=>{
          const row=doc.data(),offering=offeringMap.get(row.offeringId);
          return row.schoolId===ctx.schoolId&&row.personId===personId&&row.status==="active"&&
            row.yearId===source.yearId&&row.termId===source.termId&&row.sectionId===source.sectionId&&
            registrationOwnsEnrollment(registrationId,row,offering?.data());
        });
      const blockers=[],
        sourceTerms=termSnap.docs.filter(doc=>doc.data().schoolId===ctx.schoolId&&
          doc.data().status==="active"&&doc.data().programId===source.programId),
        sourceTerm=sourceTerms.find(doc=>doc.id===source.termId)||null,
        sourceSequence=Number(sourceTerm?.data().sequence)||0,
        finalSequence=sourceTerms.reduce((max,doc)=>Math.max(max,Number(doc.data().sequence)||0),0),
        sourceCourseCount=Number(source.courseCount)||0,
        misplacedOwned=enrollmentSnap.docs.filter(doc=>{
          const row=doc.data();
          return row.schoolId===ctx.schoolId&&row.personId===personId&&row.status==="active"&&
            row.registrationId===registrationId&&
            !sourceEnrollments.some(owned=>owned.id===doc.id);
        });
      if(!sourceTerm)
        blockers.push({type:"source_period_unavailable",
          message:"The registration's academic period is no longer an active configured period for its year and program."});
      else if(finalSequence>0&&sourceSequence<finalSequence)
        blockers.push({type:"source_period_not_final",
          message:"Year-end progression is available only from the last active academic period configured for this year and program."});
      if(misplacedOwned.length)
        blockers.push({type:"registration_roster_mismatch",
          message:"One or more active class enrollments owned by this registration no longer match its official placement. Reconcile the class roster before progression."});
      if(sourceEnrollments.length!==sourceCourseCount)
        blockers.push({type:"registration_course_count_mismatch",
          message:"The registration course count does not match its active official class enrollments. Refresh or reconcile the registration before progression."});
      if(!sourceEnrollments.length)
        blockers.push({type:"no_active_classes",message:"This registration has no active registration-owned classes to complete."});
      const finalizationRefs=sourceEnrollments.map(doc=>
        db.doc(root+"class_record_finalizations/"+checkId(doc.data().offeringId,"Course offering ID",330))),
        gradeRefs=sourceEnrollments.map(doc=>
        db.doc(root+"class_record_period_grades/"+key(doc.data().offeringId,personId))),
        finalizations=await Promise.all(finalizationRefs.map(read)),
        grades=await Promise.all(gradeRefs.map(read));
      const completion=await Promise.all(sourceEnrollments.map(async(enrollment,index)=>{
        const offering=offeringMap.get(enrollment.data().offeringId),finalization=finalizations[index],
          grade=grades[index],releasedRevision=finalization.exists&&finalization.data().schoolId===ctx.schoolId?
            Number(finalization.data().releasedRevision)||0:0,
          gradeData=grade.exists&&grade.data().schoolId===ctx.schoolId?grade.data():null,head=finalization.exists?finalization.data():null;
        let correctedEvidence=null;
        if(head&&(head.officialRecording?.origin==="approved_grade_correction"||Object.hasOwn(head,"correctedReleaseDigest"))&&releasedRevision>0&&Number.isSafeInteger(releasedRevision)&&gradeData&&offering?.data()?.subjectId){
          const offeringId=enrollment.data().offeringId,scope={schoolId:ctx.schoolId,offeringId,yearId:source.yearId,termId:source.termId,programId:source.programId,sectionId:source.sectionId,subjectId:offering.data().subjectId};
          const [header,immutable]=await Promise.all([read(finalizationRefs[index].collection("revisions").doc(String(releasedRevision))),read(gradeRefs[index].collection("revisions").doc(String(releasedRevision)))]);
          if(header.exists&&immutable.exists&&correctedGradeDigest(immutable.data())===correctedGradeDigest(gradeData))
            correctedEvidence=await readCorrectedAcademicRelease({get:async path=>(await read(db.doc(root+path))).data(),head,header:header.data(),grade:immutable.data(),scope,personId,registrationId});
        }
        const ready=progressionReleaseCurrent(head,ctx.schoolId,enrollment.data().offeringId,releasedRevision,correctedEvidence)&&gradeData&&gradeData.status==="finalized"&&
            gradeData.personId===personId&&gradeData.offeringId===enrollment.data().offeringId&&
            Number(gradeData.finalizationRevision)===releasedRevision&&typeof gradeData.finalGrade==="number"&&Number.isFinite(gradeData.finalGrade)&&
            gradeData.yearId===source.yearId&&gradeData.termId===source.termId&&gradeData.sectionId===source.sectionId&&
            Boolean(offering?.data().subjectId)&&gradeData.subjectId===offering.data().subjectId;
        if(!ready)blockers.push({
          type:"final_grade_not_released",offeringId:enrollment.data().offeringId,
          subjectId:offering?.data().subjectId||null,
          message:"A registration-owned class does not yet have the student's released Final Grade."
        });
        return {offeringId:enrollment.data().offeringId,subjectId:offering?.data().subjectId||null,
          releasedRevision,ready:Boolean(ready),gradeDigest:ready?key("progression_grade_v1",ctx.schoolId,personId,enrollment.data().offeringId,releasedRevision,gradeData.finalGrade,gradeData.sourceDigest||null,...(correctedEvidence?[correctedEvidence.releaseDigest,correctedEvidence.closureRevision]:[])):null};
      }));

      let admissionApplication=null,admissionRef=null;
      let target=null,targetRegistrationRef=null,targetSlotRef=null,targetOfferings=[],targetEnrollmentRefs=[],
        targetEnrollmentDocs=[],targetRegistration=null,targetSlot=null;
      if(progressionType!=="graduation"){
        const yearId=checkId(raw.targetYearId,"Target academic year"),
          programId=checkId(raw.targetProgramId,"Target program"),
          termId=checkId(raw.targetTermId,"Target academic period"),
          sectionId=checkId(raw.targetSectionId,"Target section");
        if(yearId===source.yearId)
          blockers.push({type:"target_year_not_new","message":"Promotion and retention must move into a different academic year."});
        const refs=[
          db.doc(root+"academic_years/"+yearId),db.doc(root+"academic_programs/"+programId),
          db.doc(root+"terms/"+termId),db.doc(root+"sections/"+sectionId)
        ],catalogDocs=await Promise.all(refs.map(read));
        for(const [doc,label] of catalogDocs.map((doc,index)=>[doc,["academic year","program","academic period","section"][index]]))
          if(!doc.exists||doc.data().schoolId!==ctx.schoolId||doc.data().status!=="active")
            blockers.push({type:"inactive_target",message:"The target "+label+" is unavailable or inactive."});
        const [year,program,term,section]=catalogDocs;
        if(term.exists&&(term.data().yearId!==yearId||term.data().programId!==programId))
          blockers.push({type:"target_period_mismatch",message:"The target academic period does not belong to the selected year and program."});
        if(section.exists&&section.data().programId!==programId)
          blockers.push({type:"target_section_mismatch",message:"The target section does not belong to the selected program."});
        if(year.exists){
          const sourceYear=await read(db.doc(root+"academic_years/"+checkId(source.yearId,"Source academic year")));
          const sourceStart=String(sourceYear.exists?sourceYear.data().startDate||"":""),
            targetStart=String(year.data().startDate||"");
          if(sourceStart&&targetStart&&targetStart<=sourceStart)
            blockers.push({type:"target_year_not_future",message:"Choose an academic year after the current registration year."});
        }
        const targetGrade=section.exists?section.data().gradeLevel:null,
          targetStudentEmailRequired=gradeRequiresStudentEmail(targetGrade);
        const admissions=await read(db.collection(root+"enrollment_applications").where("personId","==",personId).limit(101));
        if(admissions.size===101)deny("resource-exhausted","Returning admission history requires pagination.");
        const pending=admissions.docs.filter(doc=>doc.data().schoolId===ctx.schoolId&&doc.data().yearId===yearId&&doc.data().applicationType==="returning"&&["submitted","needs_information","accepted"].includes(doc.data().status));
        const clearancePolicy=readClearancePolicy(await read(clearanceRef));
        if(clearancePolicy.requiredTypes.includes("returning")&&!pending.length)blockers.push({type:"returning_clearance_required",message:"Create and clear a returning application for the target year before progression."});
        if(pending.length>1)blockers.push({type:"duplicate_returning_applications",message:"Resolve duplicate returning applications for the target year."});
        if(pending.length===1){
          const app=pending[0],data=app.data();
          if(!isReviewedApplicationRevision(data,Number(data.revision)||1))blockers.push({type:"returning_application_not_ready",message:"Complete returning admission requirements and acceptance before progression."});
          else if(!enrollmentClearanceReady(data,clearancePolicy))blockers.push({type:"returning_clearance_pending",message:"Enrollment clearance is pending or outdated for this returning applicant."});
          else if(String(data.incomingLevel||"")!==String(targetGrade||"")||(data.preferredProgramId&&data.preferredProgramId!==programId)||(data.preferredTermId&&data.preferredTermId!==termId)||(data.preferredSectionId&&data.preferredSectionId!==sectionId))blockers.push({type:"returning_placement_mismatch",message:"The target does not match the accepted returning application. Correct the application first."});
          else if(data.displayName!==person.data().displayName||(person.data().birthDate&&data.birthDate!==person.data().birthDate)||(data.studentNumber&&data.studentNumber!==person.data().studentNumber)||(targetStudentEmailRequired&&(!data.studentEmail||(!person.data().activationEmailHash&&!person.data().authUid)||(person.data().activationEmailHash&&person.data().activationEmailHash!==rosterEmailHash(data.studentEmail)))))blockers.push({type:"returning_identity_mismatch",message:"The accepted returning application no longer matches the existing student identity."});
          else {admissionRef=app.ref;admissionApplication={applicationId:app.id,revision:Number(data.revision)||1,reference:applicationReference(app)};}
        }
        if(!progressionGradeValid(progressionType,source.gradeLevel,targetGrade))
          blockers.push({type:"grade_progression_mismatch",message:progressionType==="retention"
            ?"Retention must keep the learner in the same grade level."
            :"Promotion must move the learner to the next numeric grade level, or to a different configured non-numeric level."});
        if(targetStudentEmailRequired&&!person.data().authUid&&!person.data().activationEmailHash)
          blockers.push({type:"student_identity_required",
            message:"The target grade requires a student sign-in identity. Prepare the student's activation email or link their verified account in People & Access before progression."});
        const targetOfferingSnap=await read(db.collection(root+"course_offerings").where("sectionId","==",sectionId).where("yearId","==",yearId).where("termId","==",termId).limit(251));
        if(targetOfferingSnap.size===251)deny("resource-exhausted","Target section offering history requires pagination.");
        assertReviewOwnership(targetOfferingSnap,ctx.schoolId,{yearId,termId,sectionId});
        targetOfferings=targetOfferingSnap.docs.filter(doc=>{
          const row=doc.data();
          return row.schoolId===ctx.schoolId&&row.status==="active"&&row.yearId===yearId&&
            row.programId===programId&&row.termId===termId&&row.sectionId===sectionId&&
            row.rosterMode!=="selective";
        });
        if(!targetOfferings.length)
          blockers.push({type:"no_target_classes",message:"The target placement has no active automatic-roster classes."});
        if(targetOfferings.length>60)
          deny("resource-exhausted","The target placement has too many automatic classes for one progression transaction.");
        const targetRegistrationId=key(personId,yearId,termId,sectionId);
        targetRegistrationRef=db.doc(root+"student_registrations/"+targetRegistrationId);
        targetSlotRef=db.doc(root+"student_registration_slots/"+key(personId,yearId,termId));
        [targetRegistration,targetSlot]=await Promise.all([read(targetRegistrationRef),read(targetSlotRef)]);
        if(targetRegistration.exists)
          blockers.push({type:"target_registration_exists",message:"This learner already has registration history for the selected target placement."});
        if(targetSlot.exists&&targetSlot.data().status==="active")
          blockers.push({type:"target_slot_occupied",message:"This learner already has an active official placement in the target academic period."});
        targetEnrollmentRefs=targetOfferings.map(doc=>db.doc(root+"enrollments/"+key(personId,doc.id)));
        targetEnrollmentDocs=await Promise.all(targetEnrollmentRefs.map(read));
        if(targetEnrollmentDocs.some(doc=>doc.exists))
          blockers.push({type:"target_enrollment_history_exists",message:"One or more target classes already contain enrollment history for this learner. Review those records before progression."});
        target={yearId,programId,termId,sectionId,gradeLevel:targetGrade,
          studentEmailRequired:targetStudentEmailRequired,
          accountResponsibility:targetStudentEmailRequired?"student":"guardian",
          courseCount:targetOfferings.length,registrationId:targetRegistrationId};
      }
      const evidenceToken=progressionEvidenceToken({schoolId:ctx.schoolId,registrationId,personId,sourceRevision,progressionType,target,completion});
      if(!evidenceToken&&!blockers.length)blockers.push({type:"grade_evidence_conflict",message:"Released grade evidence is incomplete or duplicated. Refresh and reconcile before progression."});
      return {registrationId,registrationRef,registration,source,personId,personRef,person,progressionType,evidenceToken,
        completion,sourceEnrollments,offeringMap,blockers,target,targetRegistrationRef,targetSlotRef,
        targetOfferings,targetEnrollmentRefs,targetEnrollmentDocs,targetRegistration,targetSlot,admissionApplication,admissionRef,
        canApply:blockers.length===0};
    }

    if(input.action==="registrar_overview"){
      const applications=db.collection(root+"enrollment_applications").where("schoolId","==",ctx.schoolId);
      const requests=db.collection(root+"student_document_requests").where("schoolId","==",ctx.schoolId);
      const count=async (query,status)=>Number((await query.where("status","==",status).count().get()).data().count)||0;
      const groups=[["applications",applications,["submitted","needs_information","accepted"]],["documents",requests,["requested","in_review","ready"]]];
      const results=await Promise.all(groups.map(async ([key,query,states])=>[key,Object.fromEntries(await Promise.all(states.map(async state=>[state,await count(query,state)])))]));
      return {asOf:Date.now(),...Object.fromEntries(results)};
    }
    if(input.action==="annual_directory_reference_coverage"){
      if(ctx.platformOverride)deny("permission-denied","School Registrar or School Administrator membership is required for directory reference review.");
      const yearId=checkId(input.yearId,"Academic year");
      return db.runTransaction(async tx=>{
        await requireCurrentAdmin(tx);
        const year=await tx.get(db.doc(root+"academic_years/"+yearId));
        if(!year.exists||year.data().schoolId!==ctx.schoolId)deny("not-found","Academic year not found.");
        const [people,registrations,enrollments]=await Promise.all([
          tx.get(db.collection(root+"people").select("schoolId","kind").limit(5001)),
          tx.get(db.collection(root+"student_registrations").where("yearId","==",yearId).select("schoolId","yearId","personId").limit(5001)),
          tx.get(db.collection(root+"enrollments").where("yearId","==",yearId).select("schoolId","yearId","personId").limit(10001))
        ]);
        const base={schoolId:ctx.schoolId,yearId,asOf:Date.now(),basis:"stored_year_record_references",officialPopulationVerified:false};
        if(people.size>5000)return {...base,state:"directory_limit",registrations:null,enrollments:null};
        const directory=new Map(people.docs.map(doc=>[doc.id,doc.data()]));
        const summarize=(snap,limit)=>snap.size>limit?null:summarizeDirectoryReferenceCoverage(snap.docs.map(doc=>doc.data()),directory,{schoolId:ctx.schoolId,yearId});
        return {...base,state:"reviewed",registrations:summarize(registrations,5000),enrollments:summarize(enrollments,10000)};
      },{readOnly:true});
    }

    if(input.action==="annual_registration_coverage"){
      if(ctx.platformOverride)deny("permission-denied","School Registrar or School Administrator membership is required for annual registration coverage.");
      const yearId=checkId(input.yearId,"Academic year");
      return db.runTransaction(async tx=>{
        await requireCurrentAdmin(tx);
        const year=await tx.get(db.doc(root+"academic_years/"+yearId));
        if(!year.exists||year.data().schoolId!==ctx.schoolId)deny("not-found","Academic year not found.");
        const [registrations,termSnap,programSnap,sectionSnap,auditSnap]=await Promise.all([
          tx.get(db.collection(root+"student_registrations").where("yearId","==",yearId).select("schoolId","yearId","termId","programId","sectionId","gradeLevel","personId","status","endReasonType","progressionType","progressedToRegistrationId","graduated").limit(5001)),
          tx.get(db.collection(root+"terms").where("yearId","==",yearId).select("schoolId","yearId","programId","name").limit(501)),
          tx.get(db.collection(root+"academic_programs").select("schoolId","name").limit(501)),
          tx.get(db.collection(root+"sections").select("schoolId","programId","gradeLevel","name").limit(501)),
          tx.get(db.collection(root+"directory_audit").where("fromYearId","==",yearId).select("schoolId","fromYearId","action","registrationId","personId","progressionType","fromProgramId","fromTermId","fromSectionId","targetRegistrationId","gradeEvidenceVersion","gradeEvidenceToken","gradeEvidence","completedCourseCount").limit(5001))
        ]);
        const base={schoolId:ctx.schoolId,yearId,asOf:Date.now(),officialHistoricalHeadcount:false};
        if(registrations.size>5000||[termSnap,programSnap,sectionSnap].some(snap=>snap.size>500))return {...base,state:"limit",coverage:null};
        if([termSnap,programSnap,sectionSnap].some(snap=>snap.docs.some(doc=>doc.data().schoolId!==ctx.schoolId)))return {...base,state:"configuration_conflict",coverage:null};
        const map=snap=>new Map(snap.docs.map(doc=>[doc.id,doc.data()]));
        const coverage=summarizeAnnualRegistrations(registrations.docs.map(doc=>doc.data()),{schoolId:ctx.schoolId,yearId,terms:map(termSnap),programs:map(programSnap),sections:map(sectionSnap)});
        const progressionCoverage=auditSnap.size>5000?{state:"limit",outcomes:null}:summarizeProgressionCoverage(registrations.docs.map(doc=>({...doc.data(),registrationId:doc.id})),auditSnap.docs.map(doc=>doc.data()),{schoolId:ctx.schoolId,yearId});
        return {...base,state:"reviewed",coverage,progressionCoverage};
      },{readOnly:true});
    }

    if(input.action==="registrar_summary"){
      const yearId=checkId(input.yearId,"Academic year"),termId=input.termId?checkId(input.termId,"Academic period"):null;
      const year=await db.doc(root+"academic_years/"+yearId).get();
      if(!year.exists||year.data().schoolId!==ctx.schoolId)deny("not-found","Academic year not found.");
      let reportTerm=null;
      if(termId){const term=await db.doc(root+"terms/"+termId).get();if(!term.exists||term.data().schoolId!==ctx.schoolId||term.data().yearId!==yearId)deny("failed-precondition","Choose a period in the selected year.");reportTerm=term.data();}
      const applications=db.collection(root+"enrollment_applications").where("schoolId","==",ctx.schoolId).where("yearId","==",yearId);
      let registrations=db.collection(root+"student_registrations").where("schoolId","==",ctx.schoolId).where("yearId","==",yearId);
      if(termId)registrations=registrations.where("termId","==",termId);
      const requests=db.collection(root+"student_document_requests").where("schoolId","==",ctx.schoolId);
      const count=async query=>Number((await query.count().get()).data().count)||0;
      const groups=[
        {key:"applications",query:applications,values:["submitted","needs_information","accepted","enrolled","rejected","withdrawn"]},
        {key:"registrations",query:registrations,values:["active","ended"]},
        {key:"documentRequests",query:requests,values:["requested","in_review","ready","released","cancelled"]}
      ];
      const rows=await Promise.all(groups.map(async group=>{
        const counts=await Promise.all([count(group.query),...group.values.map(value=>count(group.query.where("status","==",value)))]);
        return [group.key,{total:counts[0],statuses:Object.fromEntries(group.values.map((value,index)=>[value,counts[index+1]]))}];
      }));
      let headcount=null;
      if(reportTerm){
        const active=await registrations.where("status","==","active").select("schoolId","personId","programId","yearId","termId","sectionId","gradeLevel","status").limit(5001).get();
        if(active.size>5000)deny("resource-exhausted","The selected period exceeds 5,000 active registration records.");
        const values=active.docs.map(doc=>doc.data()),sectionIds=[...new Set(values.map(row=>row.sectionId).filter(value=>typeof value==="string"&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value)))];
        if(sectionIds.length>500)deny("resource-exhausted","Section headcount exceeds the safe report limit.");
        const sectionDocs=await Promise.all(sectionIds.map(sectionId=>db.doc(root+"sections/"+sectionId).get()));
        const sectionMap=new Map(sectionDocs.filter(doc=>doc.exists&&doc.data().schoolId===ctx.schoolId).map(doc=>[doc.id,doc.data()]));
        headcount=summarizeActivePlacements(values,sectionMap,{schoolId:ctx.schoolId,yearId,termId,programId:reportTerm.programId});
      }
      return {yearId,termId,asOf:Date.now(),headcount,...Object.fromEntries(rows)};
    }
    if(input.action==="catalog"){
      const names=["academic_years","academic_programs","terms","sections","subjects","course_offerings"];
      const caps=names.map(name=>name==="course_offerings"?2000:500);
      const snaps=await Promise.all(names.map((name,index)=>db.collection(root+name).where("status","==","active").limit(caps[index]+1).get()));
      if(snaps.some((snap,index)=>snap.size>caps[index]))deny("resource-exhausted","Active academic configuration is too large for this workspace. Placement-specific catalog loading is required.");
      const by=Object.fromEntries(names.map((name,index)=>[name,snaps[index].docs
        .filter(doc=>doc.data().schoolId===ctx.schoolId&&doc.data().status==="active")
        .map(doc=>({id:doc.id,...doc.data()}))]));
      return {
        schoolId:ctx.schoolId,
        years:by.academic_years.map(row=>({id:row.id,name:row.name})),
        programs:by.academic_programs.map(row=>({id:row.id,name:row.name})),
        terms:by.terms.map(row=>({id:row.id,name:row.name,yearId:row.yearId,programId:row.programId,sequence:row.sequence||1})),
        sections:by.sections.map(row=>({id:row.id,name:row.name,programId:row.programId,gradeLevel:row.gradeLevel||null,pathway:row.pathway||null})),
        subjects:by.subjects.map(row=>({id:row.id,name:row.name})),
        offerings:by.course_offerings.map(row=>({
          offeringId:row.id,programId:row.programId,yearId:row.yearId,
          termId:row.termId,sectionId:row.sectionId,subjectId:row.subjectId,
          rosterMode:row.rosterMode||"legacy"
        }))
      };
    }

    if(input.action==="create_onsite_application"){
      const applicationType=admissionType(input.applicationType),personId=input.personId?checkId(input.personId,"Person ID",128):null,
        displayName=text(input.displayName,"Student name",140),birthDate=academicDate(input.birthDate,"Birth date"),
        studentNumber=optionalText(input.studentNumber,80),
        guardianName=text(input.guardianName,"Parent/guardian name",140),
        guardianRelationship=text(input.guardianRelationship,"Parent/guardian relationship",60),
        guardianEmail=normalizedEmail(input.guardianEmail,"Parent/guardian email"),
        guardianMobile=optionalText(input.guardianMobile,40),
        yearId=checkId(input.yearId,"School year"),programId=checkId(input.programId,"Program"),
        termId=checkId(input.termId,"Academic period"),sectionId=checkId(input.sectionId,"Section");
      if(applicationType==="returning"&&!personId)
        deny("failed-precondition","Select the existing student from Student Records before starting returning enrollment.");
      const sectionRef=db.doc(root+"sections/"+sectionId),yearRef=db.doc(root+"academic_years/"+yearId),
        programRef=db.doc(root+"academic_programs/"+programId),termRef=db.doc(root+"terms/"+termId);
      const applicationId=admissionApplicationId({schoolId:ctx.schoolId,yearId,displayName,birthDate,guardianEmail}),
        ref=db.doc(root+"enrollment_applications/"+applicationId),auditRef=db.collection(root+"directory_audit").doc();
      await db.runTransaction(async tx=>{
        await requireCurrentAdmin(tx);
        const [current,year,program,term,section,person]=await Promise.all([
          tx.get(ref),tx.get(yearRef),tx.get(programRef),tx.get(termRef),tx.get(sectionRef),
          personId?tx.get(db.doc(root+"people/"+personId)):Promise.resolve(null)
        ]);
        for(const record of [year,program,term,section])if(!record.exists||record.data().schoolId!==ctx.schoolId||record.data().status!=="active")
          deny("failed-precondition","Choose active school placement options.");
        if(section.data().programId!==programId||term.data().programId!==programId||term.data().yearId!==yearId)
          deny("failed-precondition","The selected placement is inconsistent.");
        if(personId&&(!person?.exists||person.data().schoolId!==ctx.schoolId||person.data().kind!=="student"||person.data().status!=="active"||
          person.data().displayName!==displayName||(person.data().birthDate&&person.data().birthDate!==birthDate)||
          (person.data().studentNumber&&person.data().studentNumber!==studentNumber)))
          deny("failed-precondition","The existing student identity changed. Reopen Student Records.");
        if(personId){
          const placements=await tx.get(db.collection(root+"student_registrations").where("personId","==",personId).limit(101));
          if(placements.size===101)deny("resource-exhausted","Review student registration history before starting another application.");
          assertReviewOwnership(placements,ctx.schoolId,{personId});
          if(placements.docs.some(doc=>doc.data().schoolId===ctx.schoolId&&doc.data().yearId===yearId&&doc.data().termId===termId&&doc.data().status==="active"))
            deny("failed-precondition","The student is already enrolled for this academic period.");
          const history=await tx.get(db.collection(root+"enrollment_applications").where("personId","==",personId).limit(101));
          if(history.size===101)deny("resource-exhausted","Review existing applications before creating another.");
          assertReviewOwnership(history,ctx.schoolId,{personId});
          if(history.docs.some(doc=>doc.id!==applicationId&&doc.data().schoolId===ctx.schoolId&&doc.data().yearId===yearId&&
            !["rejected","withdrawn","enrolled"].includes(doc.data().status)))
            deny("already-exists","This student has an open application for this school year. Review the existing application.");
        }
        if(current.exists)deny("already-exists","An application already exists for this learner and school year. Open it in Admissions.");
        const incomingLevel=String(section.data().gradeLevel||"").trim().toLowerCase();
        if(!incomingLevel)deny("failed-precondition","The selected section has no grade level.");
        const studentEmailRequired=gradeRequiresStudentEmail(incomingLevel),
          studentEmail=normalizedEmail(input.studentEmail,"Student email",studentEmailRequired),
          studentEmailType=studentEmail?String(input.studentEmailType||"").trim():null;
        if((!studentEmailRequired&&studentEmail)||(studentEmail&&(studentEmail===guardianEmail||!EMAIL_TYPES.has(studentEmailType))))
          deny("invalid-argument","Review the student sign-in email and account type.");
        if(person?.exists&&person.data().activationEmailHash&&studentEmail&&person.data().activationEmailHash!==rosterEmailHash(studentEmail))
          deny("failed-precondition","The student's existing sign-in identity does not match.");
        const now=FieldValue.serverTimestamp();
        tx.create(ref,{schoolId:ctx.schoolId,applicationType,personId,displayName,birthDate,studentNumber,
          guardianName,guardianRelationship,guardianEmail,guardianMobile,studentEmail,studentEmailType,studentEmailRequired,
          yearId,preferredProgramId:programId,preferredTermId:termId,preferredSectionId:sectionId,incomingLevel,
          source:"onsite",status:"submitted",reference:publicReference(applicationId),
          requirementsReviewed:false,revision:1,createdByUid:ctx.uid,createdAt:now,updatedAt:now});
        tx.create(auditRef,{schoolId:ctx.schoolId,actorUid:ctx.uid,applicationId,personId,action:"onsite_application_created",createdAt:now});
      });
      return {applicationId,reference:publicReference(applicationId),status:"submitted"};
    }
    if(input.action==="bind_returning_application"){
      const applicationId=checkId(input.applicationId,"Application ID",128),expectedRevision=input.expectedRevision,
        studentNumber=text(input.studentNumber,"Student number",80);
      if(!Number.isSafeInteger(expectedRevision)||expectedRevision<1)deny("invalid-argument","Refresh the application.");
      const ref=db.doc(root+"enrollment_applications/"+applicationId),auditRef=db.collection(root+"directory_audit").doc();
      await db.runTransaction(async tx=>{
        await requireCurrentAdmin(tx);
        const app=await tx.get(ref);
        if(!app.exists||app.data().schoolId!==ctx.schoolId||app.data().applicationType!=="returning"||
          !["submitted","needs_information"].includes(app.data().status)||Number(app.data().revision)!==expectedRevision)
          deny("failed-precondition","The returning application changed or is not ready for linking.");
        const matches=await tx.get(db.collection(root+"people").where("studentNumber","==",studentNumber).limit(3));
        const people=matches.docs.filter(doc=>doc.data().schoolId===ctx.schoolId&&doc.data().kind==="student"&&doc.data().status==="active");
        if(matches.size>=3||people.length!==1)deny("failed-precondition","Find a unique active student number in Student Records.");
        const person=people[0],row=person.data(),a=app.data();
        if(row.displayName!==a.displayName||row.birthDate!==a.birthDate||(a.personId&&a.personId!==person.id)||
          (row.activationEmailHash&&a.studentEmail&&row.activationEmailHash!==rosterEmailHash(a.studentEmail)))
          deny("failed-precondition","Applicant name, birth date or sign-in identity does not match the existing student. Resolve it before linking.");
        const now=FieldValue.serverTimestamp();
        tx.update(ref,{personId:person.id,studentNumber,requirementsReviewed:false,revision:expectedRevision+1,updatedAt:now});
        tx.create(auditRef,{schoolId:ctx.schoolId,actorUid:ctx.uid,applicationId,personId:person.id,action:"returning_application_linked",createdAt:now});
      });
      return {applicationId,revision:expectedRevision+1};
    }

    if(input.action==="correct_application"){
      const applicationId=checkId(input.applicationId,"Application ID",128),expectedRevision=input.expectedRevision,
        guardianName=text(input.guardianName,"Guardian name",140),guardianRelationship=text(input.guardianRelationship,"Relationship",60),
        guardianMobile=optionalText(input.guardianMobile,40),reason=text(input.reason,"Correction reason",500),
        preferredProgramId=input.preferredProgramId?checkId(input.preferredProgramId,"Program"):null;
      if(!Number.isSafeInteger(expectedRevision)||expectedRevision<1||reason.length<8)deny("invalid-argument","Refresh the application and enter a correction reason.");
      const ref=db.doc(root+"enrollment_applications/"+applicationId),auditRef=db.collection(root+"directory_audit").doc();
      await db.runTransaction(async tx=>{
        await requireCurrentAdmin(tx);const doc=await tx.get(ref);
        if(!doc.exists||doc.data().schoolId!==ctx.schoolId)deny("not-found","Application not found.");
        const row=doc.data();
        if(Number(row.revision)!==expectedRevision||!["submitted","needs_information"].includes(row.status))deny("failed-precondition","Reopen the application for corrections and refresh.");
        if((row.admissionDocuments||[]).some(item=>item.state==="pending"))deny("failed-precondition","Resolve pending document uploads before correcting the application.");
        const studentEmail=normalizedEmail(input.studentEmail,"Student email",gradeRequiresStudentEmail(row.incomingLevel)),
          studentEmailType=studentEmail?String(input.studentEmailType||"").trim():null;
        if((!gradeRequiresStudentEmail(row.incomingLevel)&&studentEmail)||(studentEmail&&(studentEmail===row.guardianEmail||!EMAIL_TYPES.has(studentEmailType))))deny("invalid-argument","Review the student email.");
        if(row.personId){const person=await tx.get(db.doc(root+"people/"+checkId(row.personId,"Person ID",128)));
          if(!person.exists||person.data().schoolId!==ctx.schoolId||person.data().kind!=="student"||person.data().status!=="active"||
             (person.data().activationEmailHash&&studentEmail&&person.data().activationEmailHash!==rosterEmailHash(studentEmail)))deny("failed-precondition","The linked student or sign-in identity must be reviewed first.");}
        if(preferredProgramId){const program=await tx.get(db.doc(root+"academic_programs/"+preferredProgramId));if(!program.exists||program.data().schoolId!==ctx.schoolId||program.data().status!=="active")deny("failed-precondition","Choose an active program.");}
        const now=FieldValue.serverTimestamp(),changes={guardianName,guardianRelationship,guardianMobile,studentEmail,studentEmailType,preferredProgramId};
        if(preferredProgramId!==row.preferredProgramId)Object.assign(changes,{preferredTermId:null,preferredSectionId:null});
        tx.update(ref,{...changes,staffCorrected:true,status:"submitted",requirementsReviewed:false,requirements:(row.requirements||[]).map(item=>({...item,status:item.status==="verified"?"received":item.status})),revision:expectedRevision+1,updatedAt:now});
        tx.create(auditRef,{schoolId:ctx.schoolId,actorUid:ctx.uid,applicationId,action:"admission_application_corrected",fields:Object.keys(changes),reason,revision:expectedRevision+1,createdAt:now});
      });
      return {applicationId,revision:expectedRevision+1};
    }

    if(input.action==="list_applications"){
      const cursor=input.cursor?checkId(input.cursor,"Application cursor",128):null,pageSize=80;
      const filter=String(input.status||"all");
      if(!["all","pending","submitted","needs_information","accepted","enrolled","rejected","withdrawn"].includes(filter))deny("invalid-argument","Choose an application status.");
      let scan=db.collection(root+"enrollment_applications").orderBy(FieldPath.documentId()).limit(pageSize+1);
      if(filter==="pending")scan=scan.where("status","in",["submitted","needs_information","accepted"]);else if(filter!=="all")scan=scan.where("status","==",filter);
      if(cursor)scan=scan.startAfter(cursor);
      const exactId=input.applicationId?checkId(input.applicationId,"Application ID",128):null;
      const [snap,clearanceDoc,...templateDocs]=await Promise.all([exactId?db.doc(root+"enrollment_applications/"+exactId).get():scan.get(),clearanceRef.get(),...ADMISSION_TYPES.map(type=>templateRef(type).get())]);
      const clearancePolicy=readClearancePolicy(clearanceDoc);
      const templates=Object.fromEntries(ADMISSION_TYPES.map((type,index)=>[type,readTemplate(templateDocs[index],type)]));
      if(exactId&&(!snap.exists||snap.data().schoolId!==ctx.schoolId))deny("not-found","Application not found.");
      const page=exactId?[snap]:snap.docs.slice(0,pageSize),nextCursor=!exactId&&snap.size>pageSize?page.at(-1).id:null;
      const items=page.filter(doc=>doc.data().schoolId===ctx.schoolId).map(doc=>{
        const row=doc.data(),type=ADMISSION_TYPES.includes(row.applicationType)?row.applicationType:"new",template=templates[type];
        return ({
        applicationId:doc.id,reference:applicationReference(doc),
        personId:doc.data().personId||null,
        studentNumber:row.studentNumber||"",preferredTermId:row.preferredTermId||"",preferredSectionId:row.preferredSectionId||"",
        applicationType:type,
        displayName:doc.data().displayName||"Student",
        birthDate:doc.data().birthDate||"",incomingLevel:doc.data().incomingLevel||"",
        yearId:doc.data().yearId||"",preferredProgramId:doc.data().preferredProgramId||"",
        guardianName:doc.data().guardianName||"",guardianRelationship:doc.data().guardianRelationship||"",
        guardianEmail:doc.data().guardianEmail||"",guardianMobile:doc.data().guardianMobile||"",
        studentEmail:doc.data().studentEmail||"",studentEmailType:doc.data().studentEmailType||"",
        studentEmailRequired:Boolean(doc.data().studentEmailRequired),
        source:doc.data().source||"online",status:doc.data().status||"submitted",
        reviewReason:doc.data().reviewReason||"",
        requirements:Array.isArray(doc.data().requirements)?doc.data().requirements:[],
        requirementsReviewed:doc.data().requirementsReviewed===true,
        noRequirements:doc.data().noRequirements===true,
        requirementsReady:row.status==="accepted"?admissionRequirementsReady(row):pendingRequirementsReady(row,template),
        templateLabels:template.labels,templateRevision:template.revision,
        reviewedTemplateRevision:Number(row.requirementsTemplateRevision)||0,
        clearanceRequired:clearancePolicy.requiredTypes.includes(type),clearancePolicyRevision:clearancePolicy.revision,
        clearanceReady:enrollmentClearanceReady(row,clearancePolicy),clearanceState:row.enrollmentClearance?.policyRevision===clearancePolicy.revision&&row.enrollmentClearance?.applicationRevision===(Number(row.revision)||1)?row.enrollmentClearance.state:"pending",
        revision:Number(doc.data().revision)||1,
        updatedAt:doc.data().updatedAt?.toMillis?.()||doc.data().createdAt?.toMillis?.()||0
      });});
      items.sort((a,b)=>b.updatedAt-a.updatedAt||a.displayName.localeCompare(b.displayName));
      return {items,nextCursor};
    }

    if(input.action==="save_application_requirements"){
      const applicationId=checkId(input.applicationId,"Application ID",128),
        expectedRevision=Number(input.expectedRevision);
      if(!Number.isSafeInteger(expectedRevision)||expectedRevision<1)
        deny("invalid-argument","Refresh this application before saving requirements.");
      const requirements=normalizeAdmissionRequirements(input.requirements,input.noRequirements),expectedTemplateRevision=input.expectedTemplateRevision;
      if(!Number.isSafeInteger(expectedTemplateRevision)||expectedTemplateRevision<0)
        deny("invalid-argument","Refresh the applicable admissions template.");
      const reason=text(input.reason,"Review reason",500);
      if(reason.length<8)deny("invalid-argument","Record the basis for the requirements review.");
      const ref=db.doc(root+"enrollment_applications/"+applicationId),
        auditRef=db.collection(root+"directory_audit").doc();
      await db.runTransaction(async tx=>{
        await requireCurrentAdmin(tx);
        const application=await tx.get(ref);
        if(!application.exists||application.data().schoolId!==ctx.schoolId)
          deny("not-found","Enrollment application was not found.");
        const prior=application.data(),currentRevision=Number(prior.revision)||1;
        if(currentRevision!==expectedRevision)
          deny("failed-precondition","The application changed. Refresh before saving requirements.");
        if(!["submitted","needs_information"].includes(prior.status||"submitted"))
          deny("failed-precondition","Reopen the application for corrections before editing its requirements.");
        const type=ADMISSION_TYPES.includes(prior.applicationType)?prior.applicationType:"new",template=readTemplate(await tx.get(templateRef(type)),type);
        if(template.revision!==expectedTemplateRevision)deny("failed-precondition","Admission requirements changed. Reopen the checklist.");
        if((prior.admissionDocuments||[]).some(item=>item.state==="pending"&&!requirements.some(row=>row.label===item.label)))
          deny("failed-precondition","Resolve pending document uploads before removing their requirements.");
        if(!templateCovered(requirements,template.labels))deny("failed-precondition","Include every required item from the school template.");
        const now=FieldValue.serverTimestamp(),revision=currentRevision+1;
        tx.update(ref,{requirements,noRequirements:input.noRequirements,requirementsReviewed:true,requirementsTemplateRevision:template.revision,
          requirementsReviewedByUid:ctx.uid,requirementsReviewedAt:now,revision,updatedAt:now});
        tx.create(auditRef,{schoolId:ctx.schoolId,actorUid:ctx.uid,applicationId,
          action:"admissions_requirements_review",previousRequirements:prior.requirements||[],
          previousNoRequirements:prior.noRequirements===true,requirements,noRequirements:input.noRequirements,
          templateRevision:template.revision,templateLabels:template.labels,reason,revision,createdAt:now});
      });
      return {applicationId,revision:expectedRevision+1,
        requirementsReady:admissionRequirementsReady({requirements,noRequirements:input.noRequirements,requirementsReviewed:true})};
    }

    if(input.action==="review_application"){
      const applicationId=checkId(input.applicationId,"Application ID",128),
        expectedRevision=Number(input.expectedRevision);
      if(!Number.isSafeInteger(expectedRevision)||expectedRevision<1)
        deny("invalid-argument","Refresh this application before saving a review decision.");
      const status=String(input.status||"").trim().toLowerCase();
      if(!["submitted","needs_information","accepted","rejected"].includes(status))
        deny("invalid-argument","Choose a valid admissions decision.");
      const reason=text(input.reason,"Review reason",500);
      if(reason.length<8)deny("invalid-argument","Explain the enrollment review decision.");
      const ref=db.doc(root+"enrollment_applications/"+applicationId),auditRef=db.collection(root+"directory_audit").doc();
      await db.runTransaction(async tx=>{
        await requireCurrentAdmin(tx);
        const application=await tx.get(ref);
        if(!application.exists||application.data().schoolId!==ctx.schoolId)
          deny("not-found","Enrollment application was not found.");
        const currentRevision=Number(application.data().revision)||1;
        if(currentRevision!==expectedRevision)
          deny("failed-precondition","This enrollment application changed after you opened it. Refresh before saving the review.");
        const previousStatus=application.data().status||"submitted";
        if(!canReviewApplication(previousStatus,status))
          deny("failed-precondition","This admissions decision is no longer available. Refresh the application.");
        if(status==="accepted"){
          const type=ADMISSION_TYPES.includes(application.data().applicationType)?application.data().applicationType:"new";
          if(type==="returning"&&!application.data().personId)deny("failed-precondition","Link the existing returning student before acceptance.");
          const template=readTemplate(await tx.get(templateRef(type)),type);
          if(!pendingRequirementsReady(application.data(),template))
            deny("failed-precondition","Verify the current school admission requirements before accepting.");
        }
        const now=FieldValue.serverTimestamp();
        tx.update(ref,{status,reviewReason:reason,reviewedByUid:ctx.uid,
          ...(status==="needs_information"?{requirementsReviewed:false}:{}),
          reviewedAt:now,updatedAt:now,revision:currentRevision+1});
        tx.create(auditRef,{schoolId:ctx.schoolId,actorUid:ctx.uid,applicationId,
          action:"admissions_review",previousStatus,status,reason,revision:currentRevision+1,createdAt:now});
      });
      return {applicationId,status,revision:expectedRevision+1};
    }

    if(input.action==="student_candidate"){
      const personId=checkId(input.personId,"Person ID",128),
        personRef=db.doc(root+"people/"+personId);
      const [person,registrations,enrollments,applicationHistory]=await Promise.all([
        personRef.get(),
        db.collection(root+"student_registrations").where("personId","==",personId).where("status","==","active").limit(51).get(),
        db.collection(root+"enrollments").where("personId","==",personId).where("status","==","active").limit(251).get(),
        db.collection(root+"enrollment_applications").where("personId","==",personId).limit(101).get()
      ]);
      if(!person.exists||person.data().schoolId!==ctx.schoolId)
        deny("not-found","The student is not in this school directory.");
      const data=person.data();
      if(data.kind!=="student"||data.status!=="active")
        deny("failed-precondition","Only an active student directory record can be placed through Enrollment & Registration.");
      if(registrations.size===51||enrollments.size===251)
        deny("resource-exhausted","This student has too much registration or class-enrollment history for a safe enrollment handoff.");
      assertReviewOwnership(registrations,ctx.schoolId,{personId,status:"active"});
      assertReviewOwnership(enrollments,ctx.schoolId,{personId,status:"active"});
      assertReviewOwnership(applicationHistory,ctx.schoolId,{personId});
      if(applicationHistory.size===101)deny("resource-exhausted","Review the student's application history before preparing another application.");
      const openApplications=applicationHistory.docs.filter(doc=>!["rejected","withdrawn","enrolled"].includes(doc.data().status))
        .map(doc=>({applicationId:doc.id,reference:applicationReference(doc),yearId:doc.data().yearId||null,
          status:doc.data().status||"unknown"}));
      const activeRegistrations=registrations.docs.filter(doc=>{
        const row=doc.data();
        return row.schoolId===ctx.schoolId&&row.status==="active";
      }).map(doc=>({
        registrationId:doc.id,yearId:doc.data().yearId||null,programId:doc.data().programId||null,
        termId:doc.data().termId||null,sectionId:doc.data().sectionId||null,
        gradeLevel:doc.data().gradeLevel||null,revision:Number(doc.data().revision)||1
      }));
      const readiness=await readAccountReadiness({db,schoolId:ctx.schoolId,school:school.data(),personIds:[personId],registrations:registrations.docs.map(doc=>doc.data()),canonical:true});
      return {
        schoolId:ctx.schoolId,person:{
          personId,accountReadiness:readiness.get(personId),displayName:data.displayName||"Student",birthDate:data.birthDate||"",
          studentNumber:data.studentNumber||"",
          guardianName:data.primaryGuardianName||"",
          guardianRelationship:data.primaryGuardianRelationship||"",
          guardianEmail:data.primaryGuardianEmail||"",
          guardianMobile:data.primaryGuardianMobile||"",
          studentEmailType:data.studentEmailType||"personal",
          accountResponsibility:data.accountResponsibility||"student",
          accountLinked:Boolean(data.authUid),activationReady:Boolean(data.activationEmailHash),
          revision:Number(data.revision)||1
        },
        activeRegistrations,openApplications,
        activeLegacyEnrollments:enrollments.docs.filter(doc=>{
          const row=doc.data();
          return row.schoolId===ctx.schoolId&&row.status==="active";
        }).map(doc=>({
          enrollmentId:doc.id,expectedRevision:Number(doc.data().revision)||1,
          offeringId:doc.data().offeringId||null,yearId:doc.data().yearId||null,
          termId:doc.data().termId||null,sectionId:doc.data().sectionId||null,
          subjectId:doc.data().subjectId||null,registrationId:doc.data().registrationId||null
        }))
      };
    }

    async function readStudentHistory(personId,read=ref=>ref.get()){
      const personRef=db.doc(root+"people/"+personId),
        [person,registrationSnap,auditSnap]=await Promise.all([
          read(personRef),
          read(db.collection(root+"student_registrations").where("personId","==",personId).limit(101)),
          read(db.collection(root+"directory_audit").where("personId","==",personId).limit(501))
        ]);
      if(!person.exists||person.data().schoolId!==ctx.schoolId||person.data().kind!=="student")
        deny("not-found","The student record was not found in this school.");
      const complete=registrationSnap.size<101&&auditSnap.size<501&&registrationSnap.docs.every(doc=>doc.data().schoolId===ctx.schoolId&&doc.data().personId===personId)&&auditSnap.docs.every(doc=>doc.data().schoolId===ctx.schoolId&&doc.data().personId===personId);
      // Capped histories remain inspectable but cannot establish audit consistency.
      const registrations=registrationSnap.docs.slice(0,100).filter(doc=>doc.data().schoolId===ctx.schoolId&&doc.data().personId===personId)
        .map(doc=>{
          const row=doc.data();
          return {
            registrationId:doc.id,status:row.status||"unknown",revision:Number.isSafeInteger(row.revision)?row.revision:null,
            yearId:row.yearId,programId:row.programId,termId:row.termId,sectionId:row.sectionId,
            gradeLevel:row.gradeLevel||null,courseCount:Number(row.courseCount)||0,
            source:row.source||"onsite",endReasonType:row.endReasonType||null,
            progressionType:row.progressionType||null,
            previousRegistrationId:row.previousRegistrationId||null,replacedByRegistrationId:row.replacedByRegistrationId||null,
            progressedToRegistrationId:row.progressedToRegistrationId||null,
            createdAt:millis(row.createdAt),endedAt:millis(row.endedAt),
            progressedAt:millis(row.progressedAt),restoredAt:millis(row.restoredAt),
            effectiveDateReview:row.effectiveDateReview||null
          };
        }).sort((a,b)=>(b.createdAt||b.progressedAt||0)-(a.createdAt||a.progressedAt||0));
      const registrationIds=new Set(registrations.map(row=>row.registrationId));
      const events=auditSnap.docs.slice(0,500).map(doc=>({...doc.data(),auditId:doc.id}))
        .filter(row=>row.schoolId===ctx.schoolId&&row.personId===personId&&(
          registrationIds.has(row.registrationId)||
          registrationIds.has(row.previousRegistrationId)||
          registrationIds.has(row.targetRegistrationId)))
        .filter(row=>/^student_(?:registration_|registered_)/.test(String(row.action||"")))
        .map(row=>({
          auditId:row.auditId,action:String(row.action||"registration_change").slice(0,120),
          registrationId:row.registrationId||null,previousRegistrationId:row.previousRegistrationId||null,
          targetRegistrationId:row.targetRegistrationId||null,
          progressionType:row.progressionType||null,endReasonType:row.endReasonType||null,
          ...(row.action==="student_registration_progressed"?{gradeEvidenceState:row.gradeEvidenceVersion===1&&Array.isArray(row.gradeEvidence)&&row.gradeEvidence.length===row.completedCourseCount&&row.gradeEvidence.length>0&&typeof row.gradeEvidenceToken==="string"?"captured":"not_captured",gradeEvidenceCount:row.gradeEvidenceVersion===1&&Array.isArray(row.gradeEvidence)?row.gradeEvidence.length:0}:{}),
          ...(row.action==="student_registration_section_changed"&&markedSectionMove(row)?{
            sourceEndedRevision:row.sourceEndedRevision??null,targetRegistrationRevision:row.targetRegistrationRevision??null,
            ...(Object.hasOwn(row,"returnedToPreviousSection")?{returnedToPreviousSection:row.returnedToPreviousSection}:{}),
            ...(Object.hasOwn(row,"reversesAuditId")?{reversesAuditId:row.reversesAuditId}:{}),
          }:{}),
          fromSectionId:row.fromSectionId||null,toSectionId:row.toSectionId||null,
          yearId:row.yearId||null,termId:row.termId||null,programId:row.programId||null,sectionId:row.sectionId||null,
          fromYearId:row.fromYearId||null,fromTermId:row.fromTermId||null,fromProgramId:row.fromProgramId||null,
          toYearId:row.toYearId||null,toTermId:row.toTermId||null,toProgramId:row.toProgramId||null,
          reason:String(row.reason||"").slice(0,500),createdAt:millis(row.createdAt)
        })).sort((a,b)=>(b.createdAt||0)-(a.createdAt||0));
      return {
        person:{personId,displayName:person.data().displayName||"Student",
          studentNumber:person.data().studentNumber||"",status:person.data().status||"active"},
        schoolId:ctx.schoolId,registrations,events,complete,
        placementReview:recordedPlacementReview(registrations,events,{complete}),
        activeRegistrationCount:registrations.filter(row=>row.status==="active").length
      };
    }


    if(input.action==="student_history"){
      const result=await readStudentHistory(checkId(input.personId,"Person ID",128));
      // Do not expose an old attestation as current without rechecking the whole period.
      for(const row of result.registrations)delete row.effectiveDateReview;
      return result;
    }

    async function effectiveCalendarContext(yearId,termId,read){
      const [year,term,profile]=await Promise.all([
        read(db.doc(root+"academic_years/"+yearId)),
        read(db.doc(root+"terms/"+termId)),read(db.doc(root+"configuration/profile"))
      ]);
      const yr=year.data()||{},period=term.data()||{};
      if(!year.exists||!term.exists||yr.schoolId!==ctx.schoolId||period.schoolId!==ctx.schoolId||period.yearId!==yearId)
        deny("not-found","Academic period was not found in this school.");
      const startDate=period.startDate,endDate=period.endDate;
      if(![startDate,endDate,yr.startDate,yr.endDate].every(validPlacementDate)||
         startDate>endDate||startDate<yr.startDate||endDate>yr.endDate)
        deny("failed-precondition","Set exact academic year and period start/end dates before reviewing official dates.");
      if(!profile.exists||profile.data().schoolId!==ctx.schoolId||!profile.data().timezone)
        deny("failed-precondition","Configure the school's timezone before attesting historical dates.");
      let today;
      try{
        const parts=Object.fromEntries(new Intl.DateTimeFormat("en-CA",{timeZone:profile.data().timezone,year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date()).map(p=>[p.type,p.value]));
        today=parts.year+"-"+parts.month+"-"+parts.day;
      }catch{deny("failed-precondition","School timezone needs review.");}
      return {startDate,endDate,yearStartDate:yr.startDate,yearEndDate:yr.endDate,today,timezone:profile.data().timezone,programId:period.programId};
    }

    async function effectiveDateContext(personId,yearId,termId,read,loadedHistory=null){
      const [history,calendar]=await Promise.all([loadedHistory||readStudentHistory(personId,read),effectiveCalendarContext(yearId,termId,read)]);
      const {startDate,endDate,yearStartDate,yearEndDate,today,timezone,programId}=calendar;
      const rows=history.registrations.filter(row=>row.yearId===yearId&&row.termId===termId)
        .sort((a,b)=>a.registrationId.localeCompare(b.registrationId));
      const byId=new Map(history.placementReview.registrations.map(row=>[row.registrationId,row]));
      const records=rows.map(row=>({...byId.get(row.registrationId),revision:row.revision,sectionId:row.sectionId,
        programId:row.programId,gradeLevel:row.gradeLevel,status:row.status,prior:row.effectiveDateReview}));
      if(!history.complete||!records.length||records.length>20||records.some(row=>row.programId!==programId||row.state!=="audit_consistent")||
        records.reduce((sum,row)=>sum+row.intervals.length,0)>40)
        deny("failed-precondition","Resolve incomplete or conflicting registration history before reviewing dates.");
      const token=key(ctx.schoolId,personId,yearId,termId,startDate,endDate,yearStartDate,yearEndDate,timezone,
        records.map(row=>[row.registrationId,row.revision,row.sectionId,row.status,row.intervals,row.prior]));
      const sameReview=records[0].prior?.reviewId;
      let current=false;
      if(sameReview&&records.every(row=>row.prior?.reviewId===sameReview&&row.prior.lifecycleRevision===row.revision&&
         row.prior.startDate===startDate&&row.prior.endDate===endDate&&row.prior.yearStartDate===yearStartDate&&row.prior.yearEndDate===yearEndDate&&
         row.prior.registrationCount===records.length&&row.prior.timezone===timezone)){
        try{
          validateEffectivePlacementDates({records,entries:records.map(row=>({registrationId:row.registrationId,intervals:row.prior.intervals})),startDate,endDate,today});
          const receipt=await read(db.doc(root+"directory_audit/"+checkId(sameReview,"Date review ID",128))),audit=receipt.data()||{};
          current=receipt.exists&&audit.schoolId===ctx.schoolId&&audit.personId===personId&&audit.yearId===yearId&&audit.termId===termId&&audit.action==="placement_effective_dates_attested"&&audit.timezone===timezone&&audit.startDate===startDate&&audit.endDate===endDate&&audit.yearStartDate===yearStartDate&&audit.yearEndDate===yearEndDate&&Array.isArray(audit.changes)&&audit.changes.length===records.length&&records.every(row=>audit.changes.some(change=>change.registrationId===row.registrationId&&change.lifecycleRevision===row.revision&&sameEffectiveIntervals(change.intervals,row.prior.intervals))&&row.prior.attestedByUid===audit.actorUid&&row.prior.evidenceReference===audit.evidenceReference&&row.prior.reason===audit.reason);
        }catch{/* A stale or malformed review must not appear verified. */}
      }
      return {schoolId:ctx.schoolId,personId,yearId,termId,startDate,endDate,yearStartDate:yearStartDate,yearEndDate:yearEndDate,today,timezone,token,
        current,records};
    }

    if(input.action==="preview_effective_placement_dates"||input.action==="save_effective_placement_dates"){
      const personId=checkId(input.personId,"Person ID",128),yearId=checkId(input.yearId,"Academic year"),termId=checkId(input.termId,"Academic period");
      if(ctx.platformOverride)deny("permission-denied","A school Registrar or School Administrator membership is required for official date review.");
      if(input.action==="preview_effective_placement_dates")
        return effectiveDateContext(personId,yearId,termId,ref=>ref.get());
      const evidenceReference=text(input.evidenceReference,"Official evidence reference",160),reason=text(input.reason,"Review reason",500);
      if(reason.length<8||evidenceReference.length<3)deny("invalid-argument","Identify the official supporting record and explain the attestation.");
      if(typeof input.token!=="string"||!/^[a-f0-9]{64}$/.test(input.token))
        deny("invalid-argument","Load the current date review before saving.");
      let result;
      await db.runTransaction(async tx=>{
        await requireCurrentAdmin(tx);
        const review=await effectiveDateContext(personId,yearId,termId,ref=>tx.get(ref));
        if(review.token!==input.token)deny("failed-precondition","Placement history, calendar or date evidence changed. Reload the review.");
        const dates=validateEffectivePlacementDates({records:review.records,entries:input.entries,startDate:review.startDate,endDate:review.endDate,today:review.today});
        const auditRef=db.collection(root+"directory_audit").doc(),now=FieldValue.serverTimestamp();
        const prior=review.records.map(row=>({registrationId:row.registrationId,review:row.prior||null}));
        const byId=new Map(review.records.map(row=>[row.registrationId,row]));
        const changes=dates.map(row=>{
          const record=byId.get(row.registrationId);
          const evidence={reviewId:auditRef.id,lifecycleRevision:record.revision,registrationCount:dates.length,
            startDate:review.startDate,endDate:review.endDate,yearStartDate:review.yearStartDate,yearEndDate:review.yearEndDate,timezone:review.timezone,
            intervals:row.intervals,evidenceReference,reason,attestedByUid:ctx.uid,attestedAt:now};
          tx.update(db.doc(root+"student_registrations/"+row.registrationId),{effectiveDateReview:evidence});
          return {registrationId:row.registrationId,lifecycleRevision:record.revision,intervals:row.intervals};
        });
        tx.create(auditRef,{schoolId:ctx.schoolId,personId,actorUid:ctx.uid,action:"placement_effective_dates_attested",
          yearId,termId,startDate:review.startDate,endDate:review.endDate,yearStartDate:review.yearStartDate,yearEndDate:review.yearEndDate,timezone:review.timezone,evidenceReference,reason,previousReviews:prior,changes,createdAt:now});
        result={schoolId:ctx.schoolId,personId,yearId,termId,reviewId:auditRef.id,registrationCount:dates.length};
      });
      return result;
    }



    async function readSchoolRegisterCore({personId,date,sectionGrade,registrationGrade,read}){
      const [personSnap,profileSnap,guardianSnap]=await Promise.all([
        read(db.doc(root+"people/"+personId)),read(db.doc(root+"student_registrar_profiles/"+personId)),
        read(db.collection(root+"guardian_relationships").where("studentPersonId","==",personId).limit(51))
      ]);
      const person=personSnap.data()||null,profile=profileSnap.data()||null;
      if(!person||person.schoolId!==ctx.schoolId||person.kind!=="student")
        deny("data-loss","Canonical student identity is unavailable.");
      const guardians=guardianSnap.size>=51?null:guardianSnap.docs.map(doc=>doc.data());
      const primary=guardians?.filter(row=>row.status==="active"&&row.isPrimary===true)||[];
      const [claimSnap,contactSnap]=await Promise.all([
        profile?.schoolId===ctx.schoolId&&profile.personId===personId&&typeof profile.lrn==="string"&&/^\d{12}$/.test(profile.lrn)?
          read(db.doc(root+"student_lrn_claims/"+key("lrn",profile.lrn))):null,
        primary.length===1&&primary[0].schoolId===ctx.schoolId&&primary[0].studentPersonId===personId&&typeof primary[0].guardianContactId==="string"&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(primary[0].guardianContactId)?
          read(db.doc(root+"guardian_contacts/"+primary[0].guardianContactId)):null
      ]);
      const issues=schoolRegisterCoreIssues({schoolId:ctx.schoolId,personId,person,profile,claim:claimSnap?.data(),guardians,contact:contactSnap?.data(),date,sectionGrade,registrationGrade});
      return {displayName:String(person.displayName||"Student").slice(0,140),studentNumber:String(person.studentNumber||"").slice(0,80),
        registerPreparation:{state:issues.length?"review_required":"core_fields_available",issues,officialFormReady:false,basis:"current_canonical_profile"}};
    }

    // Reverse comparison uses a bounded single read snapshot of the selected
    // section/period candidates and canonical saved attendance day.
    async function reverseAttendanceReview({yearId,termId,sectionId,date,read}){
      const calendar=await effectiveCalendarContext(yearId,termId,read);
      const section=await read(db.doc(root+"sections/"+sectionId));
      if(!section.exists||section.data().schoolId!==ctx.schoolId||section.data().programId!==calendar.programId)
        deny("not-found","Choose a section in this academic period's program.");
      if(!validPlacementDate(date)||date<calendar.startDate||date>calendar.endDate||date>calendar.today)
        deny("invalid-argument","Choose a school date within the academic period, no later than today.");
      const scope={schoolId:ctx.schoolId,yearId,termId,sectionId,date},base={...scope,officialRosterVerified:false,attendanceDenominatorAvailable:false};
      const [day,candidates]=await Promise.all([
        read(db.doc(root+"attendance_days/"+key(yearId,sectionId,date))),
        read(db.collection(root+"student_registrations").where("yearId","==",yearId).where("termId","==",termId).where("sectionId","==",sectionId).limit(501))
      ]);
      const attendance=savedAttendanceMembership(day,scope);
      const result={...base,attendanceState:attendance.state,attendanceRevision:attendance.revision,
        candidateScanComplete:false,savedRowCount:attendance.state==="saved_instruction"?attendance.people.size:null,
        candidateRecordCount:null,matchedSavedCount:null,unmatchedSavedCount:null,unresolvedIdentityCount:null,omittedDetailCount:null,items:[],asOf:Date.now()};
      if(attendance.state!=="saved_instruction")return {...result,state:attendance.state};
      if(candidates.size>=501)return {...result,state:"candidate_limit"};
      const rows=candidates.docs.map(doc=>doc.data());
      if(rows.some(row=>row.schoolId!==ctx.schoolId||row.yearId!==yearId||row.termId!==termId||row.sectionId!==sectionId||
        row.programId!==calendar.programId||typeof row.personId!=="string"||!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(row.personId)))
        return {...result,state:"candidate_conflict"};
      const ids=new Set(rows.map(row=>row.personId)),unmatched=[...attendance.people].filter(id=>!ids.has(id)).sort();
      // Identity details are bounded; never use saved display-name snapshots or disclose
      // identifiers of unowned/missing people. Counts remain diagnostic.
      const detailIds=unmatched.slice(0,50),items=[];
      let unresolvedIdentityCount=0;
      for(const personId of detailIds){
        const person=await read(db.doc(root+"people/"+personId)),row=person.data()||{};
        if(!person.exists||row.schoolId!==ctx.schoolId||row.kind!=="student"){
          unresolvedIdentityCount++;continue;
        }
        items.push({personId,displayName:String(row.displayName||"Student").slice(0,140),studentNumber:String(row.studentNumber||"").slice(0,80),
          state:"saved_row_without_selected_period_candidate"});
      }
      return {...result,state:"reviewed",candidateScanComplete:true,candidateRecordCount:rows.length,matchedSavedCount:attendance.people.size-unmatched.length,
        unmatchedSavedCount:unmatched.length,unresolvedIdentityCount,omittedDetailCount:unmatched.length-detailIds.length,items};
    }

    if(input.action==="historical_saved_roster_review"){
      if(ctx.platformOverride)deny("permission-denied","School Registrar or School Administrator membership is required for saved roster review.");
      const scope={yearId:checkId(input.yearId,"Academic year"),termId:checkId(input.termId,"Academic period"),sectionId:checkId(input.sectionId,"Section"),date:input.date};
      return db.runTransaction(async tx=>{
        await requireCurrentAdmin(tx);
        return reverseAttendanceReview({...scope,read:ref=>tx.get(ref)});
      },{readOnly:true});
    }

    if(input.action==="historical_school_population_review"){
      if(ctx.platformOverride)deny("permission-denied","School Registrar or School Administrator membership is required for population review.");
      const yearId=checkId(input.yearId,"Academic year"),date=input.date,
        cursor=input.cursor?checkId(input.cursor,"Person cursor",128):null,pageSize=10;
      // Page canonical people rather than registrations: a person may have multiple periods.
      async function yearContext(read){
        const [year,profile]=await Promise.all([read(db.doc(root+"academic_years/"+yearId)),read(db.doc(root+"configuration/profile"))]);
        const yr=year.data()||{},settings=profile.data()||{};
        if(!year.exists||yr.schoolId!==ctx.schoolId)deny("not-found","Academic year not found.");
        if(!profile.exists||settings.schoolId!==ctx.schoolId||!settings.timezone||
          !validPlacementDate(yr.startDate)||!validPlacementDate(yr.endDate)||yr.startDate>yr.endDate)
          deny("failed-precondition","Configure school timezone and exact academic-year dates first.");
        let today;
        try{const p=Object.fromEntries(new Intl.DateTimeFormat("en-CA",{timeZone:settings.timezone,year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date()).map(x=>[x.type,x.value]));today=p.year+"-"+p.month+"-"+p.day;}
        catch{deny("failed-precondition","School timezone needs review.");}
        if(!validPlacementDate(date)||date<yr.startDate||date>yr.endDate||date>today)deny("invalid-argument","Choose a date within the academic year, no later than today.");
        return {startDate:yr.startDate,endDate:yr.endDate,timezone:settings.timezone,today};
      }
      const page=await db.runTransaction(async tx=>{
        await requireCurrentAdmin(tx);const calendar=await yearContext(ref=>tx.get(ref));
        let query=db.collection(root+"people").where("kind","==","student").orderBy(FieldPath.documentId()).limit(pageSize+1);
        if(cursor)query=query.startAfter(cursor);
        const snap=await tx.get(query);
        return {calendar,docs:snap.docs.slice(0,pageSize),more:snap.size>pageSize};
      },{readOnly:true});
      const items=[];let invalidPeople=0;
      for(const doc of page.docs){
        if(doc.data().schoolId!==ctx.schoolId||!(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/).test(doc.id)){invalidPeople++;continue;}
        try{
          const item=await db.runTransaction(async tx=>{
            await requireCurrentAdmin(tx);const read=ref=>tx.get(ref);
            const calendar=await yearContext(read);
            if(JSON.stringify(calendar)!==JSON.stringify(page.calendar))return {state:"review_required"};
            const history=await readStudentHistory(doc.id,read);
            const records=history.registrations.filter(row=>row.yearId===yearId);
            let state="review_required",periodCount=0;
            if(history.complete){
              const terms=[...new Set(records.map(row=>row.termId))];
              periodCount=terms.length;
              if(!records.length)state="no_year_records";
              else if(terms.length<=12&&terms.every(id=>typeof id==="string"&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(id))){
                const periods=[];
                for(const termId of terms){
                  try{
                    const termCalendar=await effectiveCalendarContext(yearId,termId,read);
                    const rows=records.filter(row=>row.termId===termId);
                    if(rows.some(row=>row.programId!==termCalendar.programId)){periods.push({state:"review_required"});continue;}
                    if(date<termCalendar.startDate||date>termCalendar.endDate){periods.push({state:"outside_period"});continue;}
                    const review=await effectiveDateContext(doc.id,yearId,termId,read,history);
                    if(!review.current){periods.push({state:"review_required"});continue;}
                    // A verified date cannot certify an invalid or foreign section.
                    let valid=true;
                    for(const row of review.records){
                      if(typeof row.sectionId!=="string"||!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(row.sectionId)){valid=false;break;}
                      const section=await read(db.doc(root+"sections/"+row.sectionId)),data=section.data()||{};
                      if(!section.exists||data.schoolId!==ctx.schoolId||data.programId!==row.programId||!row.gradeLevel||String(data.gradeLevel)!==String(row.gradeLevel)){valid=false;break;}
                    }
                    if(!valid){periods.push({state:"review_required"});continue;}
                    const states=review.records.map(row=>resolveEffectivePlacementOnDate(review,date,row.registrationId).state);
                    periods.push(states.some(value=>!["eligible","not_enrolled_on_date"].includes(value))?{state:"review_required"}:{state:"reviewed",eligibleCount:states.filter(value=>value==="eligible").length});
                  }catch(error){
                    if(error instanceof TenantAccessError&&error.code==="permission-denied")throw error;
                    periods.push({state:error instanceof TenantAccessError?"review_required":"unavailable"});
                  }
                }
                state=classifyAnnualPlacementDate(periods,date);
              }
            }
            let enrollmentCoverage={state:"unavailable"};
            try{
              const enrollmentSnap=await read(db.collection(root+"enrollments").where("personId","==",doc.id)
                .select("schoolId","personId","yearId","termId","programId","sectionId","registrationId","status").limit(251));
              enrollmentCoverage=populationEnrollmentCoverage(enrollmentSnap.docs.map(item=>item.data()),history,{schoolId:ctx.schoolId,personId:doc.id,yearId});
            }catch(error){if(error instanceof TenantAccessError&&error.code==="permission-denied")throw error;}
            return {personId:doc.id,displayName:history.person.displayName,studentNumber:history.person.studentNumber,state,periodCount,enrollmentCoverage};
          },{readOnly:true});
          if(item.personId)items.push(item);else invalidPeople++;
        }catch(error){
          if(error instanceof TenantAccessError&&error.code==="permission-denied")throw error;
          // Do not return stale person identity after the scoped person check fails.
          invalidPeople++;
        }
      }
      return {schoolId:ctx.schoolId,yearId,date,items,invalidPeople,nextCursor:page.more?page.docs.at(-1).id:null,
        asOf:Date.now(),basis:"canonical_student_directory_candidates",officialPopulationVerified:false,attendanceDenominatorAvailable:false};
    }

    if(input.action==="historical_section_roster_review"){
      if(ctx.platformOverride)deny("permission-denied","School Registrar or School Administrator membership is required for historical roster review.");
      const yearId=checkId(input.yearId,"Academic year"),termId=checkId(input.termId,"Academic period"),
        sectionId=checkId(input.sectionId,"Section"),date=input.date,
        cursor=input.cursor?checkId(input.cursor,"Registration cursor",128):null,pageSize=10;
      const [calendar,section]=await Promise.all([
        effectiveCalendarContext(yearId,termId,ref=>ref.get()),db.doc(root+"sections/"+sectionId).get()
      ]);
      if(!section.exists||section.data().schoolId!==ctx.schoolId||section.data().programId!==calendar.programId)
        deny("not-found","Choose a section in this academic period's program.");
      if(!validPlacementDate(date)||date<calendar.startDate||date>calendar.endDate||date>calendar.today)
        deny("invalid-argument","Choose a school date within the academic period, no later than today.");
      // Read the same canonical attendance day used by the adviser, never officer drafts.
      const attendanceScope={schoolId:ctx.schoolId,yearId,sectionId,date};
      let attendance={state:"unavailable",revision:null,people:new Set()};
      try{
        const saved=await db.doc(root+"attendance_days/"+key(yearId,sectionId,date)).get();
        attendance=savedAttendanceMembership(saved,attendanceScope);
      }catch{/* Candidate review remains available if attendance is unavailable. */}
      let query=db.collection(root+"student_registrations").where("yearId","==",yearId).where("termId","==",termId)
        .where("sectionId","==",sectionId).orderBy(FieldPath.documentId()).limit(pageSize+1);
      if(cursor)query=query.startAfter(cursor);
      const snap=await query.get(),page=snap.docs.slice(0,pageSize);
      let invalidRecords=0;
      const items=[];
      // One bounded person snapshot at a time; a page is diagnostic, not an official roster or denominator.
      for(const doc of page){
        const row=doc.data();
        if(row.schoolId!==ctx.schoolId||row.yearId!==yearId||row.termId!==termId||row.sectionId!==sectionId||
           row.programId!==calendar.programId||typeof row.personId!=="string"||!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(row.personId)){
          invalidRecords++;continue;
        }
        let state="review_required",reviewId=null,core=null,movement={state:"review_required",events:[],complete:false};
        try{
          const result=await db.runTransaction(async tx=>{
            await requireCurrentAdmin(tx);
            const read=ref=>tx.get(ref);
            const history=await readStudentHistory(row.personId,read);
            let review=null;
            try{review=await effectiveDateContext(row.personId,yearId,termId,read,history);}
            catch(error){if(!(error instanceof TenantAccessError)||error.code!=="failed-precondition")throw error;}
            const current=review?.records.find(item=>item.registrationId===doc.id);
            const eligibility=current?.sectionId===sectionId&&current.revision===row.revision&&review.startDate===calendar.startDate&&review.endDate===calendar.endDate?
              resolveEffectivePlacementOnDate(review,date,doc.id):{state:"review_required",reviewId:null};
            const registration=history.registrations.find(item=>item.registrationId===doc.id);
            const core=await readSchoolRegisterCore({personId:row.personId,date,sectionGrade:section.data().gradeLevel,registrationGrade:registration?.gradeLevel,read});
            const movement=registration?.revision===row.revision?registrationMovementReview(history,review,doc.id,date):{state:"review_required",events:[],complete:false};
            return {eligibility,core,movement};
          },{readOnly:true});
          ({state,reviewId}=result.eligibility);core=result.core;movement=result.movement;
        }catch(error){
          // Missing history or unavailable reads are explicit unknowns, never silently omitted.
          if(error instanceof TenantAccessError&&error.code==="permission-denied")throw error;
          if(!(error instanceof TenantAccessError))state="unavailable";
        }
        items.push({personId:row.personId,registrationId:doc.id,displayName:core?.displayName||"Student record requires review",
          studentNumber:core?.studentNumber||"",state,reviewId,movement,attendanceComparison:compareSavedAttendanceMembership(state,attendance,row.personId),registerPreparation:core?.registerPreparation||{state:"unavailable",issues:[],officialFormReady:false,basis:"current_canonical_profile"}});
      }
      return {schoolId:ctx.schoolId,yearId,termId,sectionId,date,items,invalidRecords,
        nextCursor:snap.size>pageSize?page.at(-1).id:null,asOf:Date.now(),basis:"canonical_registration_candidates",
        officialRosterVerified:false,attendanceDenominatorAvailable:false,
        attendanceComparison:{state:attendance.state,revision:attendance.revision,savedRowCount:attendance.state==="saved_instruction"?attendance.people.size:null,completeReconciliation:false}};
    }

    async function registrationRows(docs){
      const registrationDocs=docs.filter(doc=>doc.data().schoolId===ctx.schoolId);
      // A page may contain a historical registration without the student's active placement.
      // Resolve the complete bounded active registration set per person; failed/capped reads stay unknown.
      const ids=[...new Set(registrationDocs.map(doc=>doc.data().personId))],activeRows=[],unavailable=new Set();
      for(let i=0;i<ids.length;i+=10){
        await Promise.all(ids.slice(i,i+10).map(async personId=>{
          try{
            checkId(personId,"Person ID",128);
            const snap=await db.collection(root+"student_registrations").where("personId","==",personId).where("status","==","active").limit(51).get();
            if(snap.size>=51){unavailable.add(personId);return;}
            activeRows.push(...snap.docs.filter(doc=>doc.data().schoolId===ctx.schoolId&&doc.data().personId===personId).map(doc=>doc.data()));
          }catch{unavailable.add(personId);}
        }));
      }
      const readiness=await readAccountReadiness({db,schoolId:ctx.schoolId,school:school.data(),personIds:ids,registrations:activeRows,canonical:true});
      return registrationDocs.map(doc=>({
          registrationId:doc.id,personId:doc.data().personId,
          displayName:doc.data().displayName||"Student",
          studentNumber:doc.data().studentNumber||"",
          status:doc.data().status||"active",
          yearId:doc.data().yearId,programId:doc.data().programId,
          termId:doc.data().termId,sectionId:doc.data().sectionId,
          gradeLevel:doc.data().gradeLevel||null,
          courseCount:Number(doc.data().courseCount)||0,
          accountLinked:Boolean(doc.data().accountLinked),
          accountReadiness:unavailable.has(doc.data().personId)?"unavailable":readiness.get(doc.data().personId)||"unavailable",
          accountResponsibility:doc.data().accountResponsibility||"student",
          guardianEmail:doc.data().guardianEmail||"",
          source:doc.data().source||"onsite",
          endReasonType:doc.data().endReasonType||null,
          progressionType:doc.data().progressionType||null,
          progressedToRegistrationId:doc.data().progressedToRegistrationId||null,
          previousRegistrationId:doc.data().previousRegistrationId||null,
          revision:Number(doc.data().revision)||1
        }));
    }

    if(input.action==="list_registrations"){
      if(input.registrationId){
        const registrationId=checkId(input.registrationId,"Registration ID",128),personId=checkId(input.personId,"Person ID",128);
        const doc=await db.doc(root+"student_registrations/"+registrationId).get();
        if(!doc.exists||doc.data().schoolId!==ctx.schoolId||doc.data().personId!==personId)deny("not-found","The linked registration was not found in this school.");
        return {schoolId:ctx.schoolId,items:await registrationRows([doc]),nextCursor:null};
      }
      const pageSize=80,cursor=input.cursor?checkId(input.cursor,"Registration cursor",128):null;
      let query=db.collection(root+"student_registrations").orderBy(FieldPath.documentId()).limit(pageSize+1);
      if(cursor)query=query.startAfter(cursor);
      const snap=await query.get(),page=snap.docs.slice(0,pageSize);
      return {schoolId:ctx.schoolId,items:await registrationRows(page),nextCursor:snap.size>pageSize?page.at(-1).id:null};
    }

    if(input.action==="list_progression_cohort"){
      const yearId=checkId(input.yearId,"Academic year"),termId=checkId(input.termId,"Academic period"),sectionId=checkId(input.sectionId,"Section");
      const paginated=input.paginated===true,cursor=paginated&&input.cursor?checkId(input.cursor,"Cohort cursor",128):null;
      if(input.cursor&&!paginated)deny("invalid-argument","Use paginated cohort review with a cursor.");
      const base=db.collection(root+"student_registrations").where("yearId","==",yearId).where("termId","==",termId).where("sectionId","==",sectionId).where("status","==","active");
      if(!paginated){
        const snap=await base.limit(61).get();
        if(snap.size===61)deny("resource-exhausted","This cohort exceeds 60 active registrations. Refresh to use paginated progression.");
        assertReviewOwnership(snap,ctx.schoolId,{yearId,termId,sectionId,status:"active"});
        return {schoolId:ctx.schoolId,items:await registrationRows(snap.docs)};
      }
      const pageSize=30;
      let query=base.orderBy(FieldPath.documentId()).limit(pageSize+1);
      if(cursor)query=query.startAfter(cursor);
      const snap=await query.get();
      assertReviewOwnership(snap,ctx.schoolId,{yearId,termId,sectionId,status:"active"});
      const page=snap.docs.slice(0,pageSize);
      return {schoolId:ctx.schoolId,yearId,termId,sectionId,items:await registrationRows(page),
        paginated:true,nextCursor:snap.size>pageSize?page.at(-1).id:null};
    }

    if(input.action==="list_legacy_candidates"){
      const cursor=input.cursor?checkId(input.cursor,"Legacy scan cursor",128):null,pageSize=30;
      let query=db.collection(root+"enrollments").where("status","==","active").orderBy(FieldPath.documentId()).limit(pageSize+1);
      if(cursor)query=query.startAfter(cursor);
      const snap=await query.get(),page=snap.docs.slice(0,pageSize),peopleIds=[...new Set(page.filter(doc=>doc.data().schoolId===ctx.schoolId&&typeof doc.data().personId==="string").map(doc=>doc.data().personId))];
      let blockedCount=0;
      const candidates=await Promise.all(peopleIds.map(async personId=>{
        checkId(personId,"Person ID",128);
        const [person,registrations]=await Promise.all([db.doc(root+"people/"+personId).get(),db.collection(root+"student_registrations").where("personId","==",personId).limit(51).get()]);
        if(!person.exists||person.data().schoolId!==ctx.schoolId||person.data().kind!=="student")return null;
        if(registrations.size===51){blockedCount++;return null;}
        if(registrations.docs.some(doc=>doc.data().schoolId===ctx.schoolId&&(doc.data().status||"active")==="active"))return null;
        const all=await db.collection(root+"enrollments").where("personId","==",personId).limit(101).get();
        if(all.size===101){blockedCount++;return null;}
        const enrollments=all.docs.filter(doc=>doc.data().schoolId===ctx.schoolId&&doc.data().personId===personId&&doc.data().status==="active").map(doc=>({
          enrollmentId:doc.id,expectedRevision:Number(doc.data().revision)||1,offeringId:doc.data().offeringId||null,
          yearId:doc.data().yearId||null,termId:doc.data().termId||null,sectionId:doc.data().sectionId||null,
          subjectId:doc.data().subjectId||null,registrationId:doc.data().registrationId||null
        }));
        if(!enrollments.length)return null;
        const row=person.data();
        return {personId,displayName:row.displayName||"Student",studentNumber:row.studentNumber||"",personStatus:row.status||"active",
          courseCount:enrollments.length,sectionIds:[...new Set(enrollments.map(item=>item.sectionId).filter(Boolean))],
          yearIds:[...new Set(enrollments.map(item=>item.yearId).filter(Boolean))],termIds:[...new Set(enrollments.map(item=>item.termId).filter(Boolean))],
          hasRegistrationLinkedEnrollment:enrollments.some(item=>Boolean(item.registrationId)),manualReview:enrollments.length>80,enrollments};
      }));
      return {schoolId:ctx.schoolId,items:candidates.filter(Boolean),nextCursor:snap.size>pageSize?page.at(-1).id:null,blockedCount};
    }

    if(input.action==="end_orphan_enrollments"){
      const personId=checkId(input.personId,"Person ID",128),
        reason=text(input.reason,"Legacy enrollment reconciliation reason",500),
        expected=Array.isArray(input.enrollments)?input.enrollments.map(item=>({
          enrollmentId:checkId(item?.enrollmentId,"Enrollment ID",128),
          expectedRevision:Number(item?.expectedRevision)
        })):[];
      if(reason.length<12)deny("invalid-argument","Explain the enrollment reconciliation in at least 12 characters.");
      if(!expected.length||expected.length>80)
        deny("invalid-argument","Review between 1 and 80 active legacy enrollments before reconciling.");
      if(expected.some(item=>!Number.isSafeInteger(item.expectedRevision)||item.expectedRevision<1))
        deny("invalid-argument","Refresh the legacy enrollment review before saving.");
      if(new Set(expected.map(item=>item.enrollmentId)).size!==expected.length)
        deny("invalid-argument","Legacy enrollment review contains duplicate records.");
      const [currentEnrollments,currentRegistrations]=await Promise.all([
        db.collection(root+"enrollments").where("personId","==",personId).limit(101).get(),
        db.collection(root+"student_registrations").where("personId","==",personId).limit(51).get()
      ]);
      if(currentEnrollments.size===101||currentRegistrations.size===51)
        deny("resource-exhausted","This student has too much enrollment history for automatic legacy reconciliation.");
      if(currentRegistrations.docs.some(doc=>doc.data().schoolId===ctx.schoolId&&
        (doc.data().status||"active")==="active"))
        deny("failed-precondition",
          "This student now has an active official registration. Use the registration lifecycle instead of legacy cleanup.");
      const active=currentEnrollments.docs.filter(doc=>
        doc.data().schoolId===ctx.schoolId&&doc.data().status==="active");
      const activeIds=active.map(doc=>doc.id).sort(),
        expectedIds=expected.map(item=>item.enrollmentId).sort();
      if(activeIds.length!==expectedIds.length||activeIds.some((value,index)=>value!==expectedIds[index]))
        deny("failed-precondition","The student's active class enrollments changed. Refresh the reconciliation list before saving.");
      if(active.some(doc=>doc.data().registrationId))
        deny("failed-precondition",
          "An active class enrollment is linked to registration history. Review that registration before legacy cleanup.");
      const personRef=db.doc(root+"people/"+personId),
        refs=expected.map(item=>db.doc(root+"enrollments/"+item.enrollmentId)),
        auditRef=db.collection(root+"directory_audit").doc();
      await db.runTransaction(async tx=>{
        await requireCurrentAdmin(tx);
        const [person,registrationCheck,liveEnrollments,...records]=await Promise.all([
          tx.get(personRef),
          tx.get(db.collection(root+"student_registrations").where("personId","==",personId).limit(51)),
          tx.get(db.collection(root+"enrollments").where("personId","==",personId).limit(101)),
          ...refs.map(ref=>tx.get(ref))
        ]);
        if(!person.exists||person.data().schoolId!==ctx.schoolId||person.data().kind!=="student"||
           person.data().status!=="active")
          deny("failed-precondition","The student directory record must remain active during reconciliation.");
        if(registrationCheck.size===51)
          deny("resource-exhausted","This student has too much registration history for automatic reconciliation.");
        if(registrationCheck.docs.some(doc=>doc.data().schoolId===ctx.schoolId&&
          (doc.data().status||"active")==="active"))
          deny("failed-precondition",
            "An official registration was created after preview. Refresh before changing legacy enrollments.");
        if(liveEnrollments.size===101||JSON.stringify(liveEnrollments.docs.filter(doc=>doc.data().schoolId===ctx.schoolId&&doc.data().status==="active").map(doc=>doc.id).sort())!==JSON.stringify(expectedIds))
          deny("failed-precondition","Active legacy enrollments changed after preview. Refresh before reconciling.");
        const now=FieldValue.serverTimestamp();
        records.forEach((record,index)=>{
          const reviewed=expected[index];
          if(!record.exists||record.data().schoolId!==ctx.schoolId||
             record.data().personId!==personId||record.data().status!=="active")
            deny("failed-precondition","A reviewed legacy enrollment changed. Refresh before saving.");
          const currentRevision=Number(record.data().revision)||1;
          if(currentRevision!==reviewed.expectedRevision)
            deny("failed-precondition","A reviewed legacy enrollment changed. Refresh before saving.");
          if(record.data().registrationId)
            deny("failed-precondition",
              "A reviewed class enrollment is now linked to registration history. Refresh before saving.");
          tx.update(record.ref,{
            status:"ended",endedByUid:ctx.uid,endedAt:now,endReason:reason,
            endedByReconciliation:true,reconciliationType:"pre_canonical_orphan",
            revision:currentRevision+1
          });
        });
        tx.create(auditRef,{
          schoolId:ctx.schoolId,actorUid:ctx.uid,personId,
          action:"pre_canonical_student_enrollments_ended",reason,
          enrollmentIds:expected.map(item=>item.enrollmentId),
          enrollmentCount:expected.length,createdAt:now
        });
      });
      return {personId,status:"ended",courseCount:expected.length};
    }

    if(["end_registration","restore_registration"].includes(input.action)){
      const registrationId=checkId(input.registrationId,"Registration ID",128),
        expectedRevision=Number(input.expectedRevision);
      if(!Number.isSafeInteger(expectedRevision)||expectedRevision<1)
        deny("invalid-argument","Refresh this registration before changing its lifecycle.");
      const reason=text(input.reason,input.action==="end_registration"?"Registration end reason":"Registration restore reason",500);
      if(reason.length<12)deny("invalid-argument","Explain the registration change in at least 12 characters.");
      const endReasonType=input.action==="end_registration"?String(input.endReasonType||"").trim().toLowerCase():null;
      if(input.action==="end_registration"&&!REGISTRATION_END_TYPES.has(endReasonType))
        deny("invalid-argument","Choose whether this registration ended by withdrawal, transfer out, cancellation or another institutional reason.");
      const registrationRef=db.doc(root+"student_registrations/"+registrationId);
      const initial=await registrationRef.get();
      if(!initial.exists||initial.data().schoolId!==ctx.schoolId)
        deny("not-found","The student registration was not found.");
      const initialData=initial.data();
      const enrollmentSnap=await db.collection(root+"enrollments")
        .where("personId","==",initialData.personId).limit(251).get();
      if(enrollmentSnap.size===251)
        deny("resource-exhausted","This student has too many enrollment records for a single registration change.");
      const relevantEnrollmentRefs=enrollmentSnap.docs
        .filter(doc=>{
          const row=doc.data();
          return row.schoolId===ctx.schoolId&&row.personId===initialData.personId&&
            row.yearId===initialData.yearId&&row.termId===initialData.termId&&
            row.sectionId===initialData.sectionId;
        }).map(doc=>doc.ref);
      const slotRef=db.doc(root+"student_registration_slots/"+
        key(initialData.personId,initialData.yearId,initialData.termId));
      const personRef=db.doc(root+"people/"+checkId(initialData.personId,"Person ID",128));
      const restoring=input.action==="restore_registration";
      const otherRegistrations=restoring
        ?await db.collection(root+"student_registrations").where("personId","==",initialData.personId).limit(51).get()
        :null;
      if(otherRegistrations?.size===51)
        deny("resource-exhausted","This student has too many registration records for safe restoration.");
      if(restoring){
        const conflict=otherRegistrations.docs.find(doc=>{
          const row=doc.data();
          return doc.id!==registrationId&&row.schoolId===ctx.schoolId&&row.status==="active"&&
            row.yearId===initialData.yearId&&row.termId===initialData.termId;
        });
        if(conflict)deny("failed-precondition",
          "This student already has another active official placement for the same academic period.");
      }

      let changedCourses=0;
      await db.runTransaction(async tx=>{
        await requireCurrentAdmin(tx);
        const registration=await tx.get(registrationRef);
        if(!registration.exists||registration.data().schoolId!==ctx.schoolId)
          deny("not-found","The student registration was not found.");
        const data=registration.data(),currentRevision=Number(data.revision)||1;
        if(currentRevision!==expectedRevision)
          deny("failed-precondition","This registration changed after you opened it. Refresh and review the latest status.");
        if(restoring&&data.status!=="ended")
          deny("failed-precondition","Only an ended registration can be restored.");
        if(restoring&&data.progressionType)
          deny("failed-precondition","A progressed or graduated registration cannot be restored directly. Review the progression history and create a corrected official placement instead.");
        if(restoring&&data.endReasonType==="section_change")
          deny("failed-precondition","This registration was superseded by a section move. Review the active placement instead of restoring historical registration directly.");
        if(!restoring&&data.status!=="active")
          deny("failed-precondition","Only an active registration can be ended.");

        const [slot,person,...enrollments]=await Promise.all([
          tx.get(slotRef),tx.get(personRef),...relevantEnrollmentRefs.map(ref=>tx.get(ref))
        ]);
        if(restoring){
          if(!person.exists||person.data().schoolId!==ctx.schoolId||
             person.data().kind!=="student"||person.data().status!=="active")
            deny("failed-precondition","The student directory record must be active before restoring registration.");
          if(slot.exists&&slot.data().status==="active"&&slot.data().registrationId!==registrationId)
            deny("failed-precondition","Another official registration currently owns this academic-period placement.");

          const restorable=enrollments.filter(doc=>doc.exists&&doc.data().status==="ended"&&
            doc.data().endedByRegistrationId===registrationId);
          if(!restorable.length)
            deny("failed-precondition","No subject enrollments from this registration are available to restore.");
          const offerings=await Promise.all(restorable.map(doc=>
            tx.get(db.doc(root+"course_offerings/"+checkId(doc.data().offeringId,"Course offering ID",330)))));
          if(offerings.some(doc=>!doc.exists||doc.data().schoolId!==ctx.schoolId||doc.data().status!=="active"))
            deny("failed-precondition","One or more course offerings are no longer active. Create a new placement instead of restoring this registration.");
          await Promise.all([...new Set(restorable.map(doc=>doc.data().offeringId))].map(offeringId=>assertOfferingGradeWritable({db,tx,schoolId:ctx.schoolId,offeringId})));
          const now=FieldValue.serverTimestamp();
          for(const doc of restorable){
            tx.update(doc.ref,{status:"active",restoredByUid:ctx.uid,restoredAt:now,
              restoreReason:reason,revision:(doc.data().revision||1)+1});
          }
          changedCourses=restorable.length;
          tx.update(registrationRef,{status:"active",restoredByUid:ctx.uid,restoredAt:now,
            restoreReason:reason,updatedByUid:ctx.uid,updatedAt:now,
            revision:currentRevision+1});
          const slotData={schoolId:ctx.schoolId,personId:data.personId,yearId:data.yearId,
            programId:data.programId,termId:data.termId,sectionId:data.sectionId,
            registrationId,status:"active",updatedByUid:ctx.uid,updatedAt:now};
          if(slot.exists)tx.set(slotRef,{...slotData,revision:(slot.data().revision||1)+1},{merge:true});
          else tx.create(slotRef,{...slotData,revision:1,createdByUid:ctx.uid,createdAt:now});
        }else{
          const offeringDocs=await Promise.all(enrollments.map(doc=>doc.exists&&doc.data().offeringId
            ?tx.get(db.doc(root+"course_offerings/"+checkId(doc.data().offeringId,"Course offering ID",330)))
            :Promise.resolve(null)));
          const active=enrollments.filter((doc,index)=>{
            if(!doc.exists||doc.data().status!=="active")return false;
            const row=doc.data();
            const offering=offeringDocs[index];
            return registrationOwnsEnrollment(registrationId,row,
              offering?.exists&&offering.data().schoolId===ctx.schoolId?offering.data():null);
          });
          await Promise.all([...new Set(active.map(doc=>doc.data().offeringId))].map(offeringId=>assertOfferingGradeWritable({db,tx,schoolId:ctx.schoolId,offeringId})));
          const now=FieldValue.serverTimestamp();
          for(const doc of active){
            tx.update(doc.ref,{status:"ended",endedByUid:ctx.uid,endedAt:now,endReason:reason,
              endReasonType,endedByRegistrationId:registrationId,revision:(doc.data().revision||1)+1});
          }
          changedCourses=active.length;
          tx.update(registrationRef,{status:"ended",endedByUid:ctx.uid,endedAt:now,
            endReason:reason,endReasonType,updatedByUid:ctx.uid,updatedAt:now,
            revision:currentRevision+1});
          const slotData={schoolId:ctx.schoolId,personId:data.personId,yearId:data.yearId,
            programId:data.programId,termId:data.termId,sectionId:data.sectionId,
            registrationId,status:"ended",updatedByUid:ctx.uid,updatedAt:now};
          if(!slot.exists)tx.create(slotRef,{...slotData,revision:1,createdByUid:ctx.uid,createdAt:now});
          else if(slot.data().registrationId===registrationId||slot.data().status!=="active")
            tx.set(slotRef,{...slotData,revision:(slot.data().revision||1)+1},{merge:true});
        }
        const auditRef=db.collection(root+"directory_audit").doc();
        tx.create(auditRef,{schoolId:ctx.schoolId,actorUid:ctx.uid,personId:data.personId,
          registrationId,action:restoring?"student_registration_restored":"student_registration_ended",
          yearId:data.yearId,programId:data.programId,termId:data.termId,sectionId:data.sectionId,
          courseCount:changedCourses,reason,...(!restoring?{endReasonType}:{}),createdAt:FieldValue.serverTimestamp()});
      });
      return {registrationId,status:restoring?"active":"ended",courseCount:changedCourses,
        revision:expectedRevision+1,...(!restoring?{endReasonType}:{})};
    }

    if(["change_registration_section","review_section_return","apply_section_return","review_section_move","apply_reviewed_section_move"].includes(input.action)){
      const applyReturn=input.action==="apply_section_return",reviewReturn=input.action==="review_section_return"||applyReturn;
      const applyMove=input.action==="apply_reviewed_section_move",reviewMove=input.action==="review_section_move"||applyMove;
      if(reviewMove&&ctx.platformOverride)deny("permission-denied","Actual school Registrar or School Administrator membership is required for reviewed movement.");
      if(applyMove&&(typeof input.moveToken!=="string"||!/^[a-f0-9]{64}$/.test(input.moveToken)))deny("invalid-argument","Review this exact move before applying.");
      if(reviewReturn&&ctx.platformOverride)deny("permission-denied","Actual school Registrar or School Administrator membership is required for section return.");
      if(applyReturn&&(typeof input.returnToken!=="string"||!/^[a-f0-9]{64}$/.test(input.returnToken)))deny("invalid-argument","Review the exact section return before applying.");
      const registrationId=checkId(input.registrationId,"Registration ID",128),
        sectionId=checkId(input.sectionId,"Section"),
        expectedRevision=Number(input.expectedRevision),
        reason=text(input.reason,"Section change reason",500);
      const reviewedTargetIds=input.targetOfferingIds===undefined?null:(Array.isArray(input.targetOfferingIds)?input.targetOfferingIds.map(id=>checkId(id,"Course offering ID",330)):[]);
      if((reviewMove&&!reviewedTargetIds)||(reviewedTargetIds&&(!reviewedTargetIds.length||reviewedTargetIds.length>60||new Set(reviewedTargetIds).size!==reviewedTargetIds.length)))
        deny("invalid-argument","Review the exact destination class list before moving.");
      if(!Number.isSafeInteger(expectedRevision)||expectedRevision<1)
        deny("invalid-argument","Refresh this registration before changing its section.");
      if(reason.length<12)
        deny("invalid-argument","Explain the section change in at least 12 characters.");

      const registrationRef=db.doc(root+"student_registrations/"+registrationId);
      const initial=await registrationRef.get();
      if(!initial.exists||initial.data().schoolId!==ctx.schoolId)
        deny("not-found","The student registration was not found.");
      const current=initial.data();
      if(current.status!=="active")
        deny("failed-precondition","Only an active registration can change section.");
      if(sectionId===current.sectionId)
        deny("invalid-argument","Choose a different section.");

      const personId=checkId(current.personId,"Person ID",128),
        yearId=checkId(current.yearId,"Academic year"),
        programId=checkId(current.programId,"Program"),
        termId=checkId(current.termId,"Academic period"),
        newRegistrationId=key(personId,yearId,termId,sectionId),
        newRegistrationRef=db.doc(root+"student_registrations/"+newRegistrationId),
        slotRef=db.doc(root+"student_registration_slots/"+key(personId,yearId,termId)),
        personRef=db.doc(root+"people/"+personId),
        sectionRef=db.doc(root+"sections/"+sectionId),
        yearRef=db.doc(root+"academic_years/"+yearId),
        programRef=db.doc(root+"academic_programs/"+programId),
        termRef=db.doc(root+"terms/"+termId),
        applicationRef=current.applicationId?
          db.doc(root+"enrollment_applications/"+checkId(current.applicationId,"Application ID",128)):null;

      const auditRef=db.collection(root+"directory_audit").doc();

      let result;
      await db.runTransaction(async tx=>{
        await requireCurrentAdmin(tx);
        const [registration,newRegistration,slot,person,targetSection,currentYear,currentProgram,currentTerm,liveSchool,registrations,enrollmentSnap,offeringSnap]=await Promise.all([
          tx.get(registrationRef),tx.get(newRegistrationRef),tx.get(slotRef),tx.get(personRef),
          tx.get(sectionRef),tx.get(yearRef),tx.get(programRef),tx.get(termRef),tx.get(schoolRef),
          tx.get(db.collection(root+"student_registrations").where("personId","==",personId).limit(101)),
          tx.get(db.collection(root+"enrollments").where("personId","==",personId).limit(251)),
          tx.get(db.collection(root+"course_offerings").where("sectionId","==",sectionId).limit(1001))
        ]);
        if(!liveSchool.exists||!["draft","pilot","active"].includes(liveSchool.data().state)||!standardSchool(liveSchool.data()))
          deny("failed-precondition","The canonical enrollment mode changed. Refresh the school.");
        if(registrations.size===101||enrollmentSnap.size===251||offeringSnap.size===1001)
          deny("resource-exhausted","This placement exceeds the bounded safe section-change review.");
        if(!registration.exists||registration.data().schoolId!==ctx.schoolId)
          deny("not-found","The student registration was not found.");
        const data=registration.data(),actualRevision=Number(data.revision)||1;
        if(data.status!=="active")
          deny("failed-precondition","This registration is no longer active. Refresh the enrollment list.");
        if(actualRevision!==expectedRevision)
          deny("failed-precondition","This registration changed after you opened it. Refresh and review the latest placement.");
        if(data.personId!==personId||data.yearId!==yearId||data.programId!==programId||
           data.termId!==termId||data.sectionId!==current.sectionId)
          deny("failed-precondition","The registration placement changed. Refresh before trying again.");
        assertReviewOwnership(registrations,ctx.schoolId,{personId});
        assertReviewOwnership(enrollmentSnap,ctx.schoolId,{personId});
        assertReviewOwnership(offeringSnap,ctx.schoolId,{sectionId});
        if(newRegistration.exists&&!reviewReturn)
          deny("failed-precondition",newRegistration.data().status==="ended"
            ?"The target section already has ended registration history for this student. Review that history instead of silently reopening it."
            :"The target section already has a registration for this student.");
        if(registrations.docs.some(doc=>doc.id!==registrationId&&doc.data().schoolId===ctx.schoolId&&doc.data().status==="active"&&doc.data().yearId===yearId&&doc.data().termId===termId))
          deny("failed-precondition","Another active official registration exists for this academic period.");
        if(slot.exists&&(slot.data().schoolId!==ctx.schoolId||slot.data().personId!==personId||slot.data().yearId!==yearId||slot.data().termId!==termId||slot.data().programId!==programId||slot.data().sectionId!==data.sectionId||slot.data().status!=="active"||slot.data().registrationId!==registrationId))
          deny("failed-precondition","The official registration slot has changed or is inconsistent. Review placement first.");
        if(!person.exists||person.data().schoolId!==ctx.schoolId||
           person.data().kind!=="student"||person.data().status!=="active")
          deny("failed-precondition","The student directory record must be active before changing placement.");
        for(const [record,label] of [[targetSection,"section"],[currentYear,"academic year"],[currentProgram,"program"],[currentTerm,"academic period"]]){
          if(!record.exists||record.data().schoolId!==ctx.schoolId||record.data().status!=="active")
            deny("failed-precondition","The "+label+" changed while this placement was open. Refresh and retry.");
        }
        if(targetSection.data().programId!==programId||
           currentTerm.data().yearId!==yearId||currentTerm.data().programId!==programId)
          deny("failed-precondition","The target section no longer matches this academic period.");
        const sourceGrade=String(data.gradeLevel||"").trim().toLowerCase(),destinationGrade=String(targetSection.data().gradeLevel||"").trim().toLowerCase();
        if(!sourceGrade||!destinationGrade||sourceGrade!==destinationGrade)
          deny("failed-precondition","Choose a section in the same verified grade level.");
        if((data.applicationId||null)!==(current.applicationId||null))
          deny("failed-precondition","The enrollment application link changed. Refresh before moving.");
        const application=applicationRef?await tx.get(applicationRef):null;
        if(application&&(!application.exists||application.data().schoolId!==ctx.schoolId||
           application.data().personId!==personId||application.data().registrationId!==registrationId))
          deny("failed-precondition","The enrollment application link changed. Refresh before moving the student.");

        if(reviewReturn){
          if(!["active","pilot"].includes(liveSchool.data().state))deny("failed-precondition","Section return requires an active school.");
          if(!newRegistration.exists||newRegistration.data().status!=="ended"){
            if(applyReturn)deny("failed-precondition","Previous registration is no longer eligible.");
            result={schoolId:ctx.schoolId,personId,registrationId,sectionId,state:"review_required",canApply:false,blockers:["No ended official registration is available for this destination."]};return;
          }
          const targets=offeringSnap.docs.filter(doc=>{const row=doc.data();return row.status==="active"&&row.yearId===yearId&&row.termId===termId&&row.programId===programId&&row.rosterMode!=="selective";});
          if(!targets.length||targets.length>60||targets.some(doc=>!doc.data().subjectId)||!reviewedTargetIds||reviewedTargetIds.length!==targets.length||reviewedTargetIds.some(id=>!targets.some(doc=>doc.id===id)))
            deny("failed-precondition","Review the exact current destination classes.");
          const auditSnap=await tx.get(db.collection(root+"directory_audit").where("personId","==",personId).limit(501));
          if(auditSnap.size>=501)deny("resource-exhausted","Previous move audit history exceeds the bounded review.");
          assertReviewOwnership(auditSnap,ctx.schoolId,{personId});
          const blockers=sectionReturnEvidence({schoolId:ctx.schoolId,personId,yearId,termId,programId,sectionId,sourceSectionId:data.sectionId,registrationId,targetRegistrationId:newRegistrationId,source:data,prior:newRegistration.data(),audits:auditSnap.docs.map(doc=>doc.data()),targets,enrollments:enrollmentSnap.docs});
          if(!slot.exists)blockers.push("The current official registration slot is missing.");
          const currentOwned=enrollmentSnap.docs.filter(doc=>doc.data().status==="active"&&doc.data().registrationId===registrationId);
          if(!Number.isSafeInteger(data.courseCount)||data.courseCount<1||data.courseCount>60||currentOwned.length!==data.courseCount||currentOwned.some(doc=>{const row=doc.data();return row.yearId!==yearId||row.termId!==termId||row.programId!==programId||row.sectionId!==data.sectionId||!row.offeringId;}))blockers.push("Current official class coverage requires reconciliation.");
          const sourceSnap=await tx.get(db.collection(root+"course_offerings").where("sectionId","==",data.sectionId).limit(1001));
          if(sourceSnap.size>=1001)deny("resource-exhausted","Source class catalog exceeds the bounded review.");
          assertReviewOwnership(sourceSnap,ctx.schoolId,{sectionId:data.sectionId});
          const sourceTargets=sourceSnap.docs.filter(doc=>{const row=doc.data();return row.status==="active"&&row.yearId===yearId&&row.termId===termId&&row.programId===programId&&row.rosterMode!=="selective";});
          const sourceById=new Map(sourceTargets.map(doc=>[doc.id,doc.data()]));
          if(sourceTargets.length!==currentOwned.length||currentOwned.some(doc=>{const row=doc.data(),course=sourceById.get(row.offeringId);return !course||!course.subjectId||row.subjectId!==course.subjectId||doc.id!==key(personId,row.offeringId)||!Number.isSafeInteger(row.revision)||row.revision<1;})||
             new Set(currentOwned.map(doc=>doc.data().offeringId)).size!==currentOwned.length)
            blockers.push("The current source automatic roster is not an exact canonical match.");
          // Check every active same-period relationship, including unlinked legacy rows;
          // unrelated selective classes are kept intact only if independently owned.
          const activePeriod=enrollmentSnap.docs.filter(doc=>{const row=doc.data();return row.status==="active"&&row.yearId===yearId&&row.termId===termId;});
          const activeCourses=await Promise.all([...new Set(activePeriod.map(doc=>checkId(doc.data().offeringId,"Course offering ID",330)))].map(id=>tx.get(db.doc(root+"course_offerings/"+id))));
          const activeById=new Map(activeCourses.map(doc=>[doc.id,doc.exists?doc.data():null]));
          if(activePeriod.some(doc=>{const row=doc.data(),course=activeById.get(row.offeringId);
             return !course||course.schoolId!==ctx.schoolId||course.yearId!==yearId||course.termId!==termId||course.programId!==programId||course.sectionId!==row.sectionId||
              (course.rosterMode==="selective"?Boolean(row.registrationId):!currentOwned.some(owned=>owned.id===doc.id));}))
            blockers.push("Unexpected active class relationships require reconciliation.");
          const ids=[...new Set([...targets.map(doc=>doc.id),...currentOwned.map(doc=>checkId(doc.data().offeringId,"Course offering ID",330))])];
          if(ids.length>120)deny("resource-exhausted","Return grade evidence exceeds the bounded review.");
          // Both the review and application must respect the same class-wide grade lock.
          await Promise.all(ids.map(offeringId=>assertOfferingGradeWritable({db,tx,schoolId:ctx.schoolId,offeringId})));
          const {blockers:academicBlockers,linkedUid}=await movementAcademicBlockers(tx,personId,person,ids);
          blockers.push(...academicBlockers);
          const history=await readStudentHistory(personId,ref=>tx.get(ref));
          const periodRows=history.registrations.filter(row=>row.yearId===yearId&&row.termId===termId);
          const states=new Map(history.placementReview.registrations.map(row=>[row.registrationId,row]));
          if(!history.complete||!periodRows.length||periodRows.length>20||
             periodRows.some(row=>states.get(row.registrationId)?.state!=="audit_consistent")||
             periodRows.reduce((n,row)=>n+(states.get(row.registrationId)?.intervals.length||0),0)>=40)
            blockers.push("Official enrollment interval history requires reconciliation before return.");
          const prior=newRegistration.data(),previousMoves=auditSnap.docs.filter(doc=>{const row=doc.data();return row.action==="student_registration_section_changed"&&row.previousRegistrationId===newRegistrationId&&row.registrationId===registrationId&&row.sourceEndedRevision===prior.revision&&row.targetRegistrationRevision===data.revision;});
          if(previousMoves.length!==1)blockers.push("Previous move audit is ambiguous.");
          const stableDocs=docs=>docs.map(doc=>[doc.id,doc.data()]).sort((a,b)=>a[0].localeCompare(b[0]));
          const returnToken=blockers.length?null:key("section_return_v1",ctx.schoolId,personId,registrationId,newRegistrationId,
            data,prior,slot.data(),application?.data()||null,linkedUid,stableDocs(currentOwned),stableDocs(targets),stableDocs(sourceTargets),
            stableDocs(enrollmentSnap.docs),stableDocs(auditSnap.docs));
          if(!applyReturn){
            result={schoolId:ctx.schoolId,personId,registrationId,sectionId,targetRegistrationId:newRegistrationId,state:blockers.length?"review_required":"basis_verified",canApply:!blockers.length,returnToken,blockers:[...new Set(blockers)]};return;
          }
          if(blockers.length||!returnToken||input.returnToken!==returnToken)
            deny("failed-precondition","Section return evidence changed or requires reconciliation. Review again before applying.");
          const now=FieldValue.serverTimestamp(),sourceRevision=data.revision+1,targetRevision=prior.revision+1;
          if(!Number.isSafeInteger(sourceRevision)||!Number.isSafeInteger(targetRevision))deny("failed-precondition","Registration revisions require reconciliation.");
          for(const doc of currentOwned){
            const revision=doc.data().revision+1;
            tx.update(doc.ref,{status:"ended",endedAt:now,endedByUid:ctx.uid,endReason:reason,endReasonType:"section_change",
              endedByRegistrationId:registrationId,replacedByRegistrationId:newRegistrationId,sectionMoveEndedRevision:revision,revision});
          }
          const restored=enrollmentSnap.docs.filter(doc=>doc.data().registrationId===newRegistrationId);
          for(const doc of restored)tx.update(doc.ref,{status:"active",restoredAt:now,restoredByUid:ctx.uid,restoreReason:reason,
            endReasonType:null,replacedByRegistrationId:null,sectionMoveEndedRevision:null,revision:doc.data().revision+1});
          tx.update(registrationRef,{status:"ended",endedAt:now,endedByUid:ctx.uid,endReason:reason,endReasonType:"section_change",
            replacedByRegistrationId:newRegistrationId,sectionMoveEndedRevision:sourceRevision,updatedAt:now,updatedByUid:ctx.uid,revision:sourceRevision});
          tx.update(newRegistrationRef,{status:"active",restoredAt:now,restoredByUid:ctx.uid,restoreReason:reason,
            lastSectionReturnFromRegistrationId:registrationId,endReasonType:null,replacedByRegistrationId:null,sectionMoveEndedRevision:null,
            updatedAt:now,updatedByUid:ctx.uid,revision:targetRevision});
          tx.update(slotRef,{sectionId,registrationId:newRegistrationId,updatedAt:now,updatedByUid:ctx.uid,revision:(Number(slot.data().revision)||1)+1});
          if(application)tx.update(applicationRef,{registrationId:newRegistrationId,previousRegistrationId:registrationId,officialProgramId:programId,
            officialTermId:termId,officialSectionId:sectionId,placementChangedAt:now,placementChangedByUid:ctx.uid,updatedAt:now,revision:(Number(application.data().revision)||1)+1});
          tx.create(auditRef,{schoolId:ctx.schoolId,actorUid:ctx.uid,personId,registrationId:newRegistrationId,previousRegistrationId:registrationId,
            action:"student_registration_section_changed",yearId,programId,termId,fromSectionId:data.sectionId,toSectionId:sectionId,
            sourceEndedRevision:sourceRevision,targetRegistrationRevision:targetRevision,returnedToPreviousSection:true,reversesAuditId:previousMoves[0].id,
            endedCourses:currentOwned.length,restoredCourses:restored.length,courseCount:restored.length,reason,createdAt:now});
          result={schoolId:ctx.schoolId,personId,registrationId:newRegistrationId,previousRegistrationId:registrationId,sectionId,returnedToPreviousSection:true,
            courseCount:restored.length,endedCourses:currentOwned.length,restoredCourses:restored.length,revision:targetRevision};return;
        }
        const candidateIds=[...new Set(enrollmentSnap.docs.filter(doc=>doc.data().status==="active"&&doc.data().yearId===yearId&&doc.data().termId===termId).map(doc=>checkId(doc.data().offeringId,"Course offering ID",330)))];
        const sourceOfferings=(await Promise.all(candidateIds.map(id=>tx.get(db.doc(root+"course_offerings/"+id))))).filter(doc=>doc.exists);
        const {oldEnrollments,targets:targetOfferings}=planCanonicalSectionChange({schoolId:ctx.schoolId,personId,registrationId,sourceSectionId:data.sectionId,sectionId,yearId,termId,programId,
          enrollments:enrollmentSnap.docs,sourceOfferings,targetOfferings:offeringSnap.docs,reviewedTargetIds});
        const liveTargetOfferings=targetOfferings;
        const targetEnrollments=await Promise.all(targetOfferings.map(doc=>tx.get(db.doc(root+"enrollments/"+key(personId,doc.id)))));
        for(let i=0;i<targetEnrollments.length;i++){
          const doc=targetEnrollments[i],course=targetOfferings[i];
          if(!doc.exists)continue;
          const row=doc.data();
          if(row.status!=="active"||row.schoolId!==ctx.schoolId||row.personId!==personId||row.offeringId!==course.id||
             row.registrationId||row.yearId!==yearId||row.termId!==termId||row.sectionId!==sectionId||
             row.programId!==programId||row.subjectId!==course.data().subjectId)
            deny("failed-precondition","A destination enrollment has incompatible ownership or history. Review before moving.");
        }

        await Promise.all([...new Set([...oldEnrollments.filter(doc=>doc.exists&&doc.data().status==="active").map(doc=>doc.data().offeringId),...targetOfferings.map(doc=>doc.id)])].map(offeringId=>assertOfferingGradeWritable({db,tx,schoolId:ctx.schoolId,offeringId})));
        if(reviewMove){
          if(!["active","pilot"].includes(liveSchool.data().state))deny("failed-precondition","Reviewed movement requires an active school.");
          if(!slot.exists||!Number.isSafeInteger(data.revision)||data.revision<1||!Number.isSafeInteger(data.courseCount)||data.courseCount<1||data.courseCount!==oldEnrollments.length||
            oldEnrollments.some(doc=>{const row=doc.data();return row.registrationId!==registrationId||doc.id!==key(personId,row.offeringId)||!Number.isSafeInteger(row.revision)||row.revision<1;}))
            deny("failed-precondition","Current official roster or placement slot requires reconciliation.");
          // Initial batch path only creates fresh destination relationships. Adoption
          // and returns remain explicit individual workflows.
          if(targetEnrollments.some(doc=>doc.exists))deny("failed-precondition","Existing destination enrollment requires individual review.");
          const ids=[...new Set([...oldEnrollments.map(doc=>doc.data().offeringId),...targetOfferings.map(doc=>doc.id)])];
          if(ids.length>120)deny("resource-exhausted","Affected classes exceed the safe movement review.");
          const {blockers,linkedUid}=await movementAcademicBlockers(tx,personId,person,ids);
          const history=await readStudentHistory(personId,ref=>tx.get(ref));
          const periodRows=history.registrations.filter(row=>row.yearId===yearId&&row.termId===termId);
          const states=new Map(history.placementReview.registrations.map(row=>[row.registrationId,row]));
          if(!history.complete||!periodRows.some(row=>row.registrationId===registrationId)||periodRows.some(row=>states.get(row.registrationId)?.state!=="audit_consistent"))blockers.push("Recorded placement history requires individual reconciliation.");
          const stable=docs=>docs.map(doc=>[doc.id,doc.data()]).sort((a,b)=>a[0].localeCompare(b[0]));
          const moveToken=blockers.length?null:key("reviewed_section_move_v1",ctx.schoolId,personId,registrationId,newRegistrationId,reason,data,slot.data(),application?.data()||null,linkedUid,
            stable(enrollmentSnap.docs),stable(registrations.docs),stable(sourceOfferings),stable(targetOfferings),history.events);
          if(!applyMove){result={schoolId:ctx.schoolId,personId,registrationId,sourceSectionId:data.sectionId,sectionId,yearId,termId,programId,targetRegistrationId:newRegistrationId,canApply:!blockers.length,moveToken,blockers,courseCount:targetOfferings.length};return;}
          if(blockers.length||!moveToken||moveToken!==input.moveToken)deny("failed-precondition","Reviewed movement changed or requires individual reconciliation. Review again.");
        }

        const now=FieldValue.serverTimestamp();
        let endedCourses=0,createdCourses=0,adoptedCourses=0;
        for(const doc of oldEnrollments){
          if(!doc.exists||doc.data().status!=="active")continue;
          if(doc.data().registrationId&&doc.data().registrationId!==registrationId)
            deny("failed-precondition","An active class in the current section belongs to another registration. Review the student's enrollment history.");
          tx.update(doc.ref,{status:"ended",endedByUid:ctx.uid,endedAt:now,endReason:reason,
            endedByRegistrationId:registrationId,replacedByRegistrationId:newRegistrationId,endReasonType:"section_change",
            sectionMoveEndedRevision:(Number(doc.data().revision)||1)+1,revision:(Number(doc.data().revision)||1)+1});
          endedCourses++;
        }

        targetEnrollments.forEach((doc,index)=>{
          const offering=liveTargetOfferings[index],row=offering.data();
          if(doc.exists){
            const prior=doc.data();
            if(prior.schoolId!==ctx.schoolId||prior.personId!==personId||
               prior.offeringId!==offering.id)
              deny("failed-precondition","A target class enrollment key collision requires review.");
            if(prior.registrationId&&prior.registrationId!==newRegistrationId)
              deny("failed-precondition","A target class is already owned by another registration.");
            tx.update(doc.ref,{registrationId:newRegistrationId,programId:row.programId,
              yearId:row.yearId,termId:row.termId,sectionId:row.sectionId,subjectId:row.subjectId,
              placementAdoptedByUid:ctx.uid,placementAdoptedAt:now,
              revision:(Number(prior.revision)||1)+1});
            adoptedCourses++;
          }else{
            tx.create(doc.ref,{schoolId:ctx.schoolId,personId,offeringId:offering.id,
              registrationId:newRegistrationId,programId:row.programId,yearId:row.yearId,
              termId:row.termId,sectionId:row.sectionId,subjectId:row.subjectId,
              status:"active",revision:1,createdByUid:ctx.uid,createdAt:now});
            createdCourses++;
          }
        });

        tx.update(registrationRef,{status:"ended",endedByUid:ctx.uid,endedAt:now,
          endReason:reason,endReasonType:"section_change",replacedByRegistrationId:newRegistrationId,
          sectionMoveEndedRevision:actualRevision+1,updatedByUid:ctx.uid,updatedAt:now,revision:actualRevision+1});

        const targetGradeValue=String(targetSection.data().gradeLevel||data.gradeLevel||"").trim().toLowerCase();
        const newRegistrationData={
          schoolId:ctx.schoolId,personId,displayName:data.displayName||person.data().displayName||"Student",
          studentNumber:data.studentNumber||person.data().studentNumber||null,birthDate:data.birthDate||person.data().birthDate||null,
          guardianName:data.guardianName||person.data().primaryGuardianName||null,
          guardianRelationship:data.guardianRelationship||person.data().primaryGuardianRelationship||null,
          guardianEmail:data.guardianEmail||person.data().primaryGuardianEmail||null,
          guardianMobile:data.guardianMobile||person.data().primaryGuardianMobile||null,
          studentEmailType:data.studentEmailType||person.data().studentEmailType||null,
          studentEmailRequired:data.studentEmailRequired===true,
          accountResponsibility:data.accountResponsibility||person.data().accountResponsibility||"student",
          yearId,programId,termId,sectionId,gradeLevel:targetGradeValue,status:"active",
          courseCount:targetOfferings.length,accountLinked:Boolean(data.accountLinked||person.data().authUid),
          source:data.source||"onsite",applicationId:data.applicationId||null,
          previousRegistrationId:registrationId,placementChangeReason:reason,
          revision:1,createdByUid:ctx.uid,createdAt:now,updatedByUid:ctx.uid,updatedAt:now
        };
        tx.create(newRegistrationRef,newRegistrationData);
        const placementData={schoolId:ctx.schoolId,personId,yearId,programId,termId,sectionId,
          registrationId:newRegistrationId,status:"active",updatedByUid:ctx.uid,updatedAt:now};
        if(slot.exists)
          tx.set(slotRef,{...placementData,revision:(Number(slot.data().revision)||1)+1},{merge:true});
        else
          tx.create(slotRef,{...placementData,revision:1,createdByUid:ctx.uid,createdAt:now});
        if(application){
          tx.update(applicationRef,{registrationId:newRegistrationId,
            previousRegistrationId:registrationId,officialProgramId:programId,
            officialTermId:termId,officialSectionId:sectionId,
            placementChangedByUid:ctx.uid,placementChangedAt:now,updatedAt:now,
            revision:(Number(application.data().revision)||1)+1});
        }

        tx.create(auditRef,{schoolId:ctx.schoolId,actorUid:ctx.uid,personId,
          registrationId:newRegistrationId,previousRegistrationId:registrationId,
          action:"student_registration_section_changed",yearId,programId,termId,
          fromSectionId:data.sectionId,toSectionId:sectionId,endedCourses,
          sourceEndedRevision:actualRevision+1,targetRegistrationRevision:1,
          courseCount:targetOfferings.length,createdCourses,adoptedCourses,reason,createdAt:now});
        result={schoolId:ctx.schoolId,personId,yearId,termId,programId,sourceSectionId:data.sectionId,registrationId:newRegistrationId,previousRegistrationId:registrationId,
          sectionId,courseCount:targetOfferings.length,endedCourses,createdCourses,adoptedCourses,revision:1};
      });
      return result;
    }

    if(input.action==="preview_progression"){
      const review=await reviewProgression(input);
      return {
        registrationId:review.registrationId,progressionType:review.progressionType,
        canApply:review.canApply,blockers:review.blockers,evidenceToken:review.evidenceToken,completion:review.completion.map(({gradeDigest,...row})=>row),
        target:review.target,admissionApplication:review.admissionApplication,source:{
          yearId:review.source.yearId,programId:review.source.programId,termId:review.source.termId,
          sectionId:review.source.sectionId,gradeLevel:review.source.gradeLevel||null,
          courseCount:review.sourceEnrollments.length
        }
      };
    }

    if(input.action==="progress_registration"){
      const reason=text(input.reason,"Progression reason",500);
      if(reason.length<12)deny("invalid-argument","Explain the promotion, retention or graduation decision in at least 12 characters.");
      let result;
      await db.runTransaction(async tx=>{
        await requireCurrentAdmin(tx);
        const review=await reviewProgression(input,tx);
        if(!review.canApply)
          deny("failed-precondition",review.blockers[0]?.message||"This student is not ready for progression.");
        if(!review.evidenceToken||input.expectedEvidenceToken!==review.evidenceToken)
          deny("failed-precondition","Released grade evidence or placement changed. Run progression preview again.");
        if((input.expectedAdmissionApplicationId||null)!==(review.admissionApplication?.applicationId||null)||
          (input.expectedAdmissionRevision||null)!==(review.admissionApplication?.revision||null))
          deny("failed-precondition","Returning admission changed. Run progression preview again.");
        const {source,registrationRef,registrationId,personId,personRef,person,progressionType}=review;
        const sourceSlotRef=db.doc(root+"student_registration_slots/"+key(personId,source.yearId,source.termId)),
          sourceSlot=await tx.get(sourceSlotRef),now=FieldValue.serverTimestamp(),
          targetRegistrationId=review.target?.registrationId||null;
        await Promise.all([...new Set(review.targetOfferings.map(doc=>doc.id))].map(offeringId=>assertOfferingGradeWritable({db,tx,schoolId:ctx.schoolId,offeringId})));
        for(const enrollment of review.sourceEnrollments)
          tx.update(enrollment.ref,{status:"ended",endedByUid:ctx.uid,endedAt:now,
            endReason:reason,endReasonType:"progression",progressionType,
            endedByRegistrationId:registrationId,
            ...(targetRegistrationId?{replacedByRegistrationId:targetRegistrationId}:{}),
            revision:(Number(enrollment.data().revision)||1)+1});
        tx.update(registrationRef,{status:"ended",endedByUid:ctx.uid,endedAt:now,
          endReason:reason,endReasonType:"progression",progressionType,
          progressedAt:now,progressedByUid:ctx.uid,progressionReason:reason,
          ...(targetRegistrationId?{progressedToRegistrationId:targetRegistrationId}:{graduated:true}),
          updatedByUid:ctx.uid,updatedAt:now,
          revision:(Number(source.revision)||1)+1});
        const endedSlot={schoolId:ctx.schoolId,personId,yearId:source.yearId,
          programId:source.programId,termId:source.termId,sectionId:source.sectionId,
          registrationId,status:"ended",updatedByUid:ctx.uid,updatedAt:now};
        if(sourceSlot.exists&&sourceSlot.data().registrationId===registrationId)
          tx.set(sourceSlotRef,{...endedSlot,revision:(Number(sourceSlot.data().revision)||1)+1},{merge:true});
        else if(!sourceSlot.exists)
          tx.create(sourceSlotRef,{...endedSlot,revision:1,createdByUid:ctx.uid,createdAt:now});

        let createdCourses=0;
        if(review.target){
          const target=review.target,targetData={
            schoolId:ctx.schoolId,personId,displayName:person.data().displayName||source.displayName||"Student",
            studentNumber:person.data().studentNumber??null,
            birthDate:person.data().birthDate||source.birthDate||null,
            guardianName:source.guardianName||person.data().primaryGuardianName||null,
            guardianRelationship:source.guardianRelationship||person.data().primaryGuardianRelationship||null,
            guardianEmail:source.guardianEmail||person.data().primaryGuardianEmail||null,
            guardianMobile:source.guardianMobile||person.data().primaryGuardianMobile||null,
            studentEmailType:source.studentEmailType||person.data().studentEmailType||null,
            studentEmailRequired:target.studentEmailRequired===true,
            accountResponsibility:target.accountResponsibility,
            yearId:target.yearId,programId:target.programId,termId:target.termId,
            sectionId:target.sectionId,gradeLevel:target.gradeLevel||null,status:"active",
            courseCount:review.targetOfferings.length,accountLinked:Boolean(source.accountLinked||person.data().authUid),
            source:"progression",applicationId:review.admissionApplication?.applicationId||null,
            previousRegistrationId:registrationId,progressionType,progressionReason:reason,
            revision:1,createdByUid:ctx.uid,createdAt:now,updatedByUid:ctx.uid,updatedAt:now
          };
          tx.create(review.targetRegistrationRef,targetData);
          if(review.admissionRef)tx.update(review.admissionRef,{status:"enrolled",personId,registrationId:target.registrationId,
            officialProgramId:target.programId,officialTermId:target.termId,officialSectionId:target.sectionId,
            enrolledByUid:ctx.uid,enrolledAt:now,updatedAt:now,revision:review.admissionApplication.revision+1});
          if(person.data().accountResponsibility!==target.accountResponsibility)
            tx.update(personRef,{accountResponsibility:target.accountResponsibility,
              updatedByUid:ctx.uid,updatedAt:now,revision:(Number(person.data().revision)||1)+1});
          const placement={schoolId:ctx.schoolId,personId,yearId:target.yearId,
            programId:target.programId,termId:target.termId,sectionId:target.sectionId,
            registrationId:target.registrationId,status:"active",updatedByUid:ctx.uid,updatedAt:now};
          if(review.targetSlot.exists)
            tx.set(review.targetSlotRef,{...placement,revision:(Number(review.targetSlot.data().revision)||1)+1},{merge:true});
          else tx.create(review.targetSlotRef,{...placement,revision:1,createdByUid:ctx.uid,createdAt:now});
          review.targetOfferings.forEach((offering,index)=>{
            const row=offering.data();
            tx.create(review.targetEnrollmentRefs[index],{schoolId:ctx.schoolId,personId,
              offeringId:offering.id,registrationId:target.registrationId,
              programId:row.programId,yearId:row.yearId,termId:row.termId,
              sectionId:row.sectionId,subjectId:row.subjectId,status:"active",revision:1,
              enrollmentSource:"official_progression",createdByUid:ctx.uid,createdAt:now});
            createdCourses++;
          });
        }
        const auditRef=db.collection(root+"directory_audit").doc();
        tx.create(auditRef,{schoolId:ctx.schoolId,actorUid:ctx.uid,personId,
          registrationId,targetRegistrationId,applicationId:review.admissionApplication?.applicationId||null,action:"student_registration_progressed",
          progressionType,fromYearId:source.yearId,fromProgramId:source.programId,
          fromTermId:source.termId,fromSectionId:source.sectionId,
          ...(review.target?{toYearId:review.target.yearId,toProgramId:review.target.programId,
            toTermId:review.target.termId,toSectionId:review.target.sectionId,
            toGradeLevel:review.target.gradeLevel||null}:{}),
          completedCourseCount:review.sourceEnrollments.length,createdCourseCount:createdCourses,
          gradeEvidenceVersion:1,gradeEvidenceToken:review.evidenceToken,gradeEvidence:review.completion.map(row=>({offeringId:row.offeringId,subjectId:row.subjectId,releasedRevision:row.releasedRevision})),
          reason,createdAt:now});
        result={registrationId,targetRegistrationId,progressionType,
          completedCourseCount:review.sourceEnrollments.length,createdCourseCount:createdCourses,
          target:review.target,revision:(Number(source.revision)||1)+1};
      });
      return result;
    }

    if(input.action==="register_student"){
      const displayName=text(input.displayName,"Student name",140);
      const birthDate=academicDate(input.birthDate,"Birth date");
      const guardianName=text(input.guardianName,"Parent/guardian name",140);
      const guardianRelationship=text(input.guardianRelationship,"Parent/guardian relationship",60);
      const guardianEmail=normalizedEmail(input.guardianEmail,"Parent/guardian email",true);
      const guardianMobile=optionalText(input.guardianMobile,40);
      const studentNumber=optionalText(input.studentNumber,80);
      const yearId=checkId(input.yearId,"Academic year");
      const programId=checkId(input.programId,"Program");
      const termId=checkId(input.termId,"Academic period");
      const sectionId=checkId(input.sectionId,"Section");
      const applicationId=input.applicationId?checkId(input.applicationId,"Application ID",128):null;
      const applicationRevision=Number(input.applicationRevision);
      if(!applicationId||!Number.isSafeInteger(applicationRevision)||applicationRevision<1)
        deny("failed-precondition","Reopen the accepted application before enrolling.");
      const explicitPersonId=input.personId?checkId(input.personId,"Person ID",128):null;
      const applicationRef=applicationId?db.doc(root+"enrollment_applications/"+applicationId):null;

      const [year,program,term,section,offeringSnap,application]=await Promise.all([
        db.doc(root+"academic_years/"+yearId).get(),
        db.doc(root+"academic_programs/"+programId).get(),
        db.doc(root+"terms/"+termId).get(),
        db.doc(root+"sections/"+sectionId).get(),
        db.collection(root+"course_offerings").where("sectionId","==",sectionId).where("yearId","==",yearId).where("termId","==",termId).limit(251).get(),
        applicationRef?applicationRef.get():Promise.resolve(null)
      ]);
      for(const [record,label] of [[year,"academic year"],[program,"program"],[term,"academic period"],[section,"section"]]){
        if(!record.exists||record.data().schoolId!==ctx.schoolId||record.data().status!=="active")
          deny("failed-precondition","The selected "+label+" is not active in this school.");
      }
      if(term.data().yearId!==yearId||term.data().programId!==programId)
        deny("failed-precondition","The academic period does not belong to the selected school year and program.");
      if(section.data().programId!==programId)
        deny("failed-precondition","The section does not belong to the selected program.");
      if(applicationRef&&(!application?.exists||application.data().schoolId!==ctx.schoolId))
        deny("failed-precondition","The selected online application is no longer available.");

      const gradeLevel=String(section.data().gradeLevel||"").trim().toLowerCase();
      const studentEmailRequired=gradeRequiresStudentEmail(gradeLevel);
      const rawStudentEmail=typeof input.studentEmail==="string"?input.studentEmail.trim():"";
      const studentEmail=rawStudentEmail?normalizedEmail(rawStudentEmail,"Student email",true):null;
      const studentEmailType=studentEmail?String(input.studentEmailType||"").trim().toLowerCase():null;
      if(studentEmailRequired&&!studentEmail)
        deny("invalid-argument","A student email is required for Grade 7 and above.");
      if(!studentEmailRequired&&studentEmail)
        deny("invalid-argument","Student email is not collected below Grade 7. Use the parent/guardian email.");
      if(studentEmail&&!EMAIL_TYPES.has(studentEmailType))
        deny("invalid-argument","Choose whether the student email is personal or institutional.");
      if(studentEmail&&studentEmail===guardianEmail)
        deny("invalid-argument","Student and parent/guardian email must be different.");

      if(application?.exists){
        const app=application.data();
        if(!isReviewedApplicationRevision(app,applicationRevision))
          deny("failed-precondition","Accept the current application revision before enrolling.");
        if(!enrollmentClearanceReady(app,readClearancePolicy(await clearanceRef.get())))deny("failed-precondition","Documented enrollment clearance is pending or outdated.");
        if(app.incomingLevel&&String(app.incomingLevel).toLowerCase()!==gradeLevel)
          deny("failed-precondition","The official section must match the accepted incoming grade level.");
        if(app.yearId&&app.yearId!==yearId)
          deny("failed-precondition","The application belongs to another school year.");
        if(app.applicationType==="returning"&&!app.personId)deny("failed-precondition","Link the existing returning student before enrollment.");
        if(!acceptedIdentityMatches(app,{displayName,birthDate,guardianName,guardianRelationship,guardianEmail,guardianMobile,studentEmail,studentEmailType,studentNumber,personId:explicitPersonId}))
          deny("failed-precondition","Accepted applicant details changed. Reopen admissions review before enrollment.");
      }

      if(offeringSnap.size===251)deny("resource-exhausted","Section offering history requires pagination before enrollment.");
      const offerings=offeringSnap.docs.filter(doc=>{
        const row=doc.data();
        return row.schoolId===ctx.schoolId&&row.status==="active"&&
          row.yearId===yearId&&row.programId===programId&&row.termId===termId&&row.sectionId===sectionId&&
          row.rosterMode!=="selective";
      });

      if(!offerings.length||offerings.length>60)deny("failed-precondition","Configure between 1 and 60 active automatic class offerings for this placement.");
      const activationEmailHash=studentEmail?rosterEmailHash(studentEmail):null;
      const lookups=[];
      if(activationEmailHash)
        lookups.push(db.collection(root+"people").where("activationEmailHash","==",activationEmailHash).limit(3).get());
      else lookups.push(Promise.resolve({docs:[]}));
      if(studentNumber)
        lookups.push(db.collection(root+"people").where("studentNumber","==",studentNumber).limit(3).get());
      else lookups.push(Promise.resolve({docs:[]}));
      const [emailMatches,numberMatches]=await Promise.all(lookups);
      const activeEmailMatches=emailMatches.docs.filter(doc=>{
        const row=doc.data();return row.schoolId===ctx.schoolId&&row.kind==="student"&&row.status==="active";
      });
      const activeNumberMatches=numberMatches.docs.filter(doc=>{
        const row=doc.data();return row.schoolId===ctx.schoolId&&row.kind==="student"&&row.status==="active";
      });
      if(activeEmailMatches.length>1||activeNumberMatches.length>1)
        deny("failed-precondition","Duplicate student identity records require People & Access review before enrollment.");

      const candidateIds=new Set();
      if(explicitPersonId)candidateIds.add(explicitPersonId);
      if(application?.exists&&application.data().personId)candidateIds.add(String(application.data().personId));
      if(activeEmailMatches[0])candidateIds.add(activeEmailMatches[0].id);
      if(activeNumberMatches[0])candidateIds.add(activeNumberMatches[0].id);
      if(candidateIds.size>1)
        deny("failed-precondition","The selected directory student, student email/number and online application point to different records. Resolve the identity before enrolling.");

      let personRef;
      const candidateId=[...candidateIds][0];
      if(candidateId)personRef=db.doc(root+"people/"+checkId(candidateId,"Person ID",128));
      else if(studentEmail){
        const legacyImported=await db.doc(root+"people/"+legacyImportPersonId(studentEmail)).get();
        personRef=legacyImported.exists&&legacyImported.data().schoolId===ctx.schoolId&&
          legacyImported.data().kind==="student"&&legacyImported.data().status==="active"
          ?legacyImported.ref
          :db.doc(root+"people/reg_"+activationEmailHash.slice(0,40));
      }else personRef=db.doc(root+"people/"+guardianPersonId({displayName,birthDate,guardianEmail}));

      const personId=personRef.id;
      const registrationId=key(personId,yearId,termId,sectionId);
      const registrationRef=db.doc(root+"student_registrations/"+registrationId);
      const placementSlotRef=db.doc(root+"student_registration_slots/"+key(personId,yearId,termId));
      const existingRegistrations=await db.collection(root+"student_registrations")
        .where("personId","==",personId).limit(51).get();
      if(existingRegistrations.size===51)
        deny("resource-exhausted","This student has too many registration records for safe placement.");
      const conflictingRegistration=existingRegistrations.docs.find(doc=>{
        const row=doc.data();
        return doc.id!==registrationId&&row.schoolId===ctx.schoolId&&row.status==="active"&&
          row.yearId===yearId&&row.termId===termId;
      });
      if(conflictingRegistration)
        deny("failed-precondition",
          "This student already has an active official section placement for the selected academic period. End or correct that registration before creating another.");
      const enrollmentRefs=offerings.map(offering=>
        db.doc(root+"enrollments/"+key(personId,offering.id)));
      const guardianContactId=guardianContactIdForEmail(guardianEmail),
        guardianRelationshipKey=guardianRelationshipId(personId,guardianContactId),
        guardianContactRef=db.doc(root+"guardian_contacts/"+guardianContactId),
        guardianRelationshipRef=db.doc(root+"guardian_relationships/"+guardianRelationshipKey);
      const auditRef=db.collection(root+"directory_audit").doc(),
        guardianAuditRef=db.collection(root+"student_records_audit").doc();
      const source=application.data().source==="onsite"?"onsite":"online";
      const accountResponsibility=studentEmailRequired?"student":"guardian";

      let result;
      await db.runTransaction(async tx=>{
        await requireCurrentAdmin(tx);
        const guardianOffset=3+enrollmentRefs.length,
          reads=[
            tx.get(personRef),tx.get(registrationRef),tx.get(placementSlotRef),
            ...enrollmentRefs.map(ref=>tx.get(ref)),
            tx.get(guardianContactRef),tx.get(guardianRelationshipRef)
          ];
        if(applicationRef)reads.push(tx.get(applicationRef));
        const records=await Promise.all(reads);
        // Recheck all matching school identities in the same transaction as placement.
        const [liveEmailMatches,liveNumberMatches]=await Promise.all([
          activationEmailHash?tx.get(db.collection(root+"people").where("activationEmailHash","==",activationEmailHash).limit(3)):Promise.resolve({docs:[],size:0}),
          studentNumber?tx.get(db.collection(root+"people").where("studentNumber","==",studentNumber).limit(3)):Promise.resolve({docs:[],size:0})
        ]);
        if([liveEmailMatches,liveNumberMatches].some(snapshot=>snapshot.size===3||snapshot.docs.some(doc=>doc.id!==personId&&!(doc.data().schoolId===ctx.schoolId&&doc.data().kind==="student"&&doc.data().status==="archived"&&!doc.data().authUid&&doc.data().mergedIntoPersonId===personId))))deny("failed-precondition","A conflicting school identity exists. Review the directory before enrolling.");
        const [liveYear,liveProgram,liveTerm,liveSection,liveOfferings]=await Promise.all([tx.get(year.ref),tx.get(program.ref),tx.get(term.ref),tx.get(section.ref),tx.get(db.collection(root+"course_offerings").where("sectionId","==",sectionId).where("yearId","==",yearId).where("termId","==",termId).limit(251))]);
        if([liveYear,liveProgram,liveTerm,liveSection].some(doc=>!doc.exists||doc.data().schoolId!==ctx.schoolId||doc.data().status!=="active")||liveTerm.data().yearId!==yearId||liveTerm.data().programId!==programId||liveSection.data().programId!==programId||String(liveSection.data().gradeLevel||"").trim().toLowerCase()!==gradeLevel||liveOfferings.size===251)
          deny("failed-precondition","Academic placement changed. Refresh before enrolling.");
        const liveIds=liveOfferings.docs.filter(doc=>{const row=doc.data();return row.schoolId===ctx.schoolId&&row.status==="active"&&row.yearId===yearId&&row.programId===programId&&row.termId===termId&&row.sectionId===sectionId&&row.rosterMode!=="selective";}).map(doc=>doc.id).sort();
        if(JSON.stringify(liveIds)!==JSON.stringify(offerings.map(doc=>doc.id).sort())||offerings.some(doc=>liveOfferings.docs.find(item=>item.id===doc.id)?.data().subjectId!==doc.data().subjectId))
          deny("failed-precondition","The automatic class roster changed. Refresh before enrolling.");
        await Promise.all([...new Set(offerings.map(doc=>doc.id))].map(offeringId=>assertOfferingGradeWritable({db,tx,schoolId:ctx.schoolId,offeringId})));
        const placementHistory=await tx.get(db.collection(root+"student_registrations").where("personId","==",personId).limit(101));
        if(placementHistory.size===101)deny("resource-exhausted","Review the full registration history before enrolling.");
        const schoolHistory=placementHistory.docs.filter(doc=>doc.data().schoolId===ctx.schoolId).map(doc=>doc.data());
        if(schoolHistory.some(row=>row.status==="active"&&row.yearId!==yearId&&!schoolHistory.some(done=>done.yearId===row.yearId&&done.endReasonType==="progression"&&done.status==="ended")))
          deny("failed-precondition","A prior academic year still has an active registration. Use year-end Progression to complete released-grade review and enroll the accepted returning application.");
        const guardianRelationships=await tx.get(db.collection(root+"guardian_relationships")
          .where("studentPersonId","==",personId).limit(51));
        if(guardianRelationships.size===51)
          deny("resource-exhausted","This student has too many guardian relationship records for safe enrollment.");
        const person=records[0],registration=records[1],placementSlot=records[2],
          enrollments=records.slice(3,3+enrollmentRefs.length),
          guardianContact=records[guardianOffset],
          guardianLink=records[guardianOffset+1],
          otherGuardians=guardianRelationships.docs.filter(doc=>
            doc.id!==guardianRelationshipKey&&doc.data().schoolId===ctx.schoolId),
          currentApplication=applicationRef?records.at(-1):null;
        if(placementSlot.exists&&placementSlot.data().status==="active"&&
           placementSlot.data().registrationId!==registrationId)
          deny("failed-precondition",
            "Another official registration currently owns this student's selected academic period.");

        if(currentApplication&&(!currentApplication.exists||currentApplication.data().schoolId!==ctx.schoolId||
          !isReviewedApplicationRevision(currentApplication.data(),applicationRevision)))
          deny("failed-precondition","The online application changed before enrollment. Refresh and review it again.");
        if(!currentApplication||!enrollmentClearanceReady(currentApplication.data(),readClearancePolicy(await tx.get(clearanceRef))))
          deny("failed-precondition","Documented enrollment clearance changed before registration. Refresh.");

        if((explicitPersonId||currentApplication?.data().personId)&&!person.exists)
          deny("failed-precondition","The linked student no longer exists. Review Student Records.");
        if(person.exists){
          const row=person.data();
          if(row.schoolId!==ctx.schoolId||row.kind!=="student"||row.status!=="active")
            deny("failed-precondition","The matching person record cannot be used for student enrollment.");
          if((explicitPersonId||currentApplication?.data().personId)&&((row.birthDate&&row.birthDate!==birthDate)||(row.studentNumber&&studentNumber!==row.studentNumber)))
            deny("failed-precondition","The linked student birth date or student number changed. Review Student Records.");
          if(String(row.displayName||"").trim()!==displayName||(row.birthDate&&row.birthDate!==birthDate))
            deny("failed-precondition","The reviewed directory student's name changed or does not match this enrollment form. Correct the identity in People & Access, then reopen Enrollment.");
          if(row.activationEmailHash&&activationEmailHash&&row.activationEmailHash!==activationEmailHash)
            deny("failed-precondition","The matching student record has a different sign-in identity.");
          const update={
            displayName,searchKey:displayName.toLocaleLowerCase("en")+"#"+personId,
            studentNumber:studentNumber||row.studentNumber||null,birthDate,
            primaryGuardianName:guardianName,primaryGuardianRelationship:guardianRelationship,
            primaryGuardianEmail:guardianEmail,primaryGuardianMobile:guardianMobile,
            accountResponsibility,updatedAt:FieldValue.serverTimestamp(),updatedByUid:ctx.uid,
            revision:(row.revision||0)+1
          };
          if(activationEmailHash)Object.assign(update,{activationEmailHash,studentEmailType});
          tx.update(personRef,update);
        }else{
          const now=FieldValue.serverTimestamp();
          tx.create(personRef,{
            schoolId:ctx.schoolId,displayName,
            searchKey:displayName.toLocaleLowerCase("en")+"#"+personId,
            kind:"student",status:"active",authUid:null,
            ...(activationEmailHash?{activationEmailHash,studentEmailType}:{}),
            studentNumber,birthDate,
            primaryGuardianName:guardianName,primaryGuardianRelationship:guardianRelationship,
            primaryGuardianEmail:guardianEmail,primaryGuardianMobile:guardianMobile,
            accountResponsibility,createdByUid:ctx.uid,createdAt:now,updatedAt:now,revision:1
          });
        }

        if(guardianContact.exists&&guardianContact.data().schoolId!==ctx.schoolId)
          deny("failed-precondition","Guardian contact identity collision requires Student Records review.");
        if(guardianContact.exists&&guardianContact.data().status!=="active")
          deny("failed-precondition","The matching guardian contact is inactive. Review it in Student Records before enrolling.");
        if(guardianLink.exists&&(guardianLink.data().schoolId!==ctx.schoolId||
           guardianLink.data().studentPersonId!==personId||
           guardianLink.data().guardianContactId!==guardianContactId))
          deny("failed-precondition","Guardian relationship identity collision requires Student Records review.");

        const priorRegistration=registration.exists?registration.data():null;
        if(priorRegistration&&priorRegistration.schoolId!==ctx.schoolId)
          deny("failed-precondition","Enrollment record collision requires review.");
        if(priorRegistration&&priorRegistration.status==="active")
          deny("failed-precondition","An official registration already exists for this placement. Use Registrations to review it instead of replacing its application link.");
        if(priorRegistration&&priorRegistration.status!=="active")
          deny("failed-precondition","A previous enrollment exists for this period. Restore or review it instead of silently recreating it.");

        const ended=enrollments.filter(doc=>doc.exists&&doc.data().status!=="active");
        if(ended.length)
          deny("failed-precondition",
            "One or more subject enrollments were previously ended. Review that history before re-enrolling the student.");

        const now=FieldValue.serverTimestamp();
        if(!guardianContact.exists){
          tx.create(guardianContactRef,{
            schoolId:ctx.schoolId,displayName:guardianName,email:guardianEmail,mobile:guardianMobile||"",
            status:"active",linkedUid:null,revision:1,createdByUid:ctx.uid,createdAt:now,updatedAt:now
          });
        }
        for(const other of otherGuardians){
          if(!other.exists||other.data().schoolId!==ctx.schoolId||other.data().status!=="active"||
             other.data().isPrimary!==true)continue;
          tx.update(other.ref,{isPrimary:false,revision:(Number(other.data().revision)||1)+1,
            updatedByUid:ctx.uid,updatedAt:now});
        }
        const guardianRevision=guardianLink.exists?(Number(guardianLink.data().revision)||1)+1:1;
        if(guardianLink.exists){
          tx.set(guardianRelationshipRef,{
            status:"active",isPrimary:true,
            relationship:String(guardianLink.data().relationship||guardianRelationship||"Guardian").slice(0,60),
            revision:guardianRevision,updatedByUid:ctx.uid,updatedAt:now,
            ...(guardianLink.data().status==="ended"?{
              restoredByUid:ctx.uid,restoredAt:now,restoreReason:"Official enrollment confirmed this guardian relationship."
            }:{})
          },{merge:true});
        }else{
          tx.create(guardianRelationshipRef,{
            schoolId:ctx.schoolId,studentPersonId:personId,guardianContactId,
            relationship:guardianRelationship,isPrimary:true,status:"active",revision:1,
            createdByUid:ctx.uid,createdAt:now,updatedAt:now
          });
        }
        tx.create(guardianAuditRef,{
          schoolId:ctx.schoolId,personId,actorUid:ctx.uid,
          guardianContactId,relationshipId:guardianRelationshipKey,
          action:guardianLink.exists?"guardian_relationship_confirmed_by_enrollment":"guardian_relationship_created_from_enrollment",
          revision:guardianRevision,createdAt:now
        });

        let createdCourses=0,activeCourses=0;
        offerings.forEach((offering,index)=>{
          const prior=enrollments[index];
          if(prior.exists){
            if(prior.data().schoolId!==ctx.schoolId||prior.data().personId!==personId||
               prior.data().offeringId!==offering.id)
              deny("failed-precondition","A course enrollment key collision requires review.");
            if(prior.data().registrationId&&prior.data().registrationId!==registrationId)
              deny("failed-precondition","This active subject enrollment belongs to another official registration.");
            if(!prior.data().registrationId)
              tx.update(prior.ref,{registrationId,placementAdoptedByUid:ctx.uid,
                placementAdoptedAt:now,revision:(Number(prior.data().revision)||1)+1});
            activeCourses++;return;
          }
          createdCourses++;activeCourses++;
          const row=offering.data();
          tx.create(enrollmentRefs[index],{
            schoolId:ctx.schoolId,personId,offeringId:offering.id,registrationId,
            programId:row.programId,yearId:row.yearId,termId:row.termId,
            sectionId:row.sectionId,subjectId:row.subjectId,
            status:"active",revision:1,createdByUid:ctx.uid,createdAt:now
          });
        });

        const accountLinked=person.exists&&Boolean(person.data().authUid);
        const registrationData={
          schoolId:ctx.schoolId,personId,displayName,studentNumber:studentNumber||(person.exists?person.data().studentNumber||null:null),birthDate,
          guardianName,guardianRelationship,guardianEmail,guardianMobile,
          studentEmailType,studentEmailRequired,accountResponsibility,
          yearId,programId,termId,sectionId,gradeLevel,status:"active",
          courseCount:activeCourses,accountLinked,source,applicationId,
          updatedByUid:ctx.uid,updatedAt:now
        };
        if(registration.exists)
          tx.set(registrationRef,{...registrationData,
            revision:(priorRegistration.revision||0)+1},{merge:true});
        else
          tx.create(registrationRef,{...registrationData,revision:1,
            createdByUid:ctx.uid,createdAt:now});
        const placementData={schoolId:ctx.schoolId,personId,yearId,programId,termId,sectionId,
          registrationId,status:"active",updatedByUid:ctx.uid,updatedAt:now};
        if(placementSlot.exists)
          tx.set(placementSlotRef,{...placementData,revision:(placementSlot.data().revision||1)+1},{merge:true});
        else
          tx.create(placementSlotRef,{...placementData,revision:1,createdByUid:ctx.uid,createdAt:now});

        if(currentApplication){
          tx.update(applicationRef,{
            status:"enrolled",personId,registrationId,officialProgramId:programId,
            officialTermId:termId,officialSectionId:sectionId,
            enrolledByUid:ctx.uid,enrolledAt:now,updatedAt:now,
            revision:(Number(currentApplication.data().revision)||1)+1
          });
        }

        tx.create(auditRef,{
          schoolId:ctx.schoolId,actorUid:ctx.uid,personId,registrationId,
          applicationId,source,action:"student_registered_and_enrolled",
          yearId,programId,termId,sectionId,gradeLevel,courseCount:activeCourses,
          createdCourses,createdAt:now
        });
        result={schoolId:ctx.schoolId,applicationId,yearId,termId,programId,sectionId,registrationId,personId,displayName,gradeLevel,studentEmailRequired,
          accountResponsibility,courseCount:activeCourses,createdCourses,accountLinked,source,
          reusedDirectoryPerson:Boolean(explicitPersonId),
          guardianRelationshipId:guardianRelationshipKey};
      });
      return result;
    }

    deny("invalid-argument","Unknown enrollment operation.");
  };
}

module.exports={
  createSchoolEnrollmentService,
  standardSchool,
  gradeRequiresStudentEmail,
  assertReviewOwnership,progressionReleaseCurrent,registrationOwnsEnrollment,planCanonicalSectionChange,sectionReturnEvidence,sectionMoveAuditValid,progressionEvidenceToken,
  progressionGradeValid,recordedPlacementReview,validateEffectivePlacementDates,resolveEffectivePlacementOnDate,classifyAnnualPlacementDate,populationEnrollmentCoverage,schoolRegisterCoreIssues,savedAttendanceMembership,compareSavedAttendanceMembership,registrationMovementReview,
  canReviewApplication,
  isReviewedApplicationRevision,
  normalizeAdmissionRequirements,
  admissionRequirementsReady,
  normalizeRequirementTemplate,
  templateCovered,
  pendingRequirementsReady,
  normalizeClearanceTypes,enrollmentClearanceReady,summarizeActivePlacements,summarizeAnnualRegistrations,summarizeProgressionCoverage,summarizeDirectoryReferenceCoverage,
  admissionApplicationId,
  acceptedIdentityMatches
};