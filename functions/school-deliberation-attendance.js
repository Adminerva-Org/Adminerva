"use strict";
// Read-only attendance context for deliberation. Reuses the authoritative
// advisory register and calendar; never infers an absence from missing marks.
const {dayId,reportDates,reportPeriod,schoolToday,weeklySchedule,calendarRecord,dayExpectation,expectedCoverage,attendanceExcusal}=require("./school-attendance.js");
const {TenantAccessError}=require("./tenant-access.js");
const deny=(code,message)=>{throw new TenantAccessError(code,message);};
const statuses=new Set(["present","late","absent","excused","unmarked"]);
function projectAttendance({scope,dates,records,calendar,schedule,personIds}){
 const students=Object.fromEntries(personIds.map(id=>[id,{present:0,late:0,absent:0,excused:0,unmarked:0,notOnSavedRoster:0}]));
 const classification=Object.fromEntries(personIds.map(id=>[id,{expectedMarks:0,unexcusedAbsences:0,unexcusedTardiness:0,excusedAbsences:0,excusedTardiness:0,unknownAbsences:0,unknownTardiness:0,legacyExcused:0}]));
 const days=[],expectations={},bindings=[];let unverifiedClosures=0;
 for(let i=0;i<dates.length;i++){
  const date=dates[i],doc=records[i],closure=calendar[i],expected=dayExpectation(date,schedule,closure);
  expectations[date]=expected;
  if(!doc.exists){bindings.push([date,0,closure.revision,expected]);continue;}
  const row=doc.data(),type=row.dayType??"instruction";
  if(row.schoolId!==scope.schoolId||row.yearId!==scope.yearId||row.sectionId!==scope.sectionId||row.date!==date||row.status!=="active"||!Number.isSafeInteger(row.revision)||row.revision<1||!["instruction","holiday","suspension"].includes(type)||!row.entries||typeof row.entries!=="object"||Array.isArray(row.entries)||Object.keys(row.entries).length>220||Object.values(row.entries).some(e=>!statuses.has(e?.status)))deny("data-loss","Saved attendance requires reconciliation.");
  const marks=Object.entries(row.entries).map(([personId,e])=>({personId,status:e.status}));
  days.push({date,dayType:type,students:marks});
  bindings.push([date,row.revision,closure.revision,expected]);
  if(type!=="instruction"&&closure.type==="instruction"&&expected!=="not_expected")unverifiedClosures++;
  if(type!=="instruction"||closure.type!=="instruction")continue;
  if(expected==="expected")for(const id of personIds){const entry=Object.hasOwn(row.entries,id)?row.entries[id]:null,r=classification[id];if(!entry||entry.status==="unmarked")continue;r.expectedMarks++;const excusal=attendanceExcusal(entry);if(entry.status==="absent"){if(excusal==="unexcused")r.unexcusedAbsences++;else if(excusal==="excused")r.excusedAbsences++;else r.unknownAbsences++;}else if(entry.status==="late"){if(excusal==="unexcused")r.unexcusedTardiness++;else if(excusal==="excused")r.excusedTardiness++;else r.unknownTardiness++;}else if(entry.status==="excused"){r.excusedAbsences++;r.legacyExcused++;}}
  for(const id of personIds){const mark=Object.prototype.hasOwnProperty.call(row.entries,id)?row.entries[id].status:null;if(mark===null)students[id].notOnSavedRoster++;else students[id][mark]++;}
 }
 return {state:"available",through:dates.at(-1)||null,coverage:expectedCoverage(dates,days,expectations),students,classification,bindings,unverifiedClosures,scheduleRevision:schedule.revision};
}
async function readDeliberationAttendance({db,tx,prefix,scope,year,term,personIds}){
 if(!reportPeriod(term,year))return {state:"period_dates_unavailable",through:null,coverage:null,students:{},classification:{},bindings:[],scheduleRevision:null};
 const [profile,scheduleDoc]=await Promise.all([tx.get(db.doc(prefix+"configuration/profile")),tx.get(db.doc(prefix+"configuration/attendance_weekly_schedule"))]);
 const today=schoolToday(profile.data()?.timezone),dates=reportDates(term.startDate,term.endDate,today);
 const schedule=weeklySchedule(scheduleDoc,scope.schoolId),records=[],calendar=[];
 for(let offset=0;offset<dates.length;offset+=40){
  const batch=dates.slice(offset,offset+40);
  const [days,closures]=await Promise.all([Promise.all(batch.map(d=>tx.get(db.doc(prefix+"attendance_days/"+dayId(scope.yearId,scope.sectionId,d))))),Promise.all(batch.map(d=>tx.get(db.doc(prefix+"attendance_calendar/"+d))))]);
  records.push(...days);calendar.push(...closures.map((d,i)=>calendarRecord(d,scope.schoolId,batch[i])));
 }
 return {...projectAttendance({scope,dates,records,calendar,schedule,personIds}),timezone:profile.data()?.schoolId===scope.schoolId?profile.data()?.timezone||null:null};
}
// Counts may be previewed, but policy interpretation and activation remain separate.
// Expected-day completeness is conservative: no inferred zero, no missing roster,
// no off-schedule or contradictory calendar marks, no partial period.
function conductAttendanceReadiness(attendance,personId,periodEndDate){
 const c=attendance?.coverage,r=attendance?.classification?.[personId];
 const coverageReady=Boolean(attendance?.state==="available"&&typeof periodEndDate==="string"&&attendance.through===periodEndDate&&c&&Number.isSafeInteger(c.expected)&&c.expected>0&&c.recorded===c.expected&&["missing","incomplete","unknown","recordedOutsideSchedule","conflicts"].every(k=>c[k]===0)&&r&&r.expectedMarks===c.expected);
 return {coverageReady,legacyExcused:r?.legacyExcused??null,unknownAbsences:r?.unknownAbsences??null,unknownTardiness:r?.unknownTardiness??null,unexcused_absences:{complete:coverageReady&&r.unknownAbsences===0,value:coverageReady&&r.unknownAbsences===0?r.unexcusedAbsences:null},unexcused_tardiness:{complete:coverageReady&&r.unknownTardiness===0,value:coverageReady&&r.unknownTardiness===0?r.unexcusedTardiness:null},excusedAbsences:r?.excusedAbsences??null,excusedTardiness:r?.excusedTardiness??null};
}
module.exports={projectAttendance,readDeliberationAttendance,conductAttendanceReadiness};
