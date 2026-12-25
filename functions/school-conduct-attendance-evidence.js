"use strict";
// Conservative full-period attendance evidence adapter. Only authoritative
// saved marks and a Registrar-attested placement can establish counts.
// No partial-period, transfer, or inferred excusal calculation.
const {createHash}=require("node:crypto");
const {TenantAccessError}=require("./tenant-access.js");
const {conductAttendanceReadiness}=require("./school-deliberation-attendance.js");
const deny=(code,message)=>{throw new TenantAccessError(code,message);};
const id=v=>typeof v==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(v)&&!/^__.*__$/.test(v);
const positive=v=>Number.isSafeInteger(v)&&v>0;
const date=v=>typeof v==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+"T00:00:00Z"))&&new Date(v+"T00:00:00Z").toISOString().slice(0,10)===v;
const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==="object"?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;
const hash=v=>createHash("sha256").update(JSON.stringify(canonical(v))).digest("hex");
function fullPeriodPlacement({scope,personId,registrationId,registration,records,audit,term,year,timezone}){
 const r=registration,p=r?.effectiveDateReview;
 if(!id(personId)||!id(registrationId)||!r||!p||!id(p.reviewId)||!positive(r.revision)||r.status!=="active"||r.personId!==personId||Object.keys(scope).some(k=>r[k]!==scope[k])||!Array.isArray(records)||records.length!==1||records[0]?.id!==registrationId||!date(term?.startDate)||!date(term?.endDate)||!date(year?.startDate)||!date(year?.endDate)||term.startDate<year.startDate||term.endDate>year.endDate||term.startDate>term.endDate||typeof timezone!=="string"||!timezone)return null;
 const span=p.intervals;
 if(p.lifecycleRevision!==r.revision||p.registrationCount!==1||p.startDate!==term.startDate||p.endDate!==term.endDate||p.yearStartDate!==year.startDate||p.yearEndDate!==year.endDate||p.timezone!==timezone||!Array.isArray(span)||span.length!==1||span[0]?.firstDate!==term.startDate||span[0].lastDate!==null)return null;
 const a=audit,change=a?.changes?.[0];
 if(!a||!change||!id(p.attestedByUid)||typeof p.evidenceReference!=="string"||p.evidenceReference.trim().length<3||typeof p.reason!=="string"||p.reason.trim().length<8||a.schoolId!==scope.schoolId||a.personId!==personId||a.yearId!==scope.yearId||a.termId!==scope.termId||a.action!=="placement_effective_dates_attested"||a.startDate!==p.startDate||a.endDate!==p.endDate||a.yearStartDate!==p.yearStartDate||a.yearEndDate!==p.yearEndDate||a.timezone!==timezone||a.actorUid!==p.attestedByUid||a.evidenceReference!==p.evidenceReference||a.reason!==p.reason||!Array.isArray(a.changes)||a.changes.length!==1||change.registrationId!==registrationId||change.lifecycleRevision!==r.revision||!Array.isArray(change.intervals)||change.intervals.length!==1||change.intervals[0]?.firstDate!==span[0].firstDate||change.intervals[0].lastDate!==null)return null;
 return {registrationId,lifecycleRevision:r.revision,reviewId:p.reviewId,startDate:p.startDate,endDate:p.endDate};
}
async function readFullPeriodPlacement({db,tx,prefix,scope,personId,registrationId,registration,term,year,timezone}){
 const review=registration?.effectiveDateReview;if(!id(review?.reviewId))return null;
 const [records,audit]=await Promise.all([tx.get(db.collection(prefix+"student_registrations").where("personId","==",personId).where("yearId","==",scope.yearId).limit(41)),tx.get(db.doc(prefix+"directory_audit/"+review.reviewId))]);
 if(records.size>40||records.docs.some(d=>{const r=d.data();return r.schoolId!==scope.schoolId||r.personId!==personId||r.yearId!==scope.yearId||!id(r.termId);}))return null;
 return fullPeriodPlacement({scope,personId,registrationId,registration,records:records.docs.filter(d=>d.data().termId===scope.termId),audit:audit.data(),term,year,timezone});
}
function attendanceEvidence({scope,personId,registrationId,policy,placement,attendance,periodEndDate}){
 const metrics=[...new Set(policy.rubric.criteria.filter(c=>c.kind==="verified_count").map(c=>c.metric))].sort();
 if(!metrics.length)return null;
 if(policy.zeroCountRule!=="zero_unexcused")deny("failed-precondition","Perfect-attendance rules need an explicit approved excused-event scoring policy.");
 if(!placement||placement.registrationId!==registrationId||placement.endDate!==periodEndDate)deny("failed-precondition","Verified full-period placement is required for conduct counts.");
 const readiness=conductAttendanceReadiness(attendance,personId,periodEndDate);
 const counts=Object.fromEntries(metrics.map(m=>[m,readiness[m]]));
 if(!readiness.coverageReady||!positive(attendance.scheduleRevision)||readiness.legacyExcused!==0||attendance.unverifiedClosures!==0||metrics.some(m=>!counts[m]?.complete||!Number.isSafeInteger(counts[m].value)||counts[m].value<0))deny("failed-precondition","Complete and classify the attendance evidence before conduct scoring.");
 const source={schoolId:scope.schoolId,yearId:scope.yearId,programId:scope.programId,termId:scope.termId,sectionId:scope.sectionId,personId,registrationId,policyRevision:policy.revision,placement,through:attendance.through,scheduleRevision:attendance.scheduleRevision,bindings:attendance.bindings,counts};
 const evidence={...source,digest:hash(source)};
 if(!validAttendanceEvidence(evidence,scope,personId,registrationId,policy))deny("failed-precondition","Attendance revision bindings require reconciliation.");
 return evidence;
}
function validAttendanceEvidence(e,scope,personId,registrationId,policy){
 if(!e||Object.keys(scope).some(k=>e[k]!==scope[k])||e.personId!==personId||e.registrationId!==registrationId||e.policyRevision!==policy.revision||e.placement?.registrationId!==registrationId||!positive(e.placement.lifecycleRevision)||!id(e.placement.reviewId)||!date(e.placement.startDate)||!date(e.placement.endDate)||e.through!==e.placement.endDate||!positive(e.scheduleRevision)||!Array.isArray(e.bindings)||!e.bindings.length||e.bindings.length>366)return false;
 const days=(Date.parse(e.placement.endDate+"T00:00:00Z")-Date.parse(e.placement.startDate+"T00:00:00Z"))/86400000+1;
 if(days!==e.bindings.length||e.bindings.some((b,i)=>!Array.isArray(b)||b.length!==4||!date(b[0])||Date.parse(b[0]+"T00:00:00Z")!==Date.parse(e.placement.startDate+"T00:00:00Z")+i*86400000||!Number.isSafeInteger(b[1])||b[1]<0||!Number.isSafeInteger(b[2])||b[2]<0||!["expected","not_expected","closed"].includes(b[3])||(b[3]==="expected"&&b[1]===0)))return false;
 const metrics=[...new Set(policy.rubric.criteria.filter(c=>c.kind==="verified_count").map(c=>c.metric))].sort();
 if(!metrics.length||policy.zeroCountRule!=="zero_unexcused"||Object.keys(e.counts||{}).sort().join(",")!==metrics.join(",")||metrics.some(m=>e.counts[m]?.complete!==true||!Number.isSafeInteger(e.counts[m].value)||e.counts[m].value<0||e.counts[m].value>e.bindings.filter(b=>b[3]==="expected").length))return false;
 const source={schoolId:scope.schoolId,yearId:scope.yearId,programId:scope.programId,termId:scope.termId,sectionId:scope.sectionId,personId,registrationId,policyRevision:policy.revision,placement:{registrationId,lifecycleRevision:e.placement.lifecycleRevision,reviewId:e.placement.reviewId,startDate:e.placement.startDate,endDate:e.placement.endDate},through:e.through,scheduleRevision:e.scheduleRevision,bindings:e.bindings,counts:Object.fromEntries(metrics.map(m=>[m,{complete:true,value:e.counts[m].value}]))};
 return e.digest===hash(source);
}
module.exports={fullPeriodPlacement,readFullPeriodPlacement,attendanceEvidence,validAttendanceEvidence};
