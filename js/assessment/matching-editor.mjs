// Private Matching editor: native controls, no drag requirement or student writes.
const id=()=>crypto.randomUUID().replaceAll("-","");
const validId=v=>typeof v==="string"&&/^[A-Za-z0-9_-]{1,64}$/.test(v);
export function readMatchingDraft(groups){
 if(!Array.isArray(groups)||!groups.length)throw Error("Add a matching group.");
 const groupIds=new Set(),pairIds=new Set();let total=0;
 const clean=(value,max,label)=>{if(typeof value!=="string"||!value.trim()||value.length>max)throw Error(label+" is required.");return value.trim();};
 const out=groups.map((g,i)=>{
  const label="Group "+(i+1);
  if(!validId(g.id)||groupIds.has(g.id)||typeof g.allowReuse!=="boolean")throw Error(label+" has invalid settings.");groupIds.add(g.id);
  if(!Array.isArray(g.options)||g.options.length<2||g.options.length>6||!Array.isArray(g.pairs)||g.pairs.length<2||g.pairs.length>20)throw Error(label+" needs 2–6 options and 2–20 prompts.");
  const ids=new Set(),texts=new Set(),used=new Set();
  const options=g.options.map((o,j)=>{const text=clean(o.text,500,label+" option "+(j+1));if(!validId(o.id)||ids.has(o.id)||texts.has(text.toLowerCase()))throw Error(label+" has duplicate or invalid options.");ids.add(o.id);texts.add(text.toLowerCase());return {id:o.id,text};});
  const pairs=g.pairs.map((p,j)=>{const title=label+" prompt "+(j+1),points=Number(p.points);
   if(!validId(p.id)||pairIds.has(p.id)||!ids.has(p.correctOptionId)||(!g.allowReuse&&used.has(p.correctOptionId)))throw Error(title+": choose a valid, permitted answer.");
   if(!Number.isInteger(points)||points<1||points>100)throw Error(title+": enter whole points from 1 to 100.");
   pairIds.add(p.id);used.add(p.correctOptionId);total+=points;return {id:p.id,prompt:clean(p.prompt,2000,title),points,correctOptionId:p.correctOptionId};
  });
  return {id:g.id,prompt:clean(g.prompt,2000,label+" instructions"),allowReuse:g.allowReuse,options,pairs};
 });
 if(total>2000)throw Error("Total points must not exceed 2,000.");
 return out;
}
export function createMatchingEditor({host,total,add,locked}){
 const make=(tag,props={})=>Object.assign(document.createElement(tag),props);
 const button=(text,fn)=>{const b=make("button",{type:"button",className:"tl-action alt",textContent:text});b.addEventListener("click",()=>{if(!locked())fn();});return b;};
 const control=(tag,label,props={})=>{const c=make(tag,{className:"tl-input",...props});c.setAttribute("aria-label",label);return c;};
 const wrap=(label,c)=>{const n=make("label",{className:"block text-sm font-bold min-w-0",textContent:label});n.append(c);return n;};
 const snapshot=()=>[...host.children].map(row=>row.snapshot());
 function update(){const groups=snapshot();total.textContent=groups.length+" groups · "+groups.reduce((n,g)=>n+g.pairs.length,0)+" prompts · "+groups.reduce((n,g)=>n+g.pairs.reduce((s,p)=>s+(Number(p.points)||0),0),0)+" points";[...host.children].forEach((r,i)=>r.querySelector("legend").textContent="Group "+(i+1));}
 function append(group={}){
  const row=make("fieldset",{className:"border rounded-lg p-3 space-y-2 min-w-0"});row.dataset.groupId=group.id||id();
  const heading=make("legend",{className:"font-bold",textContent:"Group"});
  const prompt=control("textarea","Group instructions",{rows:2,maxLength:2000,value:group.prompt??"Match each prompt to an answer."});
  const reuse=make("input",{type:"checkbox",checked:group.allowReuse!==false});
  const reuseLabel=make("label",{className:"flex gap-2 items-center text-sm",textContent:"Allow reuse of answer options"});reuseLabel.prepend(reuse);
  const bank=make("div",{className:"space-y-1"}),pairs=make("div",{className:"space-y-2"});
  function refresh(){const options=[...bank.children].map(n=>({id:n.dataset.id,text:n.querySelector("input").value}));for(const item of pairs.children){const select=item.querySelector("select"),prior=select.value;select.replaceChildren(new Option("Select correct answer",""),...options.map((o,i)=>new Option((i+1)+". "+(o.text||"(blank option)"),o.id)));select.value=options.some(o=>o.id===prior)?prior:"";}}
  function option(value={}){if(bank.children.length>=6)return;const n=make("div",{className:"flex flex-wrap gap-2 items-center"});n.dataset.id=value.id||id();const input=control("input","Answer option",{type:"text",maxLength:500,value:value.text||""});input.addEventListener("input",refresh);n.append(input,button("Remove option",()=>{if(bank.children.length<=2)return;if([...pairs.querySelectorAll("select")].some(s=>s.value===n.dataset.id)&&!confirm("Remove this answer and clear its selected matches?"))return;n.remove();refresh();update();}));bank.append(n);refresh();}
  function pair(value={}){if(pairs.children.length>=20)return;const n=make("div",{className:"border rounded p-2 min-w-0"});n.dataset.id=value.id||id();const input=control("textarea","Matching prompt",{rows:2,maxLength:2000,value:value.prompt||""}),select=control("select","Correct match"),points=control("input","Prompt points",{type:"number",min:"1",max:"100",step:"1",value:String(value.points??1)});n.append(wrap("Prompt",input),wrap("Correct answer",select),wrap("Points",points),button("Remove prompt",()=>{if(pairs.children.length>2){n.remove();update();}}));pairs.append(n);refresh();select.value=value.correctOptionId||"";points.addEventListener("input",update);}
  row.snapshot=()=>({id:row.dataset.groupId,prompt:prompt.value,allowReuse:reuse.checked,options:[...bank.children].map(n=>({id:n.dataset.id,text:n.querySelector("input").value})),pairs:[...pairs.children].map(n=>({id:n.dataset.id,prompt:n.querySelector("textarea").value,points:n.querySelector("input").value,correctOptionId:n.querySelector("select").value||null}))});
  row.append(heading,wrap("Instructions",prompt),reuseLabel,make("h4",{className:"font-bold",textContent:"Answer bank (2–6)"}),bank,button("Add answer option",()=>{option();update();}),make("h4",{className:"font-bold",textContent:"Prompts (2–20)"}),pairs,button("Add prompt",()=>{pair();update();}),button("Remove group",()=>{if(confirm("Remove this group from the private draft?")){row.remove();update();}}));
  for(const o of group.options||[{},{}])option(o);for(const p of group.pairs||[{},{}])pair(p);host.append(row);update();return row;
 }
 add.addEventListener("click",()=>{if(!locked())append().querySelector("textarea")?.focus();});
 return {add:append,snapshot,load(groups=[]){host.replaceChildren();groups.forEach(append);update();}};
}
