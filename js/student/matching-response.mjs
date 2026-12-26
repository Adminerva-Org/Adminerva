// Reusable public-only response component. No grade or network operation.
const validId=v=>typeof v==="string"&&/^[A-Za-z0-9_-]{1,64}$/.test(v);
const clean=(v,max)=>typeof v==="string"&&v.trim()&&v.length<=max;
export function publicMatchingPreview(groups){
 if(!Array.isArray(groups))throw Error("Matching groups unavailable.");
 return groups.map(g=>({id:g.id,prompt:g.prompt,allowReuse:g.allowReuse!==false,options:g.options.map(o=>({id:o.id,text:o.text})),pairs:g.pairs.map(p=>({id:p.id,prompt:p.prompt,points:p.points}))}));
}
function validateGroups(groups){
 if(!Array.isArray(groups)||!groups.length)throw Error("Matching questions unavailable.");
 const groupIds=new Set(),pairIds=new Set();
 for(const g of groups){
  if(!g||!validId(g.id)||groupIds.has(g.id)||!clean(g.prompt,2000)||typeof g.allowReuse!=="boolean"||!Array.isArray(g.options)||g.options.length<2||g.options.length>6||!Array.isArray(g.pairs)||g.pairs.length<2||g.pairs.length>20)throw Error("Invalid matching group.");
  if(!g.allowReuse&&g.pairs.length>g.options.length)throw Error("Invalid non-reusable matching bank.");
  groupIds.add(g.id);const options=new Set();
  for(const o of g.options){if(!o||!validId(o.id)||options.has(o.id)||!clean(o.text,500)||Object.keys(o).some(k=>!["id","text"].includes(k)))throw Error("Invalid public answer option.");options.add(o.id);}
  for(const p of g.pairs){if(!p||!validId(p.id)||pairIds.has(p.id)||!clean(p.prompt,2000)||!Number.isSafeInteger(p.points)||p.points<1||p.points>100||Object.keys(p).some(k=>!["id","prompt","points"].includes(k)))throw Error("Invalid public matching prompt.");pairIds.add(p.id);}
  if(Object.keys(g).some(k=>!["id","prompt","allowReuse","options","pairs"].includes(k)))throw Error("Unexpected matching group data.");
 }
}
export function normalizeMatchingResponse(groups,answers){
 validateGroups(groups);
 if(!Array.isArray(answers))throw Error("Invalid matching response.");
 const byPrompt=new Map(),used=new Map(),selected=new Map();
 for(const g of groups)for(const p of g.pairs)byPrompt.set(p.id,g);
 for(const a of answers){
  const g=byPrompt.get(a?.questionId);
  if(!g||selected.has(a.questionId)||!g.options.some(o=>o.id===a.optionId))throw Error("Unknown or duplicate matching response.");
  if(!used.has(g.id))used.set(g.id,new Set());
  if(!g.allowReuse&&used.get(g.id).has(a.optionId))throw Error("An answer may be used only once in this group.");
  selected.set(a.questionId,a.optionId);used.get(g.id).add(a.optionId);
 }
 return groups.flatMap(g=>g.pairs.filter(p=>selected.has(p.id)).map(p=>({questionId:p.id,optionId:selected.get(p.id)})));
}
export function createMatchingResponse(host,groups,{onChange=()=>{}}={}){
 validateGroups(groups);host.replaceChildren();
 const make=(tag,cls,text)=>{const n=document.createElement(tag);n.className=cls;if(text!==undefined)n.textContent=text;return n;};
 const selects=new Map(),groupSelects=new Map(),locations=new Map(),progress=make("p","text-sm font-bold","");
 progress.setAttribute("aria-live","polite");
 const toolbar=make("div","flex flex-wrap items-center justify-between gap-2 sticky top-0 bg-white py-2 z-10");
 const next=make("button","min-h-11 px-2 rounded-md text-sm font-semibold text-indigo-700 underline","Next unanswered");next.type="button";
 const navigator=make("select","min-h-11 min-w-0 max-w-full rounded-lg border border-slate-300 bg-white px-2 text-base");
 navigator.setAttribute("aria-label","Go to matching prompt");navigator.append(new Option("Go to prompt…",""));
 toolbar.append(progress,navigator,next);host.append(toolbar);
 let enabled=true;
 function read(){return normalizeMatchingResponse(groups,[...selects].filter(([,s])=>s.value).map(([questionId,s])=>({questionId,optionId:s.value})));}
 function refreshNavigation(){
  let answered=0;
  for(const [id,s] of selects){
   if(s.value)answered++;
   const option=locations.get(id),label=option.label+" · "+(s.value?"Answered":"Unanswered");
   if(option.node.textContent!==label)option.node.textContent=label;
  }
  progress.textContent=answered+" of "+selects.size+" answered";
  next.hidden=answered===selects.size;next.disabled=!enabled||next.hidden;
  navigator.disabled=!enabled||!selects.size;
 }
 function refresh(){for(const g of groups){const rows=groupSelects.get(g.id),selected=new Set(rows.map(s=>s.value).filter(Boolean));for(const s of rows)for(const o of s.options)o.disabled=Boolean(o.value&&!g.allowReuse&&selected.has(o.value)&&o.value!==s.value);}read();refreshNavigation();}
 function apply(answers){const canonical=normalizeMatchingResponse(groups,answers),map=new Map(canonical.map(a=>[a.questionId,a.optionId]));for(const [id,s] of selects){for(const o of s.options)o.disabled=false;s.value=map.get(id)||"";}refresh();}
 function goTo(target){if(!enabled||!target||target.disabled)return;target.scrollIntoView({block:"center"});target.focus({preventScroll:true});}
 next.addEventListener("click",()=>goTo([...selects.values()].find(s=>!s.value)));
 navigator.addEventListener("change",()=>{goTo(selects.get(navigator.value));navigator.value="";});
 groups.forEach((g,index)=>{
  const group=make("section","border rounded-lg p-3 space-y-3 min-w-0");
  group.append(make("h4","font-bold break-words","Group "+(index+1)+" · "+g.prompt),make("p","text-xs text-slate-600",g.allowReuse?"Answers may be reused.":"Use each answer at most once. Clear a previous match to reuse that answer."));
  const bank=make("ul","grid grid-cols-1 sm:grid-cols-2 gap-1 rounded bg-slate-50 p-2 text-sm");
  g.options.forEach((o,i)=>bank.append(make("li","break-words",String.fromCharCode(65+i)+". "+o.text)));group.append(bank);
  const rows=[];groupSelects.set(g.id,rows);
  g.pairs.forEach((p,i)=>{
   const label=make("label","block min-w-0 text-sm font-semibold",String(i+1)+". "+p.prompt+" · "+p.points+" pt(s)");
   const select=make("select","block w-full min-w-0 min-h-11 mt-1 border rounded-lg p-2 text-sm bg-white");
   select.setAttribute("aria-label","Group "+(index+1)+" prompt "+(i+1)+": "+p.prompt);
   select.append(new Option("Unanswered / clear selection",""),...g.options.map((o,j)=>new Option(String.fromCharCode(65+j)+". "+o.text,o.id)));
   label.append(select);group.append(label);rows.push(select);selects.set(p.id,select);
   const locationLabel="Group "+(index+1)+" · Prompt "+(i+1),locationOption=new Option(locationLabel,p.id);
   locations.set(p.id,{label:locationLabel,node:locationOption});navigator.append(locationOption);
   select.addEventListener("change",()=>{if(enabled){refresh();onChange(read());}});
  });host.append(group);
 });
 refresh();
 return {read,apply,setEnabled(value){enabled=value===true;for(const s of selects.values())s.disabled=!enabled;refreshNavigation();},focusFirst(){selects.values().next().value?.focus();}};
}
