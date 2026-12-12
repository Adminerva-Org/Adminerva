"use strict";
/**
 * Read-only Home workload projections. Call only from the existing admitted
 * schoolAssessments list paths. No writes, scores, payloads or private keys.
 * All counts refer to the current canonical submission head, not drafts,
 * project saves, notifications or immutable historical versions.
 */
const {createHash}=require("node:crypto");
const {studentAccountUids,studentRecordUidAllowed}=require("./student-account-history.js");
const hash=(...values)=>createHash("sha256").update(JSON.stringify(values)).digest("hex");
const validId=value=>typeof value==="string"&&/^[A-Za-z0-9_-]{1,330}$/.test(value);
const collectionFor=source=>source==="studio"?"studio_submissions":source==="github"?"github_evidence":
 ["text","link","multiple_choice"].includes(source)?"assessment_submissions":null;
const millis=value=>typeof value==="number"&&Number.isFinite(value)?value:value?.toMillis?.()||0;
const positiveVersion=value=>Number.isInteger(value)&&value>0;
const headDigest=(head,source)=>source==="studio"?head.contentDigest:source==="github"?head.evidenceDigest:head.submissionDigest;
const readyHead=(head,source)=>positiveVersion(head.currentVersion)&&
 (source==="github"?["submitted","approved","reviewed"].includes(head.status)&&
   millis(head.submittedAt)>0&&Array.isArray(head.selectedCommitShas)&&head.selectedCommitShas.length>0:
   ["submitted","reviewed"].includes(head.status));
const limited=(ctx,kind,now,reason="limit")=>({schoolId:ctx.schoolId,kind,status:reason,asOf:now});
const exactHead=(doc,task,personId,schoolId,person,currentUid)=>{
 const data=doc.data();
 return data.schoolId===schoolId&&data.taskId===task.taskId&&
  data.offeringId===task.offeringId&&data.personId===personId&&
  studentRecordUidAllowed(person,currentUid,data.studentUid)&&
  doc.id===hash(schoolId,task.taskId,data.studentUid);
};
const exactGrade=(doc,task,personId,schoolId,person,currentUid)=>{
 const data=doc.data();
 return data.schoolId===schoolId&&data.taskId===task.taskId&&
  data.offeringId===task.offeringId&&data.personId===personId&&
  studentRecordUidAllowed(person,currentUid,data.studentUid)&&doc.id===hash(task.taskId,data.studentUid);
};
async function batchGet(db,refs,fieldMask){
 const rows=[];
 for(let offset=0;offset<refs.length;offset+=80){
  const batch=refs.slice(offset,offset+80);
  rows.push(...await db.getAll(...batch,...(fieldMask?[{fieldMask}]:[])));
 }
 return rows;
}
const recordFields=["schoolId","taskId","offeringId","personId","studentUid","status","currentVersion","submissionVersion","submissionId","evidenceType","submissionDigest","contentDigest","evidenceDigest","revisionDueAt","submittedAt","selectedCommitShas"];
function classifyStudentTask(task,heads,grades,now){
 if(heads.length>1||grades.length>1)return "unknown";
 const head=heads[0],grade=grades[0];
 // Released results may predate the native submission store. A private grade
 // draft must not change the student's visible state or expose a score.
 if(grade?.status==="published"){
  if(head?.status==="reopened")return "unknown";
  return "completed";
 }
 if(head?.status==="reopened")return positiveVersion(head.currentVersion)?"revisionRequested":"unknown";
 if(head)return readyHead(head,task.submissionSource)?"completed":"unknown";
 if(task.windowStatus==="waiting_for_teacher")return "waiting";
 if(task.windowStatus==="upcoming")return "upcoming";
 if(task.dueAt>0&&now>task.dueAt)return "pastDue";
 if(task.windowStatus==="open")return "openUnsubmitted";
 return "waiting";
}
async function studentWorkload({db,ctx,prefix,personId,person,tasks,now=Date.now()}){
 const kind="student";
 if(ctx.platformOverride||!ctx.roles.includes("student")||person.schoolId!==ctx.schoolId||
  person.kind!=="student"||person.status!=="active"||person.authUid!==ctx.uid)
  return limited(ctx,kind,now,"unavailable");
 const uids=studentAccountUids(person,ctx.uid);
 if(tasks.length>200||tasks.length*uids.length*2>2400)return limited(ctx,kind,now);
 const counts={openUnsubmitted:0,pastDue:0,revisionRequested:0,completed:0,upcoming:0,waiting:0,unknown:0};
 const slots=[],refs=[];
 for(const task of tasks){
  const collection=collectionFor(task.submissionSource);
  if(!collection||!validId(task.taskId)||!validId(task.offeringId)){
   counts.unknown++;continue;
  }
  const offset=refs.length;
  for(const uid of uids)refs.push(db.doc(prefix+collection+"/"+hash(ctx.schoolId,task.taskId,uid)));
  for(const uid of uids)refs.push(db.doc(prefix+"student_grades/"+hash(task.taskId,uid)));
  slots.push({task,offset});
 }
 const snapshots=await batchGet(db,refs,recordFields);
 let nextDeadline=null;
 for(const {task,offset} of slots){
  const heads=snapshots.slice(offset,offset+uids.length).filter(doc=>doc.exists);
  // Ignore private drafts entirely, including their mere existence.
  const grades=snapshots.slice(offset+uids.length,offset+uids.length*2)
    .filter(doc=>doc.exists&&doc.data().status==="published");
  if(heads.some(doc=>!exactHead(doc,task,personId,ctx.schoolId,person,ctx.uid))||
    grades.some(doc=>!exactGrade(doc,task,personId,ctx.schoolId,person,ctx.uid))){
    counts.unknown++;continue;
  }
  const headData=heads.map(doc=>doc.data()),gradeData=grades.map(doc=>doc.data());
  const key=classifyStudentTask(task,headData,gradeData,now);counts[key]++;
  let due=key==="revisionRequested"?Math.max(millis(headData[0].revisionDueAt),task.dueAt||0):
    key==="openUnsubmitted"||key==="upcoming"?task.dueAt:0;
  if(due>now&&(nextDeadline===null||due<nextDeadline))nextDeadline=due;
 }
 return {schoolId:ctx.schoolId,kind,status:"ready",asOf:now,taskCount:tasks.length,counts,nextDeadline};
}
function classifyTeacherSubmission(task,head,grades){
 if(grades.length>1)return "unknown";
 if(head.status==="reopened")return positiveVersion(head.currentVersion)&&!grades.some(grade=>grade.status==="published")?"revisionRequested":"unknown";
 if(!readyHead(head,task.submissionSource))return "unknown";
 if(!grades.length)return "ungraded";
 const grade=grades[0];
 const digest=headDigest(head,task.submissionSource);
 if(grade.studentUid!==head.studentUid||grade.submissionVersion!==head.currentVersion||
    grade.evidenceType!==task.submissionSource||grade.submissionId!==hash(head.schoolId,task.taskId,head.studentUid)||
    !digest||grade.submissionDigest!==digest)return "unknown";
 return grade.status==="draft"?"draftGrades":grade.status==="published"?"published":"unknown";
}
async function teacherWorkload({db,ctx,prefix,tasks,assignmentKey,now=Date.now()}){
 const kind="teacher";
 if(ctx.platformOverride||!ctx.roles.includes("teacher"))return limited(ctx,kind,now,"unavailable");
 const relevant=tasks.filter(task=>task.schoolId===ctx.schoolId&&
  (task.reviewerUid||task.ownerUid)===ctx.uid&&task.status==="deployed"&&
  !["archived","cancelled"].includes(task.lifecycle));
 const ids=[...new Set(relevant.map(task=>task.offeringId))];
 if(ids.some(id=>!validId(id))||ids.length>200)return limited(ctx,kind,now);
 const grants=await batchGet(db,ids.map(id=>db.doc(prefix+"staff_assignments/"+assignmentKey(ctx.uid,id))));
 const permitted=new Set(ids.filter((id,index)=>{
  const grant=grants[index]?.exists?grants[index].data():null;
  return grant?.schoolId===ctx.schoolId&&grant.teacherUid===ctx.uid&&grant.offeringId===id&&grant.status==="active";
 }));
 const admitted=relevant.filter(task=>permitted.has(task.offeringId));
 if(admitted.length>60)return limited(ctx,kind,now);
 const taskMap=new Map(admitted.map(task=>[task.taskId,task]));
 if(taskMap.size!==admitted.length||admitted.some(task=>!validId(task.taskId)||!collectionFor(task.submissionSource)))
  return limited(ctx,kind,now,"unavailable");
 // Batch the existing taskId queries, not all school submissions. A single
 // bounded read budget covers every task and source, including grades.
 const headRows=[],gradeRows=[];let read=0;
 const groups=new Map();
 for(const task of admitted){
  const name=collectionFor(task.submissionSource);
  if(!groups.has(name))groups.set(name,[]);
  groups.get(name).push(task.taskId);
 }
 groups.set("student_grades",admitted.map(task=>task.taskId));
 for(const [name,taskIds] of groups)for(let offset=0;offset<taskIds.length;offset+=20){
  const remaining=1800-read;
  if(remaining<=0)return limited(ctx,kind,now);
  const snap=await db.collection(prefix+name).where("taskId","in",taskIds.slice(offset,offset+20)).select(...recordFields).limit(remaining+1).get();
  if(snap.size>remaining)return limited(ctx,kind,now);
  read+=snap.size;
  const target=name==="student_grades"?gradeRows:headRows;
  target.push(...snap.docs.map(doc=>({doc,name})));
 }
 const personIds=[...new Set(headRows.concat(gradeRows).map(({doc})=>doc.data().personId))];
 if(personIds.some(id=>!validId(id)))return limited(ctx,kind,now,"unavailable");
 const persons=await batchGet(db,personIds.map(id=>db.doc(prefix+"people/"+id)),["schoolId","kind","authUid","previousAuthUids"]);
 const people=new Map(personIds.map((id,index)=>[id,persons[index]?.exists?persons[index].data():null]));
 const heads=new Map(),grades=new Map();
 for(const [rows,map] of [[headRows,heads],[gradeRows,grades]])for(const {doc,name} of rows){
  const data=doc.data(),task=taskMap.get(data.taskId),person=people.get(data.personId);
  // No malformed or foreign document contributes even to an aggregate. Treat
  // inconsistent coverage as unavailable rather than inventing missing work.
  if(!task||!person||person.schoolId!==ctx.schoolId||person.kind!=="student"||
    !validId(person.authUid)||!validId(data.personId)||
    (name==="student_grades"?!exactGrade(doc,task,data.personId,ctx.schoolId,person,person.authUid):
     name!==collectionFor(task.submissionSource)||!exactHead(doc,task,data.personId,ctx.schoolId,person,person.authUid)))
    return limited(ctx,kind,now,"unavailable");
  const key=task.taskId+"::"+data.personId;
  if(!map.has(key))map.set(key,[]);
  map.get(key).push(data);
 }
 const counts={ungraded:0,draftGrades:0,published:0,revisionRequested:0,unknown:0};
 for(const [key,rows] of heads){
  if(rows.length!==1){counts.unknown++;continue;}
  counts[classifyTeacherSubmission(taskMap.get(rows[0].taskId),rows[0],grades.get(key)||[])]++;
 }
 // Orphan historical grades aren't automatically outstanding work.
 for(const [key,rows] of grades)if(!heads.has(key)&&rows.some(row=>row.status==="draft"))counts.unknown++;
 return {schoolId:ctx.schoolId,kind,status:"ready",asOf:now,taskCount:admitted.length,
  counts,unassignedTaskCount:relevant.length-admitted.length};
}
module.exports={studentWorkload,teacherWorkload,classifyStudentTask,classifyTeacherSubmission};
