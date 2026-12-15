"use strict";
/** Curriculum annotations of frozen school assessments; never writes grades or assessment content. */
const {createHash}=require("node:crypto");
const {getSchoolContext,TenantAccessError}=require("./tenant-access.js");
const {requireReviewRole}=require("./school-planning-review.js");
const {authorizeCoordinator}=require("./school-planning-coordinators.js");
const {mapKey,canonicalSelection}=require("./school-curriculum-alignment.js");
const interventions=require("./school-curriculum-interventions.js");
const ACTIONS=new Set([...interventions.CASE_ACTIONS,"get_assessment_alignment","save_assessment_alignment","assessment_alignment_history","get_assessment_competency_evidence","list_class_assessment_alignment","get_class_mastery","save_mastery_policy"]);
const deny=(code,message)=>{throw new TenantAccessError(code,message);};
const hash=value=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
function id(v){if(typeof v!=="string"||!/^[-A-Za-z0-9_]{1,330}$/.test(v))deny("invalid-argument","Choose a verified school record.");return v;}
function active(doc,schoolId){return doc.exists&&doc.data().schoolId===schoolId&&doc.data().status==="active";}
function rubricOf(task){
 if(!Array.isArray(task.rubric)||!task.rubric.length||task.rubric.length>100)deny("failed-precondition","A saved deployed rubric is required.");
 return task.rubric.map((r,index)=>{
  if(typeof r.name!=="string"||!r.name.trim()||!Number.isFinite(Number(r.points))||Number(r.points)<=0)deny("failed-precondition","The deployed rubric is invalid.");
  return {index,name:r.name,maximum:Number(r.points)};
 });
}
function rubricIdentity(task){return hash([task.blueprintId||null,task.blueprintRevision||null,task.title||"",task.instructions||"",task.description||"",task.assessmentType||"",task.personalizedTask?.poolFingerprint||null,rubricOf(task)]);}
function canonicalMappings(input,publication,rubric){
 if(!Array.isArray(input)||input.length>rubric.length)deny("invalid-argument","Select at most one competency per rubric criterion.");
 const seen=new Set();
 return input.map(row=>{
  const i=row?.criterionIndex;
  if(!Number.isSafeInteger(i)||!rubric[i]||seen.has(i))deny("invalid-argument","Choose each deployed rubric criterion at most once.");
  seen.add(i);
  const selected=canonicalSelection({mapId:publication.mapId,version:publication.version,selections:[{unitId:row.unitId,code:row.code}]},publication).selections[0];
  return {criterionIndex:i,unitId:selected.unitId,code:selected.code,description:selected.description,week:selected.week,unitTitle:selected.unitTitle};
 }).sort((a,b)=>a.criterionIndex-b.criterionIndex);
}
function eligibleGrade(g,task,rubric,schoolId,taskId){
 if(g.schoolId!==schoolId||g.taskId!==taskId||g.offeringId!==task.offeringId||g.status!=="published")return false;
 if(g.gradeSchema!=="rubric_v1"||g.legacyScalarConvertedAt||g.migration||g.evidenceType!==task.submissionSource||!g.personId||!g.studentUid||!g.submissionId||!Number.isSafeInteger(g.submissionVersion)||g.submissionVersion<1||typeof g.submissionDigest!=="string"||!g.submissionDigest||!Number.isSafeInteger(g.revision)||g.revision<1)return false;
 if(!Array.isArray(g.criteria)||g.criteria.length!==rubric.length||g.pending!==0)return false;
 const near=(a,b)=>typeof a==="number"&&Number.isFinite(a)&&Math.abs(a-b)<0.000001;
 if(!g.criteria.every((c,i)=>c.name===rubric[i].name&&near(c.maximum,rubric[i].maximum)&&c.pendingPoints===0&&typeof c.awardedPoints==="number"&&Number.isFinite(c.awardedPoints)&&c.awardedPoints>=0&&c.awardedPoints<=c.maximum+0.000001))return false;
 return near(g.awarded,g.criteria.reduce((s,c)=>s+c.awardedPoints,0))&&near(g.total,rubric.reduce((s,c)=>s+c.maximum,0));
}
function summarizeEvidence({grades,task,taskId,schoolId,alignment}){
 const rubric=rubricOf(task),published=grades.filter(g=>g.schoolId===schoolId&&g.taskId===taskId&&g.offeringId===task.offeringId&&g.status==="published");
 const counts=new Map();for(const g of published)if(g.personId)counts.set(g.personId,(counts.get(g.personId)||0)+1);
 // Never choose between duplicate person/account grade rows without authoritative reconciliation.
 const valid=published.filter(g=>counts.get(g.personId)===1&&eligibleGrade(g,task,rubric,schoolId,taskId));
 const groups=new Map();
 for(const link of alignment.mappings){
  const key=JSON.stringify([link.unitId,link.code]),criterion=rubric[link.criterionIndex];
  if(!criterion)continue;
  let group=groups.get(key);if(!group){group={unitId:link.unitId,code:link.code,description:link.description,criteria:0,awarded:0,possible:0,gradeCount:valid.length};groups.set(key,group);}
  group.criteria++;group.possible+=criterion.maximum*valid.length;
  for(const g of valid)group.awarded+=g.criteria[link.criterionIndex].awardedPoints;
 }
 return {publishedRows:published.length,eligibleRows:valid.length,excludedRows:published.length-valid.length,unpublishedRows:grades.filter(g=>g.schoolId===schoolId&&g.taskId===taskId&&g.offeringId===task.offeringId&&g.status==="draft").length,competencies:[...groups.values()]};
}
function view(doc){const d=doc.data();return {...d,updatedAt:d.updatedAt?.toMillis?.()||null,createdAt:d.createdAt?.toMillis?.()||null,archivedAt:d.archivedAt?.toMillis?.()||null};}
async function handleAssessmentAlignment({db,request,FieldValue}){
 const input=request.data||{},action=input.action,mode=input.scope==="school"?"school":input.scope==="coordinator"?"coordinator":"teacher",role=mode==="school"?"school_admin":"teacher";
 const ctx=await getSchoolContext({db,request,schoolId:input.schoolId,roles:[role]}),prefix="schools/"+ctx.schoolId+"/",taskId=(["list_class_assessment_alignment","get_class_mastery","save_mastery_policy"].includes(action)||interventions.CASE_ACTIONS.has(action))?null:id(input.taskId);
 if(interventions.CASE_ACTIONS.has(action)&&action!=="list_interventions"&&mode!=="teacher")deny("permission-denied","Only an assigned teacher can inspect or manage individual instructional follow-up.");
 if(action==="save_mastery_policy"&&mode!=="school")deny("permission-denied","School administration is required to configure mastery indicators.");
 if(action==="save_assessment_alignment"&&mode!=="teacher")deny("permission-denied","Only the responsible teacher can annotate the deployed assessment.");
 return db.runTransaction(async tx=>{
  const [school,member,taskDoc]=await Promise.all([tx.get(db.doc("platform_schools/"+ctx.schoolId)),tx.get(db.doc(prefix+"memberships/"+ctx.uid)),taskId?tx.get(db.doc(prefix+"assessments/"+taskId)):Promise.resolve(null)]);
  requireReviewRole(school.data(),member.data(),ctx.schoolId,role);
  const task=taskDoc?.data();
  if(taskId&&(!task||task.schoolId!==ctx.schoolId||task.status!=="deployed"||task.lifecycle==="cancelled"||!["studio","github","text","link"].includes(task.submissionSource)))deny("not-found","School assessment unavailable.");
  const offeringId=taskId?id(task.offeringId):id(input.offeringId);
  const offering=await tx.get(db.doc(prefix+"course_offerings/"+offeringId)),o=offering.data();
  if(!active(offering,ctx.schoolId)||task&&["yearId","termId","subjectId","sectionId"].some(k=>task[k]!==o[k]))deny("failed-precondition","Assessment class context is unavailable.");
  const scope={programId:id(o.programId),subjectId:id(o.subjectId),yearId:id(o.yearId),termId:id(o.termId)};
  if(mode==="coordinator")await authorizeCoordinator({tx,db,ctx,scope});
  if(mode==="teacher"){
   const grant=await tx.get(db.doc(prefix+"staff_assignments/"+hash([ctx.uid,offeringId]))),a=grant.data();
   if(!active(grant,ctx.schoolId)||a.teacherUid!==ctx.uid||a.offeringId!==offeringId||["yearId","termId","subjectId","sectionId","programId"].some(k=>a[k]&&a[k]!==o[k])||task&&(task.reviewerUid||task.ownerUid)!==ctx.uid)deny("permission-denied","Current responsible teaching assignment required.");
  }
  const [section,program,subject,year,term]=await Promise.all([tx.get(db.doc(prefix+"sections/"+id(o.sectionId))),tx.get(db.doc(prefix+"academic_programs/"+scope.programId)),tx.get(db.doc(prefix+"subjects/"+scope.subjectId)),tx.get(db.doc(prefix+"academic_years/"+scope.yearId)),tx.get(db.doc(prefix+"terms/"+scope.termId))]);
  if(![section,program,subject,year,term].every(d=>active(d,ctx.schoolId))||section.data().programId!==scope.programId||term.data().programId!==scope.programId||term.data().yearId!==scope.yearId)deny("failed-precondition","Academic structure is unavailable.");
  scope.gradeLevel=String(section.data().gradeLevel||"").trim();
  const mapId=mapKey(scope),mapRef=db.doc(prefix+"curriculum_maps/"+mapId),head=(await tx.get(mapRef)).data(),publishedVersion=head?.publishedVersion||0;
  if(head&&(head.schoolId!==ctx.schoolId||head.mapId!==mapId||mapKey(head.scope)!==mapId))deny("failed-precondition","Curriculum identity is inconsistent.");
  async function publication(version){
   if(!Number.isSafeInteger(version)||version<1||version>publishedVersion)deny("failed-precondition","Select an available published curriculum version.");
   const data=(await tx.get(mapRef.collection("versions").doc(String(version)))).data();
   if(!data||data.schoolId!==ctx.schoolId||data.mapId!==mapId||data.version!==version||mapKey(data.scope)!==mapId)deny("failed-precondition","Published curriculum is unavailable.");
   return data;
  }
  const links=db.collection(prefix+"assessment_curriculum_links");
  const cases=db.collection(prefix+"curriculum_interventions");
  async function currentPeople(){
   const enrollments=await tx.get(db.collection(prefix+"enrollments").where("offeringId","==",offeringId).select("schoolId","offeringId","personId","status").limit(201));
   if(enrollments.size>200)return null;
   const counts=new Map();
   for(const d of enrollments.docs){const e=d.data();if(e.schoolId===ctx.schoolId&&e.offeringId===offeringId&&e.status==="active"&&typeof e.personId==="string"&&/^[-A-Za-z0-9_]{1,128}$/.test(e.personId))counts.set(e.personId,(counts.get(e.personId)||0)+1);}
   const peopleDocs=await Promise.all([...counts].filter(([,count])=>count===1).map(([personId])=>tx.get(db.doc(prefix+"people/"+personId))));
   const people=peopleDocs.filter(d=>active(d,ctx.schoolId)&&d.data().kind==="student").map(d=>({personId:d.id,name:String(d.data().displayName||"Student").slice(0,180),authUid:d.data().authUid||"",previousAuthUids:d.data().previousAuthUids||[]}));
   return {people,unresolved:enrollments.docs.filter(d=>d.data().schoolId===ctx.schoolId&&d.data().offeringId===offeringId&&d.data().status==="active").length-people.length};
  }
  const caseValid=row=>row&&row.schoolId===ctx.schoolId&&row.offeringId===offeringId&&row.mapId===mapId;
  async function ownedCase(){
   const ref=cases.doc(id(input.interventionId)),doc=await tx.get(ref),row=doc.data();
   if(!caseValid(row)||row.ownerUid!==ctx.uid)deny("not-found","Your instructional follow-up record is unavailable.");
   if(ref.id!==interventions.caseId(offeringId,row.personId,row.mapId,row.version,row.unitId,row.code))deny("failed-precondition","Intervention identity is inconsistent.");
   const roster=await currentPeople();
   if(!roster||!roster.people.some(p=>p.personId===row.personId))deny("failed-precondition","The learner is not in the verified current class roster.");
   return {ref,doc,row,roster};
  }
  function writeCase(ref,prior,patch){
   const now=FieldValue.serverTimestamp(),next={...prior,...patch,revision:prior.revision+1,updatedAt:now,updatedBy:ctx.uid};
   tx.create(ref.collection("revisions").doc(String(prior.revision)),{...prior,archivedAt:now});tx.set(ref,next);
   tx.create(db.collection(prefix+"planning_audit").doc(),{schoolId:ctx.schoolId,offeringId,interventionId:ref.id,actorUid:ctx.uid,action:"curriculum_intervention_"+(input.transition||"new_cycle"),revision:next.revision,createdAt:now});
   return {interventionId:ref.id,revision:next.revision,status:next.status};
  }
  if(action==="list_interventions"){
   const base=cases.where("offeringId","==",offeringId),query=mode==="teacher"?(input.summaryOnly===true?base.select("schoolId","offeringId","mapId","version","status","ownerUid","personId"):base):base.select("schoolId","offeringId","mapId","version","status");
   const rows=await tx.get(query.limit(501));
   if(rows.size>500)return {limited:true,publishedVersion};
   const valid=rows.docs.filter(d=>caseValid(d.data()));
   if(mode!=="teacher")return {publishedVersion,summary:interventions.summary(valid.map(d=>d.data()),publishedVersion)};
   const roster=await currentPeople();if(!roster)return {limited:true,publishedVersion};
   const names=new Map(roster.people.map(p=>[p.personId,p.name]));
   const owned=valid.filter(d=>d.data().ownerUid===ctx.uid&&names.has(d.data().personId));
   if(input.summaryOnly===true)return {publishedVersion,summary:interventions.summary(owned.map(d=>d.data()),publishedVersion),unavailableCount:valid.length-owned.length};
   return {publishedVersion,summary:interventions.summary(owned.map(d=>d.data()),publishedVersion),records:owned.map(d=>({...interventions.view(d),studentName:names.get(d.data().personId)})).sort((a,b)=>b.updatedAt-a.updatedAt),unavailableCount:valid.length-owned.length};
  }
  if(action==="intervention_history"){
   const {ref,row}=await ownedCase(),snap=await tx.get(ref.collection("revisions").limit(101));
   if(snap.size>100)return {limited:true,entries:[]};
   return {entries:snap.docs.filter(d=>caseValid(d.data())&&d.data().ownerUid===ctx.uid&&d.data().personId===row.personId&&d.data().version===row.version).map(d=>({...interventions.view(d),interventionId:ref.id})).sort((a,b)=>b.revision-a.revision)};
  }
  if(action==="update_intervention"&&input.transition!=="close"){
   const {ref,row}=await ownedCase();
   if(!Number.isSafeInteger(input.expectedRevision)||input.expectedRevision!==row.revision)deny("failed-precondition","Intervention changed. Refresh before continuing.");
   if(row.version!==publishedVersion&&input.transition!=="cancel")deny("failed-precondition","This intervention belongs to an older curriculum. Cancel or retain it for history.");
   const patch=interventions.transition(row,input,null,{revision:0},Date.now());
   if(input.transition==="delivered")patch.deliveredAt=FieldValue.serverTimestamp();
   return writeCase(ref,row,patch);
  }
  if(action==="get_class_mastery"||action==="save_mastery_policy"||interventions.CASE_ACTIONS.has(action)){
   // Lazy import keeps the reusable assessment validation helpers authoritative.
   const {validatePolicy,DEFAULT_POLICY,buildReport}=require("./school-competency-mastery.js");
   const policyRef=db.doc(prefix+"private_config/curriculum_mastery"),policyDoc=await tx.get(policyRef),saved=policyDoc.data();
   if(saved&&saved.schoolId!==ctx.schoolId)deny("failed-precondition","Mastery policy identity is inconsistent.");
   const policy={...(saved?validatePolicy(saved):DEFAULT_POLICY),revision:saved?.revision||0};
   if(action==="save_mastery_policy"){
    if(!Number.isSafeInteger(input.expectedRevision)||input.expectedRevision!==policy.revision)deny("failed-precondition","Policy changed. Refresh before saving.");
    const next=validatePolicy(input.policy),reason=typeof input.reason==="string"?input.reason.trim():"";
    if(!reason||reason.length>500)deny("invalid-argument","Record a short reason for this school-wide policy change.");
    if(saved&&Object.keys(next).every(k=>next[k]===policy[k]))return {policy,unchanged:true};
    const now=FieldValue.serverTimestamp(),revision=policy.revision+1;
    if(saved)tx.create(policyRef.collection("revisions").doc(String(policy.revision)),{...saved,archivedAt:now});
    tx.set(policyRef,{schoolId:ctx.schoolId,...next,revision,updatedBy:ctx.uid,updatedAt:now,reason});
    tx.create(db.collection(prefix+"planning_audit").doc(),{schoolId:ctx.schoolId,actorUid:ctx.uid,action:"curriculum_mastery_policy_saved",revision,reason,createdAt:now});
    return {policy:{...next,revision}};
   }
   const closing=action==="update_intervention"?await ownedCase():null;
   if(closing&&(!Number.isSafeInteger(input.expectedRevision)||input.expectedRevision!==closing.row.revision||closing.row.version!==publishedVersion))deny("failed-precondition","Intervention or curriculum changed. Refresh before closing.");
   const personId=closing?closing.row.personId:input.personId?id(input.personId):null;
   if(personId&&mode!=="teacher")deny("permission-denied","Individual competency details are limited to assigned teachers.");
   if(!publishedVersion)return {policy,publishedVersion,report:null};
   const p=await publication(publishedVersion);
   const [roster,taskDocs,mappingDocs,gradeDocs]=await Promise.all([
    closing?Promise.resolve(closing.roster):currentPeople(),
    tx.get(db.collection(prefix+"assessments").where("offeringId","==",offeringId).select("schoolId","offeringId","yearId","termId","subjectId","sectionId","status","lifecycle","published","reviewerUid","ownerUid","submissionSource","blueprintId","blueprintRevision","title","instructions","description","assessmentType","personalizedTask.poolFingerprint","rubric").limit(201)),
    tx.get(links.where("offeringId","==",offeringId).limit(201)),
    tx.get(db.collection(prefix+"student_grades").where("offeringId","==",offeringId).select("schoolId","taskId","offeringId","personId","studentUid","status","gradeSchema","legacyScalarConvertedAt","migration","evidenceType","submissionId","submissionVersion","submissionDigest","revision","criteria","pending","awarded","total","publishedAt").limit(4001))
   ]);
   if(!roster||taskDocs.size>200||mappingDocs.size>200||gradeDocs.size>4000)return {policy,publishedVersion,report:null,limited:true};
   const people=roster.people;
   if(personId&&!people.some(p=>p.personId===personId))deny("not-found","Student is not in the verified current class roster.");
   const alignments=new Map(mappingDocs.docs.map(d=>[d.id,d.data()]));
   const tasks=taskDocs.docs.filter(d=>{const t=d.data();return t.schoolId===ctx.schoolId&&t.offeringId===offeringId&&t.status==="deployed"&&t.lifecycle!=="cancelled"&&["studio","github","text","link"].includes(t.submissionSource)&&["yearId","termId","subjectId","sectionId"].every(k=>t[k]===o[k])&&(mode!=="teacher"||(t.reviewerUid||t.ownerUid)===ctx.uid);}).map(d=>({taskId:d.id,task:d.data(),alignment:alignments.get(d.id)}));
   const asOf=Date.now(),group=action==="get_remediation_group"||action==="plan_interventions";
   const chosen=closing?{unitId:closing.row.unitId,code:closing.row.code}:group?{unitId:id(input.unitId),code:typeof input.code==="string"?input.code:""}:null;
   if(chosen&&!p.content.units.some(u=>u.unitId===chosen.unitId&&u.competencies.some(c=>c.code===chosen.code)))deny("invalid-argument","Select a competency occurrence from the current official publication.");
   const report=buildReport({publication:p,policy,people,tasks,grades:gradeDocs.docs.map(d=>d.data()),schoolId:ctx.schoolId,offeringId,asOf,personId,groupOccurrence:group?chosen:null});
   if(closing){
    const indicator=report.competencies.find(c=>c.unitId===chosen.unitId&&c.code===chosen.code);
    return writeCase(closing.ref,closing.row,interventions.transition(closing.row,input,indicator,policy,asOf));
   }
   if(group){
    const unit=report.competencies[0],learners=unit.learners;
    const snapshot=await tx.get(cases.where("offeringId","==",offeringId).limit(501));
    if(snapshot.size>500)return {limited:true,publishedVersion};
    const existing=new Map(snapshot.docs.filter(d=>caseValid(d.data())&&d.data().version===publishedVersion&&d.data().unitId===chosen.unitId&&d.data().code===chosen.code).map(d=>[d.id,d.data()]));
    const signature=learner=>hash([publishedVersion,policy.revision,learner.status,learner.evidence.map(e=>[e.taskId,e.gradeRevision,e.mappingRevision,e.publishedAt])]);
    if(action==="get_remediation_group"){
     return {publishedVersion,policy,competency:{unitId:unit.unitId,code:unit.code,description:unit.description},learners:learners.map(l=>{
      const key=interventions.caseId(offeringId,l.personId,mapId,publishedVersion,chosen.unitId,chosen.code),prior=existing.get(key);
      return {personId:l.personId,name:l.name,status:l.status,assessmentCount:l.assessments,average:l.average,recommendation:interventions.recommendation(l.status,unit.mapped),signature:signature(l),existing:prior?{status:prior.status,revision:prior.revision,owned:prior.ownerUid===ctx.uid}:null};
     }).sort((a,b)=>a.name.localeCompare(b.name))};
    }
    if(input.expectedVersion!==publishedVersion||input.expectedPolicyRevision!==policy.revision)deny("failed-precondition","Curriculum or school policy changed. Refresh the group before planning.");
    const plan=interventions.cleanPlan(input),selection=input.learners;
    if(!Array.isArray(selection)||!selection.length||selection.length>30)deny("invalid-argument","Choose 1–30 learners per instructional group.");
    const seen=new Set(),prepared=[];
    for(const item of selection){
     const pid=id(item?.personId),l=learners.find(l=>l.personId===pid);
     if(!l||seen.has(pid))deny("invalid-argument","Select each verified current learner at most once.");
     seen.add(pid);
     if(item.signature!==signature(l))deny("failed-precondition","Published evidence changed. Refresh the learner group before saving.");
     const key=interventions.caseId(offeringId,pid,mapId,publishedVersion,chosen.unitId,chosen.code),ref=cases.doc(key),prior=existing.get(key);
     if(prior&&(prior.ownerUid!==ctx.uid||interventions.OPEN.has(prior.status)))deny("failed-precondition","A current follow-up already exists for a selected learner or is owned by another teacher.");
     if(!Number.isSafeInteger(item.expectedRevision)||item.expectedRevision!==(prior?.revision||0))deny("failed-precondition","Intervention changed. Refresh the group.");
     const baseline=interventions.baselineFor(l,policy,asOf),now=FieldValue.serverTimestamp();
     const patch={schoolId:ctx.schoolId,offeringId,personId:pid,mapId,version:publishedVersion,unitId:chosen.unitId,code:chosen.code,description:unit.description,ownerUid:ctx.uid,...plan,frequency:plan.frequency??null,status:"planned",baseline,cycle:(prior?.cycle||0)+1,deliveredAt:null,deliveryNote:null,closureType:null,reviewNote:null,reviewEvidence:[],reviewPolicyRevision:null,reviewAsOf:null,createdAt:now};
     prepared.push({ref,prior,patch});
    }
    const results=[];
    for(const {ref,prior,patch} of prepared){
     if(prior){results.push(writeCase(ref,prior,patch));continue;}
     tx.create(ref,{...patch,revision:1,updatedAt:patch.createdAt,updatedBy:ctx.uid});
     tx.create(db.collection(prefix+"planning_audit").doc(),{schoolId:ctx.schoolId,offeringId,interventionId:ref.id,actorUid:ctx.uid,action:"curriculum_intervention_planned",revision:1,createdAt:patch.createdAt});
     results.push({interventionId:ref.id,revision:1,status:"planned"});
    }
    return {results};
   }
   return {policy,publishedVersion,report,unresolvedRosterRows:roster.unresolved,...(mode==="teacher"?{students:people.map(({personId,name})=>({personId,name})).sort((a,b)=>a.name.localeCompare(b.name))}:{})};
  }
  if(action==="list_class_assessment_alignment"){
   const tasks=await tx.get(db.collection(prefix+"assessments").where("offeringId","==",offeringId).select("schoolId","offeringId","status","lifecycle","title","reviewerUid","ownerUid","published","yearId","termId","subjectId","sectionId").limit(201));
   if(tasks.size>200)return {limited:true,publishedVersion,assessments:[]};
   const mappingDocs=await tx.get(links.where("offeringId","==",offeringId).select("schoolId","offeringId","mapId","version","mappings","revision").limit(201));
   if(mappingDocs.size>200)return {limited:true,publishedVersion,assessments:[]};
   const byTask=new Map(mappingDocs.docs.filter(d=>d.data().schoolId===ctx.schoolId&&d.data().offeringId===offeringId).map(d=>[d.id,d.data()]));
   return {publishedVersion,assessments:tasks.docs.filter(d=>{const t=d.data();return t.schoolId===ctx.schoolId&&t.offeringId===offeringId&&t.status==="deployed"&&t.lifecycle!=="cancelled"&&["yearId","termId","subjectId","sectionId"].every(k=>t[k]===o[k])&&(mode!=="teacher"||(t.reviewerUid||t.ownerUid)===ctx.uid);}).map(d=>{const t=d.data(),a=byTask.get(d.id);return {taskId:d.id,title:t.title||"Assessment",published:t.published===true,lifecycle:t.lifecycle||"active",mappedCriteria:a?.mappings?.length||0,version:a?.version||null,currentVersion:a?.mapId===mapId&&a?.version===publishedVersion};})};
  }
  const rubric=rubricOf(task),fingerprint=rubricIdentity(task),ref=links.doc(taskId),doc=await tx.get(ref),prior=doc.data();
  if(prior&&(prior.schoolId!==ctx.schoolId||prior.taskId!==taskId||prior.offeringId!==offeringId||prior.mapId!==mapId))deny("failed-precondition","Assessment mapping context changed.");
  const stale=Boolean(prior&&prior.rubricFingerprint!==fingerprint);
  if(action==="get_assessment_alignment"){
   const requested=input.version??prior?.version??publishedVersion,p=requested?await publication(requested):null;
   return {taskId,offeringId,title:task.title,rubric,blueprintRevision:task.blueprintRevision||null,rubricFingerprint:fingerprint,publishedVersion,publication:p?{mapId,version:p.version,content:p.content}:null,alignment:prior?view(doc):null,stale,assessmentPublished:task.published===true,canEdit:mode==="teacher"&&task.lifecycle!=="archived"};
  }
  if(action==="assessment_alignment_history"){
   const history=await tx.get(ref.collection("revisions").limit(101));
   if(history.size>100)return {limited:true,entries:[]};
   return {entries:history.docs.filter(d=>d.data().schoolId===ctx.schoolId&&d.data().taskId===taskId&&d.data().offeringId===offeringId).map(view).sort((a,b)=>b.revision-a.revision)};
  }
  if(action==="get_assessment_competency_evidence"){
   if(!prior?.mappings?.length||stale)return {evidence:null,stale};
   const grades=await tx.get(db.collection(prefix+"student_grades").where("taskId","==",taskId).select("schoolId","taskId","offeringId","personId","studentUid","status","gradeSchema","legacyScalarConvertedAt","migration","evidenceType","submissionId","submissionVersion","submissionDigest","revision","criteria","pending","awarded","total").limit(501));
   if(grades.size>500)return {evidence:null,limited:true};
   return {version:prior.version,mappingRevision:prior.revision,retrospective:prior.retrospective,currentVersion:prior.version===publishedVersion,evidence:summarizeEvidence({grades:grades.docs.map(d=>d.data()),task,taskId,schoolId:ctx.schoolId,alignment:prior})};
  }
  if(action!=="save_assessment_alignment")deny("invalid-argument","Unknown assessment curriculum action.");
  if(task.lifecycle==="archived")deny("failed-precondition","Restore the assessment before editing alignment.");
  if(!Number.isSafeInteger(input.expectedRevision)||input.expectedRevision!==(prior?.revision||0)||input.rubricFingerprint!==fingerprint)deny("failed-precondition","Assessment or alignment changed. Refresh before saving.");
  const p=await publication(input.version),mappings=canonicalMappings(input.mappings,p,rubric);
  if(!prior&&!mappings.length)deny("invalid-argument","Select at least one criterion to link.");
  if(prior&&!stale&&prior.version===p.version&&JSON.stringify(prior.mappings)===JSON.stringify(mappings))return {revision:prior.revision,unchanged:true};
  const existingGrades=await tx.get(db.collection(prefix+"student_grades").where("taskId","==",taskId).limit(1));
  const retrospective=Boolean(prior?.retrospective||task.published===true||existingGrades.size>0);
  const reason=input.reason??"";
  if(typeof reason!=="string"||reason.length>1000||retrospective&&(!reason.trim()||input.confirmRetrospective!==true))deny("failed-precondition","Acknowledge retrospective mapping and provide a short reason. Existing scores remain unchanged.");
  const now=FieldValue.serverTimestamp(),next={schoolId:ctx.schoolId,taskId,offeringId,mapId,version:p.version,rubricFingerprint:fingerprint,blueprintRevision:task.blueprintRevision||null,mappings,retrospective,reason:reason.trim(),revision:(prior?.revision||0)+1,updatedBy:ctx.uid,createdAt:prior?.createdAt||now,updatedAt:now};
  if(prior){tx.create(ref.collection("revisions").doc(String(prior.revision)),{...prior,archivedAt:now});tx.set(ref,next);}else tx.create(ref,next);
  tx.create(db.collection(prefix+"planning_audit").doc(),{schoolId:ctx.schoolId,taskId,offeringId,actorUid:ctx.uid,action:"assessment_curriculum_alignment_saved",revision:next.revision,version:p.version,retrospective,createdAt:now});
  return {revision:next.revision,retrospective};
 });
}
module.exports={ACTIONS,handleAssessmentAlignment,rubricOf,rubricIdentity,canonicalMappings,eligibleGrade,summarizeEvidence};
