import {app,auth} from "../core/firebase-core.js?v=1.3.0";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
import {createTenantSchoolPicker} from "../core/tenant-school-picker.mjs?v=4.0.1";

import {createClassTvOversight} from "./class-tv-oversight.mjs?v=20261211-1";
import {createDisplayChannelManager} from "../class-tv/display-channel-manager.mjs?v=20261212-1";

const get=id=>document.getElementById(id);
function bindHomeQueuePanels(context=null){
  for(const id of ["adminSourceFailures","adminNextAction","admin-action-queues"]){
    const panel=get(id);if(!panel)continue;
    if(context?.uid&&context?.schoolId&&!context.platformOverride){
      panel.dataset.homeActionSourceUid=context.uid;
      panel.dataset.homeActionSourceSchool=context.schoolId;
      panel.dataset.homeActionSourceRole="schooladmin";
    }else{
      delete panel.dataset.homeActionSourceUid;
      delete panel.dataset.homeActionSourceSchool;
      delete panel.dataset.homeActionSourceRole;
    }
  }
  document.dispatchEvent(new Event("adminerva:action-source-changed"));
}
const functions=getFunctions(app,"asia-southeast1");
const peopleApi=httpsCallable(functions,"peopleDirectory");
const profileApi=httpsCallable(functions,"schoolProfile");
const academicsApi=httpsCallable(functions,"schoolAcademics");
const schedulesApi=httpsCallable(functions,"schoolSchedules");
const classRecordApi=httpsCallable(functions,"schoolClassRecordAdmin");
const gradingPolicyApi=httpsCallable(functions,"schoolClassRecord");
const supportApi=httpsCallable(functions,"schoolSupport");
const classTvApi=httpsCallable(functions,"schoolClassTv");
const status=get("adminOverviewStatus"),attentionList=get("adminAttentionList"),recordList=get("adminClassRecordList");
const refresh=get("adminRefresh"),attentionFilter=get("adminAttentionFilter"),recordFilter=get("adminRecordFilter"),recordSearch=get("adminRecordSearch");
let picker=null,loadGeneration=0,model={},attentionLimit=10,recordLimit=20,enrollmentHref="people-access.html#classes",sourceErrors=new Map(),loading=false;
const priorities={integrity:0,attention:1,review:2};
const tabs=new Set(["overview","people","invites","classes","access","import"]);
function escapeHTML(value){return String(value??"").replace(/[&<>"']/g,ch=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#039;"}[ch]));}
function count(value){return Number.isFinite(value)&&value>=0?value.toLocaleString():"—";}
function set(id,value){get(id).textContent=value;}
function gradingCoverage(){
  if(!Array.isArray(model.academics?.offerings)||!Array.isArray(model.grading?.schemes))return null;
  const offerings=model.academics.offerings,
    schemes=Array.isArray(model.grading?.schemes)?model.grading.schemes:[],
    periodTypes=new Map((model.academics?.periodRecords||[]).map(row=>[row.termId,row.periodType||"term"])),
    uncovered=[],ambiguous=[],covered=[];
  const specificity=scope=>Number(Boolean(scope?.programId))+Number(Boolean(scope?.subjectId))+
    Number(Boolean(scope?.sectionId))+Number(Boolean(scope?.periodTypes?.length));
  const matches=(scheme,offering)=>{
    const scope=scheme.applicability||{},periodType=String(periodTypes.get(offering.termId)||"term").toLowerCase();
    if(scope.programId&&scope.programId!==offering.programId)return false;
    if(scope.subjectId&&scope.subjectId!==offering.subjectId)return false;
    if(scope.sectionId&&scope.sectionId!==offering.sectionId)return false;
    if(scope.periodTypes?.length&&!scope.periodTypes.map(value=>String(value).toLowerCase()).includes(periodType))return false;
    return true;
  };
  for(const offering of offerings){
    const candidates=schemes.filter(scheme=>matches(scheme,offering));
    if(!candidates.length){uncovered.push(offering);continue;}
    const top=Math.max(...candidates.map(scheme=>specificity(scheme.applicability||{}))),
      winners=candidates.filter(scheme=>specificity(scheme.applicability||{})===top);
    if(winners.length>1)ambiguous.push({offering,schemes:winners});
    else covered.push(offering);
  }
  return {total:offerings.length,covered,uncovered,ambiguous};
}
function renderGradingWorkflow(){
  const node=get("adminWorkflowGrading");if(!node)return;
  if(model.grading===null){node.textContent="Unavailable";node.className="rounded-full px-2 py-1 text-[11px] font-bold bg-amber-100 text-amber-900";return;}
  const schemes=Array.isArray(model.grading?.schemes)?model.grading.schemes:null;
  if(!schemes){node.textContent="Checking…";node.className="rounded-full px-2 py-1 text-[11px] font-bold bg-slate-200 text-slate-700";return;}
  if(!schemes.length){node.textContent="Not configured";node.className="rounded-full px-2 py-1 text-[11px] font-bold bg-slate-200 text-slate-700";return;}
  const coverage=gradingCoverage();
  if(!coverage){node.textContent=model.academics===null?"Policies loaded · coverage unavailable":"Policies loaded · checking classes";node.className="rounded-full px-2 py-1 text-[11px] font-bold bg-amber-100 text-amber-900";return;}
  if(coverage.ambiguous.length){
    node.textContent=coverage.ambiguous.length+" policy conflict"+(coverage.ambiguous.length===1?"":"s");
    node.className="rounded-full px-2 py-1 text-[11px] font-bold bg-rose-100 text-rose-800";return;
  }
  if(coverage.total&&coverage.uncovered.length){
    node.textContent=coverage.covered.length+"/"+coverage.total+" classes covered";
    node.className="rounded-full px-2 py-1 text-[11px] font-bold bg-amber-100 text-amber-900";return;
  }
  node.textContent=coverage.total?coverage.total+"/"+coverage.total+" classes covered":schemes.length+" active polic"+(schemes.length===1?"y":"ies");
  node.className="rounded-full px-2 py-1 text-[11px] font-bold bg-emerald-100 text-emerald-800";
}
function setWorkflow(id,value,noun){
  const node=get(id);if(!node)return;
  const numeric=value,known=Number.isFinite(numeric)&&numeric>=0;
  node.textContent=!known?"Unavailable":numeric>0?numeric.toLocaleString()+" "+noun+(numeric===1?"":"s"):"Not started";
  node.className="rounded-full px-2 py-1 text-[11px] font-bold "+(!known?"bg-amber-100 text-amber-900":numeric>0?"bg-emerald-100 text-emerald-800":"bg-slate-200 text-slate-700");
}
function applyEnrollmentRoute(scope){
  const standard=scope.current?.enrollmentMode==="canonical";
  const href=standard?"school-enrollment.html":"people-access.html#classes";
  enrollmentHref=href;
  const workflow=get("adminWorkflowEnrollmentLink"),shortcut=get("adminEnrollmentShortcut");
  if(workflow){workflow.href=href;workflow.textContent=standard?"Open Enrollment & Registration →":"Manage enrollment relationships →";}
  if(shortcut)shortcut.href=href;
  if(get("adminEnrollmentShortcutAction"))get("adminEnrollmentShortcutAction").textContent=standard?"Open Enrollment & Registration →":"Manage enrollment relationships →";
  if(get("adminWorkflowEnrollmentTitle"))get("adminWorkflowEnrollmentTitle").textContent=standard?"Enrollment & Registration":"Student enrollment";
  if(get("adminWorkflowEnrollmentHelp"))get("adminWorkflowEnrollmentHelp").textContent=standard
    ?"Register students, confirm official placement and create subject enrollments together."
    :"Manage reviewed student-to-offering relationships for this school's current enrollment model.";
}
function renderRecommendation({final=false}={}){
  const title=get("adminNextActionTitle"),detail=get("adminNextActionDetail"),link=get("adminNextActionLink"),panel=get("adminNextAction");
  if(!title||!detail||!link||!panel)return;
  const sources=[model.profile,model.academics,model.overview,model.reconciliation,model.classes,model.schedules,model.grading,model.records,model.support],
    settled=sources.every(value=>value!==undefined),complete=sources.every(value=>value!==undefined&&value!==null);
  if(!final&&!settled){
    title.textContent="Checking school operations…";
    detail.textContent="Adminerva is checking school profile, academic setup, directory, staffing, Class Record and support signals.";
    link.hidden=true;panel.className="av-panel p-4 sm:p-5 border-l-4 border-l-blue-600";return;
  }
  let action=null;
  const critical=Number(model.support?.counts?.critical)||0;
  const open=Number(model.support?.counts?.open)||0;
  const loadedIssues=issues();
  const integrity=loadedIssues.find(item=>item.severity==="integrity");
  const attention=loadedIssues.find(item=>item.severity==="attention");
  const classRows=Array.isArray(model.classes?.offerings)?model.classes.offerings:[],
    totalClasses=classRows.length,
    unstaffed=classRows.filter(row=>!(row.teacherUids||[]).length).length,
    scheduledIds=new Set((model.schedules?.schedules||[]).filter(row=>(row.meetings||[]).length).map(row=>row.offeringId)),
    unscheduled=classRows.filter(row=>!scheduledIds.has(row.offeringId)).length,
    legacyRosterClasses=classRows.filter(row=>row.rosterMode==="legacy").length,
    primaryReviewClasses=classRows.filter(row=>row.primaryNeedsReview).length;
  const enrollments=Number(model.overview?.counts?.enrollments);
  const people=Number(model.overview?.counts?.people);
  const gradeCoverage=gradingCoverage();
  const profileSaved=Number(model.profile?.profile?.revision)>0;
  const academicOfferings=Array.isArray(model.academics?.offerings)?model.academics.offerings.length:null;
  if(critical>0)action={
    title:critical+" critical support report"+(critical===1?"":"s")+" need review",
    detail:"Critical support reports take priority over routine administration because they may be blocking normal school use.",
    href:"issues.html",label:"Open support queue",tone:"rose"
  };
  else if(model.profile!==null&&model.profile!==undefined&&!profileSaved)action={
    title:"Complete the school profile first",
    detail:"Save the official institution profile before configuring the academic and operational workspaces. This establishes the school identity, timezone and contact context used across Adminerva.",
    href:"school-profile.html",label:"Complete school profile",tone:"blue"
  };
  else if(model.academics!==null&&model.academics!==undefined&&academicOfferings===0)action={
    title:"Complete Academic Configuration",
    detail:"No active class offering is configured yet. Create the academic year, division/program, period, subjects, sections and at least one class offering before staffing or enrollment.",
    href:"school-academic-configuration.html",label:"Configure academics",tone:"blue"
  };
  else if(integrity)action={
    title:"Resolve an integrity issue first",
    detail:(integrity.label?integrity.label+" · ":"")+(integrity.detail||"A school relationship is inconsistent and may block access."),
    href:issueHref(integrity),label:"Review integrity issue",tone:"rose"
  };
  else if(attention)action={
    title:"Review the next school relationship issue",
    detail:(attention.label?attention.label+" · ":"")+(attention.detail||"A school relationship needs administrator attention."),
    href:issueHref(attention),label:"Review issue",tone:"amber"
  };
  else if(totalClasses>0&&unstaffed>0)action={
    title:unstaffed+" active class"+(unstaffed===1?" is":"es are")+" unstaffed",
    detail:"Assign an active school teacher to every class before Classroom, assessment review and Class Record workflows depend on it.",
    href:"school-classes.html",label:"Staff active classes",tone:"amber"
  };
  else if(Array.isArray(model.schedules?.schedules)&&totalClasses>0&&unscheduled>0)action={
    title:unscheduled+" active class"+(unscheduled===1?" has":"es have")+" no official schedule",
    detail:"Add the institutional meeting time and room so teachers and students share the same class timetable and conflict checks remain authoritative.",
    href:"school-classes.html?view=schedule",label:"Complete class schedules",tone:"amber"
  };
  else if(primaryReviewClasses>0)action={
    title:primaryReviewClasses+" staffed class"+(primaryReviewClasses===1?" needs":"es need")+" a Primary Teacher review",
    detail:"These classes have multiple active teachers or stale lead metadata without a valid explicit Primary Teacher. Set the class lead without changing existing assessment-review ownership.",
    href:"school-classes.html",label:"Review teaching teams",tone:"amber"
  };
  else if(legacyRosterClasses>0)action={
    title:legacyRosterClasses+" active class"+(legacyRosterClasses===1?" needs":"es need")+" roster-source review",
    detail:"These classes predate the explicit roster-source model. Adopt official section placement for normal classes, or mark true electives/irregular classes as selective.",
    href:"school-classes.html",label:"Review roster sources",tone:"amber"
  };
  else if(Number.isFinite(enrollments)&&enrollments===0&&Number.isFinite(people)&&people>0)action={
    title:"Complete student enrollment",
    detail:"People records exist but no enrollment relationships are loaded. Use the enrollment workflow available to this school.",
    href:enrollmentHref,label:"Open enrollment",tone:"blue"
  };
  else if(model.grading!==null&&model.grading!==undefined&&!(model.grading.schemes||[]).length)action={
    title:"Configure a grading policy",
    detail:"No active school grading policy is available yet. Define the category weights, transmutation rule and applicability before teachers finalize Class Records.",
    href:"school-grading-schemes.html",label:"Configure grading policy",tone:"blue"
  };
  else if(gradeCoverage?.ambiguous.length)action={
    title:gradeCoverage.ambiguous.length+" class"+(gradeCoverage.ambiguous.length===1?" has":"es have")+" overlapping grading policies",
    detail:"Multiple equally specific active policies match these classes. Class Record will block policy resolution until School Administration removes the overlap.",
    href:"school-grading-schemes.html",label:"Resolve grading-policy overlap",tone:"amber"
  };
  else if(gradeCoverage?.uncovered.length)action={
    title:gradeCoverage.uncovered.length+" class"+(gradeCoverage.uncovered.length===1?" has":"es have")+" no matching grading policy",
    detail:"At least one active class is outside the applicability of every active grading policy. Add or broaden a policy before teachers finalize those Class Records.",
    href:"school-grading-schemes.html",label:"Complete grading coverage",tone:"amber"
  };
  else if(open>0)action={
    title:open+" open support report"+(open===1?"":"s")+" remain",
    detail:"No higher-priority integrity blocker is loaded. Review the remaining school support queue.",
    href:"issues.html",label:"Review reports",tone:"blue"
  };
  else if(!complete||model.reconciliation?.truncated)action={
    title:"School operations checks are incomplete",
    detail:"Available sources did not confirm a higher-priority issue. Review the unavailable or limited checks before treating the school as healthy.",
    href:"#adminSourceFailures",label:"Review check coverage",tone:"amber"
  };
  else action={
    title:"No blocking administrator issue found",
    detail:complete?"The completed dashboard checks did not find a blocking directory, class staffing, official schedule, Class Record or support issue. Continue routine academic-policy and operations review.":"Available checks did not confirm a blocker; some sources are unavailable, so refresh before treating this as a full health result.",
    href:"school-grading-schemes.html",label:"Review grading policies",tone:complete?"emerald":"amber"
  };
  title.textContent=action.title;detail.textContent=action.detail;link.href=action.href;link.textContent=action.label+" →";link.hidden=false;
  const border=action.tone==="rose"?"border-l-rose-600":action.tone==="amber"?"border-l-amber-500":action.tone==="emerald"?"border-l-emerald-600":"border-l-blue-600";
  panel.className="av-panel p-4 sm:p-5 border-l-4 "+border;
}
function message(host,value){host.replaceChildren();const p=document.createElement("p");p.className="p-5 text-sm text-slate-600";p.textContent=value;host.append(p);}
function platformModePayload(){
  try{return sessionStorage.getItem("Adminerva_platform_school_mode")==="assist"?{platformMode:"assist"}:{};}catch{return {};}
}
function perform(api,action,lease){
  return api({schoolId:lease.schoolId,action,...platformModePayload(),...(action==="overview"&&api===peopleApi?{includeRecentActivity:true}:{})}).then(response=>{picker.scope.assertLease(lease);const data=response.data;if(data?.schoolId&&data.schoolId!==lease.schoolId)throw Object.assign(new Error("School context mismatch"),{code:"failed-precondition"});return data;});
}
function renderClassWorkflow(){
  const node=get("adminWorkflowTeaching");if(!node)return;
  if(model.classes===null||model.schedules===null){
    node.textContent="Unavailable";node.className="rounded-full bg-amber-100 px-2 py-1 text-[11px] font-bold text-amber-900";return;
  }
  if(model.classes===undefined||model.schedules===undefined){
    node.textContent="Checking…";node.className="rounded-full bg-slate-200 px-2 py-1 text-[11px] font-bold text-slate-700";return;
  }
  const rows=model.classes.offerings||[],total=rows.length;
  if(!total){
    set("adminAssignmentCount","0/0");
    node.textContent="Not started";node.className="rounded-full bg-slate-200 px-2 py-1 text-[11px] font-bold text-slate-700";return;
  }
  const staffed=rows.filter(row=>(row.teacherUids||[]).length).length,
    scheduledIds=new Set((model.schedules.schedules||[]).filter(row=>(row.meetings||[]).length).map(row=>row.offeringId)),
    scheduled=rows.filter(row=>scheduledIds.has(row.offeringId)).length,
    complete=staffed===total&&scheduled===total;
  node.textContent=staffed+"/"+total+" staffed · "+scheduled+"/"+total+" scheduled";
  node.className="rounded-full px-2 py-1 text-[11px] font-bold "+(complete?"bg-emerald-100 text-emerald-800":"bg-amber-100 text-amber-900");
  set("adminAssignmentCount",staffed+"/"+total);
}
function activityLabel(action){
  return String(action||"directory change").replace(/^student_/,"student ").replace(/^teacher_/,"teacher ").replaceAll("_"," ");
}
function renderActivity(){
  const host=get("adminActivityList"),items=model.overview?.recentActivity;
  if(!host)return;
  if(!Array.isArray(items)){
    message(host,"Recent administrative activity is unavailable. Refresh to retry.");return;
  }
  if(!items.length){
    message(host,"No directory administration activity has been recorded yet.");return;
  }
  host.innerHTML=items.map(item=>{
    const when=item.createdAt?new Date(item.createdAt).toLocaleString():"Time unavailable";
    const context=[item.reason,item.personId?"person "+item.personId:"",item.offeringId?"class "+item.offeringId:""].filter(Boolean).join(" · ");
    return '<article class="p-4"><div class="flex flex-wrap items-center justify-between gap-2"><strong class="text-sm capitalize">'+escapeHTML(activityLabel(item.action))+'</strong><span class="text-xs text-slate-500">'+escapeHTML(when)+'</span></div><p class="text-xs text-slate-600 mt-1">'+escapeHTML((item.actorUid?"Actor "+item.actorUid+(context?" · ":""):"")+context)+'</p></article>';
  }).join("");
}
function issueHref(item){
  if(item.source==="class")return "school-classes.html?"+new URLSearchParams({
    ...(item.targetTab==="schedule"?{view:"schedule"}:{}),...(item.offeringId?{offeringId:item.offeringId}:{})
  }).toString();
  if(item.source==="record")return item.targetTab==="classes"?"school-classes.html":"school-class-records.html";
  const identityIssue=Boolean(item.personId)&&["access","invites","people"].includes(item.targetTab);
  if(identityIssue)return "people-access.html?personId="+encodeURIComponent(item.personId)+"#people";
  if(item.type==="student_no_enrollment"&&picker?.scope.current?.enrollmentMode==="canonical")return "school-enrollment.html"+(item.personId?"?personId="+encodeURIComponent(item.personId):"");
  if(item.type==="student_registration_without_classes"&&picker?.scope.current?.enrollmentMode==="canonical")return "school-classes.html";
  return "people-access.html#"+(tabs.has(item.targetTab)?item.targetTab:"overview");
}
function recordState(record){
  if(!record.finalization)return {key:"not-finalized",label:"Not finalized",tone:"text-slate-600"};
  if(record.finalization.layoutChangedSinceFinalization)return {key:"review",label:"Needs review",tone:"text-amber-700"};
  if(record.finalization.releasedRevision&&record.finalization.releasedRevision===record.finalization.revision)return {key:"released",label:"Released",tone:"text-emerald-700"};
  return {key:"finalized",label:"Finalized",tone:"text-blue-700"};
}
function issues(){
  const items=(model.reconciliation?.issues||[]).slice();
  const classRows=model.classes?.offerings||[],scheduleIds=new Set((model.schedules?.schedules||[])
    .filter(row=>(row.meetings||[]).length).map(row=>row.offeringId));
  for(const row of classRows){
    const label=[row.subjectName,row.sectionName,row.termName].filter(Boolean).join(" · ");
    if(!(row.teacherUids||[]).length)items.push({source:"class",severity:"integrity",label,detail:"Active class has no assigned subject teacher.",offeringId:row.offeringId,targetTab:"classes"});
    if(Array.isArray(model.schedules?.schedules)&&!scheduleIds.has(row.offeringId))items.push({source:"class",severity:"attention",label,detail:"Active class has no official meeting schedule.",offeringId:row.offeringId,targetTab:"schedule"});
    if(row.primaryNeedsReview)items.push({source:"class",severity:"review",label,detail:"Teaching team needs an explicit valid Primary Teacher. Co-teacher access and existing assessment review ownership remain separate.",offeringId:row.offeringId,targetTab:"classes"});
    if(row.rosterMode==="legacy")items.push({source:"class",severity:"review",label,detail:"Class roster source is still legacy/unclassified. Adopt official section placement or mark it selective.",offeringId:row.offeringId,targetTab:"classes"});
  }
  for(const record of model.records||[]){
    if(!record.teacherNames?.length)items.push({source:"record",severity:"integrity",label:record.subjectName+" · "+record.sectionName,detail:"No active teacher is assigned to this Class Record.",targetTab:"classes"});
    if(record.finalization?.layoutChangedSinceFinalization)items.push({source:"record",severity:"attention",label:record.subjectName+" · "+record.sectionName,detail:"The Class Record changed after finalization and needs a new review.",targetTab:"records"});
  }
  return items.sort((a,b)=>(priorities[a.severity]??9)-(priorities[b.severity]??9)||String(a.label).localeCompare(String(b.label)));
}
function renderAttention(){
  const all=issues(),kind=attentionFilter.value,items=all.filter(item=>!kind||item.severity===kind),shown=items.slice(0,attentionLimit);
  const incomplete=!model.reconciliation||!model.records||!model.classes||!model.schedules||model.reconciliation?.truncated===true;
  set("adminAttentionCoverage",[
    model.reconciliation?.truncated?"Directory returned its first 150 issues; open People & Access for details.":"",
    incomplete?"Some checks are unavailable; this list is incomplete.":"",
    all.length?("Showing "+shown.length+" of "+items.length+" loaded items."):""
  ].filter(Boolean).join(" "));
  get("adminAttentionMore").hidden=items.length<=attentionLimit;
  if(!shown.length){message(attentionList,incomplete?"No matching issues could be confirmed. Refresh to retry unavailable checks.":all.length?"No issues match this filter.":"No issues found by the completed checks.");return;}
  attentionList.innerHTML=shown.map(item=>{
    const tone=item.severity==="integrity"?"text-rose-700 bg-rose-50":item.severity==="attention"?"text-amber-800 bg-amber-50":"text-slate-700 bg-slate-50";
    return '<div class="p-4 flex flex-wrap items-start justify-between gap-3"><div class="min-w-0 flex-1"><div class="flex flex-wrap items-center gap-2"><span class="rounded px-2 py-0.5 text-[10px] font-extrabold uppercase '+tone+'">'+escapeHTML(item.severity||"review")+'</span><strong class="text-sm break-words">'+escapeHTML(item.label||"School record")+'</strong></div><p class="text-xs text-slate-600 mt-1">'+escapeHTML(item.detail||"")+'</p></div><a class="shrink-0 text-sm font-bold text-blue-700" href="'+issueHref(item)+'">Review →</a></div>';
  }).join("");
}
function renderRecords(){
  const records=model.records,kind=recordFilter.value,query=recordSearch.value.trim().toLocaleLowerCase();
  if(!records){message(recordList,"Class Record status is unavailable. Refresh to retry.");set("adminRecordCoverage","");get("adminRecordMore").hidden=true;return;}
  const matching=records.filter(record=>(!kind||recordState(record).key===kind)&&(!query||[record.subjectName,record.sectionName,...(record.teacherNames||[])].some(value=>String(value||"").toLocaleLowerCase().includes(query))));
  const shown=matching.slice(0,recordLimit);
  set("adminRecordCoverage","Showing "+shown.length+" of "+matching.length+" matching · "+records.length+" loaded");
  get("adminRecordMore").hidden=shown.length>=matching.length;
  if(!shown.length){message(recordList,records.length?"No Class Records match the filters.":"No Class Records have been created yet.");return;}
  const rows=shown.map(record=>{const state=recordState(record),auditHref="school-class-records.html?offeringId="+encodeURIComponent(record.offeringId||"")+"&audit=1";return '<tr class="border-b border-slate-100"><td class="px-4 py-3 text-sm font-semibold">'+escapeHTML(record.subjectName)+'</td><td class="px-4 py-3 text-sm">'+escapeHTML(record.sectionName)+'</td><td class="px-4 py-3 text-sm">'+escapeHTML((record.teacherNames||[]).join(", ")||"Unassigned")+'</td><td class="px-4 py-3 text-sm text-center">'+count(record.activeColumnCount)+'</td><td class="px-4 py-3 text-sm font-bold '+state.tone+'">'+state.label+'</td><td class="px-4 py-3 text-sm"><a class="font-bold text-blue-700 whitespace-nowrap" href="'+auditHref+'">Audit →</a></td></tr>';}).join("");
  recordList.innerHTML='<table class="min-w-full"><thead class="bg-slate-50 text-xs uppercase text-slate-500"><tr><th scope="col" class="px-4 py-2 text-left">Subject</th><th scope="col" class="px-4 py-2 text-left">Section</th><th scope="col" class="px-4 py-2 text-left">Teacher</th><th scope="col" class="px-4 py-2 text-center">Activities</th><th scope="col" class="px-4 py-2 text-left">State</th><th scope="col" class="px-4 py-2 text-left">Action</th></tr></thead><tbody>'+rows+'</tbody></table>';
}
function reset(){
  model={};sourceErrors.clear();attentionLimit=10;recordLimit=20;
  get("adminSourceFailures").hidden=true;get("adminSourceFailureList").replaceChildren();get("adminRetryUnavailable").hidden=true;
  for(const id of ["adminPeopleCount","adminAttentionCount","adminClassRecordCount","adminReportCount","adminSupportOpen","adminSupportCritical","adminSupportWaiting","adminEnrollmentCount","adminAssignmentCount","adminInvitationCount"])set(id,"—");
  set("adminIntegrityMeta","Not checked");set("adminClassRecordMeta","Not checked");set("adminReportMeta","Not checked");
  for(const id of ["adminWorkflowProfile","adminWorkflowAcademics","adminWorkflowPeople","adminWorkflowTeaching","adminWorkflowEnrollment","adminWorkflowGrading","adminWorkflowRecords"]){const node=get(id);if(node){node.textContent="Checking…";node.className="rounded-full bg-slate-200 px-2 py-1 text-[11px] font-bold text-slate-700";}}
  set("adminAttentionCoverage","");set("adminRecordCoverage","");get("adminAttentionMore").hidden=true;get("adminRecordMore").hidden=true;
  message(attentionList,"Waiting for verified school checks…");message(recordList,"Waiting for verified school records…");message(get("adminActivityList"),"Waiting for verified school activity…");renderRecommendation();
}
function renderSource(name,data){
  if(name==="profile"){
    model.profile=data;
    const node=get("adminWorkflowProfile"),saved=Number(data?.profile?.revision)>0;
    if(node){node.textContent=data===null?"Unavailable":saved?"Saved":"Not configured";node.className="rounded-full px-2 py-1 text-[11px] font-bold "+(data===null?"bg-amber-100 text-amber-900":saved?"bg-emerald-100 text-emerald-800":"bg-slate-200 text-slate-700");}
  }else if(name==="academics"){
    model.academics=data;
    const node=get("adminWorkflowAcademics"),total=Array.isArray(data?.offerings)?data.offerings.length:null;
    if(node){node.textContent=data===null?"Unavailable":total?"Configured · "+total+" class"+(total===1?"":"es"):"Not configured";node.className="rounded-full px-2 py-1 text-[11px] font-bold "+(data===null?"bg-amber-100 text-amber-900":total?"bg-emerald-100 text-emerald-800":"bg-slate-200 text-slate-700");}
    renderGradingWorkflow();
  }else if(name==="directory"){
    model.overview=data;
    for(const [id,key] of [["adminPeopleCount","people"],["adminEnrollmentCount","enrollments"],["adminInvitationCount","invitations"]])set(id,count(data?.counts?.[key]));
    renderActivity();
    setWorkflow("adminWorkflowPeople",data?.counts?.people,"record");setWorkflow("adminWorkflowEnrollment",data?.counts?.enrollments,"enrollment");
  }else if(name==="classes"){
    model.classes=data;
    renderClassWorkflow();
    if(data){
      const total=(data.offerings||[]).length,staffed=(data.offerings||[]).filter(row=>(row.teacherUids||[]).length).length;
      set("adminAssignmentCount",staffed+"/"+total);
    }else set("adminAssignmentCount","—");
    renderAttention();
  }else if(name==="schedules"){
    model.schedules=data;
    renderClassWorkflow();renderAttention();
  }else if(name==="relationships"){
    model.reconciliation=data;
    set("adminAttentionCount",count(data?.counts?.total));
    set("adminIntegrityMeta",data?count(data.counts?.integrity)+" integrity · "+count(data.counts?.attention)+" attention · "+count(data.counts?.review)+" review":"Relationship checks unavailable");
    renderAttention();
  }else if(name==="grading"){
    model.grading=data;renderGradingWorkflow();
  }else if(name==="records"){
    model.records=Array.isArray(data?.records)?data.records:null;
    set("adminClassRecordCount",model.records?count(model.records.length):"—");
    const finalized=model.records?.filter(row=>row.finalization&&!row.finalization.layoutChangedSinceFinalization).length;
    const released=model.records?.filter(row=>recordState(row).key==="released").length;
    set("adminClassRecordMeta",model.records?count(finalized)+" finalized · "+count(released)+" released":"Class Record source unavailable");
    setWorkflow("adminWorkflowRecords",model.records?.length,"record");
    renderRecords();renderAttention();
  }else if(name==="support"){
    model.support=data;
    for(const [id,key] of [["adminReportCount","open"],["adminSupportOpen","open"],["adminSupportCritical","critical"],["adminSupportWaiting","waiting"]])set(id,count(data?.counts?.[key]));
    set("adminReportMeta",data?count(data.counts?.critical)+" critical":"Support source unavailable");
  }
  renderRecommendation();
}
const sources=[
  ["profile","School profile",profileApi,"get","school-profile.html",data=>data&&typeof data==="object"&&Object.hasOwn(data,"profile")],
  ["academics","Academic configuration",academicsApi,"planning_options","school-academic-configuration.html",data=>Array.isArray(data?.offerings)],
  ["directory","Directory totals",peopleApi,"overview","people-access.html#people",data=>["people","enrollments","staff_assignments","invitations"].every(key=>Number.isFinite(data?.counts?.[key]))],
  ["relationships","Relationship checks",peopleApi,"reconcile_directory","people-access.html#overview",data=>Array.isArray(data?.issues)&&Number.isFinite(data?.counts?.total)],
  ["classes","Active classes",academicsApi,"faculty_workload","school-classes.html",data=>Array.isArray(data?.offerings)],
  ["schedules","Official schedules",schedulesApi,"admin_overview","school-classes.html?view=schedule",data=>Array.isArray(data?.schedules)],
  ["grading","Grading policies",gradingPolicyApi,"list_schemes","school-grading-schemes.html",data=>Array.isArray(data?.schemes)],
  ["records","Class Records",classRecordApi,"overview","school-class-records.html",data=>Array.isArray(data?.records)],
  ["support","Support reports",supportApi,"overview","issues.html",data=>["open","critical","waiting"].every(key=>Number.isFinite(data?.counts?.[key]))]
];
function sourceFailure(error){
  const code=String(error?.code||"").replace(/^functions\//,"");
  if(code==="permission-denied"||code==="unauthenticated")return "Access not confirmed — check school membership or school lifecycle.";
  if(code==="resource-exhausted")return "Service or record limit reached — review the source; the count is not zero.";
  if(code==="not-found"||code==="unimplemented")return "Service or record unavailable — check the deployment.";
  if(code==="deadline-exceeded"||code==="unavailable"||code==="cancelled")return "Connection or service interrupted — retry.";
  if(code==="failed-precondition"||code==="invalid-argument")return "School context or source configuration needs review.";
  return "Source could not be verified — retry or report the issue.";
}
function renderFailures(){
  const host=get("adminSourceFailures"),list=get("adminSourceFailureList"),retry=get("adminRetryUnavailable");
  list.replaceChildren();
  for(const [name,label,,,href] of sources){
    if(!sourceErrors.has(name))continue;
    const li=document.createElement("li"),link=document.createElement("a"),detail=document.createElement("span");
    link.href=href;link.className="font-semibold underline";link.textContent=label;
    detail.textContent=" — "+sourceErrors.get(name);li.append(link,detail);list.append(li);
  }
  if(model.reconciliation?.truncated){const li=document.createElement("li");li.textContent="Directory issue list is limited to the first 150 results. Review the full directory separately.";list.append(li);}
  host.hidden=!sourceErrors.size&&!model.reconciliation?.truncated;
  retry.hidden=!sourceErrors.size;retry.disabled=loading;
}
async function loadDashboard({retryOnly=false}={}){
  if(loading&&retryOnly)return;
  const generation=++loadGeneration,lease=picker.scope.lease();
  if(!retryOnly){reset();void classTv.discover(lease.schoolId);displayChannels.setScope(lease.schoolId);}
  const requested=retryOnly?sources.filter(([name])=>sourceErrors.has(name)):sources;
  if(!requested.length)return;
  loading=true;refresh.disabled=true;get("adminRetryUnavailable").disabled=true;
  status.textContent=retryOnly?"Retrying unavailable school checks…":"Loading school operations…";
  get("adminLastChecked").textContent="";
  const current=()=>{if(generation!==loadGeneration||auth.currentUser?.uid!==lease.uid)return false;try{return picker.scope.assertLease(lease);}catch{return false;}};
  await Promise.all(requested.map(async ([name,label,api,action,href,valid])=>{
    try{
      const result=await perform(api,action,lease);
      if(!valid(result))throw Object.assign(new Error("Unexpected source response"),{code:"failed-precondition"});
      if(current()){renderSource(name,result);sourceErrors.delete(name);}
    }catch(error){
      if(current()){sourceErrors.set(name,sourceFailure(error));renderSource(name,null);console.warn("School operations source unavailable",name,String(error?.code||"unknown"));}
    }
  }));
  if(!current())return;
  loading=false;refresh.disabled=false;set("adminLastChecked","Checked "+new Date().toLocaleTimeString([], {hour:"2-digit",minute:"2-digit"}));
  status.textContent=sourceErrors.size?"Some school checks are unavailable ("+sourceErrors.size+"/"+sources.length+"). Other verified results remain usable.":model.reconciliation?.truncated?"All sources responded; directory issue coverage is limited.":"All nine school operation sources loaded.";
  renderFailures();renderRecommendation({final:true});
}
refresh.addEventListener("click",()=>{if(picker.scope.current?.roles.includes("school_admin"))void loadDashboard();else void picker.load().catch(()=>{status.textContent="School access unavailable.";});});
const tvDialog=get("adminClassTvDialog");
async function callClassTv(schoolId, action, data={}){
 const lease=picker.scope.lease();
 if(lease.schoolId!==schoolId||auth.currentUser?.uid!==lease.uid)throw Error("Class TV school access changed.");
 const result=(await classTvApi({...data,...platformModePayload(),schoolId,action})).data;
 picker.scope.assertLease(lease);
 if(auth.currentUser?.uid!==lease.uid)throw Error("Class TV account changed.");
 return result;
}
const displayChannels=createDisplayChannelManager({
 host:get("displays-kiosks"),launch:get("displayChannelsOpen"),dialog:get("displayChannelsDialog"),
 status:get("displayChannelsStatus"),list:get("displayChannelsList"),form:get("displayChannelsForm"),
 name:get("displayChannelName"),location:get("displayChannelLocation"),type:get("displayChannelType"),
 mode:get("displayChannelMode"),save:get("displayChannelSave"),cancel:get("displayChannelCancel"),
 reload:get("displayChannelsReload"),close:get("displayChannelsClose"),call:callClassTv
});
const classTv=createClassTvOversight({
 host:get("adminClassTv"),launch:get("adminClassTvOpen"),dialog:tvDialog,sectionSelect:get("adminClassTvSection"),
 noticeHost:get("adminClassTvNotices"),status:get("adminClassTvStatus"),disable:get("adminClassTvDisable"),
 lookup:schoolId=>callClassTv(schoolId,"admin_sections"),
 call:({schoolId,sectionId,yearId},action,data={})=>callClassTv(schoolId,action,{...data,sectionId,yearId})
});
get("adminClassTvReload").addEventListener("click",classTv.refresh);
get("adminClassTvClose").addEventListener("click",()=>{if(!classTv.isBusy())tvDialog.close();});
window.addEventListener("pagehide",()=>{classTv.clear();displayChannels.clear();});
let classTvUid=auth.currentUser?.uid;
auth.onAuthStateChanged(user=>{
 if(classTvUid&&user?.uid!==classTvUid){classTv.clear();displayChannels.clear();}
 classTvUid=user?.uid;
});
get("adminRetryUnavailable").addEventListener("click",()=>{if(picker.scope.current?.roles.includes("school_admin"))void loadDashboard({retryOnly:true});});
attentionFilter.addEventListener("change",()=>{attentionLimit=10;renderAttention();});
recordFilter.addEventListener("change",()=>{recordLimit=20;renderRecords();});
recordSearch.addEventListener("input",()=>{recordLimit=20;renderRecords();});
get("adminAttentionMore").addEventListener("click",()=>{attentionLimit+=20;renderAttention();});
get("adminRecordMore").addEventListener("click",()=>{recordLimit+=20;renderRecords();});
picker=createTenantSchoolPicker({host:get("sa-school-picker"),status,
  onBeforeChange:async()=>{if(classTv.isBusy()||classTv.isOpen()||displayChannels.isBusy()||displayChannels.isOpen())throw Error("Close display management before switching schools.");classTv.clear();displayChannels.clear();++loadGeneration;loading=false;reset();bindHomeQueuePanels();refresh.disabled=true;get("adminSchoolName").textContent="Checking school…";},
  onReady:scope=>{
    if(!scope.current?.roles.includes("school_admin")){classTv.clear();displayChannels.clear();reset();bindHomeQueuePanels();refresh.disabled=false;status.textContent="School administrator access required.";return;}
    set("adminSchoolName",scope.current.name||scope.current.schoolId);applyEnrollmentRoute(scope);
    bindHomeQueuePanels(scope.current);
    void loadDashboard().catch(()=>{loading=false;refresh.disabled=false;status.textContent="School operations could not be loaded.";});
  }
});
void picker.load().catch(error=>{refresh.disabled=false;status.textContent=error?.message||"School administration access could not be loaded.";});
