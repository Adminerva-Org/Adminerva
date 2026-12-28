// Public-only multiple-answer response component for preview and future learner use.
// No submission, grading, network or device-storage operation.
import {renderAssessmentContent} from "../assessment/question-content.mjs?v=20261213-draft-snapshot";
import {draftPayload} from "./assessment-draft-recovery.mjs?v=20261229-multiple-answer-response";
const validId=v=>typeof v==="string"&&/^[A-Za-z0-9_-]{1,64}$/.test(v);
const clean=(v,max)=>typeof v==="string"&&v.trim()&&v.length<=max;
const allowed=(row,keys)=>row&&typeof row==="object"&&!Array.isArray(row)&&Object.keys(row).every(k=>keys.includes(k));
function publicMedia(row){
 const out={};
 if(row.contentFormat==="formatted_v1")out.contentFormat="formatted_v1";
 if(row.image)out.image={mime:row.image.mime,base64:row.image.base64,alt:row.image.alt};
 return out;
}
function validMedia(row){
 return (row.contentFormat===undefined||row.contentFormat==="formatted_v1")&&
  (row.image===undefined||(allowed(row.image,["mime","base64","alt"])&&row.image.mime==="image/jpeg"&&
   typeof row.image.base64==="string"&&row.image.base64.length<=65536&&/^[A-Za-z0-9+/]+={0,2}$/.test(row.image.base64)&&clean(row.image.alt,300)));
}
function validateQuestions(questions){
 if(!Array.isArray(questions)||!questions.length||questions.length>2000)throw Error("Multiple-answer questions unavailable.");
 const ids=new Set();
 for(const q of questions){
  if(!allowed(q,["id","prompt","points","selectionMode","options","contentFormat","image","hint"])||
     !validId(q.id)||ids.has(q.id)||q.selectionMode!=="multiple"||!clean(q.prompt,2000)||
     !Number.isSafeInteger(q.points)||q.points<1||q.points>100||!validMedia(q)||
     (q.hint!==undefined&&!clean(q.hint,500))||!Array.isArray(q.options)||q.options.length<2||q.options.length>6)
   throw Error("Invalid public multiple-answer question.");
  ids.add(q.id);const options=new Set();
  for(const o of q.options){
   if(!allowed(o,["id","text","contentFormat","image"])||!validId(o.id)||options.has(o.id)||!clean(o.text,500)||!validMedia(o))
    throw Error("Invalid public multiple-answer option.");
   options.add(o.id);
  }
 }
}
export function publicMultipleAnswerPreview(questions){
 if(!Array.isArray(questions))throw Error("Multiple-answer questions unavailable.");
 const publicQuestions=questions.map(q=>({id:q.id,prompt:q.prompt,points:q.points,selectionMode:q.selectionMode,...publicMedia(q),
  options:q.options.map(o=>({id:o.id,text:o.text,...publicMedia(o)}))}));
 validateQuestions(publicQuestions);return publicQuestions;
}
export function normalizeMultipleAnswerResponse(questions,answers){
 validateQuestions(questions);
 if(!Array.isArray(answers))throw Error("Invalid multiple-answer response.");
 const canonical=draftPayload("multiple_answer",{answers}).answers,byId=new Map(questions.map(q=>[q.id,q]));
 // Validate even empty entries against the frozen question IDs before dropping them.
 for(const row of answers){
  const q=byId.get(row.questionId);
  if(!q||row.optionIds.some(id=>!q.options.some(o=>o.id===id)))throw Error("Unknown multiple-answer question or option.");
 }
 return canonical;
}
export function createMultipleAnswerResponse(host,questions,{onChange=()=>{}}={}){
 validateQuestions(questions);
 const doc=host.ownerDocument,make=(tag,cls,text)=>{const n=doc.createElement(tag);n.className=cls;if(text!==undefined)n.textContent=text;return n;};
 host.replaceChildren();
 const rows=new Map(),progress=make("p","text-sm font-bold"),toolbar=make("div","flex flex-wrap items-center justify-between gap-2 sticky top-0 bg-white py-2 z-10");
 progress.setAttribute("aria-live","polite");
 const navigator=make("select","min-h-11 min-w-0 max-w-full rounded-lg border border-slate-300 bg-white px-2 text-base");
 navigator.setAttribute("aria-label","Go to question");
 const option=(text,value)=>{const o=doc.createElement("option");o.textContent=text;o.value=value;return o;};
 navigator.append(option("Go to question…",""));
 const next=make("button","min-h-11 px-2 rounded-md text-sm font-semibold text-indigo-700 underline","Next unanswered");next.type="button";
 toolbar.append(progress,navigator,next);
 host.append(toolbar,make("p","text-sm text-slate-600 break-words","Select all answers that apply. An answer counts as selected once you check at least one option; full points require the exact correct set."));
 let enabled=true;
 function read(){return normalizeMultipleAnswerResponse(questions,[...rows].map(([questionId,row])=>({questionId,optionIds:[...row.inputs].filter(([,input])=>input.checked).map(([id])=>id)})));}
 function refresh(){
  let answered=0;
  for(const row of rows.values()){
   const count=[...row.inputs.values()].filter(input=>input.checked).length;
   if(count)answered++;
   row.status.textContent=count?count+" selected":"Unanswered";
   row.location.textContent=row.label+" · "+(count?"Answered":"Unanswered");
   row.clear.hidden=count===0;row.clear.disabled=!enabled||count===0;
  }
  progress.textContent=answered+" of "+rows.size+" answered";
  next.hidden=answered===rows.size;next.disabled=!enabled||next.hidden;
  navigator.disabled=!enabled||!rows.size;
 }
 function goTo(row){if(!enabled||!row)return;row.field.scrollIntoView({block:"center"});row.inputs.values().next().value?.focus({preventScroll:true});}
 function changed(){refresh();onChange(read());}
 function apply(answers){
  const canonical=normalizeMultipleAnswerResponse(questions,answers),byId=new Map(canonical.map(row=>[row.questionId,new Set(row.optionIds)]));
  for(const [id,row] of rows)for(const [oid,input] of row.inputs)input.checked=byId.get(id)?.has(oid)===true;
  refresh();
 }
 next.addEventListener("click",()=>goTo([...rows.values()].find(row=>![...row.inputs.values()].some(input=>input.checked))));
 navigator.addEventListener("change",()=>{goTo(rows.get(navigator.value));navigator.value="";});
 questions.forEach((q,index)=>{
  const label="Question "+(index+1),field=make("fieldset","rounded-lg border border-slate-300 p-3 min-w-0 space-y-2");
  field.append(make("legend","font-bold text-sm break-words",label+" · "+q.points+" pts"));
  const prompt=make("div","font-semibold text-sm break-words");renderAssessmentContent(prompt,q.prompt,q);field.append(prompt);
  if(q.hint){const hint=make("details","rounded-lg bg-slate-50 p-2 text-sm");hint.append(make("summary","cursor-pointer font-semibold","Show hint"),make("p","mt-2 whitespace-pre-wrap break-words",q.hint));field.append(hint);}
  const inputs=new Map();
  for(const o of q.options){
   const wrapper=make("label","flex min-h-11 gap-3 items-start rounded-lg border border-slate-200 p-3 cursor-pointer has-[:checked]:border-indigo-500 has-[:checked]:bg-indigo-50 focus-within:ring-2 focus-within:ring-indigo-500"),input=make("input","mt-1 shrink-0");
   input.type="checkbox";input.value=o.id;
   const content=make("span","min-w-0 break-words text-sm");renderAssessmentContent(content,o.text,o);
   wrapper.append(input,content);field.append(wrapper);inputs.set(o.id,input);
   input.addEventListener("change",()=>{if(enabled)changed();});
  }
  const status=make("span","text-xs text-slate-600"),clear=make("button","min-h-11 px-2 text-sm font-semibold text-slate-600 underline","Clear selections");
  clear.type="button";clear.addEventListener("click",()=>{if(!enabled||![...inputs.values()].some(input=>input.checked))return;for(const input of inputs.values())input.checked=false;changed();});
  field.append(status,clear);host.append(field);
  const location=option(label,q.id);navigator.append(location);rows.set(q.id,{field,inputs,status,clear,label,location});
 });
 refresh();
 return {read,apply,setEnabled(value){enabled=value===true;for(const row of rows.values())for(const input of row.inputs.values())input.disabled=!enabled;refresh();},focusFirst(){goTo(rows.values().next().value);}};
}
