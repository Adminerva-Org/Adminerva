"use strict";
// Read-only coverage projection, not a statutory grade computation or form.
// Group by canonical year, program and registered grade level, not display labels.
const TYPES=new Set(["quarter","semester","trimester","term","custom"]);
function levelFamily(value){
 const match=/^(?:grade\s*)?([1-9]|1[0-2])$/i.exec(String(value||"").trim());
 if(!match)return "review_required";
 const grade=Number(match[1]);return grade<=6?"elementary":grade<=10?"junior_high":"senior_high";
}
function periodCoverage({schoolId,registrations,terms,rows}){
 const issues=[],groups=new Map(),validId=v=>typeof v==="string"&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(v);
 const groupKey=(year,program,grade)=>JSON.stringify([year,program,grade]);
 for(const reg of registrations){
  if(reg.schoolId!==schoolId||!["active","ended"].includes(reg.status)||![reg.yearId,reg.programId,reg.termId].every(validId)){
   issues.push("An official registration has unresolved academic period coordinates.");continue;
  }
  const gradeLevel=String(reg.gradeLevel||"").trim(),key=groupKey(reg.yearId,reg.programId,gradeLevel);
  if(!groups.has(key))groups.set(key,{yearId:reg.yearId,programId:reg.programId,gradeLevel,formFamily:levelFamily(gradeLevel),registrations:[]});
  groups.get(key).registrations.push(reg);
 }
 const result=[];
 for(const group of groups.values()){
  const {yearId,programId,gradeLevel,formFamily}=group,context=yearId+" / "+programId+" / Grade "+(gradeLevel||"unknown");
  if(formFamily==="review_required")issues.push(context+": select the applicable non-standard level/form.");
  const owned=terms.filter(term=>term.yearId===yearId&&term.programId===programId);
  const usedIds=new Set(group.registrations.map(reg=>reg.termId));
  const expected=owned.filter(term=>term.schoolId===schoolId&&(term.status==="active"||usedIds.has(term.termId)));
  const valid=term=>validId(term.termId)&&TYPES.has(term.periodType)&&Number.isSafeInteger(term.sequence)&&term.sequence>=1&&term.sequence<=12&&["active","archived","inactive"].includes(term.status);
  const slots=new Map(),seenIds=new Set(),mapped=[];
  for(const term of expected){
   if(!valid(term)||seenIds.has(term.termId)){issues.push(context+": an academic period has invalid or duplicate configuration.");continue;}
   seenIds.add(term.termId);
   if(slots.has(term.sequence))issues.push(context+": multiple periods share sequence "+term.sequence+". Review the academic configuration.");
   slots.set(term.sequence,term.termId);
   const regs=group.registrations.filter(reg=>reg.termId===term.termId),ids=new Set(regs.map(reg=>reg.registrationId));
   const evidence=rows.filter(row=>ids.has(row.registrationId)&&row.yearId===yearId&&row.termId===term.termId);
   const released=evidence.filter(row=>row.state==="released").length;
   const state=!regs.length?"no_registration":!evidence.length?"no_class_evidence":released===evidence.length?"released_evidence":"incomplete_evidence";
   if(state!=="released_evidence")issues.push(context+": "+(term.name||term.termId)+" — "+state.replaceAll("_"," ")+".");
   if(regs.filter(reg=>reg.status==="active").length>1)issues.push(context+": multiple active registrations in "+(term.name||term.termId)+".");
   mapped.push({termId:term.termId,label:term.name||term.termId,periodType:term.periodType,sequence:term.sequence,configurationStatus:term.status,registrationCount:regs.length,classResultCount:evidence.length,releasedCount:released,state});
  }
  for(const termId of usedIds)if(!seenIds.has(termId))issues.push(context+": a registered period is missing or has unresolved configuration.");
  const types=[...new Set(mapped.map(term=>term.periodType))];
  if(types.length!==1||types.some(type=>["term","custom"].includes(type)))issues.push(context+": explicit form-period mapping requires review; do not infer a reporting slot from a name.");
  const ordered=[...slots.keys()].sort((a,b)=>a-b);
  if(ordered.some((seq,index)=>seq!==index+1))issues.push(context+": academic period sequence has gaps.");
  result.push({yearId,programId,gradeLevel,formFamily,periods:mapped.sort((a,b)=>a.sequence-b.sequence||a.termId.localeCompare(b.termId))});
 }
 return {groups:result.sort((a,b)=>a.yearId.localeCompare(b.yearId)||a.programId.localeCompare(b.programId)||a.gradeLevel.localeCompare(b.gradeLevel)),issues:[...new Set(issues)],officialPeriodMappingVerified:false};
}
function formReadiness({mode,yearId,periods,sourceComplete,lrnVerified,profile,person,externalRecords}){
 const blockers=[...periods.issues];
 if(!sourceComplete)blockers.push("Resolve source evidence blockers in the selected scope.");
 if(!lrnVerified)blockers.push("Verify the learner reference number and its active claim.");
 // Structured legal name evidence is independently verified by Student Records;
 // never split display names or manufacture absent values in this projection.
 const birth=person?.birthDate;
 const validBirth=typeof birth==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(birth)&&
  Number.isFinite(Date.parse(birth+"T00:00:00Z"))&&new Date(birth+"T00:00:00Z").toISOString().slice(0,10)===birth;
 if(!validBirth)blockers.push("Birth date requires official identity review.");
 if(!["male","female"].includes(profile?.sex))blockers.push("Recorded sex requires official identity review.");
 if(mode==="sf9"&&periods.groups.length!==1)blockers.push("Select a single reviewed year/program/grade-level report scope.");
 if(mode==="sf10"&&yearId)blockers.push("Selected-year SF10 data is partial, not a complete permanent record.");
 if(mode==="sf10"&&externalRecords.length)blockers.push("Map verified previous-school results to the applicable historical form version without regrading them.");
 if(!periods.groups.length)blockers.push("No verified local academic period grouping is available.");
 return {sourceAndCoverageReady:blockers.length===0,blockers:[...new Set(blockers)],officialFormReady:false,remainingReview:["Structured legal name and institutional identity","Applicable LIS template/version and reviewed reporting-slot mapping","Attendance, conduct and other required form fields","Final subject results and promotion/completion evidence as applicable","Authorized school review and release"]};
}
module.exports={levelFamily,periodCoverage,formReadiness};
