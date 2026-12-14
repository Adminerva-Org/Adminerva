/** Read-only scheduling review: resolved aliases must be supplied by authorized staff.
 * Does not infer AM/PM, course offerings, teacher appointments, or school authority.
 */
const id=v=>typeof v==="string"&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(v);
const days=new Set(["mon","tue","wed","thu","fri","sat"]);
const minute=t=>typeof t==="string"&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(t)?Number(t.slice(0,2))*60+Number(t.slice(3)):null;
const norm=v=>typeof v==="string"?v.trim().replace(/\s+/g," ").toLowerCase():"";
const overlap=(a,b)=>a.day===b.day&&minute(a.startTime)<minute(b.endTime)&&minute(b.startTime)<minute(a.endTime);
function meeting(v){
 return v&&days.has(v.day)&&minute(v.startTime)!==null&&minute(v.endTime)!==null&&minute(v.startTime)<minute(v.endTime)&&typeof v.room==="string"&&v.room.length<=120;
}
function conflict(a,b){
 if(!overlap(a,b))return [];
 return [a.sectionId===b.sectionId?"section":null,a.teacherUids.some(x=>b.teacherUids.includes(x))?"teacher":null,norm(a.room)&&norm(a.room)===norm(b.room)?"room":null].filter(Boolean);
}
export function reviewScheduleCandidates({schoolId,yearId,termId,offerings,existing,rows}={}){
 if(![schoolId,yearId,termId].every(id)||!Array.isArray(offerings)||!Array.isArray(existing)||!Array.isArray(rows)||rows.length>1500||offerings.length>1000||existing.length>1000)
  throw Error("Invalid bounded school scheduling review.");
 const byOffering=new Map(),current=new Map(),valid=[],results=[];
 for(const o of offerings){
  if(!o||o.schoolId!==schoolId||o.yearId!==yearId||o.termId!==termId||o.status!=="active"||![o.offeringId,o.sectionId,o.subjectId].every(id)||!Array.isArray(o.teacherUids)||!o.teacherUids.every(id)||byOffering.has(o.offeringId))
   throw Error("Offering scope or assignment snapshot requires review.");
  byOffering.set(o.offeringId,o);
 }
 for(const s of existing){
  const o=byOffering.get(s?.offeringId);
  if(!o||s.schoolId!==schoolId||s.yearId!==yearId||s.termId!==termId||s.sectionId!==o.sectionId||s.subjectId!==o.subjectId||!Number.isSafeInteger(s.revision)||s.revision<1||!Array.isArray(s.meetings)||s.meetings.length>18||!s.meetings.every(meeting)||current.has(s.offeringId))
   throw Error("Current official schedule snapshot requires review.");
  current.set(s.offeringId,s);
 }
 for(let i=0;i<rows.length;i++){
  const r=rows[i],o=byOffering.get(r?.offeringId),result={rowIndex:i+1,state:"review_required",issues:[],applyAuthorized:false};
  if(!r||r.kind!=="instruction"){result.issues.push("noninstruction_or_unclassified");results.push(result);continue;}
  if(!o||r.aliasReviewed!==true||r.timeReviewed!==true||!id(r.teacherUid)||!o.teacherUids.includes(r.teacherUid)||r.sectionId!==o.sectionId||r.subjectId!==o.subjectId){result.issues.push("unverified_mapping");results.push(result);continue;}
  if(!meeting(r)){result.issues.push("invalid_time_or_room");results.push(result);continue;}
  const candidate={...r,teacherUids:o.teacherUids,result,expectedRevision:current.get(o.offeringId)?.revision??0};valid.push(candidate);
  results.push(result);
 }
 for(let i=0;i<valid.length;i++){
  const a=valid[i];
  for(let j=i+1;j<valid.length;j++){
   const b=valid[j];for(const reason of conflict(a,b)){a.result.issues.push("candidate_"+reason+"_conflict");b.result.issues.push("candidate_"+reason+"_conflict");}
  }
  for(const [offeringId,s] of current){
   const o=byOffering.get(offeringId);
   for(const m of s.meetings){
    const b={...m,sectionId:o.sectionId,teacherUids:o.teacherUids};
    if(offeringId===a.offeringId&&m.day===a.day&&m.startTime===a.startTime&&m.endTime===a.endTime&&norm(m.room)===norm(a.room))continue;
    for(const reason of conflict(a,b))a.result.issues.push("current_"+reason+"_conflict");
   }
  }
  const schedule=current.get(a.offeringId);
  const same=schedule?.meetings.some(m=>m.day===a.day&&m.startTime===a.startTime&&m.endTime===a.endTime&&norm(m.room)===norm(a.room));
  a.result.expectedRevision=a.expectedRevision;
  a.result.state=a.result.issues.length?"review_required":same?"already_present":"candidate_needs_official_review";
 }
 // Later candidate comparisons can mark earlier candidates; never report ready with issues.
 for(const r of results){r.issues=[...new Set(r.issues)];if(r.issues.length)r.state="review_required";}
 return {schoolId,yearId,termId,rows:results,productionWrites:false,applyAuthorized:false};
}

// Compare two independently reviewed source extracts for the same selected class and teacher.
// This is a literal meeting comparison, not evidence of complete timetables or approved schedules.
export function compareScheduleSourceSides(classRows,teacherRows){
 const index=rows=>{
  if(!Array.isArray(rows)||rows.length<1||rows.length>18||!rows.every(meeting))
   throw Error("Both source extracts must contain 1–18 valid meeting rows.");
  const map=new Map();
  for(const row of rows){
   const key=JSON.stringify([row.day,row.startTime,row.endTime,norm(row.room)]);
   const entry=map.get(key)||{day:row.day,startTime:row.startTime,endTime:row.endTime,room:row.room,classCount:0};
   entry.classCount++;map.set(key,entry);
  }
  return map;
 };
 const a=index(classRows),b=index(teacherRows),rows=[];
 for(const key of new Set([...a.keys(),...b.keys()])){
  const left=a.get(key),right=b.get(key),classCount=left?.classCount||0,teacherCount=right?.classCount||0;
  const {day,startTime,endTime,room}=left||right;
  const state=classCount>1||teacherCount>1?"duplicate_source":classCount&&teacherCount?"both_sources":classCount?"class_only":"teacher_only";
  rows.push({day,startTime,endTime,room,classCount,teacherCount,state});
 }
 const counts=Object.fromEntries(["both_sources","class_only","teacher_only","duplicate_source"].map(state=>[state,rows.filter(row=>row.state===state).length]));
 return {rows,counts,applyAuthorized:false};
}
