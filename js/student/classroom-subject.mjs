import {schoolAssignmentState,schoolAssignmentToneClass} from "./school-assignment-state.mjs?v=1.0.0";
import {app,auth} from "../core/firebase-core.js?v=1.3.0";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
import {createTenantSchoolPicker} from "../core/tenant-school-picker.mjs?v=4.0.0";
import {appendClassroomPosts,prependClassroomComments,classroomPageCursor,classroomReadRevoked} from "../core/classroom-pagination.mjs?v=1.0.0";
import {loadLegacyProgrammingClassroom} from "./legacy-classroom-stream.mjs?v=1.0.0";
import {beginContentLoading} from "../core/application-state.mjs?v=20261227-ux1";

const functions=getFunctions(app,"asia-southeast1");
const profileApi=httpsCallable(functions,"schoolStudentProfile");
const assessmentApi=httpsCallable(functions,"schoolAssessments");
const gradeApi=httpsCallable(functions,"schoolGradebook");
const streamApi=httpsCallable(functions,"schoolClassroomStream");
const studioSubmissionApi=httpsCallable(functions,"schoolStudioSubmissions");
const responseSubmissionApi=httpsCallable(functions,"schoolAssessmentSubmissions");
const githubEvidenceApi=httpsCallable(functions,"schoolGithubEvidence");
const el=id=>document.getElementById(id);
const params=new URLSearchParams(location.search);
const requestedOfferingId=params.get("offeringId")||"";
const requestedSubjectId=params.get("subjectId")||"";
const requestedSubjectName=params.get("subject")||"";
const forceLegacy=params.get("legacy")==="1";
const requestedSchoolId=params.get("schoolId")||"";
let picker=null,profile=null,current=null,busy=false,epoch=0,legacyMode=false,legacyAllowed=false,streamData=null,streamLimit=20;
let discussion=null,discussionBusy=false,draftContext="",nextPostCursor=null;
const commentDrafts=new Map(),openDiscussions=new Set(),postEditDrafts=new Map();
let finishStreamLoading=()=>{};
function discussionPermitted(kind){
  return Boolean(!legacyMode&&current?.offeringId&&discussion?.offeringId===current.offeringId&&
    discussion.schoolId===picker?.scope.current?.schoolId&&discussion.uid===auth.currentUser?.uid&&
    discussion[kind]===true);
}
function discussionAllowed(kind){return !busy&&!discussionBusy&&discussionPermitted(kind);}
function ownedDiscussionItem(action,postId,commentId=""){
  if(legacyMode||!current?.offeringId||!discussion||discussion.offeringId!==current.offeringId||
    discussion.schoolId!==picker?.scope.current?.schoolId||discussion.uid!==auth.currentUser?.uid||
    !streamData||streamData.availability?.posts===false)return null;
  const post=streamData.posts.find(item=>item.postId===postId);
  if(!post)return null;
  if(action==="archive_comment"){
    const comment=(post.comments||[]).find(item=>item.commentId===commentId);
    return comment?.authorUid===discussion.uid&&comment.canDelete===true?comment:null;
  }
  if(post.authorUid!==discussion.uid||post.authorRole!=="student"||!Number.isInteger(post.revision)||post.revision<1)return null;
  if(action==="update")return discussion.canPost===true&&post.canEdit===true?post:null;
  if(action==="archive")return post.canModerate===true?post:null;
  return null;
}
function ownedDiscussionAllowed(action,postId,commentId=""){
  return !busy&&!discussionBusy&&Boolean(ownedDiscussionItem(action,postId,commentId));
}
function discussionControls(){
  const allowed=discussionAllowed("canPost");
  el("subjectPostForm").hidden=!discussionPermitted("canPost");
  el("subjectPostBody").disabled=!allowed;
  el("subjectPostForm").querySelector('button[type="submit"]').disabled=!allowed;
  el("subjectSwitchButton").disabled=busy||discussionBusy;
  for(const button of el("subjectSwitchChoices").querySelectorAll("button"))button.disabled=busy||discussionBusy;
  for(const control of document.querySelectorAll("[data-discussion-control]"))control.disabled=!discussionAllowed("canComment");
  for(const control of document.querySelectorAll("[data-discussion-owner-action]"))control.disabled=!ownedDiscussionAllowed(control.dataset.discussionOwnerAction,control.dataset.postId,control.dataset.commentId);
  for(const control of document.querySelectorAll("[data-classroom-history]"))control.disabled=busy||discussionBusy;
}
function clearDiscussion(){
  discussion=null;draftContext="";commentDrafts.clear();openDiscussions.clear();postEditDrafts.clear();
  el("subjectPostBody").value="";el("subjectDiscussionStatus").textContent="";
  discussionControls();
}
async function publishDiscussion(kind,body,postId=""){
  const permission=kind==="create"?"canPost":"canComment",text=String(body||"").trim();
  if(!discussionAllowed(permission)||!text||text.length>(kind==="create"?6000:2000))return;
  const context=discussion,turn=epoch;
  discussionBusy=true;discussionControls();
  el("subjectRefresh").disabled=true;
  el("subjectDiscussionStatus").textContent="Publishing…";
  try{
    const result=await scoped(streamApi,kind,{offeringId:context.offeringId,body:text,...(postId?{postId}:{kind:"post"})});
    if(turn!==epoch||auth.currentUser?.uid!==context.uid)return;
    const id=kind==="create"?result?.postId:result?.commentId;
    if(!id||result.status!=="active")throw Error("Publication could not be confirmed.");
    if(kind==="create")el("subjectPostBody").value="";
    else{commentDrafts.delete(postId);openDiscussions.add(postId);}
    el("subjectDiscussionStatus").textContent=kind==="create"?"Post published.":"Comment published.";
  }catch(error){
    if(turn!==epoch||auth.currentUser?.uid!==context.uid)return;
    el("subjectDiscussionStatus").textContent="Publication could not be confirmed. Check the refreshed discussion before trying again. "+(error?.message||"");
  }finally{
    discussionBusy=false;
    if(turn===epoch&&auth.currentUser?.uid===context.uid)await refresh();
    else clearDiscussion();
  }
}


async function changeOwnedDiscussion(action,postId,commentId="",draft=null){
  if(!ownedDiscussionAllowed(action,postId,commentId))return;
  const item=ownedDiscussionItem(action,postId,commentId),context=discussion,turn=epoch;
  const details={offeringId:context.offeringId};
  if(action==="archive_comment")details.commentId=commentId;
  else{details.postId=postId;details.expectedRevision=item.revision;}
  if(action==="update"){
    if(!draft||draft.revision!==item.revision){el("subjectDiscussionStatus").textContent="This post changed. Review the current version before editing again.";return;}
    const body=String(draft.body||"").trim();
    if(body.length>6000||(!body&&!item.title)){el("subjectDiscussionStatus").textContent="Write a nonempty post of up to 6,000 characters.";return;}
    details.title=item.title||"";details.body=body;
  }else if(!window.confirm(action==="archive_comment"?"Remove your comment from this classroom?":"Remove your post from the classroom stream? Its discussion will no longer be visible."))return;
  discussionBusy=true;discussionControls();el("subjectRefresh").disabled=true;
  el("subjectDiscussionStatus").textContent=action==="update"?"Saving changes…":"Removing…";
  try{
    const result=await scoped(streamApi,action,details);
    if(turn!==epoch||auth.currentUser?.uid!==context.uid||picker.scope.current?.schoolId!==context.schoolId)return;
    const confirmed=action==="archive_comment"?result?.commentId===commentId:result?.postId===postId&&result.status===(action==="update"?"active":"archived")&&result.revision===item.revision+1;
    if(!confirmed)throw Error("Change could not be confirmed.");
    if(action==="update"||action==="archive")postEditDrafts.delete(postId);
    if(action==="archive"){commentDrafts.delete(postId);openDiscussions.delete(postId);}
    el("subjectDiscussionStatus").textContent=action==="update"?"Post updated.":action==="archive"?"Post removed.":"Comment removed.";
  }catch(error){
    if(turn===epoch&&auth.currentUser?.uid===context.uid&&picker.scope.current?.schoolId===context.schoolId)
      el("subjectDiscussionStatus").textContent="Change could not be confirmed. Review the refreshed classroom before retrying. "+(error?.message||"");
  }finally{
    discussionBusy=false;
    if(turn===epoch&&auth.currentUser?.uid===context.uid&&picker.scope.current?.schoolId===context.schoolId)await refresh();
    else clearDiscussion();
  }
}
function ownershipControl(control,action,postId,commentId=""){
  control.dataset.discussionOwnerAction=action;control.dataset.postId=postId;control.dataset.commentId=commentId;
  control.disabled=!ownedDiscussionAllowed(action,postId,commentId);return control;
}
function ownedPostControls(post){
  const canEdit=Boolean(ownedDiscussionItem("update",post.postId)),canArchive=Boolean(ownedDiscussionItem("archive",post.postId));
  if(!canEdit&&!canArchive)return null;
  const group=make("div","mt-2 border-t border-slate-200 pt-1");
  if(canEdit){
    const edit=make("details","text-sm");
    edit.open=postEditDrafts.has(post.postId);
    edit.append(make("summary","cursor-pointer font-bold text-cyan-800 py-2 min-h-[44px]","Edit my post"));
    const form=make("form","grid gap-2");
    const initial=postEditDrafts.get(post.postId)||{revision:post.revision,body:post.body||""};
    const stale=initial.revision!==post.revision;
    const label=make("label","text-xs font-bold text-slate-700","Post text");
    const field=ownershipControl(make("textarea","block w-full rounded-lg border border-slate-300 p-2 text-sm"),"update",post.postId);
    field.rows=3;field.maxLength=6000;field.value=initial.body;
    field.addEventListener("input",()=>postEditDrafts.set(post.postId,{revision:initial.revision,body:field.value}));
    label.append(field);form.append(label);
    if(stale){
      form.append(make("p","text-xs text-amber-900","Your draft is based on an older version. Copy any text you want to keep, then discard the draft to edit the current version."));
    }
    const actions=make("div","flex flex-wrap justify-end gap-2");
    const cancel=make("button","min-h-[44px] px-3 py-2 text-xs font-bold text-slate-700 underline",stale?"Discard old draft":"Cancel edit");
    cancel.type="button";cancel.addEventListener("click",()=>{if(discussionBusy)return;postEditDrafts.delete(post.postId);paintStream();});actions.append(cancel);
    if(!stale){
      const save=ownershipControl(make("button","min-h-[44px] rounded-lg bg-cyan-800 text-white px-3 py-2 text-sm font-bold","Save changes"),"update",post.postId);
      save.type="submit";actions.append(save);
    }
    form.addEventListener("submit",event=>{event.preventDefault();if(stale)return;const draft={revision:initial.revision,body:field.value};postEditDrafts.set(post.postId,draft);void changeOwnedDiscussion("update",post.postId,"",draft);});
    form.append(actions);edit.append(form);group.append(edit);
  }
  if(canArchive){
    const remove=ownershipControl(make("button","min-h-[44px] px-1 py-2 text-xs font-bold text-rose-700 underline","Remove my post"),"archive",post.postId);
    remove.type="button";remove.addEventListener("click",()=>void changeOwnedDiscussion("archive",post.postId));group.append(remove);
  }
  return group;
}
function make(tag,cls,text){
  const node=document.createElement(tag);if(cls)node.className=cls;
  if(text!==undefined)node.textContent=String(text);return node;
}
function date(value,options={dateStyle:"medium",timeStyle:"short"}){
  return value?new Date(value).toLocaleString([],options):"";
}
function subjectQuery(item=current){
  const q=new URLSearchParams();
  if(item?.subjectId)q.set("subjectId",item.subjectId);
  if(item?.subject)q.set("subject",item.subject);
  if(item?.offeringId)q.set("offeringId",item.offeringId);
  if(!legacyMode&&picker?.scope.current?.schoolId)q.set("schoolId",picker.scope.current.schoolId);
  return q.toString()?"?"+q.toString():"";
}

function setStatus(message,error=false){
  el("subjectClassroomStatus").textContent=message;
  el("subjectClassroomStatus").className="text-sm "+(error?"text-rose-700":"text-slate-600");
}
async function scoped(api,action,details={}){
  const lease=picker.scope.lease();
  if(auth.currentUser?.uid!==lease.uid)throw Error("Sign in again before continuing.");
  const result=(await api({schoolId:lease.schoolId,action,...details})).data;
  picker.scope.assertLease(lease);
  if(auth.currentUser?.uid!==lease.uid)throw Error("Account changed.");
  return result;
}
function resolveClass(classes){
  const rows=(classes||[]).filter(item=>legacyMode?Boolean(item.subjectId):Boolean(item.offeringId));
  // A verified offering ID is authoritative; names are display labels and
  // can change. Conflicting stable IDs must not silently choose another class.
  if(requestedOfferingId){
    const exact=rows.find(item=>item.offeringId===requestedOfferingId);
    return exact&&(!requestedSubjectId||exact.subjectId===requestedSubjectId)?exact:null;
  }
  const candidates=rows.filter(item=>requestedSubjectId?item.subjectId===requestedSubjectId:
    !requestedSubjectName||String(item.subject||"").toLowerCase()===requestedSubjectName.toLowerCase());
  return [...candidates].sort((a,b)=>String(a.subject||"").localeCompare(String(b.subject||""))||
    String(a.section||"").localeCompare(String(b.section||""))||
    String(a.offeringId||"").localeCompare(String(b.offeringId||"")))[0]||null;
}
function courseLabel(item){return [item?.section,item?.term,item?.year].filter(Boolean).join(" · ");}
function updateLinks(){
  const schoolId=picker?.scope.current?.uid===auth.currentUser?.uid?picker?.scope.current?.schoolId:"";
  el("subjectAllSubjectsLink").href="student-classroom.html"+(schoolId&&!legacyMode?"?"+new URLSearchParams({schoolId}).toString():"");
  const controls=["subjectAssignmentsLink","subjectAllWorkLink","subjectGradesLink","subjectProjectsLink","subjectQuickStudio"];
  for(const id of controls){const link=el(id);if(!current){link.removeAttribute("href");link.setAttribute("aria-disabled","true");link.setAttribute("tabindex","-1");link.classList.add("opacity-50","pointer-events-none");}else{link.removeAttribute("aria-disabled");link.removeAttribute("tabindex");link.classList.remove("opacity-50","pointer-events-none");}}
  if(!current)return;
  const q=subjectQuery(),assign="student-assessments.html"+q;
  const grades=legacyMode?assign:"school-student-grades.html"+q;
  const projects=legacyMode?"student-dashboard.html":"school-student-projects.html"+q;
  for(const id of ["subjectAssignmentsLink","subjectAllWorkLink"])el(id).href=assign;
  for(const id of ["subjectGradesLink"])el(id).href=grades;
  for(const id of ["subjectProjectsLink"])el(id).href=projects;
  el("subjectGradesLink").textContent=legacyMode?"Results":"Grades";
  const studio=el("subjectQuickStudio");
  studio.href=current?.offeringId&&!legacyMode?"student-playground.html"+subjectQuery():"student-playground.html";
}
// Display names are not routing identifiers. Disambiguate only duplicate
// subject labels; the action always uses the verified offering ID.
function classroomChoiceLabels(rows){
  const names=rows.map(row=>String(row.subject||"Subject").trim()||"Subject");
  const count=new Map();for(const name of names){const key=name.toLocaleLowerCase();count.set(key,(count.get(key)||0)+1);}
  return rows.map((row,index)=>({row,label:count.get(names[index].toLocaleLowerCase())>1?
    [names[index],courseLabel(row)].filter(Boolean).join(" — "):names[index]}));
}
function subjectSearchMatches(values,term){
  const text=values.map(value=>String(value??"")).join(" ").toLowerCase();
  return !term||term.split(/\s+/).every(word=>text.includes(word));
}
function filterSubjectChoices(){
  const term=el("subjectSwitchSearch").value.trim().toLowerCase(),buttons=[...el("subjectSwitchChoices").querySelectorAll("button")];
  let count=0;for(const button of buttons){button.hidden=!subjectSearchMatches([button.dataset.search],term);if(!button.hidden)count++;}
  el("subjectSwitchCount").textContent=count?count+" of "+buttons.length+" classrooms shown.":"No classrooms match. Change or clear your search.";
}
function closeSubjectSwitch(){
  const dialog=el("subjectSwitchDialog");if(dialog.open)dialog.close();
}
function chooseClassroom(offeringId){
  if(busy||discussionBusy||!auth.currentUser)return;
  const selected=(profile?.classes||[]).find(item=>item.offeringId===offeringId);
  if(!selected||!selected.offeringId||!legacyMode&&!picker?.scope.current?.schoolId)return;
  if(selected.offeringId===current?.offeringId){closeSubjectSwitch();return;}
  const q=new URLSearchParams({subjectId:selected.subjectId||"",subject:selected.subject||"Subject",offeringId:selected.offeringId});
  if(legacyMode)q.set("legacy","1");
  else q.set("schoolId",picker.scope.current.schoolId);
  closeSubjectSwitch();location.href="student-subject.html?"+q.toString();
}
function renderHeader(){
  el("subjectClassroomTitle").textContent=current?.subject||requestedSubjectName||"Subject";
  el("subjectClassroomMeta").textContent=current?(courseLabel(current)||"Active school classroom"):"No accessible class selected";
  el("subjectClassroomEyebrow").textContent="Classroom";
  el("subjectLegacyNote").classList.toggle("hidden",!legacyMode||!current);
  if(legacyMode)el("subjectLegacyNote").innerHTML="<strong>Existing Adminerva programming classroom</strong><p class='mt-1'>This stream is using your current legacy class records, assignments, submissions and published feedback. Teacher announcements will appear here automatically after your verified school enrollment is linked.</p>";
  closeSubjectSwitch();
  const same=(profile?.classes||[]).filter(item=>legacyMode?item.subjectId===current?.subjectId:Boolean(item.offeringId));
  const wrap=el("subjectOfferingWrap"),choices=el("subjectSwitchChoices");
  choices.replaceChildren();el("subjectSwitchSearch").value="";
  for(const {row,label} of classroomChoiceLabels(same)){
    const button=make("button","av-subject-choice",label);button.type="button";button.dataset.search=[label,courseLabel(row)].join(" ");
    if(row.offeringId===current?.offeringId){button.setAttribute("aria-current","true");button.append(make("span","av-subject-current","Current"));}
    button.addEventListener("click",()=>chooseClassroom(row.offeringId));choices.append(button);
  }
  filterSubjectChoices();wrap.hidden=!same.length||(Boolean(current)&&same.length<2);
  el("subjectStreamLink").disabled=!current;
  el("subjectMaterialsLink").disabled=true;
  el("subjectClassroomSchedule").replaceChildren();
  discussion=null;discussionControls();
  el("subjectParticipationNote").textContent=current?(legacyMode?"Class discussion is not available in this existing classroom.":"Checking discussion availability…"):"Choose an accessible class.";
  updateLinks();
}
function legacyStateFor(task,submission,grade){
  if(grade)return {label:"Graded",tone:"emerald",action:false};
  if(submission?.error)return {label:"Status unavailable",tone:"slate",action:false};
  if(submission?.status==="reopened")return Number(submission.revisionDueAt||0)>Date.now()?
    {label:"Revision requested",tone:"amber",action:true}:{label:"Revision expired",tone:"rose",action:false};
  if(submission?.submitted)return {label:submission.status==="approved"?"Approved":"Submitted",tone:"blue",action:false};
  if(submission?.canSubmitClosedExam===true&&submission.closedExamCheckpoint)return {label:"Saved exam work ready to submit",tone:"indigo",action:true};
  if(task.manualOpenRequired===true&&task.manualAccessState!=="open")return {label:["closed","closing","held"].includes(task.manualAccessState)?"Closed by teacher":"Waiting for teacher",tone:"amber",action:false};
  if(task.windowStatus==="waiting_for_teacher")return {label:["closed","closing","held"].includes(task.manualAccessState)?"Closed by teacher":"Waiting for teacher",tone:"amber",action:false};
  if(task.windowStatus==="upcoming")return {label:"Upcoming",tone:"slate",action:false};
  if(task.submissionDeadlinePassed)return {label:"Past due",tone:"rose",action:false};
  if(task.windowStatus==="closed")return {label:"Past due",tone:"rose",action:false};
  if(task.windowStatus==="open"&&task.allowLateSubmissions===true&&Number(task.dueAt||0)<Date.now())
    return {label:"Late submission allowed",tone:"amber",action:true};
  return {label:"To do",tone:"indigo",action:true};
}
function stateFor(task,submission,grade,now=Date.now()){
  if(task.legacy===true){
    const state=legacyStateFor(task,submission,grade);
    return {...state,unknown:Boolean(submission?.error),groups:state.action?"action":grade||submission?.submitted?"completed":task.windowStatus==="upcoming"?"waiting":""};
  }
  return schoolAssignmentState(task,submission,grade,now);
}
function badge(label,tone){
  return make("span","rounded-full px-2.5 py-1 text-xs font-extrabold "+schoolAssignmentToneClass(tone),label);
}
function summaryCard(value,label,detail){
  const card=make("div","p-4 bg-white");
  card.append(make("strong","block text-2xl font-extrabold text-slate-900",value),
    make("span","block text-xs font-bold text-slate-600 mt-1",label));
  if(detail)card.append(make("span","block text-[11px] text-slate-400 mt-1",detail));
  return card;
}
function renderSummary(tasks,statuses,grades,posts,availability={}){
  const now=Date.now(),states=tasks.map(task=>({task,state:stateFor(task,statuses.get(task.taskId),grades.get(task.taskId),now)}));
  const unknown=states.some(row=>row.state.unknown);
  const todo=states.filter(row=>row.state.action).length;
  const submitted=states.filter(({task,state})=>state.groups==="completed"&&statuses.get(task.taskId)?.submitted&&!grades.get(task.taskId)).length;
  const waiting=states.filter(row=>subjectTaskMatches("waiting",row.state)).length;
  const known=states.filter(row=>!row.state.unknown).length;
  el("subjectProgressCoverage").textContent=!current||availability.assignments===false?"Classwork coverage unavailable.":availability.statusLoading?"Checking your individual assignment statuses…":known+" of "+tasks.length+" listed assignments have confirmed status. These counts describe activity, not curriculum mastery or official grades." ;
  const host=el("subjectSummary");host.replaceChildren(
    summaryCard(!current||unknown||availability.statusLoading||availability.assignments===false?"—":todo,"Needs my action",availability.statusLoading?"Checking status…":unknown?"Some statuses unavailable":!current||availability.assignments===false?"Not loaded":todo?"Check due dates":"No confirmed actions"),
    summaryCard(!current||unknown||availability.statusLoading||availability.assignments===false||availability.grades===false?"—":submitted,"Submitted",availability.statusLoading?"Checking status…":availability.grades===false?"Results unavailable":unknown?"Some statuses unavailable":"Waiting for review"),
    summaryCard(!current||availability.assignments===false||availability.grades===false?"—":grades.size,"Released results",availability.assignments===false?"Assignment list unavailable":availability.grades===false?"Results unavailable":"Teacher-published"),
    summaryCard(!current||unknown||availability.statusLoading||availability.assignments===false?"—":waiting,"Upcoming / waiting",availability.statusLoading?"Checking status…":unknown?"Some statuses unavailable":"Scheduled or awaiting teacher")
  );
}
function taskHref(task){
  const q=subjectQuery();return "student-assessments.html"+q+"#"+encodeURIComponent(task.taskId);
}
function assignmentCard(task,statusRow,grade){
  const state=stateFor(task,statusRow,grade),card=make("article","rounded-2xl border border-slate-200 bg-white shadow-sm p-4 sm:p-5");
  const top=make("div","flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3"),identity=make("div","min-w-0");
  identity.append(make("p","text-xs uppercase tracking-wider font-bold text-indigo-700",task.submissionSource==="multiple_choice"?"Multiple choice":"Assignment"),
    make("h3","text-lg font-extrabold mt-1 text-slate-900",task.title),
    make("p","text-xs text-slate-500 mt-1",(task.postedAt?"Posted "+date(task.postedAt)+" · ":"")+"Due "+date(task.dueAt)));
  top.append(identity,badge(state.unknown&&streamData?.availability.statusLoading?"Checking status…":state.label,state.tone));card.append(top);
  const topics=linkedAssignmentTopics(task,streamData?.posts||[],current?.offeringId);
  if(topics.length)card.append(make("p","text-xs font-bold text-cyan-800 mt-2 break-words","Related material topics: "+topics.join(" · ")));
  if(task.description)card.append(make("p","text-sm text-slate-700 mt-3 line-clamp-3",task.description));
  if(statusRow?.status==="reopened"){
    const box=make("div","mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950");
    box.append(make("strong","","Teacher requested a revision"));
    const message=statusRow.requestMessage||statusRow.reopenReason||"Open the assignment to review the requested changes.";
    box.append(make("p","mt-1",message));if(statusRow.revisionDueAt)box.append(make("p","text-xs mt-2","Revision due "+date(statusRow.revisionDueAt)));
    card.append(box);
  }
  const actions=make("div","mt-4 flex flex-wrap gap-2");
  const open=make("a","rounded-lg bg-indigo-700 text-white px-4 py-2.5 text-sm font-bold","Open classwork →");open.href=taskHref(task);actions.append(open);
  if(grade){const result=make("span","rounded-lg border border-emerald-300 bg-emerald-50 text-emerald-900 px-3 py-2 text-sm font-bold","Released result "+grade.awarded+" / "+grade.total);actions.append(result);open.textContent="Open classwork & feedback →";}
  card.append(actions);return card;
}
function postCard(post,pinned=false){
  const card=make("article","rounded-2xl border shadow-sm p-4 sm:p-5 "+(pinned?"border-cyan-300 bg-cyan-50":"border-slate-200 bg-white"));
  const top=make("div","flex items-start justify-between gap-3"),identity=make("div","min-w-0");
  identity.append(make("p","text-xs uppercase tracking-wider font-bold "+(pinned?"text-cyan-800":"text-slate-500"),
    post.kind==="material"?"Class material":post.kind==="post"?(post.authorRole==="student"?"Student post":"Teacher post"):"Announcement"));
  if(post.title)identity.append(make("h3","text-lg font-extrabold mt-1 text-slate-900",post.title));
  if(post.kind==="material"&&post.topicLabel)identity.append(make("p","text-xs font-bold text-cyan-800 mt-1 break-words",post.topicLabel));
  if(post.kind==="material"&&post.curriculumUnit)identity.append(make("p","text-xs text-slate-600 mt-1 break-words","Official unit: "+post.curriculumUnit.unitTitle+" · v"+post.curriculumUnit.version));
  identity.append(make("p","text-xs text-slate-500 mt-1",(post.authorName||"Teacher")+" · "+date(post.createdAt)));
  top.append(identity);if(pinned)top.append(badge("Pinned","blue"));card.append(top);
  if(post.body)card.append(make("p","whitespace-pre-wrap text-sm text-slate-700 mt-3 leading-6",post.body));
  if(post.linkUrl)try{const url=new URL(post.linkUrl);if(["http:","https:"].includes(url.protocol)){const link=make("a","inline-block mt-4 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-bold text-cyan-800",post.kind==="material"?"Open learning resource ↗":"Open shared link ↗");link.href=url.href;link.target="_blank";link.rel="noopener noreferrer";card.append(link);}}catch{}
  const related=!legacyMode&&streamData?.availability.assignments!==false?linkedMaterialTask(post,streamData?.tasks||[],current?.offeringId):null;
  if(related){const group=make("div","mt-3 rounded-lg border border-slate-200 bg-white p-3");group.append(make("p","text-xs font-bold text-slate-600","Related classwork"));
    const link=make("a","block min-h-[44px] py-2 text-sm font-bold text-indigo-800 underline break-words",related.title||"Open related assessment");link.href=taskHref(related);group.append(link);card.append(group);}
  if(!legacyMode&&post.postId){
    const owned=ownedPostControls(post);if(owned)card.append(owned);
    const comments=Array.isArray(post.comments)?post.comments:[];
    if(comments.length||post.nextCommentCursor||discussion?.canComment===true){
      const details=make("details","mt-2 border-t border-slate-200 pt-1");
      details.open=openDiscussions.has(post.postId);
      details.append(make("summary","cursor-pointer text-sm font-bold text-cyan-800 py-2 min-h-[44px]",comments.length+" comment"+(comments.length===1?"":"s")+(post.nextCommentCursor?" loaded · older available":"")));
      details.addEventListener("toggle",()=>{if(!details.isConnected)return;if(details.open)openDiscussions.add(post.postId);else openDiscussions.delete(post.postId);});
      const rows=make("div","grid gap-2");
      if(post.nextCommentCursor){
        const older=make("button","min-h-[44px] rounded-lg border border-slate-300 px-3 text-sm font-bold text-cyan-800","Load older comments");
        older.type="button";older.dataset.classroomHistory="";older.disabled=busy||discussionBusy;
        older.addEventListener("click",()=>void loadHistory(post.postId));rows.append(older);
      }
      for(const comment of comments){
        const row=make("div","rounded-lg bg-slate-50 px-3 py-2 text-sm");
        row.append(make("p","text-xs font-bold text-slate-700",[comment.authorName||"Class member",date(comment.createdAt)].filter(Boolean).join(" · ")),make("p","mt-1 whitespace-pre-wrap break-words text-slate-800",comment.body||""));
        if(ownedDiscussionItem("archive_comment",post.postId,comment.commentId)){
          const remove=ownershipControl(make("button","min-h-[44px] px-1 text-xs font-bold text-rose-700 underline","Remove my comment"),"archive_comment",post.postId,comment.commentId);
          remove.type="button";remove.addEventListener("click",()=>void changeOwnedDiscussion("archive_comment",post.postId,comment.commentId));row.append(remove);
        }
        rows.append(row);
      }
      if(discussion?.canComment===true){
        const form=make("form","grid gap-1 mt-2");
        const label=make("label","text-xs font-bold text-slate-700","Add a comment");
        const input=make("textarea","block w-full rounded-lg border border-slate-300 p-2 text-sm");
        input.dataset.discussionControl="";input.disabled=!discussionAllowed("canComment");input.rows=2;input.maxLength=2000;input.required=true;input.value=commentDrafts.get(post.postId)||"";
        input.addEventListener("input",()=>commentDrafts.set(post.postId,input.value));
        label.append(input);
        const submit=make("button","justify-self-end rounded-lg bg-cyan-800 text-white px-3 py-2 text-sm font-bold min-h-[44px]","Post comment");
        submit.type="submit";submit.dataset.discussionControl="";submit.disabled=!discussionAllowed("canComment");form.append(label,submit);
        form.addEventListener("submit",event=>{event.preventDefault();if(!discussionAllowed("canComment"))return;void publishDiscussion("create_comment",input.value,post.postId);});
        rows.append(form);
      }
      details.append(rows);card.append(details);
    }
  }
  return card;
}
function gradeCard(grade,task){
  const card=make("article","rounded-2xl border border-emerald-200 bg-emerald-50 shadow-sm p-4 sm:p-5");
  card.append(make("p","text-xs uppercase tracking-wider font-bold text-emerald-700","Result released"),
    make("h3","text-lg font-extrabold mt-1 text-slate-900",task?.title||"Assessment result"),
    make("p","text-sm font-bold text-emerald-900 mt-2",grade.awarded+" / "+grade.total),
    make("p","text-xs text-slate-500 mt-1","Published "+date(grade.publishedAt)));
  if(grade.feedback)card.append(make("p","text-sm text-emerald-950 mt-3 line-clamp-3",grade.feedback));
  if(task){const link=make("a","inline-block mt-4 text-sm font-bold text-emerald-900 underline","Open result & feedback →");link.href=taskHref(task);card.append(link);}
  return card;
}
function subjectTaskMatches(filter,state){
  if(filter==="action")return state.action===true&&!state.unknown;
  if(filter==="waiting")return state.groups==="waiting"&&!state.unknown;
  return filter==="task"||filter==="all";
}
function renderUpcoming(tasks,statuses,grades,availability={}){
  const host=el("subjectUpcoming");host.replaceChildren();
  const now=Date.now(),states=tasks.map(task=>{const submission=statuses.get(task.taskId),state=stateFor(task,submission,grades.get(task.taskId),now);const revision=state.label==="Revision requested"||state.label==="Revision window closed";return {task,state,due:revision?submission?.revisionDueAt:task.dueAt,revision};});
  const unknown=states.some(row=>row.state.unknown);
  const eligible=states.filter(({state})=>subjectTaskMatches("action",state)||subjectTaskMatches("waiting",state)).sort((a,b)=>Number(b.state.action)-Number(a.state.action)||(a.due||Number.MAX_SAFE_INTEGER)-(b.due||Number.MAX_SAFE_INTEGER));
  const rows=eligible.slice(0,4),status=el("subjectUpcomingStatus"),actionButton=el("subjectNextActions");
  actionButton.hidden=!current||!eligible.some(({state})=>state.action);
  status.textContent=!current?"Choose an accessible classroom.":availability.statusLoading?"Checking your submission and revision status…":availability.assignments===false||unknown?"Some work statuses unavailable. Open Classwork or refresh to check.":eligible.length?"Showing "+rows.length+" of "+eligible.length+" actionable or upcoming assignments.":"No confirmed actionable or upcoming assignments.";
  if(!rows.length&&current&&!availability.statusLoading)host.append(make("p","rounded-xl border border-dashed border-slate-300 bg-slate-50 p-3 text-sm text-slate-600",availability.assignments===false||unknown?"Work status could not be confirmed.":"No work in this view right now."));
  for(const {task,state,due,revision} of rows){
    const row=make("a","block rounded-xl border border-slate-200 p-3 hover:border-indigo-300 hover:bg-indigo-50");row.href=taskHref(task);
    row.append(make("strong","block text-sm text-slate-900",task.title),make("span","block text-xs text-slate-500 mt-1",(revision?"Revision due ":"Due ")+date(due)),badge(state.label,state.tone));
    host.append(row);
  }
}
function renderStream(posts,tasks,statuses,grades,availability={},cursor=null){
  finishStreamLoading();finishStreamLoading=()=>{};
  const preserveLimit=Boolean(streamData?.availability.statusLoading&&!availability.statusLoading&&current);
  nextPostCursor=cursor;
  if(!current)el("subjectMaterialTopic").value="";
  streamData={posts,tasks,statuses,grades,availability};if(!preserveLimit)streamLimit=20;
  for(const id of ["subjectStreamSearch","subjectStreamFilter","subjectStreamClear"])el(id).disabled=!current;
  el("subjectStreamLink").disabled=!current;
  el("subjectMaterialsLink").disabled=!current||availability.posts===false;
  paintStream();
}
function linkedMaterialTask(post,tasks,offeringId){
  if(!offeringId||post?.kind!=="material"||!post.relatedTaskId)return null;
  return tasks.find(task=>task.taskId===post.relatedTaskId&&task.offeringId===offeringId)||null;
}
function linkedAssignmentTopics(task,posts,offeringId){
  if(!offeringId||task?.offeringId!==offeringId)return [];
  return [...new Set(posts.filter(post=>post.kind==="material"&&post.relatedTaskId===task.taskId&&typeof post.topicLabel==="string").map(post=>post.topicLabel.trim()).filter(Boolean))].sort((a,b)=>a.localeCompare(b));
}
function materialTopicName(post){return typeof post?.topicLabel==="string"?post.topicLabel.trim():"";}
function compareMaterialTopics(a,b){
  if(a===b)return 0;if(!a)return 1;if(!b)return -1;
  const week=value=>{const m=/^Week ([1-9][0-9]?)(?:\b|$)/i.exec(value);return m?Number(m[1]):null;};
  const aw=week(a),bw=week(b);
  if(aw!==null&&bw!==null&&aw!==bw)return aw-bw;
  if(aw!==null&&bw===null)return -1;if(aw===null&&bw!==null)return 1;
  return a.localeCompare(b);
}
function materialTopicChoices(posts){
  return [...new Set(posts.filter(post=>post.kind==="material").map(materialTopicName).filter(Boolean))].sort(compareMaterialTopics);
}
function materialSequence(items){
  return [...items].sort((a,b)=>compareMaterialTopics(materialTopicName(a.post),materialTopicName(b.post))||b.time-a.time||String(a.post.postId||"").localeCompare(String(b.post.postId||"")));
}
function materialTopicMatches(post,selected){
  return !selected||post.kind==="material"&&(selected==="__none__"?!post.topicLabel:selected==="topic:"+post.topicLabel);
}
function paintStream(){
  const pinnedHost=el("subjectPinnedPosts"),host=el("subjectStream"),more=el("subjectStreamMore"),older=el("subjectStreamOlder");pinnedHost.replaceChildren();host.replaceChildren();more.hidden=true;older.hidden=true;
  if(!streamData)return;
  const {posts,tasks,statuses,grades,availability}=streamData,filter=el("subjectStreamFilter").value,term=el("subjectStreamSearch").value.trim().toLowerCase();
  const topicSelect=el("subjectMaterialTopic"),topics=materialTopicChoices(posts),previousTopic=topicSelect.value;
  const topicVisible=filter==="material"&&topics.length>0&&availability.posts!==false&&Boolean(current);
  el("subjectMaterialTopicWrap").hidden=!topicVisible;
  topicSelect.replaceChildren(new Option("All topics",""),new Option("Without a topic","__none__"),...topics.map(topic=>new Option(topic,"topic:"+topic)));
  topicSelect.value=topicVisible&&[...topicSelect.options].some(option=>option.value===previousTopic)?previousTopic:"";
  const topic=topicSelect.value;
  el("subjectStreamClear").hidden=filter==="all"&&!el("subjectStreamSearch").value&&!topic;
  el("subjectParticipationPanel").hidden=!(filter==="all"||filter==="post"||filter==="announcement");
  for(const [id,selected] of [["subjectStreamLink",filter!=="material"],["subjectMaterialsLink",filter==="material"]]){
    const link=el(id);link.setAttribute("aria-pressed",String(selected));
    for(const cls of ["bg-white","text-slate-900","font-extrabold"])link.classList.toggle(cls,selected);
    for(const cls of ["border","border-slate-600","hover:bg-slate-800","font-bold"])link.classList.toggle(cls,!selected);
  }
  el("streamHeading").textContent=({material:"Learning materials",announcement:"Announcements",post:"Class updates",task:"Assignments",action:"Needs my action",waiting:"Upcoming / waiting",grade:"Published results"})[filter]||"What’s happening";
  const matches=values=>subjectSearchMatches(values,term);
  const historyAvailable=Boolean(nextPostCursor&&!legacyMode&&current&&availability.posts!==false&&!["task","grade","action","waiting"].includes(filter));
  older.hidden=!historyAvailable;older.disabled=busy||discussionBusy;
  const visiblePosts=posts.filter(post=>(filter==="all"||filter===post.kind)&&materialTopicMatches(post,topic)&&matches([post.title,post.body,post.topicLabel,post.authorName,linkedMaterialTask(post,tasks,current?.offeringId)?.title]));
  for(const post of visiblePosts.filter(item=>item.pinned))pinnedHost.append(postCard(post,true));
  const items=[];
  for(const post of visiblePosts.filter(item=>!item.pinned))items.push({time:post.createdAt||0,type:"post",post});
  for(const task of tasks){const state=stateFor(task,statuses.get(task.taskId),grades.get(task.taskId));if(subjectTaskMatches(filter,state)&&matches([task.title,task.description,task.instructions,...linkedAssignmentTopics(task,posts,current?.offeringId)]))items.push({time:task.postedAt||task.opensAt||0,type:"task",task});}
  if(filter==="all"||filter==="grade")for(const grade of grades.values()){const task=tasks.find(task=>task.taskId===grade.taskId);if(matches([task?.title,grade.feedback]))items.push({time:grade.publishedAt||0,type:"grade",grade,task});}
  items.sort((a,b)=>["action","waiting"].includes(filter)?(Number(statuses.get(a.task.taskId)?.status==="reopened"?statuses.get(a.task.taskId)?.revisionDueAt:a.task.dueAt)||Number.MAX_SAFE_INTEGER)-(Number(statuses.get(b.task.taskId)?.status==="reopened"?statuses.get(b.task.taskId)?.revisionDueAt:b.task.dueAt)||Number.MAX_SAFE_INTEGER):b.time-a.time);
  const grouped=filter==="material"&&!topic&&topics.length>0;
  if(grouped)items.splice(0,items.length,...materialSequence(items));
  const statusFilter=["action","waiting"].includes(filter),unknownStatus=statusFilter&&tasks.some(task=>stateFor(task,statuses.get(task.taskId),grades.get(task.taskId)).unknown);
  const incomplete=(["material","announcement","post","all"].includes(filter)&&availability.posts===false)||(["task","action","waiting","grade","all"].includes(filter)&&availability.assignments===false)||(["grade","all"].includes(filter)&&availability.grades===false)||unknownStatus;
  const coverage=availability.statusLoading&&statusFilter?" Checking submission status.":incomplete?" Some matching activity may be unavailable.":"";
  el("subjectStreamCount").textContent=current?(Math.min(items.length,streamLimit)+pinnedHost.children.length)+" of "+(items.length+pinnedHost.children.length)+" matching loaded items shown."+(grouped?" Grouped by teacher-published topic; pinned resources remain above.":"")+(historyAvailable?" Older classroom posts are available; search covers loaded activity.":"")+coverage:"";
  if(!items.length&&!pinnedHost.children.length){
    host.append(make("div","rounded-2xl border border-dashed border-slate-300 bg-white p-6 text-center",!current?"Classroom activity is not available.":availability.statusLoading&&statusFilter?"Checking work status…":incomplete?"Some matching activity could not be loaded. Refresh to retry.":filter!=="all"||term?historyAvailable?"No loaded activity matches. Load older posts to continue searching.":"No activity matches these filters.":Object.values(availability).some(value=>value===false)?"Some classroom activity is unavailable. Refresh to try again.":"Nothing has been posted in this classroom yet. New announcements, assignments and results will appear here."));
    return;
  }
  let lastTopic=null;
  for(const item of items.slice(0,streamLimit)){
    if(grouped&&item.type==="post"){const name=materialTopicName(item.post);if(name!==lastTopic){host.append(make("h3","text-sm font-extrabold text-slate-800 pt-3 break-words",name||"Other materials"));lastTopic=name;}}
    if(item.type==="post")host.append(postCard(item.post));
    else if(item.type==="task")host.append(assignmentCard(item.task,statuses.get(item.task.taskId),grades.get(item.task.taskId)));
    else host.append(gradeCard(item.grade,item.task));
  }
  more.hidden=items.length<=streamLimit;
}
async function loadHistory(postId=""){
  if(busy||discussionBusy||legacyMode||!current||!streamData||streamData.availability.posts===false)return;
  const post=postId?streamData.posts.find(item=>item.postId===postId):null;
  const cursor=postId?post?.nextCommentCursor:nextPostCursor;
  if(!cursor)return;
  const turn=epoch,offeringId=current.offeringId,lease=picker.scope.lease();
  if(auth.currentUser?.uid!==lease.uid)return;
  busy=true;el("subjectRefresh").disabled=true;discussionControls();
  setStatus(postId?"Loading older comments…":"Loading older classroom posts…");
  let revoked=false;
  try{
    const result=await scoped(streamApi,postId?"list_comments":"list",postId?{offeringId,postId,commentCursor:cursor}:{offeringId,pageVersion:1,postCursor:cursor});
    picker.scope.assertLease(lease);
    if(turn!==epoch||current?.offeringId!==offeringId||auth.currentUser?.uid!==lease.uid)return;
    const next=classroomPageCursor(result,offeringId,cursor,postId);
    if(postId){post.comments=prependClassroomComments(post.comments||[],result.comments||[]);post.nextCommentCursor=next;openDiscussions.add(postId);}
    else{streamData.posts=appendClassroomPosts(streamData.posts,result.posts||[]);nextPostCursor=next;streamLimit+=20;renderSummary(streamData.tasks,streamData.statuses,streamData.grades,streamData.posts,streamData.availability);}
    setStatus(postId?"Older comments loaded.":"Older classroom posts loaded.");
  }catch(error){
    if(turn!==epoch||auth.currentUser?.uid!==lease.uid)return;
    revoked=classroomReadRevoked(error);
    setStatus(revoked?"Classroom access changed. Refresh to verify access.":(error?.message||"Older activity could not load. Try again."),true);
  }finally{
    if(turn===epoch&&auth.currentUser?.uid===lease.uid){
      busy=false;el("subjectRefresh").disabled=false;
      if(revoked){clearDiscussion();current=null;profile=null;renderHeader();renderSummary([],new Map(),new Map(),[]);renderUpcoming([],new Map(),new Map());renderStream([],[],new Map(),new Map());}
      else paintStream();
      discussionControls();
    }
  }
}
el("subjectStreamOlder").addEventListener("click",()=>void loadHistory());
el("subjectStreamSearch").addEventListener("input",()=>{if(!current||!streamData)return;streamLimit=20;paintStream();});
el("subjectMaterialTopic").addEventListener("change",()=>{if(!current||!streamData)return;streamLimit=20;paintStream();});
el("subjectStreamClear").addEventListener("click",()=>{el("subjectMaterialTopic").value="";el("subjectStreamSearch").value="";el("subjectStreamFilter").value="all";streamLimit=20;paintStream();el("subjectStreamSearch").focus();});
el("subjectNextActions").addEventListener("click",()=>{if(!current||!streamData)return;el("subjectStreamSearch").value="";el("subjectStreamFilter").value="action";streamLimit=20;paintStream();el("streamHeading").scrollIntoView({block:"start"});el("streamHeading").focus({preventScroll:true});});
el("subjectStreamFilter").addEventListener("change",()=>{if(!current||!streamData)return;streamLimit=20;paintStream();});
el("subjectStreamMore").addEventListener("click",()=>{streamLimit+=20;paintStream();});
el("subjectStreamLink").addEventListener("click",()=>{
  if(!current||!streamData)return;
  el("subjectStreamSearch").value="";el("subjectStreamFilter").value="all";streamLimit=20;paintStream();
  el("streamHeading").scrollIntoView({block:"start"});el("streamHeading").focus({preventScroll:true});
});
el("subjectMaterialsLink").addEventListener("click",()=>{
  if(!current||!streamData)return;
  el("subjectStreamSearch").value="";el("subjectStreamFilter").value="material";
  streamLimit=20;paintStream();el("streamHeading").scrollIntoView({block:"start"});el("streamHeading").focus({preventScroll:true});
});
function renderClassContext(stream){
  const host=el("subjectClassroomSchedule");host.replaceChildren();
  const days={mon:"Mon",tue:"Tue",wed:"Wed",thu:"Thu",fri:"Fri",sat:"Sat",sun:"Sun"};
  const meetings=Array.isArray(stream.schedule?.meetings)?stream.schedule.meetings:[];
  for(const meeting of [...meetings].sort((a,b)=>Object.keys(days).indexOf(a.day)-Object.keys(days).indexOf(b.day)||String(a.startTime).localeCompare(String(b.startTime)))){
    if(!meeting.startTime||!meeting.endTime)continue;
    host.append(make("span","rounded-md border border-slate-600 px-2 py-1 text-xs text-slate-100",[days[meeting.day]||meeting.day,meeting.startTime+"–"+meeting.endTime,meeting.room].filter(Boolean).join(" · ")));
  }
  const note=el("subjectParticipationNote");
  const active=!stream.error&&!legacyMode&&stream.offeringId===current?.offeringId&&Boolean(auth.currentUser?.uid)&&Boolean(picker?.scope.current?.schoolId);
  discussion=active?{offeringId:current.offeringId,schoolId:picker.scope.current.schoolId,uid:auth.currentUser.uid,canPost:stream.canPost===true&&!stream.viewer?.muted,canComment:stream.canComment===true&&!stream.viewer?.muted}:null;
  note.textContent=!active?"Discussion settings unavailable. Refresh to retry.":stream.viewer?.muted?"Your teacher has restricted posting and commenting. You can still read classroom activity and remove your own posts or comments.":discussion.canPost?"You can post and participate according to your teacher’s settings.":discussion.canComment?"You can comment on class posts.":"This classroom is read-only for new posts and comments.";
  discussionControls();
}
async function loadStatuses(tasks,grades=new Map()){
  const map=new Map(),queue=tasks; // A released grade does not rule out a subsequent revision request.
  const lease=picker.scope.lease(),turn=epoch;
  const stillCurrent=()=>turn===epoch&&auth.currentUser?.uid===lease.uid&&picker.scope.current?.schoolId===lease.schoolId;
  let next=0;
  const worker=async()=>{while(next<queue.length&&stillCurrent()){const task=queue[next++];
    try{
      picker.scope.assertLease(lease);
      const api=task.submissionSource==="github"?githubEvidenceApi:task.submissionSource==="studio"?studioSubmissionApi:responseSubmissionApi;
      const result=await scoped(api,"my_status",{taskId:task.taskId});
      if(!stillCurrent())return;picker.scope.assertLease(lease);
      map.set(task.taskId,result&&typeof result==="object"?result:{error:"Submission status unavailable"});
    }catch(error){if(!stillCurrent())return;map.set(task.taskId,{error:error?.message||"Submission status unavailable"});}
  }};
  await Promise.all(Array.from({length:Math.min(5,queue.length)},worker));
  return map;
}
async function refreshLegacy(){
  if(busy||!legacyAllowed)return;
  clearDiscussion();
  const uid=auth.currentUser?.uid,turn=++epoch;busy=true;legacyMode=true;el("subjectRefresh").disabled=true;setStatus("Loading your existing Computer Programming classroom…");
  try{
    const result=await loadLegacyProgrammingClassroom();if(turn!==epoch||auth.currentUser?.uid!==uid)return;
    profile={classes:result.classes||[]};current=resolveClass(profile.classes);
    if(!current){
      renderHeader();
      setStatus("Your existing Adminerva student record is not linked to this programming class. Return to All subjects to choose an available class.",true);
      renderSummary([],new Map(),new Map(),[]);renderUpcoming([],new Map(),new Map());renderStream([],[],new Map(),new Map());return;
    }
    renderHeader();
    const tasks=result.tasks||[],statuses=result.statuses||new Map(),grades=result.grades||new Map(),posts=[];
    renderSummary(tasks,statuses,grades,posts);renderUpcoming(tasks,statuses,grades);renderStream(posts,tasks,statuses,grades);
    el("subjectClassroomMeta").textContent=[courseLabel(current),"Existing Adminerva class"].filter(Boolean).join(" · ");
    setStatus(tasks.length||grades.size?"Existing programming classroom loaded. Announcements will join this stream after verified school access is linked.":"Your programming classroom is ready. No current assignments were found.");
  }catch(error){
    if(turn===epoch)setStatus(error?.message||"Your existing programming classroom could not be loaded.",true);
  }finally{if(turn===epoch){busy=false;el("subjectRefresh").disabled=false;discussionControls();}}
}

async function refresh(){
  const context=picker?.scope.current;
  if(!context||context.uid!==auth.currentUser?.uid||!context.roles?.includes("student")||context.platformOverride||busy||discussionBusy)return;
  const lease=picker.scope.lease(),turn=++epoch;busy=true;legacyMode=false;el("subjectRefresh").disabled=true;setStatus("Loading your classroom stream…");
  current=null;profile=null;renderHeader();renderSummary([],new Map(),new Map(),[]);renderUpcoming([],new Map(),new Map());renderStream([],[],new Map(),new Map());
  el("subjectStream").replaceChildren();finishStreamLoading=beginContentLoading(el("subjectStream"),{count:2});
  try{
    const nextProfile=await scoped(profileApi,"my_profile");if(turn!==epoch||auth.currentUser?.uid!==lease.uid)return;
    picker.scope.assertLease(lease);if(!Array.isArray(nextProfile?.classes))throw Error("Verified classroom list unavailable.");profile=nextProfile;
    current=requestedSchoolId&&requestedSchoolId!==picker.scope.current?.schoolId?null:resolveClass(profile.classes||[]);
    const nextDraftContext=JSON.stringify([auth.currentUser?.uid,picker.scope.current?.schoolId,current?.offeringId]);
    if(nextDraftContext!==draftContext){clearDiscussion();draftContext=nextDraftContext;}
    if(!current){renderHeader();renderSummary([],new Map(),new Map(),[]);renderUpcoming([],new Map(),new Map());renderStream([],[],new Map(),new Map());setStatus("The requested class is not available in this school. Return to All subjects to choose an active class.",true);return;}
    const url=new URL(location.href);
    for(const [key,value] of new URLSearchParams(subjectQuery()))url.searchParams.set(key,value);
    if(url.href!==location.href){history.replaceState(history.state,"",url.pathname+url.search+url.hash);document.dispatchEvent(new Event("adminerva:navigation-context-changed"));}
    renderHeader();
    const [assignmentResult,gradeResult,streamResult]=await Promise.all([
      scoped(assessmentApi,"list_student",{includeChoiceQuestions:false}).catch(error=>({assignments:[],error:error?.message||"Classwork unavailable"})),
      scoped(gradeApi,"my_published").catch(error=>({grades:[],error:error?.message||"Grades unavailable"})),
      scoped(streamApi,"list",{offeringId:current.offeringId,pageVersion:1}).catch(error=>({posts:[],error:error?.message||"Announcements unavailable"}))
    ]);
    if(turn!==epoch||auth.currentUser?.uid!==lease.uid)return;
    picker.scope.assertLease(lease);
    const tasks=(Array.isArray(assignmentResult.assignments)?assignmentResult.assignments:[]).filter(task=>task.offeringId===current.offeringId);
    const grades=new Map((Array.isArray(gradeResult.grades)?gradeResult.grades:[]).filter(grade=>tasks.some(task=>task.taskId===grade.taskId)).map(grade=>[grade.taskId,grade]));
    const cursor=streamResult.error?null:classroomPageCursor(streamResult,current.offeringId);
    const posts=Array.isArray(streamResult.posts)?streamResult.posts:[];
    renderClassContext(streamResult);
    const teacherNames=(streamResult.teachers||[]).map(item=>item.name).filter(Boolean);
    el("subjectClassroomMeta").textContent=[courseLabel(current),teacherNames.length?"Teacher: "+teacherNames.join(", "):""].filter(Boolean).join(" · ")||"Active school classroom";
    const availability={assignments:!assignmentResult.error&&Array.isArray(assignmentResult.assignments),grades:!gradeResult.error&&Array.isArray(gradeResult.grades),posts:!streamResult.error&&Array.isArray(streamResult.posts)};
    if(tasks.length){const pending={...availability,statusLoading:true};renderSummary(tasks,new Map(),grades,posts,pending);renderUpcoming(tasks,new Map(),grades,pending);renderStream(posts,tasks,new Map(),grades,pending,cursor);setStatus("Classroom loaded. Checking your submission and revision status…");}
    const statuses=await loadStatuses(tasks,grades);if(turn!==epoch||auth.currentUser?.uid!==lease.uid)return;
    picker.scope.assertLease(lease);
    renderSummary(tasks,statuses,grades,posts,availability);renderUpcoming(tasks,statuses,grades,availability);renderStream(posts,tasks,statuses,grades,availability,cursor);
    const missing=[!availability.assignments?"classwork":"",!availability.grades?"grades":"",!availability.posts?"announcements":"",tasks.some(task=>stateFor(task,statuses.get(task.taskId),grades.get(task.taskId)).unknown)?"some submission statuses":""].filter(Boolean);
    setStatus(missing.length?"Partially loaded. Unavailable: "+missing.join(", ")+". Refresh to retry.":tasks.length||posts.length||grades.size?"Classroom is up to date.":"This classroom has no activity yet.",Boolean(missing.length));
  }catch(error){
    if(turn===epoch){finishStreamLoading();finishStreamLoading=()=>{};discussion=null;
      if(auth.currentUser?.uid!==lease.uid||picker.scope.current?.schoolId!==lease.schoolId){clearDiscussion();profile=null;current=null;streamData=null;renderHeader();renderSummary([],new Map(),new Map(),[]);renderUpcoming([],new Map(),new Map());renderStream([],[],new Map(),new Map());}
      else if(!current){el("subjectStream").replaceChildren(make("p","text-sm text-slate-600 p-3","Classroom activity could not be loaded."));}
      el("subjectParticipationNote").textContent="Discussion settings unavailable. Refresh to retry.";setStatus(error?.message||"Your classroom could not be loaded.",true);}
  }finally{if(turn===epoch){finishStreamLoading();finishStreamLoading=()=>{};busy=false;el("subjectRefresh").disabled=false;discussionControls();}}
}
el("subjectPostForm").addEventListener("submit",event=>{event.preventDefault();void publishDiscussion("create",el("subjectPostBody").value);});
el("subjectSwitchButton").addEventListener("click",()=>{
  const dialog=el("subjectSwitchDialog");
  if(busy||discussionBusy||el("subjectOfferingWrap").hidden||dialog.open)return;
  dialog.showModal();
  (el("subjectSwitchChoices").querySelector('[aria-current="true"]')||el("subjectSwitchChoices").querySelector("button"))?.focus();
});
el("subjectSwitchClose").addEventListener("click",closeSubjectSwitch);
el("subjectSwitchSearch").addEventListener("input",filterSubjectChoices);
el("subjectRefresh").addEventListener("click",()=>void (legacyMode?refreshLegacy():refresh()));

picker=createTenantSchoolPicker({
  host:el("subjectSchoolSwitcher"),status:null,
  onBeforeChange:async()=>{
    if(busy||discussionBusy)throw new Error("Finish loading or publishing before switching schools.");
    clearDiscussion();
    ++epoch;profile=null;current=null;streamData=null;legacyMode=false;legacyAllowed=false;
    el("subjectStreamSearch").value="";el("subjectStreamFilter").value="all";
    renderHeader();renderSummary([],new Map(),new Map(),[]);
    renderUpcoming([],new Map(),new Map());renderStream([],[],new Map(),new Map());
    setStatus("Switching verified school…");
  },
  onReady:scope=>{
    const context=scope.current;
    // Flat programming records belong to the historical compatibility
    // tenant, not to any arbitrary school's canonical classroom.
    legacyAllowed=Boolean(forceLegacy&&!requestedOfferingId&&!requestedSchoolId&&context?.schoolId==="mcs-manila"&&
      context.compatibilityMode==="legacy_allowed"&&context.legacyStudentCompatibilityAllowed!==false&&
      context.platformOverride!==true&&context.roles?.includes("student"));
    if(legacyAllowed)void refreshLegacy();else if(context?.roles?.includes("student")&&context.platformOverride!==true)void refresh();else setStatus("Verified student enrollment is required.",true);
  }
});
renderHeader();
await auth.authStateReady();
let subjectUid=auth.currentUser?.uid;
auth.onAuthStateChanged(user=>{
  if(subjectUid&&subjectUid!==user?.uid){++epoch;busy=false;discussionBusy=false;clearDiscussion();profile=null;current=null;streamData=null;legacyMode=false;legacyAllowed=false;el("subjectStreamSearch").value="";el("subjectStreamFilter").value="all";renderHeader();renderSummary([],new Map(),new Map(),[]);renderUpcoming([],new Map(),new Map());renderStream([],[],new Map(),new Map());el("subjectRefresh").disabled=false;setStatus("Account changed. Reopen Classroom after signing in.",true);}
  subjectUid=user?.uid;
});
try{
  const state=await picker.load();
  if(!auth.currentUser)setStatus("Sign in with your student account to open this classroom.",true);
  else if(state?.state==="no_school"){
    const nav=el("adminerva-nav");
    legacyAllowed=!requestedSchoolId&&!requestedOfferingId&&state.legacyCompatibilityAllowed!==false&&
      nav?.dataset.v4OnlyStudent!=="true"&&nav?.dataset.schoolStudent!=="true"&&
      (forceLegacy||(!requestedSubjectId&&!requestedSubjectName)||requestedSubjectId==="computer-programming");
    if(legacyAllowed)await refreshLegacy();
    else setStatus("No verified school enrollment for this classroom. Ask your school administrator to check access.",true);
  }else if(state?.state==="choose_school")setStatus("Choose your active school to load this classroom.");
}catch(error){
  legacyAllowed=false;legacyMode=false;
  setStatus(error?.message||"Verified school classroom access is unavailable.",true);
}
