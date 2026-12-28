/** Private in-memory roster comparison. Input is deliberately TSV, not a generic CSV importer. */
export function parseRosterReviewInput(value){
 if(typeof value!=="string"||value.length>20000)throw Error("Paste at most 50 rows of LRN, student number and optional source name.");
 const lines=value.replace(/\r\n?/g,"\n").split("\n").filter(line=>line.trim());
 if(lines.length&&/^lrn\tstudent number(?:\t(?:name|source name))?$/i.test(lines[0].trim()))lines.shift();
 if(!lines.length||lines.length>50)throw Error("Paste 1–50 student rows.");
 return lines.map((line,i)=>{
  const fields=line.split("\t").map(v=>v.trim());
  if(fields.length<2||fields.length>3||fields[0].length>30||fields[1].length>80||(fields[2]||"").length>160)
   throw Error("Check the tab-separated columns on row "+(i+1)+".");
  return {lrn:fields[0],studentNumber:fields[1],sourceName:fields[2]||""};
 });
}
const safeText=(v,max=160)=>typeof v==="string"?v.slice(0,max):"";
const validId=v=>typeof v==="string"&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(v);
// Catalog is the existing schoolEnrollment read-only projection. Labels are never identity keys.
export function rosterPlacementCatalog(catalog,schoolId){
 if(!validId(schoolId)||catalog?.schoolId!==schoolId)throw Error("School catalog context mismatch.");
 const index=key=>{
  const rows=catalog[key];
  if(!Array.isArray(rows)||rows.length>500)throw Error("Invalid school catalog.");
  const map=new Map();
  for(const row of rows){
   if(!validId(row?.id)||map.has(row.id))throw Error("Invalid school catalog identity.");
   map.set(row.id,row);
  }
  return map;
 };
 const years=index("years"),programs=index("programs"),terms=index("terms"),sections=index("sections");
 const termOptions=[...terms.values()].filter(t=>years.has(t.yearId)&&programs.has(t.programId)).map(t=>({
  id:t.id,yearId:t.yearId,programId:t.programId,label:[years.get(t.yearId).name,programs.get(t.programId).name,t.name].map(v=>safeText(v)).filter(Boolean).join(" · ")||t.id
 }));
 const sectionOptions=[...sections.values()].filter(s=>programs.has(s.programId)).map(s=>({id:s.id,programId:s.programId,label:safeText(s.name)||s.id}));
 // Disambiguate identical human-readable labels without inferring canonical identity.
 const distinctLabels=rows=>{
  const counts=new Map();for(const row of rows)counts.set(row.label,(counts.get(row.label)||0)+1);
  return rows.map(row=>counts.get(row.label)>1?{...row,label:row.label+" ("+row.id+")"}:row);
 };
 return {schoolId,terms:distinctLabels(termOptions),sections:distinctLabels(sectionOptions)};
}
export function resolveRosterPlacementTarget(catalog,termId,sectionId){
 if(!termId&&!sectionId)return null;
 const term=catalog?.terms?.find(t=>t.id===termId),section=catalog?.sections?.find(s=>s.id===sectionId);
 if(!term||!section||term.programId!==section.programId)throw Error("Select an academic period and compatible section.");
 return {schoolId:catalog.schoolId,yearId:term.yearId,programId:term.programId,termId:term.id,sectionId:section.id};
}
export function classifyRosterPlacement(registrations,target,{recordActive,historyPartial}={}){
 if(!target)return "not_compared";
 if(!recordActive)return "inactive_person";
 if(historyPartial)return "incomplete_history";
 const active=registrations.filter(r=>r?.status==="active");
 const keys=["yearId","programId","termId","sectionId"];
 if(active.some(r=>!keys.every(k=>validId(r[k]))||!validId(r.registrationId)||!Number.isSafeInteger(r.revision)||r.revision<1))
  return "registration_integrity_review";
 const relevant=active.filter(r=>r.yearId===target.yearId&&r.termId===target.termId);
 if(relevant.length>1)return "multiple_active_placements";
 if(!relevant.length)return "no_active_target_period";
 return keys.every(k=>relevant[0][k]===target[k])?"matching_registration_snapshot":"different_placement";
}
export async function inspectRosterCandidate({row,personId,invoke,target=null}){
 // Existing Registrar file action; only registrations requested. Do not retain unrelated fields.
 const file=await invoke("student_file",{personId,historySection:"registrations"});
 const p=file?.person;
 if(!p||p.personId!==personId||p.studentNumber!==row.studentNumber||file.historySection!=="registrations"||
    !Array.isArray(file.registrations)||!file.nextCursors||!Object.hasOwn(file.nextCursors,"registrations"))
  throw Error("Current Registrar record could not be verified.");
 const active=file.registrations.filter(r=>r?.status==="active");
 const sourceName=safeText(row.sourceName),currentName=safeText(p.displayName);
 const nameState=!sourceName?"not_provided":sourceName===currentName?"exact":"review_difference";
 return {personId,sourceName,currentName,nameState,
  personRevision:Number.isSafeInteger(p.revision)&&p.revision>0?p.revision:null,
  accountLinked:p.accountLinked===true,recordActive:p.status==="active",
  historyPartial:Boolean(file.nextCursors.registrations),
  placementState:classifyRosterPlacement(file.registrations,target,{recordActive:p.status==="active",historyPartial:Boolean(file.nextCursors.registrations)}),
  placements:active.slice(0,50).map(r=>({
    registrationId:validId(r.registrationId)?r.registrationId:null,
    year:safeText(r.yearName),term:safeText(r.termName),section:safeText(r.sectionName),
    revision:Number.isSafeInteger(r.revision)&&r.revision>0?r.revision:null
  })),applyAuthorized:false};
}
