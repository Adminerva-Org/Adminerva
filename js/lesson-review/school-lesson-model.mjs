/** The canonical lesson envelope matches the existing approved migration planner. */
export function canonicalLessonKey(plan){
 const fields=["school_year","grade_level","subject_title","academic_term","course_week"].map(key=>String(plan?.[key]||"").trim());
 if(fields.some(value=>!value||value.length>180))throw Error("Complete the school year, grade, subject, term and week (maximum 180 characters each).");
 return JSON.stringify(fields);
}
export function schoolLessonEnvelope(snapshot,schoolId){
 if(!schoolId||snapshot.school_id&&snapshot.school_id!==schoolId)throw Error("The lesson belongs to a different school. Open its original school workspace.");
 if(!Array.isArray(snapshot.sessions)||!snapshot.sessions.length||!snapshot.weekly_overview)throw Error("Prepare a lesson before saving.");
 const {ownerUid,timestamp,version,id,is_archived,archived_at,purge_at,recovery_provenance,source_legacy_plan,...plan}=snapshot;
 return {schema:"adminerva-school-lesson-v1",plan:{...plan,school_id:schoolId}};
}
export function decodeSchoolLesson(resource,schoolId){
 const plan=resource?.content?.schema==="adminerva-school-lesson-v1"?resource.content.plan:null;
 if(!plan||!Array.isArray(plan.sessions)||!plan.sessions.length||plan.school_id&&plan.school_id!==schoolId||
    resource.kind!=="lesson"||!resource.canEdit||!resource.clientKey)
  throw Error("This school lesson is not editable in the current teacher workspace.");
 return {...plan,school_id:schoolId,id:resource.resourceId,ownerUid:resource.ownerUid,version:resource.revision,
   canonicalLesson:{schoolId,clientKey:resource.clientKey,resourceId:resource.resourceId}};
}
export function chooseLessonStore({context,legacyRole,requested,loaded,draftSchoolId}){
 if(loaded?.schoolId||requested||context?.compatibilityMode==="v4_only"||!legacyRole){
  if(!context||context.platformOverride&&!context.roles?.includes("teacher")||!context.roles?.includes("teacher"))
   throw Error("Select a verified school teaching membership before saving or opening school lessons.");
  if((loaded?.schoolId&&loaded.schoolId!==context.schoolId)||(draftSchoolId&&draftSchoolId!==context.schoolId))
   throw Error("This draft belongs to another school. Return to its original school before continuing.");
  return "school";
 }
 return "legacy";
}
