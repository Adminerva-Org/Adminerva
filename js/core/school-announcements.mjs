import {app,auth} from "./firebase-core.js?v=1.3.0";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
import {onAuthStateChanged} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-auth.js";
import {createTenantSchoolPicker} from "./tenant-school-picker.mjs?v=20261120";
import {createDisplayChannelManager} from "../class-tv/display-channel-manager.mjs?v=20261214-delegation2";
const el=id=>document.getElementById("sa-"+id);
const platform=location.pathname.endsWith("/platform-announcements.html");
const api=httpsCallable(getFunctions(app,"asia-southeast1"),platform?"platformAnnouncements":"schoolAnnouncements");
const form=el("form"),list=el("list"),status=el("status"),workspace=el("workspace");
const labels={all:platform?"All verified signed-in users":"All school members",student:"Students",teacher:"Teacher access (earlier notices)",faculty:"Faculty",non_teaching:"Non-Teaching Personnel",middle_management:"Middle Management",registrar:"Registrar personnel",school_admin:"School administrators",public_display:"Public Displays (TV)"};
const requestedNotice=new URLSearchParams(location.search).get("notice");
let noticePending=Boolean(requestedNotice),picker,mode="list",canManage=false,rows=[],cursor=null,busy=false,epoch=0,owner=null,editing=null,dirty=false,createId=null,clockOffset=0;
let displayDiscovery=0,mediaCatalog=null;
const displayApi=!platform?httpsCallable(getFunctions(app,"asia-southeast1"),"schoolClassTv"):null;
async function callDisplay(schoolId,action,data={}){
  const lease=picker.scope.lease();
  if(lease.schoolId!==schoolId||auth.currentUser?.uid!==lease.uid||picker.scope.current?.platformOverride)throw Error("School access changed.");
  const result=(await displayApi({...data,schoolId,action})).data;
  picker.scope.assertLease(lease);
  if(auth.currentUser?.uid!==lease.uid||result?.schoolId!==schoolId)throw Error("School access changed.");
  return result;
}
const displayManager=platform?null:createDisplayChannelManager({
  host:el("display-operations"),launch:el("display-open"),dialog:el("display-dialog"),status:el("display-status"),
  list:el("display-list"),reload:el("display-reload"),close:el("display-close"),call:callDisplay,operatorOnly:true
});
function clearDisplayOperations(){++displayDiscovery;displayManager?.clear();}
async function discoverDisplayOperations(){
  if(!displayManager||displayManager.isOpen())return;
  clearDisplayOperations();
  const current=picker.scope.current;
  if(!current||current.platformOverride||current.roles.includes("school_admin")||
     !current.roles.some(role=>["teacher","registrar"].includes(role)))return;
  const run=displayDiscovery;
  try{
    const result=await callDisplay(current.schoolId,"display_channel_catalog");
    if(run===displayDiscovery&&result.access==="department_operator")displayManager.setScope(current.schoolId);
  }catch{/* No verified assignment: keep the optional entry hidden. */}
}
function say(message){status.textContent=message;}
function selectedAudiences(){return platform?["all"]:[...form.querySelectorAll('input[name="audiences"]:checked')].map(input=>input.value);}
function setAudiences(values){if(platform)return;for(const input of form.querySelectorAll('input[name="audiences"]'))input.checked=values.includes(input.value);}
const displayLabels={all:"All public information displays",classroom:"Classroom TVs",lobby:"Lobby",faculty:"Faculty Room",registrar:"Registrar",finance:"Finance",canteen:"Canteen",library:"Library",school_store:"School Store",school_admin:"School Administration"};
function displayTargets(){return [...form.querySelectorAll('input[name="displayTargets"]:checked')].map(input=>input.value);}
function syncMediaPicker(selected=form.elements.mediaAssetId?.value||""){
  if(platform)return;
  const field=form.elements.mediaAssetId,wrap=el("media-picker");
  field.replaceChildren(new Option("No poster (text only)",""));
  for(const asset of mediaCatalog||[])field.add(new Option(asset.title+" · "+asset.width+" × "+asset.height,asset.assetId));
  if(selected&&!Array.from(field.options).some(option=>option.value===selected))field.add(new Option("Existing poster — unavailable; remove before saving",selected));
  field.value=selected;
  const display=selectedAudiences().includes("public_display");
  wrap.hidden=!display||(!mediaCatalog&&!selected);
  field.disabled=!display;
}
function syncPublicDisplay(){
  if(platform)return;
  const display=selectedAudiences().includes("public_display");
  syncMediaPicker();
  form.elements.title.maxLength=display?100:160;form.elements.body.maxLength=display?300:6000;
  form.elements.expiresAt.required=display;
  el("display-targets").hidden=!display;el("display-targets").disabled=!display;
  el("public-event").hidden=!display;
  form.elements.eventEnabled.disabled=!display;
  if(!display)form.elements.eventEnabled.checked=false;
  const enabled=display&&form.elements.eventEnabled.checked;
  el("event-dates").hidden=!enabled;
  for(const name of ["eventStartsAt","eventEndsAt"]){form.elements[name].disabled=!enabled;form.elements[name].required=enabled;}
  for(const name of ["pinned","notify","tickerUntil"]){const field=form.elements[name];field.disabled=display;if(display){if(field.type==="checkbox")field.checked=false;else field.value="";}}
}
if(!platform)el("display-targets").addEventListener("change",event=>{if(event.target.name!=="displayTargets")return;const selected=event.target;if(selected.checked)for(const input of el("display-targets").querySelectorAll("input"))if(input!==selected&&(selected.value==="all"||input.value==="all"))input.checked=false;dirty=true;});
if(!platform)form.elements.eventEnabled.addEventListener("change",()=>{syncPublicDisplay();dirty=true;});
function clearForm(){form.reset();syncPublicDisplay();form.hidden=true;editing=null;dirty=false;createId=null;}
function clear(){mediaCatalog=null;clearDisplayOperations();clearProposals();epoch++;rows=[];cursor=null;busy=false;mode="list";el("lifecycle").value="all";canManage=false;clearForm();list.replaceChildren();workspace.hidden=true;el("management").hidden=true;el("more").hidden=true;el("school").textContent="";controls();}
function platformManagementContext(){const root=document.getElementById("adminerva-nav");return root?.dataset.verifiedAccountUid===auth.currentUser?.uid&&root?.dataset.platformAdmin==="true"&&!root?.dataset.platformViewSchool;}
function controls(){
  if(el("public-editorial"))el("public-editorial").hidden=!canManage;
  el("fields").disabled=busy;
  for(const key of ["refresh","read","manage","new","more"])el(key).disabled=busy;
  for(const button of list.querySelectorAll("button"))button.disabled=busy;
  el("management").hidden=!canManage;el("new").hidden=!canManage||mode!=="manage";
  el("read").setAttribute("aria-pressed",String(mode==="list"));el("manage").setAttribute("aria-pressed",String(mode==="manage"));
  el("more").hidden=!cursor;el("lifecycle-wrap").hidden=mode!=="manage"||!canManage;el("lifecycle").disabled=busy;
}
function guardDiscard(){return !dirty||window.confirm("Discard the unsaved announcement?");}
async function scoped(action,details={}){
  if(platform){if(!["list","get"].includes(action)&&!platformManagementContext())throw Error("Switch to System Administration to manage platform announcements.");const uid=auth.currentUser?.uid;if(!uid||uid!==owner)throw Error("Account changed.");const result=await api({action,...details});if(auth.currentUser?.uid!==uid||owner!==uid)throw Error("Account changed.");return result.data;}
  const lease=picker.scope.lease();
  const result=await api({action,schoolId:lease.schoolId,...details});
  picker.scope.assertLease(lease);
  if(auth.currentUser?.uid!==lease.uid)throw Error("Account changed.");
  return result.data;
}
function make(tag,content,className){const node=document.createElement(tag);node.textContent=content;if(className)node.className=className;return node;}
function button(label,handler){const b=make("button",label,"sa-btn");b.type="button";b.onclick=handler;return b;}
function render(){
  const now=Date.now()+clockOffset;
  const visible=rows.filter(row=>mode==="manage"||row.expiresAt==null||row.expiresAt>now);
  list.replaceChildren();
  if(!visible.length){list.append(make("p",mode==="manage"?"No announcements match this status.":cursor?"No active notices on this page. Load more to check earlier notices.":"No announcements for your role yet.","sa-muted"));return;}
  for(const row of visible){
    const card=document.createElement("article");card.className="sa-card";card.id="notice-"+row.announcementId;card.dataset.priority=row.priority||"normal";
    const heading=make("h2",row.title);
    const time=row.publishedAt||row.updatedAt;
    const date=time?new Date(time).toLocaleString():"";
    card.append(heading,make("p",[row.pinned?"Pinned":"",mode==="manage"&&row.notify?"Notification Center":"",row.priority==="urgent"?"Urgent":row.priority==="important"?"Important":"",(row.audiences||[row.audience]).map(value=>labels[value]).filter(Boolean).join(", ")||"School",mode==="manage"?(row.status==="published"&&row.expiresAt!=null&&row.expiresAt<=now?"expired":row.status):"",date,row.scheduledAt&&mode==="manage"?"Scheduled for "+new Date(row.scheduledAt).toLocaleString():"",row.blockedReason||"",row.expiresAt?"Until "+new Date(row.expiresAt).toLocaleString():""].filter(Boolean).join(" · "),"sa-muted"),make("p",row.body,"sa-body"));
    if(mode==="manage"&&row.audiences?.includes("public_display"))card.append(make("p","Displays: "+(row.publicDisplayTargets??["all"]).map(value=>displayLabels[value]||"Unrecognized destination").join(", "),"sa-muted"));
    if(row.publicEvent)card.append(make("p","Public event · "+new Date(row.publicEvent.startsAt).toLocaleString()+" – "+new Date(row.publicEvent.endsAt).toLocaleString(),"sa-muted"));
    if(mode==="manage"&&row.departmentProposal)card.append(make("p",["Department proposal",row.reviewOutcome||"",row.reviewReason||""].filter(Boolean).join(" · "),"sa-muted"));
   if(mode==="manage"&&row.status!=="archived"){
      const actions=document.createElement("div");actions.className="sa-actions";
      if(row.status==="pending_review"){
        actions.append(button("Approve exact notice",()=>{if(!busy&&guardDiscard()&&window.confirm("Approve this exact public notice for the listed departments? Confirm it contains no confidential or personal information."))void mutate("proposal_approve",{announcementId:row.announcementId,expectedRevision:row.revision},"Department notice approved and published.");}));
        actions.append(button("Reject proposal",()=>{if(busy||!guardDiscard())return;const reason=window.prompt("Reason for rejection (visible to the author, maximum 300 characters):");if(reason===null)return;if(!reason.trim()||reason.trim().length>300){say("Enter a rejection reason of 1–300 characters.");return;}void mutate("proposal_reject",{announcementId:row.announcementId,expectedRevision:row.revision,reason:reason.trim()},"Department proposal rejected.");}));
      }
      if(row.status==="draft")actions.append(button("Edit draft",()=>openForm(row)));
      if(["scheduled","blocked"].includes(row.status))actions.append(button("Return to draft",()=>{if(!busy&&guardDiscard())void mutate("return_to_draft",{announcementId:row.announcementId,expectedRevision:row.revision},"Returned to draft. Review and publish when ready.");}));
      if(row.status==="published"&&!row.audiences?.includes("public_display")&&(row.expiresAt==null||row.expiresAt>now))actions.append(button(row.pinned?"Unpin":"Pin",()=>{if(!busy&&guardDiscard())void mutate("set_pin",{announcementId:row.announcementId,expectedRevision:row.revision,pinned:!row.pinned},row.pinned?"Announcement unpinned.":"Announcement pinned.");}));
      if(row.status!=="pending_review")actions.append(button(row.status==="draft"?"Archive draft":"Archive",()=>void archive(row)));card.append(actions);
    }
    list.append(card);
  }
}
async function load({more=false}={}){
  if(busy||!(platform?auth.currentUser?.uid:picker?.scope.current))return;
  const run=++epoch;busy=true;controls();say(more?"Loading more…":"Loading school announcements…");
  if(!more){rows=[];cursor=null;list.replaceChildren();}
  try{
    const deepLink=noticePending&&mode==="list"&&!more;
    noticePending=false;
    const result=await scoped(mode,{...(more?{cursor}:{}),...(mode==="manage"?{statusFilter:el("lifecycle").value}:{})});
    if(deepLink&&/^[a-f0-9-]{36}$/i.test(requestedNotice)){
      try{
        const detail=await scoped("get",{announcementId:requestedNotice});
        if(detail.item)result.items=[detail.item,...(result.items||[]).filter(item=>item.announcementId!==detail.item.announcementId)];
      }catch(error){if(error?.code!=="functions/not-found")throw error;}
    }
    if(run!==epoch)return;
    clockOffset=Number.isFinite(result.serverNow)?result.serverNow-Date.now():0;
    canManage=result.canManage===true&&(!platform||platformManagementContext());
    mediaCatalog=!platform&&canManage&&Array.isArray(result.mediaCatalog)?result.mediaCatalog.filter(a=>typeof a?.assetId==="string"&&/^[a-f0-9]{64}$/.test(a.assetId)&&typeof a.title==="string"&&a.status==="reviewed"):null;
    const next=Array.isArray(result.items)?result.items:[];
    rows=more?[...rows,...next.filter(item=>!rows.some(row=>row.announcementId===item.announcementId))]:next;
    cursor=result.nextCursor||null;workspace.hidden=false;render();if(deepLink)document.getElementById("notice-"+requestedNotice)?.scrollIntoView({block:"nearest"});say(rows.length?"Announcements loaded.":"You're up to date.");return true;
  }catch(error){
    if(run!==epoch)return;
    if(error?.code==="functions/permission-denied"||error?.code==="functions/unauthenticated"){clear();}
    else if(!more){list.replaceChildren();cursor=null;}
    say(error?.message||"Announcements could not be loaded. Refresh to retry.");
  }finally{if(run===epoch){busy=false;controls();}}
}
// This is the same Communications collection, not a TV-only bulletin store.
const proposalForm=platform?null:el("proposal-form");
let proposalEpoch=0,proposalBusy=false,proposalCursor=null,proposalDepartments=[],proposalId=null,proposalRows=[];
function proposalControls(){
  if(!proposalForm)return;
  el("proposal-fields").disabled=proposalBusy||!proposalDepartments.length;
  el("proposal-refresh").disabled=proposalBusy;el("proposal-more").disabled=proposalBusy;
  el("proposal-more").hidden=!proposalCursor;
  for(const b of el("proposal-list").querySelectorAll("button"))b.disabled=proposalBusy;
}
function clearProposals(){
  if(!proposalForm)return;
  ++proposalEpoch;proposalBusy=false;proposalCursor=null;proposalDepartments=[];proposalRows=[];proposalId=null;
  proposalForm.reset();el("proposal-departments").replaceChildren();el("proposal-list").replaceChildren();el("proposal-status").textContent="";el("proposals").hidden=true;proposalControls();
}
function renderProposals(){
  const list=el("proposal-list");list.replaceChildren();
  if(!proposalRows.length)list.append(make("p","No submitted notices on this page.","sa-muted"));
  for(const row of proposalRows){
    const item=make("article","","sa-card");
    const label=row.reviewOutcome==="rejected"?"Rejected":row.reviewOutcome==="withdrawn"?"Withdrawn":row.status==="pending_review"?"Awaiting approval":row.status==="published"?(row.expiresAt<=Date.now()+clockOffset?"Expired":"Published"):row.status==="archived"?"Archived":row.status;
    item.append(make("h4",row.title,"font-bold"),make("p",label+" · "+(row.publicDisplayTargets||[]).map(type=>displayLabels[type]||"Unknown department").join(", "),"sa-muted"),make("p",row.body,"sa-body"),make("p","Until "+new Date(row.expiresAt).toLocaleString(),"sa-muted"));
    if(row.reviewReason)item.append(make("p","Review reason: "+row.reviewReason,"sa-muted"));
    if(row.status==="pending_review")item.append(button("Withdraw proposal",()=>{if(!proposalBusy&&window.confirm("Withdraw this unapproved notice?"))void submitProposal("proposal_withdraw",{announcementId:row.announcementId,expectedRevision:row.revision});}));
    list.append(item);
  }
  proposalControls();
}
async function loadProposals({more=false,discover=false}={}){
  if(!proposalForm||proposalBusy||!picker?.scope.current||picker.scope.current.platformOverride)return;
  const current=picker.scope.current;
  if(current.roles.includes("school_admin")||!current.roles.some(role=>["teacher","registrar"].includes(role)))return;
  const run=++proposalEpoch;proposalBusy=true;proposalControls();el("proposal-status").textContent="Checking assigned departments…";
  try{
    const result=await scoped("proposal_list",more?{cursor:proposalCursor}:{});
    if(run!==proposalEpoch)return;
    if(result.schoolId!==current.schoolId||!Array.isArray(result.departments)||!result.departments.length||result.departments.some(key=>!["faculty","registrar","finance","canteen","library","school_store"].includes(key))||!Array.isArray(result.items))throw Error("Invalid proposal scope.");
    if(JSON.stringify(proposalDepartments)!==JSON.stringify(result.departments)){
      proposalForm.reset();proposalId=null;proposalDepartments=[...result.departments];
      proposalRows=[]; // Never retain previously visible rows across a department reassignment.
      const host=el("proposal-departments");host.replaceChildren();
      for(const key of proposalDepartments){const label=make("label",displayLabels[key],"sa-pin"),box=document.createElement("input");box.type="checkbox";box.name="departments";box.value=key;box.checked=proposalDepartments.length===1;label.prepend(box);host.append(label);}
    }
    proposalRows=more?[...proposalRows,...result.items.filter(item=>!proposalRows.some(row=>row.announcementId===item.announcementId))]:result.items;
    proposalCursor=result.nextCursor||null;el("proposals").hidden=false;renderProposals();el("proposal-status").textContent="Only submitted public notices for your currently assigned departments are shown.";
  }catch(error){
    if(run!==proposalEpoch)return;
    if(["functions/permission-denied","functions/unauthenticated"].includes(error?.code)){clearProposals();return;}
    if(!discover){proposalRows=[];proposalCursor=null;renderProposals();el("proposal-status").textContent=error?.message||"Proposals unavailable. Refresh to retry.";}
  }finally{if(run===proposalEpoch){proposalBusy=false;proposalControls();}}
}
async function submitProposal(action,payload){
  if(proposalBusy||!proposalDepartments.length)return;
  const run=++proposalEpoch;proposalBusy=true;proposalControls();el("proposal-status").textContent="Saving proposal…";
  try{
    await scoped(action,payload);if(run!==proposalEpoch)return;
    if(action==="proposal_submit"){proposalForm.reset();proposalId=null;if(proposalDepartments.length===1)proposalForm.querySelector('input[name="departments"]').checked=true;}
    proposalBusy=false;await loadProposals();
    if(run+1===proposalEpoch&&!el("proposals").hidden)el("proposal-status").textContent=action==="proposal_submit"?"Submitted for School Administrator review. It is not on TV yet.":"Proposal withdrawn.";
  }catch(error){
    if(run!==proposalEpoch)return;
    if(["functions/permission-denied","functions/unauthenticated"].includes(error?.code)){clearProposals();return;}
    el("proposal-status").textContent=error?.message||"Save could not be confirmed. Refresh before retrying.";
  }finally{if(run===proposalEpoch){proposalBusy=false;proposalControls();}}
}
if(proposalForm){
  proposalForm.onsubmit=event=>{
    event.preventDefault();if(proposalBusy||!proposalForm.reportValidity())return;
    const data=new FormData(proposalForm),targets=data.getAll("departments"),expiresAt=new Date(String(data.get("expiresAt"))).getTime();
    if(!targets.length||targets.some(key=>!proposalDepartments.includes(key))||!Number.isSafeInteger(expiresAt)||expiresAt<=Date.now()+clockOffset){el("proposal-status").textContent="Select assigned departments and a future display deadline.";return;}
    if(!window.confirm("Submit this public-safe message for administrator approval? It will not appear on TV until approved."))return;
    proposalId??=crypto.randomUUID();
    void submitProposal("proposal_submit",{announcementId:proposalId,title:String(data.get("title")).trim(),body:String(data.get("body")).trim(),publicDisplayTargets:targets,expiresAt});
  };
  el("proposal-refresh").onclick=()=>void loadProposals();
  el("proposal-more").onclick=()=>void loadProposals({more:true});
}
function localDate(value){
  if(!value)return "";
  const d=new Date(value),local=new Date(d.getTime()-d.getTimezoneOffset()*60000);
  return local.toISOString().slice(0,16);
}
function openForm(row=null){
  if(!canManage||busy||!guardDiscard())return;
  clearForm();editing=row;createId=row?null:crypto.randomUUID();
  form.elements.title.value=row?.title||"";form.elements.body.value=row?.body||"";setAudiences(row?.audiences||[row?.audience||"all"]);
  form.elements.priority.value=row?.priority||"normal";form.elements.pinned.checked=row?.pinned===true;form.elements.notify.checked=row?.notify===true;
  form.elements.scheduledAt.value=localDate(row?.scheduledAt);
  form.elements.expiresAt.value=localDate(row?.expiresAt);
  form.elements.tickerUntil.value=localDate(row?.tickerUntil);
  if(!platform){for(const input of form.querySelectorAll('input[name="displayTargets"]'))input.checked=(row?.publicDisplayTargets??["all"]).includes(input.value);form.elements.eventEnabled.checked=Boolean(row?.publicEvent);form.elements.eventStartsAt.value=localDate(row?.publicEvent?.startsAt);form.elements.eventEndsAt.value=localDate(row?.publicEvent?.endsAt);}
  if(!platform)syncMediaPicker(row?.mediaAssetId||"");
  syncPublicDisplay();
  el("form-title").textContent=row?"Edit draft":"New announcement";form.hidden=false;form.elements.title.focus();
}
async function mutate(action,payload,success){
  if(busy)return;
  const run=++epoch;busy=true;controls();say("Saving…");
  try{
    await scoped(action,payload);if(run!==epoch)return;
    clearForm();busy=false;const refreshed=await load();
    if(refreshed&&run+1===epoch)say(success);
  }catch(error){
    if(run!==epoch)return;
    if(["functions/permission-denied","functions/unauthenticated"].includes(error?.code)){clear();}
    say(error?.message||"Save could not be confirmed. Refresh to check before retrying.");
  }finally{if(run===epoch){busy=false;controls();}}
}
async function archive(row){
  if(busy||!guardDiscard()||!window.confirm("Archive this announcement? It will no longer appear to recipients."))return;
  clearForm();await mutate("archive",{announcementId:row.announcementId,expectedRevision:row.revision},"Announcement archived.");
}
form.addEventListener("input",event=>{
  dirty=true;
  if(event.target.name!=="audiences")return;
  if(event.target.checked){
    if(["all","public_display"].includes(event.target.value))setAudiences([event.target.value]);
    else for(const value of ["all","public_display"]){const input=form.querySelector('input[name="audiences"][value="'+value+'"]');if(input)input.checked=false;}
  }
  syncPublicDisplay();
});
form.addEventListener("submit",event=>{
  event.preventDefault();if(busy||!form.reportValidity())return;
  const publish=event.submitter?.value==="publish";
  const audiences=selectedAudiences();if(!audiences.length){say("Select at least one audience.");form.querySelector('input[name="audiences"]')?.focus();return;}
  if(publish&&audiences.includes("public_display")&&!window.confirm("Publish this notice to public-facing school displays? Visitors may see it. Confirm that it contains no confidential or personal information."))return;
  const payload={announcementId:editing?.announcementId||createId,title:form.elements.title.value,body:form.elements.body.value,audiences,priority:form.elements.priority.value,pinned:form.elements.pinned.checked,notify:form.elements.notify.checked};
  for(const key of ["expiresAt","tickerUntil","scheduledAt"])payload[key]=form.elements[key].value?new Date(form.elements[key].value).getTime():null;
  if(!platform&&audiences.includes("public_display")&&form.elements.eventEnabled.checked){
    const startsAt=new Date(form.elements.eventStartsAt.value).getTime(),endsAt=new Date(form.elements.eventEndsAt.value).getTime();
    if(!Number.isSafeInteger(startsAt)||!Number.isSafeInteger(endsAt)||startsAt>=endsAt||!payload.expiresAt||payload.expiresAt>endsAt){say("Choose valid event dates and a display deadline no later than the event end.");return;}
    payload.publicEvent={startsAt,endsAt};
  }else payload.publicEvent=null;
  payload.publicDisplayTargets=!platform&&audiences.includes("public_display")?displayTargets():null;
  if(!platform){
    const selected=audiences.includes("public_display")?form.elements.mediaAssetId.value:"";
    if(selected&&(payload.scheduledAt||payload.publicDisplayTargets?.includes("classroom"))){say("Posters require information-display destinations and cannot be scheduled yet.");return;}
    if(selected||editing?.mediaAssetId)payload.mediaAssetId=selected||null;
  }
  if(payload.publicDisplayTargets?.length===0){say("Select at least one public display destination.");return;}
  if(editing)payload.expectedRevision=editing.revision;else payload.publish=publish;
  void mutate(editing?(publish?"publish":"update"):"create",payload,publish?(payload.scheduledAt?"Announcement scheduled.":platform?"Platform announcement published.":"Announcement published in the school workspace."):"Draft saved.");
});
el("cancel").onclick=()=>{if(guardDiscard())clearForm();};
el("new").onclick=()=>openForm();
el("read").onclick=()=>{if(mode!=="list"&&guardDiscard()){clearForm();mode="list";void load();}};
el("manage").onclick=()=>{if(canManage&&mode!=="manage"&&guardDiscard()){clearForm();mode="manage";void load();}};
el("lifecycle").onchange=()=>{if(!busy)void load();};
el("more").onclick=()=>void load({more:true});
el("refresh").onclick=()=>{if(busy||!guardDiscard())return;clearForm();if(platform||picker.scope.current){void load();if(!platform){void discoverDisplayOperations();void loadProposals({discover:true});}}else void picker.load().catch(error=>say(error.message));};
if(!platform)picker=createTenantSchoolPicker({host:el("picker"),status,
  onBeforeChange:async()=>{if(proposalBusy)throw Error("Finish the proposal operation before switching schools.");if(displayManager?.isOpen()||displayManager?.isBusy())throw Error("Close display operations before switching schools.");if(busy||!guardDiscard())throw Error("Finish the current announcement before switching schools.");clear();},
  onReady:scope=>{
    const current=scope.current;if(!current)return;
    if(current.platformOverride){clear();say("School communications require an actual school membership.");return;}
    el("school").textContent=current.name;workspace.hidden=false;void load();void discoverDisplayOperations();void loadProposals({discover:true});
  }
});
if(platform)document.addEventListener("adminerva:role-ready",()=>{if(owner&&auth.currentUser?.uid===owner&&!busy&&mode==="list")void load();});
onAuthStateChanged(auth,user=>{
  if(owner===user?.uid)return;owner=user?.uid||null;clear();picker?.signOut();
  if(platform){if(user?.emailVerified){el("school").textContent="Across Adminerva institutions";void load();}else say("Sign in with a verified account to view platform announcements.");}
  else if(user)void picker.load().catch(error=>say(error.message));else say("Sign in to view school announcements.");
});
setInterval(()=>{if(mode==="list"&&rows.some(row=>row.expiresAt!=null&&row.expiresAt<=Date.now()+clockOffset)){rows=rows.filter(row=>row.expiresAt==null||row.expiresAt>Date.now()+clockOffset);render();}},1000);
window.addEventListener("pageshow",event=>{if(event.persisted){clear();picker?.signOut();if(auth.currentUser){if(platform){el("school").textContent="Across Adminerva institutions";void load();}else void picker.load().catch(error=>say(error.message));}}});

window.addEventListener("pagehide",()=>{clearDisplayOperations();clearProposals();});
