"use strict";
// Read-only attendance context for deliberation. Reuses the authoritative
// advisory register and calendar; never infers an absence from missing marks.
const {dayId,reportDates,reportPeriod,schoolToday,weeklySchedule,calendarRecord,dayExpectation,expectedCoverage}=require("./school-attendance.js");
const {TenantAccessError}=require("./tenant-access.js");
const deny=(code,message)=>{throw new TenantAccessError(code,message);};
const statuses=new Set(["present","late","absent","excused","unmarked"]);
function projectAttendance({scope,dates,records,calendar,schedule,personIds}){
 const students=Object.fromEntries(personIds.map(id=>[id,{present:0,late:0,absent:0,excused:0,unmarked:0,notOnSavedRoster:0}]));
 const days=[],expectations={},bindings=[];
 for(let i=0;i<dates.length;i++){
  const date=dates[i],doc=records[i],closure=calendar[i],expected=dayExpectation(date,schedule,closure);
  expectations[date]=expected;
  if(!doc.exists){bindings.push([date,0,closure.revision,expected]);continue;}
  const row=doc.data(),type=row.dayType??"instruction";
  if(row.schoolId!==scope.schoolId||row.yearId!==scope.yearId||row.sectionId!==scope.sectionId||row.date!==date||row.status!=="active"||!Number.isSafeInteger(row.revision)||row.revision<1||!["instruction","holiday","suspension"].includes(type)||!row.entries||typeof row.entries!=="object"||Array.isArray(row.entries)||Object.keys(row.entries).length>220||Object.values(row.entries).some(e=>!statuses.has(e?.status)))deny("data-loss","Saved attendance requires reconciliation.");
  const marks=Object.entries(row.entries).map(([personId,e])=>({personId,status:e.status}));
  days.push({date,dayType:type,students:marks});
  bindings.push([date,row.revision,closure.revision,expected]);
  if(type!=="instruction"||closure.type!=="instruction")continue;
  for(const id of personIds){const mark=Object.prototype.hasOwnProperty.call(row.entries,id)?row.entries[id].status:null;if(mark===null)students[id].notOnSavedRoster++;else students[id][mark]++;}
 }
 return {state:"available",through:dates.at(-1)||null,coverage:expectedCoverage(dates,days,expectations),students,bindings,scheduleRevision:schedule.revision};
}
async function readDeliberationAttendance({db,tx,prefix,scope,year,term,personIds}){
 if(!reportPeriod(term,year))return {state:"period_dates_unavailable",through:null,coverage:null,students:{},bindings:[],scheduleRevision:null};
 const [profile,scheduleDoc]=await Promise.all([tx.get(db.doc(prefix+"configuration/profile")),tx.get(db.doc(prefix+"configuration/attendance_weekly_schedule"))]);
 const today=schoolToday(profile.data()?.timezone),dates=reportDates(term.startDate,term.endDate,today);
 const schedule=weeklySchedule(scheduleDoc,scope.schoolId),records=[],calendar=[];
 for(let offset=0;offset<dates.length;offset+=40){
  const batch=dates.slice(offset,offset+40);
  const [days,closures]=await Promise.all([Promise.all(batch.map(d=>tx.get(db.doc(prefix+"attendance_days/"+dayId(scope.yearId,scope.sectionId,d))))),Promise.all(batch.map(d=>tx.get(db.doc(prefix+"attendance_calendar/"+d))))]);
  records.push(...days);calendar.push(...closures.map((d,i)=>calendarRecord(d,scope.schoolId,batch[i])));
 }
 return projectAttendance({scope,dates,records,calendar,schedule,personIds});
}
module.exports={projectAttendance,readDeliberationAttendance};
