/** Browser-only curriculum exchange and preflight. The schoolPlanning transaction remains authoritative. */
const fail=message=>{throw new Error(message);};
const bounded=(value,max,label,required=false)=>{
 if(typeof value!=="string"||value.length>max||required&&!value.trim())fail(label+" is missing or exceeds "+max+" characters.");
 return value.trim();
};
const flatten=value=>value.replace(/\r\n?|\n/g," ");
export function competencyLines(competencies=[]){
 return competencies.map(c=>c.code+" | "+flatten(c.description)).join("\n");
}
export function parseCompetencies(value,original=[]){
 if(value===competencyLines(original))return original.map(c=>({code:c.code,description:c.description}));
 return value.split(/\r\n?|\n/).filter(line=>line.trim()).map((line,index)=>{
  const untouched=original.find(c=>line===c.code+" | "+flatten(c.description));
  if(untouched)return {code:untouched.code,description:untouched.description};
  const separators=[line.indexOf("\t"),line.indexOf("|")].filter(i=>i>=0),i=separators.length?Math.min(...separators):-1;
  if(i<1)fail("Competency row "+(index+1)+": enter code and wording separated by a tab or |.");
  return {code:bounded(line.slice(0,i).trim(),100,"Competency code",true),description:bounded(line.slice(i+1).trim(),2000,"Competency wording",true)};
 });
}
const week=(value,label)=>{
 if(!Number.isSafeInteger(value)||value<1||value>60)fail(label+" must be 1–60.");
 return value;
};
const validDate=value=>{
 if(!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
 const d=new Date(value+"T00:00:00Z");return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===value;
};
export function validateDraft(input,{publish=false}={}){
 if(!input||!Array.isArray(input.units)||input.units.length>60||publish&&!input.units.length)fail("Include "+(publish?"1–60":"up to 60")+" units.");
 const ids=new Set(),codes=new Map();
 const draft={title:bounded(input.title,180,"Map title",true),source:bounded(input.source??"",1000,"Official source",publish),pacingStartWeek:week(input.pacingStartWeek??1,"First pacing week"),units:input.units.map((u,index)=>{
  const prefix="Unit "+(index+1)+": ";
  if(!u||typeof u.unitId!=="string"||!/^[-A-Za-z0-9_]{1,330}$/.test(u.unitId)||ids.has(u.unitId))fail(prefix+"missing or duplicate unit identifier.");
  ids.add(u.unitId);
  if(!Array.isArray(u.competencies)||u.competencies.length>40||publish&&!u.competencies.length)fail(prefix+"include "+(publish?"1–40":"up to 40")+" competencies.");
  if(u.targetDate!=null&&u.targetDate!==""&&(typeof u.targetDate!=="string"||!validDate(u.targetDate)))fail(prefix+"invalid target date.");
  const local=new Set();
  return {unitId:u.unitId,week:week(u.week,prefix+"week"),...(u.targetDate?{targetDate:u.targetDate}:{}),title:bounded(u.title,180,prefix+"title",true),contentStandard:bounded(u.contentStandard??"",4000,prefix+"content standard"),performanceStandard:bounded(u.performanceStandard??"",4000,prefix+"performance standard"),competencies:u.competencies.map(c=>{
   const code=bounded(c?.code,100,prefix+"competency code",true),description=bounded(c?.description,2000,prefix+"competency wording",true),key=code.toLowerCase();
   if(local.has(key))fail(prefix+"duplicate competency code "+code+".");
   if(codes.has(key)&&codes.get(key)!==description)fail(prefix+"conflicting wording for competency "+code+".");
   local.add(key);codes.set(key,description);return {code,description};
  })};
 }).sort((a,b)=>a.week-b.week)};
 if(new TextEncoder().encode(JSON.stringify(draft)).length>300000)fail("Curriculum map exceeds 300 KB.");
 return draft;
}
export function summarizeDraft(draft){
 const count=draft.units.reduce((sum,u)=>sum+u.competencies.length,0);
 return {units:draft.units.length,occurrences:count,uniqueCodes:new Set(draft.units.flatMap(u=>u.competencies.map(c=>c.code.toLowerCase()))).size};
}
export function encodeExchange(content,context=""){
 return JSON.stringify({format:"adminerva-curriculum-map",version:1,context:String(context).slice(0,1000),content:validateDraft(content)},null,2);
}
export function decodeExchange(value){
 if(typeof value!=="string"||new TextEncoder().encode(value).length>1000000)fail("Import must be a curriculum JSON file no larger than 1 MB.");
 let data;try{data=JSON.parse(value);}catch{fail("Invalid JSON. Use an exported curriculum map or the downloadable template.");}
 if(data?.format!=="adminerva-curriculum-map"||data.version!==1)fail("Unsupported curriculum exchange format.");
 return {context:typeof data.context==="string"?data.context.slice(0,1000):"",content:validateDraft(data.content)};
}
export function filterAcademicOptions(options,query,selected=""){
 const tokens=String(query||"").toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
 return options.filter(o=>o.offeringId===selected||tokens.every(token=>String(o.label||"").toLocaleLowerCase().includes(token)));
}

/** Rollover copies only map content. Never shift dates or create a publication implicitly. */
export function prepareRollover(content,{clearDates=true}={}){
 const draft=validateDraft(content),removedDates=clearDates?draft.units.filter(u=>u.targetDate).length:0;
 if(clearDates)for(const unit of draft.units)delete unit.targetDate;
 return {content:draft,removedDates};
}
export function matchesReview(record,query){
 const label=[record.title,record.ownerName,record.lessonSummary?.subject,record.lessonSummary?.year,record.lessonSummary?.term,record.lessonSummary?.week].filter(Boolean).join(" ").toLocaleLowerCase();
 return String(query||"").toLocaleLowerCase().trim().split(/\s+/).filter(Boolean).every(token=>label.includes(token));
}
export function coverageRatio(reported,total){
 return Number.isSafeInteger(reported)&&Number.isSafeInteger(total)&&total>0&&reported>=0&&reported<=total?{reported,total,percent:Math.round(reported/total*100)}:null;
}

export const CSV_COLUMNS=["unit_id","week","unit_title","target_date","content_standard","performance_standard","competency_code","competency_description"];
export function parseCurriculumCsv(value,metadata){
 if(typeof value!=="string"||new TextEncoder().encode(value).length>1000000)fail("CSV must be no larger than 1 MB.");
 value=value.replace(/^\uFEFF/,"");
 const rows=[];let row=[],field="",quoted=false,closed=false;
 const push=()=>{row.push(field);field="";closed=false;};
 const finish=()=>{push();if(row.some(v=>v.trim()))rows.push(row);row=[];if(rows.length>2401)fail("CSV exceeds 2,400 competency rows.");};
 for(let i=0;i<value.length;i++){
  const c=value[i];
  if(quoted){if(c==='"'){if(value[i+1]==='"'){field+='"';i++;}else{quoted=false;closed=true;}}else field+=c;continue;}
  if(c===","){push();continue;}
  if(c==="\r"||c==="\n"){if(c==="\r"&&value[i+1]==="\n")i++;finish();continue;}
  if(closed)fail("Unexpected text after quoted CSV field.");
  if(c==='"'){if(field)fail("Unexpected quote in CSV field.");quoted=true;}else field+=c;
 }
 if(quoted)fail("Unclosed quoted CSV field.");if(field||row.length||closed)finish();
 const header=rows.shift();if(!header||header.length!==CSV_COLUMNS.length||header.some((v,i)=>v.trim()!==CSV_COLUMNS[i]))fail("Use the curriculum CSV template with the exact column headers.");
 const units=new Map();
 for(const [i,row] of rows.entries()){
  if(row.length!==CSV_COLUMNS.length)fail("CSV row "+(i+2)+": expected eight columns.");
  const [unitId,w,title,targetDate,contentStandard,performanceStandard,code,description]=row;
  const unit={unitId:unitId.trim(),week:Number(w.trim()),title:title.trim(),targetDate:targetDate.trim(),contentStandard:contentStandard.trim(),performanceStandard:performanceStandard.trim()};
  if(!units.has(unit.unitId))units.set(unit.unitId,{...unit,competencies:[]});
  const existing=units.get(unit.unitId);
  if(Object.keys(unit).some(k=>unit[k]!==existing[k]))fail("CSV row "+(i+2)+": inconsistent unit fields for "+unit.unitId+".");
  if(!code.trim()&&!description.trim()){if(existing.competencies.length)fail("CSV row "+(i+2)+": blank competency after existing entries.");continue;}
  existing.competencies.push({code:code.trim(),description:description.trim()});
 }
 if(!units.size)fail("Include at least one curriculum unit.");
 return validateDraft({...metadata,units:[...units.values()]});
}
export function groupCurriculumContexts(options){
 const groups=new Map();
 for(const item of options){
  if(!item.offeringId||![item.programId,item.gradeLevel,item.subjectId,item.yearId,item.termId].every(v=>typeof v==="string"&&v))continue;
  const grade=item.gradeLevel.trim();if(!grade)continue;
  const key=JSON.stringify([item.programId,grade,item.subjectId,item.yearId,item.termId]);
  if(!groups.has(key))groups.set(key,{offeringId:item.offeringId,label:[item.programName,item.gradeLevel,item.subjectName,item.yearName,item.termName].filter(Boolean).join(" · "),key,sectionCount:0,pathwayLabels:[],rosterModes:[]});
  const group=groups.get(key);group.sectionCount++;
  const pathway=String(item.pathway||"").trim();if(pathway&&!group.pathwayLabels.includes(pathway))group.pathwayLabels.push(pathway);
  if(item.rosterMode&&!group.rosterModes.includes(item.rosterMode))group.rosterModes.push(item.rosterMode);
 }
 return [...groups.values()].sort((a,b)=>a.label.localeCompare(b.label));
}

export const READINESS_LABELS={published:"Published",unpublished_changes:"Published · draft changes",draft_only:"Draft only",missing:"No map",unavailable:"Unable to verify",unchecked:"Not checked"};
export function summarizeReadiness(groups,results){
 const counts=Object.fromEntries(Object.keys(READINESS_LABELS).map(k=>[k,0]));
 for(const group of groups){const state=results.get(group.offeringId)?.state||"unchecked";counts[Object.hasOwn(counts,state)?state:"unavailable"]++;}
 return counts;
}
