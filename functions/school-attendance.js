"use strict";
/**
 * School-authoritative daily advisory / homeroom attendance.
 * This is not derived from Classroom activity and does not change grades.
 */
const {FieldValue}=require("firebase-admin/firestore");
const {createHash}=require("node:crypto");
const {getSchoolContext,TenantAccessError}=require("./tenant-access.js");
const {checkId,rowKey,resolveAdvisoryRoster}=require("./school-academics.js");

const STATUSES=new Set(["unmarked","present","late","absent","excused"]);
function deny(code,message){throw new TenantAccessError(code,message)}
function attendanceDate(value){
 const text=String(value||"").trim();
 if(!/^\d{4}-\d{2}-\d{2}$/.test(text))deny("invalid-argument","Attendance date must use YYYY-MM-DD.");
 const parsed=new Date(text+"T00:00:00Z");
 if(Number.isNaN(parsed.getTime())||parsed.toISOString().slice(0,10)!==text)
  deny("invalid-argument","Attendance date is invalid.");
 return text;
}
const DAY_TYPES=new Set(["instruction","holiday","suspension"]);
function attendanceMonth(value){
 const month=String(value||"");
 if(!/^\d{4}-\d{2}$/.test(month))deny("invalid-argument","Choose a valid attendance month.");
 const first=attendanceDate(month+"-01"),cursor=new Date(first+"T00:00:00Z"),dates=[];
 while(cursor.toISOString().slice(0,7)===month){dates.push(cursor.toISOString().slice(0,10));cursor.setUTCDate(cursor.getUTCDate()+1);}
 return dates;
}
function reportDates(start,end,today){
 start=attendanceDate(start);end=attendanceDate(end);
 if(start>end)deny("failed-precondition","Attendance reporting dates are reversed.");
 const cursor=new Date(start+"T00:00:00Z"),last=new Date(end+"T00:00:00Z");
 if((last-cursor)/86400000>=366)deny("failed-precondition","Attendance reports support up to 366 calendar days.");
 const dates=[];
 while(cursor<=last){const date=cursor.toISOString().slice(0,10);if(date<=today)dates.push(date);cursor.setUTCDate(cursor.getUTCDate()+1);}
 return dates;
}
function reportPeriod(row,year){
 if(!row?.startDate||!row?.endDate)return false;
 try{reportDates(row.startDate,row.endDate,row.endDate);}catch{return false;}
 return (!year.startDate||row.startDate>=year.startDate)&&(!year.endDate||row.endDate<=year.endDate);
}
function summarizeAttendanceReport({dates,days,calendar,students,personId=null}){
 const roster=new Map(),counts={instructionDays:0,nonInstructionDays:0,unrecordedDates:0,conflictDates:0,incompleteDays:0};
 const add=student=>{
  if(!roster.has(student.personId))roster.set(student.personId,{personId:student.personId,name:student.name,studentNumber:student.studentNumber||"",present:0,absent:0,late:0,excused:0,unmarked:0});
  return roster.get(student.personId);
 };
 for(const student of students)add(student);
 const history=[],byDate=new Map(days.map(day=>[day.date,day]));
 for(const date of dates){
  const day=byDate.get(date),closed=calendar[date],conflict=Boolean(closed&&day?.dayType==="instruction");
  if(day)for(const student of day.students)add(student);
  if(conflict)counts.conflictDates++;
  else if(closed||day&&day.dayType!=="instruction")counts.nonInstructionDays++;
  else if(!day)counts.unrecordedDates++;
  else{
   counts.instructionDays++;
   if(day.students.some(student=>student.status==="unmarked"))counts.incompleteDays++;
   for(const student of day.students){const row=add(student);row[STATUSES.has(student.status)?student.status:"unmarked"]++;}
  }
  if(personId&&day?.dayType==="instruction"&&!closed){
   const student=day.students.find(row=>row.personId===personId);
   if(student)history.push({date,status:student.status,note:student.note||"",revision:day.revision});
  }
 }
 if(personId&&!roster.has(personId))deny("permission-denied","This student is not in this section's verified roster or saved reporting records.");
 if(roster.size>1000)deny("resource-exhausted","Attendance report exceeds the current student history limit.");
 return {coverage:counts,students:personId?[roster.get(personId)]:[...roster.values()].sort((a,b)=>a.name.localeCompare(b.name)),history};
}
function checkedWeekdays(value){
 if(!Array.isArray(value)||value.length<1||value.length>7||value.some(day=>!Number.isInteger(day)||day<0||day>6)||new Set(value).size!==value.length)
  deny("invalid-argument","Select one or more distinct instructional weekdays.");
 return [...value].sort((a,b)=>a-b);
}
function weeklySchedule(snapshot,schoolId){
 if(!snapshot.exists)return {revision:0,versions:[]};
 const row=snapshot.data();
 if(row.schoolId!==schoolId||!Number.isInteger(row.revision)||row.revision<1||!Array.isArray(row.versions)||!row.versions.length||row.versions.length>60)
  deny("failed-precondition","School attendance week configuration requires review.");
 let last="";
 const versions=row.versions.map(version=>{
  const effectiveFrom=attendanceDate(version.effectiveFrom);
  if(effectiveFrom<=last)deny("failed-precondition","Attendance schedule dates must be strictly ordered.");
  last=effectiveFrom;return {effectiveFrom,weekdays:checkedWeekdays(version.weekdays)};
 });
 return {revision:row.revision,versions};
}
function updateWeeklySchedule(schedule,effectiveFrom,weekdays,today){
 effectiveFrom=attendanceDate(effectiveFrom);
 if(effectiveFrom<today)deny("failed-precondition","Recurring schedule changes cannot rewrite past calendar dates.");
 const versions=[...schedule.versions.filter(row=>row.effectiveFrom!==effectiveFrom),{effectiveFrom,weekdays:checkedWeekdays(weekdays)}].sort((a,b)=>a.effectiveFrom.localeCompare(b.effectiveFrom));
 if(versions.length>60)deny("resource-exhausted","School attendance schedule history requires review.");
 return {revision:schedule.revision+1,versions};
}
function dayExpectation(date,schedule,calendar={type:"instruction"}){
 if(calendar.type!=="instruction")return "closed";
 if(calendar.specialInstruction)return "expected";
 const version=[...schedule.versions].reverse().find(row=>row.effectiveFrom<=date);
 return !version?"unknown":version.weekdays.includes(new Date(date+"T00:00:00Z").getUTCDay())?"expected":"not_expected";
}
function expectedCoverage(dates,days,expectations){
 const byDate=new Map(days.map(day=>[day.date,day])),result={expected:0,recorded:0,missing:0,incomplete:0,notExpected:0,unknown:0,recordedOutsideSchedule:0,closures:0,conflicts:0};
 for(const date of dates){
  const day=byDate.get(date),expected=expectations[date]||"unknown",instruction=day?.dayType==="instruction";
  if(expected==="closed"&&instruction){result.conflicts++;continue;}
  if(expected==="closed"||day&&!instruction){result.closures++;continue;}
  if(expected==="unknown"){result.unknown++;continue;}
  if(expected==="not_expected"){result.notExpected++;if(instruction)result.recordedOutsideSchedule++;continue;}
  result.expected++;
  if(!day)result.missing++;
  else{result.recorded++;if(day.students.some(student=>student.status==="unmarked"))result.incomplete++;}
 }
 return result;
}
function storedDayType(data){
 const type=data?.dayType??"instruction";
 if(!DAY_TYPES.has(type))deny("failed-precondition","Saved attendance day type requires institutional review.");
 return type;
}
function calendarRecord(snapshot,schoolId,date){
 if(!snapshot.exists)return {type:"instruction",revision:0};
 const row=snapshot.data();
 if(row.schoolId!==schoolId||row.date!==date||!DAY_TYPES.has(row.type)||!Number.isInteger(row.revision)||row.revision<1)deny("failed-precondition","School calendar record requires institutional review.");
 if(row.specialInstruction===true&&row.type!=="instruction")deny("failed-precondition","School calendar special-day configuration requires review.");
 return {type:row.type,revision:row.revision,...(row.specialInstruction===true?{specialInstruction:true}:{})};
}
function assertCalendarDeclaration(type,docs,schoolId,date){
 if(!DAY_TYPES.has(type))deny("invalid-argument","Choose a supported school calendar day type.");
 if(type==="instruction")return;
 for(const doc of docs){
  const row=doc.data();
  if(row.schoolId!==schoolId||row.date!==date||doc.id!==dayId(row.yearId,row.sectionId,date))deny("failed-precondition","Attendance record scope requires institutional review.");
  if(row.status!=="active")continue;
  if(storedDayType(row)==="instruction")deny("failed-precondition","Saved instructional attendance exists. Review it before declaring a school-wide closure.");
 }
}
function schoolToday(timeZone,now=new Date()){
 let parts;
 try{parts=new Intl.DateTimeFormat("en-CA",{timeZone:timeZone||"Asia/Manila",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(now);}
 catch{deny("failed-precondition","School timezone needs review before attendance can be recorded.");}
 const values=Object.fromEntries(parts.map(part=>[part.type,part.value]));
 return values.year+"-"+values.month+"-"+values.day;
}
function assertDayTypeChange(prior,type,entries,explicit,date,today){
 if(!DAY_TYPES.has(type))deny("invalid-argument","Choose a supported attendance day type.");
 if(prior&&storedDayType(prior)!=="instruction"&&!explicit)deny("failed-precondition","Reload using the monthly register before changing a non-instruction day.");
 if(type==="instruction"&&date>today)deny("failed-precondition","Future instructional attendance cannot be recorded.");
 if(type!=="instruction"){
  if(prior&&storedDayType(prior)==="instruction"&&Object.values(prior.entries||{}).some(row=>row.status!=="unmarked"||row.note))
   deny("failed-precondition","Saved student attendance cannot be replaced with a holiday or suspension. Contact School Administration.");
  if(Object.values(entries).some(row=>row.status!=="unmarked"||row.note))
   deny("invalid-argument","Non-instruction days cannot include individual attendance marks or notes.");
 }
}
function short(value,max=300){return String(value??"").trim().slice(0,max)}
function dayId(yearId,sectionId,date){
 return createHash("sha256").update(JSON.stringify([yearId,sectionId,date])).digest("hex");
}
// Classification is additional evidence, not another attendance status.
// Legacy absent/late entries are unknown; notes are never parsed to infer excusal.
function attendanceExcusal(entry){
 if(!["absent","late"].includes(entry?.status))return null;
 return ["excused","unexcused"].includes(entry.excusal)?entry.excusal:null;
}
function mergeAttendanceExcusal(entry,prior){
 if(!["absent","late"].includes(entry.status))return entry;
 if(Object.hasOwn(entry,"excusal"))return entry;
 const previous=prior?.status===entry.status?attendanceExcusal(prior):null;
 return previous?{...entry,excusal:previous}:entry;
}
function cleanEntries(raw,allowed){
 if(!Array.isArray(raw)||raw.length>220)deny("invalid-argument","Attendance entries exceed the supported section size.");
 const seen=new Set(),out=Object.create(null);
 for(const item of raw){
  const personId=checkId(String(item?.personId||""),"Student person ID",128);
  if(seen.has(personId))deny("invalid-argument","A student appears more than once in this attendance save.");
  seen.add(personId);
  if(!allowed.has(personId))deny("permission-denied","Attendance includes a student outside this official advisory roster.");
  const status=String(item?.status||"unmarked").trim().toLowerCase();
  if(!STATUSES.has(status))deny("invalid-argument","Choose a supported attendance status.");
  const note=short(item?.note,240);
  const excusal=item?.excusal;
  if(excusal!==undefined&&excusal!==null&&(!["absent","late"].includes(status)||!["excused","unexcused"].includes(excusal)))deny("invalid-argument","Excusal classification requires an absent or late mark.");
  out[personId]={status,note,...(["absent","late"].includes(status)&&Object.hasOwn(item,"excusal")?{excusal:excusal??null}:{})};
 }
 return out;
}
function savedRosterChanged(stored,students){
 const ids=new Set(students.map(row=>row.personId)),saved=Object.keys(stored);
 return saved.length!==ids.size||saved.some(id=>!ids.has(id));
}
function savedAttendanceRows(data,currentStudents,peopleById=new Map()){
 const stored=data.entries||{},snapshot=data.rosterSnapshot||{},current=new Map(currentStudents.map(row=>[row.personId,row]));
 return Object.keys(stored).map(personId=>{
  const identity=Object.hasOwn(snapshot,personId)?snapshot[personId]:current.get(personId)||peopleById.get(personId)||{};
  return {personId,name:short(identity.name,140)||"Student (historical identity unavailable)",studentNumber:short(identity.studentNumber,80),
   status:STATUSES.has(stored[personId]?.status)?stored[personId].status:"unmarked",note:short(stored[personId]?.note,240),excusal:attendanceExcusal(stored[personId])};
 }).sort((a,b)=>a.name.localeCompare(b.name,undefined,{sensitivity:"base"}));
}
function prepareHistoricalCorrection(prior,changes,reason){
 if(!prior||storedDayType(prior)!=="instruction"||!prior.entries||typeof prior.entries!=="object"||Array.isArray(prior.entries)||!Object.keys(prior.entries).length||Object.keys(prior.entries).length>220)
  deny("failed-precondition","Only a valid saved instructional attendance record can be corrected.");
 if(typeof reason!=="string"||!reason.trim()||reason.trim().length>300)deny("invalid-argument","Enter a correction reason (1–300 characters).");
 const allowed=new Set(Object.keys(prior.entries));
 if(!Array.isArray(changes)||!changes.length)deny("invalid-argument","Select at least one student correction.");
 const patch=cleanEntries(changes,allowed),entries=Object.assign(Object.create(null),prior.entries),changed=[];
 for(const [id,patchRow] of Object.entries(patch)){
  const old=prior.entries[id],row=mergeAttendanceExcusal(patchRow,old);
  if(row.status===old?.status&&row.note===(old?.note||"")&&attendanceExcusal(row)===attendanceExcusal(old))continue;
  entries[id]=row;changed.push(id);
 }
 if(!changed.length)deny("invalid-argument","No attendance changes were supplied.");
 return {entries,changed,reason:reason.trim()};
}
function assertRosterForSave(allowed,latestIds,entries,prior){
 if(!latestIds.size||latestIds.size!==allowed.size||[...allowed].some(id=>!latestIds.has(id))||Object.keys(entries).length!==latestIds.size)
  deny("failed-precondition","The official roster changed or attendance is incomplete. Reload the day before saving.");
 if(prior?.entries&&(Object.keys(prior.entries).length!==latestIds.size||Object.keys(prior.entries).some(id=>!latestIds.has(id))))
  deny("failed-precondition","This saved day includes students no longer on the current roster. Historical attendance is preserved; roster reconciliation is required before editing.");
}
function usableOfficerDraft(row,students){
 return Boolean(row&&Number.isInteger(row.revision)&&row.revision>0&&row.marks&&typeof row.marks==="object"&&!Array.isArray(row.marks)&&!savedRosterChanged(row.marks,students)&&Object.values(row.marks).every(mark=>["present","absent","late","excused"].includes(mark)));
}
function officerMarks(raw,students){
 const entries=cleanEntries(raw,new Set(students.map(row=>row.personId)));
 if(Object.keys(entries).length!==students.length||!students.length||Object.values(entries).some(row=>row.note||row.status==="unmarked"||Object.hasOwn(row,"excusal")))deny("invalid-argument","Submit exactly the current roster with explicit marks and no notes.");
 return Object.fromEntries(Object.entries(entries).map(([id,row])=>[id,row.status]));
}
function createSchoolAttendanceService({db}){
 return async request=>{
  const input=request.data||{},studentAction=["officer_access","officer_today","officer_submit"].includes(input.action),ctx=await getSchoolContext({
   db,request,schoolId:input.schoolId,roles:studentAction?["student"]:["teacher","school_admin"],allowDraftAdmin:!studentAction
  });
  const prefix="schools/"+ctx.schoolId+"/",teacher=ctx.roles.includes("teacher"),admin=ctx.roles.includes("school_admin"),
   action=String(input.action||""),monthDates=action==="section_month"?attendanceMonth(input.month):null,reportAction=["section_report_periods","section_report"].includes(action),officerAction=["officer_access","officer_today","officer_submit","officer_list","officer_set","officer_review"].includes(action),date=reportAction||officerAction?null:monthDates?monthDates[0]:attendanceDate(input.date);

  const calendarRef=d=>db.doc(prefix+"attendance_calendar/"+d);
  const scheduleRef=db.doc(prefix+"configuration/attendance_weekly_schedule");
  if(officerAction){
   if(ctx.platformOverride)deny("permission-denied","Delegation requires an actual school account.");
   const grants=db.collection(prefix+"advisory_officer_grants"),member=uid=>db.doc(prefix+"memberships/"+uid),person=id=>db.doc(prefix+"people/"+id);
   const grantKey=(y,s,p)=>dayId(y,s,p),scopeKey=(y,s)=>dayId(y,s,"officer-scope"),draftRef=(y,s,d)=>db.doc(prefix+"attendance_drafts/"+dayId(y,s,d)),officialRef=(y,s,d)=>db.doc(prefix+"attendance_days/"+dayId(y,s,d));
   const activeMember=(doc,role)=>doc.exists&&doc.data().schoolId===ctx.schoolId&&doc.data().status==="active"&&Array.isArray(doc.data().roles)&&doc.data().roles.includes(role);
   const activePerson=(doc,uid)=>doc.exists&&doc.data().schoolId===ctx.schoolId&&doc.data().kind==="student"&&doc.data().status==="active"&&doc.data().authUid===uid;
   const validGrant=(row,y,s)=>row.schoolId===ctx.schoolId&&row.yearId===y&&row.sectionId===s&&row.scopeId===scopeKey(y,s)&&row.permission==="attendance_draft"&&row.status==="active";
   async function verifiedScope(tx,y,s,uid){
    const [school,year,section,adviser,teacherMember,profile]=await Promise.all([tx.get(db.doc("platform_schools/"+ctx.schoolId)),tx.get(db.doc(prefix+"academic_years/"+y)),tx.get(db.doc(prefix+"sections/"+s)),tx.get(db.doc(prefix+"section_advisers/"+rowKey(y,s,uid))),tx.get(member(uid)),tx.get(db.doc(prefix+"configuration/profile"))]);
    const sc=school.data(),yr=year.data(),sec=section.data(),ad=adviser.data(),today=schoolToday(profile.data()?.timezone);
    if(!sc||!["active","pilot"].includes(sc.state)||(ctx.enrollmentMode==="canonical")!==(sc.compatibilityMode==="v4_only"&&(sc.provisioningMode||"standard")==="standard")||!yr||yr.schoolId!==ctx.schoolId||yr.status!=="active"||!yr.startDate||!yr.endDate||today<yr.startDate||today>yr.endDate||!sec||sec.schoolId!==ctx.schoolId||sec.status!=="active"||!ad||ad.schoolId!==ctx.schoolId||ad.yearId!==y||ad.sectionId!==s||ad.teacherUid!==uid||ad.status!=="active"||!activeMember(teacherMember,"teacher"))deny("permission-denied","An active current-year advisory appointment is required.");
    const students=await resolveAdvisoryRoster({db,schoolId:ctx.schoolId,sectionId:s,yearId:y,enrollmentMode:ctx.enrollmentMode,tx});
    return {today,students,startDate:yr.startDate,endDate:yr.endDate,sectionName:String(sec.name||s)};
   }
   if(studentAction)return db.runTransaction(async tx=>{
    const [m,found]=await Promise.all([tx.get(member(ctx.uid)),tx.get(grants.where("studentUid","==",ctx.uid).limit(51))]);
    if(!activeMember(m,"student")||found.size===51)deny("permission-denied","Attendance officer access unavailable.");
    const candidates=found.docs.filter(doc=>{const g=doc.data();return g.studentUid===ctx.uid&&validGrant(g,g.yearId,g.sectionId)&&doc.id===grantKey(g.yearId,g.sectionId,g.personId);});
    if(candidates.length>10)deny("failed-precondition","Attendance officer appointments need adviser reconciliation.");
    const eligible=[];
    for(const doc of candidates){
     const g=doc.data(),yearId=checkId(g.yearId,"Year ID"),sectionId=checkId(g.sectionId,"Section ID"),personId=checkId(g.personId,"Person ID",128),uid=checkId(g.adviserUid,"Adviser UID",128);
     try{
      const [p,scope]=await Promise.all([tx.get(person(personId)),verifiedScope(tx,yearId,sectionId,uid)]);
      if(activePerson(p,ctx.uid)&&scope.students.some(row=>row.personId===personId))eligible.push({yearId,sectionId,scope});
     }catch(error){if(error?.code!=="permission-denied")throw error;}
    }
    if(eligible.length!==1){
     if(action==="officer_access")return {schoolId:ctx.schoolId,available:false};
     deny("permission-denied","No unique current attendance officer appointment.");
    }
    const {yearId,sectionId,scope}=eligible[0];
    if(action==="officer_access")return {schoolId:ctx.schoolId,available:true};
    const date=scope.today,ref=draftRef(yearId,sectionId,date);
    const [official,draft,calendarSnap,scheduleSnap]=await Promise.all([tx.get(officialRef(yearId,sectionId,date)),tx.get(ref),tx.get(calendarRef(date)),tx.get(scheduleRef)]);
    const prior=draft.data(),expectation=dayExpectation(date,weeklySchedule(scheduleSnap,ctx.schoolId),calendarRecord(calendarSnap,ctx.schoolId,date));
    if(prior&&(prior.schoolId!==ctx.schoolId||prior.yearId!==yearId||prior.sectionId!==sectionId||prior.date!==date||!Number.isInteger(prior.revision)||prior.revision<1||!prior.marks))deny("failed-precondition","Draft ownership requires review.");
    const locked=official.exists||expectation==="closed"||expectation==="not_expected",revision=prior?.revision||0;
    if(action==="officer_today")return {schoolId:ctx.schoolId,yearId,sectionId,date,sectionName:scope.sectionName,revision,locked,submitted:Boolean(prior),students:locked?[]:scope.students.map(row=>({personId:row.personId,name:row.name,status:prior?.marks&&Object.hasOwn(prior.marks,row.personId)?prior.marks[row.personId]:"present"}))};
    if(locked||input.date!==date||input.expectedRevision!==revision)deny("failed-precondition","Today's draft is locked or changed. Reload before submitting.");
    const marks=officerMarks(input.entries,scope.students),now=FieldValue.serverTimestamp();
    if(draft.exists)tx.create(ref.collection("revisions").doc(String(revision)),{...prior,archivedAt:now});
    tx.set(ref,{schoolId:ctx.schoolId,yearId,sectionId,date,marks,revision:revision+1,submittedByUid:ctx.uid,submittedAt:now,status:"submitted"});
    tx.create(db.collection(prefix+"attendance_audit").doc(),{schoolId:ctx.schoolId,yearId,sectionId,date,action:"officer_attendance_draft_submitted",actorUid:ctx.uid,revision:revision+1,createdAt:now});
    return {schoolId:ctx.schoolId,yearId,sectionId,date,revision:revision+1,submitted:true};
   });
   if(!teacher)deny("permission-denied","Only the active adviser may manage attendance officers.");
   const yearId=checkId(input.yearId,"Year ID"),sectionId=checkId(input.sectionId,"Section ID");
   return db.runTransaction(async tx=>{
    const scope=await verifiedScope(tx,yearId,sectionId,ctx.uid),date=scope.today;
    if(action==="officer_list"){
     const snap=await tx.get(grants.where("scopeId","==",scopeKey(yearId,sectionId)).limit(221));
     if(snap.size===221)deny("resource-exhausted","Officer appointments require review.");
     const active=snap.docs.map(doc=>doc.data()).filter(g=>validGrant(g,yearId,sectionId)&&g.adviserUid===ctx.uid);
     return {schoolId:ctx.schoolId,yearId,sectionId,date,students:scope.students.filter(row=>row.accountLinked).map(row=>({personId:row.personId,name:row.name,enabled:active.some(g=>g.personId===row.personId),revision:snap.docs.find(doc=>doc.id===grantKey(yearId,sectionId,row.personId))?.data()?.revision||0}))};
    }
    if(action==="officer_review"){
     const d=attendanceDate(input.date);if(d>date||d<scope.startDate||d>scope.endDate)deny("invalid-argument","Draft date must be within the current academic year.");
     const [draft,official]=await Promise.all([tx.get(draftRef(yearId,sectionId,d)),tx.get(officialRef(yearId,sectionId,d))]);
     const row=draft.data();
     if(!row||official.exists)return {schoolId:ctx.schoolId,yearId,sectionId,date:d,draft:null};
     if(row.schoolId!==ctx.schoolId||row.yearId!==yearId||row.sectionId!==sectionId||row.date!==d||!row.marks||savedRosterChanged(row.marks,scope.students))deny("failed-precondition","Draft roster changed. Record from verified roster instead.");
     return {schoolId:ctx.schoolId,yearId,sectionId,date:d,draft:{revision:row.revision,marks:row.marks,submittedAt:row.submittedAt?.toMillis?.()||null}};
    }
    const personId=checkId(input.personId,"Person ID",128);
    if(typeof input.enabled!=="boolean"||!Number.isInteger(input.expectedRevision)||input.expectedRevision<0)deny("invalid-argument","Choose a permission change from the current revision.");
    const ref=grants.doc(grantKey(yearId,sectionId,personId)),[p,prior]=await Promise.all([tx.get(person(personId)),tx.get(ref)]),uid=p.data()?.authUid;
    if(input.enabled&&(!scope.students.some(row=>row.personId===personId)||!uid||!activePerson(p,uid)||!activeMember(await tx.get(member(uid)),"student")))deny("permission-denied","Choose a currently enrolled linked student.");
    if(input.expectedRevision!==(prior.data()?.revision||0))deny("failed-precondition","Officer permission changed. Reopen the permissions panel.");
    if(!input.enabled&&!prior.exists)return {schoolId:ctx.schoolId,yearId,sectionId,personId,enabled:false,revision:0};
    if(prior.exists&&(prior.data().schoolId!==ctx.schoolId||prior.data().yearId!==yearId||prior.data().sectionId!==sectionId||prior.data().personId!==personId))deny("failed-precondition","Officer grant ownership requires review.");
    const now=FieldValue.serverTimestamp(),revision=(prior.data()?.revision||0)+1;
    if(prior.exists)tx.create(ref.collection("revisions").doc(String(revision-1)),{...prior.data(),archivedAt:now});
    tx.set(ref,{schoolId:ctx.schoolId,yearId,sectionId,scopeId:scopeKey(yearId,sectionId),personId,studentUid:uid||prior.data()?.studentUid||"",adviserUid:ctx.uid,permission:"attendance_draft",status:input.enabled?"active":"revoked",revision,updatedAt:now});
    tx.create(db.collection(prefix+"attendance_audit").doc(),{schoolId:ctx.schoolId,yearId,sectionId,personId,actorUid:ctx.uid,action:"attendance_officer_permission_changed",enabled:input.enabled,revision,createdAt:now});
    return {schoolId:ctx.schoolId,yearId,sectionId,personId,enabled:input.enabled,revision};
   });
  }
  if(action==="save_weekly_schedule"){
   if(!admin||ctx.platformOverride)deny("permission-denied","An active School Administrator must configure expected attendance days.");
   const expected=input.expectedRevision;
   if(!Number.isInteger(expected)||expected<0)deny("invalid-argument","Reload the current attendance schedule revision.");
   let result;
   await db.runTransaction(async tx=>{
    const [school,member,profile,snapshot]=await Promise.all([tx.get(db.doc("platform_schools/"+ctx.schoolId)),tx.get(db.doc(prefix+"memberships/"+ctx.uid)),tx.get(db.doc(prefix+"configuration/profile")),tx.get(scheduleRef)]);
    if(!school.exists||!["draft","active","pilot"].includes(school.data().state)||!member.exists||member.data().schoolId!==ctx.schoolId||member.data().status!=="active"||!Array.isArray(member.data().roles)||!member.data().roles.includes("school_admin"))deny("permission-denied","School attendance schedule authority changed.");
    const prior=weeklySchedule(snapshot,ctx.schoolId);
    if(prior.revision!==expected)deny("failed-precondition","Attendance schedule changed. Reload before saving.");
    const next=updateWeeklySchedule(prior,date,input.weekdays,schoolToday(profile.exists?profile.data().timezone:null)),now=FieldValue.serverTimestamp();
    if(snapshot.exists)tx.create(scheduleRef.collection("revisions").doc(String(prior.revision)),{...snapshot.data(),archivedAt:now});
    tx.set(scheduleRef,{schoolId:ctx.schoolId,...next,updatedByUid:ctx.uid,updatedAt:now});
    tx.create(db.collection(prefix+"attendance_audit").doc(),{schoolId:ctx.schoolId,actorUid:ctx.uid,action:"attendance_weekly_schedule_saved",effectiveFrom:date,weekdays:checkedWeekdays(input.weekdays),revision:next.revision,createdAt:now});
    result={schoolId:ctx.schoolId,schedule:next};
   });
   return result;
  }
  if(action==="save_calendar_day"){
   if(!admin||ctx.platformOverride)deny("permission-denied","An active School Administrator must declare school-wide attendance calendar dates.");
   const type=input.dayType,expected=Number(input.expectedRevision),specialInstruction=input.specialInstruction===true;
   if(specialInstruction&&type!=="instruction")deny("invalid-argument","A special instructional day cannot also be a closure.");
   if(!DAY_TYPES.has(type)||!Number.isInteger(expected)||expected<0)deny("invalid-argument","Choose a calendar type and current revision.");
   let result;
   await db.runTransaction(async tx=>{
    const ref=calendarRef(date),query=db.collection(prefix+"attendance_days").where("date","==",date).limit(501);
    const [member,school,snapshot,days]=await Promise.all([tx.get(db.doc(prefix+"memberships/"+ctx.uid)),tx.get(db.doc("platform_schools/"+ctx.schoolId)),tx.get(ref),tx.get(query)]);
    if(!school.exists||!["draft","active","pilot"].includes(school.data().state)||!member.exists||member.data().schoolId!==ctx.schoolId||member.data().status!=="active"||!member.data().roles?.includes("school_admin"))deny("permission-denied","School calendar authority changed.");
    if(days.size===501)deny("resource-exhausted","School calendar declaration requires institutional review of attendance coverage.");
    const prior=calendarRecord(snapshot,ctx.schoolId,date);
    if(prior.revision!==expected)deny("failed-precondition","School calendar changed. Reload before saving.");
    assertCalendarDeclaration(type,days.docs,ctx.schoolId,date);
    const now=FieldValue.serverTimestamp(),revision=prior.revision+1;
    if(snapshot.exists)tx.create(ref.collection("revisions").doc(String(prior.revision)),{...snapshot.data(),archivedAt:now});
    tx.set(ref,{schoolId:ctx.schoolId,date,type,specialInstruction,revision,updatedByUid:ctx.uid,updatedAt:now});
    tx.create(db.collection(prefix+"attendance_audit").doc(),{schoolId:ctx.schoolId,date,actorUid:ctx.uid,action:"school_calendar_day_saved",priorType:prior.type,priorSpecialInstruction:Boolean(prior.specialInstruction),dayType:type,specialInstruction,revision,createdAt:now});
    result={schoolId:ctx.schoolId,date,calendar:{type,revision,...(specialInstruction?{specialInstruction:true}:{})}};
   });
   return result;
  }
  if(action==="admin_overview"){
   if(!admin)deny("permission-denied","School administration is required for attendance oversight.");
   const [adviserSnap,daySnap,calendarSnap,scheduleSnap,profile]=await Promise.all([
    db.collection(prefix+"section_advisers").where("status","==","active").limit(501).get(),
    db.collection(prefix+"attendance_days").where("date","==",date).limit(501).get(),calendarRef(date).get(),scheduleRef.get(),db.doc(prefix+"configuration/profile").get()
   ]);
   const calendar=calendarRecord(calendarSnap,ctx.schoolId,date),schedule=weeklySchedule(scheduleSnap,ctx.schoolId),today=schoolToday(profile.exists?profile.data().timezone:null),expectation=dayExpectation(date,schedule,calendar);
   if(adviserSnap.size===501||daySnap.size===501)
    deny("resource-exhausted","Attendance oversight requires pagination for this school.");
   const key=(yearId,sectionId)=>JSON.stringify([yearId,sectionId]),groups=new Map();
   const validId=value=>typeof value==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(value);
   function group(row){
    const id=key(row.yearId,row.sectionId);
    if(!groups.has(id))groups.set(id,{yearId:row.yearId,sectionId:row.sectionId,advisers:[],day:null});
    return groups.get(id);
   }
   for(const doc of adviserSnap.docs){
    const row=doc.data();
    if(row.schoolId===ctx.schoolId&&validId(row.sectionId)&&validId(row.yearId)&&validId(row.teacherUid))
     group(row).advisers.push({id:doc.id,...row});
   }
   for(const doc of daySnap.docs){
    const row=doc.data();
    if(row.schoolId!==ctx.schoolId||row.status!=="active"||row.date!==date||!validId(row.sectionId)||!validId(row.yearId))continue;
    if(doc.id!==dayId(row.yearId,row.sectionId,date))deny("failed-precondition","An inconsistent attendance day key requires institutional review.");
    group(row).day=row;
   }
   const sectionIds=[...new Set([...groups.values()].map(row=>row.sectionId))],
    yearIds=[...new Set([...groups.values()].map(row=>row.yearId))],
    teacherUids=[...new Set([...groups.values()].flatMap(row=>row.advisers.map(a=>a.teacherUid)))];
   const [sections,years,members]=await Promise.all([
    Promise.all(sectionIds.map(id=>db.doc(prefix+"sections/"+id).get())),
    Promise.all(yearIds.map(id=>db.doc(prefix+"academic_years/"+id).get())),
    Promise.all(teacherUids.map(id=>db.doc(prefix+"memberships/"+id).get()))
   ]);
   const sameSchool=doc=>doc.exists&&doc.data().schoolId===ctx.schoolId?doc.data():null;
   const sectionData=new Map(sections.map((doc,index)=>[sectionIds[index],sameSchool(doc)])),
    yearData=new Map(years.map((doc,index)=>[yearIds[index],sameSchool(doc)])),
    memberData=new Map(members.map((doc,index)=>[teacherUids[index],sameSchool(doc)]));
   const rows=[];
   for(const group of groups.values()){
    const {sectionId,yearId,advisers,day}=group,year=yearData.get(yearId),section=sectionData.get(sectionId);
    const eligible=year?.status==="active"&&section?.status==="active"&&(!year.startDate||date>=year.startDate)&&(!year.endDate||date<=year.endDate);
    const current=advisers.filter(row=>{
     const member=memberData.get(row.teacherUid);
     return member?.status==="active"&&Array.isArray(member.roles)&&member.roles.includes("teacher");
    });
    if(!day&&(!eligible||!advisers.length))continue;
    const assignmentConflict=advisers.length!==1||current.length!==1;
    const dayType=day?storedDayType(day):null,schoolClosed=calendar.type!=="instruction";
    const validEntries=Boolean(day&&day.entries&&typeof day.entries==="object"&&!Array.isArray(day.entries)&&Object.keys(day.entries).length<=220);
    const counts={present:0,late:0,absent:0,excused:0,unmarked:0};
    if(validEntries)for(const value of Object.values(day.entries))counts[STATUSES.has(value?.status)?value.status:"unmarked"]++;
    rows.push({sectionId,sectionName:String(section?.name||sectionId),yearId,yearName:String(year?.name||yearId),
     teacherName:current.length===1&&!assignmentConflict?String(memberData.get(current[0].teacherUid)?.displayName||"Assigned adviser"):advisers.length>1?"Conflicting adviser assignments":"No verified current adviser",
     assignmentConflict,historicalOnly:!eligible||!advisers.length,submitted:Boolean(day),expectation,future:date>today,calendarType:schoolClosed?calendar.type:null,calendarConflict:Boolean(schoolClosed&&dayType==="instruction"),dataUnavailable:Boolean(day&&!validEntries),
     revision:day?Number(day.revision)||1:0,dayType,counts:dayType&&dayType!=="instruction"?null:day&&!validEntries?null:counts,updatedAt:day?.updatedAt?.toMillis?.()||null});
   }
   rows.sort((a,b)=>a.sectionName.localeCompare(b.sectionName)||a.yearName.localeCompare(b.yearName));
   return {schoolId:ctx.schoolId,date,today,calendar,schedule,expectation,calendarEditable:!ctx.platformOverride,sections:rows,coverage:"current_advisory_assignments_and_saved_days"};
  }

  const sectionId=checkId(String(input.sectionId||""),"Section ID"),
   yearId=checkId(String(input.yearId||""),"Academic year ID");
  const sectionRef=db.doc(prefix+"sections/"+sectionId),yearRef=db.doc(prefix+"academic_years/"+yearId),
   dayRef=reportAction?null:db.doc(prefix+"attendance_days/"+dayId(yearId,sectionId,date));

  async function authority(checkDate=true){
   const [section,year]=await Promise.all([sectionRef.get(),yearRef.get()]);
   if(!section.exists||section.data().schoolId!==ctx.schoolId||section.data().status!=="active")
    deny("not-found","This advisory section is unavailable.");
   if(!year.exists||year.data().schoolId!==ctx.schoolId||year.data().status!=="active")
    deny("not-found","This academic year is unavailable.");
   const start=String(year.data().startDate||""),end=String(year.data().endDate||"");
   if(checkDate&&(start&&date<start||end&&date>end))deny("failed-precondition","Attendance date is outside this academic year.");
   if(!admin){
    if(!teacher)deny("permission-denied","Teacher access is required.");
    const adviser=await db.doc(prefix+"section_advisers/"+rowKey(yearId,sectionId,ctx.uid)).get();
    if(!adviser.exists||adviser.data().schoolId!==ctx.schoolId||adviser.data().status!=="active"||
       adviser.data().teacherUid!==ctx.uid||adviser.data().sectionId!==sectionId||adviser.data().yearId!==yearId)
     deny("permission-denied","Only the active adviser / homeroom teacher may manage this section's daily attendance.");
   }
   return {section:section.data(),year:year.data()};
  }

  async function roster(tx=null){
   return resolveAdvisoryRoster({db,schoolId:ctx.schoolId,sectionId,yearId,enrollmentMode:ctx.enrollmentMode,tx});
  }
  if(reportAction){
   const scope=await authority(false),year=scope.year,programId=scope.section.programId;
   const [profile,termSnap,scheduleSnap]=await Promise.all([db.doc(prefix+"configuration/profile").get(),db.collection(prefix+"terms").where("yearId","==",yearId).limit(121).get(),scheduleRef.get()]);
   if(termSnap.size===121)deny("resource-exhausted","Academic period reporting requires institutional review.");
   const today=schoolToday(profile.exists?profile.data().timezone:null),periods=[];
   if(reportPeriod(year,year))periods.push({id:"year",name:String(year.name||"Academic year"),startDate:year.startDate,endDate:year.endDate});
   for(const doc of termSnap.docs){
    const term=doc.data();
    if(term.schoolId!==ctx.schoolId||term.yearId!==yearId||!programId||term.programId!==programId||term.status!=="active"||!reportPeriod(term,year))continue;
    periods.push({id:"term:"+doc.id,name:String(term.name||doc.id),startDate:term.startDate,endDate:term.endDate});
   }
   const envelope={schoolId:ctx.schoolId,sectionId,yearId,today};
   if(action==="section_report_periods")return {...envelope,periods};
   const period=periods.find(row=>row.id===input.periodId);
   if(!period)deny("failed-precondition","Choose a configured academic period with verified start and end dates.");
   const personId=input.personId===undefined?null:checkId(input.personId,"Student person ID",128);
   const dates=reportDates(period.startDate,period.endDate,today),days=[],calendar=Object.create(null),expectations=Object.create(null),schedule=weeklySchedule(scheduleSnap,ctx.schoolId);
   let students=[],rosterUnavailable=false;
   try{students=await roster();}catch{rosterUnavailable=true;}
   for(let offset=0;offset<dates.length;offset+=60){
    const batch=dates.slice(offset,offset+60),refs=batch.map(d=>db.doc(prefix+"attendance_days/"+dayId(yearId,sectionId,d)));
    const [snapshots,calendarSnapshots]=await Promise.all([db.getAll(...refs),db.getAll(...batch.map(calendarRef))]);
    for(let i=0;i<batch.length;i++){
     const d=batch[i],doc=snapshots[i],closure=calendarRecord(calendarSnapshots[i],ctx.schoolId,d);
     expectations[d]=dayExpectation(d,schedule,closure);
     if(closure.type!=="instruction")calendar[d]=closure.type;
     if(!doc.exists)continue;
     const data=doc.data();
     if(data.schoolId!==ctx.schoolId||data.yearId!==yearId||data.sectionId!==sectionId||data.date!==d||data.status!=="active"||!data.entries||typeof data.entries!=="object"||Array.isArray(data.entries)||Object.keys(data.entries).length>220)
      deny("failed-precondition","Saved attendance report requires institutional review.");
     days.push({date:d,revision:Number(data.revision)||1,dayType:storedDayType(data),students:savedAttendanceRows(data,students)});
    }
   }
   // Recheck the adviser/section/year after the bounded read before releasing the report.
   await authority(false);
   return {...envelope,period,through:dates.at(-1)||null,rosterUnavailable,expectedCoverage:expectedCoverage(dates,days,expectations),...summarizeAttendanceReport({dates,days,calendar,students,personId})};
  }
  if(action==="section_month"){
   const scope=await authority(false);
   const [profile,scheduleSnap]=await Promise.all([db.doc(prefix+"configuration/profile").get(),scheduleRef.get()]);
   const schedule=weeklySchedule(scheduleSnap,ctx.schoolId);
   const today=schoolToday(profile.exists?profile.data().timezone:null);
   const start=String(scope.year.startDate||""),end=String(scope.year.endDate||"");
   const available=monthDates.filter(d=>(!start||d>=start)&&(!end||d<=end));
   const refs=available.map(d=>db.doc(prefix+"attendance_days/"+dayId(yearId,sectionId,d)));
   const snapshots=refs.length?await db.getAll(...refs):[];
   const calendarSnapshots=available.length?await db.getAll(...available.map(calendarRef)):[];
   const calendarRows=calendarSnapshots.map((doc,i)=>[available[i],calendarRecord(doc,ctx.schoolId,available[i])]);
   const calendar=Object.fromEntries(calendarRows.filter(([,row])=>row.type!=="instruction").map(([d,row])=>[d,row.type]));
   const specialDays=calendarRows.filter(([,row])=>row.specialInstruction).map(([d])=>d);
   const expectations=Object.fromEntries(calendarRows.map(([d,row])=>[d,dayExpectation(d,schedule,row)]));
   let students=[];
   try{students=await roster();}catch{/* Saved snapshots remain available even when the current roster needs review. */}
   const days=[];
   for(let i=0;i<snapshots.length;i++){
    const doc=snapshots[i],d=available[i];
    if(!doc.exists)continue;
    const data=doc.data();
    if(data.schoolId!==ctx.schoolId||data.sectionId!==sectionId||data.yearId!==yearId||data.date!==d||data.status!=="active")
     deny("permission-denied","Attendance record ownership changed.");
    if(!data.entries||typeof data.entries!=="object"||Array.isArray(data.entries)||Object.keys(data.entries).length>220)
     deny("failed-precondition","Saved attendance data requires institutional review.");
    days.push({date:d,revision:Number(data.revision)||1,dayType:storedDayType(data),students:savedAttendanceRows(data,students),rosterChanged:savedRosterChanged(data.entries,students)});
   }
   return {schoolId:ctx.schoolId,sectionId,yearId,month:input.month,today,dates:available,days,calendar,specialDays,expectations,expectedCoverage:expectedCoverage(available.filter(d=>d<=today),days,expectations)};
  }

  if(input.action==="section_day"){
   const [day,calendarSnap,scheduleSnap,draftSnap]=await Promise.all([dayRef.get(),calendarRef(date).get(),scheduleRef.get(),db.doc(prefix+"attendance_drafts/"+dayId(yearId,sectionId,date)).get()]),data=day.exists?day.data():null;
   const calendar=calendarRecord(calendarSnap,ctx.schoolId,date);
   if(data&&(data.schoolId!==ctx.schoolId||data.sectionId!==sectionId||data.yearId!==yearId||data.date!==date||data.status!=="active"))
    deny("permission-denied","Attendance record ownership changed.");
   if(data&&(!data.entries||typeof data.entries!=="object"||Array.isArray(data.entries)||Object.keys(data.entries).length>220))deny("failed-precondition","Saved attendance data requires institutional review.");
   let scope,historicalOnly=false;
   if(admin&&data){
    const [section,year]=await Promise.all([sectionRef.get(),yearRef.get()]);
    const sectionData=section.exists&&section.data().schoolId===ctx.schoolId?section.data():{},yearData=year.exists&&year.data().schoolId===ctx.schoolId?year.data():{};
    scope={section:sectionData,year:yearData};
    historicalOnly=sectionData.status!=="active"||yearData.status!=="active"||Boolean(yearData.startDate&&date<yearData.startDate||yearData.endDate&&date>yearData.endDate);
   }else scope=await authority();
   let students=[],rosterUnavailable=historicalOnly;
   if(!historicalOnly)try{students=await roster();}catch(error){if(!data)throw error;rosterUnavailable=true;}
   const stored=data?data.entries:{};
   const historicalPeople=new Map();
   if(data){
    const ids=Object.keys(stored).filter(id=>!Object.hasOwn(data.rosterSnapshot||{},id)&&!students.some(row=>row.personId===id));
    if(ids.length>220)deny("resource-exhausted","Saved attendance roster exceeds the supported size.");
    const people=await Promise.all(ids.map(id=>db.doc(prefix+"people/"+checkId(id,"Person ID",128)).get()));
    for(const person of people)if(person.exists&&person.data().schoolId===ctx.schoolId&&person.data().kind==="student")
     historicalPeople.set(person.id,{name:person.data().displayName,studentNumber:person.data().studentNumber});
   }
   const pendingDraft=!data&&draftSnap.exists?draftSnap.data():null;
   if(pendingDraft&&(pendingDraft.schoolId!==ctx.schoolId||pendingDraft.sectionId!==sectionId||pendingDraft.yearId!==yearId||pendingDraft.date!==date||!Number.isInteger(pendingDraft.revision)||pendingDraft.revision<1))
    deny("failed-precondition","Submitted attendance draft ownership requires review.");
   // Only the actual appointed adviser receives provisional marks, even on a dual-role account.
   let studentDraft=null;
   if(pendingDraft&&calendar.type==="instruction"&&teacher&&!ctx.platformOverride){
    const adviser=await db.doc(prefix+"section_advisers/"+rowKey(yearId,sectionId,ctx.uid)).get(),a=adviser.data();
    if(a?.schoolId===ctx.schoolId&&a.yearId===yearId&&a.sectionId===sectionId&&a.teacherUid===ctx.uid&&a.status==="active"&&usableOfficerDraft(pendingDraft,students))
     studentDraft={revision:pendingDraft.revision,marks:pendingDraft.marks,submittedAt:pendingDraft.submittedAt?.toMillis?.()||null};
   }
   return {
    schoolId:ctx.schoolId,sectionId,sectionName:String(scope.section.name||sectionId),
    yearId,yearName:String(scope.year.name||yearId),date,revision:data?Number(data.revision)||1:0,dayType:storedDayType(data),calendarType:calendar.type==="instruction"?null:calendar.type,specialInstruction:Boolean(calendar.specialInstruction),expectation:dayExpectation(date,weeklySchedule(scheduleSnap,ctx.schoolId),calendar),correctionAllowed:admin&&!ctx.platformOverride&&Boolean(data)&&storedDayType(data)==="instruction"&&calendar.type==="instruction",
    students:data?savedAttendanceRows(data,students,historicalPeople):students.map(student=>({
     ...student,status:STATUSES.has(stored[student.personId]?.status)?stored[student.personId].status:"unmarked",
     note:short(stored[student.personId]?.note,240),excusal:attendanceExcusal(stored[student.personId])
    })),
    rosterChanged:Boolean(data&&(rosterUnavailable||savedRosterChanged(stored,students))),rosterUnavailable,
    studentDraftPending:Boolean(pendingDraft),draftPendingRevision:pendingDraft?.revision||0,studentDraft,
    rosterBasis:data?"saved_entries":"current_active_placement",
    updatedAt:data?.updatedAt?.toMillis?.()||null,updatedByUid:data?.updatedByUid||null
   };
  }

  if(action==="correct_saved_day"){
   if(!admin||ctx.platformOverride)deny("permission-denied","An active School Administrator is required for historical corrections.");
   const expected=input.expectedRevision;
   if(!Number.isInteger(expected)||expected<1)deny("invalid-argument","Load the current saved attendance revision first.");
   let result;
   await db.runTransaction(async tx=>{
    const [current,school,member,profile,calendarSnap]=await Promise.all([tx.get(dayRef),tx.get(db.doc("platform_schools/"+ctx.schoolId)),tx.get(db.doc(prefix+"memberships/"+ctx.uid)),tx.get(db.doc(prefix+"configuration/profile")),tx.get(calendarRef(date))]);
    if(!school.exists||!["draft","active","pilot"].includes(school.data().state)||!member.exists||member.data().schoolId!==ctx.schoolId||member.data().status!=="active"||!Array.isArray(member.data().roles)||!member.data().roles.includes("school_admin"))
     deny("permission-denied","School attendance correction authority changed.");
    if(date>schoolToday(profile.exists?profile.data().timezone:null)||calendarRecord(calendarSnap,ctx.schoolId,date).type!=="instruction")
     deny("failed-precondition","Future or school-wide closure dates cannot be corrected as instructional attendance.");
    const prior=current.exists?current.data():null;
    if(!prior||prior.schoolId!==ctx.schoolId||prior.sectionId!==sectionId||prior.yearId!==yearId||prior.date!==date||prior.status!=="active")
     deny("failed-precondition","The exact saved attendance record is unavailable.");
    const revision=Number(prior.revision)||1;
    if(revision!==expected)deny("failed-precondition","A newer attendance revision exists. Reload the day before correcting.");
    const {entries,changed,reason}=prepareHistoricalCorrection(prior,input.changes,input.reason);
    const now=FieldValue.serverTimestamp(),nextRevision=revision+1;
    tx.create(dayRef.collection("revisions").doc(String(revision)),{...prior,archivedRevisionAt:now});
    // Replace only selected entry fields; retain the frozen roster and all other original data.
    tx.update(dayRef,{entries,revision:nextRevision,updatedByUid:ctx.uid,updatedAt:now});
    tx.create(db.collection(prefix+"attendance_audit").doc(),{schoolId:ctx.schoolId,actorUid:ctx.uid,action:"advisory_attendance_corrected",sectionId,yearId,date,priorRevision:revision,revision:nextRevision,changedPersonIds:changed,reason,createdAt:now});
    result={schoolId:ctx.schoolId,sectionId,yearId,date,revision:nextRevision,changedCount:changed.length};
   });
   return result;
  }
  if(input.action==="save_section_day"){
   await authority();
   const expected=Number(input.expectedRevision);
   if(!Number.isInteger(expected)||expected<0)deny("invalid-argument","Current attendance revision is required.");
   const students=await roster(),allowed=new Set(students.map(row=>row.personId)),entries=cleanEntries(input.entries,allowed);
   const dayType=input.dayType??"instruction";
   const auditRef=db.collection(prefix+"attendance_audit").doc();let result;
   await db.runTransaction(async tx=>{
    // Re-check institutional and adviser authority inside the write transaction.
    const [section,year,current,school,member,profile,calendarSnap,officerDraft]=await Promise.all([tx.get(sectionRef),tx.get(yearRef),tx.get(dayRef),tx.get(db.doc("platform_schools/"+ctx.schoolId)),tx.get(db.doc(prefix+"memberships/"+ctx.uid)),tx.get(db.doc(prefix+"configuration/profile")),tx.get(calendarRef(date)),tx.get(db.doc(prefix+"attendance_drafts/"+dayId(yearId,sectionId,date)))]);
    if(input.expectedDraftRevision!==undefined&&(!teacher||ctx.platformOverride||dayType!=="instruction"||!Number.isInteger(input.expectedDraftRevision)||input.expectedDraftRevision<1||!officerDraft.exists||officerDraft.data().schoolId!==ctx.schoolId||officerDraft.data().sectionId!==sectionId||officerDraft.data().yearId!==yearId||officerDraft.data().date!==date||officerDraft.data().revision!==input.expectedDraftRevision||current.exists))deny("failed-precondition","Student draft changed or official attendance exists. Reload before confirming.");
    const pending=!current.exists&&officerDraft.exists?officerDraft.data():null;
    if(pending&&(pending.schoolId!==ctx.schoolId||pending.sectionId!==sectionId||pending.yearId!==yearId||pending.date!==date||!Number.isInteger(pending.revision)||pending.revision<1))deny("failed-precondition","Student draft ownership requires review.");
    if(input.expectedDraftRevision===undefined&&pending&&input.acknowledgedDraftRevision!==pending.revision)
     deny("failed-precondition","A student draft is awaiting confirmation. Reload the selected day to review it.");
    if(input.acknowledgedDraftRevision!==undefined&&(!pending||input.acknowledgedDraftRevision!==pending.revision||input.expectedDraftRevision!==undefined))
     deny("failed-precondition","The student draft changed. Reload before saving your own attendance.");
    if(calendarRecord(calendarSnap,ctx.schoolId,date).type!=="instruction")deny("failed-precondition","School calendar declares no instruction for this date. Reload attendance.");
    if(!school.exists||!["draft","active","pilot"].includes(school.data().state)||
       (ctx.enrollmentMode==="canonical")!==(school.data().compatibilityMode==="v4_only"&&(school.data().provisioningMode||"standard")==="standard"))
      deny("failed-precondition","School enrollment context changed before attendance was saved.");
    if(!ctx.platformOverride&&(!member.exists||member.data().schoolId!==ctx.schoolId||member.data().status!=="active"||!Array.isArray(member.data().roles)||!member.data().roles.includes(admin?"school_admin":"teacher")))
      deny("permission-denied","Your school attendance authority changed before saving.");
    if(!section.exists||section.data().schoolId!==ctx.schoolId||section.data().status!=="active"||
       !year.exists||year.data().schoolId!==ctx.schoolId||year.data().status!=="active")
     deny("failed-precondition","The advisory section or school year changed before attendance was saved.");
    if(!admin||input.expectedDraftRevision!==undefined){
     const adviser=await tx.get(db.doc(prefix+"section_advisers/"+rowKey(yearId,sectionId,ctx.uid)));
     if(!adviser.exists||adviser.data().schoolId!==ctx.schoolId||adviser.data().status!=="active"||
        adviser.data().teacherUid!==ctx.uid||adviser.data().sectionId!==sectionId||adviser.data().yearId!==yearId)
      deny("permission-denied","Your adviser assignment changed before attendance was saved.");
    }
    const latest=await roster(tx),latestIds=new Set(latest.map(row=>row.personId));
    if(input.expectedDraftRevision!==undefined&&!usableOfficerDraft(officerDraft.data(),latest))deny("failed-precondition","Student draft roster or marks changed. Reload before confirmation.");
    const start=String(year.data().startDate||""),end=String(year.data().endDate||"");
    if(start&&date<start||end&&date>end)deny("failed-precondition","Attendance date is outside this academic year.");
    const prior=current.exists?current.data():null,revision=prior?Number(prior.revision)||1:0;
    if(prior&&(prior.schoolId!==ctx.schoolId||prior.sectionId!==sectionId||prior.yearId!==yearId||prior.date!==date||prior.status!=="active"))deny("permission-denied","Attendance record ownership or status changed.");
    if(prior&&(!prior.entries||typeof prior.entries!=="object"||Array.isArray(prior.entries)))deny("failed-precondition","Saved attendance data requires institutional review.");
    assertRosterForSave(allowed,latestIds,entries,prior);
    for(const personId of latestIds)entries[personId]=mergeAttendanceExcusal(entries[personId],prior?.entries?.[personId]);
    if(revision!==expected)deny("failed-precondition","A newer attendance revision exists. Reload the day before saving.");
    assertDayTypeChange(prior,dayType,entries,input.dayType!==undefined,date,schoolToday(profile.exists?profile.data().timezone:null));
    const now=FieldValue.serverTimestamp(),nextRevision=revision+1;
    const rosterSnapshot=Object.fromEntries(latest.map(row=>[row.personId,{name:short(row.name,140),studentNumber:short(row.studentNumber,80)}]));
    const values={schoolId:ctx.schoolId,sectionId,yearId,date,dayType,entries,rosterSnapshot:prior?.rosterSnapshot||rosterSnapshot,rosterBasis:prior?.rosterBasis||"current_active_placement",revision:nextRevision,
     updatedByUid:ctx.uid,updatedAt:now,status:"active",...(input.expectedDraftRevision!==undefined?{sourceDraft:{revision:input.expectedDraftRevision,submittedByUid:officerDraft.data().submittedByUid}}:{})};
    if(current.exists){
     if(prior.schoolId!==ctx.schoolId||prior.sectionId!==sectionId||prior.yearId!==yearId||prior.date!==date)
      deny("permission-denied","Attendance record ownership changed.");
     tx.create(dayRef.collection("revisions").doc(String(revision)),{...prior,archivedRevisionAt:now});
     tx.update(dayRef,values);
    }else tx.create(dayRef,{...values,createdByUid:ctx.uid,createdAt:now});
    const counts={present:0,late:0,absent:0,excused:0,unmarked:0};
    for(const student of latest){
     const state=entries[student.personId]?.status||"unmarked";counts[state]++;
    }
    tx.create(auditRef,{schoolId:ctx.schoolId,actorUid:ctx.uid,action:"advisory_attendance_saved",
     sectionId,yearId,date,dayType,revision:nextRevision,...(input.expectedDraftRevision!==undefined?{confirmedDraftRevision:input.expectedDraftRevision,draftSubmittedByUid:officerDraft.data().submittedByUid}:input.acknowledgedDraftRevision!==undefined?{supersededDraftRevision:input.acknowledgedDraftRevision}:{}),counts:dayType==="instruction"?counts:null,createdAt:now});
    result={schoolId:ctx.schoolId,sectionId,yearId,date,dayType,revision:nextRevision,counts:dayType==="instruction"?counts:null};
   });
   return result;
  }

  deny("invalid-argument","Unknown attendance operation.");
 };
}
module.exports={attendanceExcusal,mergeAttendanceExcusal,cleanEntries,dayId,createSchoolAttendanceService,assertRosterForSave,savedAttendanceRows,savedRosterChanged,attendanceMonth,schoolToday,assertDayTypeChange,calendarRecord,assertCalendarDeclaration,reportDates,reportPeriod,summarizeAttendanceReport,prepareHistoricalCorrection,checkedWeekdays,weeklySchedule,updateWeeklySchedule,dayExpectation,expectedCoverage,officerMarks,usableOfficerDraft};
