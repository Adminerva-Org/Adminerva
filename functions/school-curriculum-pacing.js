"use strict";
/** Read-time curriculum pacing. No inference of delivery, attendance or mastery. */
const DAY=86400000;
const key=c=>JSON.stringify([c.unitId,c.code]);
function ms(date){
 if(typeof date!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(date))return null;
 const value=Date.parse(date+"T00:00:00Z");return Number.isFinite(value)&&new Date(value).toISOString().slice(0,10)===date?value:null;
}
const iso=value=>new Date(value).toISOString().slice(0,10);
function deadline(unit,period,anchorWeek=1){
 const start=ms(period?.startDate),end=ms(period?.endDate);
 if(start===null||end===null||end<start)return null;
 if(unit.targetDate){const date=ms(unit.targetDate);return date!==null&&date>=start&&date<=end?unit.targetDate:null;}
 if(!Number.isSafeInteger(anchorWeek)||unit.week<anchorWeek)return null;
 const first=start+(unit.week-anchorWeek)*7*DAY;
 if(first>end)return null;
 return iso(Math.min(end,first+6*DAY));
}
function pacingReport(publication,records,{schoolId,offeringId,period,today,detail=true}){
 const units=publication.content.units||[],anchor=publication.content.pacingStartWeek??1,allowed=new Set(units.flatMap(u=>u.competencies.map(c=>key({unitId:u.unitId,code:c.code}))));
 const rows=records.filter(r=>r.schoolId===schoolId&&r.offeringId===offeringId&&ms(r.date)!==null&&r.date<=today&&r.status!=="voided");
 const current=r=>r.alignment?.mapId===publication.mapId&&r.alignment?.version===publication.version;
 const reports=new Map(),covered=new Set();
 for(const r of rows){
  if(!current(r)||!["conducted","partial"].includes(r.status))continue;
  for(const c of r.delivered||[]){const k=key(c);if(!allowed.has(k))continue;covered.add(k);
   const dates=reports.get(k)||[];dates.push(r.date+"T"+r.startTime);reports.set(k,dates);}
 }
 const totals={total:allowed.size,reported:covered.size,pastDue:0,pastDueReported:0,pastDueMissing:0,dueTodayMissing:0,upcoming:0,unscheduled:0};
 const breakdown=units.map(u=>{
  const targetDate=deadline(u,period,anchor),items=u.competencies.map(c=>({unitId:u.unitId,code:c.code,description:c.description,reported:covered.has(key({unitId:u.unitId,code:c.code}))}));
  const reported=items.filter(c=>c.reported).length,missing=items.length-reported;
  if(!targetDate)totals.unscheduled+=items.length;
  else if(targetDate<today){totals.pastDue+=items.length;totals.pastDueReported+=reported;totals.pastDueMissing+=missing;}
  else if(targetDate===today)totals.dueTodayMissing+=missing;
  else totals.upcoming+=items.length;
  return {unitId:u.unitId,week:u.week,title:u.title,targetDate,targetSource:u.targetDate?"explicit":"calendar_week",total:items.length,reported,missing,status:missing===0?"reported":!targetDate?"no_target":targetDate<today?"past_target":targetDate===today?"due_today":"upcoming",...(detail?{missingCompetencies:items.filter(c=>!c.reported).map(({code,description})=>({code,description}))}:{})};
 });
 const interruptions=rows.filter(r=>["not_conducted","rescheduled","partial"].includes(r.status));
 const followUps=interruptions.map(r=>{
  const planned=Array.isArray(r.planned)?r.planned:null,delivered=new Set((r.delivered||[]).map(key));
  const missing=planned?.filter(c=>!delivered.has(key(c)))||[];
  const comparable=current(r)&&planned!==null&&planned.length>0&&planned.every(c=>allowed.has(key(c)));
  const outstanding=comparable?missing.filter(c=>!(reports.get(key(c))||[]).some(d=>d>r.date+"T"+r.startTime)):null;
  const state=!comparable?"unlinked_or_older_version":outstanding.length?"not_yet_reported":missing.length?"subsequently_reported":"no_unreported_linked_competencies";
  return {date:r.date,startTime:r.startTime,status:r.status,followUpDate:r.followUpDate||null,state,outstandingCount:outstanding?.length??null,outstandingCodes:outstanding?.map(c=>c.code)||[],followUpPastDate:state==="not_yet_reported"&&Boolean(r.followUpDate&&r.followUpDate<today)};
 });
 const counts={interruptions:interruptions.length,unreportedFollowUps:followUps.filter(r=>r.state==="not_yet_reported").length,pastProposedDate:followUps.filter(r=>r.followUpPastDate).length,unlinkedInterruptions:followUps.filter(r=>r.state==="unlinked_or_older_version").length,subsequentlyReported:followUps.filter(r=>r.state==="subsequently_reported").length};
 return {asOf:today,pacingStartWeek:anchor,periodStart:period.startDate||null,periodEnd:period.endDate||null,totals,counts,recordCount:rows.length,olderVersionMeetings:rows.filter(r=>r.alignment?.mapId===publication.mapId&&r.alignment.version!==publication.version).length,unmappedMeetings:rows.filter(r=>!r.alignment||r.alignment.mapId!==publication.mapId).length,...(detail?{units:breakdown,followUps:followUps.sort((a,b)=>b.date.localeCompare(a.date)||b.startTime.localeCompare(a.startTime)).slice(0,100),followUpsLimited:followUps.length>100}:{})};
}
module.exports={deadline,pacingReport,validDate:value=>ms(value)!==null};
