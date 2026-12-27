// Private editor recovery, explicitly enabled in this browser tab.
export const teacherDraftFields=Object.freeze({title:140,subject:120,assessmentType:100,defaultSubmissionSource:40,studioProjectProfile:100,description:2000,instructions:20000,rubric:4000,personalizationMode:40,variationGuidance:3000,checkingInstructions:8000});
const text=(v,max)=>typeof v==="string"&&v.length<=max;
const id=v=>text(v,128)&&v.length>0&&!/[/\u0000-\u001f]/.test(v);
const fail=()=>{throw Error("Private recovery copy is invalid. Discard it explicitly if necessary.");};
function key(s){
 if(!id(s.uid)||!id(s.schoolId)||!id(s.slot))throw Error("A verified teacher draft scope is required.");
 return "adminerva:teacher-draft:v1:"+JSON.stringify([s.uid,s.schoolId,s.slot]);
}
function metadata(row){
 if(row.contentFormat!==undefined&&row.contentFormat!=="formatted_v1")fail();
 if(row.image!==undefined&&(!row.image||row.image.mime!=="image/jpeg"||!text(row.image.base64,65536)||
   !/^[A-Za-z0-9+/]+={0,2}$/.test(row.image.base64)||!text(row.image.alt,300)))fail();
}
function question(q){
 if(!q||!id(q.id)||!text(q.prompt,2000)||!text(q.points,40))fail();
 metadata(q);
 const s=q.learningSupport;
 if(!s||!text(s.hint,2000)||!text(s.correctFeedback,2000)||!text(s.incorrectFeedback,2000)||typeof s.hintEnabled!=="boolean")fail();
}
function validate(s,row){
 if(row?.version!==1||row.uid!==s.uid||row.schoolId!==s.schoolId||row.slot!==s.slot||
   !Number.isInteger(row.revision)||row.revision<0||!(row.createKey===null||id(row.createKey))||
   !row.fields||Object.entries(teacherDraftFields).some(([name,max])=>!text(row.fields[name],max))||
   typeof row.shuffleQuestions!=="boolean"||typeof row.shuffleChoices!=="boolean"||
   !Array.isArray(row.multipleChoiceQuestions)||row.multipleChoiceQuestions.length>200||
   !Array.isArray(row.identificationQuestions)||row.identificationQuestions.length>200)fail();
 for(const q of row.multipleChoiceQuestions){
  question(q);
  if(!Array.isArray(q.options)||q.options.length<2||q.options.length>6)fail();
  for(const o of q.options){if(!o||!id(o.id)||!text(o.text,500))fail();metadata(o);}
  const ids=new Set(q.options.map(o=>o.id));
  if(ids.size!==q.options.length)fail();
  if(q.selectionMode==="multiple"){
   if(Object.prototype.hasOwnProperty.call(q,"correctOptionId")||!Array.isArray(q.correctOptionIds)||new Set(q.correctOptionIds).size!==q.correctOptionIds.length||q.correctOptionIds.some(v=>!ids.has(v)))fail();
  }else if(q.selectionMode!==undefined||Object.prototype.hasOwnProperty.call(q,"correctOptionIds")||!(q.correctOptionId===null||ids.has(q.correctOptionId)))fail();
 }
 if(["multiple_choice","multiple_answer"].includes(row.fields.defaultSubmissionSource)&&row.multipleChoiceQuestions.some(q=>(q.selectionMode==="multiple")!==(row.fields.defaultSubmissionSource==="multiple_answer")))fail();
 for(const q of row.identificationQuestions){
  question(q);
  if(!Array.isArray(q.acceptedAnswers)||q.acceptedAnswers.length<1||q.acceptedAnswers.length>100||
    q.acceptedAnswers.some(a=>!text(a,500))||q.matching?.version!==1||
    typeof q.matching.ignoreCase!=="boolean"||typeof q.matching.normalizeWhitespace!=="boolean")fail();
 }
 if(row.matchingGroups!==undefined||row.fields.defaultSubmissionSource==="matching"){
  if(!Array.isArray(row.matchingGroups)||row.matchingGroups.length>200||row.matchingSettings?.version!==1||
    typeof row.matchingSettings.shuffleQuestions!=="boolean"||typeof row.matchingSettings.shuffleChoices!=="boolean")fail();
  const groupIds=new Set(),pairIds=new Set();
  for(const g of row.matchingGroups){
   if(!g||!id(g.id)||groupIds.has(g.id)||!text(g.prompt,2000)||typeof g.allowReuse!=="boolean"||
     !Array.isArray(g.options)||g.options.length<2||g.options.length>6||!Array.isArray(g.pairs)||g.pairs.length<2||g.pairs.length>20)fail();
   groupIds.add(g.id);
   const ids=new Set();
   for(const o of g.options){if(!o||!id(o.id)||ids.has(o.id)||!text(o.text,500))fail();ids.add(o.id);}
   for(const p of g.pairs){if(!p||!id(p.id)||pairIds.has(p.id)||!text(p.prompt,2000)||!text(p.points,40)||!(p.correctOptionId===null||ids.has(p.correctOptionId)))fail();pairIds.add(p.id);}
  }
 }
 return row;
}
export function readTeacherDraftRecovery(storage,s){
 const raw=storage.getItem(key(s));if(raw===null)return null;
 if(raw.length>512000)fail();return validate(s,JSON.parse(raw));
}
export function writeTeacherDraftRecovery(storage,s,row){
 const raw=JSON.stringify(validate(s,row));if(raw.length>512000)throw Error("Draft exceeds tab recovery size. Save privately to the server.");
 storage.setItem(key(s),raw);
}
export function clearTeacherDraftRecovery(storage,s){storage.removeItem(key(s));}
