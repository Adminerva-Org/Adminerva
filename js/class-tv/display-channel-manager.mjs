// School Admin only. This is a draft directory, not a device authorization UI.
const modes={information_tv:"Information TV",operational_tv:"Operational TV",interactive_kiosk:"Interactive kiosk"};
function element(tag,text,classes=""){
 const node=document.createElement(tag);node.textContent=text;node.className=classes;return node;
}
export function createDisplayChannelManager({host,launch,dialog,status,list,form,name,location,type,mode,save,cancel,reload,close,call}){
 let school=null,turn=0,busy=false,types=[],rows=[],editing=null,ready=false;
 const buttonClass="av-btn min-h-[44px] whitespace-normal";
 function message(text){status.textContent=text;}
 function state(value){
  busy=value;
  dialog.setAttribute("aria-busy",String(value));
  reload.disabled=value;close.disabled=value;cancel.disabled=value;
  for(const control of form.elements)control.disabled=value||!ready;
  for(const button of list.querySelectorAll("button"))button.disabled=value||!ready;
 }
 function resetEditor(row=null){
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
  ++turn;school=null;ready=false;types=[];rows=[];editing=null;
  if(dialog.open)dialog.close();
  list.replaceChildren();resetEditor();state(false);message("");host.hidden=true;
 }
 function setScope(s){
  if(s===school)return;
  clear();school=s||null;host.hidden=!school;
 }
 function render(){
  list.replaceChildren();
  if(!rows.length){list.append(element("p","No departmental channel drafts yet.","text-sm text-slate-600"));return;}
  for(const row of rows){
   const card=element("article","","border rounded-lg p-3 space-y-2 break-words");
   const label=types.find(item=>item.channelType===row.channelType)?.label||"Planned channel";
   card.append(element("h3",row.name,"font-bold"),element("p",label+" · "+(modes[row.displayMode]||"Planned mode"),"text-sm"),
    element("p","Locator: "+row.locator+(row.location?" · "+row.location:""),"text-xs text-slate-600"),
    element("p","Draft — inactive; no access code","text-sm font-semibold text-slate-700"));
   const actions=element("div","","flex flex-wrap gap-2");
   const edit=element("button","Edit draft",buttonClass);edit.type="button";edit.onclick=()=>{if(!busy&&ready){resetEditor(row);name.focus();}};
   const archive=element("button","Archive draft",buttonClass);archive.type="button";
   archive.onclick=()=>{if(!busy&&ready&&window.confirm("Archive this inactive channel draft?"))void change("archive_display_channel_draft",{channelId:row.channelId,expectedRevision:row.revision});};
   actions.append(edit,archive);card.append(actions);list.append(card);
  }
 }
 async function load(){
  if(!school||busy||!dialog.open)return;
  const s=school,g=turn;ready=false;state(true);message("Loading planned channels…");
  try{
   const result=await call(s,"display_channel_catalog");
   if(!current(s,g))return;
   if(result?.schoolId!==s||result.activationAvailable!==false||!Array.isArray(result.types)||!Array.isArray(result.channels))throw Error("Invalid directory");
   types=result.types.filter(row=>row?.draftOnly===true&&row.channelType!=="classroom"&&Array.isArray(row.modes));
   rows=result.channels.filter(row=>row?.enabled===false&&row.status==="draft"&&types.some(t=>t.channelType===row.channelType));
   if(rows.length!==result.channels.length)throw Error("Unexpected channel state");
   ready=true;render();resetEditor();message("Plan department TVs and kiosks here. Activation is not yet available.");
  }catch{if(current(s,g)){rows=[];list.replaceChildren();message("Channel directory unavailable. Refresh to retry.");}}
  finally{if(current(s,g))state(false);}
 }
 async function change(action,data){
  if(!school||!ready||busy||!dialog.open)return;
  const s=school,g=turn;state(true);message("Saving channel draft…");
  try{
   const result=await call(s,action,data);
   if(!current(s,g))return;
   if(result?.schoolId!==s||result.channel?.enabled!==false)throw Error("Unexpected save response");
   state(false);await load();
   if(current(s,g)&&ready)message("Channel draft saved. No display access has been enabled.");
  }catch(error){
   if(current(s,g)){
    ready=false;
    message(error?.code==="functions/failed-precondition"?"Channel changed. Refresh before editing again.":"Save could not be confirmed. Refresh the directory before retrying.");
   }
  }finally{if(current(s,g))state(false);}
 }
 launch.onclick=()=>{if(!school||dialog.open)return;++turn;dialog.showModal();void load();};
 reload.onclick=()=>void load();
 close.onclick=()=>{if(!busy)dialog.close();};
 cancel.onclick=()=>resetEditor();
 type.onchange=()=>updateModes();
 dialog.addEventListener("cancel",event=>{if(busy)event.preventDefault();});
 dialog.addEventListener("close",()=>{if(dialog.open)return;++turn;ready=false;types=[];rows=[];list.replaceChildren();resetEditor();state(false);message("");});
 form.onsubmit=event=>{
  event.preventDefault();
  if(!ready||busy)return;
  const data={name:name.value,location:location.value,channelType:type.value,displayMode:mode.value,expectedRevision:editing?.revision??0};
  if(editing)data.channelId=editing.channelId;
  void change(editing?"update_display_channel_draft":"create_display_channel_draft",data);
 };
 clear();
 return {setScope,clear,isBusy:()=>busy,isOpen:()=>dialog.open};
}
