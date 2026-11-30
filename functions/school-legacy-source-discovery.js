"use strict";
/**
 * Recover candidate ORIGINAL Repository Management assessment IDs through
 * verified students' saved grade taskIds, not V4 owner/section metadata.
 * Read-only diagnostic. Granting access remains School Admin custody's job.
 */
const {SCHOOL_ID}=require("./legacy-student-identity.js");
const {validOrigin}=require("./school-class-record-historical.js");
const {historicalCustodianRecord,originalOwnerUid,originalSections}=require("./school-legacy-custody.js");
const {TenantAccessError}=require("./tenant-access.js");
const deny=(code,message)=>{throw new TenantAccessError(code,message)};
const validId=value=>typeof value==="string"&&value.length>0&&value.length<=220&&
  !/[\\/\u0000-\u001f\u007f]/.test(value)&&value!=="."&&value!==".."&&!/^__.*__$/.test(value);
const words=value=>String(value||"").toLocaleLowerCase("en").replace(/[^a-z0-9]+/g," ").trim().split(/\s+/).filter(Boolean);
function matchesOriginalTitle(query,title){
 const search=words(query),source=words(title);
 return !!search.length&&!!source.length&&search.every(term=>source.some(word=>
   /^[0-9]+$/.test(term)?word===term:word.startsWith(term)));
}
function validHistoricalScore(data){
 if(data?.score===undefined||data.score===null||data.score===""||typeof data.score==="boolean")return false;
 if(!(typeof data.score==="number"||typeof data.score==="string"))return false;
 const awarded=Number(data.score);
 if(!Number.isFinite(awarded)||awarded<0)return false;
 if(data.maxScore!==undefined&&data.maxScore!==null&&data.maxScore!==""){
   if(typeof data.maxScore==="boolean")return false;
   const maximum=Number(data.maxScore);
   if(!Number.isFinite(maximum)||maximum<=0||awarded>maximum)return false;
 }
 return true;
}
async function findGradeBackedOriginalSources({db,schoolId,titleQuery,identities,rosterSize,currentTeacherUid="",allowVerifiedTeacherOwned=false}){
 if(schoolId!==SCHOOL_ID)deny("permission-denied","This original assessment archive belongs to its verified originating school.");
 const term=String(titleQuery||"").trim();
 if(term.length<2||term.length>140||!words(term).length)
   deny("invalid-argument","Search by at least two title characters.");
 if(!(identities instanceof Map)||!Number.isInteger(rosterSize)||rosterSize<1||rosterSize>350)
   deny("failed-precondition","The official class roster has not been verified.");
 const people=new Map([...identities.entries()].filter(([id,person])=>validId(id)&&validId(person)));
 if(people.size>350||new Set(people.values()).size<1)
   return {candidates:[],missingOriginalCount:0,checkedGradeRows:0};
 const required=rosterSize===1?1:Math.max(2,Math.ceil(rosterSize/3));
 // A single student can never make a multi-learner class discoverable.
 if(new Set(people.values()).size<required)
   return {candidates:[],missingOriginalCount:0,checkedGradeRows:0};
 const ids=[...people.keys()],buckets=new Map();
 let checkedGradeRows=0;
 for(let offset=0;offset<ids.length;offset+=10){
   const chunk=ids.slice(offset,offset+10);
   const page=await db.collection("student_grades").where("studentId","in",chunk).limit(501).get();
   if(page.size>=501)
     deny("resource-exhausted","The historical grade archive needs paginated discovery for this class.");
   checkedGradeRows+=page.size;
   for(const doc of page.docs){
     const row=doc.data();
     if(!validId(row?.taskId)||!people.has(row.studentId)||
        row.schoolId&&row.schoolId!==schoolId||!validHistoricalScore(row))continue;
     const group=buckets.get(row.taskId)||new Set();
     group.add(people.get(row.studentId));buckets.set(row.taskId,group);
   }
 }
 const matches=[...buckets.entries()].filter(([,members])=>members.size>=required)
   .sort((a,b)=>b[1].size-a[1].size||a[0].localeCompare(b[0]));
 if(matches.length>80)deny("resource-exhausted","Too many verified original sources; use a narrower class or indexed archive search.");
 const candidates=[];
 let missingOriginalCount=0;
 // Original title must exist; a grade-only taskId is not a license to invent
 // an assessment, a rubric, a teacher, or a historical publication state.
 for(const [assessmentId,members] of matches){
   const doc=await db.doc("assessments/"+assessmentId).get();
   if(!doc.exists){missingOriginalCount++;continue;}
   const task=doc.data();
   // A previously issued/graded teacher-owned original is discoverable too;
   // the caller still cannot read or edit any score without an audited grant.
   if(!validOrigin(task,schoolId)||originalOwnerUid(task)===null||
      (currentTeacherUid&&originalOwnerUid(task)===currentTeacherUid)||
      (!allowVerifiedTeacherOwned&&!historicalCustodianRecord(task))||
      !matchesOriginalTitle(term,task.title)||
      task.schemaVersion===3||task.submissionSource==="studio"||task.assessmentFormat==="studio_code")continue;
   candidates.push({assessmentId,title:String(task.title||"").trim().slice(0,160),
     subject:String(task.subject||"").slice(0,120),originalSections:originalSections(task).slice(0,40),
     verifiedPeople:members.size,requiredPeople:required,
     originalOwnerStatus:originalOwnerUid(task)?historicalCustodianRecord(task)?"administrator_custody":"issued_teacher_owned_original":"owner_not_recorded",task});
 }
 return {candidates:candidates.slice(0,20),missingOriginalCount,checkedGradeRows};
}
module.exports={findGradeBackedOriginalSources,matchesOriginalTitle,validHistoricalScore};
