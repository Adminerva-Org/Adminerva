"use strict";
// Section / academic-period uniform guidance. Draft only, no disciplinary effect.
const DAYS=["mon","tue","wed","thu","fri","sat","sun"];
function validDate(value){
 if(typeof value!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
 const date=new Date(value+"T00:00:00Z");return Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===value;
}
function label(value,max,empty=false){
 if(typeof value!=="string"||value.length>max||/[\x00-\x1f\x7f]/.test(value)||(!empty&&!value.trim()))throw Error("Invalid uniform guidance text.");
 return value.trim();
}
function verifyUniformScope({schoolId,yearId,termId,sectionId,year,term,section,program}){
 if(![year,term,section,program].every(r=>r&&r.schoolId===schoolId&&r.status==="active")||
  year.id!==yearId||term.id!==termId||section.id!==sectionId||term.yearId!==yearId||
  !term.programId||section.programId!==term.programId||program.id!==term.programId)
  throw Error("Academic scope is not verified.");
 return {schoolId,yearId,termId,sectionId,startDate:term.startDate||null,endDate:term.endDate||null};
}
function withinTerm(date,scope){return validDate(scope.startDate)&&validDate(scope.endDate)&&date>=scope.startDate&&date<=scope.endDate;}
function normalizeUniformDraft(input,scope,{allowHistoricalBounds=false}={}){
 if(!input||typeof input!=="object"||Array.isArray(input)||!input.weekdays||typeof input.weekdays!=="object"||Array.isArray(input.weekdays)||!Array.isArray(input.overrides)||input.overrides.length>60)
  throw Error("Invalid uniform schedule.");
 if(Object.keys(input.weekdays).some(k=>!DAYS.includes(k)))throw Error("Invalid weekday.");
 const weekdays={};for(const day of DAYS){const value=label(input.weekdays[day]??"",120,true);if(value)weekdays[day]=value;}
 const seen=new Set();
 const overrides=input.overrides.map(o=>{
  if(!o||!validDate(o.date)||(!allowHistoricalBounds&&!withinTerm(o.date,scope))||seen.has(o.date))
   throw Error("Override date must be unique and within the verified term dates.");
  seen.add(o.date);return {date:o.date,label:label(o.label,120),reason:label(o.reason,240)};
 }).sort((a,b)=>a.date.localeCompare(b.date));
 return {weekdays,overrides,sourceReference:label(input.sourceReference??"",240,true)};
}
function projectUniformDraft(row,scope){
 const {schoolId,yearId,termId,sectionId}=scope;
 if(!row)return {schoolId,yearId,termId,sectionId,revision:0,state:"draft",settings:null,outOfBoundsDates:[]};
 if(row.schoolId!==schoolId||row.yearId!==yearId||row.termId!==termId||row.sectionId!==sectionId||row.state!=="draft"||!Number.isSafeInteger(row.revision)||row.revision<1)
  throw Error("Uniform draft ownership or revision mismatch.");
 const settings=normalizeUniformDraft(row.settings,scope,{allowHistoricalBounds:true});
 return {schoolId,yearId,termId,sectionId,revision:row.revision,state:"draft",settings,outOfBoundsDates:settings.overrides.filter(o=>!withinTerm(o.date,scope)).map(o=>o.date)};
}
module.exports={verifyUniformScope,normalizeUniformDraft,projectUniformDraft};
