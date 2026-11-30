"use strict";
/**
 * Explicit, school-admin-approved access to an original Repository Management
 * assessment held under a legacy custodian identity. No ownership transfer.
 * This document is a narrowly scoped delegated capability, NOT a membership.
 */
const {createHash}=require("node:crypto");
const {SCHOOL_ID}=require("./legacy-student-identity.js");
const {rowKey,teachingLead}=require("./school-academics.js");
const {TenantAccessError}=require("./tenant-access.js");
const deny=(code,message)=>{throw new TenantAccessError(code,message)};
const normalized=value=>String(value||"").trim().toLocaleLowerCase("en").replace(/\s+/g," ");
const validId=value=>typeof value==="string"&&value.length>0&&value.length<=330&&
  !/[\\/\u0000-\u001f\u007f]/.test(value)&&value!=="."&&value!==".."&&!/^__.*__$/.test(value);
function custodyId(assessmentId,offeringId){
 if(!validId(assessmentId)||!validId(offeringId))deny("invalid-argument","Invalid legacy source or offering ID.");
 return createHash("sha256").update(JSON.stringify([assessmentId,offeringId])).digest("hex");
}
function custodyRef(db,schoolId,assessmentId,offeringId){
 if(schoolId!==SCHOOL_ID)deny("permission-denied","Original Repository Management custody is restricted to its verified originating school.");
 return db.doc("schools/"+schoolId+"/legacy_assessment_custody/"+custodyId(assessmentId,offeringId));
}
function originalSections(task){
 const values=[...(Array.isArray(task?.sectionIds)?task.sectionIds:[]),
   ...(Array.isArray(task?.targetSections)?task.targetSections:[]),
   ...(Array.isArray(task?.deployments)?task.deployments.map(row=>row?.section):[])];
 return [...new Map(values.filter(x=>typeof x==="string"&&x.trim().length&&x.trim().length<=160)
   .map(x=>[normalized(x),x.trim()])).values()];
}
function custodySourceDigest(task){
 return createHash("sha256").update(JSON.stringify([
   String(task?.evalCriteria||""),String(task?.taskContext||""),
   String(task?.assessmentFormat||""),Number(task?.schemaVersion||0),
   String(task?.submissionSource||""),String(task?.ownershipBasis||"")
 ])).digest("hex");
}
function originalOwnerUid(task){
  if(!task)return null;
  if(task.ownerUid!=null&&task.ownerUid!==""&&typeof task.ownerUid!=="string")return null;
  if(task.ownerUID!=null&&task.ownerUID!==""&&typeof task.ownerUID!=="string")return null;
  const canonical=typeof task.ownerUid==="string"?task.ownerUid.trim():"";
  const old=typeof task.ownerUID==="string"?task.ownerUID.trim():"";
  if(canonical&&old&&canonical!==old)return null;
  return canonical||old;
}
function historicalCustodianRecord(task){
  // Delegate only unattributed early sources or records explicitly marked
  // as administrator-held custody. Ordinary teacher-private preparations
  // must never be reassigned through this administrative recovery route.
  if(!task||originalOwnerUid(task)===null)return false;
  return !originalOwnerUid(task)||String(task.ownershipBasis||"").startsWith("legacy-administrator-custody");
}
// Never infer a maximum from the highest awarded mark or a default of 20.
function missingOriginalMaximum(task){
 return task?.maxScore===undefined||task.maxScore===null||task.maxScore==="";
}
function validMaximum(value){
 const n=Number(value);
 return Number.isFinite(n)&&n>0&&n<=10000?n:null;
}
function verifiedOriginalMaximum(task,gradeRows,assessmentId,eligibleIds){
 if(!missingOriginalMaximum(task)){
   const maximum=validMaximum(task.maxScore);
   return maximum?{maximum,proof:"original_assessment"}:null;
 }
 const values=new Set(),support=new Set(),allowed=new Set(eligibleIds||[]);
 for(const row of gradeRows){
   if(row?.taskId!==assessmentId||!validId(row.studentId))continue;
   if(row.maxScore===undefined||row.maxScore===null||row.maxScore==="")continue;
   const maximum=validMaximum(row.maxScore);
   if(!maximum)return null;
   values.add(maximum);
   if(row.score===undefined||row.score===null||row.score==="")continue;
   const score=Number(row.score);
   if(!Number.isFinite(score)||score<0||score>maximum)return null;
   if(allowed.has(row.studentId))support.add(row.studentId);
 }
 return values.size===1&&support.size>=2?
   {maximum:[...values][0],proof:"consistent_original_grade_maxima"}:null;
}
function custodyMaximum(task,grant=null){
 if(!missingOriginalMaximum(task))return Number(task.maxScore);
 return grant?.maximumProof==="consistent_original_grade_maxima"?
   validMaximum(grant.originalMaxScore):null;
}
function identityOnlyCustody(grant){
 return grant?.sectionProof==="assessment_student_identity";
}
function custodySectionMatches(grant,section){
 return identityOnlyCustody(grant)||normalized(section)===normalized(grant?.originalSection);
}
/** Share one proof threshold between the School Admin preview and grant validator.
 * Historical custodian originals and teacher-owned issued originals both
 * require actual per-student saved submissions/grades for self-approval.
 */
function verifiedSelfApprovalSource(ownershipProof,sourcePersonCount,rosterCount){
 if(!["legacy_custodian","verified_original_roster_grades"].includes(ownershipProof)||
    !Number.isInteger(rosterCount)||rosterCount<1||rosterCount>350||
    !Number.isInteger(sourcePersonCount)||sourcePersonCount<1||
    sourcePersonCount>rosterCount)return false;
 const minimum=rosterCount===1?1:Math.max(2,Math.ceil(rosterCount/3));
 return sourcePersonCount>=minimum;
}
function validCustody(grant,{schoolId,assessmentId,offeringId,teacherUid,task,section=""}){
 if(!grant||grant.status!=="active"||grant.schoolId!==schoolId||schoolId!==SCHOOL_ID||
    grant.assessmentId!==assessmentId||grant.offeringId!==offeringId||
    grant.teacherUid!==teacherUid||!validId(teacherUid)||
    !grant.reviewedBySchoolAdminUid||
    (grant.reviewedBySchoolAdminUid===teacherUid&&!(
      grant.selfApprovedBySchoolAdmin===true&&
      // A grant may not claim teacher-owned issuance for an administrator-
      // custody source (or the reverse). Keep original provenance immutable.
      grant.ownershipProof===(historicalCustodianRecord(task)?
        "legacy_custodian":"verified_original_roster_grades")&&
      Number.isInteger(grant.rosterCount)&&grant.rosterCount>=1&&grant.rosterCount<=350&&
      Number.isInteger(grant.verifiedPersonCount)&&
      (grant.selfApprovalSourceProof==="original_submissions_or_grades"?
        verifiedSelfApprovalSource(grant.ownershipProof,grant.selfApprovalSourcePersonCount,
          grant.rosterCount)&&
        grant.verifiedPersonCount>=grant.selfApprovalSourcePersonCount:
        // Preserve existing grade-only grants for verified teacher-owned
        // historical originals. They cannot substitute for receipt-backed
        // custodian grants.
        grant.ownershipProof==="verified_original_roster_grades"&&
        verifiedSelfApprovalSource(grant.ownershipProof,grant.selfApprovalGradePersonCount,
          grant.rosterCount)&&
        grant.verifiedPersonCount>=grant.selfApprovalGradePersonCount)
    ))||
    !task||originalOwnerUid(task)===null||
    !(historicalCustodianRecord(task)||
      grant.ownershipProof==="verified_original_roster_grades"&&
      Number.isInteger(grant.verifiedPersonCount)&&grant.verifiedPersonCount>=2)||
    (task.schoolId&&task.schoolId!==schoolId)||
    grant.originalOwnerUid!==String(originalOwnerUid(task)||"")||
    grant.originalTitle!==String(task.title||"")||
    !validMaximum(grant.originalMaxScore)||
    Number(grant.originalMaxScore)!==custodyMaximum(task,grant)||
    (missingOriginalMaximum(task)&&grant.maximumProof!=="consistent_original_grade_maxima")||
    grant.originalSubject!==String(task.subject||"")||
    grant.sourceDigest!==custodySourceDigest(task)||
    (identityOnlyCustody(grant)?
      (originalSections(task).length!==0||grant.originalSection!==""||
       !Number.isInteger(grant.verifiedPersonCount)||grant.verifiedPersonCount<1):
      !originalSections(task).some(s=>normalized(s)===normalized(grant.originalSection)))||
    (section&&!custodySectionMatches(grant,section))||
    !Array.isArray(grant.verifiedLegacyStudentIds)||grant.verifiedLegacyStudentIds.length===0||
    grant.verifiedLegacyStudentIds.length>350||new Set(grant.verifiedLegacyStudentIds).size!==grant.verifiedLegacyStudentIds.length||
    grant.verifiedLegacyStudentIds.some(id=>!validId(id)))return false;
 return true;
}
/**
 * Use the same authoritative active-assignment lead resolution as Class Record.
 * A sole active teacher may be inferred when the explicit offering field is
 * absent; multiple teachers without a valid explicit lead are not inferred.
 * No staffing, offering, or ownership fields are changed by this lookup.
 */
async function historicalTeacherLead({db,schoolId,offeringId,offering,tx=null}){
 if(!offering||offering.schoolId!==schoolId||offering.status==="archived")
   return {primaryTeacherUid:"",primarySource:"unavailable",primaryNeedsReview:true};
 const page=tx?
   await tx.get(db.collection("schools/"+schoolId+"/staff_assignments").where("offeringId","==",offeringId).limit(21)):
   await db.collection("schools/"+schoolId+"/staff_assignments").where("offeringId","==",offeringId).limit(21).get();
 if(page.size>=21)
   deny("resource-exhausted","This class has too many teacher appointments to verify without pagination.");
 const active=page.docs.filter(doc=>doc.data().schoolId===schoolId&&
   doc.data().offeringId===offeringId&&doc.data().status==="active");
 return teachingLead(offering.primaryTeacherUid,active.map(doc=>doc.data().teacherUid));
}
async function authorizedTeacherCustody({db,schoolId,teacherUid,assessmentId,offeringId,task}){
 const [doc,assignment,offering,membership]=await Promise.all([
   custodyRef(db,schoolId,assessmentId,offeringId).get(),
   db.doc("schools/"+schoolId+"/staff_assignments/"+rowKey(teacherUid,offeringId)).get(),
   db.doc("schools/"+schoolId+"/course_offerings/"+offeringId).get(),
   db.doc("schools/"+schoolId+"/memberships/"+teacherUid).get()
 ]);
 const grant=doc.exists?doc.data():null;
 if(!validCustody(grant,{schoolId,teacherUid,assessmentId,offeringId,task})||
    !offering.exists||offering.data().schoolId!==schoolId||
    !assignment.exists||assignment.data().schoolId!==schoolId||
    assignment.data().teacherUid!==teacherUid||assignment.data().offeringId!==offeringId||
    assignment.data().status!=="active"||
    !membership.exists||membership.data().status!=="active"||
    membership.data().schoolId!==schoolId||!membership.data().roles?.includes("teacher"))
   return null;
 const lead=await historicalTeacherLead({db,schoolId,offeringId,offering:offering.data()});
 if(lead.primaryTeacherUid!==teacherUid)return null;
 return {ref:doc.ref,grant};
}
module.exports={custodyId,custodyRef,validCustody,verifiedSelfApprovalSource,historicalTeacherLead,authorizedTeacherCustody,originalSections,normalized,originalOwnerUid,historicalCustodianRecord,custodySourceDigest,identityOnlyCustody,custodySectionMatches,verifiedOriginalMaximum,custodyMaximum};
