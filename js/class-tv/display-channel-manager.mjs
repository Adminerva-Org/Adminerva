// School Admin channel directory. Credential actions are gated by the server.
const modes={information_tv:"Information TV",operational_tv:"Operational TV",interactive_kiosk:"Interactive kiosk"};
function element(tag,text,classes=""){
 const node=document.createElement(tag);node.textContent=text;node.className=classes;return node;
}
export function createDisplayChannelManager({host,launch,dialog,status,list,form,name,location,type,mode,save,cancel,reload,close,call,operatorOnly=false}){
 let school=null,turn=0,busy=false,types=[],rows=[],editing=null,ready=false,activationAvailable=false,departmentActivationAvailable=false,queueAvailable=false;
 const buttonClass="av-btn min-h-[44px] whitespace-normal";
 function message(text){status.textContent=text;}
 const eligible=row=>["lobby","faculty","registrar","finance","canteen","library","school_store","school_admin"].includes(row.channelType)&&row.displayMode==="information_tv";
 const canActivate=row=>row.channelType==="lobby"?activationAvailable:departmentActivationAvailable;
 function clearCodes(){for(const output of list.querySelectorAll("[data-display-code]")){output.textContent="";output.hidden=true;}for(const button of list.querySelectorAll("[data-copy-code]"))button.hidden=true;}
 function state(value){
  busy=value;
  dialog.setAttribute("aria-busy",String(value));
  reload.disabled=value;close.disabled=value;if(cancel)cancel.disabled=value;
  for(const control of form?.elements||[])control.disabled=value||!ready;
  for(const control of list.querySelectorAll("button,input,select"))control.disabled=value||!ready||control.dataset.queueDisabled==="true";
 }
 function resetEditor(row=null){
  if(operatorOnly)return;
  editing=row;name.value=row?.name||"";location.value=row?.location||"";
  type.replaceChildren();
  for(const option of types)type.append(new Option(option.label,option.channelType));
  if(row)type.value=row.channelType;
  updateModes(row?.displayMode);
  save.textContent=row?"Save draft changes":"Create draft";
  cancel.hidden=!row;
 }
 function updateModes(selected){
  const entry=types.find(row=>row.channelType===type.value);
  mode.replaceChildren();
  for(const value of entry?.modes||[])if(Object.hasOwn(modes,value))mode.append(new Option(modes[value],value));
  if(selected&&[...mode.options].some(option=>option.value===selected))mode.value=selected;
 }
 function current(s,g){return school===s&&turn===g&&dialog.open;}
 function clear(){
  ++turn;school=null;ready=false;activationAvailable=false;departmentActivationAvailable=false;queueAvailable=false;clearCodes();types=[];rows=[];editing=null;
  if(dialog.open)dialog.close();
  list.replaceChildren();resetEditor();state(false);message("");host.hidden=true;
 }
 function setScope(s){
  if(s===school)return;
  clear();school=s||null;host.hidden=!school;
 }
 function render(){
  list.replaceChildren();
  if(!rows.length){list.append(element("p",operatorOnly?"No active information displays are available for your assigned departments.":"No departmental channel drafts yet.","text-sm text-slate-600"));return;}
  for(const row of rows){
   const card=element("article","","border rounded-lg p-3 space-y-2 break-words");
   const label=types.find(item=>item.channelType===row.channelType)?.label||"Planned channel";
   card.append(element("h3",row.name,"font-bold"),element("p",label+" · "+(modes[row.displayMode]||"Planned mode"),"text-sm"),
    element("p","Locator: "+row.locator+(row.location?" · "+row.location:""),"text-xs text-slate-600"),
    element("p",row.status==="active"?"Active — access code assigned":row.status==="disabled"?"Disabled — previous code retired":"Draft — inactive; no access code","text-sm font-semibold text-slate-700"));
   const actions=element("div","","flex flex-wrap gap-2");
   const edit=element("button","Edit draft",buttonClass);edit.type="button";edit.onclick=()=>{if(!busy&&ready){resetEditor(row);name.focus();}};
   const archive=element("button","Archive draft",buttonClass);archive.type="button";
   archive.onclick=()=>{if(!busy&&ready&&window.confirm("Archive this inactive channel draft?"))void change("archive_display_channel_draft",{channelId:row.channelId,expectedRevision:row.revision});};
   if(!operatorOnly&&row.status==="draft")actions.append(edit,archive);
   const data={channelId:row.channelId,expectedRevision:row.revision};
   const control=(text,handler)=>{const button=element("button",text,buttonClass);button.type="button";button.onclick=handler;actions.append(button);return button;};
   if(eligible(row)){
     const panel=element("form","","grid gap-2 border-t pt-3");panel.hidden=true;
     const settings=row.presentation||{welcome:"Welcome",theme:"midnight",layout:"board",rotationSeconds:15};
     const field=(label,input)=>{const wrap=element("label",label,"block text-sm font-semibold");input.className="block w-full min-w-0 rounded border px-2 min-h-[44px] text-base";wrap.append(input);panel.append(wrap);return input;};
     const welcome=field("Public welcome message",document.createElement("input"));welcome.required=true;welcome.maxLength=100;welcome.value=settings.welcome;
     const theme=field("Color theme",document.createElement("select"));
     for(const [key,label] of [["midnight","Midnight"],["ocean","Ocean"],["forest","Forest"],["burgundy","Burgundy"],["light","Light"]])theme.append(new Option(label,key));
     theme.value=settings.theme;
     const layout=field("Announcement layout",document.createElement("select"));
     layout.append(new Option("Board — three notices per page","board"),new Option("Spotlight — one large notice","spotlight"));layout.value=settings.layout;
     const rotation=field("Seconds per notice page",document.createElement("input"));rotation.type="number";rotation.required=true;rotation.min="10";rotation.max="60";rotation.step="1";rotation.value=String(settings.rotationSeconds);
     const submit=element("button","Save display appearance",buttonClass);submit.type="submit";
     panel.append(element("p","Changes apply on the next feed refresh. The access code and paired devices stay the same. Use public-safe text only.","text-xs text-slate-600"),submit);
     panel.onsubmit=event=>{event.preventDefault();if(busy||!ready||!panel.reportValidity())return;if(!window.confirm("Save this public-facing display appearance?"))return;void change("update_display_channel_presentation",{...data,presentation:{welcome:welcome.value.trim(),theme:theme.value,layout:layout.value,rotationSeconds:Number(rotation.value)}});};
     control("Display appearance",()=>{if(busy||!ready)return;panel.hidden=!panel.hidden;if(!panel.hidden)welcome.focus();});
     card.append(panel);
     const servicePanel=element("form","","grid gap-2 border-t pt-3");servicePanel.hidden=true;
     const serviceField=(label,input)=>{const wrap=element("label",label,"block text-sm font-semibold");input.className="block w-full min-w-0 rounded border px-2 min-h-[44px] text-base";wrap.append(input);servicePanel.append(wrap);return input;};
     const info=row.serviceInfo||{hours:"",instructions:"",status:"information_only",statusUntil:null};
     const hours=serviceField("Published operating hours",document.createElement("input"));hours.maxLength=120;hours.value=info.hours;hours.placeholder="Mon–Fri, 8:00 AM–4:00 PM";
     const instructions=serviceField("Public service instructions",document.createElement("input"));instructions.maxLength=180;instructions.value=info.instructions;
     const availability=serviceField("Reported availability",document.createElement("select"));
     for(const [key,label] of [["information_only","No live status reported"],["open","Open"],["limited","Limited service"],["closed","Closed"]])availability.append(new Option(label,key));
     availability.value=info.statusUntil&&info.statusUntil<=Date.now()?"information_only":info.status;
     const until=serviceField("Status expires (your device time)",document.createElement("input"));until.type="datetime-local";
     if(info.statusUntil&&info.statusUntil>Date.now()){const d=new Date(info.statusUntil);until.value=new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,16);}
     const syncUntil=()=>{until.required=availability.value!=="information_only";until.parentElement.hidden=!until.required;if(!until.required)until.value="";};availability.onchange=syncUntil;syncUntil();
     const saveInfo=element("button","Save service information",buttonClass);saveInfo.type="submit";
     const removeInfo=element("button","Remove service information",buttonClass);removeInfo.type="button";
     removeInfo.onclick=()=>{if(!busy&&ready&&window.confirm("Remove the public service information from this channel?"))void change("update_display_channel_service_info",{...data,serviceInfo:null});};
     servicePanel.append(element("p","Only public-safe text. Reported status expires within 24 hours; hours and instructions remain until changed. The system does not infer whether the office is open.", "text-xs text-slate-600"),saveInfo,removeInfo);
     servicePanel.onsubmit=event=>{event.preventDefault();if(busy||!ready||!servicePanel.reportValidity())return;
       const status=availability.value,statusUntil=status==="information_only"?null:new Date(until.value).getTime();
       if(statusUntil!==null&&(!Number.isSafeInteger(statusUntil)||statusUntil<=Date.now()||statusUntil>Date.now()+86400000)){message("Choose a status deadline within the next 24 hours.");return;}
       if(!hours.value.trim()&&!instructions.value.trim()&&status==="information_only"){message("Enter operating hours or instructions, or remove the existing information.");return;}
       if(window.confirm("Publish this public service information on the selected display?"))void change("update_display_channel_service_info",{...data,serviceInfo:{hours:hours.value.trim(),instructions:instructions.value.trim(),status,statusUntil}});
     };
     control("Service information",()=>{if(busy||!ready)return;servicePanel.hidden=!servicePanel.hidden;if(!servicePanel.hidden)hours.focus();});
     card.append(servicePanel);
   }
   if(!operatorOnly&&eligible(row)&&canActivate(row)&&["draft","disabled"].includes(row.status)){
     control(row.channelType==="lobby"?"Activate lobby TV":"Activate information TV",()=>{if(!busy&&ready&&window.confirm("Activate this public information display and generate its access code?"))void change("activate_display_channel",data);});
   }
   if(queueAvailable&&row.enabled&&row.status==="active"&&["registrar","finance","canteen","library","school_store","school_admin"].includes(row.channelType)&&row.displayMode==="information_tv"){
     const queuePanel=element("section","","space-y-2 border-t pt-3");queuePanel.hidden=true;
     control("Anonymous queue",()=>{if(busy||!ready)return;if(!queuePanel.hidden){queuePanel.hidden=true;queuePanel.replaceChildren();return;}void queueAction(row,queuePanel);});
     card.append(queuePanel);
   }
   if(!operatorOnly&&eligible(row)&&row.status==="active"){
     if(canActivate(row)){
       const output=element("output","","block font-mono text-lg break-all");output.dataset.displayCode="";output.hidden=true;
       const reveal=control("Show / hide access code",()=>{if(!busy&&ready){if(!output.hidden){clearCodes();return;}void showCode(row,output,copy);}});
       const copy=control("Copy access code",async()=>{if(busy||output.hidden)return;try{await navigator.clipboard.writeText(output.textContent.replaceAll("-",""));message("Access code copied.");}catch{message("Copy the visible code manually.");}});
       copy.dataset.copyCode="";copy.hidden=true;
       card.append(output);
       control("Rotate access code",()=>{if(!busy&&ready&&window.confirm("Retire the old code and disconnect all devices for this channel?"))void change("rotate_display_channel_code",data);});
     }
     const devices=element("div","","space-y-2 border-t pt-2");devices.hidden=true;devices.dataset.devicePanel="";
     control("Authorized devices",()=>{if(busy||!ready)return;if(!devices.hidden){devices.replaceChildren();devices.hidden=true;return;}void showDevices(row,devices);});
     card.append(devices);
     control(row.channelType==="lobby"?"Disable lobby TV":"Disable information TV",()=>{if(!busy&&ready&&window.confirm("Disable this information display, close any open queue, and permanently retire its access code?"))void change("disable_display_channel",data);});
   }
   card.append(actions);list.append(card);
  }
 }
 async function queueAction(row,panel,action="display_queue_get",details={}){
  if(!school||!ready||busy||!queueAvailable)return;
  const s=school,g=turn;clearCodes();state(true);panel.hidden=false;panel.replaceChildren(element("p","Loading queue…","text-sm"));
  try{
   const result=await call(s,action,{channelId:row.channelId,...details});
   if(!current(s,g))return;
   const q=result?.queue;
   if(result?.schoolId!==s||result.channelId!==row.channelId||!q||!Number.isSafeInteger(q.revision)||q.revision<0||!["not_started","open","closed","expired"].includes(q.state)||!Array.isArray(q.waiting)||q.waiting.length>50||q.waiting.some(n=>!Number.isInteger(n)||n<1||n>999)||(q.current!==null&&(!Number.isInteger(q.current)||q.current<1||q.current>999)))throw Error("Unexpected queue response");
   const ticket=n=>"Q"+String(n).padStart(3,"0");
   panel.replaceChildren(element("h4","Anonymous queue","font-bold"),element("p","Manual visitor ticket numbers only. No names or account information.","text-xs text-slate-600"));
   if(result.issued!=null)panel.append(element("p","Issued ticket: "+ticket(result.issued),"text-xl font-bold"));
   panel.append(element("p",q.state==="open"?"Now serving: "+(q.current===null?"—":ticket(q.current))+" · "+q.waiting.length+" waiting":q.state==="expired"?"Queue expired.":"Queue not open.","text-sm font-semibold"));
   const btn=(label,handler)=>{const button=element("button",label,buttonClass);button.type="button";button.onclick=handler;panel.append(button);return button;};
   const invoke=(next,extra={})=>{if(!busy&&ready)void queueAction(row,panel,next,{expectedRevision:q.revision,...extra});};
   btn("Refresh queue",()=>{if(!busy&&ready)void queueAction(row,panel);});
   if(q.state==="open"){
     const expiry=new Intl.DateTimeFormat(undefined,{dateStyle:"short",timeStyle:"short"}).format(q.expiresAtMs);
     panel.append(element("p","Session ends "+expiry,"text-xs"));
     if(q.waiting.length)panel.append(element("p","Waiting: "+q.waiting.map(ticket).join(", "),"text-sm break-words"));
     const issue=btn("Issue ticket",()=>invoke("display_queue_issue"));issue.dataset.queueDisabled=String(q.waiting.length>=50||q.lastTicket>=999);
     const next=btn("Call next",()=>invoke("display_queue_next"));next.dataset.queueDisabled=String(q.current!==null||!q.waiting.length);
     const finish=btn("Finish current",()=>invoke("display_queue_finish"));finish.dataset.queueDisabled=String(q.current===null);
     btn("Close queue",()=>{if(window.confirm("Close this queue and clear any unfinished tickets?"))invoke("display_queue_close");});
   }else if(q.state==="expired"){
     btn("Close expired queue",()=>{if(window.confirm("Close the expired queue and clear unfinished tickets?"))invoke("display_queue_close");});
   }else{
     const label=element("label","Session duration","block text-sm font-semibold"),duration=element("select","","block rounded border min-h-[44px]");
     for(const h of [1,2,4,8,12])duration.append(new Option(h+" hour"+(h===1?"":"s"),String(h)));duration.value="4";label.append(duration);panel.append(label);
     btn("Open queue",()=>{if(window.confirm("Open an anonymous queue for this display? Ticket numbering starts at Q001."))invoke("display_queue_open",{expiresAtMs:(Number.isSafeInteger(result.serverNow)?result.serverNow:Date.now())+Number(duration.value)*3600000});});
   }
   message(action==="display_queue_issue"?"Ticket issued. Give the displayed number to the visitor.":"Queue updated.");
  }catch(error){if(current(s,g)){if(["functions/permission-denied","functions/unauthenticated"].includes(error?.code)){ready=false;list.replaceChildren();message("Display access changed. Refresh to verify your assignment.");return;}panel.replaceChildren(element("p","Queue state could not be confirmed. Refresh before issuing another ticket.","text-sm"));const retry=element("button","Refresh queue",buttonClass);retry.type="button";retry.onclick=()=>void queueAction(row,panel);panel.append(retry);message("Queue update could not be confirmed.");}}
  finally{if(current(s,g))state(false);}
 }
 async function showDevices(row,panel,deviceId=null){
  if(!school||!ready||busy||!dialog.open)return;
  const s=school,g=turn;clearCodes();panel.replaceChildren();panel.hidden=false;
  state(true);message(deviceId?"Revoking device authorization…":"Loading authorized devices…");
  try{
   const data={channelId:row.channelId,expectedRevision:row.revision,...(deviceId?{deviceId}:{})};
   const result=await call(s,deviceId?"revoke_display_channel_device":"display_channel_devices",data);
   if(!current(s,g))return;
   if(result?.schoolId!==s||result.channel?.channelId!==row.channelId||result.channel?.revision!==row.revision||
     !Number.isSafeInteger(result.maxDevices)||result.maxDevices<1||result.maxDevices>100||
     !Array.isArray(result.devices)||result.devices.length>result.maxDevices||
     result.devices.some(d=>!d||typeof d.deviceId!=="string"||! /^[A-Za-z0-9_-]{22}$/.test(d.deviceId)||
       !Number.isSafeInteger(d.pairedAtMs)||!Number.isSafeInteger(d.expiresAtMs)||d.expiresAtMs<d.pairedAtMs||
       d.pairedAtMs<0||d.expiresAtMs>8640000000000000))throw Error("Invalid device list");
   panel.append(element("p",result.devices.length+" of "+result.maxDevices+" authorized devices","font-bold text-sm"),
     element("p","An authorization may belong to an offline screen. This is not live connection monitoring.","text-xs text-slate-600"));
   for(const device of result.devices){
    const item=element("div","","rounded border p-2 space-y-1");
    const date=value=>new Intl.DateTimeFormat(undefined,{dateStyle:"medium",timeStyle:"short"}).format(value);
    item.append(element("p","Device "+device.deviceId,"font-mono text-xs break-all"),
      element("p","Paired "+date(device.pairedAtMs)+" · Authorized until "+date(device.expiresAtMs),"text-xs"));
    const revoke=element("button","Revoke device",buttonClass);revoke.type="button";
    revoke.onclick=()=>{if(!busy&&ready&&window.confirm("Revoke this device’s authorization? Other devices and the channel code will remain unchanged."))void showDevices(row,panel,device.deviceId);};
    item.append(revoke);panel.append(item);
   }
   message(deviceId?"Device authorization revoked.":"Authorized devices loaded.");
  }catch{if(current(s,g)){panel.replaceChildren();panel.hidden=true;ready=false;message("Device state could not be confirmed. Refresh before retrying.");}}
  finally{if(current(s,g))state(false);}
 }
 async function showCode(row,output,copy){
  if(!school||!ready||busy||!canActivate(row))return;
  const s=school,g=turn;clearCodes();state(true);message("Retrieving access code…");
  try{
   const result=await call(s,"reveal_display_channel_code",{channelId:row.channelId,expectedRevision:row.revision});
   if(!current(s,g))return;
   if(result?.schoolId!==s||result.channel?.channelId!==row.channelId||result.channel?.revision!==row.revision||! /^[0-9A-HJKMNP-TV-Z]{8}$/.test(result.code||""))throw Error("Invalid code response");
   output.textContent=result.code.slice(0,4)+"-"+result.code.slice(4);output.hidden=false;copy.hidden=false;message("Access code shown. Share only with authorized display operators.");
  }catch{if(current(s,g)){clearCodes();ready=false;message("Code could not be retrieved. Refresh the directory before retrying.");}}
  finally{if(current(s,g))state(false);}
 }
 async function load(){
  if(!school||busy||!dialog.open)return;
  const s=school,g=turn;ready=false;clearCodes();state(true);message("Loading display channels…");
  try{
   const result=await call(s,"display_channel_catalog");
   if(!current(s,g))return;
   if(result?.schoolId!==s||typeof result.activationAvailable!=="boolean"||!Array.isArray(result.types)||!Array.isArray(result.channels))throw Error("Invalid directory");
   if(operatorOnly?result.access!=="department_operator":result.access==="department_operator")throw Error("Unexpected directory authority");
   activationAvailable=!operatorOnly&&result.activationAvailable;departmentActivationAvailable=!operatorOnly&&result.departmentActivationAvailable===true;queueAvailable=result.queueAvailable===true;
   types=result.types.filter(row=>row?.channelType!=="classroom"&&Array.isArray(row.modes));
   rows=result.channels.filter(row=>row&&types.some(t=>t.channelType===row.channelType)&&((row.enabled===false&&row.status==="draft")||(eligible(row)&&((row.enabled===true&&row.status==="active")||(row.enabled===false&&row.status==="disabled")))));
   if(rows.length!==result.channels.length||operatorOnly&&rows.some(row=>!row.enabled||row.status!=="active"||!eligible(row)||["lobby","school_admin"].includes(row.channelType)))throw Error("Unexpected channel state");
   ready=true;render();resetEditor();message(operatorOnly?(result.departmentOperationsAvailable===true?"Operate public information and anonymous queues for your assigned departments.":"Department display operations are not available yet."):departmentActivationAvailable?"Manage public-only school and departmental information TVs. Operational displays and kiosks remain drafts.":activationAvailable?"Manage lobby information TVs. Other departmental channels remain drafts.":"Plan department TVs and kiosks here. Activation is not yet available.");
  }catch{if(current(s,g)){rows=[];list.replaceChildren();message("Channel directory unavailable. Refresh to retry.");}}
  finally{if(current(s,g))state(false);}
 }
 async function change(action,data){
  if(!school||!ready||busy||!dialog.open)return;
  const s=school,g=turn;clearCodes();state(true);message("Saving channel…");
  try{
   const result=await call(s,action,data);
   if(!current(s,g))return;
   if(result?.schoolId!==s||typeof result.channel?.enabled!=="boolean")throw Error("Unexpected save response");
   state(false);await load();
   if(current(s,g)&&ready)message(action==="update_display_channel_service_info"?"Service information saved. Existing access code and devices are unchanged.":action==="update_display_channel_presentation"?"Display appearance saved. Existing access code and devices are unchanged.":result.channel.enabled?"Channel saved. Use Show / hide access code when needed.":result.channel.status==="disabled"?"Channel disabled. Previous access code retired.":"Channel draft saved. No display access has been enabled.");
  }catch(error){
   if(current(s,g)){
    ready=false;
    if(["functions/permission-denied","functions/unauthenticated"].includes(error?.code)){list.replaceChildren();message("Display access changed. Refresh to verify your assignment.");return;}
    message(error?.code==="functions/failed-precondition"?"Channel changed. Refresh before editing again.":"Save could not be confirmed. Refresh the directory before retrying.");
   }
  }finally{if(current(s,g))state(false);}
 }
 launch.onclick=()=>{if(!school||dialog.open)return;++turn;dialog.showModal();void load();};
 reload.onclick=()=>void load();
 close.onclick=()=>{if(!busy)dialog.close();};
 if(!operatorOnly){cancel.onclick=()=>resetEditor();type.onchange=()=>updateModes();}
 dialog.addEventListener("cancel",event=>{if(busy)event.preventDefault();});
 dialog.addEventListener("close",()=>{if(dialog.open)return;++turn;ready=false;activationAvailable=false;departmentActivationAvailable=false;queueAvailable=false;clearCodes();types=[];rows=[];list.replaceChildren();resetEditor();state(false);message("");});
 if(!operatorOnly)form.onsubmit=event=>{
  event.preventDefault();
  if(!ready||busy)return;
  const data={name:name.value,location:location.value,channelType:type.value,displayMode:mode.value,expectedRevision:editing?.revision??0};
  if(editing)data.channelId=editing.channelId;
  void change(editing?"update_display_channel_draft":"create_display_channel_draft",data);
 };
 clear();
 return {setScope,clear,isBusy:()=>busy,isOpen:()=>dialog.open};
}
