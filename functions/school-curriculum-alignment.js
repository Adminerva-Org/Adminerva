"use strict";
/** Explicit planned competency alignment. It never attests delivery or student mastery. */
const {createHash}=require("node:crypto");
const {TenantAccessError}=require("./tenant-access.js");
const deny=(code,message)=>{throw new TenantAccessError(code,message);};
function id(value){if(typeof value!=="string"||!/^[-A-Za-z0-9_]{1,330}$/.test(value))deny("invalid-argument","Select a verified academic record.");return value;}
function mapKey(scope){
 const grade=scope.gradeLevel;
 if(typeof grade!=="string"||!grade.trim()||grade.length>80)deny("invalid-argument","Grade level is missing or too long.");
 return createHash("sha256").update(JSON.stringify([id(scope.programId),grade.trim(),id(scope.subjectId),id(scope.yearId),id(scope.termId)])).digest("hex");
}
function canonicalSelection(alignment,publication){
 if(!alignment||!Number.isSafeInteger(alignment.version)||alignment.version<1||!Array.isArray(alignment.selections)||!alignment.selections.length||alignment.selections.length>80)
  deny("invalid-argument","Select 1–80 published competency occurrences.");
 if(!publication||publication.mapId!==alignment.mapId||publication.version!==alignment.version)deny("failed-precondition","The selected published curriculum version is unavailable.");
 const units=new Map((publication.content?.units||[]).map(u=>[u.unitId,u])),seen=new Set(),selections=[];
 for(const entry of alignment.selections){
  const unitId=id(entry?.unitId),code=entry?.code;
  if(typeof code!=="string"||!code.trim()||code.length>100)deny("invalid-argument","Select a valid competency code.");
  const unit=units.get(unitId),competency=unit?.competencies?.find(c=>c.code===code),key=JSON.stringify([unitId,code]);
  if(!competency||seen.has(key))deny("invalid-argument","Selected competency is missing from the published unit or duplicated.");
  seen.add(key);selections.push({unitId,code:competency.code,description:competency.description,week:unit.week,unitTitle:unit.title});
 }
 return {mapId:publication.mapId,version:publication.version,source:publication.content.source,title:publication.content.title,selections};
}
function active(doc,schoolId){return doc.exists&&doc.data().schoolId===schoolId&&doc.data().status==="active";}
async function verifyLessonAlignment({db,tx,ctx,content}){
 const plan=content?.schema==="adminerva-school-lesson-v1"?content.plan:null,alignment=plan?.curriculum_alignment;
 if(alignment==null)return null;
 const prefix="schools/"+ctx.schoolId+"/",offeringId=id(plan.offering_id);
 if(plan.school_id!==ctx.schoolId||plan.class_context?.schoolId!==ctx.schoolId||plan.class_context?.offeringId!==offeringId)deny("failed-precondition","Attach the lesson to its assigned class before linking curriculum.");
 const assignmentId=createHash("sha256").update(JSON.stringify([ctx.uid,offeringId])).digest("hex");
 const [offering,assignment]=await Promise.all([tx.get(db.doc(prefix+"course_offerings/"+offeringId)),tx.get(db.doc(prefix+"staff_assignments/"+assignmentId))]);
 const row=offering.data(),a=assignment.data();
 if(!active(offering,ctx.schoolId)||!active(assignment,ctx.schoolId)||a.teacherUid!==ctx.uid||a.offeringId!==offeringId||["subjectId","yearId","termId","sectionId"].some(k=>plan.class_context[k]!==row[k]||a[k]&&a[k]!==row[k]))
  deny("permission-denied","The lesson must reference your current assigned class.");
 const section=await tx.get(db.doc(prefix+"sections/"+id(row.sectionId)));
 if(!active(section,ctx.schoolId)||section.data().programId!==row.programId)deny("failed-precondition","The class curriculum context is unavailable.");
 const scope={programId:row.programId,gradeLevel:section.data().gradeLevel,subjectId:row.subjectId,yearId:row.yearId,termId:row.termId},mapId=mapKey(scope);
 if(alignment.mapId!==mapId||!Number.isSafeInteger(alignment.version)||alignment.version<1)deny("failed-precondition","Select the published curriculum for this class.");
 const ref=db.doc(prefix+"curriculum_maps/"+mapId),[head,version]=await Promise.all([tx.get(ref),tx.get(ref.collection("versions").doc(String(alignment.version)))]);
 const h=head.data(),v=version.data();
 if(!h||h.schoolId!==ctx.schoolId||!v||v.schoolId!==ctx.schoolId||h.publishedVersion<alignment.version||mapKey(v.scope)!==mapId)deny("failed-precondition","The selected curriculum publication is unavailable.");
 return {...canonicalSelection(alignment,v),schoolId:ctx.schoolId,offeringId};
}
module.exports={mapKey,canonicalSelection,verifyLessonAlignment};
