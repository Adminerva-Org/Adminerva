"use strict";
const {projectPublishedSchoolGrades}=require("./published-assessment-score.js");
/**
 * School-scoped Class Record.
 *
 * Class Record is a consolidation layer, not another grading engine:
 * - manual columns are entered here;
 * - school assessment columns project only published V4 Gradebook results;
 * - the MCS compatibility bridge can project published legacy/schema-v3
 *   Personalized Studio grades while that legacy assessment system is active;
 * - verified historical assessments project original published grades even after cutover.
 *
 * Linked grades are corrected/published in their owning grading workflow.
 */
const {FieldValue,FieldPath}=require("firebase-admin/firestore");
const {createHash}=require("node:crypto");
const {settingsCoreKey,pinnedComputationEvidence,storedComputationEvidenceMatches,computationEvidenceSetMatches}=require("./school-grade-computation-evidence.js");
const {exactComputationReceipt,exactStudentComputationReceipt}=require("./school-exact-computation-receipt.js");
const {actions:exactSchemeActions,exactSchemeOperation,readApprovedExactCandidate,validHead:validExactCandidateHead}=require("./school-exact-grading-policy.js");
const {normalizeAcademicTable,lookupAcademicTable,exactWeightedPercentage,exactGradeEvidence,exactGradeEvidenceMatches}=require("./school-academic-transmutation.js");
const {getSchoolContext,TenantAccessError}=require("./tenant-access.js");
const {rowKey,checkId}=require("./school-academics.js");
const {HISTORICAL_SOURCE,historicalMapping,mappingMatches,historicalPublishedGrades,historicalSections,historicalSubjectMatches,verifiedHistoricalSectionMapping,resolveHistoricalRoster,readOfficialClassRoster,validOrigin,historicalManualScore,historicalManualEligible}=require("./school-class-record-historical.js");
const {custodyRef,validCustody,authorizedTeacherCustody,historicalCustodianRecord,originalOwnerUid,normalized,identityOnlyCustody,custodyMaximum}=require("./school-legacy-custody.js");

const {originalReceipt,originalActivityGrade}=require("./school-legacy-recovery-sources.js");
const {findGradeBackedOriginalSources}=require("./school-legacy-source-discovery.js");
const MAX_COLUMNS=80;
const MAX_CLASS_SIZE=100;
const MAX_SCORE=10000;
const MAX_CATEGORIES=20;
const MAX_SCORE_CELLS=MAX_COLUMNS*MAX_CLASS_SIZE;
const PERIOD_TYPES=new Set(["term","semester","quarter","trimester","custom"]);
const LEGACY_BRIDGE_SCHOOL="mcs-manila";
const SCHOOL_SOURCE="school";
const LEGACY_PERSONALIZED_SOURCE="legacy_personalized";
const CELL_STATUSES=new Set(["normal","incomplete","exempt","not_applicable"]);
const STUDENT_VISIBILITIES=new Set(["hidden","released"]);
const hash=(...values)=>createHash("sha256").update(JSON.stringify(values)).digest("hex");
const assessmentSearchWords=value=>String(value||"").toLocaleLowerCase("en")
  .replace(/[^a-z0-9]+/g," ").trim().split(/\s+/).filter(Boolean);
function matchesAssessmentTitle(query,title){
  const terms=assessmentSearchWords(query),words=assessmentSearchWords(title);
  return terms.length>0&&words.length>0&&
    terms.every(term=>words.some(word=>/^[0-9]+$/.test(term)?word===term:word.startsWith(term)));
}
function exactAssessmentSearchId(query){
  const raw=String(query||"").trim();
  const explicit=/^id\s*:/i.test(raw);
  if(!explicit&&!/^[A-Za-z0-9]{20}$/.test(raw))return "";
  const id=explicit?raw.replace(/^id\s*:\s*/i,""):raw;
  if(!/^[A-Za-z0-9_-]{1,128}$/.test(id)||/^__.*__$/.test(id))
    deny("invalid-argument","Enter a valid assessment document ID.");
  return id;
}
async function exactCustodyCandidate({db,schoolId,assessmentId,task,identities,rosterSize}){
  if(!validOrigin(task,schoolId)||originalOwnerUid(task)===null||!rosterSize||
     !identities.size||identities.size>350)return null;
  const sections=historicalSections(task);
  const identityOnly=sections.length===0;
  if(identityOnly&&(task.schemaVersion===3||task.submissionSource==="studio"||task.assessmentFormat==="studio_code"))return null;
  const ids=[...identities.keys()], sectionStudents=new Map();
  if(!identityOnly)for(let offset=0;offset<ids.length;offset+=100){
    const chunk=ids.slice(offset,offset+100);
    const docs=await db.getAll(...chunk.map(id=>db.doc("students/"+id)));
    docs.forEach((doc,index)=>{
      if(!doc.exists)return;
      const data=doc.data(),section=normalized(data?.section||data?.sectionName||data?.classSection);
      if(!sectionStudents.has(section))sectionStudents.set(section,new Set());
      sectionStudents.get(section).add(chunk[index]);
    });
  }
  const required=rosterSize===1?1:Math.max(2,Math.ceil(rosterSize/3));
  const proven=sections.filter(section=>{
    const ids=sectionStudents.get(normalized(section))||new Set();
    return new Set([...ids].map(id=>identities.get(id))).size>=required;
  });
  if(!identityOnly&&!proven.length)return null;
  const [receipts,grades,earlierReceipts,activities]=await Promise.all([
    db.collection("assessment_evidence").where("assessmentId","==",assessmentId).limit(501).get(),
    db.collection("student_grades").where("taskId","==",assessmentId).limit(501).get(),
    db.collection("student_submissions").where("assessmentId","==",assessmentId).limit(501).get(),
    db.collection("activity_grades").where("taskId","==",assessmentId).limit(501).get()
  ]);
  if([receipts,grades,earlierReceipts,activities].some(page=>page.size>=501))return null;
  const proof=new Set();
  for(const doc of receipts.docs){
    const row=doc.data();
    if(row.assessmentId===assessmentId&&row.submittedAt)proof.add(row.studentId);
  }
  for(const doc of grades.docs){
    const row=doc.data();
    if(row.taskId===assessmentId&&row.score!==undefined&&row.score!==null&&Number.isFinite(Number(row.score)))proof.add(row.studentId);
  }
  for(const doc of earlierReceipts.docs){const row=originalReceipt(doc,assessmentId);if(row)proof.add(row.studentId);}
  for(const doc of activities.docs){const row=originalActivityGrade(doc,assessmentId);if(row)proof.add(row.studentId);}
  // A teacher-owned, pre-V4 original must have actual issued evidence from
  // enough distinct verified learners. Section labels alone never disclose
  // another teacher's unpublished preparation or grant grade access.
  const neededProof=historicalCustodianRecord(task)?1:required;
  const verified=proven.filter(section=>new Set(
    [...sectionStudents.get(normalized(section))].filter(id=>proof.has(id))
      .map(id=>identities.get(id))).size>=neededProof);
  if(identityOnly){
    if(new Set(ids.filter(id=>proof.has(id)).map(id=>identities.get(id))).size<required)return null;
  }else if(!verified.length)return null;
  return {assessmentId,sectionProof:identityOnly?"assessment_student_identity":"original_deployed_section",title:String(task.title||"Historical assessment").slice(0,160),
    subject:String(task.subject||"").slice(0,120),originalSections:verified.slice(0,12),
    originalOwnerStatus:originalOwnerUid(task)?"different_account":"owner_not_recorded",
    maximum:Number.isFinite(Number(task.maxScore))&&Number(task.maxScore)>0?Number(task.maxScore):null,
    status:"ownership_review_required",canLink:false,canGrade:false};
}
function canDiscloseAssessmentSource(scope,data,schoolId,uid){
  if(!data||!schoolId||!uid)return false;
  if(scope==="school_assessment")
    return data.schoolId===schoolId&&
      (data.ownerUid===uid||data.reviewerUid===uid);
  if(scope==="imported_blueprint")
    return data.schoolId===schoolId&&data.ownerUid===uid;
  if(scope==="original_assessment")
    return originalOwnerUid(data)===uid&&validOrigin(data,schoolId);
  return false;
}


/**
 * Some October 2026 Repository Management assessments preceded ownerUid,
 * schemaVersion, sectionIds and maxScore. They must not be silently assigned
 * to a teacher. A limited source-title diagnostic may reveal an *already
 * deployed* legacy task only when this offering has verified original student
 * identities in the original section. This is NOT a permission to grade/link.
 */
function legacyRepositoryDeploymentSections(data){
  const raw=[
    ...(Array.isArray(data?.deployments)?data.deployments.map(item=>item?.section):[]),
    ...(Array.isArray(data?.targetSections)?data.targetSections:[])
  ];
  const sections=new Map();
  for(const section of raw){
    if(typeof section!=="string"||!section.trim()||section.trim().length>160)continue;
    const normalized=section.trim().toLocaleLowerCase("en").replace(/\s+/g," ");
    if(!sections.has(normalized))sections.set(normalized,section.trim());
  }
  return [...sections.values()];
}
function legacyRepositoryMetadataCandidate({
  task,schoolId,titleQuery,originalSectionPeople,rosterSize,currentTeacherUid
}){
  if(!validOrigin(task,schoolId)||task?.ownerUid===currentTeacherUid||
     (task?.ownerUid!==undefined&&task?.ownerUid!==null&&
       typeof task.ownerUid!=="string"))return null;
  if(!matchesAssessmentTitle(titleQuery,task.title)||task.schemaVersion===2||
     task.schemaVersion===3)return null;
  // An undeployed teacher preparation resource remains private.
  const sections=legacyRepositoryDeploymentSections(task);
  const required=rosterSize===1?1:2;
  const proven=sections.filter(section=>{
    const key=section.trim().toLocaleLowerCase("en").replace(/\s+/g," ");
    return (originalSectionPeople.get(key)?.size||0)>=required;
  });
  if(!proven.length)return null;
  return {
    title:String(task.title||"").trim().slice(0,160),
    subject:String(task.subject||"").trim().slice(0,120),
    originalSections:proven.slice(0,12),
    originalOwnerStatus:typeof task.ownerUid==="string"&&task.ownerUid.trim()?
      "different_account":"owner_not_recorded",
    maximum:Number.isFinite(Number(task.maxScore))&&Number(task.maxScore)>0?
      Number(task.maxScore):null
  };
}

function deny(code,message){throw new TenantAccessError(code,message)}
function text(value,label,max){
  const clean=String(value||"").trim();
  if(!clean||clean.length>max)
    deny("invalid-argument",label+" is required and cannot exceed "+max+" characters.");
  return clean;
}
function optionalText(value,max){
  const clean=String(value||"").trim();
  if(clean.length>max)deny("invalid-argument","Category cannot exceed "+max+" characters.");
  return clean;
}
function normalizeEmail(value){
  const email=String(value||"").trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)?email:"";
}
function millis(value){
  if(!value)return null;
  if(typeof value.toMillis==="function")return value.toMillis();
  if(value instanceof Date)return value.getTime();
  const numeric=Number(value);
  return Number.isFinite(numeric)?numeric:null;
}
function rubricTotal(task){
  const rubric=Array.isArray(task?.rubric)?task.rubric:[];
  const total=rubric.reduce((sum,item)=>sum+Number(item?.points||0),0);
  return Number.isFinite(total)&&total>0?total:0;
}
function assessmentKey(sourceType,taskId){
  return (sourceType||SCHOOL_SOURCE)+":"+taskId;
}
function sourceKey(column){
  return column.kind==="assessment"
    ?"assessment:"+assessmentKey(column.assessmentSource||SCHOOL_SOURCE,column.taskId)
    :"manual:"+String(column.maxPoints);
}
function cleanSettings(raw={}){
  const input=raw&&typeof raw==="object"&&!Array.isArray(raw)?raw:{};
  // Exact-table policies are not assignable until the approved policy and frontend handoff exists.
  if(input.gradeComputation==="exact_table_v1"||input.academicTable!==undefined)deny("failed-precondition","Exact academic table policies are not enabled for Class Record.");
  const gradeComputation=["raw_weighted","deped_60_100"].includes(input.gradeComputation)
    ?input.gradeComputation:"raw_weighted";
  const incoming=Array.isArray(input.categoryWeights)?input.categoryWeights:[];
  if(incoming.length>MAX_CATEGORIES)
    deny("invalid-argument","Class Record supports up to "+MAX_CATEGORIES+" weighted categories.");
  const seen=new Set(),categoryWeights=[];
  let total=0;
  for(const row of incoming){
    const category=text(row?.category,"Category",60);
    const key=category.toLocaleLowerCase("en");
    if(seen.has(key))deny("invalid-argument","Each grading category may appear only once.");
    seen.add(key);
    const weight=Number(row?.weight);
    if(!Number.isFinite(weight)||weight<0||weight>100)
      deny("invalid-argument","Category weights must be between 0 and 100 percent.");
    total+=weight;
    categoryWeights.push({category,weight:Math.round(weight*1000)/1000});
  }
  if(total>100.0001)
    deny("invalid-argument","Category weights cannot total more than 100 percent.");
  let appliedSchemeId=null,appliedSchemeRevision=null,appliedSchemeName="";
  if(input.appliedSchemeId!==undefined&&input.appliedSchemeId!==null&&input.appliedSchemeId!==""){
    appliedSchemeId=checkId(String(input.appliedSchemeId),"Applied grading scheme ID",80);
    appliedSchemeRevision=Number(input.appliedSchemeRevision);
    if(!Number.isInteger(appliedSchemeRevision)||appliedSchemeRevision<1)
      deny("invalid-argument","Applied grading scheme revision is invalid.");
    appliedSchemeName=String(input.appliedSchemeName||"").trim();
    if(!appliedSchemeName||appliedSchemeName.length>120)
      deny("invalid-argument","Applied grading scheme name is invalid.");
  }
  return {categoryWeights,gradeComputation,appliedSchemeId,appliedSchemeRevision,appliedSchemeName};
}
function cleanSchemeApplicability(raw={}){
  const input=raw&&typeof raw==="object"&&!Array.isArray(raw)?raw:{};
  const programId=input.programId?checkId(String(input.programId),"Grading scheme program ID",80):null;
  const subjectId=input.subjectId?checkId(String(input.subjectId),"Grading scheme subject ID",80):null;
  const sectionId=input.sectionId?checkId(String(input.sectionId),"Grading scheme section ID",80):null;
  const incoming=Array.isArray(input.periodTypes)?input.periodTypes:[];
  if(incoming.length>PERIOD_TYPES.size)
    deny("invalid-argument","A grading scheme has too many academic period types.");
  const periodTypes=[...new Set(incoming.map(value=>String(value||"").trim().toLowerCase()).filter(Boolean))];
  if(periodTypes.some(value=>!PERIOD_TYPES.has(value)))
    deny("invalid-argument","Grading scheme period type must be term, semester, quarter, trimester or custom.");
  return {programId,subjectId,sectionId,periodTypes};
}
function schemeMatchesOffering(applicability,offering,periodType){
  const scope=cleanSchemeApplicability(applicability);
  if(scope.programId&&scope.programId!==offering.programId)return false;
  if(scope.subjectId&&scope.subjectId!==offering.subjectId)return false;
  if(scope.sectionId&&scope.sectionId!==offering.sectionId)return false;
  if(scope.periodTypes.length&&!scope.periodTypes.includes(String(periodType||"term").toLowerCase()))return false;
  return true;
}
function schemeSpecificity(applicability={}){
  const scope=cleanSchemeApplicability(applicability);
  return Number(Boolean(scope.programId))+Number(Boolean(scope.subjectId))+
    Number(Boolean(scope.sectionId))+Number(Boolean(scope.periodTypes.length));
}
function schemeScopesOverlap(first={},second={},context={}){
  const a=cleanSchemeApplicability(first),b=cleanSchemeApplicability(second);
  const compatible=(left,right)=>!left||!right||left===right;
  if(!compatible(a.programId,b.programId)||!compatible(a.subjectId,b.subjectId)||
     !compatible(a.sectionId,b.sectionId))return false;
  if(a.periodTypes.length&&b.periodTypes.length&&
     !a.periodTypes.some(value=>b.periodTypes.includes(value)))return false;
  const sectionPrograms=context.sectionPrograms instanceof Map?context.sectionPrograms:new Map();
  const aSectionProgram=a.sectionId?sectionPrograms.get(a.sectionId)||null:null,
    bSectionProgram=b.sectionId?sectionPrograms.get(b.sectionId)||null:null;
  if(a.sectionId&&b.programId&&aSectionProgram&&aSectionProgram!==b.programId)return false;
  if(b.sectionId&&a.programId&&bSectionProgram&&bSectionProgram!==a.programId)return false;
  return true;
}
async function resolveSchoolGradingPolicy({db,tx=null,prefix,schoolId,offering,periodType,schemeSnapshot=null}){
  const assigned=await readSubjectPolicy({db,tx,prefix,schoolId,offering,cleanSettings});
  if(assigned)return assigned;
  const query=db.collection(prefix+"grading_schemes").limit(51),snap=schemeSnapshot||(tx?await tx.get(query):await query.get());
  if(snap.size===51)deny("resource-exhausted","School grading policies require pagination.");
  const matches=snap.docs.filter(doc=>doc.data().schoolId===schoolId&&
    doc.data().status==="active"&&schemeMatchesOffering(doc.data().applicability||{},offering,periodType))
    .map(doc=>({doc,score:schemeSpecificity(doc.data().applicability||{})}))
    .sort((a,b)=>b.score-a.score||
      String(a.doc.data().name||"").localeCompare(String(b.doc.data().name||""),undefined,{sensitivity:"base"}));
  if(!matches.length)return {
    settings:cleanSettings({}),
    policy:null
  };
  const topScore=matches[0].score,top=matches.filter(item=>item.score===topScore);
  if(top.length>1)
    deny("failed-precondition","Multiple active school grading policies match this class at the same specificity. A school administrator must resolve the policy overlap.");
  const selected=top[0].doc,data=selected.data(),base=cleanSettings(data.settings||{});
  return {
    settings:{...base,appliedSchemeId:selected.id,appliedSchemeRevision:Number(data.revision)||1,
      appliedSchemeName:String(data.name||"School grading policy")},
    policy:{
      schemeId:selected.id,name:String(data.name||"School grading policy"),
      revision:Number(data.revision)||1,
      applicability:cleanSchemeApplicability(data.applicability||{})
    }
  };
}

function roundGrade(value){
  return Math.round((Number(value)+Number.EPSILON)*10000)/10000;
}
function roundTwo(value){
  return Math.round((Number(value)+Number.EPSILON)*100)/100;
}
function cleanCellStatus(value){
  const status=String(value||"normal").trim().toLowerCase();
  if(!CELL_STATUSES.has(status))
    deny("invalid-argument","Score status must be normal, incomplete, exempt or not applicable.");
  return status;
}
function cleanStudentVisibility(value){
  const visibility=String(value||"hidden").trim().toLowerCase();
  if(!STUDENT_VISIBILITIES.has(visibility))
    deny("invalid-argument","Student score visibility must be hidden or released.");
  return visibility;
}
function finalizationSourceDigest({columns,settings,roster,manualScores,publishedGrades,cellStates}){
  const activeColumns=(columns||[]).filter(column=>column.archived!==true);
  const active=activeColumns.map(column=>({
    columnId:column.columnId,label:column.label,category:column.category||"",kind:column.kind,
    maxPoints:Number(column.maxPoints)||0,taskId:column.taskId||"",
    assessmentSource:column.assessmentSource||"",sourceTitle:column.sourceTitle||""
  }));
  const activeColumnIds=new Set(activeColumns.map(column=>column.columnId));
  const manualIds=new Set(activeColumns.filter(column=>column.kind==="manual").map(column=>column.columnId));
  const linkedKeys=new Set(activeColumns.filter(column=>column.kind==="assessment").map(column=>
    (column.assessmentSource||SCHOOL_SOURCE)+"::"+column.taskId));
  const rosterIds=new Set((roster||[]).map(row=>row.personId));
  const manual=[...(manualScores||[])].filter(row=>
    manualIds.has(row.columnId)&&rosterIds.has(row.personId)).map(row=>({
      columnId:row.columnId,personId:row.personId,score:row.score===null?null:Number(row.score),
      revision:Number(row.revision)||0
    })).sort((a,b)=>(a.columnId+"|"+a.personId).localeCompare(b.columnId+"|"+b.personId));
  const grades=[...(publishedGrades||[])].filter(row=>
    linkedKeys.has((row.sourceType||SCHOOL_SOURCE)+"::"+row.taskId)&&rosterIds.has(row.personId)).map(row=>({
      sourceType:row.sourceType||SCHOOL_SOURCE,taskId:row.taskId,personId:row.personId,
      awarded:Number(row.awarded),total:Number(row.total),revision:Number(row.revision)||0,
      publishedAt:Number(row.publishedAt)||0,
      ...(row.legacyAccepted===true?{legacyAccepted:true}:{}),
      ...(row.historicalManual===true?{historicalManual:true}:{})
    })).sort((a,b)=>(a.sourceType+"|"+a.taskId+"|"+a.personId)
      .localeCompare(b.sourceType+"|"+b.taskId+"|"+b.personId));
  const statuses=[...(cellStates||[])].filter(row=>
    activeColumnIds.has(row.columnId)&&rosterIds.has(row.personId)).map(row=>({
      columnId:row.columnId,personId:row.personId,status:cleanCellStatus(row.status),
      revision:Number(row.revision)||0
    })).sort((a,b)=>(a.columnId+"|"+a.personId).localeCompare(b.columnId+"|"+b.personId));
  return createHash("sha256").update(JSON.stringify({
    columns:active,settings:settingsCoreKey(settings),
    roster:[...rosterIds].sort(),manual,grades,statuses
  })).digest("hex");
}
function computePeriodSnapshot({columns,settings,roster,manualScores,publishedGrades,cellStates},options={}){
  const active=(columns||[]).filter(column=>column.archived!==true);
  const blockers=[];let blockerCount=0;
  const block=(type,message,extra={})=>{
    blockerCount++;
    if(blockers.length<30)blockers.push({type,message,...extra});
  };
  const categories=[],categoryKeys=new Set(),columnIds=new Set(),linkedKeys=new Set();
  const exactRequested=settings.gradeComputation==="exact_table_v1";
  let exactTable=null;
  if(exactRequested){
    if(options.exactPreview!==true)block("unsupported_computation","Exact academic table calculation is preview-only and cannot be finalized.");
    else try{exactTable=normalizeAcademicTable(settings.academicTable);}catch{block("invalid_exact_table","The exact academic table requires reconciliation.");}
    if(!exactTable)return {ready:false,previewOnly:true,blockerCount,blockers,grades:[],categories:[],activeColumnCount:active.length,sourceDigest:null};
    settings={...settings,academicTable:exactTable};
  }else if(!["raw_weighted","deped_60_100"].includes(settings.gradeComputation))block("unsupported_computation","The grading computation requires reconciliation.");
  const rosterIds=new Set();
  for(const row of roster||[]){if(!row.personId||rosterIds.has(row.personId))block("duplicate_roster","The class roster contains a missing or duplicated student identity.");rosterIds.add(row.personId);}
  for(const column of active){
    if(!column.columnId||columnIds.has(column.columnId))block("duplicate_column","A Class Record column identity is missing or duplicated.");
    columnIds.add(column.columnId);
    if(!["manual","assessment"].includes(column.kind)||typeof column.maxPoints!=="number"||!Number.isFinite(column.maxPoints)||column.maxPoints<=0)block("invalid_column","A Class Record column has an invalid type or maximum.",{columnId:column.columnId});
    if(column.kind==="assessment"){const key=(column.assessmentSource||SCHOOL_SOURCE)+"::"+column.taskId;if(!column.taskId||linkedKeys.has(key))block("duplicate_assessment","An assessment is missing or linked more than once.",{columnId:column.columnId});linkedKeys.add(key);}
    const category=String(column.category||"").trim(),key=category.toLocaleLowerCase("en");
    if(!category){block("uncategorized_column",column.label+" has no grading category.",{columnId:column.columnId});continue;}
    if(!categoryKeys.has(key)){categoryKeys.add(key);categories.push(category);}
  }
  if(!active.length)block("no_active_columns","Add or restore at least one active Class Record column.");
  const weights=new Map();
  for(const row of settings.categoryWeights||[]){const key=String(row.category||"").trim().toLocaleLowerCase("en"),weight=row.weight;
    if(!key||weights.has(key)||typeof weight!=="number"||!Number.isFinite(weight)||weight<0||weight>100||Math.abs(weight*1000-Math.round(weight*1000))>1e-7){block("invalid_category_weight","A grading category has a duplicated or invalid weight.");continue;}weights.set(key,weight);}
  let activeWeightTotal=0;
  for(const category of categories){
    const key=category.toLocaleLowerCase("en");
    if(!weights.has(key))block("missing_category_weight","No weight is configured for "+category+".",{category});
    activeWeightTotal+=Math.round((weights.get(key)||0)*1000);
  }
  if(categories.length&&activeWeightTotal!==100000)
    block("invalid_weight_total","Active category weights total "+(activeWeightTotal/1000)+"%, not 100%.");
  const manualIds=new Set(active.filter(c=>c.kind==="manual").map(c=>c.columnId));
  const uniqueRows=(rows,key,eligible)=>{const map=new Map();for(const row of rows||[]){if(!rosterIds.has(row.personId)||!eligible(row))continue;const k=key(row);if(map.has(k))block("duplicate_source","Duplicate grade evidence requires reconciliation.",{personId:row.personId});else map.set(k,row);}return map;};
  const cellKey=row=>JSON.stringify([row.columnId,row.personId]),gradeKey=row=>JSON.stringify([row.sourceType||SCHOOL_SOURCE,row.taskId,row.personId]);
  const manualMap=uniqueRows(manualScores,cellKey,row=>manualIds.has(row.columnId));
  const gradeMap=uniqueRows(publishedGrades,gradeKey,row=>linkedKeys.has((row.sourceType||SCHOOL_SOURCE)+"::"+row.taskId));
  const stateMap=uniqueRows(cellStates,cellKey,row=>columnIds.has(row.columnId));
  const grades=[];
  for(const student of roster||[]){
    const byCategory=new Map(categories.map(category=>[category,{earned:0,max:0,complete:true,...(exactTable?{scores:[]}: {})}]));
    const studentCellStatuses=[];
    let studentReady=true;
    for(const column of active){
      const rawCategory=String(column.category||"").trim(),category=categories.find(c=>c.toLocaleLowerCase("en")===rawCategory.toLocaleLowerCase("en"));
      if(!category||typeof column.maxPoints!=="number"||!Number.isFinite(column.maxPoints)||column.maxPoints<=0||!["manual","assessment"].includes(column.kind)){studentReady=false;continue;}
      const bucket=byCategory.get(category);
      const state=stateMap.get(JSON.stringify([column.columnId,student.personId]));
      const status=state?cleanCellStatus(state.status):"normal";
      if(status!=="normal"){
        studentCellStatuses.push({columnId:column.columnId,status});
        if(status==="exempt"||status==="not_applicable"){
          byCategory.set(category,bucket);
          continue;
        }
        bucket.max+=Number(column.maxPoints)||0;
        bucket.complete=false;studentReady=false;
        block("incomplete_score",student.name+" · "+column.label+" is marked incomplete / for completion.",{
          personId:student.personId,columnId:column.columnId,status
        });
        byCategory.set(category,bucket);
        continue;
      }
      let score=null;
      if(column.kind==="manual"){
        const row=manualMap.get(JSON.stringify([column.columnId,student.personId]));
        if(row&&typeof row.score==="number")score=row.score;
      }else{
        const source=column.assessmentSource||SCHOOL_SOURCE;
        const row=gradeMap.get(JSON.stringify([source,column.taskId,student.personId]));
        if(row){
          if(typeof row.total!=="number"||!Number.isFinite(row.total)||row.total<=0||(exactTable?row.total!==column.maxPoints:Math.abs(row.total-column.maxPoints)>0.000001)){
            block("assessment_max_changed",student.name+" · "+column.label+
              " published maximum no longer matches this Class Record column.",{
                personId:student.personId,columnId:column.columnId
              });
            studentReady=false;bucket.complete=false;bucket.max+=Number(column.maxPoints)||0;
            byCategory.set(category,bucket);continue;
          }
          if(typeof row.awarded==="number")score=row.awarded;
        }
      }
      bucket.max+=Number(column.maxPoints)||0;
      if(!Number.isFinite(score)){
        block("missing_score",student.name+" · "+column.label+" has no finalized score yet.",{
          personId:student.personId,columnId:column.columnId
        });
        bucket.complete=false;studentReady=false;
      }else if(score<0||score>column.maxPoints){
        block("invalid_score",student.name+" · "+column.label+" is outside its allowed score range.",{
          personId:student.personId,columnId:column.columnId
        });
        bucket.complete=false;studentReady=false;
      }else{
        bucket.earned+=score;
        if(exactTable)bucket.scores.push({score,max:column.maxPoints});
      }
      byCategory.set(category,bucket);
    }
    if(!studentReady)continue;
    let initialRaw=0;const categoryScores=[];let categoryReady=true;
    for(const category of categories){
      const bucket=byCategory.get(category),weight=weights.get(category.toLocaleLowerCase("en"));
      if(!bucket?.complete||!Number.isFinite(weight)){categoryReady=false;break;}
      if(!bucket.max){
        block("empty_category_after_exclusions",student.name+" has no countable score in "+category+
          " after exemptions / not-applicable statuses.",{personId:student.personId,category});
        categoryReady=false;break;
      }
      const percentage=bucket.earned/bucket.max*100,weightedContribution=percentage*weight/100;
      initialRaw+=weightedContribution;
      categoryScores.push({
        category,earned:roundTwo(bucket.earned),max:roundTwo(bucket.max),
        percentage:roundTwo(percentage),weight:roundGrade(weight),
        weightedContribution:roundTwo(weightedContribution)
      });
    }
    if(!categoryReady)continue;
    let initial=roundTwo(initialRaw),period=roundTwo(settings.gradeComputation==="deped_60_100"?60+(initialRaw*0.4):initialRaw),exactResult=null,exactInitial=null;
    if(exactTable){
      try{
        const {numerator,denominator}=exactWeightedPercentage(categories.map(category=>({weightTicks:Math.round(weights.get(category.toLocaleLowerCase("en"))*1000),scores:byCategory.get(category).scores})));
        const evidence=exactGradeEvidence(exactTable,numerator,denominator);
        exactResult=evidence.exactTransmutation;exactInitial=evidence.exactInitial;
        initial=evidence.initialGrade;period=evidence.periodGrade;
      }catch{block("invalid_exact_score_evidence","Exact calculation requires supported decimal scores and complete weighted evidence.",{personId:student.personId});continue;}
    }
    grades.push({
      personId:student.personId,name:student.name,
      initialGrade:initial,periodGrade:period,finalGrade:Math.round(period),
      categoryScores,cellStatuses:studentCellStatuses,
      ...(exactResult?{exactTransmutation:exactResult,exactInitial}:{})
    });
  }
  const sourceDigest=finalizationSourceDigest({columns,settings,roster,manualScores,publishedGrades,cellStates});
  return {
    // A candidate preview is deliberately never a finalization-ready snapshot.
    ready:!exactTable&&blockerCount===0&&grades.length===(roster||[]).length&&grades.length>0,
    ...(exactTable?{previewOnly:true,previewComplete:blockerCount===0&&grades.length===(roster||[]).length&&grades.length>0}:{}),
    blockerCount,blockers,grades,categories,activeColumnCount:active.length,
    sourceDigest
  };
}
function cleanColumns(raw,assessmentMap,previousColumns=[]){
  if(!Array.isArray(raw)||raw.length>MAX_COLUMNS)
    deny("invalid-argument","A class record supports up to "+MAX_COLUMNS+" columns.");
  const ids=new Set(),linkedActiveTasks=new Set(),previousById=new Map(
    (Array.isArray(previousColumns)?previousColumns:[]).map(column=>[
      column.columnId,
      column.kind==="assessment"&&!column.assessmentSource
        ?{...column,assessmentSource:SCHOOL_SOURCE}:column
    ])
  );
  return raw.map((item,index)=>{
    const columnId=checkId(String(item?.columnId||""),"Column ID",64);
    if(ids.has(columnId))deny("invalid-argument","Column IDs must be unique.");
    ids.add(columnId);
    const label=text(item?.label,"Column "+(index+1)+" label",80);
    const category=optionalText(item?.category,60);
    const kind=String(item?.kind||"");
    const archived=item?.archived===true;
    const studentVisibility=cleanStudentVisibility(item?.studentVisibility);
    if(!["manual","assessment"].includes(kind))
      deny("invalid-argument","Column "+label+" must be manual or assessment-linked.");
    if(kind==="manual"){
      const maxPoints=Number(item?.maxPoints);
      if(!Number.isFinite(maxPoints)||maxPoints<=0||maxPoints>MAX_SCORE)
        deny("invalid-argument","Manual column "+label+" needs a maximum score above 0 and no more than "+MAX_SCORE+".");
      return {columnId,label,category,kind,maxPoints,archived,studentVisibility};
    }
    const taskId=checkId(String(item?.taskId||""),"Assessment task ID",160);
    const assessmentSource=[SCHOOL_SOURCE,LEGACY_PERSONALIZED_SOURCE,HISTORICAL_SOURCE].includes(item?.assessmentSource)
      ?item.assessmentSource:SCHOOL_SOURCE;
    const unique=assessmentKey(assessmentSource,taskId);
    const duplicateKey=assessmentSource===SCHOOL_SOURCE?unique:"legacy:"+taskId;
    if(!archived&&linkedActiveTasks.has(duplicateKey))
      deny("invalid-argument","The same assessment cannot appear in more than one active Class Record column.");
    if(!archived)linkedActiveTasks.add(duplicateKey);
    const task=assessmentMap.get(unique),previous=previousById.get(columnId);
    const sameHistoricalSource=previous&&previous.kind==="assessment"&&
      assessmentKey(previous.assessmentSource||SCHOOL_SOURCE,previous.taskId)===unique;
    if(!task&&!sameHistoricalSource)
      deny("permission-denied","A new linked assessment must still be available to this teacher.");
    if(task?.linkable===false&&!sameHistoricalSource)
      deny("failed-precondition","This assessment is historical and cannot be linked as a new Class Record column.");
    const maxPoints=Number(sameHistoricalSource?previous?.maxPoints:task?.maxPoints);
    if(!Number.isFinite(maxPoints)||maxPoints<=0)
      deny("failed-precondition","The linked assessment has no gradeable maximum score.");
    const sourceTitle=String(sameHistoricalSource?
      (previous?.sourceTitle||task?.title||label):(task?.title||label)).trim().slice(0,160);
    let mapping;
    if(assessmentSource===HISTORICAL_SOURCE){
      mapping=sameHistoricalSource?previous.historicalMapping:task?.historicalMapping;
      if(!mapping)deny("failed-precondition","The original assessment has no verified class mapping.");
      if(!sameHistoricalSource&&archived)deny("invalid-argument","New historical assessment columns must be active.");
      if(!sameHistoricalSource&&item?.confirmHistoricalOffering!==mapping.offeringId)
        deny("failed-precondition","Confirm the selected academic year and period for this historical assessment before linking.");
    }
    return {columnId,label,category,kind,taskId,assessmentSource,maxPoints,sourceTitle,archived,studentVisibility,
      ...(mapping?{historicalMapping:mapping}:{})};
  });
}

// Additive, minimum-necessary context for existing authoritative audit events.
// Lifecycle operations are not formal change-of-grade cases; never count a
// re-finalization, release or withdrawal as an approved individual correction.
function gradeLifecycleAuditContext(offering,{previousReleasedRevision=0,releasedRevision=0,actorIsPlatform=false}={}){
 const ids={};
 for(const field of ["yearId","termId","programId","sectionId","subjectId"]){
  const value=offering?.[field];
  if(typeof value==="string"&&/^[A-Za-z0-9_-]{1,330}$/.test(value))ids[field]=value;
 }
 const revision=value=>Number.isSafeInteger(value)&&value>=0?value:null;
 return {auditSchemaVersion:1,workflow:"class_record_grade_lifecycle",...ids,
  actorAuthority:actorIsPlatform?"platform_assist":"primary_teacher",
  previousReleasedRevision:revision(previousReleasedRevision),releasedRevision:revision(releasedRevision)};
}
// Optional versioned evidence for newly finalized canonical pinned policies.
// Legacy records are not rewritten; an exact-table candidate is never official.
function gradeSubmissionEvidenceMatches({schoolId,offeringId,offering,revision,sheetRevision,sourceDigest,head,header,grades}){
 if([head,header].some(r=>r?.gradeComputation==="exact_table_v1"))return exactOfficialFinalizationEnabled()&&exactSubmissionEvidenceMatches({schoolId,offeringId,offering,revision,sheetRevision,sourceDigest,head,header,grades});
 const scope=["yearId","termId","subjectId","sectionId"];
 const matches=row=>row?.schoolId===schoolId&&row.offeringId===offeringId&&scope.every(key=>typeof offering[key]==="string"&&offering[key]&&row[key]===offering[key])&&row.status==="finalized"&&row.sheetRevision===sheetRevision&&row.sourceDigest===sourceDigest;
 if(typeof sourceDigest!=="string"||!sourceDigest||!matches(head)||!matches(header)||head.revision!==revision||header.revision!==revision||
    !Array.isArray(header.personIds)||!header.personIds.length||header.personIds.length>MAX_CLASS_SIZE||new Set(header.personIds).size!==header.personIds.length||
    header.studentCount!==header.personIds.length||!Array.isArray(grades)||grades.length!==header.personIds.length||!computationEvidenceSetMatches(head,header,grades))return false;
 return header.personIds.every((personId,i)=>typeof personId==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(personId)&&matches(grades[i])&&grades[i].personId===personId&&grades[i].finalizationRevision===revision&&Number.isSafeInteger(grades[i].finalGrade)&&grades[i].finalGrade>=0&&grades[i].finalGrade<=100);
}

const {requireAcademicAuthority,activeAssignment}=require("./school-academic-authority.js");
const {correctionOperation}=require("./school-grade-corrections.js");
const {actions:deliberationActions,deliberationOperation}=require("./school-academic-deliberation.js");
const {exactOfficialFinalizationEnabled,buildExactFinalization,writeExactFinalization,exactSubmissionEvidenceMatches,exactSubmissionBinding,submissionBindingMatches,exactRecordingEvidenceMatches,exactRecordedSubmissionMatches,exactReleaseReceipt,exactReleasedRecordsMatch}=require("./school-exact-finalization.js");
const {readExactAssignmentEvidence,subjectPolicyRef,readSubjectPolicy,subjectPolicyOperation,submissionFreezeEnabled,freezeMatches,assertSubmissionWritable,assertOfferingGradeWritable}=require("./school-grade-governance.js");
const {refFor:staffAppointmentRef}=require("./staff-appointments.js");
const approvalId=value=>typeof value==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(value);
function gradeApprovalStages(requiresShsCoordinator){
  if(typeof requiresShsCoordinator!=="boolean")deny("invalid-argument","Explicitly select whether SHS coordination applies.");
  return ["sac",...(requiresShsCoordinator?["shs_coordinator"]:[]),"principal","registrar"];
}
function approvalPolicyRef(db,prefix,programId,termId){
  return db.doc(prefix+"academic_grade_approval_policies/"+hash(programId,termId));
}
function validApprovalPolicy(policy,schoolId,programId,termId){
  return policy?.schoolId===schoolId&&policy.programId===programId&&policy.termId===termId&&
    Number.isSafeInteger(policy.revision)&&policy.revision>0&&typeof policy.requiresShsCoordinator==="boolean"&&
    (policy.officialRecordingEnabled===undefined||typeof policy.officialRecordingEnabled==="boolean")&&(policy.submissionFreezeEnabled===undefined||typeof policy.submissionFreezeEnabled==="boolean")&&Number.isSafeInteger(policy.opensAt)&&Number.isSafeInteger(policy.dueAt)&&policy.opensAt>=0&&policy.dueAt>policy.opensAt;
}
function nextGradeApproval(submission,actor,decision,reason){
  const stages=gradeApprovalStages(submission.approval?.requiresShsCoordinator);
  const a=submission.approval;
  if(submission.state!=="submitted_for_review"||!Number.isSafeInteger(submission.revision)||submission.revision<1||
     !Number.isSafeInteger(a.stageIndex)||a.stageIndex<0||a.stageIndex>=stages.length||
     !Array.isArray(a.reviewers)||a.reviewers.length!==a.stageIndex||new Set(a.reviewers).size!==a.reviewers.length||
     a.reviewers.some(id=>!approvalId(id))||!approvalId(actor)||actor===submission.teacherPersonId||a.reviewers.includes(actor))
    deny("failed-precondition","The approval stage is unavailable or requires an independent reviewer.");
  if(!["approve","return","reject"].includes(decision))deny("invalid-argument","Choose an approval, return or rejection.");
  if(decision!=="approve"&&(typeof reason!=="string"||reason.trim().length<8||reason.trim().length>500))
    deny("invalid-argument","Document the reason for returning or rejecting grades (8–500 characters).");
  const approved=decision==="approve",nextIndex=a.stageIndex+(approved?1:0);
  return {revision:submission.revision+1,state:!approved?(decision==="return"?"returned_for_correction":"rejected"):nextIndex===stages.length?"approval_chain_complete":"submitted_for_review",
    approval:{...a,stageIndex:nextIndex,reviewers:approved?[...a.reviewers,actor]:a.reviewers}};
}
function gradeApprovalProjection(row){
  const a=row.approval,stages=a?gradeApprovalStages(a.requiresShsCoordinator):[];
  if(a&&(!Number.isSafeInteger(a.stageIndex)||a.stageIndex<0||a.stageIndex>stages.length||
    !Array.isArray(a.reviewers)||a.reviewers.length!==a.stageIndex))deny("data-loss","Grade approval progress requires reconciliation.");
  return {state:row.state,revision:row.finalizationRevision,submittedAt:millis(row.submittedAt),
    stages,completedStages:a?.stageIndex||0,currentStage:row.state==="submitted_for_review"?stages[a?.stageIndex]||null:null,
    dueAt:a?.dueAt||null,late:a?.late===true};
}
function queueStage(row,schoolId,personId){
  if(row?.schoolId!==schoolId||!["submitted_for_review","approval_chain_complete"].includes(row.state)||!row.approval||
     typeof row.approval.requiresShsCoordinator!=="boolean"||!approvalId(row.teacherPersonId)||
     row.teacherPersonId===personId||!Array.isArray(row.approval.reviewers)||
     !Number.isSafeInteger(row.approval.stageIndex)||row.approval.stageIndex<0||
     row.approval.reviewers.length!==row.approval.stageIndex||new Set(row.approval.reviewers).size!==row.approval.reviewers.length||
     row.approval.reviewers.some(id=>!approvalId(id))||!Number.isSafeInteger(row.revision)||row.revision<1||
     !Number.isSafeInteger(row.finalizationRevision)||row.finalizationRevision<1||
     !["yearId","termId","programId","sectionId","subjectId"].every(k=>approvalId(row[k]))||
     typeof row.offeringId!=="string"||!/^[A-Za-z0-9_-]{1,330}$/.test(row.offeringId))return null;
  const stages=gradeApprovalStages(row.approval.requiresShsCoordinator);
  if(row.state==="approval_chain_complete")return row.approval.stageIndex===stages.length&&row.approval.reviewers.at(-1)===personId?"recording":null;
  return row.approval.reviewers.includes(personId)?null:stages[row.approval.stageIndex]||null;
}
async function listGradeApprovalQueue({db,tx,ctx,prefix,member,person,input}){
  const appointmentRef=staffAppointmentRef(db,ctx.schoolId,member.personId);
  const [appointmentDoc,authorityDoc]=await Promise.all([tx.get(appointmentRef),tx.get(appointmentRef.collection("academic_approval_authority").doc("current"))]);
  const appointment=appointmentDoc.data(),authority=authorityDoc.data(),now=Date.now();
  const registrar=member.roles?.includes("registrar")===true;
  const assignments=Array.isArray(authority?.assignments)?authority.assignments.filter(a=>activeAssignment({schoolId:ctx.schoolId,uid:ctx.uid,member,person,appointment,authority,kind:a.kind,scopeId:a.scopeId,now})): [];
  if(!registrar&&!assignments.length)return {schoolId:ctx.schoolId,eligible:false,rows:[],nextCursor:null};
  const cursor=input.cursor;
  if(cursor!=null&&(typeof cursor!=="string"||!/^[a-f0-9]{64}$/.test(cursor)))deny("invalid-argument","Invalid grade review queue cursor.");
  let query=db.collection(prefix+"academic_grade_submissions").where("state","in",["submitted_for_review","approval_chain_complete"]).orderBy(FieldPath.documentId()).limit(26);
  if(cursor)query=query.startAfter(cursor);
  const snapshot=await tx.get(query),page=snapshot.docs.slice(0,25),rows=[];
  const cache=new Map();
  const get=async(collection,id)=>{const key=collection+"/"+id;if(!cache.has(key))cache.set(key,tx.get(db.doc(prefix+key)).then(d=>d.data()));return cache.get(key);};
  for(const doc of page){
    const row=doc.data(),stage=queueStage(row,ctx.schoolId,member.personId);
    if(!stage||doc.id!==hash(row.offeringId,row.finalizationRevision))continue;
    const scopeId=stage==="sac"?row.subjectId:stage==="shs_coordinator"?row.programId:null;
    if(["registrar","recording"].includes(stage)?!registrar:!assignments.some(a=>a.kind===stage&&a.scopeId===scopeId))continue;
    const [offering,subject,section,program,term,head,sheet,policy]=await Promise.all([
      get("course_offerings",row.offeringId),get("subjects",row.subjectId),get("sections",row.sectionId),get("academic_programs",row.programId),get("terms",row.termId),
      get("class_record_finalizations",row.offeringId),get("class_records",row.offeringId),
      get("academic_grade_approval_policies",hash(row.programId,row.termId))]);
    if(![offering,subject,section,program,term].every(d=>d?.schoolId===ctx.schoolId)||
      ["yearId","termId","programId","sectionId","subjectId"].some(k=>offering[k]!==row[k])||
      section.programId!==row.programId||term.programId!==row.programId||term.yearId!==row.yearId||
      (stage==="sac"&&subject.status!=="active")||(stage==="shs_coordinator"&&program.status!=="active"))continue;
    const stale=!validApprovalPolicy(policy,ctx.schoolId,row.programId,row.termId)||policy.revision!==row.approval.policyRevision||
      policy.requiresShsCoordinator!==row.approval.requiresShsCoordinator||head?.schoolId!==ctx.schoolId||head.revision!==row.finalizationRevision||
      head.status!=="finalized"||head.sourceDigest!==row.sourceDigest||Boolean(head.releasedRevision)||sheet?.schoolId!==ctx.schoolId||sheet.revision!==row.sheetRevision;
    const label=d=>String(d.name||"Unnamed").slice(0,160);
    rows.push({offeringId:row.offeringId,finalizationRevision:row.finalizationRevision,stage,subjectName:label(subject),sectionName:label(section),programName:label(program),termName:label(term),
      submittedAt:millis(row.submittedAt),late:row.approval.late===true,stale});
  }
  return {schoolId:ctx.schoolId,eligible:true,rows,nextCursor:snapshot.size>25?page[page.length-1].id:null};
}
// No production activation until correction, tenant rollout and acceptance.
function officialRecordingEnabled(policy,approval,environment=process.env){
  return environment.ADMINERVA_ENABLE_OFFICIAL_GRADE_RECORDING==="true"&&policy?.officialRecordingEnabled===true&&approval?.officialRecordingEnabled===true;
}
function assertGradeUnlocked(head){
  if(head&&Object.prototype.hasOwnProperty.call(head,"officialRecording"))
    deny("failed-precondition","Official grades are locked. Formal correction is required.");
}
function officialRecordingMatches(head,schoolId,offeringId){
  if(head?.gradeComputation==="exact_table_v1")return exactOfficialFinalizationEnabled()&&exactRecordingEvidenceMatches(head,schoolId,offeringId);
  const o=head?.officialRecording;
  return Boolean(o&&head.schoolId===schoolId&&head.offeringId===offeringId&&o.schoolId===schoolId&&o.offeringId===offeringId&&
    head.gradeComputation!=="exact_table_v1"&&(!Object.hasOwn(head,"computationEvidence")||storedComputationEvidenceMatches(head))&&o.computationEvidenceDigest===head.computationEvidence?.digest&&
    o.finalizationRevision===head.revision&&o.sourceDigest===head.sourceDigest&&Number.isSafeInteger(o.policyRevision)&&o.policyRevision>0&&
    o.submissionId===hash(offeringId,head.revision)&&approvalId(o.recordedByPersonId));
}
function officialApprovalHistoryMatches(row,decisions,schoolId,submissionId){
  if(row?.schoolId!==schoolId||row.state!=="approval_chain_complete"||!row.approval||typeof row.approval.requiresShsCoordinator!=="boolean")return false;
  const stages=gradeApprovalStages(row.approval.requiresShsCoordinator),reviewers=row.approval.reviewers;
  if(row.revision!==stages.length+1||row.approval.stageIndex!==stages.length||!Array.isArray(reviewers)||reviewers.length!==stages.length||
    new Set(reviewers).size!==stages.length||reviewers.some(id=>!approvalId(id)||id===row.teacherPersonId)||!Array.isArray(decisions)||decisions.length!==stages.length)return false;
  return decisions.every((d,i)=>d?.schoolId===schoolId&&d.submissionId===submissionId&&d.offeringId===row.offeringId&&
    ["yearId","termId","programId","sectionId","subjectId"].every(k=>d[k]===row[k])&&
    d.finalizationRevision===row.finalizationRevision&&d.sourceDigest===row.sourceDigest&&d.computationEvidenceDigest===row.computationEvidenceDigest&&["computationEvidenceVersion","exactAssignmentDigest","exactGradeSetDigest"].every(k=>d[k]===row[k])&&d.policyRevision===row.approval.policyRevision&&
    d.revision===i+2&&d.stage===stages[i]&&d.decision==="approve"&&d.actorAuthority===stages[i]&&d.actorPersonId===reviewers[i]&&
    d.previousState==="submitted_for_review"&&d.state===(i===stages.length-1?"approval_chain_complete":"submitted_for_review"));
}
// Revalidate the immutable approval chain and recording event before a
// recorded grade is released. This does not confer any new release authority.
function recordedApprovalReleaseMatches({head,submission,decisions,recordingEvent,schoolId,offeringId,offering}){
 try{
  if(!officialRecordingMatches(head,schoolId,offeringId)||submission?.state!=="officially_recorded"||
     submission.approval?.officialRecordingEnabled!==true||!approvalId(submission.teacherPersonId)||
     !Number.isSafeInteger(head.studentCount)||head.studentCount<1||head.studentCount>MAX_CLASS_SIZE)return false;
  const o=head.officialRecording,r=submission.officialRecording,a=submission.approval,
    stages=gradeApprovalStages(a.requiresShsCoordinator);
  const coordinates=["schoolId","offeringId","yearId","termId","programId","sectionId","subjectId"];
  const binding=["schoolId","offeringId","submissionId","finalizationRevision","sourceDigest","computationEvidenceDigest","computationEvidenceVersion","exactAssignmentDigest","exactGradeSetDigest","policyRevision","recordedByPersonId","recordedByUid"];
  if(!r||!recordingEvent||!approvalId(o.recordedByUid)||o.recordedByPersonId===submission.teacherPersonId||
     coordinates.some(k=>{
       // Historical ordinary finalization headers did not persist programId.
       // Bind it to the independently read canonical offering, never to a fabricated header.
       const expected=k==="programId"?offering?.programId??head.programId:head[k];
       return typeof expected!=="string"||!expected||(head[k]!==undefined&&head[k]!==expected)||submission[k]!==expected||recordingEvent[k]!==expected;
     })||
     submission.finalizationRevision!==head.revision||submission.sheetRevision!==head.sheetRevision||submission.studentCount!==head.studentCount||
     submission.sourceDigest!==head.sourceDigest||submission.computationEvidenceDigest!==head.computationEvidence?.digest||
     !submissionBindingMatches(submission,head)||a.policyRevision!==o.policyRevision||submission.revision!==stages.length+2||
     !officialApprovalHistoryMatches({...submission,state:"approval_chain_complete",revision:stages.length+1},decisions,schoolId,o.submissionId)||
     binding.some(k=>r[k]!==o[k]||recordingEvent[k]!==o[k])||
     recordingEvent.action!=="academic_final_grades_officially_recorded"||recordingEvent.revision!==submission.revision||
     recordingEvent.actorAuthority!=="registrar"||recordingEvent.actorPersonId!==o.recordedByPersonId||recordingEvent.actorUid!==o.recordedByUid||
     recordingEvent.studentCount!==head.studentCount)return false;
  if(a.submissionFreezeEnabled===true){
    if(!freezeMatches(head,schoolId,offeringId,o.submissionId,head.sourceDigest)||head.submissionFreeze.state!=="locked"||
       !submission.submissionFreeze||["schoolId","offeringId","submissionId","finalizationRevision","sourceDigest","subjectAssignmentRevision","schemeId","schemeRevision","state","computationEvidenceDigest","computationEvidenceVersion","exactAssignmentDigest","exactGradeSetDigest"].some(k=>submission.submissionFreeze[k]!==head.submissionFreeze[k]))return false;
  }else if(Object.hasOwn(head,"submissionFreeze")||Object.hasOwn(submission,"submissionFreeze")||head.gradeComputation==="exact_table_v1")return false;
  return true;
 }catch{return false;}
}
async function readCanonicalOfficialSources({db,tx,schoolId,prefix,offeringId,offering,sheet,header,exactAssignmentRow=null}){
  if(offering.status!=="active"||!Array.isArray(sheet.columns))deny("failed-precondition","Active class layout is required.");
  const columns=sheet.columns.map(c=>({...c,...(c.kind==="assessment"&&!c.assessmentSource?{assessmentSource:SCHOOL_SOURCE}:{}),archived:c.archived===true}));
  const active=columns.filter(c=>!c.archived);
  if(active.some(c=>!["manual","assessment"].includes(c.kind)||(c.kind==="assessment"&&c.assessmentSource!==SCHOOL_SOURCE)))
    deny("failed-precondition","Official recording of historical or compatibility assessment links is not yet supported. Preserve the existing grade history.");
  const [term,section,program,subject,year,enrollments,gradeSnap,manualSnap,stateSnap]=await Promise.all([
    ...[["terms",offering.termId],["sections",offering.sectionId],["academic_programs",offering.programId],["subjects",offering.subjectId],["academic_years",offering.yearId]].map(([k,id])=>tx.get(db.doc(prefix+k+"/"+id))),
    tx.get(db.collection(prefix+"enrollments").where("offeringId","==",offeringId).limit(MAX_CLASS_SIZE+1)),
    ...["student_grades","class_record_scores","class_record_cell_states"].map(k=>tx.get(db.collection(prefix+k).where("offeringId","==",offeringId).limit(MAX_SCORE_CELLS+1)))]);
  if(![term,section,program,subject,year].every(d=>d.data()?.schoolId===schoolId&&d.data()?.status==="active")||
    term.data().programId!==offering.programId||term.data().yearId!==offering.yearId||section.data().programId!==offering.programId)
    deny("failed-precondition","The official academic catalog changed.");
  if(enrollments.size>MAX_CLASS_SIZE||[gradeSnap,manualSnap,stateSnap].some(s=>s.size>MAX_SCORE_CELLS))deny("resource-exhausted","Official grade evidence exceeds current transaction limits.");
  const enrolled=enrollments.docs.map(d=>d.data());
  if(enrolled.some(e=>e.schoolId!==schoolId||e.offeringId!==offeringId))deny("data-loss","Enrollment ownership requires reconciliation.");
  const ids=enrolled.filter(e=>e.status==="active").map(e=>e.personId);
  if(!ids.length||ids.some(id=>!approvalId(id))||new Set(ids).size!==ids.length)deny("failed-precondition","Active roster requires reconciliation.");
  const people=await Promise.all(ids.map(id=>tx.get(db.doc(prefix+"people/"+id))));
  if(people.some(d=>d.data()?.schoolId!==schoolId||d.data()?.kind!=="student"||d.data()?.status!=="active"))deny("failed-precondition","Student identity requires reconciliation.");
  const roster=people.map((d,i)=>({personId:ids[i],name:String(d.data().displayName||"Student")}));
  const tasks=[...new Set(active.filter(c=>c.kind==="assessment").map(c=>c.taskId))];
  if(tasks.some(id=>!approvalId(id)))deny("failed-precondition","Linked assessment requires reconciliation.");
  const taskDocs=await Promise.all(tasks.map(id=>tx.get(db.doc(prefix+"assessments/"+id))));
  if(taskDocs.some(d=>d.data()?.schoolId!==schoolId||d.data()?.offeringId!==offeringId))deny("failed-precondition","Linked assessment ownership changed.");
  const taskSet=new Set(tasks),peopleSet=new Set(ids),manualIds=new Set(active.filter(c=>c.kind==="manual").map(c=>c.columnId)),columnIds=new Set(active.map(c=>c.columnId));
  if([gradeSnap,manualSnap,stateSnap].some(s=>s.docs.some(d=>d.data().schoolId!==schoolId||d.data().offeringId!==offeringId)))deny("data-loss","Score ownership requires reconciliation.");
  const scoped=snap=>snap.docs.map(d=>d.data()).filter(d=>peopleSet.has(d.personId));
  const publishedGrades=scoped(gradeSnap).filter(d=>d.status==="published"&&taskSet.has(d.taskId)).map(d=>{
    if(typeof d.awarded!=="number"||!Number.isFinite(d.awarded)||typeof d.total!=="number"||!Number.isFinite(d.total)||d.total<=0||d.awarded<0||d.awarded>d.total||!Number.isSafeInteger(d.revision)||d.revision<1)deny("failed-precondition","Published score requires reconciliation.");
    return {sourceType:SCHOOL_SOURCE,taskId:d.taskId,personId:d.personId,awarded:d.awarded,total:d.total,revision:d.revision,publishedAt:millis(d.publishedAt)};
  });
  const manualScores=scoped(manualSnap).filter(d=>manualIds.has(d.columnId)).map(d=>{
    if((d.score!==null&&(typeof d.score!=="number"||!Number.isFinite(d.score)||d.score<0))||!Number.isSafeInteger(d.revision)||d.revision<1)deny("failed-precondition","Manual score requires reconciliation.");
    return {columnId:d.columnId,personId:d.personId,score:d.score,revision:d.revision};
  });
  const cellStates=scoped(stateSnap).filter(d=>columnIds.has(d.columnId)).map(d=>{
    if(!CELL_STATUSES.has(d.status)||!Number.isSafeInteger(d.revision)||d.revision<1)deny("failed-precondition","Score status requires reconciliation.");
    return {columnId:d.columnId,personId:d.personId,status:d.status,revision:d.revision};
  });
  for(const [rows,key] of [[publishedGrades,"taskId"],[manualScores,"columnId"],[cellStates,"columnId"]]){
    if(new Set(rows.map(x=>JSON.stringify([x[key],x.personId]))).size!==rows.length)deny("data-loss","Duplicate source scores require reconciliation.");
  }
  const periodType=String(term.data().periodType||"term").trim().toLowerCase();
  if(exactAssignmentRow){
    if(exactAssignmentRow.exactAssignment?.periodType!==periodType)deny("failed-precondition","Academic period type changed.");
    const assignment=await readExactAssignmentEvidence({db,tx,prefix,schoolId,row:exactAssignmentRow,offering:{...offering,offeringId}});
    const inputs={columns,settings:assignment.settings,roster,manualScores,publishedGrades,cellStates};
    return {inputs,snapshot:computePeriodSnapshot(inputs,{exactPreview:true}),exactAssignment:assignment,periodType};
  }
  const resolvedPolicy=await resolveSchoolGradingPolicy({db,tx,prefix,schoolId,offering,periodType});
  const settings=resolvedPolicy.settings;
  if((settings.appliedSchemeId||null)!==(header.appliedSchemeId||null)||(settings.appliedSchemeRevision||null)!==(header.appliedSchemeRevision||null))deny("failed-precondition","The applied grading scheme changed.");
  if(Object.hasOwn(header,"computationEvidence")){
    if(!storedComputationEvidenceMatches(header)||pinnedComputationEvidence({schoolId,offering,settings,policy:resolvedPolicy.policy}).digest!==header.computationEvidence.digest)deny("failed-precondition","Pinned computation evidence changed. Preserve the official revision and reconcile the policy.");
  }
  const inputs={columns,settings,roster,manualScores,publishedGrades,cellStates};
  return {inputs,snapshot:computePeriodSnapshot(inputs),gradingPolicy:resolvedPolicy.policy};
}
// Read-only comparison. Never provide a finalization-ready result or accept client scores/tables.
function compareExactGradePreview({inputs,baseline,candidate,expectedSourceDigest}){
  if(typeof expectedSourceDigest!=="string"||!expectedSourceDigest||baseline.sourceDigest!==expectedSourceDigest)
    deny("failed-precondition","Saved score evidence changed. Reload the grade review.");
  const settings={...inputs.settings,gradeComputation:"exact_table_v1",academicTable:candidate.policy.academicTable,categoryWeights:candidate.policy.categoryWeights};
  const preview=computePeriodSnapshot({...inputs,settings},{exactPreview:true});
  const complete=preview.previewComplete===true&&preview.grades.every(g=>exactGradeEvidenceMatches(settings.academicTable,g));
  const prior=new Map(baseline.grades.map(g=>[g.personId,g]));
  const grades=complete?preview.grades.map(g=>({personId:g.personId,name:g.name,initialGrade:g.initialGrade,exactTransmutation:g.exactTransmutation,exactInitial:g.exactInitial,candidateFinalGrade:g.finalGrade,currentFinalGrade:prior.get(g.personId)?.finalGrade??null})): [];
  return {previewOnly:true,ready:false,previewComplete:complete,blockerCount:preview.blockerCount,blockers:preview.blockers,grades,candidateRevision:candidate.revision,approvalRevision:candidate.approvalRevision,candidateDigest:candidate.digest,sourceDigest:baseline.sourceDigest,candidateSourceDigest:preview.sourceDigest};
}
function computedGradeMatches(a,b){
  if(!a||!b||a.personId!==b.personId)return false;
  const key=v=>Array.isArray(v)?v.map(key):v&&typeof v==="object"?Object.fromEntries(Object.keys(v).sort().map(k=>[k,key(v[k])])):v;
  const values=g=>[g.initialGrade,g.periodGrade,g.finalGrade,g.categoryScores,g.cellStatuses,g.exactInitial,g.exactTransmutation];
  return JSON.stringify(key(values(a)))===JSON.stringify(key(values(b)));
}
async function verifyCanonicalOfficialSources(args){
  const {header,grades}=args;
  if(header?.gradeComputation==="exact_table_v1"){
    if(!exactOfficialFinalizationEnabled())deny("failed-precondition","Exact official grading is not enabled.");
    const {db,tx,prefix,offering}=args,assignment=(await tx.get(subjectPolicyRef(db,prefix,offering.subjectId,offering.termId))).data();
    if(assignment?.assignmentDigest!==header.exactAssignmentDigest||assignment?.revision!==header.computationEvidence?.assignmentRevision)deny("failed-precondition","The exact assigned policy changed.");
    const result=await readCanonicalOfficialSources({...args,exactAssignmentRow:assignment});
    if(!result.snapshot.previewComplete||result.snapshot.sourceDigest!==header.sourceDigest||result.snapshot.grades.length!==grades.length||result.snapshot.grades.some(g=>!grades.some(prior=>computedGradeMatches(g,prior))))deny("failed-precondition","Exact canonical score evidence changed.");
    return result.snapshot.sourceDigest;
  }
  const {snapshot}=await readCanonicalOfficialSources(args);
  if(!snapshot.ready||snapshot.sourceDigest!==header.sourceDigest||snapshot.grades.length!==grades.length||
    snapshot.grades.some(g=>!grades.some(prior=>computedGradeMatches(g,prior))))
    deny("failed-precondition","Live grade evidence changed. Finalize and submit a new revision before recording.");
  return snapshot.sourceDigest;
}
async function gradeApprovalOperation({db,ctx,input,prefix}){
  if(ctx.platformOverride)deny("permission-denied","Actual school authority is required.");
  const schoolRef=db.doc("platform_schools/"+ctx.schoolId),memberRef=db.doc(prefix+"memberships/"+ctx.uid);
  const auditRef=db.collection(prefix+"class_record_audit").doc();
  return db.runTransaction(async tx=>{
    const [school,memberDoc]=await Promise.all([tx.get(schoolRef),tx.get(memberRef)]);
    const member=memberDoc.data();
    if(!["active","pilot"].includes(school.data()?.state)||member?.schoolId!==ctx.schoolId||member.status!=="active"||!approvalId(member.personId))
      deny("permission-denied","Your school membership is unavailable.");
    const person=(await tx.get(db.doc(prefix+"people/"+member.personId))).data();
    if(person?.schoolId!==ctx.schoolId||person.kind!=="staff"||person.status!=="active"||person.authUid!==ctx.uid)
      deny("permission-denied","A linked active staff identity is required.");
    if(input.action==="list_grade_approval_queue")return listGradeApprovalQueue({db,tx,ctx,prefix,member,person,input});
    if(input.action==="get_grade_approval_policy"){
      if(!member.roles?.includes("school_admin"))deny("permission-denied","Actual School Administrator authority is required.");
      const {programId,termId}=input;
      if(!approvalId(programId)||!approvalId(termId))deny("invalid-argument","Select an exact program and period.");
      const [program,term,policy]=await Promise.all([tx.get(db.doc(prefix+"academic_programs/"+programId)),tx.get(db.doc(prefix+"terms/"+termId)),tx.get(approvalPolicyRef(db,prefix,programId,termId))]);
      if(program.data()?.schoolId!==ctx.schoolId||program.data()?.status!=="active"||term.data()?.schoolId!==ctx.schoolId||term.data()?.programId!==programId||term.data()?.status!=="active")
        deny("failed-precondition","The selected program and period are unavailable.");
      const p=policy.data();
      if(policy.exists&&!validApprovalPolicy(p,ctx.schoolId,programId,termId))deny("data-loss","Approval policy requires reconciliation.");
      return {schoolId:ctx.schoolId,programId,termId,policy:p?{revision:p.revision,stages:gradeApprovalStages(p.requiresShsCoordinator),requiresShsCoordinator:p.requiresShsCoordinator,opensAt:p.opensAt,dueAt:p.dueAt}:null};
    }
    if(input.action==="configure_grade_approval"){
      if(!member.roles?.includes("school_admin"))deny("permission-denied","Only an actual School Administrator may configure the approval chain.");
      const {programId,termId,requiresShsCoordinator,opensAt,dueAt,expectedRevision}=input;
      if(input.submissionFreezeEnabled!==undefined&&typeof input.submissionFreezeEnabled!=="boolean")deny("invalid-argument","Submission freeze must be explicit.");
      const freezeOptIn=input.submissionFreezeEnabled===true;
      if(freezeOptIn&&(process.env.ADMINERVA_ENABLE_SUBMISSION_FREEZE!=="true"||input.confirmFreezeLimitations!==true))deny("failed-precondition","Submission freeze rollout is not enabled or confirmed.");
      if(input.officialRecordingEnabled!==undefined&&typeof input.officialRecordingEnabled!=="boolean")deny("invalid-argument","Recording policy must be explicit.");
      const recordingOptIn=input.officialRecordingEnabled===true;
      if(recordingOptIn&&(process.env.ADMINERVA_ENABLE_OFFICIAL_GRADE_RECORDING!=="true"||input.confirmRecordingLimitations!==true))deny("failed-precondition","Official recording rollout is not enabled or confirmed.");
      gradeApprovalStages(requiresShsCoordinator);
      if(!approvalId(programId)||!approvalId(termId)||!Number.isSafeInteger(opensAt)||!Number.isSafeInteger(dueAt)||opensAt<0||dueAt<=opensAt||dueAt>253402300799999||!Number.isSafeInteger(expectedRevision)||expectedRevision<0||input.confirmReviewed!==true)
        deny("invalid-argument","Review the exact program, period, approval stages and submission window.");
      const reason=typeof input.reason==="string"?input.reason.trim():"";
      if(reason.length<8||reason.length>500)deny("invalid-argument","Document the school policy decision.");
      const ref=approvalPolicyRef(db,prefix,programId,termId);
      const [program,term,prior]=await Promise.all([tx.get(db.doc(prefix+"academic_programs/"+programId)),tx.get(db.doc(prefix+"terms/"+termId)),tx.get(ref)]);
      if(program.data()?.schoolId!==ctx.schoolId||program.data()?.status!=="active"||term.data()?.schoolId!==ctx.schoolId||term.data()?.programId!==programId||term.data()?.status!=="active")
        deny("failed-precondition","The selected program and period are unavailable.");
      if(prior.exists&&!validApprovalPolicy(prior.data(),ctx.schoolId,programId,termId))deny("data-loss","Existing approval policy requires reconciliation.");
      if((prior.data()?.revision||0)!==expectedRevision)deny("failed-precondition","Approval policy changed. Refresh first.");
      // Initial activation only: amendments need an explicit handoff for in-flight submissions.
      if(prior.exists)deny("failed-precondition","Existing policy is frozen until the reviewed policy-amendment workflow is available.");
      const now=FieldValue.serverTimestamp(),policy={schoolId:ctx.schoolId,programId,termId,requiresShsCoordinator,submissionFreezeEnabled:freezeOptIn,officialRecordingEnabled:recordingOptIn,opensAt,dueAt,revision:1,configuredByPersonId:member.personId,configuredByUid:ctx.uid,configuredAt:now,reason};
      tx.create(ref,policy);tx.create(auditRef,{...policy,action:"academic_grade_approval_policy_configured",workflow:"academic_grade_approval",auditSchemaVersion:1,actorUid:ctx.uid,createdAt:now});
      return {programId,termId,revision:1,stages:gradeApprovalStages(requiresShsCoordinator)};
    }
    const offeringId=checkId(input.offeringId,"Course offering ID",330),revision=input.finalizationRevision;
    if(!Number.isSafeInteger(revision)||revision<1)deny("invalid-argument","Select an exact finalized revision.");
    const submissionId=hash(offeringId,revision),ref=db.doc(prefix+"academic_grade_submissions/"+submissionId);
    const row=(await tx.get(ref)).data();
    if(row?.schoolId!==ctx.schoolId||row.offeringId!==offeringId||row.finalizationRevision!==revision||!row.approval||!["submitted_for_review","approval_chain_complete"].includes(row.state)||!approvalId(row.programId)||!approvalId(row.termId)||!approvalId(row.subjectId))
      deny("not-found","An active configured grade review is unavailable.");
    const stages=gradeApprovalStages(row.approval.requiresShsCoordinator),stage=queueStage(row,ctx.schoolId,member.personId);
    if(!stage)deny("failed-precondition","Approval stage requires reconciliation.");
    // No generic school-admin override; each stage requires its own active authority.
    let authority=null;
    if(["registrar","recording"].includes(stage)){
      if(!member.roles?.includes("registrar"))deny("permission-denied","Actual Registrar authority is required.");
    }else{
      authority=await requireAcademicAuthority({db,tx,ctx,kind:stage,scopeId:stage==="sac"?row.subjectId:stage==="shs_coordinator"?row.programId:null});
      if(authority.personId!==member.personId)deny("permission-denied","Reviewer identity changed.");
    }
    const decision=input.action==="decide_grade_approval"?input.decision:"approve";
    const reason=typeof input.reason==="string"?input.reason.trim():"";
    if(reason.length>500)deny("invalid-argument","Review rationale exceeds 500 characters.");
    const recording=stage==="recording";
    if((recording&&!["review_grade_approval","record_official_grade"].includes(input.action))||(!recording&&input.action==="record_official_grade"))deny("failed-precondition","Use the exact current review stage.");
    const next=recording?null:nextGradeApproval(row,member.personId,decision,reason);
    const finalRef=db.doc(prefix+"class_record_finalizations/"+offeringId);
    const [policyDoc,offeringDoc,sheetDoc,headDoc,headerDoc]=await Promise.all([
      tx.get(approvalPolicyRef(db,prefix,row.programId,row.termId)),tx.get(db.doc(prefix+"course_offerings/"+offeringId)),
      tx.get(db.doc(prefix+"class_records/"+offeringId)),tx.get(finalRef),tx.get(finalRef.collection("revisions").doc(String(revision)))]);
    const policy=policyDoc.data(),offering=offeringDoc.data(),sheet=sheetDoc.data(),head=headDoc.data(),header=headerDoc.data();
    if(!validApprovalPolicy(policy,ctx.schoolId,row.programId,row.termId)||policy.revision!==row.approval.policyRevision||policy.requiresShsCoordinator!==row.approval.requiresShsCoordinator||Boolean(policy.submissionFreezeEnabled)!==Boolean(row.approval.submissionFreezeEnabled)||
      offering?.schoolId!==ctx.schoolId||["yearId","termId","programId","sectionId","subjectId"].some(key=>offering[key]!==row[key])||
      sheet?.schoolId!==ctx.schoolId||sheet.revision!==row.sheetRevision||head?.releasedRevision>0||!Array.isArray(header?.personIds)||header.personIds.length>MAX_CLASS_SIZE||
      header.personIds.some(id=>!approvalId(id)))deny("failed-precondition","The policy or finalized class revision changed. Reconcile before reviewing.");
    const gradeDocs=await Promise.all(header.personIds.map(id=>tx.get(db.doc(prefix+"class_record_period_grades/"+hash(offeringId,id)+"/revisions/"+revision))));
    const grades=gradeDocs.map(doc=>doc.data());
    if(!gradeSubmissionEvidenceMatches({schoolId:ctx.schoolId,offeringId,offering,revision,sheetRevision:row.sheetRevision,sourceDigest:row.sourceDigest,head,header,grades})||row.studentCount!==header.studentCount||row.computationEvidenceDigest!==header.computationEvidence?.digest||!submissionBindingMatches(row,header))
      deny("failed-precondition","Frozen grade evidence requires reconciliation.");
    assertGradeUnlocked(head);
    const frozen=row.approval.submissionFreezeEnabled===true;
    if(frozen&&(!freezeMatches(head,ctx.schoolId,offeringId,submissionId,row.sourceDigest)||head.submissionFreeze.state!=="locked"||row.submissionFreeze?.submissionId!==submissionId))deny("data-loss","Submission lock requires reconciliation.");
    if(header.gradeComputation==="exact_table_v1"&&(!frozen||!policy.officialRecordingEnabled||!row.approval.officialRecordingEnabled))deny("failed-precondition","Exact grades require submission freeze and official recording.");
    if(frozen&&!recording&&input.action==="decide_grade_approval"&&decision==="approve")await verifyCanonicalOfficialSources({db,tx,schoolId:ctx.schoolId,prefix,offeringId,offering,sheet,header,grades});
    if(recording){
      if(input.action==="record_official_grade"&&!officialRecordingEnabled(policy,row.approval))deny("failed-precondition","Official recording is not enabled for this deployment and school policy.");
      const decisions=await Promise.all(stages.map((_,i)=>tx.get(ref.collection("decisions").doc(String(i+2)))));
      if(!officialApprovalHistoryMatches(row,decisions.map(d=>d.data()),ctx.schoolId,submissionId))deny("data-loss","The complete independent approval history requires reconciliation.");
      await verifyCanonicalOfficialSources({db,tx,schoolId:ctx.schoolId,prefix,offeringId,offering,sheet,header,grades});
      const priorRelease=await tx.get(db.collection(prefix+"class_record_audit").where("offeringId","==",offeringId).where("action","==","class_record_final_grade_released").limit(1));
      if(priorRelease.size)deny("failed-precondition","A prior release requires the formal grade correction or migration workflow.");
    }
    if(input.action==="review_grade_approval")return {submissionId,offeringId,finalizationRevision:revision,revision:row.revision,stage,stages,studentCount:row.studentCount,recordingReady:recording,recordingEnabled:recording&&officialRecordingEnabled(policy,row.approval),
      grades:grades.map(g=>({personId:g.personId,name:String(g.studentNameSnapshot||"Student"),finalGrade:g.finalGrade})),sourceDigest:row.sourceDigest};
    if(input.expectedRevision!==row.revision||input.expectedStage!==stage||input.expectedSourceDigest!==row.sourceDigest||input.confirmReviewed!==true)
      deny("failed-precondition","Review the exact current stage and grade evidence before deciding.");
    if(recording){
      const now=FieldValue.serverTimestamp(),officialRecording={schoolId:ctx.schoolId,offeringId,submissionId,finalizationRevision:revision,sourceDigest:row.sourceDigest,...(row.computationEvidenceDigest?{computationEvidenceDigest:row.computationEvidenceDigest}:{}),...exactSubmissionBinding(header),policyRevision:policy.revision,recordedByPersonId:member.personId,recordedByUid:ctx.uid,recordedAt:now};
      const event={...officialRecording,yearId:row.yearId,termId:row.termId,programId:row.programId,sectionId:row.sectionId,subjectId:row.subjectId,
        action:"academic_final_grades_officially_recorded",workflow:"academic_grade_approval",auditSchemaVersion:1,actorUid:ctx.uid,actorPersonId:member.personId,actorAuthority:"registrar",studentCount:row.studentCount,revision:row.revision+1,createdAt:now};
      tx.update(finalRef,{officialRecording,updatedAt:now});
      tx.update(ref,{state:"officially_recorded",revision:row.revision+1,officialRecording,updatedAt:now});
      tx.create(ref.collection("decisions").doc(String(row.revision+1)),event);tx.create(auditRef,event);
      return {submissionId,revision:row.revision+1,state:"officially_recorded",nextStage:null};
    }
    const now=FieldValue.serverTimestamp(),event={schoolId:ctx.schoolId,offeringId,submissionId,yearId:row.yearId,termId:row.termId,programId:row.programId,sectionId:row.sectionId,subjectId:row.subjectId,
      finalizationRevision:revision,sourceDigest:row.sourceDigest,...(row.computationEvidenceDigest?{computationEvidenceDigest:row.computationEvidenceDigest}:{}),...exactSubmissionBinding(header),policyRevision:policy.revision,revision:next.revision,stage,decision,reason:reason||null,previousState:row.state,state:next.state,
      actorUid:ctx.uid,actorPersonId:member.personId,actorAuthority:stage,appointmentRevision:authority?.appointmentRevision||null,authorityRevision:authority?.authorityRevision||null,createdAt:now};
    if(frozen&&decision==="return")tx.update(finalRef,{submissionFreeze:{...head.submissionFreeze,state:"returned",returnDecisionRevision:next.revision,returnedByPersonId:member.personId,returnedAt:now},updatedAt:now});
    tx.update(ref,{...next,updatedAt:now});tx.create(ref.collection("decisions").doc(String(next.revision)),event);
    tx.create(auditRef,{...event,action:"academic_grade_approval_decided",workflow:"academic_grade_approval",auditSchemaVersion:1});
    return {submissionId,revision:next.revision,state:next.state,nextStage:next.state==="submitted_for_review"?stages[next.approval.stageIndex]:null};
  });
}

function createSchoolClassRecordService({db,resolveUsers=null}){
  return async request=>{
    const input=request.data||{};
    const ctx=await getSchoolContext({db,request,schoolId:input.schoolId});
    if(exactSchemeActions.has(input.action))return exactSchemeOperation({db,ctx,input,prefix:"schools/"+ctx.schoolId+"/",cleanSettings});
    if(deliberationActions.has(input.action))return deliberationOperation({db,ctx,input,prefix:"schools/"+ctx.schoolId+"/",officialRecordingMatches,gradeSubmissionEvidenceMatches,recordedApprovalReleaseMatches,gradeApprovalStages});
    if(["get_subject_grading_policy","preview_subject_grading_policy","preview_exact_subject_grading_policy","stage_exact_subject_grading_policy","authorize_exact_subject_grading_policy","assign_subject_grading_policy"].includes(input.action))return subjectPolicyOperation({db,ctx,prefix:"schools/"+ctx.schoolId+"/",input,cleanSettings,resolveSchoolGradingPolicy,settingsCoreKey});
    if(["list_grade_corrections","get_grade_correction","submit_grade_correction","withdraw_grade_correction","review_grade_correction","decide_grade_correction","apply_grade_correction","review_corrected_grade_release","release_corrected_grade"].includes(input.action))return correctionOperation({db,ctx,input,prefix:"schools/"+ctx.schoolId+"/",officialRecordingMatches,validApprovalPolicy,gradeApprovalStages,readCanonicalOfficialSources,computePeriodSnapshot,gradeSubmissionEvidenceMatches,computationEvidenceSetMatches,recordedApprovalReleaseMatches});
    if(["configure_grade_approval","get_grade_approval_policy","list_grade_approval_queue","review_grade_approval","decide_grade_approval","record_official_grade"].includes(input.action))return gradeApprovalOperation({db,ctx,input,prefix:"schools/"+ctx.schoolId+"/"});
    const teacher=ctx.roles.includes("teacher"),admin=ctx.roles.includes("school_admin");
    if(!teacher&&!admin)
      deny("permission-denied","Class Record access requires a school teacher or school administrator role.");

    const prefix="schools/"+ctx.schoolId+"/";
    const schoolRef=db.doc("platform_schools/"+ctx.schoolId);
    const membershipRef=db.doc(prefix+"memberships/"+ctx.uid);
    async function verifySchoolAdmin(tx){
      if(ctx.platformOverride)return;
      const [school,membership]=await Promise.all([tx.get(schoolRef),tx.get(membershipRef)]);
      if(!school.exists||!["active","pilot"].includes(school.data().state)||!membership.exists||
         membership.data().schoolId!==ctx.schoolId||membership.data().status!=="active"||
         !Array.isArray(membership.data().roles)||!membership.data().roles.includes("school_admin"))
        deny("permission-denied","Your school administration permission changed. Refresh before saving.");
    }
    if(input.action==="list_schemes"){
      const includeArchived=admin&&input.includeArchived===true;
      const snap=await db.collection(prefix+"grading_schemes").limit(51).get();
      if(snap.size===51)deny("resource-exhausted","Grading scheme list requires pagination.");
      return {schemes:snap.docs.map(doc=>({schemeId:doc.id,...doc.data()}))
        .filter(item=>item.schoolId===ctx.schoolId&&(includeArchived||item.status==="active"))
        .map(item=>({
          schemeId:item.schemeId,name:String(item.name||"Grading scheme"),
          description:String(item.description||""),status:item.status||"active",
          revision:Number(item.revision)||1,
          settings:cleanSettings(item.settings||{}),
          applicability:cleanSchemeApplicability(item.applicability||{}),
          updatedAt:millis(item.updatedAt)
        })).sort((a,b)=>a.name.localeCompare(b.name,undefined,{sensitivity:"base"}))};
    }
    if(["save_scheme","archive_scheme","restore_scheme"].includes(input.action)){
      if(!admin)deny("permission-denied","School administration is required to manage grading schemes.");
      const schemeId=checkId(String(input.schemeId||""),"Grading scheme ID",80);
      const schemeRef=db.doc(prefix+"grading_schemes/"+schemeId);
      const expectedRevision=Number(input.expectedRevision);
      if(!Number.isInteger(expectedRevision)||expectedRevision<0)
        deny("invalid-argument","Grading scheme revision is invalid.");
      const auditRef=db.collection(prefix+"grading_scheme_audit").doc();
      const lifecycleReason=input.action==="save_scheme"?null:
        text(input.reason,"Grading policy lifecycle reason",500);
      if(lifecycleReason&&lifecycleReason.length<12)
        deny("invalid-argument","Explain the grading policy lifecycle change in at least 12 characters.");
      const requestedApplicability=input.action==="save_scheme"?
        cleanSchemeApplicability(input.applicability||{}):null;
      let result;
      await db.runTransaction(async tx=>{
        await verifySchoolAdmin(tx);
        const current=await tx.get(schemeRef),prior=current.exists?current.data():null;
        const priorRevision=prior?Number(prior.revision)||0:0;
        if(prior&&prior.schoolId!==ctx.schoolId)deny("permission-denied","Grading scheme belongs to another school.");
        if(priorRevision!==expectedRevision)
          deny("failed-precondition","This grading scheme changed. Reload it before saving.");
        const now=FieldValue.serverTimestamp();
        if(input.action==="save_scheme"){
          if(prior&&(prior.status||"active")!=="active")
            deny("failed-precondition","Restore this grading policy before editing it.");
          const name=text(input.name,"Grading scheme name",120);
          const description=String(input.description||"").trim();
          if(description.length>300)deny("invalid-argument","Grading scheme description cannot exceed 300 characters.");
          const schemeSettings=cleanSettings(input.settings||{});
          const total=schemeSettings.categoryWeights.reduce((sum,row)=>sum+row.weight,0);
          if(!schemeSettings.categoryWeights.length||Math.abs(total-100)>0.001)
            deny("invalid-argument","A school grading scheme must contain category weights totaling exactly 100 percent.");
          const storedSettings={
            categoryWeights:schemeSettings.categoryWeights,
            gradeComputation:schemeSettings.gradeComputation
          };
          const [program,subject,section]=await Promise.all([
            requestedApplicability.programId?
              tx.get(db.doc(prefix+"academic_programs/"+requestedApplicability.programId)):Promise.resolve(null),
            requestedApplicability.subjectId?
              tx.get(db.doc(prefix+"subjects/"+requestedApplicability.subjectId)):Promise.resolve(null),
            requestedApplicability.sectionId?
              tx.get(db.doc(prefix+"sections/"+requestedApplicability.sectionId)):Promise.resolve(null)
          ]);
          if(program&&(!program.exists||program.data().schoolId!==ctx.schoolId||program.data().status!=="active"))
            deny("failed-precondition","The grading scheme program/division is unavailable or inactive.");
          if(subject&&(!subject.exists||subject.data().schoolId!==ctx.schoolId||subject.data().status!=="active"))
            deny("failed-precondition","The grading scheme subject is unavailable or inactive.");
          if(section&&(!section.exists||section.data().schoolId!==ctx.schoolId||section.data().status!=="active"))
            deny("failed-precondition","The grading scheme section is unavailable or inactive.");
          if(section&&requestedApplicability.programId&&section.data().programId!==requestedApplicability.programId)
            deny("failed-precondition","The selected section belongs to another program/division.");

          const activeSchemes=await tx.get(
            db.collection(prefix+"grading_schemes").where("status","==","active").limit(51));
          if(activeSchemes.size===51)
            deny("resource-exhausted","Active grading policies require pagination before overlap can be validated safely.");
          const requestedSpecificity=schemeSpecificity(requestedApplicability);
          const sameSpecificity=activeSchemes.docs.filter(doc=>{
            const data=doc.data();
            return doc.id!==schemeId&&data.schoolId===ctx.schoolId&&data.status==="active"&&
              schemeSpecificity(data.applicability||{})===requestedSpecificity;
          });
          const sectionIds=[...new Set([
            requestedApplicability.sectionId,
            ...sameSpecificity.map(doc=>cleanSchemeApplicability(doc.data().applicability||{}).sectionId)
          ].filter(Boolean))];
          const sectionDocs=await Promise.all(sectionIds.map(sectionId=>
            tx.get(db.doc(prefix+"sections/"+sectionId))));
          const sectionPrograms=new Map(sectionDocs.filter(doc=>doc.exists&&doc.data().schoolId===ctx.schoolId)
            .map(doc=>[doc.id,doc.data().programId||null]));
          const collision=sameSpecificity.find(doc=>
            schemeScopesOverlap(requestedApplicability,doc.data().applicability||{},{sectionPrograms}));
          if(collision)
            deny("failed-precondition","This grading policy overlaps active policy “"+
              String(collision.data().name||collision.id).slice(0,120)+
              "” at the same specificity. Narrow one policy's applicability or archive the conflicting policy before saving.");
          const revision=priorRevision+1;
          const values={schoolId:ctx.schoolId,name,description,status:"active",
            settings:storedSettings,applicability:requestedApplicability,
            revision,updatedByUid:ctx.uid,updatedAt:now};
          if(prior)tx.update(schemeRef,values);
          else tx.create(schemeRef,{...values,createdByUid:ctx.uid,createdAt:now});
          tx.create(auditRef,{schoolId:ctx.schoolId,schemeId,actorUid:ctx.uid,
            action:prior?"grading_scheme_updated":"grading_scheme_created",
            revision,createdAt:now});
          result={schemeId,name,description,status:"active",settings:storedSettings,
            applicability:requestedApplicability,revision};
        }else{
          if(!prior)deny("not-found","Grading scheme does not exist.");
          const restoring=input.action==="restore_scheme",status=restoring?"active":"archived";
          if(prior.status===status){result={schemeId,status,revision:priorRevision};return;}
          if(restoring){
            if(prior.status!=="archived")
              deny("failed-precondition","Only an archived grading policy can be restored.");
            const restoredApplicability=cleanSchemeApplicability(prior.applicability||{});
            const [program,subject,section,activeSchemes]=await Promise.all([
              restoredApplicability.programId?
                tx.get(db.doc(prefix+"academic_programs/"+restoredApplicability.programId)):Promise.resolve(null),
              restoredApplicability.subjectId?
                tx.get(db.doc(prefix+"subjects/"+restoredApplicability.subjectId)):Promise.resolve(null),
              restoredApplicability.sectionId?
                tx.get(db.doc(prefix+"sections/"+restoredApplicability.sectionId)):Promise.resolve(null),
              tx.get(db.collection(prefix+"grading_schemes").where("status","==","active").limit(51))
            ]);
            if(program&&(!program.exists||program.data().schoolId!==ctx.schoolId||program.data().status!=="active"))
              deny("failed-precondition","Restore the grading policy's program/division before restoring this policy.");
            if(subject&&(!subject.exists||subject.data().schoolId!==ctx.schoolId||subject.data().status!=="active"))
              deny("failed-precondition","Restore the grading policy's subject before restoring this policy.");
            if(section&&(!section.exists||section.data().schoolId!==ctx.schoolId||section.data().status!=="active"))
              deny("failed-precondition","Restore the grading policy's section before restoring this policy.");
            if(section&&restoredApplicability.programId&&section.data().programId!==restoredApplicability.programId)
              deny("failed-precondition","The grading policy section no longer belongs to its configured program/division.");
            if(activeSchemes.size===51)
              deny("resource-exhausted","Active grading policies require pagination before restore overlap can be validated safely.");
            const restoredSpecificity=schemeSpecificity(restoredApplicability);
            const sameSpecificity=activeSchemes.docs.filter(doc=>{
              const data=doc.data();
              return doc.id!==schemeId&&data.schoolId===ctx.schoolId&&data.status==="active"&&
                schemeSpecificity(data.applicability||{})===restoredSpecificity;
            });
            const sectionIds=[...new Set([
              restoredApplicability.sectionId,
              ...sameSpecificity.map(doc=>cleanSchemeApplicability(doc.data().applicability||{}).sectionId)
            ].filter(Boolean))];
            const sectionDocs=await Promise.all(sectionIds.map(sectionId=>
              tx.get(db.doc(prefix+"sections/"+sectionId))));
            const sectionPrograms=new Map(sectionDocs.filter(doc=>doc.exists&&doc.data().schoolId===ctx.schoolId)
              .map(doc=>[doc.id,doc.data().programId||null]));
            const collision=sameSpecificity.find(doc=>
              schemeScopesOverlap(restoredApplicability,doc.data().applicability||{},{sectionPrograms}));
            if(collision)
              deny("failed-precondition","This archived grading policy now overlaps active policy “"+
                String(collision.data().name||collision.id).slice(0,120)+
                "” at the same specificity. Narrow or archive the conflicting policy before restoring this one.");
          }else if(prior.status!=="active"){
            deny("failed-precondition","Only an active grading policy can be archived.");
          }
          const revision=priorRevision+1;
          tx.update(schemeRef,{status,revision,updatedByUid:ctx.uid,updatedAt:now,
            ...(restoring?{restoredAt:now,restoredByUid:ctx.uid,restoreReason:lifecycleReason}:
              {archivedAt:now,archivedByUid:ctx.uid,archiveReason:lifecycleReason})});
          tx.create(auditRef,{schoolId:ctx.schoolId,schemeId,actorUid:ctx.uid,
            action:status==="archived"?"grading_scheme_archived":"grading_scheme_restored",
            reason:lifecycleReason,revision,createdAt:now});
          result={schemeId,status,revision};
        }
      });
      return result;
    }

    if(!teacher)
      deny("permission-denied","An active teacher assignment is required to open a Class Record.");
    const offeringId=checkId(String(input.offeringId||""),"Course offering ID",330);
    const offeringRef=db.doc(prefix+"course_offerings/"+offeringId);
    const grantRef=db.doc(prefix+"staff_assignments/"+rowKey(ctx.uid,offeringId));
    const sheetRef=db.doc(prefix+"class_records/"+offeringId);

    function resolveClassLead(offering,activeTeacherUids){
      const ids=[...new Set((activeTeacherUids||[]).filter(Boolean))],
        configured=typeof offering?.primaryTeacherUid==="string"?offering.primaryTeacherUid:"";
      if(configured&&ids.includes(configured))
        return {primaryTeacherUid:configured,source:"explicit",needsReview:false};
      if(ids.length===1)
        return {primaryTeacherUid:ids[0],source:configured?"inferred_stale":"inferred",needsReview:Boolean(configured)};
      return {primaryTeacherUid:"",source:configured?"stale":ids.length?"missing":"none",
        needsReview:ids.length>0||Boolean(configured)};
    }
    async function classLeadState(offering,{tx=null}={}){
      const query=db.collection(prefix+"staff_assignments").where("offeringId","==",offeringId).limit(21),
        snap=tx?await tx.get(query):await query.get();
      if(snap.size===21)
        deny("resource-exhausted","This offering has more than 20 teacher assignments. Paginated collaborator review is required.");
      const active=snap.docs.filter(doc=>doc.data().schoolId===ctx.schoolId&&
        doc.data().offeringId===offeringId&&doc.data().status==="active"),
        activeTeacherUids=active.map(doc=>doc.data().teacherUid),
        lead=resolveClassLead(offering,activeTeacherUids);
      return {...lead,active};
    }
    async function verifyOffering({requirePrimary=false}={}){
      const [offering,grant]=await Promise.all([offeringRef.get(),grantRef.get()]);
      if(!offering.exists||offering.data().schoolId!==ctx.schoolId)
        deny("not-found","This course offering is unavailable.");
      if(!ctx.platformOverride&&(!grant.exists||grant.data().schoolId!==ctx.schoolId||
         grant.data().teacherUid!==ctx.uid||grant.data().offeringId!==offeringId||
         grant.data().status!=="active"))
        deny("permission-denied","Only an actively assigned teacher can use this class record.");
      if(requirePrimary&&!ctx.platformOverride){
        const lead=await classLeadState(offering.data());
        if(!lead.primaryTeacherUid)
          deny("failed-precondition","This class needs an explicit Primary Teacher before the formal Class Record can be changed.");
        if(lead.primaryTeacherUid!==ctx.uid)
          deny("permission-denied","Only the Primary Teacher may change or finalize the formal Class Record. Co-teachers retain read access.");
      }
      return offering.data();
    }
    async function requirePrimaryInTransaction(tx,offering,{allowRecorded=false,submissionRetry=false}={}){
      if(!allowRecorded){if(submissionRetry){const head=(await tx.get(db.doc(prefix+"class_record_finalizations/"+offeringId))).data();assertGradeUnlocked(head);}else await assertOfferingGradeWritable({db,tx,schoolId:ctx.schoolId,offeringId});}
      if(ctx.platformOverride)return;
      const lead=await classLeadState(offering,{tx});
      if(!lead.primaryTeacherUid)
        deny("failed-precondition","This class needs an explicit Primary Teacher before the formal Class Record can be changed.");
      if(lead.primaryTeacherUid!==ctx.uid)
        deny("permission-denied","Primary Teacher ownership changed. Reload Class Record before saving.");
    }
    async function activeOfferingTeachers(offering){
      const lead=await classLeadState(offering);
      const memberships=await Promise.all(lead.active.map(doc=>
        db.doc(prefix+"memberships/"+doc.data().teacherUid).get()));
      return {
        lead:{primaryTeacherUid:lead.primaryTeacherUid,source:lead.source,needsReview:lead.needsReview},
        teachers:lead.active.map((doc,index)=>({
          teacherUid:doc.data().teacherUid,
          name:memberships[index].exists&&memberships[index].data().schoolId===ctx.schoolId?
            String(memberships[index].data().displayName||"Teacher"):"Teacher",
          role:doc.data().teacherUid===lead.primaryTeacherUid?"primary":"co_teacher",
          current:doc.data().teacherUid===ctx.uid
        })).sort((a,b)=>a.role===b.role?
          a.name.localeCompare(b.name,undefined,{sensitivity:"base"}):a.role==="primary"?-1:1)
      };
    }
    async function offeringLabels(offering){
      const [program,year,term,section,subject]=await Promise.all([
        db.doc(prefix+"academic_programs/"+checkId(offering.programId,"Academic program ID",80)).get(),
        db.doc(prefix+"academic_years/"+checkId(offering.yearId,"Academic year ID",80)).get(),
        db.doc(prefix+"terms/"+checkId(offering.termId,"Academic period ID",80)).get(),
        db.doc(prefix+"sections/"+checkId(offering.sectionId,"Section ID",80)).get(),
        db.doc(prefix+"subjects/"+checkId(offering.subjectId,"Subject ID",80)).get()
      ]);
      const name=doc=>doc.exists&&doc.data().schoolId===ctx.schoolId?
        String(doc.data().name||"").trim():"";
      return {
        programName:name(program),yearName:name(year),termName:name(term),
        periodType:term.exists&&term.data().schoolId===ctx.schoolId?
          String(term.data().periodType||"term").trim().toLowerCase():"term",
        sectionName:name(section),subjectName:name(subject)
      };
    }
    async function legacyBridgeAllowed(){
      if(ctx.schoolId!==LEGACY_BRIDGE_SCHOOL||typeof resolveUsers!=="function")return false;
      const school=await db.doc("platform_schools/"+ctx.schoolId).get();
      return !school.exists||school.data().compatibilityMode!=="v4_only";
    }
    async function ownedSchoolAssessments(){
      const snap=await db.collection(prefix+"assessments")
        .where("offeringId","==",offeringId).limit(101).get();
      if(snap.size===101)
        deny("resource-exhausted","This class has too many school assessment deployments for the current Class Record view.");
      return snap.docs.filter(doc=>{
        const data=doc.data();
        return data.schoolId===ctx.schoolId&&
          (ctx.platformOverride||(data.reviewerUid||data.ownerUid)===ctx.uid);
      }).map(doc=>({
        sourceType:SCHOOL_SOURCE,
        taskId:doc.id,
        title:String(doc.data().title||"Untitled assessment"),
        submissionSource:doc.data().submissionSource||"studio",
        lifecycle:doc.data().lifecycle||"active",
        dueAt:millis(doc.data().dueAt),
        maxPoints:rubricTotal(doc.data()),
        categorySuggestion:String(doc.data().assessmentType||"").trim().slice(0,60),
        published:doc.data().published===true,
        linkable:doc.data().status==="deployed"&&["active","closed"].includes(doc.data().lifecycle||"active"),
        historical:doc.data().status!=="deployed"||["archived","cancelled"].includes(doc.data().lifecycle||"active"),
        gradeRoute:"school-gradebook.html?view=review&task="+encodeURIComponent(doc.id)
      })).filter(task=>task.maxPoints>0);
    }
    async function ownedLegacyPersonalizedAssessments(sectionName){
      if(!sectionName||!(await legacyBridgeAllowed()))return [];
      const [modern,early]=await Promise.all([
        db.collection("assessments").where("ownerUid","==",ctx.uid).limit(201).get(),
        db.collection("assessments").where("ownerUID","==",ctx.uid).limit(201).get()
      ]);
      if(modern.size===201||early.size===201)
        deny("resource-exhausted","Your legacy assessment library requires pagination before all Personalized assessments can be shown.");
      const owned=[...new Map([...modern.docs,...early.docs].map(doc=>[doc.id,doc])).values()];
      return owned.map(doc=>({id:doc.id,...doc.data()})).filter(task=>{
        const assigned=new Set([
          ...(Array.isArray(task.sectionIds)?task.sectionIds:[]),
          ...(Array.isArray(task.deployments)?task.deployments.map(item=>item?.section):[])
        ].filter(value=>typeof value==="string"&&value.trim()));
        return task.schemaVersion===3&&task.submissionSource==="studio"&&
          task.assessmentFormat==="studio_code"&&
          (task.assessmentMode==="personalized"||task.personalizedTask?.enabled===true)&&
          assigned.has(sectionName);
      }).map(task=>({
        sourceType:LEGACY_PERSONALIZED_SOURCE,
        taskId:task.id,
        title:String(task.title||"Untitled Personalized Studio assessment"),
        submissionSource:"studio",
        lifecycle:task.published===false?"unpublished":"active",
        dueAt:null,
        maxPoints:Number(task.maxScore),
        categorySuggestion:String(task.type||"").trim().slice(0,60),
        published:task.published!==false,
        linkable:true,
        historical:false,
        gradeRoute:"gradebook.html?"+new URLSearchParams({section:sectionName,assessment:task.id}).toString(),
        reviewRoute:"studio-submissions.html?"+new URLSearchParams({assessment:task.id,section:sectionName}).toString()
      })).filter(task=>Number.isFinite(task.maxPoints)&&task.maxPoints>0);
    }
    async function ownedHistoricalAssessments(offering,labels,requestedIds=[]){
      // Read only original assessments owned by this verified teacher, and only
      // from the confirmed legacy origin. Never enumerate another tenant.
      const stats={supported:ctx.schoolId===LEGACY_BRIDGE_SCHOOL&&ctx.compatibilityMode!=="v4_only",ownedCount:0,
        availableCount:0,sectionReviewCount:0,subjectReviewCount:0,subjectMismatchCount:0,
        noSectionCount:0,invalidScoreCount:0,originMismatchCount:0};
      if(!stats.supported)return {items:[],stats};
      const [modern,early]=await Promise.all([
        db.collection("assessments").where("ownerUid","==",ctx.uid).limit(501).get(),
        db.collection("assessments").where("ownerUID","==",ctx.uid).limit(501).get()
      ]);
      if(modern.size===501||early.size===501)
        deny("resource-exhausted","Historical assessment library exceeds the bounded picker capacity.");
      const owned=[...new Map([...modern.docs,...early.docs].map(doc=>[doc.id,doc])).values()];
      stats.ownedCount=owned.length;
      const candidates=new Map(owned.filter(doc=>originalOwnerUid(doc.data())===ctx.uid)
        .map(doc=>[doc.id,{doc,custodyGrant:null}]));
      const delegations=await db.collection(prefix+"legacy_assessment_custody")
        .where("teacherUid","==",ctx.uid).limit(51).get();
      if(delegations.size>=51)deny("resource-exhausted","Legacy custody approvals need pagination.");
      for(const record of delegations.docs){
        const grant=record.data();
        if(grant.status!=="active"||grant.schoolId!==ctx.schoolId||
           grant.offeringId!==offeringId||candidates.has(grant.assessmentId))continue;
        const original=await db.doc("assessments/"+grant.assessmentId).get();
        if(!original.exists)continue;
        const verified=await authorizedTeacherCustody({
          db,schoolId:ctx.schoolId,teacherUid:ctx.uid,assessmentId:grant.assessmentId,
          offeringId,task:original.data()
        });
        if(verified)candidates.set(original.id,{doc:original,custodyGrant:verified.grant});
      }
      // The exact-ID finder must not disagree with the Class Record picker.
      // A targeted original may have a valid direct custody grant even when
      // the bounded list query does not enumerate it. Resolve the SAME
      // authenticated source here and again during save_layout, never relying
      // on the client-provided metadata or copying historical grade rows.
      const requested=[...new Set(requestedIds.map(id=>
        checkId(String(id||""),"Historical assessment ID",160)))];
      if(requested.length>MAX_COLUMNS)
        deny("resource-exhausted","Too many historical source IDs requested.");
      for(const taskId of requested){
        if(candidates.has(taskId))continue;
        const doc=await db.doc("assessments/"+taskId).get();
        if(!doc.exists||!validOrigin(doc.data(),ctx.schoolId))continue;
        const owned=originalOwnerUid(doc.data())===ctx.uid;
        const delegation=owned?null:await authorizedTeacherCustody({
          db,schoolId:ctx.schoolId,teacherUid:ctx.uid,assessmentId:taskId,
          offeringId,task:doc.data()
        });
        if(owned||delegation)
          candidates.set(taskId,{doc,custodyGrant:delegation?.grant||null});
      }
      const items=[];
      for(const {doc,custodyGrant} of candidates.values()){
        const task=doc.data(),sections=historicalSections(task);
        if(!validOrigin(task,ctx.schoolId)){stats.originMismatchCount++;continue;}
        const matchesSubject=historicalSubjectMatches(task.subject,labels.subjectName);
        if(!matchesSubject)stats.subjectMismatchCount++;
        const maximum=custodyMaximum(task,custodyGrant);
        if(!Number.isFinite(maximum)||maximum<=0||maximum>10000){stats.invalidScoreCount++;continue;}
        if(!sections.length&&!identityOnlyCustody(custodyGrant)){stats.noSectionCount++;continue;}
        const mapping=historicalMapping({task,taskId:doc.id,schoolId:ctx.schoolId,
          ownerUid:ctx.uid,offering,offeringId,labels,
          ...(custodyGrant?{custodyGrant,sourceSectionName:custodyGrant.originalSection,
            verifiedSection:true,verifiedSubject:true}:{})});
        if(mapping)stats.availableCount++;
        else if(!matchesSubject)stats.subjectReviewCount++;
        else stats.sectionReviewCount++;
        const studio=task.schemaVersion===3||task.submissionSource==="studio"||task.assessmentFormat==="studio_code";
        items.push({
          sourceType:HISTORICAL_SOURCE,taskId:doc.id,title:String(task.title||"Historical assessment").slice(0,160),
          submissionSource:studio?"studio":"github",lifecycle:"historical",
          maxPoints:maximum,categorySuggestion:String(task.type||"").trim().slice(0,60),
          published:task.published!==false,linkable:Boolean(mapping),
          historicalSectionReview:!mapping,historicalSubjectReview:!matchesSubject&&!custodyGrant,
          originalSubjectName:typeof task.subject==="string"?task.subject.trim().slice(0,120):"",
          sourceSections:!mapping?sections.slice(0,40):[],
          historical:true,historicalMapping:mapping,
          periodLabel:labels.yearName+" · "+labels.termName,
          gradeRoute:"school-gradebook.html?view=review&task="+
            encodeURIComponent("legacy:"+doc.id+(custodyGrant?"@"+offeringId:"")),
          ...(custodyGrant?{custodyApproved:true,originalSection:custodyGrant.originalSection}:{})
        });
      }
      return {items,stats};
    }
    async function availableAssessments(offering,labels,requestedHistoricalIds=[]){
      const [school,legacy,historical]=await Promise.all([
        ownedSchoolAssessments(),
        ownedLegacyPersonalizedAssessments(labels.sectionName),
        ownedHistoricalAssessments(offering,labels,requestedHistoricalIds)
      ]);
      const historicalIds=new Set(historical.items.map(task=>task.taskId));
      const items=[...school,...legacy.map(task=>historicalIds.has(task.taskId)?{...task,linkable:false}:task),
        ...historical.items].sort((a,b)=>
        a.title.localeCompare(b.title,undefined,{sensitivity:"base"})||
        a.sourceType.localeCompare(b.sourceType));
      return {items,historicalAvailability:historical.stats};
    }
    async function classRoster(){
      return readOfficialClassRoster({db,schoolId:ctx.schoolId,offeringId,maxClassSize:MAX_CLASS_SIZE});
    }
    async function legacyStudentPersonMap(roster,sectionName){
      const mapping=new Map();
      if(!sectionName||!(await legacyBridgeAllowed()))return mapping;
      const uids=[...new Set(roster.map(row=>row.authUid).filter(Boolean))];
      if(!uids.length)return mapping;
      let users=[];
      try{users=await resolveUsers(uids);}
      catch{return mapping;}
      const emailToPerson=new Map();
      for(const user of users||[]){
        const email=normalizeEmail(user?.email);
        const row=roster.find(item=>item.authUid===user?.uid);
        if(email&&row)emailToPerson.set(email,row.personId);
      }
      if(!emailToPerson.size)return mapping;
      const legacy=await db.collection("students").where("section","==",sectionName).limit(201).get();
      if(legacy.size===201)
        deny("resource-exhausted","Legacy class identity mapping requires pagination before Personalized grades can be consolidated.");
      for(const doc of legacy.docs){
        const personId=emailToPerson.get(normalizeEmail(doc.data().email));
        if(personId)mapping.set(doc.id,personId);
      }
      return mapping;
    }
    async function legacyPublishedGrades(columns,roster,sectionName,available){
      const linked=columns.filter(column=>column.kind==="assessment"&&
        (column.assessmentSource||SCHOOL_SOURCE)===LEGACY_PERSONALIZED_SOURCE);
      if(!linked.length)return [];
      const studentToPerson=await legacyStudentPersonMap(roster,sectionName);
      if(!studentToPerson.size)return [];
      const taskIds=[...new Set(linked.map(column=>column.taskId))];
      const pages=await Promise.all(taskIds.map(taskId=>
        db.collection("student_grades").where("taskId","==",taskId).limit(201).get()));
      if(pages.some(page=>page.size===201))
        deny("resource-exhausted","A Personalized assessment grade set requires pagination before Class Record can consolidate it.");
      const latest=new Map();
      for(const page of pages)for(const doc of page.docs){
        const data=doc.data();
        if(data.published!==true)continue;
        const personId=studentToPerson.get(data.studentId);
        if(!personId)continue;
        const score=Number(data.score),total=Number(data.maxScore);
        if(!Number.isFinite(score)||!Number.isFinite(total)||total<=0)continue;
        const key=data.taskId+"::"+personId;
        const candidate={
          sourceType:LEGACY_PERSONALIZED_SOURCE,taskId:data.taskId,personId,
          awarded:score,total,revision:Number(data.gradeVersion)||1,
          publishedAt:millis(data.publishedAt)||millis(data.updatedAt)||millis(data.gradedAt)||0
        };
        const prior=latest.get(key);
        if(!prior||candidate.revision>prior.revision||
           (candidate.revision===prior.revision&&candidate.publishedAt>prior.publishedAt))
          latest.set(key,candidate);
      }
      return [...latest.values()];
    }

    async function buildWorkspaceData(){
      const offering=await verifyOffering();
      const labels=await offeringLabels(offering);
      const gradingPolicy=await resolveSchoolGradingPolicy({
        db,prefix,schoolId:ctx.schoolId,offering,periodType:labels.periodType
      });
      const finalizationRef=db.doc(prefix+"class_record_finalizations/"+offeringId);
      const [roster,discovery,sheet,gradeSnap,manualSnap,cellStateSnap,finalizationDoc,collaboratorState]=await Promise.all([
        classRoster(),
        availableAssessments(offering,labels),
        sheetRef.get(),
        db.collection(prefix+"student_grades").where("offeringId","==",offeringId).limit(MAX_SCORE_CELLS+1).get(),
        db.collection(prefix+"class_record_scores").where("offeringId","==",offeringId).limit(MAX_SCORE_CELLS+1).get(),
        db.collection(prefix+"class_record_cell_states").where("offeringId","==",offeringId).limit(MAX_SCORE_CELLS+1).get(),
        finalizationRef.get(),
        activeOfferingTeachers(offering)
      ]);
      const assessments=discovery.items;
      if(gradeSnap.size>MAX_SCORE_CELLS)
        deny("resource-exhausted","Published school grade cells exceed the bounded Class Record capacity.");
      if(manualSnap.size>MAX_SCORE_CELLS)
        deny("resource-exhausted","Manual score cells exceed the bounded Class Record capacity.");
      if(cellStateSnap.size>MAX_SCORE_CELLS)
        deny("resource-exhausted","Score-status cells exceed the bounded Class Record capacity.");

      const columns=sheet.exists&&sheet.data().schoolId===ctx.schoolId&&Array.isArray(sheet.data().columns)
        ?sheet.data().columns.map(column=>{
          const normalized=column.kind==="assessment"&&!column.assessmentSource
            ?{...column,assessmentSource:SCHOOL_SOURCE}:column;
          return {...normalized,archived:normalized.archived===true,
            studentVisibility:cleanStudentVisibility(normalized.studentVisibility)};
        }):[];
      const knownAssessmentKeys=new Set(assessments.map(task=>assessmentKey(task.sourceType,task.taskId)));
      for(const column of columns.filter(item=>item.kind==="assessment")){
        const source=column.assessmentSource||SCHOOL_SOURCE,key=assessmentKey(source,column.taskId);
        if(knownAssessmentKeys.has(key))continue;
        assessments.push({
          sourceType:source,taskId:column.taskId,
          title:String(column.sourceTitle||column.label||"Historical assessment"),
          submissionSource:source===LEGACY_PERSONALIZED_SOURCE?"studio":"unknown",
          lifecycle:"historical",dueAt:null,maxPoints:Number(column.maxPoints)||0,
          categorySuggestion:column.category||"",published:true,linkable:false,historical:true,
          gradeRoute:null,reviewRoute:null
        });
        knownAssessmentKeys.add(key);
      }
      const settings=gradingPolicy.settings;
      const schoolTaskIds=new Set(columns.filter(column=>column.kind==="assessment"&&
        (column.assessmentSource||SCHOOL_SOURCE)===SCHOOL_SOURCE).map(column=>column.taskId));
      const personIds=new Set(roster.map(row=>row.personId));
      const schoolGrades=projectPublishedSchoolGrades(gradeSnap.docs.map(doc=>doc.data()),{
        schoolId:ctx.schoolId,offeringId,taskIds:schoolTaskIds,personIds
      }).map(data=>({
        sourceType:SCHOOL_SOURCE,taskId:data.taskId,personId:data.personId,
        awarded:data.awarded,total:data.total,revision:data.revision,publishedAt:millis(data.publishedAt)
      }));
      const historicalGradeDiagnostics=[];
      // This exception is limited to the verified legacy migration school
      // while its actual server-side compatibility setting permits legacy.
      const acceptSavedLegacy=ctx.schoolId===LEGACY_BRIDGE_SCHOOL&&ctx.compatibilityMode==="legacy_allowed";
      // Older Personalized Studio links predate historicalMapping. Reuse
      // their existing class link only when the original task still matches
      // the verified class, original source type, subject and section.
      const compatibleOlderColumns=[];
      if(acceptSavedLegacy){
        const older=columns.filter(c=>c.kind==="assessment"&&c.assessmentSource===LEGACY_PERSONALIZED_SOURCE);
        for(const column of older){
          const doc=await db.doc("assessments/"+checkId(column.taskId,"Legacy assessment",160)).get();
          const task=doc.exists?doc.data():null;
          if(!task||task.schemaVersion!==3||task.submissionSource!=="studio"||
             task.assessmentFormat!=="studio_code"||
             !(task.assessmentMode==="personalized"||task.personalizedTask?.enabled===true))continue;
          const mapping=historicalMapping({task,taskId:column.taskId,schoolId:ctx.schoolId,
            ownerUid:task.ownerUid,offering,offeringId,labels});
          if(mapping&&typeof task.ownerUid==="string"&&task.ownerUid)
            compatibleOlderColumns.push({...column,assessmentSource:HISTORICAL_SOURCE,historicalMapping:mapping});
        }
      }
      const olderIds=new Set(compatibleOlderColumns.map(c=>c.columnId));
      const olderTaskIds=new Set(compatibleOlderColumns.map(c=>c.taskId));
      const [legacyGrades,historicalGrades,olderReadThrough]=await Promise.all([
        legacyPublishedGrades(columns.filter(c=>!olderIds.has(c.columnId)),roster,labels.sectionName,assessments),
        historicalPublishedGrades({db,schoolId:ctx.schoolId,offeringId,offering,columns,roster,resolveUsers,
          diagnosticRows:historicalGradeDiagnostics,viewerUid:ctx.uid,acceptSavedLegacy,reportPrivatePresence:true}),
        historicalPublishedGrades({db,schoolId:ctx.schoolId,offeringId,offering,columns:compatibleOlderColumns,roster,resolveUsers,
          diagnosticRows:historicalGradeDiagnostics,viewerUid:ctx.uid,acceptSavedLegacy})
      ]);
      const olderProjected=olderReadThrough.filter(row=>olderTaskIds.has(row.taskId))
        .map(row=>({...row,sourceType:LEGACY_PERSONALIZED_SOURCE}));
      const manualIds=new Set(columns.filter(column=>column.kind==="manual").map(column=>column.columnId));
      const manualScores=manualSnap.docs.map(doc=>doc.data()).filter(data=>
        data.schoolId===ctx.schoolId&&manualIds.has(data.columnId)&&personIds.has(data.personId)
      ).map(data=>({
        columnId:data.columnId,personId:data.personId,
        score:typeof data.score==="number"&&Number.isFinite(data.score)?data.score:null,revision:Number(data.revision)||1,
        previousScore:data.previousScore===null||data.previousScore===undefined?null:Number(data.previousScore),
        hasPreviousScore:Object.prototype.hasOwnProperty.call(data,"previousScore"),
        updatedAt:millis(data.updatedAt),updatedByUid:data.updatedByUid||null
      }));
      const columnIds=new Set(columns.map(column=>column.columnId));
      const cellStates=cellStateSnap.docs.map(doc=>doc.data()).filter(data=>
        data.schoolId===ctx.schoolId&&columnIds.has(data.columnId)&&personIds.has(data.personId)
      ).map(data=>({
        columnId:data.columnId,personId:data.personId,status:cleanCellStatus(data.status),
        previousStatus:CELL_STATUSES.has(String(data.previousStatus||""))?String(data.previousStatus):"normal",
        revision:Number(data.revision)||1,updatedAt:millis(data.updatedAt),updatedByUid:data.updatedByUid||null
      }));
      const diagnosticMap=new Map(historicalGradeDiagnostics.map(row=>[row.columnId+"::"+row.personId,row]));
      const originalMap=new Map(historicalGrades.map(row=>[row.taskId+"::"+row.personId,row]));
      const columnMap=new Map(columns.map(column=>[column.columnId,column]));
      const historicalManualGrades=manualSnap.docs.map(doc=>doc.data()).filter(row=>personIds.has(row.personId)).map(record=>
        historicalManualScore({column:columnMap.get(record.columnId),personId:record.personId,
          schoolId:ctx.schoolId,offeringId,record,diagnostic:diagnosticMap.get(record.columnId+"::"+record.personId),
          original:originalMap.get(record.assessmentId+"::"+record.personId)})).filter(Boolean);
      const classRecordGrades=[...schoolGrades,...legacyGrades,...historicalGrades,...olderProjected,...historicalManualGrades];
      const publishedGrades=classRecordGrades.filter(row=>row.legacyAccepted!==true);
      const legacyAcceptedGrades=classRecordGrades.filter(row=>row.legacyAccepted===true);
      const snapshot=computePeriodSnapshot({columns,settings,roster,manualScores,publishedGrades:classRecordGrades,cellStates});
      const finalization=finalizationDoc.exists&&finalizationDoc.data().schoolId===ctx.schoolId?{
        status:finalizationDoc.data().status||"finalized",
        revision:Number(finalizationDoc.data().revision)||1,
        sheetRevision:Number(finalizationDoc.data().sheetRevision)||0,
        sourceDigest:String(finalizationDoc.data().sourceDigest||""),
        finalizedAt:millis(finalizationDoc.data().finalizedAt),
        finalizedByUid:finalizationDoc.data().finalizedByUid||null,
        offeringSnapshot:finalizationDoc.data().offeringSnapshot||null,
        officiallyRecorded:officialRecordingMatches(finalizationDoc.data(),ctx.schoolId,offeringId),
        submissionLocked:finalizationDoc.data().submissionFreeze?.state==="locked",
        academicRecordReviewPending:finalizationDoc.data().academicRecordReview?.state==="pending_review",
        releasedRevision:Number(finalizationDoc.data().releasedRevision)||0,
        releasedAt:millis(finalizationDoc.data().releasedAt),
        releasedByUid:finalizationDoc.data().releasedByUid||null,
        stale:String(finalizationDoc.data().sourceDigest||"")!==snapshot.sourceDigest
      }:null;
      return {
        offering,labels,roster,assessments,historicalAvailability:discovery.historicalAvailability,
        columns,settings,gradingPolicy:gradingPolicy.policy,
        manualScores,publishedGrades,legacyAcceptedGrades,acceptSavedLegacy,cellStates,historicalGradeDiagnostics,collaborators:collaboratorState.teachers,
        permissions:{
          primaryTeacherUid:collaboratorState.lead.primaryTeacherUid,
          primarySource:collaboratorState.lead.source,
          primaryNeedsReview:collaboratorState.lead.needsReview,
          classRole:ctx.platformOverride?"system_admin_assist":
            collaboratorState.lead.primaryTeacherUid===ctx.uid?"primary":"co_teacher",
          canEditClassRecord:ctx.platformOverride||collaboratorState.lead.primaryTeacherUid===ctx.uid
        },
        sheetRevision:sheet.exists&&sheet.data().schoolId===ctx.schoolId?Number(sheet.data().revision)||0:0,
        finalization,snapshot
      };
    }

    if(input.action==="assessment_link_overview"){
      const offering=await verifyOffering(),lead=await classLeadState(offering),
        canEditClassRecord=ctx.platformOverride||lead.primaryTeacherUid===ctx.uid;
      const sheet=await sheetRef.get(),columns=sheet.exists&&sheet.data().schoolId===ctx.schoolId&&
        Array.isArray(sheet.data().columns)?sheet.data().columns:[];
      const links=[];
      for(const column of columns){
        if(column.kind!=="assessment")continue;
        const source=column.assessmentSource||SCHOOL_SOURCE;
        if(![SCHOOL_SOURCE,LEGACY_PERSONALIZED_SOURCE,HISTORICAL_SOURCE].includes(source)||!column.taskId)continue;
        links.push({
          taskId:String(column.taskId),sourceType:source,
          status:column.archived===true?"archived":"linked",
          linked:column.archived!==true,archived:column.archived===true,
          columnId:String(column.columnId||""),
          label:String(column.label||"Assessment"),
          category:String(column.category||""),
          maxPoints:Number(column.maxPoints)||0,
          studentVisibility:cleanStudentVisibility(column.studentVisibility)
        });
      }
      return {permissions:{
          primaryTeacherUid:lead.primaryTeacherUid,primarySource:lead.source,
          primaryNeedsReview:lead.needsReview,
          classRole:ctx.platformOverride?"system_admin_assist":lead.primaryTeacherUid===ctx.uid?"primary":"co_teacher",
          canEditClassRecord
        },
        offeringId,links,
        sheetRevision:sheet.exists&&sheet.data().schoolId===ctx.schoolId?Number(sheet.data().revision)||0:0
      };
    }

    if(input.action==="assessment_link_status"){
      const offering=await verifyOffering(),lead=await classLeadState(offering),
        canEditClassRecord=ctx.platformOverride||lead.primaryTeacherUid===ctx.uid;
      const taskId=checkId(String(input.taskId||""),"Assessment task",128);
      const task=await db.doc(prefix+"assessments/"+taskId).get();
      if(!task.exists||task.data().schoolId!==ctx.schoolId||task.data().offeringId!==offeringId)
        deny("not-found","This assessment does not belong to the selected class.");
      const sheet=await sheetRef.get(),columns=sheet.exists&&sheet.data().schoolId===ctx.schoolId&&
        Array.isArray(sheet.data().columns)?sheet.data().columns:[];
      const matches=columns.filter(column=>column.kind==="assessment"&&
        (column.assessmentSource||SCHOOL_SOURCE)===SCHOOL_SOURCE&&column.taskId===taskId);
      const active=matches.find(column=>column.archived!==true)||null,
        archived=!active?matches.find(column=>column.archived===true)||null:null,
        column=active||archived;
      return {permissions:{
          primaryTeacherUid:lead.primaryTeacherUid,primarySource:lead.source,
          primaryNeedsReview:lead.needsReview,
          classRole:ctx.platformOverride?"system_admin_assist":lead.primaryTeacherUid===ctx.uid?"primary":"co_teacher",
          canEditClassRecord
        },
        offeringId,taskId,
        status:active?"linked":archived?"archived":"unlinked",
        linked:Boolean(active),archived:Boolean(archived),
        column:column?{
          columnId:column.columnId,label:String(column.label||task.data().title||"Assessment"),
          category:String(column.category||""),maxPoints:Number(column.maxPoints)||rubricTotal(task.data()),
          studentVisibility:cleanStudentVisibility(column.studentVisibility)
        }:null,
        sheetRevision:sheet.exists&&sheet.data().schoolId===ctx.schoolId?Number(sheet.data().revision)||0:0
      };
    }

    if(input.action==="find_assessment_source"){
      // Read-only source discovery; explicit historical sources require the
      // same verified owner/delegation used for the Class Record layout.
      const selectedOffering=await verifyOffering();
      if(!teacher&&!ctx.platformOverride)
        deny("permission-denied","Only an assigned teacher can search their assessment sources.");
      const historicalAllowed=ctx.schoolId===LEGACY_BRIDGE_SCHOOL&&ctx.compatibilityMode!=="v4_only";
      const rawQuery=text(input.query,"Assessment search",140);
      const exactId=exactAssessmentSearchId(rawQuery);
      if(exactId){
        const scopes=[["school_assessment",prefix+"assessments/"],["imported_blueprint",prefix+"assessment_blueprints/"],
          ...(historicalAllowed?[["original_assessment","assessments/"]]:[])];
        const docs=await Promise.all(scopes.map(([,path])=>db.doc(path+exactId).get()));
        const results=[],legacyRepositoryCandidates=[];
        for(let index=0;index<docs.length;index++){
          const doc=docs[index],scope=scopes[index][0];
          if(!doc.exists)continue;
          const data=doc.data();
          let allowed=canDiscloseAssessmentSource(scope,data,ctx.schoolId,ctx.uid),custody=null;
          if(!allowed&&scope==="original_assessment"&&teacher&&!ctx.platformOverride&&validOrigin(data,ctx.schoolId)){
            custody=await authorizedTeacherCustody({db,schoolId:ctx.schoolId,teacherUid:ctx.uid,
              assessmentId:exactId,offeringId,task:data});
            allowed=!!custody;
            if(!allowed){
              const roster=await classRoster();
              const identities=await resolveHistoricalRoster({db,schoolId:ctx.schoolId,roster,resolveUsers});
              const candidate=await exactCustodyCandidate({db,schoolId:ctx.schoolId,assessmentId:exactId,
                task:data,identities,rosterSize:roster.length});
              if(candidate)legacyRepositoryCandidates.push(candidate);
            }
          }
          if(!allowed)continue;
          let classSource=null,alreadyLinked=false,archivedColumn=false;
          if(scope==="original_assessment"){
            const labels=await offeringLabels(selectedOffering);
            const checked=await ownedHistoricalAssessments(selectedOffering,labels,[exactId]);
            const available=checked.items.find(task=>task.taskId===exactId);
            if(available){
              // Only client-side display hints. A save resolves the original
              // document and current custody again using this same service.
              classSource={
                sourceType:HISTORICAL_SOURCE,taskId:exactId,title:available.title,
                submissionSource:available.submissionSource,maxPoints:available.maxPoints,
                categorySuggestion:available.categorySuggestion,published:available.published,
                linkable:available.linkable,historicalSectionReview:available.historicalSectionReview,
                historicalSubjectReview:available.historicalSubjectReview,
                originalSubjectName:available.originalSubjectName,sourceSections:available.sourceSections,
                historical:true,periodLabel:available.periodLabel,
                custodyApproved:available.custodyApproved===true
              };
            }
            const sheet=await sheetRef.get();
            const existing=sheet.exists&&sheet.data().schoolId===ctx.schoolId&&
              Array.isArray(sheet.data().columns)?sheet.data().columns:[];
            alreadyLinked=existing.some(column=>column.kind==="assessment"&&
              (column.assessmentSource||SCHOOL_SOURCE)===HISTORICAL_SOURCE&&
              column.taskId===exactId&&column.archived!==true);
            archivedColumn=existing.some(column=>column.kind==="assessment"&&
              (column.assessmentSource||SCHOOL_SOURCE)===HISTORICAL_SOURCE&&
              column.taskId===exactId&&column.archived===true);
          }
          results.push({sourceType:scope,taskId:exactId,title:String(data.title||data.name||"Assessment").slice(0,160),
            subject:String(data.subject||"").slice(0,120),status:String(data.lifecycle||data.status||"").slice(0,60),
            originalAssessmentId:scope==="imported_blueprint"?String(data.legacyImport?.assessmentId||"").slice(0,128):"",
            inSelectedOffering:scope==="school_assessment"&&data.offeringId===offeringId,
            custodyApproved:!!custody||classSource?.custodyApproved===true,
            ...(scope==="original_assessment"?{classSource,alreadyLinked,archivedColumn}:{}),
            summary:scope==="original_assessment"?
              alreadyLinked?"Already linked to this Class Record.":
              classSource?"This original is verified for this class. Use it directly below to add a Class Record column.":
              "The original is visible, but its class mapping or custody is not yet available. Verify the selected class in School Administration.":
              scope==="imported_blueprint"?"School blueprint; not a graded deployment.":"Exact school assessment."});
        }
        return {query:rawQuery,exactId,results,legacyRepositoryCandidates,
          canRequestCustody:historicalAllowed&&teacher&&!ctx.platformOverride};
      }
      const query=rawQuery.toLocaleLowerCase("en");
      if(query.length<2)deny("invalid-argument","Use at least two characters to search.");
      if(!assessmentSearchWords(query).length)
        deny("invalid-argument","Enter a descriptive assessment title.");
      const matches=value=>matchesAssessmentTitle(query,value);
      const max=201;
      const queries=[
        db.collection(prefix+"assessments").where("ownerUid","==",ctx.uid).limit(max).get(),
        db.collection(prefix+"assessments").where("reviewerUid","==",ctx.uid).limit(max).get(),
        db.collection(prefix+"assessment_blueprints").where("ownerUid","==",ctx.uid).limit(max).get(),
        ...(historicalAllowed?[
          db.collection("assessments").where("ownerUid","==",ctx.uid).limit(max).get(),
          db.collection("assessments").where("ownerUID","==",ctx.uid).limit(max).get()
        ]:[])
      ];
      const sources=await Promise.all(queries);
      if(sources.some(snapshot=>snapshot.size>=max))
        deny("resource-exhausted","This account has more assessment sources than the bounded search can inspect. Contact School Administration for an indexed lookup.");
      const found=new Map(),counts={schoolAssessments:0,importedBlueprints:0,originalAssessments:0};
      const add=(scope,doc,data)=>{
        const title=String(data?.title||data?.name||"").trim();
        if(!title||!matches(title))return;
        const recordKey=scope+":"+doc.id;
        if(found.has(recordKey))return;
        found.set(recordKey,{
          sourceType:scope,taskId:doc.id,title:title.slice(0,160),
          subject:String(data?.subject||"").slice(0,120),
          originalAssessmentId:scope==="imported_blueprint"?
            String(data?.legacyImport?.assessmentId||"").slice(0,128):"",
          offeringId:scope==="school_assessment"?String(data?.offeringId||"").slice(0,330):"",
          status:String(data?.lifecycle||data?.status||"").slice(0,60),
          inSelectedOffering:scope==="school_assessment"&&data?.offeringId===offeringId,
          summary:scope==="original_assessment"?
            "Original teacher-owned historical assessment; use Class Record source mapping.":
            scope==="imported_blueprint"?
            "School blueprint or imported resource; this is not itself a graded deployment.":
            data?.offeringId===offeringId?
            "School assessment in this class.":"School assessment in another course offering."
        });
      };
      const schoolDocs=new Map();
      for(const snapshot of sources.slice(0,2))
        for(const doc of snapshot.docs)schoolDocs.set(doc.id,doc);
      for(const doc of schoolDocs.values()){
        const data=doc.data();
        if(!canDiscloseAssessmentSource("school_assessment",data,ctx.schoolId,ctx.uid))continue;
        counts.schoolAssessments++;
        add("school_assessment",doc,data);
      }
      for(const doc of sources[2].docs){
        const data=doc.data();
        if(!canDiscloseAssessmentSource("imported_blueprint",data,ctx.schoolId,ctx.uid))continue;
        counts.importedBlueprints++;
        add("imported_blueprint",doc,data);
      }
      if(historicalAllowed){
        const originals=new Map(sources.slice(3).flatMap(page=>page.docs)
          .map(doc=>[doc.id,doc]));
        for(const doc of originals.values()){
          const data=doc.data();
          if(!canDiscloseAssessmentSource("original_assessment",data,ctx.schoolId,ctx.uid))continue;
          counts.originalAssessments++;
          add("original_assessment",doc,data);
        }
      }
      // Original October assessments can predate ownerUid, subject, deployments
      // and other V4 fields. Discover exact original task IDs from saved
      // historical grade rows belonging to this verified class cohort. Do not
      // stop merely because unrelated teacher-owned assessments were found.
      let legacyRepositoryCandidates=[],legacyRepositoryDiagnostic="";
      if(historicalAllowed&&teacher&&!ctx.platformOverride){
        try{
          const roster=await classRoster();
          const identities=await resolveHistoricalRoster({db,schoolId:ctx.schoolId,roster,resolveUsers});
          const sources=await findGradeBackedOriginalSources({
            db,schoolId:ctx.schoolId,titleQuery:query,identities,rosterSize:roster.length,
            currentTeacherUid:ctx.uid
          });
          for(const source of sources.candidates){
            if([...found.values()].some(item=>item.sourceType==="original_assessment"&&
               item.taskId===source.assessmentId))continue;
            const candidate=await exactCustodyCandidate({
              db,schoolId:ctx.schoolId,assessmentId:source.assessmentId,
              task:source.task,identities,rosterSize:roster.length
            });
            if(candidate)legacyRepositoryCandidates.push(candidate);
          }
          if(!legacyRepositoryCandidates.length){
            legacyRepositoryDiagnostic=sources.missingOriginalCount?
              "Verified older grade groups exist without their original assessment metadata. School Administration must reconcile original provenance; scores have not been erased.":
              "No older unowned assessment was verified for this class. Confirm the exact source title, original learner identities and legacy school.";
          }
        }catch(error){
          if(error instanceof TenantAccessError)legacyRepositoryDiagnostic=error.message;
          else throw error;
        }
      }
      return {query:String(input.query).trim(),checked:counts,
        results:[...found.values()].sort((a,b)=>a.title.localeCompare(b.title)||
          a.sourceType.localeCompare(b.sourceType)).slice(0,30),
        truncated:found.size>30,legacyRepositoryCandidates,
        legacyRepositoryDiagnostic};
    }
    // A teacher-recorded fallback is attached to the existing historical
    // column and official person, never to a fabricated legacy submission.
    if(["historical_manual_score_options","save_historical_manual_score"].includes(input.action)){
      const writing=input.action==="save_historical_manual_score";
      if(writing&&ctx.platformOverride)deny("permission-denied","Use the assigned school teacher account to enter a manual historical score.");
      const offering=await verifyOffering({requirePrimary:writing});
      const taskId=checkId(String(input.taskId||""),"Historical assessment ID",160);
      const [sheet,roster]=await Promise.all([sheetRef.get(),classRoster()]);
      const columns=sheet.exists&&sheet.data().schoolId===ctx.schoolId&&Array.isArray(sheet.data().columns)?
        sheet.data().columns.filter(c=>c.kind==="assessment"&&c.assessmentSource===HISTORICAL_SOURCE&&c.taskId===taskId&&c.archived!==true):[];
      if(columns.length!==1)return writing?deny("failed-precondition","Link this exact historical assessment to the Class Record first."):{available:false,rows:[]};
      const column=columns[0],columnId=column.columnId,maxPoints=Number(column.maxPoints);
      if(!Number.isFinite(maxPoints)||maxPoints<=0||maxPoints>MAX_SCORE)deny("failed-precondition","The linked assessment maximum is invalid.");
      const diagnostics=[],originals=await historicalPublishedGrades({db,schoolId:ctx.schoolId,offeringId,offering,
        columns,roster,resolveUsers,diagnosticRows:diagnostics,viewerUid:ctx.uid,reportPrivatePresence:true,
        acceptSavedLegacy:ctx.schoolId===LEGACY_BRIDGE_SCHOOL&&ctx.compatibilityMode==="legacy_allowed"});
      const originalMap=new Map(originals.map(row=>[row.personId,row]));
      const diagnosticMap=new Map(diagnostics.map(row=>[row.personId,row]));
      const lead=await classLeadState(offering);
      const editable=!ctx.platformOverride&&lead.primaryTeacherUid===ctx.uid;
      const requested=writing?[checkId(String(input.personId||""),"Person ID",128)]:
        (Array.isArray(input.personIds)?[...new Set(input.personIds.map(value=>checkId(String(value),"Person ID",128)))]:[]);
      if(requested.length>MAX_CLASS_SIZE)deny("invalid-argument","Too many learner score requests.");
      const people=new Map(roster.map(row=>[row.personId,row]));
      const refs=requested.map(personId=>db.doc(prefix+"class_record_scores/"+hash(offeringId,columnId,personId)));
      const snapshots=await Promise.all(refs.map(ref=>ref.get()));
      const rows=requested.filter(personId=>people.has(personId)).map(personId=>{
        const index=requested.indexOf(personId),record=snapshots[index].exists?snapshots[index].data():null;
        const diagnostic=diagnosticMap.get(personId),original=originalMap.get(personId);
        const fallback=historicalManualScore({column,personId,schoolId:ctx.schoolId,offeringId,record,diagnostic,original});
        return {personId,canEnter:editable&&!original&&historicalManualEligible(diagnostic)&&(!record||!!fallback),
          score:fallback?.awarded??null,revision:fallback?.revision??0,maxPoints,diagnostic:diagnostic?.status||"source_unavailable"};
      });
      if(!writing)return {available:true,rows};
      const personId=requested[0],option=rows[0],score=input.score,expectedRevision=input.expectedRevision;
      if(!option?.canEnter)deny("failed-precondition","A score already exists or this historical source requires reconciliation.");
      if(typeof score!=="number"||!Number.isFinite(score)||score<0||score>maxPoints||
         !Number.isSafeInteger(expectedRevision)||expectedRevision!==option.revision)
        deny("invalid-argument","Enter a valid score and reload if the saved score changed.");
      const auditRef=db.collection(prefix+"class_record_audit").doc(),scoreRef=refs[0];
      const enrollmentRef=db.doc(prefix+"enrollments/"+people.get(personId).enrollmentId);
      const personRef=db.doc(prefix+"people/"+personId),taskRef=db.doc("assessments/"+taskId);
      const custodyGrantRef=column.historicalMapping?.custodyGrantId?custodyRef(db,ctx.schoolId,taskId,offeringId):null;
      await db.runTransaction(async tx=>{
        const [grant,liveOffering,liveSheet,enrollment,person,membership,school,prior,originalTask,custody]=await Promise.all([
          tx.get(grantRef),tx.get(offeringRef),tx.get(sheetRef),tx.get(enrollmentRef),tx.get(personRef),
          tx.get(membershipRef),tx.get(schoolRef),tx.get(scoreRef),tx.get(taskRef),custodyGrantRef?tx.get(custodyGrantRef):null
        ]);
        if(!liveOffering.exists||liveOffering.data().schoolId!==ctx.schoolId||
           !school.exists||!["active","pilot"].includes(school.data().state)||
           !ctx.platformOverride&&(!grant.exists||grant.data().schoolId!==ctx.schoolId||grant.data().teacherUid!==ctx.uid||
           grant.data().offeringId!==offeringId||grant.data().status!=="active"||
           !membership.exists||membership.data().schoolId!==ctx.schoolId||membership.data().status!=="active"||!membership.data().roles?.includes("teacher")))
          deny("permission-denied","Your active teaching assignment changed.");
        await requirePrimaryInTransaction(tx,liveOffering.data());
        if(!enrollment.exists||enrollment.data().schoolId!==ctx.schoolId||enrollment.data().offeringId!==offeringId||
           enrollment.data().personId!==personId||enrollment.data().status!=="active"||
           !person.exists||person.data().schoolId!==ctx.schoolId||person.data().kind!=="student"||person.data().status!=="active")
          deny("permission-denied","This student is no longer an active member of the class.");
        const liveColumn=liveSheet.exists&&liveSheet.data().schoolId===ctx.schoolId&&Array.isArray(liveSheet.data().columns)?
          liveSheet.data().columns.find(c=>c.columnId===columnId):null;
        if(!liveColumn||liveColumn.kind!=="assessment"||liveColumn.assessmentSource!==HISTORICAL_SOURCE||liveColumn.taskId!==taskId||liveColumn.archived===true||Number(liveColumn.maxPoints)!==maxPoints||
           Number(liveSheet.data().revision||0)!==Number(sheet.data().revision||0)||
           !mappingMatches(liveColumn.historicalMapping,ctx.schoolId,offeringId,liveOffering.data())||
           !originalTask.exists||!validOrigin(originalTask.data(),ctx.schoolId))
          deny("failed-precondition","The linked historical assessment changed. Refresh before saving.");
        const mapping=liveColumn.historicalMapping;
        if(custodyGrantRef?(!custody?.exists||!validCustody(custody.data(),{schoolId:ctx.schoolId,assessmentId:taskId,
          offeringId,teacherUid:mapping.ownerUid,task:originalTask.data(),section:mapping.sectionName})):
          originalOwnerUid(originalTask.data())!==mapping.ownerUid)
          deny("failed-precondition","Historical source authorization changed.");
        const before=prior.exists?prior.data():null;
        if(before&&(before.scoreBasis!=="historical_manual"||before.schoolId!==ctx.schoolId||before.offeringId!==offeringId||
           before.personId!==personId||before.columnId!==columnId||before.assessmentId!==taskId)||
           (before?.revision??0)!==expectedRevision)
          deny("failed-precondition","The saved score changed. Refresh before saving.");
        const now=FieldValue.serverTimestamp(),revision=expectedRevision+1;
        const values={schoolId:ctx.schoolId,offeringId,columnId,personId,assessmentId:taskId,scoreBasis:"historical_manual",
          score,maxPoints,revision,previousScore:before?.score??null,updatedByUid:ctx.uid,updatedAt:now};
        if(prior.exists)tx.update(scoreRef,values);else tx.create(scoreRef,{...values,createdAt:now});
        tx.create(auditRef,{schoolId:ctx.schoolId,offeringId,columnId,personId,assessmentId:taskId,actorUid:ctx.uid,
          action:"historical_manual_score_saved",before:before?.score??null,after:score,revision,createdAt:now});
      });
      return {personId,score,revision:expectedRevision+1,maxPoints};
    }

    if(input.action==="workspace"){
      const data=await buildWorkspaceData();
      return {
        offering:{offeringId,programId:data.offering.programId,yearId:data.offering.yearId,
          termId:data.offering.termId,subjectId:data.offering.subjectId,sectionId:data.offering.sectionId,
          programName:data.labels.programName,yearName:data.labels.yearName,
          termName:data.labels.termName,periodType:data.labels.periodType,
          sectionName:data.labels.sectionName,subjectName:data.labels.subjectName},
        roster:data.roster.map(({authUid,legacyStudentIds,...row})=>row),
        assessments:data.assessments,historicalAvailability:data.historicalAvailability,
        columns:data.columns,settings:data.settings,
        gradingPolicy:data.gradingPolicy,
        manualScores:data.manualScores,publishedGrades:data.publishedGrades,cellStates:data.cellStates,
        historicalGradeDiagnostics:data.historicalGradeDiagnostics,
        legacyAcceptedGrades:data.legacyAcceptedGrades,acceptSavedLegacy:data.acceptSavedLegacy,
        collaborators:data.collaborators,permissions:data.permissions,
        sheetRevision:data.sheetRevision,finalization:data.finalization,
        periodReadiness:{
          ready:data.snapshot.ready,blockerCount:data.snapshot.blockerCount,
          activeColumnCount:data.snapshot.activeColumnCount
        }
      };
    }

    if(input.action==="student_preview"){
      const data=await buildWorkspaceData();
      const personId=checkId(String(input.personId||""),"Person ID",128);
      const student=data.roster.find(row=>row.personId===personId);
      if(!student)
        deny("permission-denied","Student preview is limited to the active class roster.");
      const activeColumns=data.columns.filter(column=>column.archived!==true);
      const activeIds=new Set(activeColumns.map(column=>column.columnId));
      let requestedIds;
      if(input.columnIds===undefined||input.columnIds===null){
        requestedIds=activeColumns.filter(column=>column.studentVisibility==="released").map(column=>column.columnId);
      }else{
        if(!Array.isArray(input.columnIds)||input.columnIds.length>MAX_COLUMNS)
          deny("invalid-argument","Student preview column selection is invalid.");
        requestedIds=[...new Set(input.columnIds.map(value=>checkId(String(value||""),"Column ID",64)))];
        if(requestedIds.some(id=>!activeIds.has(id)))
          deny("failed-precondition","One or more preview columns are no longer active.");
      }
      const selected=new Set(requestedIds);
      const manualMap=new Map(data.manualScores.map(row=>[row.columnId+"::"+row.personId,row]));
      const gradeMap=new Map(data.publishedGrades.map(row=>[
        (row.sourceType||SCHOOL_SOURCE)+"::"+row.taskId+"::"+row.personId,row
      ]));
      const stateMap=new Map(data.cellStates.map(row=>[row.columnId+"::"+row.personId,row]));
      const scores=activeColumns.filter(column=>selected.has(column.columnId)).map(column=>{
        const state=stateMap.get(column.columnId+"::"+personId);
        const status=state?.status||"normal";
        let score=null;
        if(status==="normal"){
          if(column.kind==="manual"){
            const row=manualMap.get(column.columnId+"::"+personId);
            if(row&&row.score!==null&&row.score!==undefined&&Number.isFinite(Number(row.score)))
              score=Number(row.score);
          }else{
            const source=column.assessmentSource||SCHOOL_SOURCE;
            const row=gradeMap.get(source+"::"+column.taskId+"::"+personId);
            if(row&&Number.isFinite(Number(row.awarded))&&
               (source!==HISTORICAL_SOURCE||Math.abs(Number(row.total)-Number(column.maxPoints))<0.0001))score=Number(row.awarded);
          }
        }
        return {
          columnId:column.columnId,label:column.label,category:column.category||"",
          kind:column.kind,sourceType:column.kind==="manual"?"manual":(column.assessmentSource||SCHOOL_SOURCE),
          maxPoints:Number(column.maxPoints)||0,status,score:Number.isFinite(score)?score:null
        };
      });
      let finalGrade=null;
      const releasedRevision=Number(data.finalization?.releasedRevision)||0;
      if(releasedRevision>0){
        const gradeRef=db.doc(prefix+"class_record_period_grades/"+hash(offeringId,personId)+
          "/revisions/"+releasedRevision);
        const grade=await gradeRef.get(),row=grade.exists?grade.data():null;
        if(row&&row.schoolId===ctx.schoolId&&row.offeringId===offeringId&&row.personId===personId&&
           Number(row.finalizationRevision)===releasedRevision&&Number.isFinite(Number(row.finalGrade))){
          finalGrade={
            revision:releasedRevision,finalGrade:Math.round(Number(row.finalGrade)),
            releasedAt:data.finalization?.releasedAt||null
          };
        }
      }
      return {
        offeringId,personId,studentName:student.name,
        subjectName:data.labels.subjectName,sectionName:data.labels.sectionName,termName:data.labels.termName,
        scores,finalGrade
      };
    }

    if(input.action==="exact_grade_preview"){
      if(ctx.platformOverride||!teacher)deny("permission-denied","Actual assigned teacher authority required.");
      if(process.env.ADMINERVA_ENABLE_EXACT_SCHEME_CANDIDATES!=="true")deny("failed-precondition","Exact grade preview is not enabled.");
      if(!Number.isSafeInteger(input.expectedSheetRevision)||input.expectedSheetRevision<1||typeof input.expectedSourceDigest!=="string"||!input.expectedSourceDigest)deny("invalid-argument","Reload the saved Class Record grade review.");
      return db.runTransaction(async tx=>{
        const [school,memberDoc,offeringDoc,grant,sheetDoc]=await Promise.all([tx.get(schoolRef),tx.get(membershipRef),tx.get(offeringRef),tx.get(grantRef),tx.get(sheetRef)]);
        const member=memberDoc.data(),offering=offeringDoc.data(),g=grant.data(),sheet=sheetDoc.data();
        if(!["active","pilot"].includes(school.data()?.state)||member?.schoolId!==ctx.schoolId||member.status!=="active"||!member.roles?.includes("teacher")||!approvalId(member.personId)||g?.schoolId!==ctx.schoolId||g.offeringId!==offeringId||g.teacherUid!==ctx.uid||g.status!=="active")
          deny("permission-denied","Active teacher assignment required.");
        const person=(await tx.get(db.doc(prefix+"people/"+member.personId))).data();
        if(person?.schoolId!==ctx.schoolId||person.status!=="active"||person.kind!=="staff"||person.authUid!==ctx.uid)deny("permission-denied","Linked teacher identity required.");
        if(offering?.schoolId!==ctx.schoolId||offering.status!=="active"||!["yearId","termId","subjectId","programId","sectionId"].every(k=>approvalId(offering[k]))||sheet?.schoolId!==ctx.schoolId||sheet.offeringId!==offeringId||sheet.revision!==input.expectedSheetRevision)deny("failed-precondition","Active class or saved layout changed.");
        const lead=await classLeadState(offering,{tx});
        if(lead.primaryTeacherUid!==ctx.uid||lead.needsReview)deny("permission-denied","Verified Primary Teacher required.");
        const term=(await tx.get(db.doc(prefix+"terms/"+offering.termId))).data();
        if(term?.schoolId!==ctx.schoolId||term.status!=="active")deny("failed-precondition","Academic period unavailable.");
        const periodType=String(term.periodType||"term").trim().toLowerCase();
        const assigned=await readSubjectPolicy({db,tx,prefix,schoolId:ctx.schoolId,offering,cleanSettings});
        if(!assigned?.policy?.subjectAssignmentRevision)deny("failed-precondition","An explicitly pinned subject grading scheme is required before exact comparison.");
        const schemeId=assigned.policy.schemeId,schemeRef=db.doc(prefix+"grading_schemes/"+schemeId),scheme=(await tx.get(schemeRef)).data();
        if(scheme?.schoolId!==ctx.schoolId||scheme.status!=="active"||scheme.revision!==assigned.policy.revision)deny("failed-precondition","The assigned base scheme is no longer the current approved revision.");
        const candidateRef=schemeRef.collection("exact_table_candidate").doc("current"),candidateHead=(await tx.get(candidateRef)).data();
        if(!validExactCandidateHead(candidateHead,{schoolId:ctx.schoolId,schemeId})||!candidateHead.approvedRevision)deny("failed-precondition","No approved exact table candidate is available for this scheme.");
        const row=(await tx.get(candidateRef.collection("revisions").doc(String(candidateHead.approvedRevision)))).data();
        const candidate=await readApprovedExactCandidate({db,tx,prefix,schoolId:ctx.schoolId,schemeId,scheme,expectedCandidateRevision:candidateHead.approvedRevision,expectedCandidateDigest:row?.digest,cleanSettings});
        if(candidate.policy.applicability.sectionId||!schemeMatchesOffering(candidate.policy.applicability,offering,periodType)||settingsCoreKey({gradeComputation:candidate.policy.baseComputation,categoryWeights:candidate.policy.categoryWeights})!==settingsCoreKey(assigned.settings))
          deny("failed-precondition","Candidate scope or category weights differ from the pinned subject policy.");
        const {inputs,snapshot}=await readCanonicalOfficialSources({db,tx,schoolId:ctx.schoolId,prefix,offeringId,offering,sheet,header:assigned.settings});
        const comparison=compareExactGradePreview({inputs,baseline:snapshot,candidate,expectedSourceDigest:input.expectedSourceDigest});
        if(!comparison.previewComplete)return {offeringId,sheetRevision:sheet.revision,...comparison};
        const receipt=exactComputationReceipt({scope:{schoolId:ctx.schoolId,offeringId,yearId:offering.yearId,programId:offering.programId,termId:offering.termId,sectionId:offering.sectionId,subjectId:offering.subjectId,periodType},settings:{...assigned.settings,gradeComputation:"exact_table_v1",academicTable:candidate.policy.academicTable,categoryWeights:candidate.policy.categoryWeights},candidate,assignmentRevision:assigned.policy.subjectAssignmentRevision,sheetRevision:sheet.revision,sourceDigest:comparison.candidateSourceDigest});
        return {offeringId,sheetRevision:sheet.revision,...comparison,computationReceiptDigest:receipt.digest,computationReceiptVersion:receipt.version,
          grades:comparison.grades.map(g=>({...g,computationReceiptDigest:exactStudentComputationReceipt(receipt,{...g,periodGrade:g.candidateFinalGrade,finalGrade:g.candidateFinalGrade}).digest}))};
      });
    }
    if(input.action==="finalization_preview"){
      const data=await buildWorkspaceData();
      let gradeSubmission=null;
      if(data.finalization){
        const snap=await db.doc(prefix+"academic_grade_submissions/"+hash(offeringId,data.finalization.revision)).get(),row=snap.data();
        if(snap.exists){if(row.schoolId!==ctx.schoolId||row.offeringId!==offeringId||row.finalizationRevision!==data.finalization.revision||row.sourceDigest!==data.finalization.sourceDigest)deny("data-loss","Grade submission evidence requires reconciliation.");gradeSubmission=gradeApprovalProjection(row);
          if(!ctx.platformOverride&&teacher&&data.permissions.canEditClassRecord&&["returned_for_correction","rejected"].includes(row.state)){
            const decision=(await snap.ref.collection("decisions").doc(String(row.revision)).get()).data();
            if(decision?.schoolId!==ctx.schoolId||decision.offeringId!==offeringId||decision.finalizationRevision!==row.finalizationRevision||decision.sourceDigest!==row.sourceDigest||decision.revision!==row.revision||decision.state!==row.state)deny("data-loss","Grade review decision requires reconciliation.");
            gradeSubmission.reason=typeof decision.reason==="string"?decision.reason:null;
          }}
      }
      let approvalPolicy=null;
      if(!ctx.platformOverride&&approvalId(data.offering.programId)&&approvalId(data.offering.termId)){
        const policyDoc=await approvalPolicyRef(db,prefix,data.offering.programId,data.offering.termId).get(),p=policyDoc.data();
        if(policyDoc.exists){if(!validApprovalPolicy(p,ctx.schoolId,data.offering.programId,data.offering.termId))deny("data-loss","Grade approval policy requires reconciliation.");
          approvalPolicy={stages:gradeApprovalStages(p.requiresShsCoordinator),opensAt:p.opensAt,dueAt:p.dueAt,open:Date.now()>=p.opensAt,late:Date.now()>p.dueAt};}
      }
      return {
        gradeSubmission,approvalPolicy,canSubmitGrades:!ctx.platformOverride&&teacher&&data.permissions.canEditClassRecord===true,
        offeringId,sheetRevision:data.sheetRevision,
        finalization:data.finalization,
        ready:data.snapshot.ready,blockerCount:data.snapshot.blockerCount,
        blockers:data.snapshot.blockers,sourceDigest:data.snapshot.sourceDigest,
        activeColumnCount:data.snapshot.activeColumnCount,
        grades:data.snapshot.ready?data.snapshot.grades:[]
      };
    }

    if(input.action==="finalization_history"){
      await verifyOffering();
      const finalizationRef=db.doc(prefix+"class_record_finalizations/"+offeringId);
      const current=await finalizationRef.get();
      if(!current.exists||current.data().schoolId!==ctx.schoolId)
        return {offeringId,revisions:[]};
      const snap=await finalizationRef.collection("revisions").limit(31).get();
      if(snap.size===31)
        deny("resource-exhausted","This period has more than 30 finalization revisions. Paginated history is required.");
      const releasedRevision=Number(current.data().releasedRevision)||0;
      const releasedAt=millis(current.data().releasedAt);
      const revisions=snap.docs.map(doc=>doc.data()).filter(data=>
        data.schoolId===ctx.schoolId&&data.offeringId===offeringId
      ).map(data=>({
        revision:Number(data.revision)||0,sheetRevision:Number(data.sheetRevision)||0,
        sourceDigest:String(data.sourceDigest||""),studentCount:Number(data.studentCount)||0,
        gradeComputation:data.gradeComputation||"raw_weighted",
        categoryWeights:Array.isArray(data.categoryWeights)?data.categoryWeights:[],
        appliedSchemeId:data.appliedSchemeId||null,
        appliedSchemeRevision:Number(data.appliedSchemeRevision)||null,
        appliedSchemeName:String(data.appliedSchemeName||""),
        offeringSnapshot:data.offeringSnapshot||null,
        finalizedAt:millis(data.finalizedAt),finalizedByUid:data.finalizedByUid||null,
        released:(Number(data.revision)||0)===releasedRevision,
        releasedAt:(Number(data.revision)||0)===releasedRevision?releasedAt:null
      })).sort((a,b)=>b.revision-a.revision);
      return {offeringId,revisions};
    }

    if(input.action==="finalization_revision"){
      await verifyOffering();
      const revision=Number(input.revision);
      if(!Number.isInteger(revision)||revision<1||revision>100)
        deny("invalid-argument","Finalization revision is invalid.");
      const finalizationRef=db.doc(prefix+"class_record_finalizations/"+offeringId);
      const headerDoc=await finalizationRef.collection("revisions").doc(String(revision)).get();
      if(!headerDoc.exists||headerDoc.data().schoolId!==ctx.schoolId||
         headerDoc.data().offeringId!==offeringId)
        deny("not-found","This finalized period revision is unavailable.");
      const header=headerDoc.data();
      let personIds=Array.isArray(header.personIds)?
        header.personIds.filter(value=>typeof value==="string"&&value).slice(0,MAX_CLASS_SIZE):[];
      let gradeDocs=[];
      if(personIds.length){
        gradeDocs=await Promise.all(personIds.map(personId=>
          db.doc(prefix+"class_record_period_grades/"+hash(offeringId,personId)+
            "/revisions/"+revision).get()));
      }else{
        const currentGrades=await db.collection(prefix+"class_record_period_grades")
          .where("offeringId","==",offeringId).limit(MAX_CLASS_SIZE+1).get();
        if(currentGrades.size>MAX_CLASS_SIZE)
          deny("resource-exhausted","Finalized period history exceeds the bounded class size.");
        gradeDocs=await Promise.all(currentGrades.docs.map(doc=>
          doc.ref.collection("revisions").doc(String(revision)).get()));
      }
      const grades=gradeDocs.filter(doc=>doc.exists&&doc.data().schoolId===ctx.schoolId&&
        doc.data().offeringId===offeringId&&Number(doc.data().finalizationRevision)===revision)
        .map(doc=>({
          personId:doc.data().personId,name:String(doc.data().studentNameSnapshot||"Student"),
          initialGrade:Number(doc.data().initialGrade),
          periodGrade:Number(doc.data().periodGrade),
          finalGrade:Number.isFinite(Number(doc.data().finalGrade))?
            Number(doc.data().finalGrade):Math.round(Number(doc.data().periodGrade)),
          categoryScores:Array.isArray(doc.data().categoryScores)?doc.data().categoryScores:[],
          cellStatuses:Array.isArray(doc.data().cellStatuses)?doc.data().cellStatuses:[]
        })).sort((a,b)=>a.name.localeCompare(b.name,undefined,{sensitivity:"base"}));
      if(grades.length!==Number(header.studentCount||0))
        deny("failed-precondition","The finalized revision grade set is incomplete. Preserve it for audit and contact an administrator before exporting.");
      return {
        offeringId,revision,
        finalizedAt:millis(header.finalizedAt),finalizedByUid:header.finalizedByUid||null,
        sheetRevision:Number(header.sheetRevision)||0,sourceDigest:String(header.sourceDigest||""),
        gradeComputation:header.gradeComputation||"raw_weighted",
        categoryWeights:Array.isArray(header.categoryWeights)?header.categoryWeights:[],
        appliedSchemeId:header.appliedSchemeId||null,
        appliedSchemeRevision:Number(header.appliedSchemeRevision)||null,
        appliedSchemeName:String(header.appliedSchemeName||""),
        offeringSnapshot:header.offeringSnapshot||null,
        columns:Array.isArray(header.columns)?header.columns:[],
        grades
      };
    }

    if(input.action==="submit_final_grades"){
      if(ctx.platformOverride||!teacher||input.confirmReviewed!==true)deny("permission-denied","Only the actual Primary Teacher may submit reviewed final grades.");
      const revision=input.expectedFinalizationRevision;
      if(!Number.isSafeInteger(revision)||revision<1)deny("invalid-argument","Review the current finalized revision before submitting.");
      const exact=Object.hasOwn(input,"expectedExactAssignmentDigest");
      if(exact&&(!exactOfficialFinalizationEnabled()||!Number.isSafeInteger(input.expectedSheetRevision)||input.expectedSheetRevision<1||!/^[a-f0-9]{64}$/.test(input.expectedSourceDigest||"")||!/^[a-f0-9]{64}$/.test(input.expectedExactAssignmentDigest||"")))deny("failed-precondition","Exact grade submission is not enabled or review evidence is missing.");
      const data=exact?{sheetRevision:input.expectedSheetRevision,snapshot:{sourceDigest:input.expectedSourceDigest}}:await buildWorkspaceData();
      if(!exact&&(!data.permissions.canEditClassRecord||!data.finalization||data.finalization.revision!==revision||data.finalization.stale||!data.snapshot.ready||data.finalization.sourceDigest!==data.snapshot.sourceDigest))
        deny("failed-precondition","Finalize and review a current complete period revision first.");
      const finalizationRef=db.doc(prefix+"class_record_finalizations/"+offeringId),submissionId=hash(offeringId,revision),submissionRef=db.doc(prefix+"academic_grade_submissions/"+submissionId),auditRef=db.collection(prefix+"class_record_audit").doc();
      return db.runTransaction(async tx=>{
        const [school,member,grant,currentOffering,currentSheet,headDoc,headerDoc,priorDoc]=await Promise.all([tx.get(schoolRef),tx.get(membershipRef),tx.get(grantRef),tx.get(offeringRef),tx.get(sheetRef),tx.get(finalizationRef),tx.get(finalizationRef.collection("revisions").doc(String(revision))),tx.get(submissionRef)]);
        const membership=member.data(),offering=currentOffering.data(),head=headDoc.data(),header=headerDoc.data(),prior=priorDoc.data();
        if(!["active","pilot"].includes(school.data()?.state)||membership?.schoolId!==ctx.schoolId||membership.status!=="active"||!membership.roles?.includes("teacher")||
           typeof membership.personId!=="string"||!/^[A-Za-z0-9_-]{1,128}$/.test(membership.personId)||
           grant.data()?.schoolId!==ctx.schoolId||grant.data()?.teacherUid!==ctx.uid||grant.data()?.offeringId!==offeringId||grant.data()?.status!=="active"||offering?.schoolId!==ctx.schoolId)
          deny("permission-denied","Your school or class assignment changed.");
        await requirePrimaryInTransaction(tx,offering,{submissionRetry:true});
        const person=(await tx.get(db.doc(prefix+"people/"+membership.personId))).data();
        if(person?.schoolId!==ctx.schoolId||person.kind!=="staff"||person.status!=="active"||person.authUid!==ctx.uid)deny("permission-denied","The teacher's linked staff identity requires review.");
        if(!currentSheet.exists||currentSheet.data().schoolId!==ctx.schoolId||Number(currentSheet.data().revision)!==data.sheetRevision||head?.revision!==revision||head?.releasedRevision>0)
          deny("failed-precondition","Current finalization changed or an existing released result requires a separate correction review.");
        if(!Array.isArray(header?.personIds)||!header.personIds.length||header.personIds.length>MAX_CLASS_SIZE||header.personIds.some(id=>typeof id!=="string"||!/^[A-Za-z0-9_-]{1,128}$/.test(id)))
          deny("failed-precondition","Frozen grade roster requires reconciliation.");
        const gradeDocs=await Promise.all(header.personIds.map(personId=>tx.get(db.doc(prefix+"class_record_period_grades/"+hash(offeringId,personId)+"/revisions/"+revision))));
        if(!gradeSubmissionEvidenceMatches({schoolId:ctx.schoolId,offeringId,offering,revision,sheetRevision:data.sheetRevision,sourceDigest:data.snapshot.sourceDigest,head,header,grades:gradeDocs.map(doc=>doc.data())}))
          deny("failed-precondition","The complete immutable grade evidence could not be verified.");
        if(exact&&(header.gradeComputation!=="exact_table_v1"||header.exactAssignmentDigest!==input.expectedExactAssignmentDigest))deny("failed-precondition","Exact assignment review changed.");
        if(!exact&&header.gradeComputation==="exact_table_v1")deny("failed-precondition","Review exact grade evidence before submitting.");
        if(typeof offering.programId!=="string"||!/^[A-Za-z0-9_-]{1,128}$/.test(offering.programId))deny("failed-precondition","Academic program requires reconciliation.");
        if(priorDoc.exists){
          if(prior.schoolId!==ctx.schoolId||prior.offeringId!==offeringId||prior.finalizationRevision!==revision||prior.sourceDigest!==header.sourceDigest||prior.computationEvidenceDigest!==header.computationEvidence?.digest||!submissionBindingMatches(prior,header)||!["submitted_for_review","returned_for_correction","rejected","approval_chain_complete","officially_recorded"].includes(prior.state))deny("data-loss","Existing grade submission requires reconciliation.");
          return {submissionId,offeringId,revision,state:prior.state,gradeSubmission:gradeApprovalProjection(prior),idempotent:true};
        }
        assertSubmissionWritable(head,ctx.schoolId,offeringId);
        const policyDoc=await tx.get(approvalPolicyRef(db,prefix,offering.programId,offering.termId)),policy=policyDoc.data();
        let approval=null,submissionFreeze=null;
        if(policyDoc.exists){
          if(!validApprovalPolicy(policy,ctx.schoolId,offering.programId,offering.termId))deny("data-loss","Grade approval policy requires reconciliation.");
          if(Date.now()<policy.opensAt)deny("failed-precondition","The grade submission window is not open.");
          approval={policyRevision:policy.revision,requiresShsCoordinator:policy.requiresShsCoordinator,officialRecordingEnabled:policy.officialRecordingEnabled===true,submissionFreezeEnabled:policy.submissionFreezeEnabled===true,stageIndex:0,reviewers:[],dueAt:policy.dueAt,late:Date.now()>policy.dueAt};
        }
        if(exact&&(!policy?.submissionFreezeEnabled||!policy?.officialRecordingEnabled||!submissionFreezeEnabled(policy)||!officialRecordingEnabled(policy,approval)))deny("failed-precondition","Exact grades require enabled submission freeze and official recording.");
        if(header.computationEvidence&&!policy?.submissionFreezeEnabled)await verifyCanonicalOfficialSources({db,tx,schoolId:ctx.schoolId,prefix,offeringId,offering,sheet:currentSheet.data(),header,grades:gradeDocs.map(doc=>doc.data())});
        if(policy?.submissionFreezeEnabled===true){
          if(!submissionFreezeEnabled(policy))deny("failed-precondition","Submission freeze rollout is disabled.");
          if(exact){
            await verifyCanonicalOfficialSources({db,tx,schoolId:ctx.schoolId,prefix,offeringId,offering,sheet:currentSheet.data(),header,grades:gradeDocs.map(doc=>doc.data())});
            const receipt=header.computationEvidence;
            submissionFreeze={schoolId:ctx.schoolId,offeringId,submissionId,finalizationRevision:revision,sourceDigest:header.sourceDigest,subjectAssignmentRevision:receipt.assignmentRevision,schemeId:receipt.schemeId,schemeRevision:receipt.schemeRevision,state:"locked",...exactSubmissionBinding(header),computationEvidenceDigest:receipt.digest};
          }else{
          const {snapshot,gradingPolicy}=await readCanonicalOfficialSources({db,tx,schoolId:ctx.schoolId,prefix,offeringId,offering,sheet:currentSheet.data(),header});
          if(!gradingPolicy?.subjectAssignmentRevision||!snapshot.ready||snapshot.sourceDigest!==header.sourceDigest||snapshot.grades.length!==gradeDocs.length||snapshot.grades.some(g=>!gradeDocs.some(d=>computedGradeMatches(g,d.data()))))deny("failed-precondition","A verified assigned subject grading policy and exact canonical score evidence are required.");
          submissionFreeze={schoolId:ctx.schoolId,offeringId,submissionId,finalizationRevision:revision,sourceDigest:header.sourceDigest,subjectAssignmentRevision:gradingPolicy.subjectAssignmentRevision,schemeId:gradingPolicy.schemeId,schemeRevision:gradingPolicy.revision,state:"locked"};
          }
        }
        const now=FieldValue.serverTimestamp(),payload={schoolId:ctx.schoolId,offeringId,yearId:offering.yearId,termId:offering.termId,programId:offering.programId,sectionId:offering.sectionId,subjectId:offering.subjectId,
          finalizationRevision:revision,sheetRevision:data.sheetRevision,sourceDigest:header.sourceDigest,...(header.computationEvidence?{computationEvidenceDigest:header.computationEvidence.digest}:{}),...exactSubmissionBinding(header),studentCount:header.studentCount,
          teacherPersonId:membership.personId,submittedByUid:ctx.uid,submittedAt:now,state:"submitted_for_review",revision:1,...(approval?{approval}:{})};
        if(submissionFreeze){payload.submissionFreeze={...submissionFreeze,lockedAt:now};tx.update(finalizationRef,{submissionFreeze:payload.submissionFreeze,updatedAt:now});}
        tx.create(submissionRef,payload);
        tx.create(auditRef,{...payload,action:"academic_final_grades_submitted",workflow:"academic_grade_submission",auditSchemaVersion:1,submissionId,actorUid:ctx.uid,actorAuthority:"primary_teacher",createdAt:now});
        return {submissionId,offeringId,revision,state:payload.state,gradeSubmission:gradeApprovalProjection(payload),idempotent:false};
      });
    }

    if(input.action==="finalize_period"){
      // The existing finalization action owns both modes. No separate public grade store.
      // Deliberately unreachable until all exact official readers and release gates are integrated.
      if(Object.hasOwn(input,"expectedExactAssignmentDigest")){
        if(!exactOfficialFinalizationEnabled())deny("failed-precondition","Exact official grade finalization is not enabled.");
        if(ctx.platformOverride||!teacher)deny("permission-denied","Actual Primary Teacher authority required.");
        if(input.expectedFinalizationRevision!==0||!Number.isSafeInteger(input.expectedSheetRevision)||input.expectedSheetRevision<1||
          !Number.isSafeInteger(input.expectedExactAssignmentRevision)||input.expectedExactAssignmentRevision<1||
          !/^[a-f0-9]{64}$/.test(input.expectedExactAssignmentDigest||"")||!/^[a-f0-9]{64}$/.test(input.expectedSourceDigest||""))
          deny("invalid-argument","Review the exact assigned policy and saved grade evidence before first finalization.");
        const finalizationRef=db.doc(prefix+"class_record_finalizations/"+offeringId),auditRef=db.collection(prefix+"class_record_audit").doc();
        return db.runTransaction(async tx=>{
          const [school,memberDoc,grant,offeringDoc,sheetDoc,head]=await Promise.all([tx.get(schoolRef),tx.get(membershipRef),tx.get(grantRef),tx.get(offeringRef),tx.get(sheetRef),tx.get(finalizationRef)]);
          const member=memberDoc.data(),g=grant.data(),offering=offeringDoc.data(),sheet=sheetDoc.data();
          if(!["active","pilot"].includes(school.data()?.state)||member?.schoolId!==ctx.schoolId||member.status!=="active"||!member.roles?.includes("teacher")||!approvalId(member.personId)||
            g?.schoolId!==ctx.schoolId||g.offeringId!==offeringId||g.teacherUid!==ctx.uid||g.status!=="active")deny("permission-denied","Active assigned teacher authority required.");
          const person=(await tx.get(db.doc(prefix+"people/"+member.personId))).data();
          if(person?.schoolId!==ctx.schoolId||person.kind!=="staff"||person.status!=="active"||person.authUid!==ctx.uid)deny("permission-denied","Linked teacher identity required.");
          if(offering?.schoolId!==ctx.schoolId||offering.status!=="active"||!["yearId","termId","subjectId","programId","sectionId"].every(k=>approvalId(offering[k]))||
            sheet?.schoolId!==ctx.schoolId||sheet.offeringId!==offeringId||sheet.revision!==input.expectedSheetRevision||head.exists)
            deny("failed-precondition","Exact initial finalization requires an active unchanged class and no previous finalization.");
          await requirePrimaryInTransaction(tx,offering);
          const lead=await classLeadState(offering,{tx});if(lead.needsReview||lead.primaryTeacherUid!==ctx.uid)deny("permission-denied","Verified Primary Teacher required.");
          const assignment=(await tx.get(subjectPolicyRef(db,prefix,offering.subjectId,offering.termId))).data();
          if(assignment?.settings?.gradeComputation!=="exact_table_v1"||assignment.revision!==input.expectedExactAssignmentRevision||assignment.assignmentDigest!==input.expectedExactAssignmentDigest)
            deny("failed-precondition","The active exact subject assignment changed.");
          const {inputs,snapshot,exactAssignment,periodType}=await readCanonicalOfficialSources({db,tx,schoolId:ctx.schoolId,prefix,offeringId,offering,sheet,exactAssignmentRow:assignment});
          const scope={schoolId:ctx.schoolId,offeringId,yearId:offering.yearId,programId:offering.programId,termId:offering.termId,sectionId:offering.sectionId,subjectId:offering.subjectId,periodType};
          const records=buildExactFinalization({scope,assignment:exactAssignment,assignmentDigest:assignment.assignmentDigest,snapshot,roster:inputs.roster,columns:inputs.columns.filter(c=>!c.archived),sheetRevision:sheet.revision,expectedSourceDigest:input.expectedSourceDigest,expectedAssignmentDigest:input.expectedExactAssignmentDigest,expectedAssignmentRevision:input.expectedExactAssignmentRevision,actorUid:ctx.uid,now:FieldValue.serverTimestamp(),offeringSnapshot:{periodType}});
          // Create preconditions protect existing immutable and mutable grade documents.
          writeExactFinalization({db,tx,prefix,...records,auditRef});
          return {offeringId,status:"finalized",revision:1,sheetRevision:sheet.revision,sourceDigest:snapshot.sourceDigest,studentCount:records.grades.length,computationEvidenceDigest:records.header.computationEvidence.digest};
        });
      }
      const expectedSheetRevision=Number(input.expectedSheetRevision);
      const expectedFinalizationRevision=Number(input.expectedFinalizationRevision||0);
      if(!Number.isInteger(expectedSheetRevision)||expectedSheetRevision<0||
         !Number.isInteger(expectedFinalizationRevision)||expectedFinalizationRevision<0)
        deny("invalid-argument","Finalization revision information is invalid.");
      const data=await buildWorkspaceData();
      if(!data.permissions.canEditClassRecord)
        deny("permission-denied","Only the Primary Teacher may finalize the formal Class Record.");
      if(data.sheetRevision!==expectedSheetRevision)
        deny("failed-precondition","The Class Record changed. Reload it before finalizing the period.");
      if(!data.snapshot.ready)
        deny("failed-precondition","Period grades are incomplete. Resolve every missing score and grading-setup blocker first.");
      const finalizationRef=db.doc(prefix+"class_record_finalizations/"+offeringId);
      const auditRef=db.collection(prefix+"class_record_audit").doc();
      const revision=expectedFinalizationRevision+1;
      const activeColumns=data.columns.filter(column=>column.archived!==true);
      await db.runTransaction(async tx=>{
        const [grant,currentOffering,currentSheet,currentFinalization]=await Promise.all([
          tx.get(grantRef),tx.get(offeringRef),tx.get(sheetRef),tx.get(finalizationRef)
        ]);
        if(!ctx.platformOverride&&(!grant.exists||grant.data().schoolId!==ctx.schoolId||
           grant.data().teacherUid!==ctx.uid||grant.data().status!=="active")||
           !currentOffering.exists||currentOffering.data().schoolId!==ctx.schoolId)
          deny("permission-denied","Your class assignment changed. Reload before finalizing.");
        await requirePrimaryInTransaction(tx,currentOffering.data());
        if(!currentSheet.exists||currentSheet.data().schoolId!==ctx.schoolId||
           Number(currentSheet.data().revision||0)!==expectedSheetRevision)
          deny("failed-precondition","The Class Record layout changed while finalizing. Reload and review again.");
        const currentRevision=currentFinalization.exists?Number(currentFinalization.data().revision)||0:0;
        if(currentRevision!==expectedFinalizationRevision)
          deny("failed-precondition","Another period finalization was recorded. Reload before creating a new revision.");
        // Re-read pinned policy and canonical scores in the finalization transaction.
        // Compatibility/historical links retain their existing path; no exact mode is activated.
        let computationEvidence=null;
        const liveOffering=currentOffering.data(),liveSheet=currentSheet.data();
        if(data.gradingPolicy?.subjectAssignmentRevision&&activeColumns.every(c=>c.kind==="manual"||c.kind==="assessment"&&(c.assessmentSource||SCHOOL_SOURCE)===SCHOOL_SOURCE)){
          if(["yearId","termId","subjectId","sectionId","programId"].some(k=>liveOffering[k]!==data.offering[k]))deny("failed-precondition","Class scope changed during finalization.");
          const {inputs,snapshot,gradingPolicy}=await readCanonicalOfficialSources({db,tx,schoolId:ctx.schoolId,prefix,offeringId,offering:liveOffering,sheet:liveSheet,header:data.settings});
          const reviewed=pinnedComputationEvidence({schoolId:ctx.schoolId,offering:data.offering,settings:data.settings,policy:data.gradingPolicy});
          computationEvidence=pinnedComputationEvidence({schoolId:ctx.schoolId,offering:liveOffering,settings:inputs.settings,policy:gradingPolicy});
          if(computationEvidence.digest!==reviewed.digest||!snapshot.ready||snapshot.sourceDigest!==data.snapshot.sourceDigest||snapshot.grades.length!==data.snapshot.grades.length||snapshot.grades.some(g=>!data.snapshot.grades.some(prior=>computedGradeMatches(g,prior))))deny("failed-precondition","Saved grade evidence or assigned policy changed. Reload and review before finalizing.");
        }
        const now=FieldValue.serverTimestamp();
        const header={
          schoolId:ctx.schoolId,offeringId,
          yearId:data.offering.yearId,termId:data.offering.termId,
          subjectId:data.offering.subjectId,sectionId:data.offering.sectionId,
          status:"finalized",revision,sheetRevision:expectedSheetRevision,
          sourceDigest:data.snapshot.sourceDigest,
          ...(data.legacyAcceptedGrades.length?{legacySavedScorePolicy:"legacy_allowed",
            legacyAcceptedScoreCount:data.legacyAcceptedGrades.length}:{}),
          gradeComputation:data.settings.gradeComputation,
          ...(computationEvidence?{computationEvidence}:{}),
          categoryWeights:data.settings.categoryWeights,
          appliedSchemeId:data.settings.appliedSchemeId||null,
          appliedSchemeRevision:data.settings.appliedSchemeRevision||null,
          appliedSchemeName:data.settings.appliedSchemeName||"",
          offeringSnapshot:{
            programName:data.labels.programName,yearName:data.labels.yearName,
            termName:data.labels.termName,periodType:data.labels.periodType,
            subjectName:data.labels.subjectName,sectionName:data.labels.sectionName
          },
          columns:activeColumns,studentCount:data.snapshot.grades.length,
          personIds:data.snapshot.grades.map(grade=>grade.personId),
          finalizedByUid:ctx.uid,finalizedAt:now,updatedAt:now
        };
        const priorReleasedRevision=currentFinalization.exists?
          Number(currentFinalization.data().releasedRevision)||0:0;
        const priorReleasedAt=currentFinalization.exists?currentFinalization.data().releasedAt||null:null;
        const priorReleasedByUid=currentFinalization.exists?currentFinalization.data().releasedByUid||null:null;
        tx.set(finalizationRef,{
          ...header,
          ...(priorReleasedRevision>0?{
            releasedRevision:priorReleasedRevision,releasedAt:priorReleasedAt,
            releasedByUid:priorReleasedByUid
          }:{})
        },{merge:false});
        tx.create(finalizationRef.collection("revisions").doc(String(revision)),header);
        for(const grade of data.snapshot.grades){
          const gradeRef=db.doc(prefix+"class_record_period_grades/"+hash(offeringId,grade.personId));
          const gradeData={
            schoolId:ctx.schoolId,offeringId,personId:grade.personId,
            yearId:data.offering.yearId,termId:data.offering.termId,
            subjectId:data.offering.subjectId,sectionId:data.offering.sectionId,
            status:"finalized",finalizationRevision:revision,
            sheetRevision:expectedSheetRevision,sourceDigest:data.snapshot.sourceDigest,
            ...(computationEvidence?{computationEvidenceDigest:computationEvidence.digest}:{}),
            initialGrade:grade.initialGrade,periodGrade:grade.periodGrade,finalGrade:grade.finalGrade,
            categoryScores:grade.categoryScores,cellStatuses:grade.cellStatuses,
            studentNameSnapshot:grade.name,
            finalizedByUid:ctx.uid,finalizedAt:now,updatedAt:now
          };
          tx.set(gradeRef,gradeData,{merge:false});
          tx.create(gradeRef.collection("revisions").doc(String(revision)),gradeData);
        }
        tx.create(auditRef,{schoolId:ctx.schoolId,offeringId,actorUid:ctx.uid,
          action:"class_record_period_finalized",revision,sheetRevision:expectedSheetRevision,
          ...gradeLifecycleAuditContext(currentOffering.data(),{previousReleasedRevision:priorReleasedRevision,releasedRevision:priorReleasedRevision,actorIsPlatform:ctx.platformOverride===true}),
          sourceDigest:data.snapshot.sourceDigest,studentCount:data.snapshot.grades.length,
          createdAt:now});
      });
      return {
        offeringId,status:"finalized",revision,sheetRevision:expectedSheetRevision,
        sourceDigest:data.snapshot.sourceDigest,studentCount:data.snapshot.grades.length
      };
    }

    if(input.action==="release_final_grade"){
      const expectedFinalizationRevision=Number(input.expectedFinalizationRevision);
      if(Object.hasOwn(input,"expectedExactAssignmentDigest")){
        if(!exactOfficialFinalizationEnabled())deny("failed-precondition","Exact official grade release is not enabled.");
        if(ctx.platformOverride||!teacher||input.confirmReviewed!==true)deny("permission-denied","Actual Primary Teacher review is required.");
        if(!Number.isSafeInteger(expectedFinalizationRevision)||expectedFinalizationRevision<1||!/^[a-f0-9]{64}$/.test(input.expectedExactAssignmentDigest||"")||!/^[a-f0-9]{64}$/.test(input.expectedSourceDigest||""))deny("invalid-argument","Review the exact finalized grade and assignment evidence.");
        const finalRef=db.doc(prefix+"class_record_finalizations/"+offeringId),headerRef=finalRef.collection("revisions").doc(String(expectedFinalizationRevision)),releaseRef=headerRef.collection("release_receipts").doc("current"),auditRef=db.collection(prefix+"class_record_audit").doc();
        return db.runTransaction(async tx=>{
          const [school,memberDoc,grant,offeringDoc,sheetDoc,headDoc,headerDoc,releaseDoc]=await Promise.all([tx.get(schoolRef),tx.get(membershipRef),tx.get(grantRef),tx.get(offeringRef),tx.get(sheetRef),tx.get(finalRef),tx.get(headerRef),tx.get(releaseRef)]);
          const member=memberDoc.data(),g=grant.data(),offering=offeringDoc.data(),sheet=sheetDoc.data(),head=headDoc.data(),header=headerDoc.data();
          if(!["active","pilot"].includes(school.data()?.state)||member?.schoolId!==ctx.schoolId||member.status!=="active"||!member.roles?.includes("teacher")||!approvalId(member.personId)||g?.schoolId!==ctx.schoolId||g.offeringId!==offeringId||g.teacherUid!==ctx.uid||g.status!=="active")deny("permission-denied","Active assigned teacher authority required.");
          const person=(await tx.get(db.doc(prefix+"people/"+member.personId))).data();
          if(person?.schoolId!==ctx.schoolId||person.kind!=="staff"||person.status!=="active"||person.authUid!==ctx.uid)deny("permission-denied","Linked teacher identity required.");
          if(offering?.schoolId!==ctx.schoolId||offering.status!=="active"||sheet?.schoolId!==ctx.schoolId||sheet.offeringId!==offeringId||sheet.revision!==header?.sheetRevision||head?.revision!==expectedFinalizationRevision||head.exactAssignmentDigest!==input.expectedExactAssignmentDigest||head.sourceDigest!==input.expectedSourceDigest||head.academicRecordReview||!Array.isArray(header?.personIds)||!header.personIds.length||header.personIds.length>MAX_CLASS_SIZE||header.personIds.some(id=>!approvalId(id)))deny("failed-precondition","Current exact finalization requires reconciliation.");
          await requirePrimaryInTransaction(tx,offering,{allowRecorded:true});
          const lead=await classLeadState(offering,{tx});if(lead.needsReview||lead.primaryTeacherUid!==ctx.uid)deny("permission-denied","Verified Primary Teacher required.");
          if(!exactRecordingEvidenceMatches(head,ctx.schoolId,offeringId))deny("failed-precondition","Official recording is required before exact release.");
          const o=head.officialRecording,submissionRef=db.doc(prefix+"academic_grade_submissions/"+o.submissionId);
          const [submissionDoc,...gradeDocs]=await Promise.all([tx.get(submissionRef),...header.personIds.map(id=>tx.get(db.doc(prefix+"class_record_period_grades/"+hash(offeringId,id)+"/revisions/"+head.revision)))]);
          const submission=submissionDoc.data(),grades=gradeDocs.map(d=>d.data());
          if(!exactSubmissionEvidenceMatches({head,header,grades,offering,schoolId:ctx.schoolId,offeringId,revision:head.revision,sheetRevision:sheet.revision,sourceDigest:input.expectedSourceDigest})||!exactRecordedSubmissionMatches(head,submission)||!freezeMatches(head,ctx.schoolId,offeringId,o.submissionId,head.sourceDigest)||head.submissionFreeze.state!=="locked")deny("data-loss","Exact recording and lock evidence require reconciliation.");
          const stages=gradeApprovalStages(submission.approval.requiresShsCoordinator);
          const history=await Promise.all(stages.map((_,i)=>tx.get(submissionRef.collection("decisions").doc(String(i+2)))));
          const recordingEvent=(await tx.get(submissionRef.collection("decisions").doc(String(stages.length+2)))).data();
          if(!recordedApprovalReleaseMatches({head,submission,decisions:history.map(d=>d.data()),recordingEvent,schoolId:ctx.schoolId,offeringId,offering}))deny("data-loss","Complete exact approval and recording history required.");
          await verifyCanonicalOfficialSources({db,tx,schoolId:ctx.schoolId,prefix,offeringId,offering,sheet,header,grades});
          if(releaseDoc.exists){
            if(!exactReleasedRecordsMatch({header,grades,head,release:releaseDoc.data()}))deny("data-loss","Existing exact release requires reconciliation.");
            return {offeringId,status:"released",releasedRevision:head.revision,idempotent:true};
          }
          if(head.releasedRevision>0||Object.hasOwn(head,"exactReleasedEvidenceDigest"))deny("data-loss","Existing released evidence requires reconciliation.");
          const release=exactReleaseReceipt({head,header,grades,submission,actorUid:ctx.uid}),now=FieldValue.serverTimestamp();
          tx.create(releaseRef,release);
          tx.update(finalRef,{releasedRevision:head.revision,releasedAt:now,releasedByUid:ctx.uid,exactReleasedEvidenceDigest:release.digest,updatedAt:now});
          tx.create(auditRef,{...release,action:"class_record_final_grade_released",actorUid:ctx.uid,revision:head.revision,previousReleasedRevision:0,releasedRevision:head.revision,createdAt:now});
          return {offeringId,status:"released",releasedRevision:head.revision,idempotent:false};
        });
      }
      if(!Number.isInteger(expectedFinalizationRevision)||expectedFinalizationRevision<1)
        deny("invalid-argument","Choose a finalized period revision to release.");
      const data=await buildWorkspaceData();
      if(!data.permissions.canEditClassRecord)
        deny("permission-denied","Only the Primary Teacher may release the formal Final Grade.");
      if(!data.finalization||data.finalization.revision!==expectedFinalizationRevision)
        deny("failed-precondition","The finalized period revision changed. Reload before releasing Final Grade.");
      if(data.finalization.stale||!data.snapshot.ready||
         data.finalization.sourceDigest!==data.snapshot.sourceDigest)
        deny("failed-precondition","The live Class Record changed after finalization. Finalize a current revision before releasing Final Grade.");
      const finalizationRef=db.doc(prefix+"class_record_finalizations/"+offeringId);
      const auditRef=db.collection(prefix+"class_record_audit").doc();
      await db.runTransaction(async tx=>{
        const [grant,currentOffering,current]=await Promise.all([
          tx.get(grantRef),tx.get(offeringRef),tx.get(finalizationRef)
        ]);
        if(!ctx.platformOverride&&(!grant.exists||grant.data().schoolId!==ctx.schoolId||
           grant.data().teacherUid!==ctx.uid||grant.data().status!=="active")||
           !currentOffering.exists||currentOffering.data().schoolId!==ctx.schoolId)
          deny("permission-denied","Your class assignment changed. Reload before releasing Final Grade.");
        await requirePrimaryInTransaction(tx,currentOffering.data(),{allowRecorded:true});
        if(!current.exists||current.data().schoolId!==ctx.schoolId||
           Number(current.data().revision)!==expectedFinalizationRevision||
           String(current.data().sourceDigest||"")!==data.snapshot.sourceDigest)
          deny("failed-precondition","The finalized period changed. Reload before releasing Final Grade.");
        const head=current.data();
        if(head.gradeComputation==="exact_table_v1")deny("failed-precondition","Exact table official release is not enabled.");
        if(Object.hasOwn(head,"computationEvidence")||Object.hasOwn(head,"officialRecording")){
          const [headerDoc,liveSheet]=await Promise.all([tx.get(finalizationRef.collection("revisions").doc(String(head.revision))),tx.get(sheetRef)]),header=headerDoc.data();
          if((Object.hasOwn(head,"computationEvidence")&&!storedComputationEvidenceMatches(head))||!Array.isArray(header?.personIds)||!header.personIds.length||header.personIds.length>MAX_CLASS_SIZE||header.personIds.some(id=>!approvalId(id)))deny("data-loss","Finalized computation evidence requires reconciliation.");
          const grades=(await Promise.all(header.personIds.map(id=>tx.get(db.doc(prefix+"class_record_period_grades/"+hash(offeringId,id)+"/revisions/"+head.revision))))).map(d=>d.data());
          if(!gradeSubmissionEvidenceMatches({schoolId:ctx.schoolId,offeringId,offering:currentOffering.data(),revision:head.revision,sheetRevision:head.sheetRevision,sourceDigest:head.sourceDigest,head,header,grades})||liveSheet.data()?.schoolId!==ctx.schoolId||liveSheet.data()?.revision!==head.sheetRevision)deny("data-loss","Finalized computation evidence changed.");
          await verifyCanonicalOfficialSources({db,tx,schoolId:ctx.schoolId,prefix,offeringId,offering:currentOffering.data(),sheet:liveSheet.data(),header,grades});
        }
        if(Object.prototype.hasOwnProperty.call(head,"submissionFreeze")&&!officialRecordingMatches(head,ctx.schoolId,offeringId))deny("failed-precondition","Submitted grades cannot be released before official recording.");
        if(Object.prototype.hasOwnProperty.call(head,"academicRecordReview"))deny("failed-precondition","Corrected academic records require Registrar reconciliation before release.");
        if(Object.prototype.hasOwnProperty.call(head,"officialRecording")){
          if(ctx.platformOverride||!officialRecordingMatches(head,ctx.schoolId,offeringId))deny("permission-denied","Official recording authority or evidence is unavailable.");
          const o=head.officialRecording,submissionRef=db.doc(prefix+"academic_grade_submissions/"+o.submissionId),receipt=(await tx.get(submissionRef)).data();
          if(typeof receipt?.approval?.requiresShsCoordinator!=="boolean")deny("data-loss","Official approval history requires reconciliation.");
          const stages=gradeApprovalStages(receipt.approval.requiresShsCoordinator),history=await Promise.all(stages.map((_,i)=>tx.get(submissionRef.collection("decisions").doc(String(i+2)))));
          const recordingEvent=(await tx.get(submissionRef.collection("decisions").doc(String(stages.length+2)))).data();
          if(!recordedApprovalReleaseMatches({head,submission:receipt,decisions:history.map(d=>d.data()),recordingEvent,schoolId:ctx.schoolId,offeringId,offering:currentOffering.data()}))deny("data-loss","Official grade recording and approval history require reconciliation.");
          if(head.releasedRevision===expectedFinalizationRevision)return;
        }
        const now=FieldValue.serverTimestamp();
        tx.update(finalizationRef,{
          releasedRevision:expectedFinalizationRevision,releasedAt:now,
          releasedByUid:ctx.uid,updatedAt:now
        });
        tx.create(auditRef,{schoolId:ctx.schoolId,offeringId,actorUid:ctx.uid,
          action:"class_record_final_grade_released",revision:expectedFinalizationRevision,
          ...gradeLifecycleAuditContext(currentOffering.data(),{previousReleasedRevision:Number(current.data().releasedRevision)||0,releasedRevision:expectedFinalizationRevision,actorIsPlatform:ctx.platformOverride===true}),
          sourceDigest:data.snapshot.sourceDigest,createdAt:now});
      });
      return {offeringId,status:"released",releasedRevision:expectedFinalizationRevision};
    }

    if(input.action==="withdraw_final_grade"){
      await verifyOffering({requirePrimary:true});
      const expectedReleasedRevision=Number(input.expectedReleasedRevision);
      if(!Number.isInteger(expectedReleasedRevision)||expectedReleasedRevision<1)
        deny("invalid-argument","Choose the released Final Grade revision to withdraw.");
      const finalizationRef=db.doc(prefix+"class_record_finalizations/"+offeringId);
      const auditRef=db.collection(prefix+"class_record_audit").doc();
      await db.runTransaction(async tx=>{
        const [grant,currentOffering,current]=await Promise.all([
          tx.get(grantRef),tx.get(offeringRef),tx.get(finalizationRef)
        ]);
        if(!ctx.platformOverride&&(!grant.exists||grant.data().schoolId!==ctx.schoolId||
           grant.data().teacherUid!==ctx.uid||grant.data().status!=="active")||
           !currentOffering.exists||currentOffering.data().schoolId!==ctx.schoolId)
          deny("permission-denied","Your class assignment changed. Reload before withdrawing Final Grade.");
        await requirePrimaryInTransaction(tx,currentOffering.data());
        if(current.data()?.officialRecording?.origin==="approved_grade_correction"||Object.hasOwn(current.data()||{},"correctedReleaseDigest")||Object.hasOwn(current.data()||{},"academicRecordReview"))deny("failed-precondition","Corrected grade withdrawal requires dedicated Registrar reconciliation.");
        if(!current.exists||current.data().schoolId!==ctx.schoolId||
           Number(current.data().releasedRevision)!==expectedReleasedRevision)
          deny("failed-precondition","The released Final Grade changed. Reload before withdrawing it.");
        const now=FieldValue.serverTimestamp();
        tx.update(finalizationRef,{
          releasedRevision:0,releasedAt:null,releasedByUid:null,updatedAt:now
        });
        tx.create(auditRef,{schoolId:ctx.schoolId,offeringId,actorUid:ctx.uid,
          action:"class_record_final_grade_withdrawn",revision:expectedReleasedRevision,
          ...gradeLifecycleAuditContext(currentOffering.data(),{previousReleasedRevision:expectedReleasedRevision,releasedRevision:0,actorIsPlatform:ctx.platformOverride===true}),
          createdAt:now});
      });
      return {offeringId,status:"withdrawn",releasedRevision:0};
    }

    if(input.action==="save_layout"){
      const offering=await verifyOffering({requirePrimary:true}),labels=await offeringLabels(offering);
      if(!Array.isArray(input.columns)||input.columns.length>MAX_COLUMNS)
        deny("invalid-argument","A class record supports up to "+MAX_COLUMNS+" columns.");
      const beforeSheet=await sheetRef.get();
      const priorColumns=beforeSheet.exists&&beforeSheet.data().schoolId===ctx.schoolId&&
        Array.isArray(beforeSheet.data().columns)?beforeSheet.data().columns:[];
      const priorColumnIds=new Set(priorColumns.map(column=>column.columnId));
      // An exact historical source may have been found by document ID rather
      // than by the bounded assessment picker. Include only newly requested
      // original IDs; authorization is rechecked against the live source and
      // custody grant before the original save_layout validation/transaction.
      const requestedHistoricalIds=[...new Set(input.columns.filter(column=>
        column?.kind==="assessment"&&column.assessmentSource===HISTORICAL_SOURCE&&
        !priorColumnIds.has(column.columnId)).map(column=>column.taskId))];
      const gradingPolicy=await resolveSchoolGradingPolicy({
        db,prefix,schoolId:ctx.schoolId,offering,periodType:labels.periodType
      });
      const discovery=await availableAssessments(offering,labels,requestedHistoricalIds);
      const assessmentMap=new Map(discovery.items.map(task=>[
        assessmentKey(task.sourceType,task.taskId),task
      ]));
      // A historical section label is not an identity. If a teacher explicitly
      // selects a different original section, prove it against canonical person
      // lineage + original school student sections before permitting a link.
      const reviewRequests=(Array.isArray(input.columns)?input.columns:[]).filter(column=>
        column?.kind==="assessment"&&column.assessmentSource===HISTORICAL_SOURCE&&
        typeof column.historicalSourceSection==="string"&&column.historicalSourceSection.trim());
      if(reviewRequests.length>10)
        deny("resource-exhausted","Link up to ten verified historical sections per layout save.");
      if(reviewRequests.length){
        const roster=await classRoster();
        for(const item of reviewRequests){
          const taskId=checkId(String(item.taskId||""),"Historical assessment ID",160);
          const available=assessmentMap.get(assessmentKey(HISTORICAL_SOURCE,taskId));
          if(!available||!available.historicalSectionReview)
            deny("failed-precondition","This historical source cannot use section remapping. Reload Class Record.");
          const original=await db.doc("assessments/"+taskId).get();
          const mapping=await verifiedHistoricalSectionMapping({db,schoolId:ctx.schoolId,roster,
            resolveUsers,task:original.exists?original.data():null,taskId,ownerUid:ctx.uid,
            offering,offeringId,labels,sourceSectionName:item.historicalSourceSection,
            confirmOriginalSubject:item.confirmOriginalSubject,
            custodyGrant:available.historicalMapping?.custodyGrantId?
              (await custodyRef(db,ctx.schoolId,taskId,offeringId).get()).data():null});
          if(!mapping)
            deny("failed-precondition","The selected original section could not be verified against enough enrolled students' historical school identities. Check the original section, identity recovery, or ask School Administration to reconcile the legacy roster.");
          available.historicalMapping=mapping;available.linkable=true;
        }
      }
      const previousColumns=priorColumns;
      const columns=cleanColumns(input.columns,assessmentMap,previousColumns);
      const previousIds=new Set(previousColumns.map(column=>column.columnId));
      const newHistorical=columns.filter(column=>column.assessmentSource===HISTORICAL_SOURCE&&
        !previousIds.has(column.columnId));
      const mappingRefs=newHistorical.map(column=>db.doc(prefix+"class_record_historical_links/"+
        hash(column.taskId,String(column.historicalMapping.sectionName).trim().toLowerCase())));
      const settings=gradingPolicy.settings;
      const expectedRevision=Number(input.expectedRevision);
      if(!Number.isInteger(expectedRevision)||expectedRevision<0)
        deny("invalid-argument","The Class Record layout revision is invalid.");
      const auditRef=db.collection(prefix+"class_record_audit").doc();
      let revision;
      await db.runTransaction(async tx=>{
        const [grant,currentOffering,current,priorMappings,originalTasks,custodyGrants]=await Promise.all([
          tx.get(grantRef),tx.get(offeringRef),tx.get(sheetRef),
          Promise.all(mappingRefs.map(ref=>tx.get(ref))),
          Promise.all(newHistorical.map(column=>tx.get(db.doc("assessments/"+column.taskId)))),
          Promise.all(newHistorical.map(column=>column.historicalMapping.custodyGrantId?
            tx.get(custodyRef(db,ctx.schoolId,column.taskId,offeringId)):Promise.resolve(null)))
        ]);
        if(!ctx.platformOverride&&(!grant.exists||grant.data().schoolId!==ctx.schoolId||
           grant.data().teacherUid!==ctx.uid||grant.data().status!=="active")||
           !currentOffering.exists||currentOffering.data().schoolId!==ctx.schoolId)
          deny("permission-denied","Your class assignment changed. Reload Class Record before saving.");
        await requirePrimaryInTransaction(tx,currentOffering.data());
        for(let i=0;i<newHistorical.length;i++){
          const column=newHistorical[i],mapping=column.historicalMapping,prior=priorMappings[i];
          if(!mappingMatches(mapping,ctx.schoolId,offeringId,currentOffering.data()))
            deny("failed-precondition","The selected academic period or class changed. Reload before linking.");
          const original=originalTasks[i];
          const granted=custodyGrants[i]?.exists?custodyGrants[i].data():null;
          const originalData=original.exists?original.data():null;
          if(mapping.custodyGrantId&&!validCustody(granted,{
            schoolId:ctx.schoolId,assessmentId:column.taskId,offeringId,
            teacherUid:ctx.uid,task:originalData,section:mapping.sectionName
          }))
            deny("failed-precondition","School Admin custody approval changed or was revoked.");
          const rechecked=historicalMapping({task:originalData,taskId:column.taskId,
            schoolId:ctx.schoolId,ownerUid:ctx.uid,offering:currentOffering.data(),offeringId,labels,
            sourceSectionName:mapping.sectionName,verifiedSection:mapping.identityProof==="original_student_section"||
              Boolean(granted),
            verifiedSubject:mapping.subjectProof==="teacher_confirmed_original_subject_with_roster"||
              Boolean(granted),custodyGrant:granted});
          if(!rechecked||rechecked.sectionName!==mapping.sectionName||
             rechecked.custodyGrantId!==mapping.custodyGrantId||
             rechecked.sectionProof!==mapping.sectionProof||
             (mapping.subjectProof==="teacher_confirmed_original_subject_with_roster"&&
               (mapping.identityProof!=="original_student_section"||
                !Number.isInteger(mapping.identityVerifiedCount)||mapping.identityVerifiedCount<1||
                mapping.originalSubjectName!==String(original.data().subject||"").trim()))||
             custodyMaximum(original.data(),granted)!==column.maxPoints)
            deny("failed-precondition","The original historical assessment changed. Reload before linking.");
          if(prior.exists&&(prior.data().schoolId!==ctx.schoolId||prior.data().offeringId!==offeringId))
            deny("failed-precondition","This historical assessment section is already mapped to another academic period. Review its original Class Record.");
        }
        const previous=current.exists&&current.data().schoolId===ctx.schoolId?current.data():null;
        const priorRevision=previous?Number(previous.revision)||0:0;
        if(priorRevision!==expectedRevision)
          deny("failed-precondition","This Class Record layout changed. Reload it before saving your edit.");
        const oldColumns=Array.isArray(previous?.columns)?previous.columns:[];
        const normalizedOldColumns=oldColumns.map(column=>column.kind==="assessment"&&!column.assessmentSource
          ?{...column,assessmentSource:SCHOOL_SOURCE}:column);
        const oldById=new Map(normalizedOldColumns.map(column=>[column.columnId,column]));
        const nextById=new Map(columns.map(column=>[column.columnId,column]));
        const auditShape=column=>({
          label:String(column?.label||""),category:String(column?.category||""),
          ...(column?.historicalMapping?{historicalMapping:column.historicalMapping,taskId:column.taskId}:{}),
          archived:column?.archived===true,
          studentVisibility:cleanStudentVisibility(column?.studentVisibility),
          kind:String(column?.kind||"")
        });
        const columnChanges=[];
        for(const nextColumn of columns){
          const before=oldById.get(nextColumn.columnId);
          if(!before){
            columnChanges.push({columnId:nextColumn.columnId,type:"added",after:auditShape(nextColumn)});
            continue;
          }
          const beforeShape=auditShape(before),afterShape=auditShape(nextColumn);
          if(JSON.stringify(beforeShape)!==JSON.stringify(afterShape))
            columnChanges.push({columnId:nextColumn.columnId,type:"updated",before:beforeShape,after:afterShape});
        }
        for(const normalizedOld of normalizedOldColumns){
          const next=nextById.get(normalizedOld.columnId);
          if(!next)
            deny("failed-precondition","Existing Class Record columns cannot be deleted yet. Rename or reorder them instead.");
          if(sourceKey(next)!==sourceKey(normalizedOld))
            deny("failed-precondition","An existing column cannot change score source or maximum. Add a new column for a different source.");
        }
        for(let i=0;i<newHistorical.length;i++){
          const column=newHistorical[i];
          if(!priorMappings[i].exists)tx.create(mappingRefs[i],{
            ...column.historicalMapping,taskId:column.taskId,
            confirmedByUid:ctx.uid,confirmedAt:FieldValue.serverTimestamp()
          });
        }
        revision=priorRevision+1;
        const values={schoolId:ctx.schoolId,offeringId,columns,settings,revision,
          lastEditedByUid:ctx.uid,updatedAt:FieldValue.serverTimestamp()};
        if(previous)tx.update(sheetRef,values);
        else tx.create(sheetRef,{...values,createdByUid:ctx.uid,createdAt:FieldValue.serverTimestamp()});
        tx.create(auditRef,{schoolId:ctx.schoolId,offeringId,actorUid:ctx.uid,
          action:"class_record_layout_saved",revision,columnCount:columns.length,
          activeColumnCount:columns.filter(column=>column.archived!==true).length,
          archivedColumnCount:columns.filter(column=>column.archived===true).length,
          releasedColumnCount:columns.filter(column=>column.archived!==true&&column.studentVisibility==="released").length,
          columnChanges,
          categoryWeights:settings.categoryWeights,gradeComputation:settings.gradeComputation,
          createdAt:FieldValue.serverTimestamp()});
      });
      return {offeringId,revision,columns,settings};
    }

    if(input.action==="save_manual_scores"){
      await verifyOffering({requirePrimary:true});
      const columnId=checkId(String(input.columnId||""),"Column ID",64);
      const values=Array.isArray(input.values)?input.values:[];
      if(!values.length||values.length>MAX_CLASS_SIZE)
        deny("invalid-argument","Save between 1 and "+MAX_CLASS_SIZE+" student scores at a time.");
      const normalized=values.map(item=>{
        const personId=checkId(String(item?.personId||""),"Person ID",128);
        const raw=item?.score;
        if(raw===null||raw===""||raw===undefined)return {personId,score:null};
        const score=Number(raw);
        if(!Number.isFinite(score)||score<0||score>MAX_SCORE)
          deny("invalid-argument","Manual scores must be blank or between 0 and "+MAX_SCORE+".");
        return {personId,score};
      });
      const unique=new Set(normalized.map(item=>item.personId));
      if(unique.size!==normalized.length)
        deny("invalid-argument","Each student may appear only once in a score save.");

      const [sheet,enrollments]=await Promise.all([
        sheetRef.get(),
        db.collection(prefix+"enrollments").where("offeringId","==",offeringId).limit(MAX_CLASS_SIZE+1).get()
      ]);
      if(!sheet.exists||sheet.data().schoolId!==ctx.schoolId)
        deny("failed-precondition","Create the Class Record column before entering scores.");
      const column=(Array.isArray(sheet.data().columns)?sheet.data().columns:[])
        .find(item=>item.columnId===columnId);
      if(!column||column.kind!=="manual")
        deny("failed-precondition","Only manual Class Record columns accept direct score entry.");
      if(column.archived===true)
        deny("failed-precondition","Restore this archived column before changing its scores.");
      const maxPoints=Number(column.maxPoints);
      if(normalized.some(item=>item.score!==null&&item.score>maxPoints))
        deny("invalid-argument","A score exceeds the "+maxPoints+"-point maximum for "+column.label+".");
      const activePeople=new Set(enrollments.docs.filter(doc=>
        doc.data().schoolId===ctx.schoolId&&doc.data().status==="active"
      ).map(doc=>doc.data().personId));
      if(normalized.some(item=>!activePeople.has(item.personId)))
        deny("permission-denied","One or more score rows no longer belong to this active class roster.");

      const refs=normalized.map(item=>db.doc(prefix+"class_record_scores/"+
        hash(offeringId,columnId,item.personId)));
      const auditRef=db.collection(prefix+"class_record_audit").doc();
      let changed=0;
      await db.runTransaction(async tx=>{
        const [grant,currentOffering,currentSheet,...priorScores]=await Promise.all([
          tx.get(grantRef),tx.get(offeringRef),tx.get(sheetRef),...refs.map(ref=>tx.get(ref))
        ]);
        if(!ctx.platformOverride&&(!grant.exists||grant.data().schoolId!==ctx.schoolId||
           grant.data().teacherUid!==ctx.uid||grant.data().status!=="active")||
           !currentOffering.exists||currentOffering.data().schoolId!==ctx.schoolId)
          deny("permission-denied","Your class assignment changed. Reload Class Record before saving.");
        await requirePrimaryInTransaction(tx,currentOffering.data());
        const liveColumn=(Array.isArray(currentSheet.data()?.columns)?currentSheet.data().columns:[])
          .find(item=>item.columnId===columnId);
        if(!liveColumn||liveColumn.kind!=="manual"||Number(liveColumn.maxPoints)!==maxPoints)
          deny("failed-precondition","This manual column changed. Reload Class Record before saving scores.");
        const changes=[];
        normalized.forEach((item,index)=>{
          const prior=priorScores[index],before=prior.exists?prior.data().score:null;
          if(before===item.score||(before==null&&item.score===null))return;
          changed++;
          const revision=prior.exists?(Number(prior.data().revision)||0)+1:1;
          const data={schoolId:ctx.schoolId,offeringId,columnId,personId:item.personId,
            score:item.score,maxPoints,revision,
            previousScore:prior.exists?(before==null?null:Number(before)):null,
            updatedByUid:ctx.uid,updatedAt:FieldValue.serverTimestamp()};
          if(prior.exists)tx.update(refs[index],data);
          else tx.create(refs[index],{...data,createdAt:FieldValue.serverTimestamp()});
          changes.push({personId:item.personId,before:before==null?null:Number(before),after:item.score});
        });
        if(changes.length)tx.create(auditRef,{schoolId:ctx.schoolId,offeringId,columnId,
          actorUid:ctx.uid,action:"class_record_manual_scores_saved",changes,
          createdAt:FieldValue.serverTimestamp()});
      });
      return {offeringId,columnId,changed};
    }

    if(input.action==="save_cell_status"){
      await verifyOffering({requirePrimary:true});
      const columnId=checkId(String(input.columnId||""),"Column ID",64);
      const personId=checkId(String(input.personId||""),"Person ID",128);
      const nextStatus=cleanCellStatus(input.status);
      const [sheet,enrollments]=await Promise.all([
        sheetRef.get(),
        db.collection(prefix+"enrollments").where("offeringId","==",offeringId).limit(MAX_CLASS_SIZE+1).get()
      ]);
      if(!sheet.exists||sheet.data().schoolId!==ctx.schoolId)
        deny("failed-precondition","Create the Class Record before changing a score status.");
      const column=(Array.isArray(sheet.data().columns)?sheet.data().columns:[])
        .find(item=>item.columnId===columnId);
      if(!column||column.archived===true)
        deny("failed-precondition","Score status can only be changed for an active Class Record column.");
      const activePeople=new Set(enrollments.docs.filter(doc=>
        doc.data().schoolId===ctx.schoolId&&doc.data().status==="active"
      ).map(doc=>doc.data().personId));
      if(!activePeople.has(personId))
        deny("permission-denied","This learner no longer belongs to the active class roster.");
      const stateRef=db.doc(prefix+"class_record_cell_states/"+hash(offeringId,columnId,personId));
      const auditRef=db.collection(prefix+"class_record_audit").doc();
      let changed=false,resultState;
      await db.runTransaction(async tx=>{
        const [grant,currentOffering,currentSheet,prior]=await Promise.all([
          tx.get(grantRef),tx.get(offeringRef),tx.get(sheetRef),tx.get(stateRef)
        ]);
        if(!ctx.platformOverride&&(!grant.exists||grant.data().schoolId!==ctx.schoolId||
           grant.data().teacherUid!==ctx.uid||grant.data().status!=="active")||
           !currentOffering.exists||currentOffering.data().schoolId!==ctx.schoolId)
          deny("permission-denied","Your class assignment changed. Reload Class Record before saving.");
        await requirePrimaryInTransaction(tx,currentOffering.data());
        const liveColumn=(Array.isArray(currentSheet.data()?.columns)?currentSheet.data().columns:[])
          .find(item=>item.columnId===columnId);
        if(!liveColumn||liveColumn.archived===true)
          deny("failed-precondition","This Class Record column changed. Reload before saving the score status.");
        const before=prior.exists?cleanCellStatus(prior.data().status):"normal";
        const priorRevision=prior.exists?Number(prior.data().revision)||1:0;
        if(before===nextStatus){
          resultState={
            columnId,personId,status:before,
            previousStatus:prior.exists&&CELL_STATUSES.has(String(prior.data().previousStatus||""))?
              String(prior.data().previousStatus):"normal",
            revision:priorRevision,updatedAt:millis(prior.data()?.updatedAt)||null
          };
          return;
        }
        changed=true;
        const revision=priorRevision+1,now=FieldValue.serverTimestamp();
        const data={
          schoolId:ctx.schoolId,offeringId,columnId,personId,status:nextStatus,
          previousStatus:before,revision,updatedByUid:ctx.uid,updatedAt:now
        };
        if(prior.exists)tx.update(stateRef,data);
        else tx.create(stateRef,{...data,createdAt:now});
        tx.create(auditRef,{
          schoolId:ctx.schoolId,offeringId,columnId,personId,actorUid:ctx.uid,
          action:"class_record_cell_status_saved",beforeStatus:before,afterStatus:nextStatus,
          revision,createdAt:now
        });
        resultState={columnId,personId,status:nextStatus,previousStatus:before,revision};
      });
      return {offeringId,changed,state:resultState};
    }

    deny("invalid-argument","Unknown Class Record operation.");
  };
}
module.exports={
  pinnedComputationEvidence,storedComputationEvidenceMatches,computationEvidenceSetMatches,compareExactGradePreview,createSchoolClassRecordService,gradeLifecycleAuditContext,gradeSubmissionEvidenceMatches,gradeApprovalStages,nextGradeApproval,validApprovalPolicy,gradeApprovalProjection,queueStage,officialApprovalHistoryMatches,recordedApprovalReleaseMatches,verifyCanonicalOfficialSources,computePeriodSnapshot,computedGradeMatches,officialRecordingEnabled,assertGradeUnlocked,officialRecordingMatches,cleanColumns,cleanSettings,
  schemeMatchesOffering,schemeSpecificity,schemeScopesOverlap,
  matchesAssessmentTitle,canDiscloseAssessmentSource,exactAssessmentSearchId,exactCustodyCandidate,
  legacyRepositoryDeploymentSections,legacyRepositoryMetadataCandidate,
  SCHOOL_SOURCE,LEGACY_PERSONALIZED_SOURCE,HISTORICAL_SOURCE
};