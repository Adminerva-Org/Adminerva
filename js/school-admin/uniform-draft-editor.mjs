const days={mon:"Monday",tue:"Tuesday",wed:"Wednesday",thu:"Thursday",fri:"Friday",sat:"Saturday",sun:"Sunday"};
export function mountUniformDraftEditor({anchor,getScope,getUid,getClass,canOpen,read}){
 const el=(tag,text="",cls="")=>{const n=document.createElement(tag);n.textContent=text;if(cls)n.className=cls;return n;};
 const input=(type,max)=>{const n=el("input","","w-full rounded border p-2 mt-1");n.type=type;if(max)n.maxLength=max;return n;};
 const button=text=>{const b=el("button",text,"rounded-lg border px-3 py-2 text-sm font-bold");b.type="button";return b;};
 const label=(text,n)=>{const l=el("label",text,"block text-xs font-bold");l.append(n);return l;};
 const panel=el("details","","mt-3 rounded-lg border border-violet-200 bg-white p-3");panel.hidden=true;
 const context=el("p","","text-xs font-bold mt-2"),status=el("p","","text-xs mt-2");status.setAttribute("role","status");status.setAttribute("aria-live","polite");
 const fields=el("div","","grid gap-2 mt-2"),weekdays={};
 for(const [key,name] of Object.entries(days)){weekdays[key]=input("text",120);fields.append(label(name,weekdays[key]));}
 const overrideHost=el("div","","grid gap-2"),add=button("Add dated exception"),source=input("text",240),reason=input("text",500),reload=button("Reload"),save=button("Save draft");
 const actions=el("div","","flex gap-2 flex-wrap mt-2");actions.append(reload,save);
 panel.append(el("summary","Section uniform schedule · draft","text-sm font-bold cursor-pointer"),context,el("p","Shared by all subjects in this section and term. Leave unspecified days blank. These settings do not publish notices or affect attendance.","text-xs mt-2"),fields,el("h4","Dated exceptions","text-xs font-bold mt-3"),overrideHost,add,label("Source reference",source),label("Change reason (at least 8 characters)",reason),actions,status);anchor.after(panel);
 let revision=null,lease=null,scope=null,bounds=null,busy=false,dirty=false,generation=0,overrides=[];
 const scopePermitted=()=>{const s=getScope()?.current,c=getClass();return Boolean(s&&s.uid===getUid()&&!s.platformOverride&&s.roles.includes("school_admin")&&c?.yearId&&c.termId&&c.sectionId);};
 const permitted=()=>scopePermitted()&&canOpen();
 const same=(c,s)=>Boolean(c&&s&&["yearId","termId","sectionId"].every(k=>c[k]===s[k]));
 const current=(l,g)=>{try{return generation===g&&scopePermitted()&&same(getClass(),scope)&&getScope().assertLease(l)===true&&l.uid===getUid();}catch{return false;}};
 function sync(){for(const n of panel.querySelectorAll("input,button"))n.disabled=busy||!permitted()||revision===null;reload.disabled=busy||!permitted();add.disabled=add.disabled||!bounds?.startDate||!bounds?.endDate||overrides.length>=60;}
 function reset(){++generation;revision=null;lease=null;scope=null;bounds=null;busy=false;dirty=false;overrides=[];overrideHost.replaceChildren();for(const n of Object.values(weekdays))n.value="";source.value="";reason.value="";context.textContent="";status.textContent="";panel.open=false;sync();}
 function refresh(){if(!scopePermitted()||(lease&&!same(getClass(),scope))){reset();panel.hidden=true;}else{panel.hidden=!permitted();sync();}}
 function addOverride(value={}){
  if(overrides.length>=60)return;
  const host=el("div","","rounded border p-2 grid gap-1"),date=input("date"),attire=input("text",120),why=input("text",240),remove=button("Remove exception");
  if(bounds?.startDate)date.min=bounds.startDate;if(bounds?.endDate)date.max=bounds.endDate;
  date.value=value.date||"";attire.value=value.label||"";why.value=value.reason||"";
  const entry={date,attire,why,host};overrides.push(entry);remove.onclick=()=>{overrides=overrides.filter(x=>x!==entry);host.remove();dirty=true;sync();};
  host.append(label("Date",date),label("Attire / guidance",attire),label("Reason",why),remove);overrideHost.append(host);sync();
 }
 function populate(value){for(const [key,n] of Object.entries(weekdays))n.value=value.settings?.weekdays?.[key]||"";source.value=value.settings?.sourceReference||"";reason.value="";overrides=[];overrideHost.replaceChildren();for(const row of value.settings?.overrides||[])addOverride(row);dirty=false;}
 function payload(){return {weekdays:Object.fromEntries(Object.entries(weekdays).map(([k,n])=>[k,n.value.trim()])),sourceReference:source.value.trim(),overrides:overrides.map(x=>({date:x.date.value,label:x.attire.value.trim(),reason:x.why.value.trim()}))};}
 function validReceipt(value,l){return value?.schoolId===l.schoolId&&same(value,scope)&&value.state==="draft"&&Number.isSafeInteger(value.revision)&&value.revision>=0&&Boolean(value.settings)===(value.revision>0);}
 async function load(){
  if(busy||!permitted())return;const item=getClass(),l=getScope().lease(),g=++generation;lease=l;scope={yearId:item.yearId,termId:item.termId,sectionId:item.sectionId};revision=null;busy=true;sync();
  context.textContent=[item.sectionName,item.termName,item.yearName].filter(Boolean).join(" · ");status.textContent="Loading section draft…";
  try{const value=await read("get_uniform_schedule_draft",scope);if(!current(l,g))return;if(!validReceipt(value,l))throw Error("Unverified draft response.");bounds={startDate:value.startDate,endDate:value.endDate};revision=value.revision;populate(value);status.textContent=value.outOfBoundsDates?.length?"Term dates changed. Correct or remove "+value.outOfBoundsDates.length+" exception(s) outside the current term before saving.":revision?"Saved draft revision "+revision:"No saved uniform draft. Enter reviewed guidance.";}
  catch{if(current(l,g)){revision=null;status.textContent="Uniform draft unavailable. Verify the selected section and academic period, then reload.";}}
  finally{if(g===generation){busy=false;sync();}}
 }
 async function saveDraft(){
  if(!lease||revision===null||busy||!permitted())return;const l=lease,g=++generation,expected=revision,settings=payload(),why=reason.value.trim();
  if(why.length<8){status.textContent="Record a change reason.";return;}
  if(settings.overrides.some(x=>!x.date||!x.label||!x.reason)){status.textContent="Complete every dated exception.";return;}
  if(settings.overrides.some(x=>!bounds?.startDate||!bounds?.endDate||x.date<bounds.startDate||x.date>bounds.endDate)){status.textContent="Correct or remove exceptions outside the current term dates.";return;}
  busy=true;sync();status.textContent="Saving draft…";
  try{const value=await read("save_uniform_schedule_draft",{...scope,expectedRevision:expected,settings,reason:why});if(!current(l,g))return;if(!validReceipt(value,l)||value.revision!==expected+1)throw Error("Save not verified.");revision=value.revision;bounds={startDate:value.startDate,endDate:value.endDate};populate(value);status.textContent="Saved draft revision "+revision+". Not published.";}
  catch{if(current(l,g)){revision=null;status.textContent="Save not confirmed. Reload before retrying; review the term dates and exceptions.";}}
  finally{if(g===generation){busy=false;sync();}}
 }
 panel.addEventListener("toggle",()=>{if(panel.open&&revision===null&&!busy)void load();});
 panel.addEventListener("input",()=>{dirty=true;});
 add.onclick=()=>{dirty=true;addOverride();};reload.onclick=()=>{if(!dirty||confirm("Discard unsaved uniform guidance?"))void load();};save.onclick=()=>void saveDraft();
 window.addEventListener("pagehide",reset);
 return {reset,refresh,get busy(){return busy;},get dirty(){return dirty;},canDiscard:()=>!dirty||confirm("Discard unsaved uniform guidance?")};
}
