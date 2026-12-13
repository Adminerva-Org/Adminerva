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
export async function inspectRosterCandidate({row,personId,invoke}){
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
  placements:active.slice(0,50).map(r=>({
    registrationId:validId(r.registrationId)?r.registrationId:null,
    year:safeText(r.yearName),term:safeText(r.termName),section:safeText(r.sectionName),
    revision:Number.isSafeInteger(r.revision)&&r.revision>0?r.revision:null
  })),applyAuthorized:false};
}
