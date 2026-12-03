"use strict";
/**
 * School-authoritative daily advisory / homeroom attendance.
 * This is not derived from Classroom activity and does not change grades.
 */
const {FieldValue}=require("firebase-admin/firestore");
const {createHash}=require("node:crypto");
const {getSchoolContext,TenantAccessError}=require("./tenant-access.js");
const {checkId,rowKey}=require("./school-academics.js");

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
function short(value,max=300){return String(value??"").trim().slice(0,max)}
function dayId(yearId,sectionId,date){
 return createHash("sha256").update(JSON.stringify([yearId,sectionId,date])).digest("hex");
}
function cleanEntries(raw,allowed){
 if(!Array.isArray(raw)||raw.length>220)deny("invalid-argument","Attendance entries exceed the supported section size.");
 const seen=new Set(),out={};
 for(const item of raw){
  const personId=checkId(String(item?.personId||""),"Student person ID",128);
  if(seen.has(personId))deny("invalid-argument","A student appears more than once in this attendance save.");
  seen.add(personId);
  if(!allowed.has(personId))deny("permission-denied","Attendance includes a student outside this official advisory roster.");
  const status=String(item?.status||"unmarked").trim().toLowerCase();
  if(!STATUSES.has(status))deny("invalid-argument","Choose a supported attendance status.");
  const note=short(item?.note,240);
  out[personId]={status,note};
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
   status:STATUSES.has(stored[personId]?.status)?stored[personId].status:"unmarked",note:short(stored[personId]?.note,240)};
 }).sort((a,b)=>a.name.localeCompare(b.name,undefined,{sensitivity:"base"}));
}
function assertRosterForSave(allowed,latestIds,entries,prior){
 if(latestIds.size!==allowed.size||[...allowed].some(id=>!latestIds.has(id))||Object.keys(entries).length!==latestIds.size)
  deny("failed-precondition","The official roster changed or attendance is incomplete. Reload the day before saving.");
 if(prior?.entries&&(Object.keys(prior.entries).length!==latestIds.size||Object.keys(prior.entries).some(id=>!latestIds.has(id))))
  deny("failed-precondition","This saved day includes students no longer on the current roster. Historical attendance is preserved; roster reconciliation is required before editing.");
}
function createSchoolAttendanceService({db}){
 return async request=>{
  const input=request.data||{},ctx=await getSchoolContext({
   db,request,schoolId:input.schoolId,roles:["teacher","school_admin"],allowDraftAdmin:true
  });
  const prefix="schools/"+ctx.schoolId+"/",teacher=ctx.roles.includes("teacher"),admin=ctx.roles.includes("school_admin"),
   action=String(input.action||""),date=attendanceDate(input.date);

  if(action==="admin_overview"){
   if(!admin)deny("permission-denied","School administration is required for attendance oversight.");
   const [adviserSnap,daySnap]=await Promise.all([
    db.collection(prefix+"section_advisers").where("status","==","active").limit(501).get(),
    db.collection(prefix+"attendance_days").where("date","==",date).limit(501).get()
   ]);
   if(adviserSnap.size===501||daySnap.size===501)
    deny("resource-exhausted","Attendance oversight requires pagination for this school.");
   const advisers=adviserSnap.docs.filter(doc=>doc.data().schoolId===ctx.schoolId&&
    doc.data().sectionId&&doc.data().yearId&&doc.data().teacherUid);
   const sectionIds=[...new Set(advisers.map(doc=>doc.data().sectionId))],
    yearIds=[...new Set(advisers.map(doc=>doc.data().yearId))],
    teacherUids=[...new Set(advisers.map(doc=>doc.data().teacherUid))];
   const [sections,years,members]=await Promise.all([
    Promise.all(sectionIds.map(id=>db.doc(prefix+"sections/"+id).get())),
    Promise.all(yearIds.map(id=>db.doc(prefix+"academic_years/"+id).get())),
    Promise.all(teacherUids.map(id=>db.doc(prefix+"memberships/"+id).get()))
   ]);
   const sectionNames=new Map(sections.map((doc,index)=>[sectionIds[index],
    doc.exists&&doc.data().schoolId===ctx.schoolId?String(doc.data().name||sectionIds[index]):sectionIds[index]])),
    yearData=new Map(years.map((doc,index)=>[yearIds[index],doc.exists&&doc.data().schoolId===ctx.schoolId?doc.data():null])),
    teacherNames=new Map(members.map((doc,index)=>[teacherUids[index],
     doc.exists&&doc.data().schoolId===ctx.schoolId?String(doc.data().displayName||("Teacher "+teacherUids[index].slice(0,8))):"Teacher "+teacherUids[index].slice(0,8)])),
    days=new Map(daySnap.docs.filter(doc=>doc.data().schoolId===ctx.schoolId&&doc.data().status==="active")
     .map(doc=>[[doc.data().yearId,doc.data().sectionId].join("::"),doc.data()]));
   const rows=[];
   for(const adviser of advisers){
    const data=adviser.data(),year=yearData.get(data.yearId);
    if(!year)continue;
    const start=String(year.startDate||""),end=String(year.endDate||"");
    if(start&&date<start||end&&date>end)continue;
    const day=days.get([data.yearId,data.sectionId].join("::"))||null,
     counts={present:0,late:0,absent:0,excused:0,unmarked:0};
    if(day?.entries&&typeof day.entries==="object")
     for(const value of Object.values(day.entries)){
      const state=STATUSES.has(value?.status)?value.status:"unmarked";counts[state]++;
     }
    rows.push({
     advisoryId:adviser.id,sectionId:data.sectionId,sectionName:sectionNames.get(data.sectionId)||data.sectionId,
     yearId:data.yearId,yearName:String(year.name||data.yearId),
     teacherUid:data.teacherUid,teacherName:teacherNames.get(data.teacherUid)||"Teacher",
     submitted:Boolean(day),revision:day?Number(day.revision)||1:0,counts,
     updatedAt:day?.updatedAt?.toMillis?.()||null,updatedByUid:day?.updatedByUid||null
    });
   }
   rows.sort((a,b)=>a.sectionName.localeCompare(b.sectionName)||a.yearName.localeCompare(b.yearName));
   return {schoolId:ctx.schoolId,date,sections:rows};
  }

  const sectionId=checkId(String(input.sectionId||""),"Section ID"),
   yearId=checkId(String(input.yearId||""),"Academic year ID");
  const sectionRef=db.doc(prefix+"sections/"+sectionId),yearRef=db.doc(prefix+"academic_years/"+yearId),
   dayRef=db.doc(prefix+"attendance_days/"+dayId(yearId,sectionId,date));

  async function authority(){
   const [section,year]=await Promise.all([sectionRef.get(),yearRef.get()]);
   if(!section.exists||section.data().schoolId!==ctx.schoolId||section.data().status!=="active")
    deny("not-found","This advisory section is unavailable.");
   if(!year.exists||year.data().schoolId!==ctx.schoolId||year.data().status!=="active")
    deny("not-found","This academic year is unavailable.");
   const start=String(year.data().startDate||""),end=String(year.data().endDate||"");
   if(start&&date<start||end&&date>end)deny("failed-precondition","Attendance date is outside this academic year.");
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
   const read=ref=>tx?tx.get(ref):ref.get();
   const [registrationSnap,enrollmentSnap]=await Promise.all([
    read(db.collection(prefix+"student_registrations").where("sectionId","==",sectionId).limit(201)),
    read(db.collection(prefix+"enrollments").where("sectionId","==",sectionId).limit(501))
   ]);
   if(registrationSnap.size===201||enrollmentSnap.size===501)
    deny("resource-exhausted","This advisory roster requires pagination before attendance can be saved.");
   const registrations=registrationSnap.docs.filter(doc=>{
    const row=doc.data();return row.schoolId===ctx.schoolId&&row.status==="active"&&row.yearId===yearId;
   });
   const regByPerson=new Map(registrations.map(doc=>[doc.data().personId,doc.data()]));
   const fallback=new Set(enrollmentSnap.docs.filter(doc=>{
    const row=doc.data();return row.schoolId===ctx.schoolId&&row.status==="active"&&row.yearId===yearId;
   }).map(doc=>doc.data().personId).filter(Boolean));
   const ids=regByPerson.size?[...regByPerson.keys()]:[...fallback];
   if(ids.length>200)deny("resource-exhausted","This advisory roster exceeds 200 students.");
   const people=await Promise.all(ids.map(id=>read(db.doc(prefix+"people/"+checkId(id,"Person ID",128)))));
   return people.map((person,index)=>{
    const personId=ids[index],reg=regByPerson.get(personId)||{},data=person.exists?person.data():null;
    return {
     personId,name:data&&data.schoolId===ctx.schoolId?String(data.displayName||reg.displayName||"Student"):String(reg.displayName||"Student"),
     studentNumber:String(reg.studentNumber||"")
    };
   }).sort((a,b)=>a.name.localeCompare(b.name,undefined,{sensitivity:"base"}));
  }

  const scope=await authority(),students=await roster();
  if(input.action==="section_day"){
   const day=await dayRef.get(),data=day.exists?day.data():null;
   if(data&&(data.schoolId!==ctx.schoolId||data.sectionId!==sectionId||data.yearId!==yearId||data.date!==date))
    deny("permission-denied","Attendance record ownership changed.");
   const stored=data&&data.entries&&typeof data.entries==="object"?data.entries:{};
   const historicalPeople=new Map();
   if(data){
    const ids=Object.keys(stored).filter(id=>!Object.hasOwn(data.rosterSnapshot||{},id)&&!students.some(row=>row.personId===id));
    if(ids.length>220)deny("resource-exhausted","Saved attendance roster exceeds the supported size.");
    const people=await Promise.all(ids.map(id=>db.doc(prefix+"people/"+checkId(id,"Person ID",128)).get()));
    for(const person of people)if(person.exists&&person.data().schoolId===ctx.schoolId&&person.data().kind==="student")
     historicalPeople.set(person.id,{name:person.data().displayName,studentNumber:person.data().studentNumber});
   }
   return {
    schoolId:ctx.schoolId,sectionId,sectionName:String(scope.section.name||sectionId),
    yearId,yearName:String(scope.year.name||yearId),date,revision:data?Number(data.revision)||1:0,
    students:data?savedAttendanceRows(data,students,historicalPeople):students.map(student=>({
     ...student,status:STATUSES.has(stored[student.personId]?.status)?stored[student.personId].status:"unmarked",
     note:short(stored[student.personId]?.note,240)
    })),
    rosterChanged:Boolean(data&&savedRosterChanged(stored,students)),
    updatedAt:data?.updatedAt?.toMillis?.()||null,updatedByUid:data?.updatedByUid||null
   };
  }

  if(input.action==="save_section_day"){
   const expected=Number(input.expectedRevision);
   if(!Number.isInteger(expected)||expected<0)deny("invalid-argument","Current attendance revision is required.");
   const allowed=new Set(students.map(row=>row.personId)),entries=cleanEntries(input.entries,allowed);
   const auditRef=db.collection(prefix+"attendance_audit").doc();let result;
   await db.runTransaction(async tx=>{
    // Re-check institutional and adviser authority inside the write transaction.
    const [section,year,current]=await Promise.all([tx.get(sectionRef),tx.get(yearRef),tx.get(dayRef)]);
    if(!section.exists||section.data().schoolId!==ctx.schoolId||section.data().status!=="active"||
       !year.exists||year.data().schoolId!==ctx.schoolId||year.data().status!=="active")
     deny("failed-precondition","The advisory section or school year changed before attendance was saved.");
    if(!admin){
     const adviser=await tx.get(db.doc(prefix+"section_advisers/"+rowKey(yearId,sectionId,ctx.uid)));
     if(!adviser.exists||adviser.data().schoolId!==ctx.schoolId||adviser.data().status!=="active"||
        adviser.data().teacherUid!==ctx.uid||adviser.data().sectionId!==sectionId||adviser.data().yearId!==yearId)
      deny("permission-denied","Your adviser assignment changed before attendance was saved.");
    }
    const latest=await roster(tx),latestIds=new Set(latest.map(row=>row.personId));
    const start=String(year.data().startDate||""),end=String(year.data().endDate||"");
    if(start&&date<start||end&&date>end)deny("failed-precondition","Attendance date is outside this academic year.");
    const prior=current.exists?current.data():null,revision=prior?Number(prior.revision)||1:0;
    assertRosterForSave(allowed,latestIds,entries,prior);
    if(revision!==expected)deny("failed-precondition","A newer attendance revision exists. Reload the day before saving.");
    const now=FieldValue.serverTimestamp(),nextRevision=revision+1;
    const rosterSnapshot=Object.fromEntries(latest.map(row=>[row.personId,{name:short(row.name,140),studentNumber:short(row.studentNumber,80)}]));
    const values={schoolId:ctx.schoolId,sectionId,yearId,date,entries,rosterSnapshot:prior?.rosterSnapshot||rosterSnapshot,revision:nextRevision,
     updatedByUid:ctx.uid,updatedAt:now,status:"active"};
    if(current.exists){
     if(prior.schoolId!==ctx.schoolId||prior.sectionId!==sectionId||prior.yearId!==yearId||prior.date!==date)
      deny("permission-denied","Attendance record ownership changed.");
     tx.create(dayRef.collection("revisions").doc(String(revision)),{...prior,archivedRevisionAt:now});
     tx.update(dayRef,values);
    }else tx.create(dayRef,{...values,createdByUid:ctx.uid,createdAt:now});
    const counts={present:0,late:0,absent:0,excused:0,unmarked:0};
    for(const student of students){
     const state=entries[student.personId]?.status||"unmarked";counts[state]++;
    }
    tx.create(auditRef,{schoolId:ctx.schoolId,actorUid:ctx.uid,action:"advisory_attendance_saved",
     sectionId,yearId,date,revision:nextRevision,counts,createdAt:now});
    result={sectionId,yearId,date,revision:nextRevision,counts};
   });
   return result;
  }

  deny("invalid-argument","Unknown attendance operation.");
 };
}
module.exports={createSchoolAttendanceService,assertRosterForSave,savedAttendanceRows,savedRosterChanged};
