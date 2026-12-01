/** Optional school-scoped research rollout configuration; no survey answers or identity register in this UI. */
import {app,auth} from "../core/firebase-core.js?v=1.3.0";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
const panel=document.getElementById("school-research-setup");
if(panel){
 const fn=getFunctions(app,"asia-southeast1"),api=httpsCallable(fn,"schoolResearchInvitation",{timeout:45000}),academics=httpsCallable(fn,"schoolAcademics");
 const field=name=>panel.querySelector("[data-research-"+name+"]");
 const status=field("status"),form=panel.querySelector("form"),classes=field("classes"),save=field("save"),disable=field("disable");
 const resultStatus=field("result");
 let schoolId="",uid="",epoch=0,busy=false;
 function report(message,state="info"){status.textContent=message;resultStatus.hidden=false;resultStatus.dataset.state=state;resultStatus.textContent=message;}
 function resetResult(){resultStatus.hidden=true;resultStatus.textContent="";delete resultStatus.dataset.state;}
 const mode=()=>{try{return sessionStorage.getItem("Adminerva_platform_school_mode")==="assist"?{platformMode:"assist"}:{};}catch{return {};}};
 const current=id=>id===epoch&&auth.currentUser?.uid===uid&&Boolean(schoolId);
 const request=(action,extras={})=>({schoolId,action,...mode(),...extras});
 function localDate(ms){if(!Number.isFinite(ms))return "";const d=new Date(ms);return new Date(ms-d.getTimezoneOffset()*60000).toISOString().slice(0,16);}
 function defaultDates(){
  const tomorrow=new Date();tomorrow.setDate(tomorrow.getDate()+1);tomorrow.setHours(0,0,0,0);
  const end=new Date(tomorrow);end.setDate(end.getDate()+21);
  field("start").value=localDate(tomorrow.getTime());field("end").value=localDate(end.getTime());
 }
 function lock(value){busy=value;save.disabled=value;disable.disabled=value;field("load").disabled=value;save.textContent=value?"Working…":"Verify & schedule invitation";form.setAttribute("aria-busy",String(value));}
 function applyConfig(config){
  field("study").value=config?.studyId||"adminerva-action-research-2026-2027";
  field("wave").value=config?.waveId||"initial";
  field("confirm").checked=false;
  field("url").value="";field("secret").value="";
  defaultDates();
  if(config?.startsAt)field("start").value=localDate(config.startsAt);
  if(config?.endsAt)field("end").value=localDate(config.endsAt);
  const selected=new Set(config?.offeringIds||[]);
  for(const input of classes.querySelectorAll("input"))input.checked=selected.has(input.value);
  const state=config?.enabled?(Date.now()<config.startsAt?"Scheduled":Date.now()>=config.endsAt?"Ended":"Active"):config?.bridgeConfigured?"Disabled":"Not configured";
  status.textContent=config?.enabled?state+" · "+selected.size+" class offering(s) · "+new Date(config.startsAt).toLocaleString()+" – "+new Date(config.endsAt).toLocaleString():state+". Normal student Home remains available.";
  field("bridge-note").textContent=config?.bridgeConfigured?"A private bridge is saved. Leave both fields blank to keep it.":"Paste the deployed Apps Script web app URL and its private bridge key.";
 }
 async function load(){
  if(!schoolId||busy)return;
  const id=++epoch;lock(true);status.textContent="Loading school research settings…";
  classes.replaceChildren();form.hidden=true;resetResult();
  try{
   const [config,offerings,...catalogs]=await Promise.all([
    api(request("get_config")),academics(request("list_offerings")),
    ...["sections","subjects","terms","academic_years"].map(kind=>academics(request("list_catalog",{kind})))
   ]);
   if(!current(id))return;
   const maps=catalogs.map(c=>new Map((c.data.items||[]).map(x=>[x.id,x.name])));
   const rows=(offerings.data.offerings||[]).filter(x=>x.status==="active");
   rows.sort((a,b)=>String(maps[0].get(a.sectionId)||a.sectionId).localeCompare(String(maps[0].get(b.sectionId)||b.sectionId)));
   for(const row of rows){
    const label=document.createElement("label");label.className="flex items-start gap-2 p-2 border-b text-sm";
    const input=document.createElement("input");input.type="checkbox";input.value=row.offeringId;input.className="mt-1";
    const name=document.createElement("span");name.textContent=[maps[0].get(row.sectionId)||row.sectionId,maps[1].get(row.subjectId)||row.subjectId,maps[2].get(row.termId)||row.termId,maps[3].get(row.yearId)||row.yearId].join(" · ");
    label.append(input,name);classes.append(label);
   }
   if(!rows.length)classes.textContent="No active class offerings.";
   applyConfig(config.data.config);form.hidden=false;
  }catch(error){if(current(id))status.textContent=error?.message||"Research settings unavailable. No changes were made.";}
  finally{if(current(id))lock(false);}
 }
 async function write(enabled){
  if(busy||!schoolId)return;
  const id=++epoch;
  const selected=[...classes.querySelectorAll("input:checked")].map(x=>x.value);
  const url=field("url").value.trim(),secret=field("secret").value.trim();
  if(enabled&&(!field("confirm").checked||!selected.length)){report("Select the exact eligible classes and confirm research authorization.","error");return;}
  if(enabled&&Boolean(url)!==Boolean(secret)){report("Provide both bridge fields, or leave both blank to keep the saved bridge.","error");return;}
  if(enabled&&secret&&!/^[a-f0-9]{64}$/i.test(secret)){report("The private bridge key must contain exactly 64 hexadecimal characters. Copy only the key from prepareResearchBridge.","error");return;}
  const data=enabled?{enabled:true,authorizationConfirmed:true,studyId:field("study").value.trim(),waveId:field("wave").value.trim(),
    startsAt:new Date(field("start").value).getTime(),endsAt:new Date(field("end").value).getTime(),offeringIds:selected,
    ...(url?{bridgeUrl:url,bridgeSecret:secret}:{})}:{enabled:false};
  if(enabled&&(!Number.isFinite(data.startsAt)||!Number.isFinite(data.endsAt)||data.endsAt<=data.startsAt)){report("Choose a valid start and end.","error");return;}
  lock(true);report(enabled?"Verifying the private Forms bridge and saving…":"Turning off the invitation…","working");
  try{const result=await api(request("set_config",data));if(current(id)){const config=result.data.config;applyConfig(config);report(enabled?"Saved — invitation scheduled for "+config.offeringIds.length+" class offering(s), "+new Date(config.startsAt).toLocaleString()+" to "+new Date(config.endsAt).toLocaleString()+". The bridge key was saved securely and cleared from this form.":"Disabled. Students return to regular Home.","success");}}
  catch(error){if(current(id))report((error?.message||"Verification failed.")+" Settings were not confirmed. Your entered key is still masked; retry or reload settings to check the saved state.","error");}
  finally{if(current(id))lock(false);}
 }
 form.addEventListener("submit",e=>{e.preventDefault();void write(true);});
 disable.addEventListener("click",()=>void write(false));
 field("load").addEventListener("click",()=>void load());
 panel.addEventListener("toggle",()=>{if(panel.open&&form.hidden&&schoolId&&!busy)void load();});
 document.addEventListener("adminerva:school-ready",event=>{
  const d=event.detail||{};if(!d.roles?.includes("school_admin")){++epoch;schoolId="";panel.hidden=true;field("secret").value="";return;}
  if(schoolId===d.schoolId&&uid===auth.currentUser?.uid)return;
  ++epoch;uid=auth.currentUser?.uid;schoolId=d.schoolId;panel.hidden=false;busy=false;resetResult();
  field("secret").value="";field("url").value="";classes.replaceChildren();form.hidden=true;status.textContent="Research invitation settings are available for this school.";
  lock(false);
 });
}
