"use strict";
/** Official school curriculum: one map per program/grade/subject/year/term, independent of section. */
const {createHash}=require("node:crypto");
const {mapKey}=require("./school-curriculum-alignment.js");
const {pacingReport,validDate,deadline}=require("./school-curriculum-pacing.js");
const {today}=require("./school-instruction-delivery.js");
const {getSchoolContext,TenantAccessError}=require("./tenant-access.js");
const {authorizeCoordinator,scopeKey}=require("./school-planning-coordinators.js");
const {requireReviewRole}=require("./school-planning-review.js");
const ACTIONS=new Set(["get_curriculum_readiness","get_curriculum_map","save_curriculum_map","publish_curriculum_map","get_curriculum_version","curriculum_coordinator_options","get_curriculum_planning_coverage","get_curriculum_delivery_coverage","get_curriculum_material_coverage","get_curriculum_pacing","compare_curriculum_pacing"]);
const deny=(code,message)=>{throw new TenantAccessError(code,message);};
function id(value){if(typeof value!=="string"||!/^[-A-Za-z0-9_]{1,330}$/.test(value))deny("invalid-argument","Select a verified academic record.");return value;}
function text(value,max,label,required=false){
 if(typeof value!=="string"||value.length>max||required&&!value.trim())deny("invalid-argument",label+" is missing or too long.");
 return value.trim();
}
function validateMap(input,{publish=false}={}){
 if(!input||!Array.isArray(input.units)||input.units.length>60||publish&&!input.units.length)deny("invalid-argument","Include up to 60 curriculum units.");
 const title=text(input.title,180,"Curriculum title",true),source=text(input.source??"",1000,"Curriculum source",publish),codes=new Map(),unitIds=new Set();
 const pacingStartWeek=input.pacingStartWeek??1;
 if(!Number.isSafeInteger(pacingStartWeek)||pacingStartWeek<1||pacingStartWeek>60)deny("invalid-argument","First pacing week must be 1–60.");
 const units=input.units.map(unit=>{
  if(!unit||!Array.isArray(unit.competencies)||unit.competencies.length>40||publish&&!unit.competencies.length)deny("invalid-argument","Each published unit needs 1–40 competencies.");
  const unitId=id(unit.unitId),week=unit.week;
  if(unitIds.has(unitId)||!Number.isSafeInteger(week)||week<1||week>60)deny("invalid-argument","Unit identifiers must be unique and weeks must be 1–60.");
  const targetDate=unit.targetDate||null;
  if(targetDate&&!validDate(targetDate))deny("invalid-argument","Choose a valid unit target date.");
  unitIds.add(unitId);const unitCodes=new Set();
  return {unitId,week,...(targetDate?{targetDate}:{}),title:text(unit.title,180,"Unit title",true),contentStandard:text(unit.contentStandard??"",4000,"Content standard"),performanceStandard:text(unit.performanceStandard??"",4000,"Performance standard"),competencies:unit.competencies.map(c=>{
   const code=text(c?.code,100,"Competency code",true),key=code.toLowerCase();
   const description=text(c?.description,2000,"Competency description",true);
   if(unitCodes.has(key)||codes.has(key)&&codes.get(key)!==description)deny("invalid-argument","Repeated competency codes must use the same wording and occur only once per unit: "+code);
   unitCodes.add(key);codes.set(key,description);
   return {code,description};
  })};
 });
 const value={title,source,pacingStartWeek,units:units.sort((a,b)=>a.week-b.week)};
 if(Buffer.byteLength(JSON.stringify(value),"utf8")>300000)deny("invalid-argument","Curriculum map exceeds 300 KB.");
 return value;
}
function revision(value){if(!Number.isSafeInteger(value)||value<0)deny("invalid-argument","Current curriculum revision is required.");return value;}
function publicationNumber(value){if(!Number.isSafeInteger(value)||value<1)deny("invalid-argument","Choose a published curriculum version.");return value;}
function active(doc,schoolId){return doc.exists&&doc.data().schoolId===schoolId&&doc.data().status==="active";}
function mapReadiness(data,publication,mapId,schoolId){
 if(!data)return {state:"missing",publishedVersion:0};
 if(data.schoolId!==schoolId||data.mapId!==mapId||!Number.isSafeInteger(data.revision)||data.revision<1||!Number.isSafeInteger(data.publishedVersion)||data.publishedVersion<0||!Number.isSafeInteger(data.publishedFromRevision)||data.publishedFromRevision<0||data.publishedFromRevision>data.revision)return {state:"unavailable",publishedVersion:null};
 if(!data.publishedVersion)return {state:"draft_only",publishedVersion:0};
 if(!publication||publication.schoolId!==schoolId||publication.mapId!==mapId||publication.version!==data.publishedVersion)return {state:"unavailable",publishedVersion:null};
 return {state:data.publishedFromRevision===data.revision?"published":"unpublished_changes",publishedVersion:data.publishedVersion};
}
async function curriculumReadiness({db,ctx,prefix,input}){
 if(ctx.platformOverride)deny("permission-denied","Active school administrator membership required.");
 if(!Array.isArray(input.offeringIds)||!input.offeringIds.length||input.offeringIds.length>25)deny("invalid-argument","Select 1–25 eligible class contexts.");
 const ids=[...new Set(input.offeringIds.map(id))];
 return db.runTransaction(async tx=>{
  const [school,member]=await Promise.all([tx.get(db.doc("platform_schools/"+ctx.schoolId)),tx.get(db.doc(prefix+"memberships/"+ctx.uid))]);
  requireReviewRole(school.data(),member.data(),ctx.schoolId,"school_admin");
  const cache=new Map(),read=path=>{if(!cache.has(path))cache.set(path,tx.get(db.doc(prefix+path)));return cache.get(path);};
  const rows=await Promise.all(ids.map(async offeringId=>{
   const unavailable={offeringId,state:"unavailable",publishedVersion:null};
   const offering=await read("course_offerings/"+offeringId);
   if(!active(offering,ctx.schoolId))return unavailable;
   const row=offering.data();
   let scope,refs;
   try{scope={programId:id(row.programId),subjectId:id(row.subjectId),yearId:id(row.yearId),termId:id(row.termId)};
    refs=["sections/"+id(row.sectionId),"academic_programs/"+scope.programId,"subjects/"+scope.subjectId,"academic_years/"+scope.yearId,"terms/"+scope.termId];
   }catch{return unavailable;}
   const [section,program,subject,year,term]=await Promise.all(refs.map(read));
   if(![section,program,subject,year,term].every(d=>active(d,ctx.schoolId))||section.data().programId!==scope.programId||term.data().programId!==scope.programId||term.data().yearId!==scope.yearId)return unavailable;
   let mapId;try{scope.gradeLevel=text(section.data().gradeLevel,80,"Grade level",true);mapId=mapKey(scope);}catch{return unavailable;}
   const mapPath="curriculum_maps/"+mapId,map=await read(mapPath),data=map.data();
   if(data){try{if(mapKey(data.scope)!==mapId)return unavailable;}catch{return unavailable;}}
   const publication=data?.schoolId===ctx.schoolId&&Number.isSafeInteger(data.publishedVersion)&&data.publishedVersion>0?(await read(mapPath+"/versions/"+data.publishedVersion)).data():null;
   return {offeringId,mapId,...mapReadiness(data,publication,mapId,ctx.schoolId)};
  }));
  return {rows};
 });
}
async function handleCurriculum({db,request,FieldValue}){
 const input=request.data||{},action=input.action,mode=input.scope==="school"?"school":input.scope==="coordinator"?"coordinator":"teacher";
 const role=mode==="school"?"school_admin":"teacher",ctx=await getSchoolContext({db,request,schoolId:input.schoolId,roles:[role]}),prefix="schools/"+ctx.schoolId+"/";
 if(action==="get_curriculum_readiness"){
  if(mode!=="school")deny("permission-denied","School administrator access required.");
  return curriculumReadiness({db,ctx,prefix,input});
 }
 if(action==="curriculum_coordinator_options"){
  if(mode!=="coordinator")deny("permission-denied","Coordinator appointment required.");
  const scope={subjectId:id(input.subjectId),yearId:id(input.yearId),termId:id(input.termId)};
  return db.runTransaction(async tx=>{
   await authorizeCoordinator({tx,db,ctx,scope});
   const result=await tx.get(db.collection(prefix+"course_offerings").where("subjectId","==",scope.subjectId).limit(501));
   if(result.size>500)deny("resource-exhausted","Subject offerings exceed the current selection limit.");
   const candidates=result.docs.filter(d=>active(d,ctx.schoolId)&&d.data().yearId===scope.yearId&&d.data().termId===scope.termId),rows=[],seen=new Set();
   for(const doc of candidates){
    const row=doc.data(),section=await tx.get(db.doc(prefix+"sections/"+id(row.sectionId))),program=await tx.get(db.doc(prefix+"academic_programs/"+id(row.programId)));
    if(!active(section,ctx.schoolId)||!active(program,ctx.schoolId)||section.data().programId!==row.programId||!section.data().gradeLevel)continue;
    const gradeLevel=section.data().gradeLevel,key=JSON.stringify([row.programId,gradeLevel]);if(!input.includeSections&&seen.has(key))continue;seen.add(key);
    rows.push({offeringId:doc.id,programName:String(program.data().name||row.programId),gradeLevel,...(input.includeSections===true?{sectionName:String(section.data().name||row.sectionId)}:{})});
   }
   return {options:rows};
  });
 }
 const offeringId=id(input.offeringId);
 if(action==="compare_curriculum_pacing"&&mode==="teacher")deny("permission-denied","Academic supervision is required to compare sections.");
 if((action==="save_curriculum_map"&&mode==="teacher")||(action==="publish_curriculum_map"&&mode!=="school"))deny("permission-denied","This curriculum operation is not granted for your school role.");
 return db.runTransaction(async tx=>{
  const [school,member,offering]=await Promise.all([tx.get(db.doc("platform_schools/"+ctx.schoolId)),tx.get(db.doc(prefix+"memberships/"+ctx.uid)),tx.get(db.doc(prefix+"course_offerings/"+offeringId))]);
  requireReviewRole(school.data(),member.data(),ctx.schoolId,role);
  if(!active(offering,ctx.schoolId))deny("not-found","An active class offering is required.");
  const row=offering.data(),scope={programId:id(row.programId),subjectId:id(row.subjectId),yearId:id(row.yearId),termId:id(row.termId)};
  const [section,program,subject,year,term]=await Promise.all([tx.get(db.doc(prefix+"sections/"+id(row.sectionId))),tx.get(db.doc(prefix+"academic_programs/"+scope.programId)),tx.get(db.doc(prefix+"subjects/"+scope.subjectId)),tx.get(db.doc(prefix+"academic_years/"+scope.yearId)),tx.get(db.doc(prefix+"terms/"+scope.termId))]);
  if(![section,program,subject,year,term].every(d=>active(d,ctx.schoolId))||section.data().programId!==scope.programId||term.data().programId!==scope.programId||term.data().yearId!==scope.yearId)deny("failed-precondition","Class academic structure is incomplete or inactive.");
  scope.gradeLevel=text(section.data().gradeLevel,80,"Grade level",true);
  if(mode==="coordinator")await authorizeCoordinator({tx,db,ctx,scope});
  if(mode==="teacher"){
   const assignmentId=createHash("sha256").update(JSON.stringify([ctx.uid,offeringId])).digest("hex"),assignment=await tx.get(db.doc(prefix+"staff_assignments/"+assignmentId));
   const a=assignment.data();
   if(!active(assignment,ctx.schoolId)||a.teacherUid!==ctx.uid||a.offeringId!==offeringId||["subjectId","yearId","termId","sectionId"].some(k=>a[k]&&a[k]!==row[k]))deny("permission-denied","You are not assigned to this class.");
  }
  const mapId=mapKey(scope),ref=db.doc(prefix+"curriculum_maps/"+mapId),doc=await tx.get(ref),data=doc.data(),publishedVersion=data?.publishedVersion||0;
  if(data&&(data.schoolId!==ctx.schoolId||mapKey(data.scope)!==mapId))deny("failed-precondition","Curriculum scope is inconsistent.");
  const identity={mapId,scope,schoolId:ctx.schoolId,subjectName:String(subject.data().name||scope.subjectId),programName:String(program.data().name||scope.programId),yearName:String(year.data().name||scope.yearId),termName:String(term.data().name||scope.termId)};
  if(action==="get_curriculum_pacing"||action==="compare_curriculum_pacing"){
   if(!publishedVersion)return {mapId,publishedVersion:0,pacing:null};
   const [snapshot,profile]=await Promise.all([tx.get(ref.collection("versions").doc(String(publishedVersion))),tx.get(db.doc(prefix+"configuration/profile"))]),publication=snapshot.data();
   if(!publication||publication.schoolId!==ctx.schoolId||publication.mapId!==mapId||publication.version!==publishedVersion)deny("failed-precondition","Published curriculum version is missing.");
   const asOf=today(profile.data()?.timezone),period=term.data();
   const projected=q=>q.select("schoolId","offeringId","date","startTime","status","alignment","delivered","planned","followUpDate");
   if(action==="get_curriculum_pacing"){
    const records=await tx.get(projected(db.collection(prefix+"instructional_delivery").where("offeringId","==",offeringId)).limit(1001));
    if(records.size>1000)return {mapId,publishedVersion,pacing:null,limited:true};
    return {mapId,publishedVersion,pacing:pacingReport(publication,records.docs.map(d=>d.data()),{schoolId:ctx.schoolId,offeringId,period,today:asOf})};
   }
   // Compare only active sections sharing this exact official map. Never compare unrelated subjects or versions.
   const all=await tx.get(db.collection(prefix+"course_offerings").where("subjectId","==",scope.subjectId).limit(501));
   if(all.size>500)return {mapId,publishedVersion,comparison:null,limited:true};
   const candidates=all.docs.filter(d=>active(d,ctx.schoolId)&&["programId","yearId","termId"].every(k=>d.data()[k]===scope[k]));
   const sections=new Map(),classes=[];
   for(const candidate of candidates){
    const sectionId=id(candidate.data().sectionId);
    if(!sections.has(sectionId))sections.set(sectionId,await tx.get(db.doc(prefix+"sections/"+sectionId)));
    const sec=sections.get(sectionId);
    if(!active(sec,ctx.schoolId)||sec.data().programId!==scope.programId||String(sec.data().gradeLevel||"").trim()!==scope.gradeLevel)continue;
    classes.push({offeringId:candidate.id,sectionName:String(sec.data().name||sectionId).slice(0,180)});
   }
   if(classes.length>20)return {mapId,publishedVersion,comparison:null,limited:true};
   const ids=classes.map(c=>c.offeringId);
   const records=ids.length?await tx.get(projected(db.collection(prefix+"instructional_delivery").where("offeringId","in",ids)).limit(2001)):null;
   if(records?.size>2000)return {mapId,publishedVersion,comparison:null,limited:true};
   const byClass=new Map(ids.map(id=>[id,[]]));
   for(const doc of records?.docs||[]){const data=doc.data();byClass.get(data.offeringId)?.push(data);}
   return {mapId,publishedVersion,asOf,comparison:classes.map(c=>({...c,...pacingReport(publication,byClass.get(c.offeringId),{schoolId:ctx.schoolId,offeringId:c.offeringId,period,today:asOf,detail:false})})).sort((a,b)=>a.sectionName.localeCompare(b.sectionName))};
  }
  if(action==="get_curriculum_delivery_coverage"){
   if(!publishedVersion)return {mapId,publishedVersion:0,reported:null};
   const snapshot=await tx.get(ref.collection("versions").doc(String(publishedVersion))),publication=snapshot.data();
   if(!publication||publication.schoolId!==ctx.schoolId||publication.mapId!==mapId||publication.version!==publishedVersion)deny("failed-precondition","Published curriculum version is missing.");
   const records=await tx.get(db.collection(prefix+"instructional_delivery").where("offeringId","==",offeringId).select("schoolId","offeringId","status","alignment","delivered").limit(1001));
   if(records.size>1000)return {mapId,publishedVersion,reported:null,limited:true};
   return {mapId,publishedVersion,reported:deliveryCoverage(publication,records.docs.map(d=>d.data()),{schoolId:ctx.schoolId,offeringId})};
  }
  if(action==="get_curriculum_material_coverage"){
   if(!publishedVersion)return {schoolId:ctx.schoolId,offeringId,mapId,publishedVersion:0,materials:null};
   const snapshot=await tx.get(ref.collection("versions").doc(String(publishedVersion))),publication=snapshot.data();
   if(!publication||publication.schoolId!==ctx.schoolId||publication.mapId!==mapId||publication.version!==publishedVersion)deny("failed-precondition","Published curriculum version is missing.");
   // Only aggregate public material metadata, not post bodies, links, authors or student activity.
   const records=await tx.get(db.collection(prefix+"classroom_posts").where("offeringId","==",offeringId).select("schoolId","offeringId","kind","authorRole","status","curriculumUnit").limit(1001));
   if(records.size>1000)return {schoolId:ctx.schoolId,offeringId,mapId,publishedVersion,materials:null,limited:true};
   return {schoolId:ctx.schoolId,offeringId,mapId,publishedVersion,materials:materialCoverage(publication,records.docs.map(d=>d.data()),{schoolId:ctx.schoolId,offeringId})};
  }
  if(action==="get_curriculum_planning_coverage"){
   if(!publishedVersion)return {mapId,publishedVersion:0,planned:null};
   const snapshot=await tx.get(ref.collection("versions").doc(String(publishedVersion))),publication=snapshot.data();
   if(!publication||publication.schoolId!==ctx.schoolId||publication.mapId!==mapId||publication.version!==publishedVersion)deny("failed-precondition","Published curriculum version is missing.");
   // Project only the fields needed for the aggregate; never retrieve private drafts or submitted content.
   const query=db.collection(prefix+"planning_reviews").where("reviewScopeKey","==",scopeKey(scope)).select("schoolId","resourceId","revision","offeringId","ownerUid","status","curriculumAlignment").limit(501);
   const reviews=await tx.get(query);
   if(reviews.size>500)return {mapId,publishedVersion,planned:null,limited:true};
   const planned=planningCoverage(publication,reviews.docs.map(d=>d.data()),{schoolId:ctx.schoolId,offeringId:mode==="teacher"?offeringId:null,ownerUid:mode==="teacher"?ctx.uid:null});
   return {mapId,publishedVersion,planned,scope:mode==="teacher"?"own_class":"map"};
  }
  if(action==="get_curriculum_map"||action==="get_curriculum_version"){
   const version=action==="get_curriculum_version"?publicationNumber(input.version):publishedVersion;
   if(version>publishedVersion)deny("not-found","Published curriculum version is unavailable.");
   let published=null;
   if(version){
    const snap=await tx.get(ref.collection("versions").doc(String(version))),p=snap.data();
    if(!p||p.schoolId!==ctx.schoolId||p.mapId!==mapId||p.version!==version)deny("failed-precondition","Published curriculum version is missing.");
    published={version,content:p.content,publishedAt:p.publishedAt?.toMillis?.()||null};
   }
   return {...identity,publishedVersion,published,...(mode!=="teacher"?{draft:data?.draft||null,revision:data?.revision||0,publishedFromRevision:data?.publishedFromRevision||0,canPublish:mode==="school"}:{})};
  }
  const expected=revision(input.expectedRevision);
  if((data?.revision||0)!==expected)deny("failed-precondition","Curriculum draft changed. Refresh before continuing.");
  const now=FieldValue.serverTimestamp(),audit=db.collection(prefix+"planning_audit");
  if(action==="save_curriculum_map"){
   const draft=validateMap(input.content);
   if(data&&JSON.stringify(data.draft)===JSON.stringify(draft))return {mapId,revision:expected,publishedVersion,unchanged:true};
   tx.set(ref,{...identity,draft,revision:expected+1,publishedVersion,publishedFromRevision:data?.publishedFromRevision||0,updatedAt:now,updatedBy:ctx.uid});
   tx.create(audit.doc(),{schoolId:ctx.schoolId,mapId,revision:expected+1,actorUid:ctx.uid,action:"curriculum_draft_saved",createdAt:now});
   return {mapId,revision:expected+1,publishedVersion};
  }
  if(action==="publish_curriculum_map"){
   if(!data?.draft)deny("failed-precondition","Save a curriculum draft first.");
   if(data.publishedFromRevision===expected)return {mapId,revision:expected,publishedVersion,unchanged:true};
   const content=validateMap(data.draft,{publish:true}),version=publishedVersion+1;
   if(content.units.some(u=>u.targetDate&&!deadline(u,term.data(),content.pacingStartWeek)))deny("failed-precondition","Explicit target dates require configured academic-period dates and must fall within that period.");
   tx.create(ref.collection("versions").doc(String(version)),{...identity,version,sourceRevision:expected,content,publishedAt:now,publishedBy:ctx.uid});
   tx.update(ref,{publishedVersion:version,publishedFromRevision:expected,updatedAt:now});
   tx.create(audit.doc(),{schoolId:ctx.schoolId,mapId,revision:expected,version,actorUid:ctx.uid,action:"curriculum_published",createdAt:now});
   return {mapId,revision:expected,publishedVersion:version};
  }
  deny("invalid-argument","Unknown curriculum operation.");
 });
}
function planningCoverage(publication,reviews,{schoolId,offeringId=null,ownerUid=null}){
 const allowed=new Set((publication.content.units||[]).flatMap(u=>u.competencies.map(c=>JSON.stringify([u.unitId,c.code]))));
 const latest=new Map(),pending=new Set(),approved=new Set(),classes=new Set();let oldVersions=0;
 for(const row of reviews){
  if(row.schoolId!==schoolId||offeringId&&row.offeringId!==offeringId||ownerUid&&row.ownerUid!==ownerUid)continue;
  const key=JSON.stringify([row.resourceId,row.offeringId]),old=latest.get(key);
  if(!old||row.revision>old.revision)latest.set(key,row);
 }
 for(const row of latest.values()){
  const a=row.curriculumAlignment;
  if(!a)continue;
  if(a.mapId!==publication.mapId)continue;
  if(a.version!==publication.version){oldVersions++;continue;}
  if(!["submitted","endorsed","approved"].includes(row.status))continue;
  const bucket=row.status==="approved"?approved:pending;
  for(const item of a.selections||[]){const key=JSON.stringify([item.unitId,item.code]);if(allowed.has(key)){bucket.add(key);classes.add(row.offeringId);}}
 }
 return {totalOccurrences:allowed.size,approvedOccurrences:approved.size,pendingOccurrences:[...pending].filter(k=>!approved.has(k)).length,representedClasses:classes.size,olderVersionSubmissions:oldVersions};
}
function deliveryCoverage(publication,records,{schoolId,offeringId}){
 const allowed=new Set((publication.content.units||[]).flatMap(u=>u.competencies.map(c=>JSON.stringify([u.unitId,c.code])))),covered=new Set();let olderVersionMeetings=0,unmappedMeetings=0,conductedMeetings=0;
 for(const row of records){
  if(row.schoolId!==schoolId||row.offeringId!==offeringId||!["conducted","partial"].includes(row.status))continue;
  conductedMeetings++;
  if(!row.alignment||row.alignment.mapId!==publication.mapId){unmappedMeetings++;continue;}
  if(row.alignment.version!==publication.version){olderVersionMeetings++;continue;}
  for(const item of row.delivered||[]){const key=JSON.stringify([item.unitId,item.code]);if(allowed.has(key))covered.add(key);}
 }
 return {totalOccurrences:allowed.size,reportedOccurrences:covered.size,conductedMeetings,olderVersionMeetings,unmappedMeetings};
}
/** Count current-version official units with active teacher-published materials, never infer instruction. */
function materialCoverage(publication,records,{schoolId,offeringId}){
 const rows=(publication.content.units||[]).map(u=>({unitId:u.unitId,title:u.title,week:u.week,materialCount:0})),units=new Map(rows.map(u=>[u.unitId,u]));
 const totals={totalUnits:units.size,coveredUnits:0,activeMaterials:0,currentVersionMaterials:0,olderVersionMaterials:0,unlinkedMaterials:0,inconsistentMaterials:0};
 for(const row of records){
  if(row.schoolId!==schoolId||row.offeringId!==offeringId||row.kind!=="material"||row.authorRole!=="teacher"||row.status!=="active")continue;
  totals.activeMaterials++;
  const link=row.curriculumUnit;
  if(link==null){totals.unlinkedMaterials++;continue;}
  if(link.mapId!==publication.mapId||!Number.isSafeInteger(link.version)||link.version<1||link.version>publication.version||typeof link.unitId!=="string"||!link.unitId){totals.inconsistentMaterials++;continue;}
  if(link.version<publication.version){totals.olderVersionMaterials++;continue;}
  if(!units.has(link.unitId)){totals.inconsistentMaterials++;continue;}
  totals.currentVersionMaterials++;units.get(link.unitId).materialCount++;
 }
 totals.coveredUnits=rows.filter(u=>u.materialCount>0).length;return {...totals,units:rows};
}
module.exports={mapReadiness,ACTIONS,handleCurriculum,mapKey,validateMap,planningCoverage,deliveryCoverage,materialCoverage};
