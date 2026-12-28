import {app,auth} from "../core/firebase-core.js?v=1.3.0";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
import {appendClassroomPosts,prependClassroomComments,classroomPageCursor,classroomReadRevoked} from "../core/classroom-pagination.mjs?v=1.0.0";
import {createTenantSchoolPicker} from "../core/tenant-school-picker.mjs?v=4.0.0";
import {beginContentLoading,setApplicationState} from "../core/application-state.mjs?v=20261227-ux1";

const functions=getFunctions(app,"asia-southeast1");
const analyticsApi=httpsCallable(functions,"schoolTeacherAnalytics");
const streamApi=httpsCallable(functions,"schoolClassroomStream");
const assessmentApi=httpsCallable(functions,"schoolAssessments");
const academicsApi=httpsCallable(functions,"schoolAcademics");
const planningApi=httpsCallable(functions,"schoolPlanning");
const initialRoute=new URLSearchParams(location.search);
let requestedOfferingId=String(initialRoute.get("offeringId")||""),requestedSchoolId=String(initialRoute.get("schoolId")||"");
let pendingMaterialHandoff=initialRoute.get("draftMaterial")==="1"?{schoolId:requestedSchoolId,offeringId:requestedOfferingId,week:initialRoute.get("materialWeek")||"",mapId:initialRoute.get("materialMap")||"",version:Number(initialRoute.get("materialVersion")),unitId:initialRoute.get("materialUnit")||""}:null;
function clearMaterialRoute(url){for(const key of ["draftMaterial","materialWeek","materialMap","materialVersion","materialUnit"])url.searchParams.delete(key);}
const el=id=>document.getElementById(id);
const form=el("teacherClassroomForm"),select=el("teacherClassroomOffering");
let picker=null,offerings=[],posts=[],classwork=[],rosterStudents=[],busy=false,epoch=0,loadedOffering="",editing=null,composerOffering="";
let nextPostCursor=null;
const commentDrafts=new Map();
let canPost=false,canComment=false,classworkError="",classworkHealthError="",rosterError="",classroomSettings={participationMode:"teacher_only",revision:0},mutedPersonIds=new Set();
let classworkHealth=new Map(),classworkSummary=null,preparationPlans=[],officialMeetings=[],teachingTeam=[],
  primaryTeacherUid="",primaryNeedsReview=false;
const fields=["Kind","Title","Body","Link","Pinned","Topic","RelatedTask","CurriculumUnit"];
let materialCurriculumAvailable=false,curriculumLoading=false,curriculumOptionsKey="",curriculumOptionValues=new Set();
let materialAssessmentLinksAvailable=false;
let materialTopicsAvailable=false;
let composerDraftKey="",draftState="ready",draftMessage="",composerSaving=false;
const volatileDrafts=new Map();
function make(tag,cls,text){const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=String(text);return n;}
function date(value){return value?new Date(value).toLocaleString():"";}
function label(item){return [item?.subject,item?.section,item?.term,item?.year].filter(Boolean).join(" · ");}
function current(){return offerings.find(item=>item.offeringId===select.value)||null;}
function syncOfferingUrl(offeringId){
  const url=new URL(location.href),schoolId=picker?.scope.current?.schoolId;
  if(schoolId)url.searchParams.set("schoolId",schoolId);else url.searchParams.delete("schoolId");
  if(offeringId)url.searchParams.set("offeringId",offeringId);else url.searchParams.delete("offeringId");
  if(!pendingMaterialHandoff)clearMaterialRoute(url);
  if(url.href!==location.href){
    history.replaceState(history.state,"",url.pathname+url.search+url.hash);
    document.dispatchEvent(new Event("adminerva:navigation-context-changed"));
  }
}
function say(message,error=false){el("teacherClassroomStatus").textContent=message;el("teacherClassroomStatus").className="text-sm mt-3 "+(error?"text-rose-700":"text-slate-600");}
function readComposer(){const data={};for(const name of fields){const field=el("teacherClassroom"+name);data[name.toLowerCase()]=name==="Pinned"?field.checked:field.value;}return data;}
function fillComposer(data={}){for(const name of fields){const field=el("teacherClassroom"+name),value=data[name.toLowerCase()];if(name==="Pinned")field.checked=Boolean(value);else {if((name==="RelatedTask"||name==="CurriculumUnit")&&value&&![...field.options].some(option=>option.value===value))field.add(new Option(name==="RelatedTask"?"Previously selected assessment · verify availability":"Previously selected curriculum unit · verify availability",value));field.value=value??(name==="Kind"?"announcement":"");}}}
function draftKey(id){
  const uid=auth.currentUser?.uid,schoolId=picker?.scope.current?.schoolId;
  return uid&&schoolId&&picker?.scope.current?.uid===uid&&id?"adminerva:classroom-draft:"+uid+":"+schoolId+":"+id:"";
}
function draftHasContent(data){return Boolean(data.title||data.body||data.link||data.pinned||data.topic||data.relatedtask||data.curriculumunit||data.kind&&data.kind!=="announcement");}
function draftFeedback(state,message){draftState=state;draftMessage=message;setApplicationState(el("teacherClassroomDraftStatus"),state,message);}
function publishedMaterialTasks(items,offeringId){
  return items.filter(item=>item.offeringId===offeringId&&item.published===true&&!["archived","cancelled"].includes(item.lifecycle));
}
function refreshMaterialTaskOptions(){
  const field=el("teacherClassroomRelatedTask"),previous=field.value;
  const available=publishedMaterialTasks(classwork,loadedOffering);
  field.replaceChildren(new Option("No linked assessment",""),...available.map(item=>new Option(item.title||"Assessment",item.taskId)));
  if(previous&&!available.some(item=>item.taskId===previous))field.add(new Option("Previously selected assessment · unavailable",previous));
  field.value=previous;
}
function materialHandoffSeed(request,context,existing,topicAvailable){
  if(!request?.schoolId||!request.offeringId||request.schoolId!==context?.schoolId||request.offeringId!==context.offeringId)return null;
  if(draftHasContent(existing))return {preserve:true};
  const selection=typeof request.mapId==="string"&&/^[a-f0-9]{64}$/.test(request.mapId)&&Number.isSafeInteger(request.version)&&request.version>0&&typeof request.unitId==="string"&&/^[-A-Za-z0-9_]{1,330}$/.test(request.unitId)
    ?JSON.stringify([request.mapId,request.version,request.unitId]):"";
  return {preserve:false,kind:"material",topic:topicAvailable&&/^Week [1-9][0-9]?$/.test(request.week)?request.week:"",curriculumunit:selection};
}
async function consumeMaterialHandoff(){
  if(!pendingMaterialHandoff)return;
  const context=verifiedClassroom(),request=pendingMaterialHandoff;
  if(!context||!canPost)return;
  pendingMaterialHandoff=null;
  const url=new URL(location.href);clearMaterialRoute(url);history.replaceState(history.state,"",url.pathname+url.search+url.hash);
  const seed=materialHandoffSeed(request,context,readComposer(),materialTopicsAvailable);
  if(!seed)return;
  if(seed.preserve){draftFeedback("attention","Existing unpublished draft kept. Finish or clear it before preparing this lesson material.");return;}
  fillComposer(seed);keepDraft();
  draftFeedback("attention",seed.curriculumunit?"Material draft prepared with a planner unit awaiting verification. Review before publishing.":"Material draft prepared. Add student-facing content and review before publishing.");
  if(seed.curriculumunit){
    if(materialCurriculumAvailable)await loadCurriculumOptions({duringHandoff:true});
    else el("teacherClassroomCurriculumStatus").textContent="Official linking is unavailable on this server. Retain the draft or explicitly clear its unit.";
  }
}
function curriculumKey(unit){
  return unit&&typeof unit.mapId==="string"&&Number.isSafeInteger(unit.version)&&typeof unit.unitId==="string"?JSON.stringify([unit.mapId,unit.version,unit.unitId]):"";
}
function parseCurriculumKey(value){
  if(!value)return null;
  try{const [mapId,version,unitId]=JSON.parse(value);return typeof mapId==="string"&&Number.isSafeInteger(version)&&version>0&&typeof unitId==="string"?{mapId,version,unitId}:null;}catch{return null;}
}
function resetCurriculumOptions(){
  curriculumOptionsKey="";curriculumOptionValues.clear();curriculumLoading=false;
  el("teacherClassroomCurriculumUnit").replaceChildren(new Option("No official unit linked",""));
  el("teacherClassroomCurriculumStatus").textContent="Load the official units for this class when needed.";
}
async function loadCurriculumOptions({duringHandoff=false}={}){
  const context=verifiedClassroom(),turn=epoch,key=composerDraftKey,edit=editing;
  if((busy&&!duringHandoff)||curriculumLoading||!context||!materialCurriculumAvailable||editing?.curriculumUnit)return;
  curriculumOptionsKey="";curriculumOptionValues.clear();
  curriculumLoading=true;syncControls();
  el("teacherClassroomCurriculumStatus").textContent="Loading official curriculum…";
  try{
    const map=await scoped(planningApi,"get_curriculum_map",{offeringId:context.offeringId});
    if(turn!==epoch||key!==composerDraftKey||edit!==editing||!verifiedClassroom()||context.offeringId!==loadedOffering)return;
    if(map.schoolId!==context.schoolId)throw Error("Curriculum scope changed.");
    const field=el("teacherClassroomCurriculumUnit"),previous=field.value,units=map.published?.content?.units||[],version=map.published?.version;
    const choices=units.map(unit=>new Option("Week "+unit.week+" · "+unit.title+" · v"+version,curriculumKey({mapId:map.mapId,version,unitId:unit.unitId})));
    field.replaceChildren(new Option("No official unit linked",""),...choices);
    if(previous&&!choices.some(o=>o.value===previous))field.add(new Option("Previous selection · no longer current",previous));
    field.value=previous;curriculumOptionsKey=key;curriculumOptionValues=new Set(choices.map(o=>o.value));
    el("teacherClassroomCurriculumStatus").textContent=previous&&!curriculumOptionValues.has(previous)?"The draft references a unit/version that is no longer current. Choose a current unit or explicitly clear the link.":previous&&duringHandoff?"Planner unit verified. Review the material and publish when ready.":choices.length?"Choose an official unit. Publication pins this version; it does not record delivery or mastery.":"No official curriculum units have been published for this class.";
  }catch(error){
    if(turn===epoch&&key===composerDraftKey&&edit===editing){curriculumOptionsKey="";curriculumOptionValues.clear();el("teacherClassroomCurriculumStatus").textContent=error?.message||"Official curriculum could not load. Retry when available.";}
  }finally{if(turn===epoch&&key===composerDraftKey){curriculumLoading=false;syncControls();}}
}
function composerDetails(){
  const material=el("teacherClassroomKind").value==="material",topic=el("teacherClassroomTopic");
  el("teacherClassroomTopicWrap").hidden=!material||!materialTopicsAvailable&&!topic.value;
  const related=el("teacherClassroomRelatedTask");
  el("teacherClassroomCurriculumWrap").hidden=!material||!materialCurriculumAvailable&&!el("teacherClassroomCurriculumUnit").value;
  if(editing?.curriculumUnit)el("teacherClassroomCurriculumStatus").textContent="Pinned: "+editing.curriculumUnit.unitTitle+" · version "+editing.curriculumUnit.version;
  el("teacherClassroomRelatedTaskWrap").hidden=!material||!materialAssessmentLinksAvailable&&!related.value;
  el("teacherClassroomRelatedTaskHint").textContent=!materialAssessmentLinksAvailable?"Link editing is unavailable on this server; your draft is retained.":classworkError?"Assessment list unavailable. Refresh before selecting a new link.":"Only published assessments in this classroom. Does not change assessment settings.";
  el("teacherClassroomTopicHint").textContent=materialTopicsAvailable?"Use the same label for related published materials.":"Topic editing is not available on the current server. Refresh after deployment; your draft is retained.";
  el("teacherClassroomBodyCount").textContent=el("teacherClassroomBody").value.length+" / 6000";
  el("teacherClassroomComposerContext").textContent=loadedOffering&&current()&&composerDraftKey===draftKey(current().offeringId)?"Posting to: "+label(current()):"Choose a verified classroom first.";
}
function keepDraft(){
  composerDetails();
  if(editing){draftFeedback("attention","Unsaved post edits. Save changes to update the published post.");return;}
  if(!composerDraftKey||composerDraftKey!==draftKey(composerOffering))return;
  const data=readComposer();
  volatileDrafts.set(composerDraftKey,data);
  try{
    sessionStorage.setItem(composerDraftKey,JSON.stringify(data));
    draftFeedback("saved",draftHasContent(data)?"Draft saved in this browser tab. Not published.":"No unpublished content.");
  }catch{draftFeedback("attention","Browser storage unavailable. Draft retained on this page only; keep this page open.");}
}
function restoreDraft(id){
  editing=null;composerOffering=id;composerDraftKey=draftKey(id);
  let data=volatileDrafts.get(composerDraftKey)||{},available=true;
  if(composerDraftKey&&!volatileDrafts.has(composerDraftKey))try{data=JSON.parse(sessionStorage.getItem(composerDraftKey)||"{}")||{};}catch{available=false;}
  fillComposer(data);el("teacherClassroomPostOptions").open=Boolean(data.link||data.pinned);
  draftFeedback(!available?"attention":draftHasContent(data)?"attention":"ready",
    !available?"Browser draft storage unavailable.":draftHasContent(data)?"Unpublished draft restored.":"Drafts are private to this browser tab.");
  syncControls();
}
function dropDraft(id){
  const key=draftKey(id);if(!key||key!==composerDraftKey)return;
  volatileDrafts.set(key,{});
  try{sessionStorage.removeItem(key);}catch{}
}
function participationLabel(mode){
  return ({teacher_only:"Teacher only · students read",comments_only:"Students may comment",posts_comments:"Students may post and comment"})[mode]||"Teacher only · students read";
}
function syncControls(){
  select.disabled=busy||!offerings.length;
  el("teacherClassroomRefresh").disabled=busy;
  el("teacherClassroomOlder").disabled=busy;
  for(const id of ["teacherClassroomSearch","teacherClassroomFilter","teacherClassroomFilterClear"])el(id).disabled=busy||!loadedOffering;
  for(const id of ["teacherClassroomRosterSearch","teacherClassroomRosterClear"])el(id).disabled=busy||!loadedOffering||Boolean(rosterError);
  for(const control of el("teacherClassroomRoster").querySelectorAll("button"))control.disabled=busy;
  const ready=!busy&&canPost&&Boolean(current())&&loadedOffering===current()?.offeringId&&Boolean(composerDraftKey)&&composerDraftKey===draftKey(loadedOffering);
  for(const control of form.querySelectorAll("input,textarea,select,button"))control.disabled=!ready;
  el("teacherClassroomKind").disabled=!ready||Boolean(editing);
  el("teacherClassroomTopic").disabled=!ready||!materialTopicsAvailable&& !el("teacherClassroomTopic").value;
  el("teacherClassroomRelatedTask").disabled=!ready||!materialAssessmentLinksAvailable&&!el("teacherClassroomRelatedTask").value;
  el("teacherClassroomCurriculumUnit").disabled=!ready||Boolean(editing?.curriculumUnit)||curriculumLoading;
  el("teacherClassroomCurriculumLoad").disabled=!ready||!materialCurriculumAvailable||curriculumLoading||Boolean(editing?.curriculumUnit);
  el("teacherClassroomDraftMaterial").disabled=!ready||Boolean(editing);
  el("teacherClassroomMaterialTopic").disabled=busy||!loadedOffering;
  el("teacherClassroomPublish").textContent=composerSaving?(editing?"Saving changes…":"Publishing…"):editing?"Save changes":"Publish to classroom";
  if(composerSaving)el("teacherClassroomPublish").setAttribute("aria-busy","true");else el("teacherClassroomPublish").removeAttribute("aria-busy");
  el("teacherClassroomCancelEdit").hidden=!editing;
  el("teacherClassroomComposerTitle").textContent=editing?"Edit classroom post":"Share an update";
  composerDetails();
  setApplicationState(el("teacherClassroomDraftStatus"),draftState,draftMessage||"Drafts are private to this browser tab.");
  for(const id of ["teacherClassroomWorkSearch","teacherClassroomWorkFilter","teacherClassroomWorkClear"])el(id).disabled=busy||!loadedOffering||Boolean(classworkError);
  const participationReady=!busy&&Boolean(loadedOffering);
  el("teacherClassroomParticipation").disabled=!participationReady;
  el("teacherClassroomParticipationSave").disabled=!participationReady;
  for(const control of el("teacherClassroomPosts").querySelectorAll("button,input,textarea"))control.disabled=busy;
}
function setBusy(value){busy=value;syncControls();updateClassLinks();}
async function scoped(api,action,details={}){
  const lease=picker.scope.lease();
  if(auth.currentUser?.uid!==lease.uid)throw Error("Sign in again before continuing.");
  const result=(await api({schoolId:lease.schoolId,action,...details})).data;
  picker.scope.assertLease(lease);if(auth.currentUser?.uid!==lease.uid)throw Error("Account changed.");return result;
}
function renderParticipation(){
  const selectNode=el("teacherClassroomParticipation"),status=el("teacherClassroomParticipationStatus");
  selectNode.value=classroomSettings.participationMode||"teacher_only";
  status.textContent=loadedOffering?
    participationLabel(classroomSettings.participationMode)+" · revision "+Number(classroomSettings.revision||0)+
      (mutedPersonIds.size?" · "+mutedPersonIds.size+" muted student"+(mutedPersonIds.size===1?"":"s"):""):
    "Choose a classroom to manage student participation.";
}
function renderComments(post,card){
  const comments=Array.isArray(post.comments)?post.comments:[];
  const section=make("section","mt-4 border-t border-slate-100 pt-3");
  const heading=make("div","flex items-center justify-between gap-3");
  heading.append(make("p","text-xs font-extrabold uppercase tracking-wide text-slate-500",comments.length+" comment"+(comments.length===1?"":"s")+(post.nextCommentCursor?" loaded · older available":"")));
  section.append(heading);
  if(post.nextCommentCursor){
    const older=make("button","mt-2 min-h-[44px] rounded-lg border border-slate-300 px-3 text-sm font-bold","Load older comments");older.type="button";older.disabled=busy;
    older.addEventListener("click",()=>void loadHistory(post.postId));section.append(older);
  }
  if(comments.length){
    const list=make("div","mt-2 space-y-2");
    for(const comment of comments){
      const row=make("div","rounded-lg bg-slate-50 border border-slate-200 px-3 py-2");
      const top=make("div","flex items-start justify-between gap-3"),meta=make("p","text-xs text-slate-500",
        (comment.authorName||"Class member")+" · "+(comment.authorRole==="student"?"Student":"Teacher")+" · "+date(comment.createdAt));
      top.append(meta);
      if(comment.canDelete){
        const remove=make("button","text-xs font-bold text-rose-700","Remove");remove.type="button";
        remove.addEventListener("click",()=>void removeComment(comment));top.append(remove);
      }
      row.append(top,make("p","text-sm text-slate-700 whitespace-pre-wrap break-words mt-1",comment.body||""));
      list.append(row);
    }section.append(list);
  }
  if(canComment){
    const commentForm=make("form","mt-3 flex gap-2"),input=make("input","min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm");
    input.type="text";input.maxLength=2000;input.placeholder="Comment as teacher…";input.required=true;input.value=commentDrafts.get(post.postId)||"";
    input.addEventListener("input",()=>commentDrafts.set(post.postId,input.value));
    const submit=make("button","rounded-lg bg-slate-800 text-white px-3 py-2 text-xs font-bold","Comment");submit.type="submit";
    commentForm.append(input,submit);
    commentForm.addEventListener("submit",event=>{event.preventDefault();const body=input.value.trim();if(body)void addComment(post,body);});
    section.append(commentForm);
  }
  card.append(section);
}
function renderPosts(){
  const host=el("teacherClassroomPosts"),older=el("teacherClassroomOlder");host.replaceChildren();
  older.hidden=!loadedOffering||!nextPostCursor;older.disabled=busy;
  const kind=el("teacherClassroomFilter").value,term=el("teacherClassroomSearch").value.trim().toLowerCase();
  el("teacherClassroomFilterClear").hidden=kind==="all"&&!el("teacherClassroomSearch").value;
  const visible=posts.filter(post=>(kind==="all"||post.kind===kind)&&(!term||[post.title,post.body,post.topicLabel,post.authorName,...(post.comments||[]).map(c=>c.body)].some(v=>String(v||"").toLowerCase().includes(term))))
    .sort((a,b)=>Number(b.pinned)-Number(a.pinned)||Number(b.createdAt||0)-Number(a.createdAt||0));
  el("teacherClassroomPostCount").textContent=loadedOffering?visible.length+" of "+posts.length+" loaded posts"+(nextPostCursor?" · Older posts available; search covers loaded posts and comments.":""):"";
  if(!loadedOffering){host.append(make("p","text-sm text-slate-600 p-4","Select a classroom and load its posts."));return;}
  if(!visible.length){host.append(make("div","rounded-2xl border border-dashed border-slate-300 bg-white p-6 text-center text-sm text-slate-600",nextPostCursor?"No loaded posts match. Load older posts to continue searching.":posts.length?"No posts match your filters.":"No classroom posts yet."));return;}
  for(const post of visible){
    const student=post.authorRole==="student";
    const card=make("article","rounded-2xl border bg-white shadow-sm p-4 sm:p-5 "+(post.pinned?"border-cyan-300":student?"border-violet-200":"border-slate-200"));
    const top=make("div","flex flex-wrap items-start justify-between gap-3"),identity=make("div","min-w-0 break-words");
    const eyebrow=(post.pinned?"Pinned · ":"")+(student?"Student post":(post.kind||"post"));
    identity.append(make("p","text-xs uppercase tracking-wider font-bold "+(student?"text-violet-700":post.pinned?"text-cyan-800":"text-slate-500"),eyebrow),
      make("h3","text-lg font-extrabold mt-1",post.title||"Classroom update"),
      make("p","text-xs text-slate-500 mt-1",(post.authorName||"Class member")+" · "+date(post.createdAt)+(Number(post.revision)>1?" · edited":"")));
    if(post.kind==="material"&&post.topicLabel)identity.append(make("p","text-xs font-bold text-sky-800 mt-1 break-words",post.topicLabel));
    if(post.curriculumUnit)identity.append(make("p","text-xs text-slate-600 mt-1 break-words","Official unit: "+post.curriculumUnit.unitTitle+" · v"+post.curriculumUnit.version));
    top.append(identity);
    const actions=make("div","flex flex-wrap gap-2");
    if(post.canEdit){
      const edit=make("button","rounded-lg border border-slate-300 px-3 py-2 text-xs font-bold","Edit");edit.type="button";edit.addEventListener("click",()=>beginEdit(post));actions.append(edit);
      if(!student){
        const pin=make("button","rounded-lg border border-slate-300 px-3 py-2 text-xs font-bold",post.pinned?"Unpin":"Pin");pin.type="button";pin.addEventListener("click",()=>void changePin(post));actions.append(pin);
      }
    }
    if(post.canModerate){
      const remove=make("button","rounded-lg border border-rose-200 px-3 py-2 text-xs font-bold text-rose-700","Remove");remove.type="button";remove.addEventListener("click",()=>void archivePost(post));actions.append(remove);
    }
    if(actions.children.length)top.append(actions);
    card.append(top);
    if(post.body)card.append(make("p","whitespace-pre-wrap break-words text-sm text-slate-700 mt-3 leading-6",post.body));
    if(post.linkUrl)try{const url=new URL(post.linkUrl);if(["http:","https:"].includes(url.protocol)){const link=make("a","inline-block mt-3 text-sm font-bold text-cyan-800 underline break-all","Open shared link ↗");link.href=url.href;link.target="_blank";link.rel="noopener noreferrer";card.append(link);}}catch{}
    renderComments(post,card);host.append(card);
  }
}
function currentTeachingRole(){
  const row=teachingTeam.find(teacher=>teacher.uid===auth.currentUser?.uid);
  return row?.role||"";
}
function renderTeachingTeam(){
  const host=el("teacherClassroomTeachingTeam");host.replaceChildren();
  if(!current()||!loadedOffering)return;
  if(!teachingTeam.length){
    host.append(make("span","rounded-full border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs font-bold text-amber-900","No active teaching team"));
    return;
  }
  for(const teacher of teachingTeam){
    const mine=teacher.uid===auth.currentUser?.uid,primary=teacher.role==="primary",
      cls=primary?"border-emerald-200 bg-emerald-50 text-emerald-900":"border-slate-200 bg-white text-slate-700";
    host.append(make("span","rounded-full border px-3 py-1.5 text-xs font-bold "+cls,
      (primary?"Primary Teacher: ":"Co-teacher: ")+teacher.name+(mine?" · You":"")));
  }
  if(primaryNeedsReview){
    host.append(make("span","rounded-full border border-amber-300 bg-amber-100 px-3 py-1.5 text-xs font-extrabold text-amber-950",
      "Primary Teacher needs School Admin review"));
  }
}
const scheduleDayNames={mon:"Mon",tue:"Tue",wed:"Wed",thu:"Thu",fri:"Fri",sat:"Sat"};
function renderOfficialSchedule(){
  const host=el("teacherClassroomSchedule");host.replaceChildren();
  if(!current()||!loadedOffering)return;
  if(!officialMeetings.length){
    host.append(make("span","rounded-full border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-bold text-slate-600","Official schedule not set"));
    return;
  }
  const sorted=[...officialMeetings].sort((a,b)=>Object.keys(scheduleDayNames).indexOf(a.day)-Object.keys(scheduleDayNames).indexOf(b.day)||
    String(a.startTime).localeCompare(String(b.startTime)));
  for(const meeting of sorted){
    host.append(make("span","rounded-full border border-violet-200 bg-violet-50 px-3 py-1.5 text-xs font-bold text-violet-900",
      [scheduleDayNames[meeting.day]||meeting.day,meeting.startTime+"–"+meeting.endTime,meeting.room||""].filter(Boolean).join(" · ")));
  }
}
// Only verified current context can create class-specific handoffs. Route values
// are navigation hints, not grants; destination workspaces verify access again.
function classroomDestination(page,schoolId,fields={}){
  if(!schoolId)return "";
  const params=new URLSearchParams({schoolId});
  for(const [key,value] of Object.entries(fields))if(value)params.set(key,String(value));
  return page+"?"+params.toString();
}
function initialClassroomChoice(items,previous,requested,requestedSchool,verifiedSchool){
  const has=id=>Boolean(id&&items.some(item=>item.offeringId===id));
  if(requestedSchool&&requestedSchool!==verifiedSchool)return "";
  if(previous)return has(previous)?previous:"";
  if(requested)return has(requested)?requested:"";
  return items.length===1?items[0].offeringId:"";
}
function verifiedClassroom(){
  const scope=picker?.scope.current,item=current();
  return scope&&scope.uid===auth.currentUser?.uid&&scope?.roles?.includes("teacher")&&item&&loadedOffering===item.offeringId?{schoolId:scope.schoolId,offeringId:item.offeringId}:null;
}
function setHandoff(id,href){
  const link=el(id);
  if(href){link.href=href;link.removeAttribute("aria-disabled");link.removeAttribute("tabindex");}
  else{link.removeAttribute("href");link.setAttribute("aria-disabled","true");link.setAttribute("tabindex","-1");}
}
function updateClassLinks(){
  const context=verifiedClassroom(),schoolId=context?.schoolId,offeringId=context?.offeringId;
  const target=(page,fields)=>!busy&&context?classroomDestination(page,schoolId,fields):"";
  setHandoff("teacherClassroomSubmissionsLink",target("school-gradebook.html",{view:"submissions",offeringId}));
  setHandoff("teacherClassroomGradesLink",target("school-gradebook.html",{view:"results",offeringId}));
  setHandoff("teacherClassroomRecordLink",target("class-record.html",{offering:offeringId}));
  setHandoff("teacherClassroomAssessmentLink",target("assessment-studio.html",{offeringId}));
  setHandoff("teacherClassroomPlanLink",target("lesson-planner.html",{offeringId}));
  setHandoff("teacherClassroomDeliveryLink",target("lesson-planner.html",{offeringId,instructionView:"delivery"}));
  setHandoff("teacherClassroomScheduleLink",target("schedule.html",{}));
  el("teacherClassroomContext").textContent=context?[picker.scope.current.name||schoolId,label(current())].filter(Boolean).join(" · "):"No verified classroom selected.";
}
const metricTone={
  slate:["bg-slate-50","border-slate-200","text-slate-900","text-slate-700"],
  amber:["bg-amber-50","border-amber-200","text-amber-900","text-amber-700"],
  indigo:["bg-indigo-50","border-indigo-200","text-indigo-900","text-indigo-700"],
  violet:["bg-violet-50","border-violet-200","text-violet-900","text-violet-700"],
  emerald:["bg-emerald-50","border-emerald-200","text-emerald-900","text-emerald-700"]
};
function metricCard(label,value,tone="slate"){
  const palette=metricTone[tone]||metricTone.slate;
  const card=make("div","rounded-lg border px-3 py-2 "+palette[0]+" "+palette[1]);
  card.append(make("strong","block text-lg leading-5 "+palette[2],Number(value||0).toLocaleString()),
    make("span","block text-[11px] font-bold mt-1 "+palette[3],label));
  return card;
}
function gradebookTaskHref(item,view="review"){
  return classroomDestination("school-gradebook.html",verifiedClassroom()?.schoolId,{view,offeringId:item.offeringId,task:item.taskId});
}
function renderActionQueue(){
  const panel=el("teacherClassroomActionQueuePanel"),host=el("teacherClassroomActionQueue"),
    count=el("teacherClassroomActionQueueCount");
  host.replaceChildren();panel.hidden=true;count.textContent="";
  if(!loadedOffering||classworkHealthError)return;
  if(classwork.some(item=>item.canReview===true&&!classworkHealth.has(item.taskId))){
    panel.hidden=false;count.textContent="Unavailable";
    host.append(make("p","rounded-lg border border-amber-200 bg-white p-3 text-xs text-amber-900","Review counts are incomplete. Refresh before concluding that no classwork needs action."));return;
  }
  const queue=[];
  for(const item of classwork){
    if(item.canReview!==true)continue;
    const health=classworkHealth.get(item.taskId);if(!health)continue;
    if(Number(health.awaitingGrade)>0)queue.push({
      priority:0,item,label:health.awaitingGrade+" submission"+(health.awaitingGrade===1?"":"s")+" awaiting grade",
      detail:"Submitted work is ready for review.",view:"review",action:"Review now"
    });
    if(Number(health.draftGrades)>0)queue.push({
      priority:1,item,label:health.draftGrades+" draft grade"+(health.draftGrades===1?"":"s")+" not published",
      detail:"Review the saved drafts before releasing results.",view:"review",action:"Review drafts"
    });
    if(Number(health.revisionRequested)>0)queue.push({
      priority:2,item,label:health.revisionRequested+" revision request"+(health.revisionRequested===1?"":"s")+" pending",
      detail:"Learners are working on requested revisions or have not resubmitted yet.",view:"submissions",action:"Track revisions"
    });
    if(Number(health.notSubmitted)>0)queue.push({
      priority:3,item,label:health.notSubmitted+" learner"+(health.notSubmitted===1?"":"s")+" not submitted",
      detail:"No submission is recorded for these active linked learners.",view:"submissions",action:"Open submissions"
    });
  }
  queue.sort((a,b)=>a.priority-b.priority||(a.item.dueAt||0)-(b.item.dueAt||0)||String(a.item.title).localeCompare(String(b.item.title)));
  if(!queue.length){
    panel.hidden=false;count.textContent="0";
    host.append(make("p","rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900",
      "No current classwork state requires teacher action. Published results and future deadlines remain visible below."));
    return;
  }
  panel.hidden=false;count.textContent=queue.length+" item"+(queue.length===1?"":"s");
  for(const entry of queue.slice(0,10)){
    const row=make("div","flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 rounded-lg border border-amber-100 bg-white p-3"),
      text=make("div","min-w-0");
    text.append(make("strong","block text-sm text-slate-900",entry.item.title||"Assessment"),
      make("span","block text-xs font-bold text-amber-900 mt-1",entry.label),
      make("span","block text-xs text-slate-500 mt-1",entry.detail));
    const link=make("a","shrink-0 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-extrabold text-amber-900",entry.action);
    link.href=gradebookTaskHref(entry.item,entry.view);row.append(text,link);host.append(row);
  }
  if(queue.length>10)host.append(make("p","text-xs text-amber-900","Showing the 10 highest-priority actions. Open Submissions or Review & Grade for the full class queue."));
}
function renderPreparation(){
  const host=el("teacherClassroomPreparation"),count=el("teacherClassroomPreparationCount");host.replaceChildren();
  count.textContent=loadedOffering?preparationPlans.length+" linked plan"+(preparationPlans.length===1?"":"s"):"";
  if(!loadedOffering){host.append(make("p","text-xs text-cyan-900","Choose a classroom to load linked preparation."));return;}
  if(classworkHealthError){count.textContent="Unavailable";host.append(make("p","text-xs text-amber-900","Linked preparation could not load. Refresh or open the Lesson Planner."));return;}
  if(!preparationPlans.length){
    const row=make("div","rounded-lg border border-dashed border-cyan-200 bg-white/70 p-3");
    row.append(make("p","text-xs text-cyan-950","No saved lesson plan is linked to this class yet."));
    const link=make("a","inline-block mt-2 text-xs font-extrabold text-cyan-800 underline","Start planning for this class →");
    link.href=classroomDestination("lesson-planner.html",verifiedClassroom()?.schoolId,{offeringId:loadedOffering});row.append(link);host.append(row);return;
  }
  for(const plan of preparationPlans.slice(0,4)){
    const row=make("div","flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 rounded-lg border border-cyan-100 bg-white p-3");
    const text=make("div","min-w-0");
    text.append(make("strong","block text-sm text-slate-900",plan.courseWeek||plan.subject||"Lesson plan"),
      make("span","block text-xs text-slate-500 mt-1",[plan.academicTerm,plan.dateRange,plan.version?"v"+plan.version:""].filter(Boolean).join(" · ")));
    const link=make("a","shrink-0 text-xs font-extrabold text-cyan-800 underline","Open private plan");
    link.href=classroomDestination("lesson-planner.html",verifiedClassroom()?.schoolId,{savedPlan:plan.planId,offeringId:loadedOffering});row.append(text,link);host.append(row);
  }
}
function renderMaterials(){
  const host=el("teacherClassroomMaterials"),count=el("teacherClassroomMaterialCount");host.replaceChildren();
  const materials=posts.filter(post=>post.kind==="material").sort((a,b)=>Number(b.pinned)-Number(a.pinned)||Number(b.createdAt||0)-Number(a.createdAt||0));
  const topicSelect=el("teacherClassroomMaterialTopic"),previous=topicSelect.value;
  const topics=[...new Set(materials.map(post=>String(post.topicLabel||"").trim()).filter(Boolean))].sort((a,b)=>a.localeCompare(b));
  topicSelect.replaceChildren(new Option("All topics",""),new Option("Without a topic","__none__"),...topics.map(topic=>new Option(topic,"topic:"+topic)));
  topicSelect.value=[...topicSelect.options].some(option=>option.value===previous)?previous:"";
  el("teacherClassroomTopicSuggestions").replaceChildren(...topics.map(topic=>new Option(topic,topic)));
  const selected=topicSelect.value,visible=materials.filter(post=>!selected||(selected==="__none__"?!post.topicLabel:selected==="topic:"+post.topicLabel));
  count.textContent=loadedOffering?visible.length+" of "+materials.length+" loaded materials"+(nextPostCursor?" · Older posts available":""):"";
  if(!loadedOffering){host.append(make("p","text-xs text-sky-900","Choose a classroom to load materials."));return;}
  if(!materials.length){
    const row=make("div","rounded-lg border border-dashed border-sky-200 bg-white/70 p-3");
    row.append(make("p","text-xs text-sky-950",nextPostCursor?"No materials in the loaded posts. Open the Stream to load older posts.":"No student-facing materials have been posted to this class."));
    const link=make("a","inline-block mt-2 text-xs font-extrabold text-sky-800 underline","Post a material in the Stream ↓");
    link.href="#class-stream";row.append(link);host.append(row);return;
  }
  if(!visible.length){host.append(make("p","text-xs text-sky-900","No loaded materials match this topic. Choose All topics or load older posts in the Stream."));return;}
  for(const material of visible.slice(0,6)){
    const row=make("article","rounded-lg border border-sky-100 bg-white p-3"),top=make("div","flex items-start justify-between gap-2"),text=make("div","min-w-0");
    text.append(make("strong","block text-sm text-slate-900",material.title||"Class material"),
      make("span","block text-[11px] text-slate-500 mt-1",[material.topicLabel||"Without a topic",material.authorName||"Teacher",date(material.createdAt),material.pinned?"Pinned":""].filter(Boolean).join(" · ")));
    const edit=make("a","shrink-0 text-xs font-extrabold text-sky-800 underline","Manage in Stream");edit.href="#class-stream";
    top.append(text,edit);row.append(top);
    if(material.curriculumUnit)row.append(make("p","text-xs text-slate-600 mt-2 break-words","Official unit: "+material.curriculumUnit.unitTitle+" · v"+material.curriculumUnit.version));
    const related=publishedMaterialTasks(classwork,loadedOffering).find(item=>item.taskId===material.relatedTaskId);
    if(related){const info=make("p","text-xs font-bold text-sky-900 mt-2","Related assessment: "+(related.title||"Assessment"));row.append(info);}
    else if(material.relatedTaskId)row.append(make("p","text-xs text-slate-600 mt-2","Linked assessment is not in the current published list."));
    if(material.body)row.append(make("p","mt-2 text-xs text-slate-600 whitespace-pre-wrap break-words",material.body.length>260?material.body.slice(0,260)+"…":material.body));
    if(material.linkUrl)try{
      const url=new URL(material.linkUrl);
      if(["http:","https:"].includes(url.protocol)){
        const link=make("a","inline-block mt-2 text-xs font-extrabold text-indigo-700 underline break-all","Open shared resource ↗");
        link.href=url.href;link.target="_blank";link.rel="noopener noreferrer";row.append(link);
      }
    }catch{}
    host.append(row);
  }
  if(visible.length>6)host.append(make("p","text-xs text-sky-900","Showing 6 of "+visible.length+" matching materials. Use the Stream to review more."));
}
// Filters describe the loaded assessment records, not exam admission or learner status.
function classroomWorkMatches(item,health,filter,term,now){
  if(term&&!term.split(/\s+/).every(word=>[item.title,item.assessmentType].join(" ").toLowerCase().includes(word)))return false;
  const closed=item.lifecycle==="closed",published=item.published===true;
  if(filter==="review")return item.canReview===true&&Boolean(health)&&(Number(health.awaitingGrade)>0||Number(health.draftGrades)>0);
  if(filter==="upcoming")return published&&!closed&&Number.isFinite(item.dueAt)&&item.dueAt>=now;
  if(filter==="published")return published&&!closed;
  if(filter==="draft")return !published&&!closed;
  if(filter==="closed")return closed;
  return true;
}
function renderClasswork(){
  const host=el("teacherClassroomClasswork"),summaryHost=el("teacherClassroomClassworkSummary"),healthStatus=el("teacherClassroomClassworkHealthStatus");
  host.replaceChildren();summaryHost.replaceChildren();summaryHost.hidden=true;healthStatus.textContent="";
  const search=el("teacherClassroomWorkSearch"),filter=el("teacherClassroomWorkFilter").value,term=search.value.trim().toLowerCase();
  const resultCount=el("teacherClassroomWorkCount");resultCount.textContent="";el("teacherClassroomWorkClear").hidden=!search.value&&filter==="all";
  const queuePanel=el("teacherClassroomActionQueuePanel"),queueHost=el("teacherClassroomActionQueue"),queueCount=el("teacherClassroomActionQueueCount");
  queuePanel.hidden=true;queueHost.replaceChildren();queueCount.textContent="";
  if(classworkError){host.append(make("p","rounded-lg bg-amber-50 border border-amber-200 p-3 text-sm text-amber-900",classworkError));return;}
  if(!loadedOffering){host.append(make("p","text-sm text-slate-500","Choose a classroom to load classwork."));return;}
  if(classworkSummary){
    summaryHost.hidden=false;
    summaryHost.append(
      metricCard("Not submitted",classworkSummary.notSubmitted,"slate"),
      metricCard("Revision requested",classworkSummary.revisionRequested,"amber"),
      metricCard("Awaiting grade",classworkSummary.awaitingGrade,"indigo"),
      metricCard("Draft grades",classworkSummary.draftGrades,"violet"),
      metricCard("Published",classworkSummary.publishedGrades,"emerald")
    );
  }
  if(classworkHealthError)healthStatus.textContent=classworkHealthError;
  else if(classworkSummary)healthStatus.textContent="Counts are classwide student-task states. Needs Action includes only assessments assigned to you for review; Co-teacher access does not change review ownership.";
  if(!classwork.length){resultCount.textContent="0 loaded assessments.";host.append(make("p","rounded-lg bg-slate-50 border border-dashed border-slate-300 p-4 text-sm text-slate-600","No assessments have been deployed to this class yet."));return;}
  renderActionQueue();
  if(filter==="review"&&(classworkHealthError||classwork.some(item=>item.canReview===true&&!classworkHealth.has(item.taskId)))){
    host.append(make("p","rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900","Review status is incomplete. Refresh or select All assessments to inspect classwork."));return;
  }
  const now=Date.now(),visible=classwork.filter(item=>classroomWorkMatches(item,classworkHealth.get(item.taskId),filter,term,now));
  resultCount.textContent=visible.length+" of "+classwork.length+" loaded assessments"+(filter==="all"&&!term?".":" match.");
  if(!visible.length){host.append(make("p","rounded-lg border border-dashed border-slate-300 p-4 text-sm text-slate-600","No assessments match these filters. Clear filters to view all loaded assessments."));return;}
  for(const item of visible){
    const row=make("article","rounded-xl border border-slate-200 p-3"),top=make("div","flex items-start justify-between gap-3"),text=make("div","min-w-0");
    text.append(make("strong","block text-sm",item.title||"Assessment"));
    const state=item.lifecycle==="closed"?"Closed":item.published===true?"Published":"Unpublished";
    text.append(make("span","block text-xs text-slate-500 mt-1",[item.assessmentType,state,item.dueAt?"Due "+date(item.dueAt):""].filter(Boolean).join(" · ")));
    if(item.canReview===true){
      const link=make("a","shrink-0 text-xs font-bold text-indigo-700 underline","Review");
      link.href=gradebookTaskHref(item);
      top.append(text,link);
    }else{
      const reviewer=teachingTeam.find(teacher=>teacher.uid===item.reviewerUid),
        badge=make("span","shrink-0 rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-bold text-slate-600",
          "Reviewer: "+(reviewer?.name||"another teacher"));
      top.append(text,badge);
    }
    row.append(top);
    const health=classworkHealth.get(item.taskId);
    if(health){
      const record=health.classRecord||{status:"unlinked"};
      const recordRow=make("div","mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-100 bg-slate-50 px-3 py-2");
      const recordText=make("div","min-w-0");
      if(record.status==="linked"){
        recordText.append(make("strong","block text-xs text-emerald-800","Linked to Class Record"),
          make("span","block text-[11px] text-slate-500 mt-0.5",[record.category||"Uncategorized",record.studentVisibility==="released"?"visible to students":"hidden from students"].join(" · ")));
      }else if(record.status==="archived"){
        recordText.append(make("strong","block text-xs text-amber-800","Archived Class Record link"),
          make("span","block text-[11px] text-slate-500 mt-0.5","The prior Class Record column is archived; review the record before linking again."));
      }else{
        recordText.append(make("strong","block text-xs text-slate-700","Not linked to Class Record"),
          make("span","block text-[11px] text-slate-500 mt-0.5","Published Gradebook results do not enter the formal Class Record until you link this assessment."));
      }
      const isPrimary=currentTeachingRole()==="primary";
      if(record.status==="linked"||record.status==="archived"||isPrimary){
        const recordLink=make("a","shrink-0 text-xs font-extrabold underline "+(record.status==="linked"?"text-emerald-800":record.status==="archived"?"text-amber-800":"text-blue-700"),
          record.status==="linked"?"Open record":record.status==="archived"?"Review archived link":"Link to record");
        recordLink.href=record.status==="unlinked"?
          classroomDestination("class-record.html",verifiedClassroom()?.schoolId,{offering:item.offeringId,assessment:item.taskId,source:"school"}):
          classroomDestination("class-record.html",verifiedClassroom()?.schoolId,{offering:item.offeringId});
        recordRow.append(recordText,recordLink);
      }else{
        const owner=teachingTeam.find(teacher=>teacher.role==="primary");
        recordRow.append(recordText,make("span","shrink-0 text-[11px] font-bold text-slate-500",
          primaryNeedsReview?"Primary Teacher must be set by School Admin":"Primary Teacher "+(owner?.name||"")+" must link"));
      }
      row.append(recordRow);
      const chips=make("div","flex flex-wrap gap-1.5 mt-3");
      const add=(label,value,cls)=>{if(Number(value)>0)chips.append(make("span","rounded-full border px-2 py-1 text-[11px] font-bold "+cls,label+" "+Number(value).toLocaleString()));};
      add("Not submitted",health.notSubmitted,"border-slate-200 bg-slate-50 text-slate-700");
      add("Revision",health.revisionRequested,"border-amber-200 bg-amber-50 text-amber-900");
      add("Awaiting grade",health.awaitingGrade,"border-indigo-200 bg-indigo-50 text-indigo-800");
      add("Draft",health.draftGrades,"border-violet-200 bg-violet-50 text-violet-800");
      add("Published",health.publishedGrades,"border-emerald-200 bg-emerald-50 text-emerald-800");
      if(!chips.children.length)chips.append(make("span","text-xs text-slate-500","No learner activity recorded yet."));
      row.append(chips);
    }
    host.append(row);
  }
}
function renderRoster(){
  const host=el("teacherClassroomRoster");host.replaceChildren();
  const search=el("teacherClassroomRosterSearch"),term=search.value.trim().toLowerCase();
  el("teacherClassroomRosterClear").hidden=!search.value;
  if(rosterError){host.append(make("p","p-4 text-sm text-amber-900 bg-amber-50",rosterError));el("teacherClassroomRosterCount").textContent="";return;}
  if(!loadedOffering){host.append(make("p","p-4 text-sm text-slate-500","Choose a classroom to load students."));el("teacherClassroomRosterCount").textContent="";return;}
  const students=rosterStudents.filter(row=>row.status==="active").sort((a,b)=>String(a.name).localeCompare(String(b.name)));
  const visible=students.filter(row=>!term||String(row.name||"").toLowerCase().includes(term));
  el("teacherClassroomRosterCount").textContent=term?visible.length+" of "+students.length+" active students match.":students.length+" active student"+(students.length===1?"":"s");
  if(!students.length){host.append(make("p","p-4 text-sm text-slate-500","No active students are enrolled in this class."));return;}
  if(!visible.length){host.append(make("p","p-4 text-sm text-slate-500","No enrolled student matches this search. Clear or change the name."));return;}
  const list=make("ol","divide-y divide-slate-100");
  visible.forEach((row,index)=>{
    const li=make("li","flex items-center gap-3 px-3 py-2 text-sm"),number=make("span","w-6 text-right text-slate-400",index+1),name=make("span","font-medium min-w-0 flex-1",row.name||"Student");
    const muted=mutedPersonIds.has(row.personId),control=make("button","rounded-md border px-2 py-1 text-xs font-bold "+(muted?"border-emerald-200 text-emerald-700":"border-amber-200 text-amber-800"),muted?"Unmute":"Mute");
    control.type="button";control.disabled=busy;control.addEventListener("click",()=>void toggleMute(row,!muted));li.append(number,name,control);list.append(li);
  });host.append(list);
}
function beginEdit(post){
  if(busy||!post.canEdit||editing)return;keepDraft();editing=post;
  fillComposer({kind:post.kind,title:post.title,body:post.body,link:post.linkUrl,pinned:post.pinned,topic:post.topicLabel,relatedtask:post.relatedTaskId,curriculumunit:curriculumKey(post.curriculumUnit)});
  el("teacherClassroomPostOptions").open=Boolean(post.linkUrl||post.pinned);
  draftFeedback("attention","Editing a published post. Changes are not public until saved.");
  syncControls();el("teacherClassroomTitle").focus();form.scrollIntoView({block:"nearest"});
}
async function loadHistory(postId=""){
  if(busy||!loadedOffering||current()?.offeringId!==loadedOffering)return;
  const post=postId?posts.find(row=>row.postId===postId):null;
  const cursor=postId?post?.nextCommentCursor:nextPostCursor;
  if(!cursor)return;
  const turn=epoch,offeringId=loadedOffering,lease=picker.scope.lease();
  if(auth.currentUser?.uid!==lease.uid)return;
  setBusy(true);say(postId?"Loading older comments…":"Loading older classroom posts…");
  let revoked=false;
  try{
    const result=await scoped(streamApi,postId?"list_comments":"list",postId?{offeringId,postId,commentCursor:cursor}:{offeringId,pageVersion:1,postCursor:cursor});
    picker.scope.assertLease(lease);
    if(turn!==epoch||loadedOffering!==offeringId||auth.currentUser?.uid!==lease.uid)return;
    const next=classroomPageCursor(result,offeringId,cursor,postId);
    if(postId){post.comments=prependClassroomComments(post.comments||[],result.comments||[]);post.nextCommentCursor=next;}
    else{posts=appendClassroomPosts(posts,result.posts||[]);nextPostCursor=next;}
    say(postId?"Older comments loaded.":"Older classroom posts loaded.");
  }catch(error){
    if(turn!==epoch||auth.currentUser?.uid!==lease.uid)return;
    revoked=classroomReadRevoked(error);say(revoked?"Classroom access changed. Refresh to verify access.":(error?.message||"Older activity could not load. Try again."),true);
  }finally{
    if(turn===epoch&&auth.currentUser?.uid===lease.uid){
      if(revoked){loadedOffering="";canPost=false;canComment=false;posts=[];nextPostCursor=null;commentDrafts.clear();classwork=[];rosterStudents=[];preparationPlans=[];officialMeetings=[];teachingTeam=[];classworkHealth=new Map();classworkSummary=null;mutedPersonIds=new Set();classroomSettings={participationMode:"teacher_only",revision:0};editing=null;fillComposer();renderPreparation();renderClasswork();renderRoster();renderParticipation();renderTeachingTeam();renderOfficialSchedule();updateClassLinks();}
      renderPosts();renderMaterials();setBusy(false);
    }
  }
}
async function loadPosts(){
  const item=current(),turn=++epoch;if(loadedOffering!==item?.offeringId)commentDrafts.clear();loadedOffering="";materialTopicsAvailable=false;materialAssessmentLinksAvailable=false;materialCurriculumAvailable=false;curriculumOptionsKey="";curriculumOptionValues.clear();curriculumLoading=false;canPost=false;canComment=false;posts=[];nextPostCursor=null;classwork=[];rosterStudents=[];mutedPersonIds=new Set();
  classworkError="";classworkHealthError="";rosterError="";classworkHealth=new Map();classworkSummary=null;preparationPlans=[];officialMeetings=[];
  teachingTeam=[];primaryTeacherUid="";primaryNeedsReview=false;classroomSettings={participationMode:"teacher_only",revision:0};
  renderPosts();renderPreparation();renderMaterials();renderClasswork();renderRoster();renderParticipation();renderTeachingTeam();renderOfficialSchedule();updateClassLinks();syncControls();
  if(!item)return false;
  const streamHost=el("teacherClassroomPosts"),rosterHost=el("teacherClassroomRoster");
  streamHost.replaceChildren();rosterHost.replaceChildren();
  const endStream=beginContentLoading(streamHost,{count:2}),endRoster=beginContentLoading(rosterHost,{count:3});
  try{
    const results=await Promise.allSettled([
      scoped(streamApi,"list",{offeringId:item.offeringId,pageVersion:1}),
      scoped(assessmentApi,"list_class_teacher",{offeringId:item.offeringId}),
      scoped(academicsApi,"class_roster",{offeringId:item.offeringId}),
      scoped(analyticsApi,"class",{offeringId:item.offeringId,includeDrafts:true})
    ]);
    if(turn!==epoch||current()?.offeringId!==item.offeringId)return false;
    if(results[0].status!=="fulfilled")throw results[0].reason;
    const stream=results[0].value;
    nextPostCursor=classroomPageCursor(stream,item.offeringId);
    posts=stream.posts||[];materialTopicsAvailable=stream.materialTopicsVersion===1;materialAssessmentLinksAvailable=stream.materialAssessmentLinksVersion===1;materialCurriculumAvailable=stream.materialCurriculumVersion===1;canPost=stream.canPost===true;canComment=stream.canComment===true;
    classroomSettings=stream.settings||classroomSettings;officialMeetings=stream.schedule?.meetings||[];
    teachingTeam=stream.teachers||[];primaryTeacherUid=stream.primaryTeacherUid||"";primaryNeedsReview=stream.primaryNeedsReview===true;
    mutedPersonIds=new Set(stream.mutedPersonIds||[]);loadedOffering=item.offeringId;
    if(results[1].status==="fulfilled")
      classwork=(results[1].value.assessments||[]).filter(task=>task.offeringId===item.offeringId&&!["archived","cancelled"].includes(task.lifecycle)).sort((a,b)=>(a.dueAt||0)-(b.dueAt||0));
    else classworkError="Classwork could not load. The classroom stream is still available.";
    if(results[2].status==="fulfilled")rosterStudents=results[2].value.students||[];
    else rosterError="Roster could not load. Official enrollment was not changed.";
    if(results[3].status==="fulfilled"){
      classworkHealth=new Map((results[3].value.assessments||[]).map(row=>[row.taskId,row]));
      classworkSummary=results[3].value.summary?.classwork||null;
      preparationPlans=results[3].value.preparation||[];
    }else classworkHealthError="Submission and grading counts are temporarily unavailable. Classwork links still work.";
    refreshMaterialTaskOptions();renderPosts();renderPreparation();renderMaterials();renderClasswork();renderRoster();renderParticipation();renderTeachingTeam();renderOfficialSchedule();updateClassLinks();syncControls();return true;
  }catch(error){
    if(turn===epoch){say(error?.message||"Classroom could not load.",true);renderPosts();renderPreparation();renderMaterials();renderClasswork();renderRoster();renderParticipation();renderTeachingTeam();renderOfficialSchedule();}
    return false;
  }finally{endStream();endRoster();}
}
async function refresh(){
  if(!picker?.scope.current||busy)return;
  if(editing&&!confirm("Discard unsaved post edits and reload the classroom?"))return;
  keepDraft();editing=null;setBusy(true);say("Loading your assigned classrooms…");
  try{
    const result=await scoped(analyticsApi,"scope");offerings=result.offerings||[];const previous=select.value;
    const schoolId=picker.scope.current.schoolId,choice=initialClassroomChoice(offerings,previous,requestedOfferingId,requestedSchoolId,schoolId);
    select.replaceChildren(new Option("Choose a classroom",""));
    for(const item of offerings)select.add(new Option(label(item),item.offeringId));
    select.value=choice;
    if(!offerings.length){restoreDraft("");await loadPosts();say("No active class is assigned to this teacher account.",true);return;}
    if(!choice){
      const unavailable=Boolean(previous||requestedOfferingId||requestedSchoolId&&requestedSchoolId!==schoolId);
      resetClassroomFilters();restoreDraft("");await loadPosts();
      say(unavailable?"The requested classroom is not available in the verified school. Choose an assigned classroom explicitly.":"Choose an assigned classroom to continue.",unavailable);return;
    }
    if(previous!==select.value)resetClassroomFilters();
    requestedOfferingId=choice;requestedSchoolId=schoolId;
    syncOfferingUrl(choice);restoreDraft(choice);if(await loadPosts()){say("Classroom ready for "+label(current())+".");await consumeMaterialHandoff();}
  }catch(error){
    // Do not retain prior roster, teacher or schedule details after scope failure.
    offerings=[];select.replaceChildren(new Option("Choose a classroom",""));restoreDraft("");await loadPosts();
    say(error?.message||"Classroom could not load.",true);
  }
  finally{setBusy(false);}
}
async function writeStream(action,details,success,{after=null,confirmReceipt=null,composer=false}={}){
  if(busy||!current()||loadedOffering!==current().offeringId)return false;
  const id=current().offeringId;composerSaving=composer;
  if(composer)draftFeedback("saving",editing?"Saving post changes…":"Publishing to the selected classroom…");
  setBusy(true);say("Saving classroom change…");
  try{
    const receipt=await scoped(streamApi,action,{offeringId:id,...details});
    if(confirmReceipt&&!confirmReceipt(receipt))throw Error("Publication could not be confirmed. Refresh the stream before attempting again.");
    if(after)after();
    const refreshed=await loadPosts();say(success+(refreshed?"":" The change was saved, but the classroom could not refresh. Select Refresh."),!refreshed);
    if(composer)draftFeedback(refreshed?"saved":"attention",refreshed?success:"Saved, but the stream could not refresh. Select Refresh.");
    return true;
  }catch(error){
    const message=error?.message||"Classroom change could not be saved. Unsaved composer content was retained.";
    say(message,true);if(composer&&composerDraftKey===draftKey(id))draftFeedback("error",message+" Check the stream before retrying.");return false;
  }finally{composerSaving=false;setBusy(false);}
}
async function archivePost(post){
  if(busy||editing||!post.canModerate||!confirm("Remove this classroom post? It will no longer appear in the class stream."))return;
  await writeStream("archive",{postId:post.postId,expectedRevision:post.revision},"Classroom post removed.");
}
async function changePin(post){
  if(busy||editing||post.authorRole==="student"||!post.canEdit)return;
  await writeStream("update",{postId:post.postId,expectedRevision:post.revision,title:post.title,body:post.body,linkUrl:post.linkUrl,pinned:!post.pinned},post.pinned?"Post unpinned.":"Post pinned.");
}
async function addComment(post,body){
  if(!canComment)return;
  await writeStream("create_comment",{postId:post.postId,body},"Comment posted.",{after:()=>commentDrafts.delete(post.postId)});
}
async function removeComment(comment){
  if(!comment.canDelete||!confirm("Remove this classroom comment?"))return;
  await writeStream("archive_comment",{commentId:comment.commentId},"Comment removed.");
}
async function toggleMute(student,muting){
  if(busy||!loadedOffering||loadedOffering!==current()?.offeringId||!student?.personId)return;
  const reason=prompt((muting?"Reason for muting ":"Reason for restoring classroom participation for ")+(student.name||"this student")+" (at least 12 characters):",
    muting?"Classroom participation moderation":"Classroom participation restored");
  if(reason===null)return;if(reason.trim().length<12){say("Explain the moderation change in at least 12 characters.",true);return;}
  await writeStream(muting?"mute_student":"unmute_student",{personId:student.personId,reason:reason.trim()},
    muting?(student.name||"Student")+" can now read the class but cannot post or comment.":(student.name||"Student")+" can participate again under the class participation setting.");
}
el("teacherClassroomParticipationForm").addEventListener("submit",event=>{
  event.preventDefault();if(busy||!loadedOffering)return;
  const participationMode=el("teacherClassroomParticipation").value;
  void writeStream("update_settings",{participationMode,expectedRevision:Number(classroomSettings.revision||0)},"Classroom participation updated.");
});
form.addEventListener("input",keepDraft);
el("teacherClassroomKind").addEventListener("change",keepDraft);
el("teacherClassroomRelatedTask").addEventListener("change",keepDraft);
el("teacherClassroomCurriculumUnit").addEventListener("change",keepDraft);
el("teacherClassroomCurriculumLoad").addEventListener("click",()=>void loadCurriculumOptions());
el("teacherClassroomMaterialTopic").addEventListener("change",()=>{if(!busy)renderMaterials();});
el("teacherClassroomDraftMaterial").addEventListener("click",()=>{
  if(busy||editing||!canPost||!verifiedClassroom())return;
  if(draftHasContent(readComposer())&&el("teacherClassroomKind").value!=="material"){draftFeedback("attention","Finish or clear your current unpublished draft before starting a material.");el("teacherClassroomTitle").focus();return;}
  el("teacherClassroomKind").value="material";keepDraft();el("teacherClassroomTitle").focus();form.scrollIntoView({block:"nearest"});
});
el("teacherClassroomLink").addEventListener("invalid",()=>{el("teacherClassroomPostOptions").open=true;draftFeedback("error","Enter a valid shared link or leave it empty.");});
form.addEventListener("submit",event=>{
  event.preventDefault();if(busy||!canPost||!current()||!composerDraftKey||composerDraftKey!==draftKey(current().offeringId))return;
  const data=readComposer(),title=data.title.trim(),body=data.body.trim();
  if(!title&&!body){draftFeedback("error","Write a title or message before publishing.");el("teacherClassroomBody").focus();return;}
  const topicLabel=data.kind==="material"?String(data.topic||"").trim().replace(/\s+/g," "):"";
  if(topicLabel&&!materialTopicsAvailable){draftFeedback("attention","Topic publication is unavailable. Your draft is retained; refresh before publishing.");return;}
  const relatedTaskId=data.kind==="material"?data.relatedtask||"":"";
  if(relatedTaskId&&!materialAssessmentLinksAvailable){draftFeedback("attention","Assessment links are unavailable. Your draft is retained.");return;}
  if(relatedTaskId&&relatedTaskId!==editing?.relatedTaskId&&!publishedMaterialTasks(classwork,loadedOffering).some(item=>item.taskId===relatedTaskId)){draftFeedback("attention","Choose a currently published assessment or clear the link before publishing.");return;}
  const curriculumUnit=data.kind==="material"?parseCurriculumKey(data.curriculumunit):null;
  if(data.kind==="material"&&data.curriculumunit&&!curriculumUnit){draftFeedback("attention","Choose a valid official unit or clear the selection.");return;}
  if(curriculumUnit&&!materialCurriculumAvailable){draftFeedback("attention","Official curriculum linking is unavailable. Your draft is retained.");return;}
  if(curriculumUnit&&!editing?.curriculumUnit&&(curriculumOptionsKey!==composerDraftKey||!curriculumOptionValues.has(data.curriculumunit))){draftFeedback("attention","Load and verify the current official unit before publishing.");return;}
  const action=editing?"update":"create",details={kind:data.kind,title,body,linkUrl:data.link.trim(),pinned:data.pinned,...(data.kind==="material"&&materialAssessmentLinksAvailable?{relatedTaskId}:{}),...(data.kind==="material"&&materialTopicsAvailable?{topicLabel}:{}),...(data.kind==="material"&&materialCurriculumAvailable?{curriculumUnit}:{}),...(editing?{postId:editing.postId,expectedRevision:editing.revision}:{})};
  void writeStream(action,details,editing?"Classroom post updated.":"Published to "+label(current())+". Students can now see it in their classroom.",{
    composer:true,confirmReceipt:receipt=>Boolean(receipt?.postId&&receipt.status==="active"&&(details.topicLabel===undefined||receipt.topicLabel===details.topicLabel)&&(details.relatedTaskId===undefined||receipt.relatedTaskId===details.relatedTaskId)&&(details.curriculumUnit===undefined||curriculumKey(receipt.curriculumUnit)===curriculumKey(details.curriculumUnit))&&(action==="create"||receipt.postId===details.postId&&receipt.revision===details.expectedRevision+1)),
    after:()=>{if(action==="create")dropDraft(current().offeringId);restoreDraft(current().offeringId);}
  });
});
el("teacherClassroomCancelEdit").addEventListener("click",()=>{if(!busy)restoreDraft(select.value);});
select.addEventListener("change",async()=>{
  if(busy){select.value=composerOffering;return;}
  if(editing&&!confirm("Discard unsaved changes to this post?")){select.value=composerOffering;return;}
  keepDraft();resetClassroomFilters();pendingMaterialHandoff=null;requestedOfferingId=select.value;requestedSchoolId=picker.scope.current?.schoolId||"";
  syncOfferingUrl(select.value);restoreDraft(select.value);setBusy(true);say(select.value?"Loading classroom…":"Choose an assigned classroom.");
  try{if(await loadPosts())say("Classroom ready for "+label(current())+".");}finally{setBusy(false);}
});
el("teacherClassroomRefresh").addEventListener("click",()=>void refresh());
el("teacherClassroomOlder").addEventListener("click",()=>void loadHistory());
function resetClassroomFilters(){
  resetCurriculumOptions();
  el("teacherClassroomMaterialTopic").value="";
  el("teacherClassroomRelatedTask").replaceChildren(new Option("No linked assessment",""));
  el("teacherClassroomWorkSearch").value="";el("teacherClassroomWorkFilter").value="all";
  el("teacherClassroomRosterSearch").value="";
  el("teacherClassroomSearch").value="";
  el("teacherClassroomFilter").value="all";
}
el("teacherClassroomFilter").addEventListener("change",()=>{if(!busy)renderPosts();});
el("teacherClassroomSearch").addEventListener("input",()=>{if(!busy)renderPosts();});
el("teacherClassroomFilterClear").addEventListener("click",()=>{
  if(busy)return;el("teacherClassroomSearch").value="";el("teacherClassroomFilter").value="all";renderPosts();el("teacherClassroomSearch").focus();
});
el("teacherClassroomWorkSearch").addEventListener("input",()=>{if(!busy)renderClasswork();});
el("teacherClassroomWorkFilter").addEventListener("change",()=>{if(!busy)renderClasswork();});
el("teacherClassroomWorkClear").addEventListener("click",()=>{
  if(busy)return;el("teacherClassroomWorkSearch").value="";el("teacherClassroomWorkFilter").value="all";renderClasswork();el("teacherClassroomWorkSearch").focus();
});
el("teacherClassroomRosterSearch").addEventListener("input",()=>{if(!busy)renderRoster();});
el("teacherClassroomRosterClear").addEventListener("click",()=>{
  if(busy)return;el("teacherClassroomRosterSearch").value="";renderRoster();el("teacherClassroomRosterSearch").focus();
});
function syncClassroomNavigation(){
  const links=[...el("teacherClassroomNavigation").querySelectorAll('a[href^="#"]')];
  const selected=links.find(link=>link.getAttribute("href")===location.hash)||links[0];
  for(const link of links){if(link===selected)link.setAttribute("aria-current","location");else link.removeAttribute("aria-current");}
}
window.addEventListener("hashchange",syncClassroomNavigation);syncClassroomNavigation();
picker=createTenantSchoolPicker({host:el("teacherClassroomSchoolSwitcher"),status:null,onBeforeChange:async()=>{
  if(busy||editing)throw Error("Finish or cancel the current classroom action before switching schools.");
  keepDraft();resetClassroomFilters();++epoch;offerings=[];posts=[];nextPostCursor=null;commentDrafts.clear();classwork=[];rosterStudents=[];loadedOffering="";canPost=false;canComment=false;composerOffering="";composerDraftKey="";draftFeedback("ready","Choose a classroom first.");
  classworkError="";classworkHealthError="";rosterError="";classworkHealth=new Map();classworkSummary=null;preparationPlans=[];officialMeetings=[];teachingTeam=[];primaryTeacherUid="";primaryNeedsReview=false;mutedPersonIds=new Set();classroomSettings={participationMode:"teacher_only",revision:0};
  requestedOfferingId="";requestedSchoolId="";pendingMaterialHandoff=null;
  const url=new URL(location.href);url.searchParams.delete("schoolId");url.searchParams.delete("offeringId");clearMaterialRoute(url);history.replaceState(history.state,"",url.pathname+url.search+url.hash);
  select.replaceChildren();fillComposer();renderPosts();renderPreparation();renderMaterials();renderClasswork();renderRoster();renderParticipation();renderOfficialSchedule();updateClassLinks();syncControls();
},onReady:scope=>{if(scope.current?.roles.includes("teacher"))void refresh();else say("Teacher access is required.",true);}});
renderClasswork();renderRoster();renderParticipation();updateClassLinks();syncControls();
await auth.authStateReady();
try{const state=await picker.load();if(!auth.currentUser)say("Sign in with a verified teacher account.",true);else if(state?.state==="choose_school")say("Choose the school whose classroom you want to manage.");}
catch(error){say(error?.message||"Verified school access is unavailable.",true);}
