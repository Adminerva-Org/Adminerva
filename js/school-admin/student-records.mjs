import {app,auth} from "../core/firebase-core.js?v=1.3.0";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
import {createTenantSchoolPicker} from "../core/tenant-school-picker.mjs";
import {mountRosterReview} from "./roster-review-dialog.mjs?v=20261214-4";
import {captureSchoolDocumentExport,admissionDocumentBlob,saveSchoolDocument,schoolDocumentStatus} from "../core/native-document-export.mjs?v=20261207-school-bound-export1";

import {createGradeApprovalPanel,pickerApprovalScope} from "./grade-approval-panel.mjs?v=20261214-conduct-attendance-evidence1";
const get=id=>document.getElementById(id);
const approvalPanel=createGradeApprovalPanel(get("sr-grade-approval"));
const api=httpsCallable(getFunctions(app,"asia-southeast1"),"schoolStudentRecords");
const enrollmentApi=httpsCallable(getFunctions(app,"asia-southeast1"),"schoolEnrollment");
const status=get("sr-status"),workspace=get("sr-workspace"),fileHost=get("sr-file");
const requestedSchoolId=(()=>{try{return new URL(location.href).searchParams.get("schoolId")||"";}catch{return "";}})();
let requestedPersonId=(()=>{try{
  const value=new URL(location.href).searchParams.get("personId")||"";
  return /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value)?value:"";
}catch{return "";}})();
let picker=null,students=[],current=null,saving=false,searchRun=0,fileRun=0,
  guardianChange=null,guardianLifecycle=null,requestLifecycle=null;
let directoryCursor=null,directoryQuery="",directoryBusy=false;
let fileView="registrations",historyBusy=false,readinessRun=0,readinessData=null,requestPlacement=null;
let profileData=null,profileRun=0,profileDirty=false;
let requestedQueueStatus=(()=>{try{const url=new URL(location.href),value=url.searchParams.get("status");return url.searchParams.get("view")==="requests"&&["requested","in_review","ready","released","cancelled","open","all"].includes(value)?value:"";}catch{return "";}})();
let recordsMode="students",queueRows=[],queueCursor=null,queueRun=0,queueBusy=false,queueSkipped=0,queueError="";

function assistMode(){
  try{return sessionStorage.getItem("Adminerva_platform_school_mode")==="assist"?"assist":"";}catch{return "";}
}
function perform(action,details={}){
  const lease=picker.scope.lease();
  return api({schoolId:lease.schoolId,action,...details,...(assistMode()?{platformMode:"assist"}:{})})
    .then(response=>{picker.scope.assertLease(lease);return response.data;});
}
function registrarExportScope(extra=()=>[]){
  const getContext=()=>[current?.person.personId,fileRun,assistMode(),picker?.scope.current?.platformOverride,
    picker?.scope.current?.roles.some(role=>["school_admin","registrar"].includes(role)),...extra()];
  if(!current||picker?.scope.current?.platformOverride===true||!picker?.scope.current?.roles.some(role=>["school_admin","registrar"].includes(role)))
    throw Error("Verified Registrar or School Administrator access is required.");
  return captureSchoolDocumentExport(picker.scope,()=>auth.currentUser?.uid,getContext);
}
function setSaving(value,message=""){
  saving=value;
  for(const control of document.querySelectorAll("button,input,select,textarea"))control.disabled=value;
  if(!value){
    get("sr-search").disabled=false;get("sr-search-button").disabled=directoryBusy;get("sr-more").disabled=directoryBusy;
    get("sr-guardian-close").disabled=false;get("sr-guardian-lifecycle-close").disabled=false;
    get("sr-request-close").disabled=false;get("sr-request-lifecycle-close").disabled=false;
    renderHistoryControls();renderQueueControls();
  }
  if(message)status.textContent=message;
}
function fmt(value){
  if(!Number.isFinite(Number(value))||Number(value)<=0)return "";
  try{return new Date(Number(value)).toLocaleString(undefined,{year:"numeric",month:"short",day:"numeric",hour:"numeric",minute:"2-digit"});}
  catch{return "";}
}
function textNode(tag,text,className=""){
  const node=document.createElement(tag);node.textContent=text;if(className)node.className=className;return node;
}
function badge(label,state){
  const node=textNode("span",label,"sr-badge");node.dataset.state=state||"";return node;
}
function actions(){
  const node=document.createElement("div");node.style.cssText="display:flex;gap:.45rem;flex-wrap:wrap;align-items:center";return node;
}
function button(label,{tone="",onClick}={}){
  const node=document.createElement("button");node.type="button";node.className="sr-btn "+tone;node.textContent=label;
  if(onClick)node.addEventListener("click",onClick);return node;
}
function setUrlPerson(personId){
  try{
    const url=new URL(location.href);
    if(personId)url.searchParams.set("personId",personId);else url.searchParams.delete("personId");
    history.replaceState({},"",url);
  }catch{}
}
function recordLabel(row){
  return [row.yearName,row.programName,row.termName,row.sectionName].filter(Boolean).join(" · ");
}
function guardianState(row){
  return row.status==="active"?(row.isPrimary?"Primary · active":"Active"):"Ended";
}
function requestStateLabel(value){
  return ({requested:"Requested",in_review:"In review",ready:"Ready",released:"Released",cancelled:"Cancelled"})[value]||value;
}
function empty(host,message){
  host.replaceChildren(textNode("p",message,"sr-muted"));
}

function renderStudents(){
  const host=get("sr-student-list");host.replaceChildren();
  if(!students.length){empty(host,directoryCursor?"No matches in the records searched so far.":"No student records match this search.");return;}
  for(const item of students){
    const row=document.createElement("article");row.className="sr-row";row.setAttribute("role","listitem");
    const info=document.createElement("div");info.append(textNode("strong",item.displayName),
      textNode("p",[item.studentNumber||"No student number",item.status||"active"].join(" · "),"sr-muted"));
    const open=button(current?.person?.personId===item.personId?"Open":"View file",{
      tone:"secondary",onClick:()=>void openStudent(item.personId)
    });
    row.append(info,open);host.append(row);
  }
}
async function searchStudents({more=false}={}){
  if(saving||directoryBusy)return;
  const query=String(get("sr-search").value||"").trim();
  if(more&&(!directoryCursor||query!==directoryQuery))return;
  const run=++searchRun,cursor=more?directoryCursor:null;
  if(!more){directoryQuery=query;directoryCursor=null;students=[];get("sr-student-list").replaceChildren();}
  directoryBusy=true;
  get("sr-search-button").disabled=true;get("sr-more").disabled=true;
  get("sr-search-progress").textContent="Searching…";
  try{
    const result=await perform("search_students",{query,...(cursor?{cursor}:{})});
    if(run!==searchRun)return;
    const unique=new Map(students.map(item=>[item.personId,item]));
    for(const item of result.items||[])unique.set(item.personId,item);
    students=[...unique.values()].sort((a,b)=>a.displayName.localeCompare(b.displayName)||a.personId.localeCompare(b.personId));
    directoryCursor=result.nextCursor||null;
    renderStudents();
    get("sr-more").hidden=!directoryCursor||String(get("sr-search").value||"").trim()!==directoryQuery;
    get("sr-more").textContent=query?"Search more records":"Load more";
    get("sr-search-progress").textContent=students.length+" found"+(directoryCursor?" · More records available.":result.truncated?" · Results limited by the current server version.":" · End of directory.");
  }catch(error){
    if(run===searchRun)get("sr-search-progress").textContent=error?.message||"Search failed. Retry.";
  }finally{
    if(run===searchRun){directoryBusy=false;get("sr-search-button").disabled=saving;get("sr-more").disabled=saving;}
  }
}

function renderGuardians(data){
  const host=get("sr-guardian-list");host.replaceChildren();
  get("sr-adopt-guardian").hidden=!data.legacyGuardianAvailable;
  if(!data.guardians?.length){empty(host,"No canonical guardian relationships yet.");return;}
  for(const guardian of data.guardians){
    const row=document.createElement("article");row.className="sr-row";
    const info=document.createElement("div"),title=document.createElement("div");
    title.style.cssText="display:flex;gap:.5rem;align-items:center;flex-wrap:wrap";
    title.append(textNode("strong",guardian.displayName),badge(guardianState(guardian),guardian.status));
    const meta=textNode("p",
      [guardian.relationship,guardian.email,guardian.mobile,guardian.linkedUid?"Parent account linked":""].filter(Boolean).join(" · "),
      "sr-muted");
    info.append(title,meta);row.append(info);
    const controls=actions();
    if(guardian.status==="active"){
      controls.append(button("Edit",{tone:"secondary",onClick:()=>openGuardian(guardian)}));
      controls.append(button("End",{tone:"danger",onClick:()=>openGuardianLifecycle(guardian,false)}));
    }else if(guardian.status==="ended"){
      controls.append(button("Restore",{tone:"success",onClick:()=>openGuardianLifecycle(guardian,true)}));
    }
    row.append(controls);host.append(row);
  }
}
function renderRegistrations(data){
  const host=get("sr-registration-list");host.replaceChildren();
  if(!data.registrations?.length){empty(host,"No official registration records.");return;}
  for(const record of data.registrations){
    const row=document.createElement("article");row.className="sr-row";
    const info=document.createElement("div"),title=document.createElement("div");
    title.style.cssText="display:flex;gap:.5rem;align-items:center;flex-wrap:wrap";
    const state=record.status==="ended"?(record.endReasonType==="progression"?record.progressionType||"progression":record.endReasonType||"ended"):record.status;
    title.append(textNode("strong",recordLabel(record)),badge(state,record.status));
    const meta=[record.gradeLevel?(/^\d+$/.test(String(record.gradeLevel))?"Grade "+record.gradeLevel:record.gradeLevel):"",
      record.createdAt?"created "+fmt(record.createdAt):"",record.endedAt?"ended "+fmt(record.endedAt):""].filter(Boolean).join(" · ");
    info.append(title,textNode("p",meta,"sr-muted"));row.append(info);
    if(picker.scope.current.enrollmentMode==="canonical"){
      const history=document.createElement("a");history.className="sr-btn secondary";history.textContent="Placement history";
      history.href="school-enrollment.html?"+new URLSearchParams({schoolId:picker.scope.current.schoolId,personId:data.person.personId,registrationId:record.registrationId,intent:"history"});
      row.append(history);
    }
    if(record.status==="active"&&picker.scope.current.enrollmentMode==="canonical"){
      const link=document.createElement("a");link.className="sr-btn secondary";link.textContent="Transfer out";link.href="school-enrollment.html?schoolId="+encodeURIComponent(picker.scope.current.schoolId)+"&personId="+encodeURIComponent(data.person.personId)+"&registrationId="+encodeURIComponent(record.registrationId)+"&intent=transfer_out";row.append(link);
    }
    if(record.status==="ended"&&record.endReasonType==="transfer_out")row.append(button("Request transfer certificate",{tone:"secondary",onClick:()=>openNewRequest(record)}));
    host.append(row);
  }
}
function renderGrades(data){
  const body=get("sr-grade-list");body.replaceChildren();
  if(!data.releasedGrades?.length){
    const row=document.createElement("tr"),cell=document.createElement("td");cell.colSpan=5;cell.className="sr-muted";cell.textContent="No released Class Record Final Grades yet.";row.append(cell);body.append(row);return;
  }
  for(const grade of data.releasedGrades){
    const row=document.createElement("tr");
    for(const value of [
      [grade.yearName,grade.termName].filter(Boolean).join(" · "),
      grade.subjectName,grade.sectionName,
      Number.isFinite(Number(grade.finalGrade))?String(grade.finalGrade):"—",
      "r"+grade.releasedRevision
    ])row.append(textNode("td",value||"—"));
    body.append(row);
  }
}
function requestTransitions(row){
  if(row.status==="requested")return [["Start review","in_review",""],["Cancel","cancelled","danger"]];
  if(row.status==="in_review")return [...(row.generationMode==="institutional"&&!row.hasCertificateDraft?[]:[["Mark ready","ready","success"]]),["Cancel","cancelled","danger"]];
  if(row.status==="ready")return [...(row.generationMode==="institutional"?[]:[["Release","released","success"]]),["Return to review","in_review",""],["Cancel","cancelled","danger"]];
  if(row.status==="cancelled")return [["Reopen review","in_review",""]];
  return [];
}
function renderRequests(data){
  const host=get("sr-request-list");host.replaceChildren();
  if(!data.documentRequests?.length){empty(host,"No registrar document requests for this student.");return;}
  for(const request of data.documentRequests){
    const row=document.createElement("article");row.className="sr-row";
    const info=document.createElement("div"),title=document.createElement("div");
    title.style.cssText="display:flex;gap:.5rem;align-items:center;flex-wrap:wrap";
    title.append(textNode("strong",request.label),badge(requestStateLabel(request.status),request.status));
    const meta=[request.purpose,request.releaseReference?"reference "+request.releaseReference:"",
      request.releasedAt?"released "+fmt(request.releasedAt):request.updatedAt?fmt(request.updatedAt):fmt(request.requestedAt)]
      .filter(Boolean).join(" · ");
    info.append(title,textNode("p",meta,"sr-muted"));row.append(info);
    const controls=actions();
    if(request.generationMode==="institutional"&&["in_review","ready","released"].includes(request.status))controls.append(button("Certificate",{tone:"secondary",onClick:()=>void openCertificate(request)}));
    if(request.generationMode==="external"&&["report_card","transcript_of_records"].includes(request.type)&&["in_review","ready","released"].includes(request.status)&&picker.scope.current?.roles.includes("registrar")&&!picker.scope.current?.platformOverride)
      controls.append(button("Academic evidence review",{tone:"secondary",onClick:()=>void openAcademicRequest(request)}));
    for(const [label,next,tone] of requestTransitions(request))
      controls.append(button(label,{tone,onClick:()=>openRequestLifecycle(request,next)}));
    if(controls.children.length)row.append(controls);
    host.append(row);
  }
}
function renderAudit(data){
  const host=get("sr-audit-list");host.replaceChildren();
  if(!data.audit?.length){empty(host,"No Student Records lifecycle audit entries yet.");return;}
  for(const event of data.audit){
    const row=document.createElement("article");row.className="sr-row";
    const info=document.createElement("div");
    info.append(textNode("strong",String(event.action||"record_change").replaceAll("_"," ")),
      textNode("p",[event.reason,fmt(event.createdAt)].filter(Boolean).join(" · "),"sr-muted"));
    row.append(info);host.append(row);
  }
}
async function loadAdmissionDocuments(){
  if(saving||!current)return;
  const personId=current.person.personId,run=fileRun,host=get("sr-admission-docs");
  host.textContent="Loading…";
  try{
    const result=await perform("list_admission_documents",{personId});
    if(run!==fileRun||current?.person.personId!==personId)return;
    host.replaceChildren();
    if(!result.items?.length){host.textContent="No admission documents stored.";return;}
    for(const row of result.items){
      const line=document.createElement("div");line.className="sr-row";
      line.append(textNode("span",row.label+" · "+Math.ceil(row.size/1024)+" KB"));
      line.append(button("Download",{tone:"secondary",onClick:()=>void (async()=>{
        if(saving||run!==fileRun||current?.person.personId!==personId)return;
        let receipt;
        setSaving(true,"Retrieving authorized document…");
        try{
          receipt=registrarExportScope(()=>[fileView,line.isConnected]);
          const result=await perform("download_admission_document",{personId,applicationId:row.applicationId,documentId:row.documentId});
          if(!receipt.stillCurrent())return;
          const {blob,format}=admissionDocumentBlob(result,row);
          const outcome=await saveSchoolDocument(blob,"admission-document."+format,format,receipt);
          if(receipt.stillCurrent())status.textContent=schoolDocumentStatus(outcome);
        }catch(error){if(!receipt||receipt.stillCurrent())status.textContent=error?.message||"Document download failed.";}finally{setSaving(false);}
      })()}));host.append(line);
    }
  }catch(error){if(run===fileRun)host.textContent=error?.message||"Documents unavailable.";}
}
get("sr-load-admission-docs").addEventListener("click",()=>void loadAdmissionDocuments());
const historyKeys={registrations:"registrationId",guardians:"relationshipId",documentRequests:"requestId",releasedGrades:"offeringId",audit:"auditId"};
const historyRenderers={registrations:renderRegistrations,guardians:renderGuardians,documentRequests:renderRequests,releasedGrades:renderGrades,audit:renderAudit};
function showFileView(view){
  if(!["readiness","registrations","profile","releasedGrades","guardians","documents","audit"].includes(view))return;
  if(fileView==="profile"&&view!=="profile"&&profileDirty&&!confirm("Discard unsaved profile changes?"))return;
  if(fileView==="profile"&&view!=="profile"&&profileDirty)clearProfile();
  fileView=view;
  for(const panel of document.querySelectorAll("[data-sr-panel]"))panel.hidden=panel.dataset.srPanel!==view;
  for(const control of document.querySelectorAll("[data-sr-view]"))control.setAttribute("aria-pressed",String(control.dataset.srView===view));
  if(view==="profile"&&current&&!profileData)void loadProfile();
  if(view==="readiness"&&current&&!readinessData)void loadReadiness();
}
function clearReadiness(){++readinessRun;readinessData=null;get("sr-readiness-list").replaceChildren();get("sr-readiness-status").textContent="";}
async function loadReadiness(){
  if(saving||!current)return;const personId=current.person.personId,run=++readinessRun,host=get("sr-readiness-list");readinessData=null;host.replaceChildren();get("sr-readiness-status").textContent="Checking canonical records…";
  try{
    const data=await perform("student_record_readiness",{personId});if(run!==readinessRun||current?.person.personId!==personId)return;
    if(data?.personId!==personId||!Array.isArray(data.issues)||typeof data.partial!=="boolean")
      throw Error("Record check could not be verified. Retry after refreshing the student file.");
    readinessData=data;const conflicts=data.issues.filter(issue=>issue.level==="conflict").length;
    get("sr-readiness-status").textContent=conflicts+" conflicts · "+(data.issues.length-conflicts)+" items to review"+(data.partial?" · INCOMPLETE scan — further review required":"")+" · "+fmt(data.asOf);
    if(!data.issues.length)empty(host,data.partial?"No issues detected in the checked portion. More records require review.":"No issues found in this record check. This is not academic or document issuance clearance.");
    if(data.identityCandidates?.length){host.append(textNode("h3","Related directory records","font-bold"));for(const candidate of data.identityCandidates){const row=document.createElement("article");row.className="sr-row";const info=document.createElement("div");info.append(textNode("strong",candidate.displayName),textNode("p",[candidate.studentNumber,candidate.reviewedAlias?"Reviewed archived alias":candidate.status,...candidate.matches].filter(Boolean).join(" · "),"sr-muted"));row.append(info);const link=document.createElement("a");link.className="sr-btn secondary";link.textContent="Review file";link.href="school-student-records.html?schoolId="+encodeURIComponent(picker.scope.current.schoolId)+"&personId="+encodeURIComponent(candidate.personId);row.append(link);host.append(row);}}
    for(const issue of [...data.issues].sort((a,b)=>Number(b.level==="conflict")-Number(a.level==="conflict"))){
      const row=document.createElement("article");row.className="sr-row";const info=document.createElement("div");info.append(textNode("strong",issue.label),textNode("p",issue.level==="conflict"?"Conflict — resolve before relying on this record":"Review required","sr-muted"));row.append(info);
      if(issue.view==="identity"){if(!get("sr-open-people").hidden){const link=document.createElement("a");link.className="sr-btn secondary";link.href=get("sr-open-people").href;link.textContent="Identity & access";row.append(link);}else row.append(textNode("span","School Administrator review","sr-muted"));}
      else row.append(button("Review",{tone:"secondary",onClick:()=>showFileView(issue.view)}));
      host.append(row);
    }
  }catch(error){if(run===readinessRun){readinessData=null;host.replaceChildren();get("sr-readiness-status").textContent=error?.message||"Record check unavailable.";}}
}
get("sr-readiness-refresh").addEventListener("click",()=>void loadReadiness());
get("sr-readiness-academic").addEventListener("click",()=>{if(current&&!saving){clearAcademicRequest();showFileView("releasedGrades");academicOptions();get("sr-academic-dialog").showModal();}});
function renderHistoryControls(){
  for(const section of Object.keys(historyKeys)){
    const cursor=current?.nextCursors?.[section];
    get("sr-history-more-"+section).hidden=!cursor;get("sr-history-more-"+section).disabled=saving||historyBusy;
    get("sr-history-count-"+section).textContent=current?((current[section]||[]).length+" loaded"+(cursor?" · more history available":"")):"";
  }
}
function sortHistory(section,rows){
  if(section==="guardians")return rows.sort((a,b)=>Number(b.isPrimary)-Number(a.isPrimary)||a.displayName.localeCompare(b.displayName));
  const time=section==="releasedGrades"?"finalizedAt":section==="documentRequests"?"updatedAt":"createdAt";
  return rows.sort((a,b)=>(b[time]||0)-(a[time]||0));
}
async function loadHistory(section){
  if(saving||historyBusy||!current||!Object.hasOwn(historyKeys,section)||!current.nextCursors?.[section])return;
  const run=fileRun,personId=current.person.personId,cursor=current.nextCursors[section];historyBusy=true;renderHistoryControls();
  try{
    const data=await perform("student_file",{personId,historySection:section,cursor});
    if(run!==fileRun||current?.person.personId!==personId)return;
    if(data.historySection!==section||!data.nextCursors)throw new Error("History pagination is not available on this backend.");
    const key=historyKeys[section],rows=new Map((current[section]||[]).map(row=>[row[key],row]));
    for(const row of data[section]||[])rows.set(row[key],row);
    current[section]=sortHistory(section,[...rows.values()]);current.nextCursors[section]=data.nextCursors[section]||null;
    // Adoption is a mutation; only the complete first-page check can offer it.
    if(section==="guardians")current.legacyGuardianAvailable=false;
    historyRenderers[section](current);
  }catch(error){if(run===fileRun)status.textContent=error?.message||"More history could not be loaded.";}
  finally{if(run===fileRun){historyBusy=false;renderHistoryControls();}}
}
for(const control of document.querySelectorAll("[data-sr-view]"))control.addEventListener("click",()=>showFileView(control.dataset.srView));
for(const control of document.querySelectorAll("[data-sr-history]"))control.addEventListener("click",()=>void loadHistory(control.dataset.srHistory));
const profileFields=["lrn","lrnState","sex","birthPlace","nationality","addressLine","barangay","cityMunicipality","province","postalCode","country","previousSchool"];
const legalNameFields={state:"legalNameState",givenName:"legalGivenName",familyName:"legalFamilyName",middleName:"legalMiddleName",middleNameState:"legalMiddleNameState",suffix:"legalSuffix",suffixState:"legalSuffixState",evidenceReference:"legalNameEvidenceReference"};
let legalNameDirty=false;
function syncLegalNameControls(form){
  for(const [state,value] of [["legalMiddleNameState","legalMiddleName"],["legalSuffixState","legalSuffix"]]){
    const field=form.elements[value];field.disabled=form.elements[state].value!=="recorded";field.required=!field.disabled;
    if(field.disabled)field.value="";
  }
}

function clearProfile(){++profileRun;profileData=null;profileDirty=false;legalNameDirty=false;get("sr-profile-form").reset();get("sr-profile-form").hidden=true;get("sr-profile-status").textContent="";}
async function loadProfile({force=false}={}){
  if((saving&&!force)||!current)return;
  if(profileDirty&&!confirm("Discard unsaved profile changes?"))return;
  const personId=current.person.personId,schoolId=picker.scope.current?.schoolId,run=++profileRun;profileDirty=false;legalNameDirty=false;get("sr-profile-form").hidden=true;get("sr-profile-status").textContent="Loading profile…";
  try{
    const result=await perform("get_registrar_profile",{personId});
    if(run!==profileRun||current?.person.personId!==personId)return;
    if(result.schoolId!==schoolId||result.personId!==personId||picker.scope.current?.schoolId!==schoolId)throw Error("Student profile scope could not be verified.");
    profileData=result;const form=get("sr-profile-form");
    for(const field of profileFields)form.elements[field].value=result.profile[field]||((field==="lrnState")?"unrecorded":"");
    const name=result.profile.legalNameReview||{};
    for(const [key,field] of Object.entries(legalNameFields))form.elements[field].value=name[key]||({state:"unrecorded",middleNameState:"unknown",suffixState:"unknown"}[key]||"");
    if(name.state==="verified"&&!result.legalNameCurrent)form.elements.legalNameState.value="recorded";
    syncLegalNameControls(form);
    get("sr-legal-name-status").textContent=result.legalNameCurrent?"Verified against the recorded identity.":name.state==="verified"?"Identity changed or verification needs review. Select Verified after checking the official record again.":"Record the name components as written on the supporting document. Do not split a display name automatically.";
    form.elements.reason.value="";form.hidden=false;get("sr-profile-status").textContent=result.revision?"Profile revision "+result.revision:"No supplementary profile recorded.";
  }catch(error){if(run===profileRun)get("sr-profile-status").textContent=error?.message||"Profile unavailable.";}
}
get("sr-profile-refresh").addEventListener("click",()=>void loadProfile());
get("sr-profile-form").addEventListener("input",event=>{
  profileDirty=true;
  const form=event.currentTarget;
  if(!Object.values(legalNameFields).includes(event.target.name))return;
  legalNameDirty=true;
  if(event.target.name!=="legalNameState")form.elements.legalNameState.value="recorded";
  syncLegalNameControls(form);
  get("sr-legal-name-status").textContent="Unsaved legal-name review. Select Verified only after checking the official identity record.";
});
get("sr-profile-form").addEventListener("submit",event=>{
  event.preventDefault();if(saving||!current||!profileData||profileData.personId!==current.person.personId||!event.currentTarget.reportValidity())return;
  const personId=current.person.personId,data=new FormData(event.currentTarget),profile=Object.fromEntries(profileFields.map(key=>[key,String(data.get(key)||"").trim()]));
  const reason=String(data.get("reason")||"").trim(),expectedRevision=profileData.revision,schoolId=picker.scope.current?.schoolId;
  if(legalNameDirty)profile.legalNameReview=Object.fromEntries(Object.entries(legalNameFields).map(([key,field])=>[key,String(data.get(field)||"").trim()]));
  const expectedNameIdentityBasis=profileData.nameIdentityBasis;
  void (async()=>{
    setSaving(true,"Saving profile…");
    try{const receipt=await perform("save_registrar_profile",{personId,profile,reason,expectedRevision,expectedNameIdentityBasis});if(receipt.schoolId!==schoolId||receipt.personId!==personId)throw Error("Profile save receipt could not be verified. Reload before retrying.");profileDirty=false;legalNameDirty=false;await loadProfile({force:true});status.textContent="Student profile saved.";}
    catch(error){get("sr-profile-status").textContent=error?.message||"Profile save failed.";}finally{setSaving(false);}
  })();
});
let academicRequestContext=null;
let academicData=null,academicRun=0,certificateData=null,certificateRun=0,certificateSettings=null,settingsRun=0,verifyRun=0,lrnRun=0;
function clearLrnLookup(){++lrnRun;get("sr-lrn-value").value="";get("sr-lrn-status").textContent="";}
get("sr-lrn-find").addEventListener("click",()=>{if(!saving){clearLrnLookup();get("sr-lrn-dialog").showModal();}});
get("sr-lrn-close").addEventListener("click",()=>{clearLrnLookup();get("sr-lrn-dialog").close();});
get("sr-lrn-dialog").addEventListener("cancel",clearLrnLookup);
get("sr-lrn-form").addEventListener("submit",event=>{
  event.preventDefault();if(saving||!event.currentTarget.reportValidity())return;
  const run=++lrnRun,lrn=get("sr-lrn-value").value;get("sr-lrn-status").textContent="Searching school records…";
  void (async()=>{try{const data=await perform("find_student_by_lrn",{lrn});if(run!==lrnRun)return;
    if(data.state!=="found"){get("sr-lrn-status").textContent="No active LRN claim in this school.";return;}
    clearLrnLookup();get("sr-lrn-dialog").close();await openStudent(data.personId);
  }catch(error){if(run===lrnRun)get("sr-lrn-status").textContent=error?.message||"LRN lookup unavailable.";}})();
});
let externalRows=[],externalCursor=null,externalRun=0,externalBusy=false,externalEdit=null,externalDirty=false;
function closeExternalEdit(){externalEdit=null;externalDirty=false;const form=get("sr-external-form");form.reset();form.hidden=true;get("sr-external-results").replaceChildren();}
function clearExternal(){++externalRun;externalRows=[];externalCursor=null;externalBusy=false;closeExternalEdit();get("sr-external-list").replaceChildren();get("sr-external-status").textContent="";get("sr-external-more").hidden=true;}
function renderExternalResults(){
  const host=get("sr-external-results");host.replaceChildren();if(!externalEdit)return;
  for(const [index,result] of externalEdit.results.entries()){
    const row=document.createElement("div");row.className="grid sm:grid-cols-[1fr_100px_auto] gap-2";
    const subject=document.createElement("input");subject.className="sr-input";subject.placeholder="Subject";subject.setAttribute("aria-label","Source subject");subject.maxLength=150;subject.required=true;subject.value=result.subject;
    const grade=document.createElement("input");grade.className="sr-input";grade.placeholder="Result";grade.setAttribute("aria-label","Source result");grade.maxLength=40;grade.required=true;grade.value=result.result;
    subject.addEventListener("input",()=>{result.subject=subject.value;externalDirty=true;});grade.addEventListener("input",()=>{result.result=grade.value;externalDirty=true;});
    row.append(subject,grade,button("Remove",{tone:"secondary",onClick:()=>{if(saving)return;externalEdit.results.splice(index,1);externalDirty=true;renderExternalResults();}}));host.append(row);
  }
  get("sr-external-result-add").disabled=saving||externalEdit.results.length>=30;
}
function editExternal(item=null){
  if(saving||!current)return;
  if(externalDirty&&!confirm("Discard unsaved source record changes?"))return;
  const form=get("sr-external-form");form.reset();form.hidden=false;
  externalEdit={recordId:item?.recordId||"",revision:item?.revision||0,results:(item?.results||[{subject:"",result:""}]).map(row=>({...row}))};
  for(const key of ["sourceSchool","schoolYear","gradeLevel","period","sourceReference"]){form.elements[key].value=item?.[key]||"";form.elements[key].readOnly=Boolean(item&&key!=="sourceReference");}
  get("sr-external-form-title").textContent=item?"Correct source record":"New source record";externalDirty=false;renderExternalResults();
}
function renderExternalRows(){
  const host=get("sr-external-list");host.replaceChildren();if(!externalRows.length)empty(host,externalCursor?"No records in loaded page. Load more.":"No previous-school academic records.");
  for(const item of externalRows){
    const card=document.createElement("article");card.className="sr-row";const info=document.createElement("div");info.append(textNode("strong",item.sourceSchool),textNode("p",[item.schoolYear,item.gradeLevel,item.period,item.state].join(" · "),"sr-muted"),textNode("p",item.results.map(row=>row.subject+": "+row.result).join(" · "),"sr-muted"),textNode("p","Source: "+item.sourceReference,"sr-muted"));card.append(info);
    const controls=actions();if(item.state!=="archived")controls.append(button("Correct",{tone:"secondary",onClick:()=>editExternal(item)}));
    if(item.state==="recorded")controls.append(button("Verify",{tone:"success",onClick:()=>void reviewExternal(item,"verified")}));
    if(item.state==="verified")controls.append(button("Return to review",{tone:"secondary",onClick:()=>void reviewExternal(item,"recorded")}));
    controls.append(button(item.state==="archived"?"Restore":"Archive",{tone:"secondary",onClick:()=>void reviewExternal(item,item.state==="archived"?"recorded":"archived")}));card.append(controls);host.append(card);
  }
  get("sr-external-more").hidden=!externalCursor;get("sr-external-more").disabled=externalBusy||saving;
  get("sr-external-status").textContent=externalRows.length+" source records loaded"+(externalCursor?" · more available":"");
}
async function loadExternal({more=false,force=false}={}){
  if(!current||(saving&&!force)||(more&&(!externalCursor||externalBusy)))return;
  const run=++externalRun,personId=current.person.personId,cursor=more?externalCursor:null;externalBusy=true;get("sr-external-status").textContent="Loading…";
  try{const result=await perform("list_external_academic_records",{personId,...(cursor?{cursor}:{})});if(run!==externalRun||current?.person.personId!==personId)return;
    const rows=new Map((more?externalRows:[]).map(row=>[row.recordId,row]));for(const row of result.items||[])rows.set(row.recordId,row);externalRows=[...rows.values()];externalCursor=result.nextCursor||null;renderExternalRows();
  }catch(error){if(run===externalRun)get("sr-external-status").textContent=error?.message||"Source records unavailable.";}finally{if(run===externalRun){externalBusy=false;get("sr-external-more").disabled=saving;}}
}
async function reviewExternal(item,next){
  if(saving||!current||externalDirty)return;const reason=prompt(next==="verified"?"Confirm authentic source review and record the reason (at least 8 characters).":"Record the reason (at least 8 characters).");
  if(!reason||reason.trim().length<8)return;setSaving(true,"Updating external academic record…");
  try{await perform("review_external_academic_record",{personId:current.person.personId,recordId:item.recordId,expectedRevision:item.revision,state:next,reason:reason.trim(),confirmSourceReviewed:next==="verified"});closeExternalEdit();await loadExternal({force:true});status.textContent="Source evidence updated.";}catch(error){get("sr-external-status").textContent=error?.message||"Source review failed.";}finally{setSaving(false);}
}
get("sr-external-open").addEventListener("click",()=>{if(!current||saving)return;clearExternal();get("sr-external-dialog").showModal();void loadExternal();});
function closeExternal(){if(saving||(externalDirty&&!confirm("Discard unsaved source record changes?")))return;clearExternal();get("sr-external-dialog").close();}
get("sr-external-close").addEventListener("click",closeExternal);get("sr-external-dialog").addEventListener("cancel",event=>{event.preventDefault();closeExternal();});
get("sr-external-refresh").addEventListener("click",()=>void loadExternal());get("sr-external-more").addEventListener("click",()=>void loadExternal({more:true}));get("sr-external-add").addEventListener("click",()=>editExternal());get("sr-external-cancel").addEventListener("click",()=>{if(!saving&&(!externalDirty||confirm("Discard changes?")))closeExternalEdit();});
get("sr-external-form").addEventListener("input",()=>{externalDirty=true;});
get("sr-external-result-add").addEventListener("click",()=>{if(!saving&&externalEdit&&externalEdit.results.length<30){externalEdit.results.push({subject:"",result:""});externalDirty=true;renderExternalResults();}});
get("sr-external-form").addEventListener("submit",event=>{
  event.preventDefault();if(saving||!current||!externalEdit||!event.currentTarget.reportValidity())return;const personId=current.person.personId,edit=externalEdit,data=Object.fromEntries(new FormData(event.currentTarget));
  const details=Object.fromEntries(["sourceSchool","schoolYear","gradeLevel","period","sourceReference"].map(key=>[key,String(data[key]||"").trim()]));details.results=edit.results.map(row=>({...row}));
  void (async()=>{setSaving(true,"Saving previous-school evidence…");try{await perform("save_external_academic_record",{personId,recordId:edit.recordId,expectedRevision:edit.revision,details,reason:String(data.reason||"").trim()});closeExternalEdit();await loadExternal({force:true});status.textContent="Source evidence saved. Verify before using it in academic preparation.";}catch(error){get("sr-external-status").textContent=error?.message||"Source record save failed.";}finally{setSaving(false);}})();
});
function resetAcademic(){clearAcademicPrint();++academicRun;academicData=null;get("sr-academic-request-review").replaceChildren();get("sr-academic-print").disabled=true;get("sr-academic-registration-coverage").replaceChildren();get("sr-academic-periods").replaceChildren();get("sr-academic-mappings").replaceChildren();get("sr-academic-aggregation").replaceChildren();get("sr-academic-readiness").replaceChildren();get("sr-academic-results").replaceChildren();get("sr-academic-blockers").replaceChildren();get("sr-academic-export").disabled=true;get("sr-academic-status").textContent="";}
// Contextual designation editor, distinct from the institutional mapping form.
function renderSignatoryDesignations(panel,mapping,data,canEdit){
 const host=document.createElement("section");host.className="sr-card grid gap-2 mt-2";
 host.append(textNode("h4","Staff signatory designations","font-bold"),textNode("p","For fixed form-wide roles only. Leave student-specific roles (such as Class Adviser) unresolved here. No signing authority is granted.","sr-muted"));
 const allSlots=mapping.signatoryRequirements||[],adviserSlots=mapping.adviserSlots||[],slots=allSlots.filter(slot=>!adviserSlots.includes(slot)),prior=mapping.signatoryAssignments||[];
 for(const slot of slots){
  const row=prior.find(r=>r.slot===slot);
  host.append(textNode("p",slot+": "+(row?(row.displayName||"Staff identity unavailable")+" · "+row.state.replaceAll("_"," "):"Not designated / resolve individually"),"sr-muted"));
 }
 for(const row of mapping.adviserSignatories||[])host.append(textNode("p",row.slot+": "+(row.state==="current_adviser_candidate"?row.displayName+" · current section adviser candidate, grant r"+row.grantRevision:row.state.replaceAll("_"," "))+" · no signature authority","sr-muted"));
 panel.append(host);
 if(!canEdit||!mapping.revision||!slots.length)return;
 const run=academicRun,personId=current?.person.personId,schoolId=picker.scope.current.schoolId;
 const still=()=>academicData===data&&academicRun===run&&current?.person.personId===personId&&picker.scope.current?.schoolId===schoolId&&get("sr-academic-dialog").open;
 const scope={mode:mapping.mode,yearId:mapping.yearId,programId:mapping.programId,gradeLevel:mapping.gradeLevel,expectedRevision:mapping.revision};
 const candidates=new Map(),chosen=new Map(prior.filter(r=>r.state==="current_designation").map(r=>[r.slot,{personId:r.personId,appointmentRevision:r.appointmentRevision}]));
 for(const r of prior)if(r.state==="current_designation")candidates.set(r.personId,r);
 let cursor=null,loaded=false,loading=false;
 const notice=textNode("p","Load current staff candidates to review or update these designations.","sr-muted");notice.setAttribute("role","status");
 const list=document.createElement("div");list.className="grid gap-2";
 const reason=document.createElement("textarea");reason.className="sr-input";reason.maxLength=500;reason.placeholder="Institutional designation reason (at least 12 characters)";reason.setAttribute("aria-label","Signatory designation reason");
 const check=document.createElement("input");check.type="checkbox";
 const confirmLabel=document.createElement("label");confirmLabel.append(check,document.createTextNode(" I reviewed the staff appointments and the form-wide designation scope."));
 const load=button("Load staff candidates",{tone:"secondary",onClick:()=>void(async()=>{
  if(!still()||saving||loading||(loaded&&!cursor))return;
  loading=true;load.disabled=true;
  try{
   const result=await perform("list_academic_signatory_candidates",{...scope,cursor});
   if(!still())return;
   if(result?.schoolId!==schoolId||result.mode!==scope.mode||result.yearId!==scope.yearId||result.programId!==scope.programId||result.gradeLevel!==scope.gradeLevel||result.revision!==scope.expectedRevision||
      !Array.isArray(result.items)||result.items.length>40||result.items.some(r=>typeof r.personId!=="string"||!r.personId||typeof r.displayName!=="string"||!Number.isSafeInteger(r.appointmentRevision)||r.appointmentRevision<1)||result.nextCursor===cursor&&cursor!==null)throw Error("Staff candidate context could not be verified.");
   for(const r of result.items)candidates.set(r.personId,r);
   cursor=result.nextCursor||null;loaded=true;renderChoices();
   load.textContent=cursor?"Load more staff candidates":"All candidate pages loaded";
   notice.textContent=candidates.size+" current candidate(s) loaded. Select distinct staff for fixed slots.";
  }catch(error){if(still())notice.textContent=error?.message||"Staff candidates unavailable.";}
  finally{loading=false;if(still())load.disabled=loaded&&!cursor;}
 })()});
 function renderChoices(){
  list.replaceChildren();
  for(const slot of slots){
   const label=document.createElement("label");label.className="text-sm font-bold";label.append(document.createTextNode(slot));
   const select=document.createElement("select");select.className="sr-input mt-1";
   select.append(new Option("Not designated / resolve individually",""));
   for(const r of [...candidates.values()].sort((a,b)=>a.displayName.localeCompare(b.displayName)))select.append(new Option(r.displayName+(r.positionTitle?" · "+r.positionTitle:""),r.personId));
   select.value=chosen.get(slot)?.personId||"";
   select.addEventListener("change",()=>{const r=candidates.get(select.value);if(r)chosen.set(slot,{personId:r.personId,appointmentRevision:r.appointmentRevision});else chosen.delete(slot);});
   label.append(select);list.append(label);
  }
 }
 const save=button("Record staff designations",{tone:"secondary",onClick:()=>void(async()=>{
  if(!still()||saving||loading)return;
  if(!check.checked||reason.value.trim().length<12){notice.textContent="Confirm review and enter an institutional reason.";return;}
  const assignments=slots.filter(slot=>chosen.has(slot)).map(slot=>({slot,...chosen.get(slot)}));
  if(new Set(assignments.map(r=>r.personId)).size!==assignments.length){notice.textContent="Choose distinct staff members for the configured slots.";return;}
  if(!confirm("Record these school-wide form designations? This does not authorize signing or issuance."))return;
  setSaving(true,"Saving staff designations…");let refresh=false;
  try{
   const r=await perform("save_academic_signatory_assignments",{...scope,assignments,reason:reason.value.trim(),confirmReviewed:true});
   if(!still())return;
   if(r?.schoolId!==schoolId||r.mode!==scope.mode||r.yearId!==scope.yearId||r.programId!==scope.programId||r.gradeLevel!==scope.gradeLevel||r.revision!==scope.expectedRevision+1||r.signatoryAuthorityVerified!==false||
      !Array.isArray(r.signatoryAssignments)||JSON.stringify(r.signatoryAssignments)!==JSON.stringify(assignments))throw Error("Designation receipt not verified.");
   refresh=true;
  }catch(error){if(still())notice.textContent=(error?.message||"Designation save not confirmed.")+" Prepare the packet again before retrying.";}
  finally{setSaving(false);if(still()){if(refresh)get("sr-academic-form").requestSubmit();else{resetAcademic();get("sr-academic-status").textContent="Designation save was not confirmed. Refresh the packet.";}}}
 })()});
 renderChoices();host.append(load,list,reason,confirmLabel,save,notice);
}
function renderAcademicMappings(data){
 const host=get("sr-academic-mappings");host.replaceChildren();
 const canEdit=picker.scope.current?.roles.includes("school_admin")&&!picker.scope.current?.platformOverride;
 for(const mapping of data.mappings||[]){
  const panel=document.createElement("details");panel.className="sr-card";
  panel.append(textNode("summary",[mapping.mode.toUpperCase(),mapping.yearId,"Grade "+mapping.gradeLevel,mapping.reviewedForCurrentPacket?"Reviewed for this packet":"Mapping review required"].join(" · "),"font-bold"));
  const form=document.createElement("form");form.className="grid gap-2 mt-2";
  const field=(label,value,max)=>{const wrap=document.createElement("label");wrap.className="text-sm font-bold";wrap.append(document.createTextNode(label));const input=document.createElement("input");input.className="sr-input mt-1";input.value=value||"";input.maxLength=max;input.required=true;input.readOnly=!canEdit;wrap.append(input);form.append(wrap);return input;};
  const template=field("School-reviewed template / curriculum version reference",mapping.templateReference,240);
  const sourcePanel=document.createElement("fieldset");sourcePanel.className="grid gap-2";sourcePanel.append(textNode("legend","Applicable form source (school review only)","font-bold"));
  const sourceFields={};
  for(const [key,label,max] of [["issuingAuthority","Issuing authority",160],["version","Form version / effective edition",100],["sourceReference","Official circular, file or source reference",400],["reviewReason","Source review reason",500]]){
   const wrap=document.createElement("label");wrap.className="text-sm font-bold";wrap.append(document.createTextNode(label));
   const control=document.createElement("input");control.className="sr-input";control.maxLength=max;control.value=mapping.templateSource?.[key]||"";control.readOnly=!canEdit;sourceFields[key]=control;wrap.append(control);sourcePanel.append(wrap);
  }
  sourcePanel.append(textNode("p","Record the school's applicable source reference and review reason. This does not authenticate the cited form or authorize statutory printing.","sr-muted"));form.append(sourcePanel);
  const layoutPanel=document.createElement("fieldset");layoutPanel.className="grid gap-2";layoutPanel.append(textNode("legend","Working-draft page settings","font-bold"));
  const paper=document.createElement("select"),orientation=document.createElement("select");
  paper.className=orientation.className="sr-input";for(const [v,label] of [["","Browser default"],["a4","A4"],["letter","Letter"],["legal","Legal"]])paper.append(new Option(label,v));
  for(const v of ["portrait","landscape"])orientation.append(new Option(v,v));
  paper.value=mapping.workingPrintLayout?.paperSize||"";orientation.value=mapping.workingPrintLayout?.orientation||"portrait";
  const layoutField=(label,control)=>{const n=document.createElement("label");n.className="text-sm font-bold";n.append(document.createTextNode(label),control);layoutPanel.append(n);};
  layoutField("Paper size",paper);layoutField("Orientation",orientation);
  const margins={};for(const k of ["top","right","bottom","left"]){const n=document.createElement("input");n.type="number";n.min="5";n.max="40";n.step="0.1";n.value=String(mapping.workingPrintLayout?.margins?.[k]??12);n.className="sr-input";margins[k]=n;layoutField(k+" margin (mm)",n);}
  const layoutControls=()=>{paper.disabled=!canEdit;orientation.disabled=!canEdit||!paper.value;for(const n of Object.values(margins)){n.disabled=!canEdit||!paper.value;n.required=!!paper.value;}};
  paper.addEventListener("change",layoutControls);layoutControls();form.append(layoutPanel,textNode("p","Page settings apply to working drafts only, not an approved SF9/SF10 statutory layout.","sr-muted"));
  const signatoryLabel=document.createElement("label");signatoryLabel.className="text-sm font-bold";
  signatoryLabel.append(document.createTextNode("Required signatory slots (one label per line, up to 8)"));
  const signatories=document.createElement("textarea");signatories.className="sr-input mt-1";signatories.rows=3;signatories.maxLength=808;signatories.value=(mapping.signatoryRequirements||[]).join("\n");signatories.readOnly=!canEdit;signatoryLabel.append(signatories);form.append(signatoryLabel);
  const adviserField=document.createElement("label");adviserField.className="text-sm font-bold";adviserField.append(document.createTextNode("Student-specific adviser slot (optional exact label from the list above)"));
  const adviserSlot=document.createElement("input");adviserSlot.className="sr-input mt-1";adviserSlot.maxLength=100;adviserSlot.value=mapping.adviserSlots?.[0]||"";adviserSlot.readOnly=!canEdit;adviserField.append(adviserSlot);form.append(adviserField);
  form.append(textNode("p","Select one slot to follow the current student's official section adviser rather than a fixed staff designation. Historical or conflicting placements require review. No signing authority is granted.","sr-muted"));
  form.append(textNode("p","Use the labels in the school-approved template. These mappings apply to all students in this form, year, program and grade scope; they do not change Class Record grades.","sr-muted"));
  const periodFields=[],subjectFields=[];let unavailable=false;
  for(const row of mapping.periodEntries){
   form.append(textNode("p",row.label+" · "+row.state+(row.required?"":" · previously mapped"),"font-bold"));
   if(!row.basis){unavailable=true;continue;}
   const slot=field("Reporting period label",row.slot,80);periodFields.push({row,slot});
  }
  for(const row of mapping.subjectEntries){
   form.append(textNode("p",row.label+" · "+row.state+(row.required?"":" · previously mapped"),"font-bold"));
   if(!row.basis){unavailable=true;continue;}
   const classification=field("Subject classification",row.classification,80),reportLabel=field("Reporting subject label",row.reportLabel,160);subjectFields.push({row,classification,reportLabel});
  }
  if(mapping.issues.length)for(const issue of mapping.issues)form.append(textNode("p",issue,"sr-muted"));
  if(unavailable)form.append(textNode("p","A mapped catalog record is unavailable. Reconcile it before changing the mapping.","sr-muted"));
  if(canEdit){
   const confirmLabel=document.createElement("label");confirmLabel.className="text-sm font-bold flex gap-2 items-start";
   const check=document.createElement("input");check.type="checkbox";check.required=true;confirmLabel.append(check,document.createTextNode("I reviewed the applicable template, source reference, page settings, reporting labels and required signatory slots for this school-wide scope."));form.append(confirmLabel);
   const save=textNode("button","Save reviewed mapping","sr-btn");save.type="submit";save.disabled=unavailable||!periodFields.length||!subjectFields.length;form.append(save);
   const notice=textNode("p","","sr-muted");notice.setAttribute("role","status");form.append(notice);
   form.addEventListener("submit",event=>{
    event.preventDefault();if(saving||unavailable||!academicData||!form.reportValidity())return;
    if(!confirm("Save this school-wide reporting mapping for the selected year, program, grade and form?"))return;
    const run=academicRun,personId=current?.person.personId,schoolId=picker.scope.current.schoolId;
    const source=Object.fromEntries(Object.entries(sourceFields).map(([k,n])=>[k,n.value.trim()]));
    if(Object.values(source).some(Boolean)&&(!Object.values(source).every(Boolean)||source.reviewReason.length<12)){notice.textContent="Complete the form source fields and a review reason of at least 12 characters, or leave all source fields empty.";return;}
    const slotLabels=signatories.value.split(/\r?\n/).map(v=>v.trim()).filter(Boolean),adviserLabel=adviserSlot.value.trim();
    if(adviserLabel&&!slotLabels.includes(adviserLabel)){notice.textContent="The adviser slot must exactly match one configured signatory label.";return;}
    const details={mode:mapping.mode,yearId:mapping.yearId,programId:mapping.programId,gradeLevel:mapping.gradeLevel,templateReference:template.value.trim(),expectedRevision:mapping.revision,confirmTemplateReviewed:check.checked,signatoryRequirements:slotLabels,adviserSlots:adviserLabel?[adviserLabel]:[],confirmSignatoryRequirementsReviewed:check.checked,
     templateSource:Object.values(source).some(Boolean)?source:null,confirmTemplateSourceReviewed:check.checked,
     workingPrintLayout:paper.value?{paperSize:paper.value,orientation:orientation.value,margins:Object.fromEntries(Object.entries(margins).map(([k,n])=>[k,Number(n.value)]))}:null,confirmWorkingPrintLayoutReviewed:check.checked,
     periodEntries:periodFields.map(({row,slot})=>({termId:row.termId,basis:row.basis,slot:slot.value.trim()})),subjectEntries:subjectFields.map(({row,classification,reportLabel})=>({subjectId:row.subjectId,basis:row.basis,classification:classification.value.trim(),reportLabel:reportLabel.value.trim()}))};
    void(async()=>{
     setSaving(true,"Saving school reporting mapping…");let refresh=false;
     try{
      const result=await perform("save_academic_form_mapping",details);
      if(run!==academicRun||personId!==current?.person.personId)return;
      if(result.schoolId!==schoolId||result.mode!==details.mode||result.yearId!==details.yearId||result.programId!==details.programId||result.gradeLevel!==details.gradeLevel)throw Error("Unexpected reporting scope.");
      refresh=true;
     }catch(error){if(run===academicRun){notice.textContent=(error?.message||"Mapping save could not be confirmed.")+" Prepare data again before retrying.";}}
     finally{setSaving(false);if(run===academicRun){if(refresh)get("sr-academic-form").requestSubmit();else{resetAcademic();get("sr-academic-status").textContent="Mapping save was not confirmed. Prepare the packet again before exporting.";}}}
    })();
   });
  }else form.append(textNode("p","Only an authorized School Administrator can change this school-wide mapping.","sr-muted"));
  panel.append(form);renderSignatoryDesignations(panel,mapping,data,canEdit);host.append(panel);
 }
 if(!data.mappings?.length)host.append(textNode("p","No supported form mapping scope is available.","sr-muted"));
}
function renderAcademicAggregation(data){
 const host=get("sr-academic-aggregation");host.replaceChildren();
 const canEdit=picker.scope.current?.roles?.includes("school_admin")&&!picker.scope.current?.platformOverride;
 for(const group of data.academicResults||[]){
  const panel=document.createElement("section");panel.className="sr-card grid gap-2";
  panel.append(textNode("h4","Grade "+group.gradeLevel+" · "+group.yearId+" · "+group.programId,"font-bold"),
   textNode("p","Working previews only. Shared by SF9 and SF10; released Class Record grades remain unchanged.","sr-muted"));
  for(const avg of group.averages)panel.append(textNode("p",avg.label+" general average: "+(avg.grade===null?"Review required":String(avg.grade))+" · "+avg.subjectCount+" included results","font-bold"));
  const detail=document.createElement("details");detail.append(textNode("summary","Subject result previews ("+group.results.length+")","font-bold"));
  for(const result of group.results){
   const label=result.periodId?group.candidateTerms.find(term=>term.termId===result.periodId)?.label||result.periodId:"Annual";
   const item=document.createElement("div");item.className="sr-row";
   item.append(textNode("strong",result.label+" · "+label+" · "+(result.grade===null?"Review required":String(result.grade))),
    textNode("p",(result.includeInAverage?"Included in average":"Excluded from average")+" · "+result.sources.map(source=>source.finalGrade+" (r"+source.releasedRevision+")").join(" · "),"sr-muted"));detail.append(item);
  }
  if(group.results.length)panel.append(detail);
  for(const issue of group.issues)panel.append(textNode("p",issue,"sr-muted"));
  const configuration=document.createElement("details");configuration.className="sr-card";
  configuration.append(textNode("summary","Shared aggregation policy · "+(group.policy.revision?"revision "+group.policy.revision:"not configured"),"font-bold"));
  const form=document.createElement("form");form.className="grid gap-2 mt-2";
  function field(parent,name,control){
   const wrap=document.createElement("label");wrap.className="text-sm font-bold";control.className="sr-input mt-1";wrap.append(document.createTextNode(name),control);parent.append(wrap);return control;
  }
  const reference=document.createElement("input");reference.maxLength=240;reference.required=true;reference.value=group.policy.reference;reference.readOnly=!canEdit;field(form,"Reviewed computation policy reference",reference);
  function select(parent,name,choices,value){
   const control=document.createElement("select");control.required=true;control.disabled=!canEdit;control.append(new Option("Choose after review",""));
   for(const [key,title] of choices)control.append(new Option(title,key));control.value=value??"";return field(parent,name,control);
  }
  const mode=select(form,"Result and average scope",[["annual","Annual · equal mean of required periods"],["by_period","Separate result and average per period"]],group.policy.summaryMode);
  const rounding=[["whole","Nearest whole number (half up)"],["two_decimals","Two decimal places (half up)"]];
  const subjectRounding=select(form,"Subject result rounding",rounding,group.policy.subjectRounding),averageRounding=select(form,"General average rounding",rounding,group.policy.averageRounding);
  form.append(textNode("p","Equal-weight released period grades and equally weighted included, rounded subject results. Other computation methods require a reviewed implementation. Missing grades are never counted as zero.","sr-muted"));
  const fields=[];let unavailable=false;
  for(const candidate of group.candidates){
   const section=document.createElement("fieldset");section.className="sr-card grid gap-2";section.append(textNode("legend",candidate.label+" · "+candidate.state,"font-bold"));
   if(!candidate.basis){unavailable=true;section.append(textNode("p","Catalog record unavailable.","sr-muted"));form.append(section);continue;}
   const applicability=select(section,"Applicability",[["required","Required for all learners in scope"],["enrolled_only","Only if enrolled / elected"]],candidate.rule?.applicability);
   const average=select(section,"General average",[["include","Include"],["exclude","Exclude"]],candidate.rule?candidate.rule.includeInAverage?"include":"exclude":"");
   section.append(textNode("p","Required reporting periods","font-bold"));
   const selected=new Set((candidate.rule?.terms||[]).map(term=>term.termId)),checks=[];
   for(const term of group.candidateTerms){
    const wrap=document.createElement("label"),check=document.createElement("input");wrap.className="flex gap-2 items-start text-sm";check.type="checkbox";check.checked=selected.has(term.termId);check.disabled=!canEdit||!term.basis;
    if(!term.basis&&check.checked)unavailable=true;
    wrap.append(check,document.createTextNode(term.label+(term.basis?"":" · unavailable")));section.append(wrap);checks.push({term,check});
   }
   fields.push({candidate,applicability,average,checks});form.append(section);
  }
  if(canEdit){
   const confirmLabel=document.createElement("label"),check=document.createElement("input");confirmLabel.className="text-sm font-bold flex gap-2 items-start";check.type="checkbox";check.required=true;
   confirmLabel.append(check,document.createTextNode("I reviewed these school-wide subject requirements, reporting periods and computation rules."));form.append(confirmLabel);
   const save=textNode("button","Save reviewed aggregation policy","sr-btn");save.type="submit";save.disabled=unavailable||!fields.length||!group.candidateTerms.length;form.append(save);
   const notice=textNode("p","","sr-muted");notice.setAttribute("role","status");form.append(notice);
   form.addEventListener("submit",event=>{
    event.preventDefault();if(saving||unavailable||!academicData||!form.reportValidity())return;
    if(fields.some(field=>!field.checks.some(item=>item.check.checked&&item.term.basis))){notice.textContent="Choose at least one reporting period for every subject.";return;}
    if(!confirm("Save this computation policy shared by SF9 and SF10 for this school-wide year, program and grade?"))return;
    const run=academicRun,personId=current?.person.personId,schoolId=picker.scope.current.schoolId;
    const details={yearId:group.yearId,programId:group.programId,gradeLevel:group.gradeLevel,reference:reference.value.trim(),summaryMode:mode.value,subjectRounding:subjectRounding.value,averageRounding:averageRounding.value,expectedRevision:group.policy.revision,confirmPolicyReviewed:check.checked,
     rules:fields.map(({candidate,applicability,average,checks})=>({subjectId:candidate.subjectId,subjectBasis:candidate.basis,applicability:applicability.value,includeInAverage:average.value==="include",terms:checks.filter(item=>item.check.checked).map(({term})=>({termId:term.termId,basis:term.basis}))}))};
    void(async()=>{
     setSaving(true,"Saving reviewed academic computation policy…");let refresh=false,problem="";
     try{const result=await perform("save_academic_result_policy",details);if(run!==academicRun||personId!==current?.person.personId)return;
      if(result.schoolId!==schoolId||result.yearId!==details.yearId||result.programId!==details.programId||result.gradeLevel!==details.gradeLevel)throw Error("Unexpected academic result scope.");refresh=true;
     }catch(error){problem=error?.message||"Policy save could not be confirmed.";}
     finally{setSaving(false);if(run===academicRun){if(refresh)get("sr-academic-form").requestSubmit();else{resetAcademic();get("sr-academic-status").textContent=problem+" Prepare data again before retrying.";}}}
    })();
   });
  }else form.append(textNode("p","Only an actual School Administrator can change the shared computation policy.","sr-muted"));
  configuration.append(form);panel.append(configuration);host.append(panel);
 }
 if(!data.academicResults?.length)host.append(textNode("p","No supported academic result scope is available.","sr-muted"));
}
async function academicOptions(){
  if(!current)return;const mode=get("sr-academic-mode").value,select=get("sr-academic-year"),prior=select.value,personId=current.person.personId;select.replaceChildren(new Option(mode==="sf9"?"Choose academic year":"All school years",""));select.required=mode==="sf9";resetAcademic();const run=academicRun;
  get("sr-academic-status").textContent="Loading academic years…";
  try{const result=await perform("academic_record_years",{personId});if(run!==academicRun||current?.person.personId!==personId)return;const years=new Map((result.items||[]).map(row=>[row.yearId,row.label]));for(const [id,label] of years)select.append(new Option(label,id));if(years.has(prior))select.value=prior;else if(mode==="sf9"&&years.size===1)select.value=years.keys().next().value;get("sr-academic-status").textContent="";}catch(error){if(run===academicRun)get("sr-academic-status").textContent=error?.message||"Academic years unavailable.";}
}
function clearAcademicRequest(){
 academicRequestContext=null;get("sr-academic-mode").disabled=false;get("sr-academic-year").disabled=false;
}
async function openAcademicRequest(request){
 if(!current||saving||picker.scope.current?.platformOverride||!picker.scope.current?.roles.includes("registrar"))return;
 const mode=request.type==="report_card"?"sf9":request.type==="transcript_of_records"?"sf10":null;
 if(!mode||!["in_review","ready","released"].includes(request.status)||!Number.isSafeInteger(request.revision))return;
 const owner={requestId:request.requestId,revision:request.revision,personId:current.person.personId,schoolId:picker.scope.current.schoolId,mode};
 academicRequestContext=owner;get("sr-academic-mode").value=mode;get("sr-academic-year").value="";
 get("sr-academic-dialog").showModal();await academicOptions();
 if(academicRequestContext!==owner)return;
 get("sr-academic-mode").disabled=true;
 if(mode==="sf10"){get("sr-academic-year").value="";get("sr-academic-year").disabled=true;}
 get("sr-academic-status").textContent="Prepare the requested academic evidence. This review does not issue or approve an official form.";
}
async function renderAcademicRequestReview(data,owner,run){
 const host=get("sr-academic-request-review");
 const still=()=>academicRequestContext===owner&&academicData===data&&academicRun===run&&current?.person.personId===owner.personId&&picker.scope.current?.schoolId===owner.schoolId&&get("sr-academic-dialog").open;
 if(!still())return;
 host.replaceChildren(textNode("p","Checking the request's evidence history…","sr-muted"));
 try{
  const payload={requestId:owner.requestId,personId:owner.personId,expectedRevision:owner.revision,yearId:data.yearId};
  const review=await perform("review_academic_document_evidence",payload);
  if(!still())return;
  if(review?.schoolId!==owner.schoolId||review.personId!==owner.personId||review.requestId!==owner.requestId||review.requestRevision!==owner.revision||review.mode!==owner.mode||review.yearId!==data.yearId||review.packetFingerprint!==data.packetFingerprint||review.canIssue!==false||review.officialFormReady!==false||!Array.isArray(review.history)||!Array.isArray(review.blockers)||!Array.isArray(review.remainingReview))throw Error("Request or academic evidence changed. Refresh before review.");
  host.replaceChildren(textNode("h3","Document request evidence review","font-bold"),textNode("p",review.evidenceReviewState.replaceAll("_"," ")+" · No official form issuance","sr-muted"));
  if(review.externalReleaseReference)host.append(textNode("p","External release reference: "+review.externalReleaseReference+" (recorded only; not verified as an Adminerva-issued form).","sr-muted"));
  for(const issue of [...review.blockers,...review.remainingReview])host.append(textNode("p",issue,"sr-muted"));
  for(const item of review.history)host.append(textNode("p","Review revision "+item.revision+" · "+(item.yearId||"All years")+" · "+item.state.replaceAll("_"," ")+" · "+fmt(item.createdAt)+" · "+item.reason,"sr-muted"));
  if(review.evidenceReviewState==="different_scope"){host.append(textNode("p","Choose the previously reviewed year. A different year requires a separate request.","sr-muted"));return;}
  if(review.requestStatus!=="in_review"||review.evidenceReviewState==="current_evidence_review")return;
  const reason=document.createElement("textarea");reason.className="sr-input";reason.maxLength=500;reason.placeholder="Evidence review reason (at least 12 characters)";reason.setAttribute("aria-label","Evidence review reason");
  const confirm=document.createElement("input");confirm.type="checkbox";
  const label=document.createElement("label");label.append(confirm,textNode("span"," I reviewed the current evidence and outstanding form requirements."));
  const control=button("Record evidence review",{tone:"secondary",onClick:()=>void(async()=>{
   if(!still()||saving||!confirm.checked||reason.value.trim().length<12){if(still())get("sr-academic-status").textContent="Confirm review and enter an evidence review reason.";return;}
   setSaving(true,"Recording academic evidence review…");
   let saved=false;
   try{
    const receipt=await perform("record_academic_document_evidence_review",{...payload,expectedPacketFingerprint:data.packetFingerprint,confirmReviewed:true,reason:reason.value.trim()});
    if(!still())return;
    if(receipt?.schoolId!==owner.schoolId||receipt.personId!==owner.personId||receipt.requestId!==owner.requestId||receipt.requestRevision!==owner.revision+1||receipt.packetFingerprint!==data.packetFingerprint||receipt.state!=="evidence_reviewed"||receipt.canIssue!==false)throw Error("Evidence review receipt not verified.");
    saved=true;clearAcademicRequest();resetAcademic();get("sr-academic-dialog").close();
   }catch(error){if(still()){resetAcademic();get("sr-academic-status").textContent=(error?.message||"Review not confirmed.")+" Close and refresh the request before retrying.";}}
   finally{setSaving(false);if(saved){await openStudent(owner.personId,{force:true});status.textContent="Evidence review recorded; no official form issued.";}}
  })()});
  host.append(reason,label,control);
 }catch(error){if(still())host.replaceChildren(textNode("p",error?.message||"Evidence review unavailable.","sr-muted"));}
}
get("sr-academic-prepare").addEventListener("click",()=>{if(!current||saving)return;clearAcademicRequest();academicOptions();get("sr-academic-dialog").showModal();});
get("sr-academic-mode").addEventListener("change",academicOptions);get("sr-academic-year").addEventListener("change",resetAcademic);
get("sr-academic-close").addEventListener("click",()=>{if(saving)return;clearAcademicRequest();resetAcademic();get("sr-academic-dialog").close();});
get("sr-academic-dialog").addEventListener("cancel",event=>{if(saving){event.preventDefault();return;}clearAcademicRequest();resetAcademic();});
get("sr-academic-form").addEventListener("submit",event=>{
  event.preventDefault();if(!current||saving||!event.currentTarget.reportValidity())return;
  resetAcademic();const run=academicRun,personId=current.person.personId,mode=get("sr-academic-mode").value,yearId=get("sr-academic-year").value;
  get("sr-academic-status").textContent="Checking released academic records…";
  void (async()=>{try{
    const data=await perform("academic_record_packet",{personId,mode,yearId});
    if(run!==academicRun||current?.person.personId!==personId)return;
    if(data?.schoolId!==picker.scope.current?.schoolId||data.personId!==personId||data.mode!==mode||data.yearId!==(yearId||null)||data.officialForm!==false||!/^[a-f0-9]{64}$/.test(data.packetFingerprint||"")||!Array.isArray(data.rows)||!Array.isArray(data.blockers))throw Error("Academic packet scope could not be verified. Refresh before exporting.");
    if(academicRequestContext&&(academicRequestContext.personId!==personId||academicRequestContext.mode!==mode||mode==="sf10"&&yearId))throw Error("Academic request scope changed.");
    academicData=data;get("sr-academic-status").textContent=data.rows.length+" class results · "+(data.completeWithinScope?"No evidence blockers in selected scope":"Review missing evidence")+" · Working data only";
    for(const issue of data.blockers)get("sr-academic-blockers").append(textNode("p",issue,"sr-muted"));
    const coverage=get("sr-academic-periods"),readiness=get("sr-academic-readiness");
    for(const group of data.periods?.groups||[]){
      const section=document.createElement("div");section.className="sr-card grid gap-2";
      const sample=data.rows.find(row=>row.yearId===group.yearId&&group.periods.some(period=>period.termId===row.termId));
      section.append(textNode("strong",[sample?.yearName||group.yearId,"Grade "+(group.gradeLevel||"not recorded"),group.formFamily.replaceAll("_"," ")].join(" · ")));
      for(const period of group.periods){
        const line=document.createElement("div");line.className="sr-row";
        line.append(textNode("strong",period.label),textNode("p",period.periodType+" "+period.sequence+" · "+period.releasedCount+"/"+period.classResultCount+" released · "+period.state.replaceAll("_"," "),"sr-muted"));section.append(line);
      }
      coverage.append(section);
    }
    renderAcademicMappings(data);
    renderAcademicAggregation(data);
    if(data.readiness){
      readiness.append(textNode("p",data.readiness.aggregationPreviewComplete?"Derived subject and average previews are available for the selected scope.":"Academic result computation requires additional review.","sr-muted"));
      readiness.append(textNode("p",data.readiness.mappingReviewComplete?"School-reviewed mapping covers this packet.":"School reporting mapping requires review.","sr-muted"));
      readiness.append(textNode("strong",data.readiness.sourceAndCoverageReady?"Source and period coverage checks satisfied":"Review required before form preparation"));
      for(const issue of [...data.readiness.blockers,...(data.readiness.identityIssues||[]),...(data.readiness.progressionIssues||[]),...(data.readiness.deliberationIssues||[]),...(data.readiness.signatoryIssues||[]),...(data.readiness.templateSourceIssues||[])])readiness.append(textNode("p",issue,"sr-muted"));
      readiness.append(textNode("p","Applicable form sources: "+(data.readiness.templateSourceReviewsRecorded?"school review recorded; statutory template not authenticated":"school source review required"),"sr-muted"));
      readiness.append(textNode("p","Working-draft page settings: "+String(data.readiness.workingPrintLayoutState||"unavailable").replaceAll("_"," ")+" · official template not verified","sr-muted"));
      readiness.append(textNode("p","Signatory requirements: "+(data.readiness.signatoryRequirementsRecorded?"recorded":"require institutional review")+" · staff designations "+(data.readiness.signatoryDesignationsCurrent?"current":"require review")+" · signing authority not verified","sr-muted"));
      readiness.append(textNode("p","Legal identity: "+(data.readiness.identityFieldsAvailable?"verified name and recorded identity fields available":"requires review"),"sr-muted"));
      if(data.identity?.legalName){const n=data.identity.legalName;readiness.append(textNode("p","Verified legal name: "+[n.familyName,n.givenName,n.middleName,n.suffix].filter(Boolean).join(" · "),"sr-muted"));}
      readiness.append(textNode("p","Attendance and conduct: "+String(data.readiness.deliberationContextState||"unavailable").replaceAll("_"," "),"sr-muted"));
      for(const row of data.deliberationContext||[]){
        const card=document.createElement("section");card.className="sr-row";
        card.append(textNode("strong","Registration "+row.registrationId+" · "+String(row.state).replaceAll("_"," ")));
        if(row.state==="closed_review_context"){
          card.append(textNode("p","Historical closure r"+row.closedRevision+" · student review r"+row.reviewRevision,"sr-muted"));
          if(row.attendance)card.append(textNode("p","Reviewed attendance through "+(row.attendanceThrough||"unknown date")+": "+["present","late","absent","excused","unmarked","notOnSavedRoster"].map(k=>k+": "+(row.attendance[k]??"unavailable")).join(" · "),"sr-muted"));
          else card.append(textNode("p","Attendance summary unavailable; not zero.","sr-muted"));
          if(row.conduct)card.append(textNode("p","Approved historical conduct r"+row.conduct.revision+": "+(row.conduct.grade!=null?row.conduct.grade+" · "+row.conduct.letter:row.conduct.ratings.map(r=>r.value+": "+r.rating).join(" · ")),"sr-muted"));
          else card.append(textNode("p","Approved conduct unavailable.","sr-muted"));
        }
        readiness.append(card);
      }
      for(const row of data.progression||[])readiness.append(textNode("p","Registration "+row.registrationId+" · "+(row.outcome||row.state.replaceAll("_"," ")),"sr-muted"));
      readiness.append(textNode("p","Official form not ready. Remaining checks: "+data.readiness.remainingReview.join("; ")+".","sr-muted"));
    }
    for(const row of data.rows){
      const line=document.createElement("div");line.className="sr-row";line.append(textNode("strong",row.subjectName||row.subjectId||"Unknown subject"),
        textNode("p",[row.yearName,row.termName,row.sectionName,row.state==="released"?"Grade "+row.finalGrade+" · r"+row.releasedRevision:row.state.replaceAll("_"," ")].filter(Boolean).join(" · "),"sr-muted"));
      get("sr-academic-results").append(line);
    }
    if(data.externalRecords?.length){get("sr-academic-results").append(textNode("h3","Verified previous-school records","font-bold"));for(const item of data.externalRecords){const line=document.createElement("div");line.className="sr-row";line.append(textNode("strong",item.sourceSchool),textNode("p",[item.schoolYear,item.gradeLevel,item.period,item.results.map(row=>row.subject+": "+row.result).join(" · ")].join(" · "),"sr-muted"));get("sr-academic-results").append(line);}}
    get("sr-academic-export").disabled=!data.rows.length&&!data.externalRecords?.length;
    get("sr-academic-print").disabled=get("sr-academic-export").disabled;
    if(academicRequestContext)void renderAcademicRequestReview(data,academicRequestContext,run);
    for(const item of data.registrationCoverage||[]){
      const line=document.createElement("div");line.className="sr-row";
      line.append(textNode("strong","Registration "+item.registrationId),textNode("p",item.releasedCount+" released / "+item.linkedCount+" linked · recorded minimum "+(item.expectedCount??"unknown"),"sr-muted"));get("sr-academic-registration-coverage").append(line);
    }
  }catch(error){if(run===academicRun)get("sr-academic-status").textContent=error?.message||"Academic data unavailable.";}})();
});
let academicPrintReceipt=null;
let academicPrintStyle=null;
function workingPageRule(layout){
 if(!layout)return "";
 const size={a4:"A4",letter:"letter",legal:"legal"}[layout.paperSize];
 const margins=["top","right","bottom","left"].map(k=>layout.margins?.[k]);
 if(!size||!["portrait","landscape"].includes(layout.orientation)||margins.some(v=>typeof v!=="number"||!Number.isFinite(v)||v<5||v>40||Math.abs(Math.round(v*10)-v*10)>1e-8))throw Error("Working-draft page settings require review.");
 return "@page { size: "+size+" "+layout.orientation+"; margin: "+margins.map(v=>v+"mm").join(" ")+"; }";
}
function clearAcademicPrint(){
  academicPrintStyle?.remove();academicPrintStyle=null;
  academicPrintReceipt=null;get("sr-academic-print-sheet").replaceChildren();document.body.removeAttribute("data-academic-print");
}
window.addEventListener("afterprint",clearAcademicPrint);
window.addEventListener("pagehide",clearAcademicPrint);
window.addEventListener("beforeprint",()=>{
  if(academicPrintReceipt&&!academicPrintReceipt.stillCurrent())
    get("sr-academic-print-sheet").replaceChildren(textNode("p","Academic draft context expired. Nothing to print."));
});
let academicExportBusy=false;
async function verifyAcademicExport(data,receipt){
 const fresh=await perform("academic_record_packet",{personId:data.personId,mode:data.mode,yearId:data.yearId||""});
 if(!receipt.stillCurrent())throw Error("Academic draft context changed.");
 if(fresh?.schoolId!==data.schoolId||fresh.personId!==data.personId||fresh.mode!==data.mode||fresh.yearId!==data.yearId||fresh.officialForm!==false||
    !/^[a-f0-9]{64}$/.test(data.packetFingerprint||"")||fresh.packetFingerprint!==data.packetFingerprint){
   resetAcademic();throw Error("Academic evidence changed. Prepare a fresh working draft before exporting.");
 }
}
get("sr-academic-print").addEventListener("click",async()=>{
  if(!academicData||academicExportBusy||saving||!current||!get("sr-academic-dialog").open||(!academicData.rows.length&&!academicData.externalRecords?.length))return;
  const node=get("sr-academic-status");
  if(["android","ios"].includes(window.adminervaClient?.kind)){node.textContent="Print from the browser. Working CSV export is available in this app.";return;}
  academicExportBusy=true;
  try{
    clearAcademicPrint();
    const data=academicData,receipt=registrarExportScope(()=>[academicRun,academicData,get("sr-academic-dialog").open,get("sr-academic-mode").value,get("sr-academic-year").value]);
    node.textContent="Rechecking current academic evidence…";
    await verifyAcademicExport(data,receipt);
    if(!receipt.stillCurrent())return;
    const sheet=get("sr-academic-print-sheet");
    const heading=text=>sheet.append(textNode("h2",text)),line=text=>sheet.append(textNode("p",text));
    const table=(columns,rows)=>{
      const element=document.createElement("table"),thead=document.createElement("thead"),tr=document.createElement("tr"),tbody=document.createElement("tbody");
      for(const label of columns)tr.append(textNode("th",label));thead.append(tr);element.append(thead);
      for(const values of rows){const r=document.createElement("tr");for(const value of values)r.append(textNode("td",String(value??"—")));tbody.append(r);}
      element.append(tbody);sheet.append(element);
    };
    sheet.append(textNode("h1",(data.mode==="sf9"?"SF9 progress report":"SF10 permanent academic record")+" — working draft"));
    line("NOT AN OFFICIAL SCHOOL FORM · NOT VALID FOR RELEASE");
    line("School: "+data.schoolId+" · Student: "+data.studentName+" · Student number: "+(data.studentNumber||"Not recorded"));
    line("Scope: "+(data.yearId||"All local school years")+" · Prepared: "+fmt(data.generatedAt));
    line("Working evidence fingerprint: "+data.packetFingerprint+" · Not an issuance reference");
    line("Diagnostic evidence only. No signature, certification, statutory layout or approval is implied.");
    const layout=data.readiness?.workingPrintLayout,pageRule=workingPageRule(layout);
    line(layout?"Working page settings: "+layout.paperSize.toUpperCase()+" · "+layout.orientation+" · "+["top","right","bottom","left"].map(k=>layout.margins[k]).join("/")+" mm margins":"Working page settings: browser default (no single reviewed layout for this scope).");
    if(data.identity?.legalName){const n=data.identity.legalName;line("Verified legal name parts: "+[n.familyName,n.givenName,n.middleName,n.suffix].filter(Boolean).join(" · "));}
    line("Identity field review: "+(data.readiness?.identityFieldsAvailable?"available":"requires review"));
    if(data.mode==="sf10"&&data.yearId)line("Selected-year extract only — not a complete permanent record.");
    heading("Academic evidence review");
    line(data.completeWithinScope?"No source blockers reported in this scope; official readiness is not established.":"Source evidence requires reconciliation.");
    for(const issue of [...new Set([...(data.blockers||[]),...(data.readiness?.blockers||[]),...(data.readiness?.identityIssues||[]),...(data.readiness?.progressionIssues||[]),...(data.readiness?.deliberationIssues||[]),...(data.readiness?.signatoryIssues||[]),...(data.readiness?.templateSourceIssues||[]),...(data.readiness?.mappingIssues||[])])])line("REVIEW: "+issue);
    heading("Registration coverage");
    table(["Registration","Period","Recorded minimum","Linked classes","Released results"],(data.registrationCoverage||[]).map(r=>[r.registrationId,r.termId,r.expectedCount,r.linkedCount,r.releasedCount]));
    heading("School-reviewed form sources — not statutory verification");
    table(["Form scope","Issuing authority","Version","Source reference"],(data.mappings||[]).map(r=>[r.mode+" / "+r.yearId+" / Grade "+r.gradeLevel,r.templateSource?.issuingAuthority||"Not recorded",r.templateSource?.version||"Not recorded",r.templateSource?.sourceReference||"Not recorded"]));
    heading("Template signatory requirements — not authorization");
    table(["Form scope","Required roles","Designation status","Authority"],(data.mappings||[]).map(r=>[r.mode+" / "+r.yearId+" / Grade "+r.gradeLevel,(r.signatoryRequirements||[]).join("; ")||"Not recorded",r.signatoryDesignationState||"Not reviewed","Not verified"]));
    heading("Current adviser candidates — not historical signatories or signing authority");
    table(["Form scope","Slot","Current candidate","Evidence state"],(data.mappings||[]).flatMap(r=>(r.adviserSignatories||[]).map(a=>[r.mode+" / "+r.yearId+" / Grade "+r.gradeLevel,a.slot,a.displayName||"Unavailable",a.state])));
    heading("Historical deliberation context — not current official attendance or conduct");
    table(["Registration","Closure / review","Reviewed attendance","Reviewed conduct","Status"],(data.deliberationContext||[]).map(r=>[r.registrationId,r.closedRevision?"r"+r.closedRevision+" / r"+r.reviewRevision:"—",r.attendance?["present","late","absent","excused","unmarked","notOnSavedRoster"].map(k=>k+": "+(r.attendance[k]??"unavailable")).join("; "):"Unavailable",r.conduct?(r.conduct.grade!=null?r.conduct.grade+" / "+r.conduct.letter:r.conduct.ratings.map(x=>x.value+": "+x.rating).join("; ")):"Unavailable",r.state]));
    heading("Recorded progression context (not a new academic decision)");
    table(["Registration","Outcome","Evidence state"],(data.progression||[]).map(r=>[r.registrationId,r.outcome||"—",r.state]));
    heading("Released class evidence");
    table(["Year / period","Subject","Section","Grade","Release revision","Status"],data.rows.map(r=>[[r.yearName,r.termName].filter(Boolean).join(" / "),r.subjectName||r.subjectId,r.sectionName,r.state==="released"?r.finalGrade:null,r.releasedRevision,r.state]));
    for(const group of data.academicResults||[]){
      heading("Derived preview · "+group.yearId+" / Grade "+group.gradeLevel);
      table(["Subject","Period","Preview grade","Status"],group.results.map(r=>[r.label,r.periodId||"Annual",r.grade,r.state]));
      for(const r of group.averages)line("General average preview · "+r.label+": "+(r.grade??"Review required"));
      for(const issue of group.issues||[])line("REVIEW: "+issue);
    }
    if(data.externalRecords?.length){
      heading("Verified previous-school evidence (as recorded)");
      table(["Source school","Year / period","Subject","Recorded result","Reference"],data.externalRecords.flatMap(r=>r.results.map(v=>[r.sourceSchool,[r.schoolYear,r.period].filter(Boolean).join(" / "),v.subject,v.result,r.sourceReference])));
    }
    heading("Outstanding official review");
    for(const issue of data.readiness?.remainingReview||[])line(issue);
    if(!receipt.stillCurrent()){clearAcademicPrint();return;}
    if(pageRule){academicPrintStyle=document.createElement("style");academicPrintStyle.media="print";academicPrintStyle.textContent=pageRule;document.head.append(academicPrintStyle);}
    academicPrintReceipt=receipt;document.body.setAttribute("data-academic-print","true");
    window.print();
  }catch(error){clearAcademicPrint();node.textContent=error?.message||"Print preparation failed.";}
  finally{academicExportBusy=false;}
});
function csvCell(value){
  let s=String(value??"");if(/^[\s]*[=+@-]/.test(s)||/^[\t\r\n]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"';
}
get("sr-academic-export").addEventListener("click",async()=>{
  if(!academicData||academicExportBusy||saving||!current||!get("sr-academic-dialog").open)return;
  const data=academicData,rows=[["WORKING DATA ONLY — NOT AN OFFICIAL SCHOOL FORM"],["Working evidence fingerprint (not issuance reference)",data.packetFingerprint],["Record type",data.mode,"Student",data.studentName,"Student number",data.studentNumber],["Year","Period","Subject","Section","Final grade","Released revision","Evidence status","Offering ID","Grade record ID"],...data.rows.map(row=>[row.yearName,row.termName,row.subjectName,row.sectionName,row.finalGrade,row.releasedRevision,row.state,row.offeringId,row.gradeRecordId||""]),...data.blockers.map(issue=>["REVIEW",issue]),["PERIOD COVERAGE — NOT AN OFFICIAL FORM MAPPING"],["Year ID","Program ID","Grade level","Form family","Period","Type","Sequence","Registrations","Released results","Class results","Status"],...(data.periods?.groups||[]).flatMap(group=>group.periods.map(period=>[group.yearId,group.programId,group.gradeLevel,group.formFamily,period.label,period.periodType,period.sequence,period.registrationCount,period.releasedCount,period.classResultCount,period.state])),...((data.mappings||[]).flatMap(mapping=>[["SCHOOL-REVIEWED MAPPING — NOT STATUTORY APPROVAL",mapping.mode,mapping.yearId,mapping.programId,mapping.gradeLevel,mapping.templateReference,mapping.revision],...mapping.periodEntries.map(row=>["Period",row.termId,row.label,row.slot,row.state]),...mapping.subjectEntries.map(row=>["Subject",row.subjectId,row.label,row.classification,row.reportLabel,row.state])])),...((data.academicResults||[]).flatMap(group=>[["DERIVED RESULT PREVIEW — NOT OFFICIAL",group.yearId,group.programId,group.gradeLevel,group.policy.reference,group.policy.revision,group.policy.summaryMode,group.policy.subjectRounding,group.policy.averageRounding],...group.results.map(row=>["Subject",row.subjectId,row.label,row.periodId||"Annual",row.grade,row.state,row.includeInAverage]),...group.results.flatMap(row=>row.sources.map(source=>["Source",row.subjectId,source.termId,source.offeringId,source.gradeRecordId,source.releasedRevision,source.sourceDigest,source.finalGrade])),...group.averages.map(row=>["General average",row.periodId||"Annual",row.label,row.grade,row.subjectCount,row.state]),...group.issues.map(issue=>["AGGREGATION REVIEW",issue])])),...(data.readiness?.blockers||[]).map(issue=>["FORM READINESS REVIEW",issue]),...(data.readiness?.remainingReview||[]).map(issue=>["NOT YET VERIFIED",issue]),["SCHOOL-REVIEWED FORM SOURCES — NOT STATUTORY VERIFICATION"],...(data.mappings||[]).map(r=>[r.mode,r.yearId,r.programId,r.gradeLevel,r.templateSource?.issuingAuthority||"",r.templateSource?.version||"",r.templateSource?.sourceReference||"",r.templateSourceState||"source_review_required"]),["CURRENT ADVISER CANDIDATES — NOT HISTORICAL SIGNATORIES OR AUTHORITY"],...(data.mappings||[]).flatMap(r=>(r.adviserSignatories||[]).map(a=>[r.mode,r.yearId,r.programId,r.gradeLevel,a.slot,a.displayName||"",a.sectionId||"",a.grantRevision||"",a.appointmentRevision||"",a.state])),["TEMPLATE SIGNATORY REQUIREMENTS — NOT AUTHORIZATION"],...(data.mappings||[]).map(r=>[r.mode,r.yearId,r.programId,r.gradeLevel,(r.signatoryRequirements||[]).join("; "),"Not verified"]),["HISTORICAL DELIBERATION CONTEXT — NOT OFFICIAL ATTENDANCE OR CONDUCT"],...(data.deliberationContext||[]).map(r=>["Deliberation",r.registrationId,r.closedRevision||"",r.reviewRevision||"",r.state,r.attendanceThrough||"",...["present","late","absent","excused","unmarked","notOnSavedRoster"].map(k=>r.attendance?.[k]??""),r.conduct?.revision||"",r.conduct?.grade??"",r.conduct?.letter||"",r.conduct?.ratings?.map(x=>x.value+": "+x.rating).join("; ")||""]),["PREVIOUS-SCHOOL VERIFIED SOURCE EVIDENCE"],["Source school","Source year","Grade level","Source period","Subject","Result as recorded","Source reference","Evidence revision"],...(data.externalRecords||[]).flatMap(item=>item.results.map(row=>[item.sourceSchool,item.schoolYear,item.gradeLevel,item.period,row.subject,row.result,item.sourceReference,item.revision]))];
  const node=get("sr-academic-status");
  let receipt;
  academicExportBusy=true;
  try{
    receipt=registrarExportScope(()=>[academicRun,academicData,get("sr-academic-dialog").open,get("sr-academic-mode").value,get("sr-academic-year").value]);
    node.textContent="Rechecking current academic evidence…";
    await verifyAcademicExport(data,receipt);
    if(!receipt.stillCurrent())return;
    const blob=new Blob([rows.map(row=>row.map(csvCell).join(",")).join("\r\n")],{type:"text/csv;charset=utf-8"});
    const outcome=await saveSchoolDocument(blob,"academic-record-working-data.csv","csv",receipt);
    if(receipt.stillCurrent())node.textContent=schoolDocumentStatus(outcome)+" Working data only — not an official school form.";
  }catch(error){if(!receipt||receipt.stillCurrent()||!academicData&&current?.person.personId===data.personId)node.textContent=error?.message||"Academic export failed.";}
  finally{academicExportBusy=false;}
});
function closeCertificateSettings(){++settingsRun;certificateSettings=null;get("sr-certificate-settings-form").reset();get("sr-certificate-settings-save").disabled=true;get("sr-certificate-settings-dialog").close();}
async function loadCertificateSettings(){
  if(saving)return;
  const run=++settingsRun,type=get("sr-certificate-type").value;certificateSettings=null;get("sr-certificate-settings-save").disabled=true;get("sr-certificate-settings-status").textContent="Loading…";
  for(const key of ["signatoryName","signatoryTitle","schoolAddress","schoolIdentifier","reason"])get("sr-certificate-settings-form").elements[key].value="";
  try{const data=await perform("get_certificate_template",{type});if(run!==settingsRun)return;certificateSettings=data;
    for(const key of ["signatoryName","signatoryTitle","schoolAddress","schoolIdentifier"])get("sr-certificate-settings-form").elements[key].value=data[key]||"";
    get("sr-certificate-settings-status").textContent=data.revision?"Template revision "+data.revision:"Not configured.";get("sr-certificate-settings-save").disabled=false;
  }catch(error){if(run===settingsRun)get("sr-certificate-settings-status").textContent=error?.message||"Settings unavailable.";}
}
get("sr-certificate-settings").addEventListener("click",()=>{if(!saving){get("sr-certificate-settings-form").reset();get("sr-certificate-settings-dialog").showModal();void loadCertificateSettings();}});
get("sr-certificate-type").addEventListener("change",()=>void loadCertificateSettings());
get("sr-certificate-settings-close").addEventListener("click",()=>{if(!saving)closeCertificateSettings();});
get("sr-certificate-settings-dialog").addEventListener("cancel",event=>{event.preventDefault();if(!saving)closeCertificateSettings();});
get("sr-certificate-settings-form").addEventListener("submit",event=>{
  event.preventDefault();if(saving||!certificateSettings||!event.currentTarget.reportValidity())return;
  const data=Object.fromEntries(new FormData(event.currentTarget)),expectedRevision=certificateSettings.revision;
  void (async()=>{setSaving(true,"Saving certificate settings…");try{certificateSettings=await perform("save_certificate_template",{...data,expectedRevision});
    get("sr-certificate-settings-form").elements.reason.value="";get("sr-certificate-settings-status").textContent="Saved · revision "+certificateSettings.revision;
  }catch(error){get("sr-certificate-settings-status").textContent=error?.message||"Settings save failed.";}finally{setSaving(false);}})();
});
function certificatePreview(data){
  const host=get("sr-certificate-preview");host.replaceChildren();const c=data?.certificate;
  if(!c)return;
  for(const [tag,value] of [["strong",c.schoolName],["span",c.schoolAddress],["strong",c.title||"Certificate of Enrollment"],["p",c.studentName+" · "+(c.studentNumber||"")],["p",[c.yearName,c.termName,c.programName,c.sectionName].join(" · ")],["p","Purpose: "+c.purpose],["p",c.signatoryName+" · "+c.signatoryTitle],["p",data.reference||"DRAFT — not issued"],["p","Requires authorized signature. Digital signature not provided."]])if(value)host.append(textNode(tag,value,tag==="p"?"sr-muted":""));
}
function renderCertificate(){
  const data=certificateData?.data;certificatePreview(data);
  const state=data?.state||"",editable=["in_review","ready"].includes(state);
  get("sr-certificate-prepare-form").hidden=!editable;
  const type=data?.type||certificateData?.type;get("sr-good-moral-approval").hidden=type!=="good_moral_certificate"||!editable;
  get("sr-good-moral-state").textContent=data?.attestation?.status==="approved"?"Office approval recorded · "+data.attestation.office+" · "+data.attestation.reference:"Documented office approval required.";
  get("sr-good-moral-attest").hidden=get("sr-certificate-settings").hidden;
  get("sr-good-moral-withdraw").hidden=get("sr-certificate-settings").hidden||data?.attestation?.status!=="approved";
  get("sr-certificate-print").hidden=!data?.certificate||state==="revoked";
  get("sr-certificate-issue").hidden=state!=="ready"||!data?.certificate;
  get("sr-certificate-revoke").hidden=state!=="issued";
  get("sr-certificate-status").textContent=state==="revoked"?"Revoked — no valid institutional release.":state==="issued"?"Issued record · signature must be verified separately.":state==="ready"?"Approved for release.":state==="in_review"?"Prepare or review draft. Mark ready in the request queue.":"";
  const select=get("sr-certificate-registration");select.replaceChildren(new Option("Choose registration",""));
  for(const row of data?.placements||[])select.append(new Option(row.label,row.registrationId));
  if(data?.certificate?.registrationId)select.value=data.certificate.registrationId;else if(data?.placements?.length===1)select.value=data.placements[0].registrationId;
}
function closeCertificate(){++certificateRun;certificateData=null;get("sr-certificate-preview").replaceChildren();get("sr-certificate-registration").replaceChildren();get("sr-certificate-dialog").close();}
async function openCertificate(row,fromQueue=false){
  if(saving||(fromQueue&&(queueBusy||queueError)))return;const run=++certificateRun;
  certificateData={requestId:row.requestId,personId:fromQueue?row.personId:current?.person.personId,fromQueue,type:row.type,data:null};
  get("sr-certificate-title").textContent=row.label||"Institutional certificate";
  get("sr-certificate-preview").replaceChildren();get("sr-certificate-status").textContent="Loading…";
  for(const id of ["sr-certificate-prepare-form","sr-certificate-print","sr-certificate-issue","sr-certificate-revoke"])get(id).hidden=true;
  get("sr-certificate-dialog").showModal();
  try{const data=await perform("get_enrollment_certificate",{requestId:row.requestId});if(run!==certificateRun||!certificateData)return;if(data?.schoolId!==picker.scope.current?.schoolId||data.personId!==certificateData.personId||data.requestId!==certificateData.requestId||data.type!==certificateData.type)throw Error("Certificate context could not be verified. Refresh the request.");certificateData.data=data;renderCertificate();}
  catch(error){if(run===certificateRun)get("sr-certificate-status").textContent=error?.message||"Certificate unavailable.";}
}
get("sr-certificate-close").addEventListener("click",()=>{if(!saving)closeCertificate();});
get("sr-certificate-dialog").addEventListener("cancel",event=>{event.preventDefault();if(!saving)closeCertificate();});
async function refreshCredentialOwner(owner){
  if(owner.fromQueue){await loadRequestQueue({force:true});if(current?.person.personId===owner.personId){current=null;fileHost.hidden=true;get("sr-empty-file").hidden=false;}}
  else await openStudent(owner.personId,{force:true});
}
async function mutateCertificate(action,details){
  if(saving||!certificateData?.data)return;
  const owner=certificateData,requestId=owner.requestId,expectedRevision=owner.data.revision;
  setSaving(true,"Updating certificate…");
  try{
    await perform(action,{requestId,expectedRevision,...details});closeCertificate();
    await refreshCredentialOwner(owner);status.textContent=action==="withdraw_good_moral_attestation"?"Office approval withdrawn. A new approval is required.":action==="record_good_moral_attestation"?"Office approval recorded. Prepare the certificate draft.":action==="prepare_enrollment_certificate"?"Draft prepared. Review and mark ready.":action==="issue_enrollment_certificate"?"Institutional certificate issued. Print unsigned copy for authorized signature.":"Certificate revoked.";
  }catch(error){get("sr-certificate-status").textContent=error?.message||"Certificate update failed.";}finally{setSaving(false);}
}
get("sr-certificate-prepare-form").addEventListener("submit",event=>{event.preventDefault();if(event.currentTarget.reportValidity())void mutateCertificate("prepare_enrollment_certificate",{registrationId:get("sr-certificate-registration").value});});
get("sr-good-moral-attest").addEventListener("click",()=>{
  if(saving||!certificateData?.data)return;const registrationId=get("sr-certificate-registration").value;if(!registrationId){get("sr-certificate-status").textContent="Select an eligible registration first.";return;}
  const office=prompt("Authorized approving office:");if(!office?.trim())return;const reference=prompt("Documented approval reference:");if(!reference?.trim())return;
  const reason=prompt("Confirm review of the authorized office approval (at least 12 characters):");if(reason?.trim().length>=12)void mutateCertificate("record_good_moral_attestation",{registrationId,office:office.trim(),reference:reference.trim(),reason:reason.trim(),confirmSourceReviewed:true});
});
get("sr-good-moral-withdraw").addEventListener("click",()=>{
  if(saving||!certificateData?.data)return;const reason=prompt("Document why the authorized office approval is withdrawn (at least 12 characters).");
  if(reason?.trim().length>=12&&confirm("Withdraw approval and invalidate the current draft?"))void mutateCertificate("withdraw_good_moral_attestation",{reason:reason.trim()});
});
get("sr-certificate-issue").addEventListener("click",()=>{
  if(saving||!certificateData?.data)return;const reason=prompt("Confirm institutional release and record the reason (at least 12 characters).");
  if(reason?.trim().length>=12)void mutateCertificate("issue_enrollment_certificate",{reason:reason.trim(),confirmRelease:true});
});
get("sr-certificate-revoke").addEventListener("click",()=>{
  if(saving||!certificateData?.data)return;const reason=prompt("Record the reason for revocation (at least 12 characters).");
  if(reason?.trim().length>=12&&confirm("Revoke this institutional certificate? Its reference and history will be preserved."))void mutateCertificate("revoke_enrollment_certificate",{reason:reason.trim()});
});
get("sr-certificate-print").addEventListener("click",()=>{
  const data=certificateData?.data,c=data?.certificate;if(!c||saving||data.state==="revoked")return;
  const popup=window.open("","_blank");if(!popup){get("sr-certificate-status").textContent="Allow pop-ups to print the certificate.";return;}
  popup.opener=null;const doc=popup.document;doc.title=c.title||"Certificate of Enrollment";
  const style=doc.createElement("style");style.textContent="body{font:15pt Georgia,serif;margin:18mm;color:#111}header{text-align:center;margin-bottom:38px}h1{font-size:22pt}h2{font-size:18pt}p{line-height:1.6}footer{margin-top:60px}small{font:10pt Arial,sans-serif}";doc.head.append(style);
  const add=(host,tag,value)=>{const node=doc.createElement(tag);node.textContent=value;host.append(node);return node;};
  const header=doc.createElement("header");doc.body.append(header);add(header,"h2",c.schoolName);if(c.schoolAddress)add(header,"small",c.schoolAddress);if(c.schoolIdentifier)add(header,"p",c.schoolIdentifier);
  add(header,"h1",c.title||"Certificate of Enrollment");add(header,"small",data.state==="issued"?"UNSIGNED COPY — AUTHORIZED SIGNATURE REQUIRED":"DRAFT — NOT ISSUED");
  const who=c.studentName+(c.studentNumber?" (Student no. "+c.studentNumber+")":""),scope=c.programName+", "+c.sectionName+", for "+c.termName+" of "+c.yearName;
  const statement=c.type==="graduation_certificate"?"This certifies that "+who+" has a recorded graduation decision in "+scope+".":c.type==="transfer_certificate"?"This certifies that "+who+" has a recorded transfer-out from "+scope+".":c.type==="good_moral_certificate"?"Based on documented approval of "+c.attestationOffice+", this certifies the good moral character of "+who+" for the recorded school placement in "+scope+".":"This certifies that "+who+" is recorded as officially enrolled in "+scope+".";
  add(doc.body,"p",statement);
  add(doc.body,"p","Purpose: "+c.purpose);if(data.reference)add(doc.body,"p","Institutional reference: "+data.reference);
  if(data.issuedAt)add(doc.body,"p","Issued: "+fmt(data.issuedAt));
  const footer=doc.createElement("footer");doc.body.append(footer);add(footer,"p","________________________________");add(footer,"strong",c.signatoryName);add(footer,"p",c.signatoryTitle);
  add(doc.body,"small","No digital signature is attached. Confirm the authorized signature and institutional reference with the issuing school.");
  popup.focus();popup.print();
});
function clearVerify(){++verifyRun;get("sr-certificate-reference").value="";get("sr-certificate-verify-result").replaceChildren();}
get("sr-certificate-verify").addEventListener("click",()=>{if(saving)return;clearVerify();get("sr-certificate-verify-dialog").showModal();});
get("sr-certificate-verify-close").addEventListener("click",()=>{clearVerify();get("sr-certificate-verify-dialog").close();});
get("sr-certificate-verify-dialog").addEventListener("cancel",clearVerify);
get("sr-certificate-verify-form").addEventListener("submit",event=>{
  event.preventDefault();if(!event.currentTarget.reportValidity()||saving)return;const run=++verifyRun,reference=get("sr-certificate-reference").value.trim(),host=get("sr-certificate-verify-result");host.textContent="Checking…";
  void (async()=>{try{const data=await perform("verify_enrollment_certificate",{reference});if(run!==verifyRun)return;host.replaceChildren();host.append(textNode("strong",data.state==="recorded"?"Recorded issuance":data.state==="revoked"?"Revoked":"Reference not found"));if(data.state!=="not_found")host.append(textNode("p",[data.studentName,data.yearName,data.termName,fmt(data.issuedAt)].filter(Boolean).join(" · "),"sr-muted"));host.append(textNode("p","Signature verification remains separate.","sr-muted"));}catch(error){if(run===verifyRun)host.textContent=error?.message||"Verification failed.";}})();
});
function renderFile(data){
  get("sr-admission-docs").replaceChildren();
  current=data;const p=data.person;
  fileHost.hidden=false;get("sr-empty-file").hidden=true;get("sr-student-name").textContent=p.displayName;
  get("sr-student-meta").textContent=p.status+" · directory revision "+p.revision;
  get("sr-student-number").textContent=p.studentNumber||"—";get("sr-birth-date").textContent=p.birthDate||"—";
  get("sr-account-state").textContent=p.accountLinked?"Verified student account linked":
    p.accountResponsibility==="guardian"?"Guardian-managed learner":"Student activation pending";
  const schoolQuery="&schoolId="+encodeURIComponent(picker.scope.current.schoolId);
  get("sr-open-people").hidden=!picker.scope.current.roles.includes("school_admin");
  get("sr-open-people").href="people-access.html?personId="+encodeURIComponent(p.personId)+schoolQuery+"#people";
  get("sr-open-enrollment").hidden=picker.scope.current.enrollmentMode!=="canonical";
  get("sr-open-enrollment").href="school-enrollment.html?personId="+encodeURIComponent(p.personId)+schoolQuery;
  renderGuardians(data);renderRegistrations(data);renderGrades(data);renderRequests(data);renderAudit(data);
  renderHistoryControls();showFileView(fileView);renderStudents();
}
async function openStudent(personId,{force=false,view=null}={}){
  if(saving&&!force)return;
  if(profileDirty&&!force&&!confirm("Discard unsaved profile changes?"))return;
  clearProfile();clearAcademicRequest();resetAcademic();clearReadiness();requestPlacement=null;
  if(current?.person.personId!==personId){fileView="registrations";fileHost.hidden=true;current=null;}
  historyBusy=false;const run=++fileRun;status.textContent="Loading student record…";
  try{
    const data=await perform("student_file",{personId});
    if(run!==fileRun)return;
    if(data?.person?.personId!==personId)throw Error("Student record identity could not be verified.");
    if(view==="profile")fileView="profile";
    renderFile(data);setUrlPerson(personId);
    status.textContent=data.person.displayName+" · Record loaded.";
  }catch(error){
    if(run===fileRun){fileHost.hidden=true;get("sr-empty-file").hidden=false;current=null;status.textContent=error?.message||"Student record could not be loaded.";}
  }
}

function openGuardian(guardian=null){
  if(!current||saving)return;
  guardianChange=guardian;
  const dialog=get("sr-guardian-dialog"),form=get("sr-guardian-form");form.reset();
  form.elements.relationshipId.value=guardian?.relationshipId||"";
  form.elements.expectedRelationshipRevision.value=guardian?.revision||"";
  form.elements.expectedContactRevision.value=guardian?.contactRevision||"";
  form.elements.displayName.value=guardian?.displayName||"";
  form.elements.email.value=guardian?.email||"";
  form.elements.email.readOnly=Boolean(guardian);
  form.elements.mobile.value=guardian?.mobile||"";
  form.elements.relationship.value=guardian?.relationship||"";
  form.elements.isPrimary.checked=guardian?.isPrimary===true;
  get("sr-guardian-title").textContent=guardian?"Edit guardian":"Add guardian";
  get("sr-guardian-target").textContent=current.person.displayName;
  get("sr-guardian-help").textContent=guardian
    ?"Guardian email is the canonical contact identity and cannot be changed in-place. Add a separate guardian relationship for a new email."
    :"If this email already belongs to a guardian contact in the school, Adminerva reuses that canonical contact instead of overwriting it.";
  dialog.showModal();
}
function closeGuardian(){
  if(saving)return;guardianChange=null;get("sr-guardian-dialog").close();
}
get("sr-guardian-close").addEventListener("click",closeGuardian);
get("sr-add-guardian").addEventListener("click",()=>openGuardian());
get("sr-guardian-dialog").addEventListener("cancel",event=>{if(saving)event.preventDefault();else guardianChange=null;});
get("sr-guardian-form").addEventListener("submit",event=>{
  event.preventDefault();if(saving||!current||!event.currentTarget.reportValidity())return;
  const form=event.currentTarget,data=new FormData(form);
  void (async()=>{
    setSaving(true,"Saving guardian relationship…");
    try{
      const result=await perform("save_guardian",{
        personId:current.person.personId,
        relationshipId:String(data.get("relationshipId")||""),
        expectedRelationshipRevision:Number(data.get("expectedRelationshipRevision")||0),
        expectedContactRevision:Number(data.get("expectedContactRevision")||0),
        displayName:String(data.get("displayName")||"").trim(),
        email:String(data.get("email")||"").trim(),
        mobile:String(data.get("mobile")||"").trim(),
        relationship:String(data.get("relationship")||"").trim(),
        isPrimary:data.get("isPrimary")==="on"
      });
      guardianChange=null;get("sr-guardian-dialog").close();
      await openStudent(current.person.personId,{force:true});
      status.textContent=result.contactReused
        ?"Guardian relationship saved. An existing canonical guardian contact was reused."
        :"Guardian relationship saved.";
    }catch(error){status.textContent=error?.message||"Guardian relationship was not saved.";}
    finally{setSaving(false);}
  })();
});
get("sr-adopt-guardian").addEventListener("click",()=>{
  if(saving||!current)return;
  if(!confirm("Adopt the student's existing primary-guardian snapshot into the canonical guardian relationship model? The compatibility snapshot will remain unchanged."))return;
  const personId=current.person.personId,revision=current.person.revision;
  void (async()=>{
    setSaving(true,"Adopting primary guardian into the canonical relationship model…");
    try{
      await perform("adopt_primary_guardian",{personId,expectedPersonRevision:revision});
      await openStudent(personId,{force:true});status.textContent="Primary guardian adopted. The legacy compatibility snapshot was preserved.";
    }catch(error){status.textContent=error?.message||"Guardian adoption failed.";}
    finally{setSaving(false);}
  })();
});

function openGuardianLifecycle(guardian,restoring){
  guardianLifecycle={guardian,restoring};
  const form=get("sr-guardian-lifecycle-form");form.reset();
  get("sr-guardian-lifecycle-title").textContent=restoring?"Restore guardian relationship":"End guardian relationship";
  get("sr-guardian-lifecycle-target").textContent=guardian.displayName+" · "+guardian.relationship;
  get("sr-guardian-lifecycle-confirm").textContent=restoring?"Restore relationship":"End relationship";
  get("sr-guardian-lifecycle-confirm").className="sr-btn mt-4 "+(restoring?"success":"danger");
  get("sr-guardian-lifecycle-dialog").showModal();
}
function closeGuardianLifecycle(){
  if(saving)return;guardianLifecycle=null;get("sr-guardian-lifecycle-dialog").close();
}
get("sr-guardian-lifecycle-close").addEventListener("click",closeGuardianLifecycle);
get("sr-guardian-lifecycle-dialog").addEventListener("cancel",event=>{if(saving)event.preventDefault();else guardianLifecycle=null;});
get("sr-guardian-lifecycle-form").addEventListener("submit",event=>{
  event.preventDefault();if(saving||!current||!guardianLifecycle||!event.currentTarget.reportValidity())return;
  const change=guardianLifecycle,reason=String(new FormData(event.currentTarget).get("reason")||"").trim(),
    action=change.restoring?"restore_guardian":"end_guardian",personId=current.person.personId;
  void (async()=>{
    setSaving(true,(change.restoring?"Restoring":"Ending")+" guardian relationship…");
    try{
      await perform(action,{personId,relationshipId:change.guardian.relationshipId,
        expectedRevision:Number(change.guardian.revision)||1,reason});
      guardianLifecycle=null;get("sr-guardian-lifecycle-dialog").close();
      await openStudent(personId,{force:true});status.textContent=change.restoring?"Guardian relationship restored.":"Guardian relationship ended; history was preserved.";
    }catch(error){status.textContent=error?.message||"Guardian relationship lifecycle change failed.";}
    finally{setSaving(false);}
  })();
});

function closeRequest(){if(saving)return;requestPlacement=null;get("sr-request-dialog").close();}
function openNewRequest(record=null){
  if(!current||saving)return;const form=get("sr-request-form");form.reset();requestPlacement=record?{personId:current.person.personId,registrationId:record.registrationId}:null;
  form.elements.type.value=record?"transfer_certificate":"";get("sr-request-status").textContent="";const placement=get("sr-request-placement");placement.hidden=!record;placement.textContent=record?recordLabel(record):"";get("sr-request-dialog").showModal();
}
get("sr-new-request").addEventListener("click",()=>openNewRequest());
get("sr-request-close").addEventListener("click",closeRequest);
get("sr-request-dialog").addEventListener("cancel",event=>{if(saving)event.preventDefault();else requestPlacement=null;});
get("sr-request-form").addEventListener("submit",event=>{
  event.preventDefault();if(saving||!current||!event.currentTarget.reportValidity())return;
  const data=new FormData(event.currentTarget),personId=current.person.personId;
  void (async()=>{
    setSaving(true,"Creating registrar document request…");
    try{
      const type=String(data.get("type")||"");
      if(requestPlacement&&(requestPlacement.personId!==personId||type!=="transfer_certificate"))throw new Error("Open a new request to select a different document type.");
      await perform("create_document_request",{personId,type,...(requestPlacement?{registrationId:requestPlacement.registrationId}:{}),
        purpose:String(data.get("purpose")||"").trim(),notes:String(data.get("notes")||"").trim()});
      requestPlacement=null;get("sr-request-dialog").close();await openStudent(personId,{force:true});showFileView("documents");status.textContent="Document request created.";
    }catch(error){get("sr-request-status").textContent=error?.message||"Document request was not created.";}
    finally{setSaving(false);}
  })();
});

function openRequestLifecycle(request,nextStatus,fromQueue=false){
  if(saving)return;
  requestLifecycle={request,nextStatus,fromQueue,personId:fromQueue?request.personId:current?.person.personId};
  const form=get("sr-request-lifecycle-form");form.reset();
  get("sr-request-lifecycle-title").textContent=requestStateLabel(nextStatus);
  get("sr-request-lifecycle-target").textContent=request.label+" · "+requestStateLabel(request.status)+" → "+requestStateLabel(nextStatus);
  const release=nextStatus==="released";get("sr-release-reference-field").hidden=!release;
  form.elements.releaseReference.required=release;
  get("sr-request-lifecycle-confirm").textContent=release?"Release record":"Confirm status";
  get("sr-request-lifecycle-dialog").showModal();
}
function closeRequestLifecycle(){
  if(saving)return;requestLifecycle=null;get("sr-request-lifecycle-dialog").close();
}
get("sr-request-lifecycle-close").addEventListener("click",closeRequestLifecycle);
get("sr-request-lifecycle-dialog").addEventListener("cancel",event=>{if(saving)event.preventDefault();else requestLifecycle=null;});
get("sr-request-lifecycle-form").addEventListener("submit",event=>{
  event.preventDefault();if(saving||!requestLifecycle?.personId||!event.currentTarget.reportValidity())return;
  const change=requestLifecycle,data=new FormData(event.currentTarget),personId=change.personId;
  void (async()=>{
    setSaving(true,"Updating document request…");
    try{
      await perform("change_document_request",{requestId:change.request.requestId,
        expectedRevision:Number(change.request.revision)||1,status:change.nextStatus,
        reason:String(data.get("reason")||"").trim(),
        releaseReference:String(data.get("releaseReference")||"").trim()});
      requestLifecycle=null;get("sr-request-lifecycle-dialog").close();
      if(change.fromQueue){
        try{await loadRequestQueue({force:true});}catch{status.textContent="Request updated. Refresh the queue.";}
        if(current?.person.personId===personId){current=null;fileHost.hidden=true;get("sr-empty-file").hidden=false;}
      }else await openStudent(personId,{force:true});
      status.textContent="Document request updated.";
    }catch(error){status.textContent=error?.message||"Document request was not updated.";}
    finally{setSaving(false);}
  })();
});

function renderQueueControls(){
  get("sr-queue-more").hidden=!queueCursor;get("sr-queue-more").disabled=saving||queueBusy;
  get("sr-queue-refresh").disabled=saving||queueBusy;
  for(const control of get("sr-queue-list").querySelectorAll("button"))control.disabled=saving||queueBusy||Boolean(queueError);
}
function renderRequestQueue(){
  const host=get("sr-queue-list"),query=String(get("sr-queue-search").value||"").trim().toLowerCase();host.replaceChildren();
  const type=get("sr-queue-type").value;
  const rows=queueRows.filter(row=>(!type||row.type===type)&&(!query||[row.displayName,row.studentNumber,row.label,row.releaseReference].some(value=>String(value||"").toLowerCase().includes(query))));
  if(!rows.length)empty(host,queueBusy?"Loading requests…":queueError?"Request queue unavailable. Refresh to retry.":queueCursor?"No matches in loaded requests. Load more.":"No matching requests.");
  const summary=get("sr-queue-summary");summary.replaceChildren();
  for(const [label,count] of [["Requested",rows.filter(row=>row.status==="requested").length],["In review",rows.filter(row=>row.status==="in_review").length],["Ready for release",rows.filter(row=>row.status==="ready").length],["Released / revoked",rows.filter(row=>row.status==="released").length]]){
    const card=document.createElement("div");card.className="sr-card";card.append(textNode("strong",String(count)),textNode("p",label,"sr-muted"));summary.append(card);
  }
  for(const row of rows){
    const card=document.createElement("article");card.className="sr-row";
    const info=document.createElement("div");info.append(textNode("strong",row.displayName+(row.studentNumber?" · "+row.studentNumber:"")),
      textNode("p",[row.label,requestStateLabel(row.status),fmt(row.updatedAt||row.requestedAt)].filter(Boolean).join(" · "),"sr-muted"),
      textNode("p",row.purpose||"","sr-muted"));card.append(info);
    const controls=actions();controls.append(button("201 file",{tone:"secondary",onClick:()=>void (async()=>{
      if(saving||queueBusy||queueError||!showRecordsMode("students"))return;await openStudent(row.personId);if(current?.person.personId===row.personId)showFileView("documents");
    })()}));
    if(row.generationMode==="institutional"&&["in_review","ready","released"].includes(row.status))controls.append(button("Certificate",{tone:"secondary",onClick:()=>void openCertificate(row,true)}));
    for(const [label,next,tone] of requestTransitions(row))controls.append(button(label,{tone,onClick:()=>openRequestLifecycle(row,next,true)}));
    card.append(controls);host.append(card);
  }
  get("sr-queue-status").textContent=queueBusy?"Loading requests…":queueError||rows.length+" matching · "+queueRows.length+" loaded"+(queueCursor?" · more requests available":"")+(queueSkipped?" · some requests require identity review":"");renderQueueControls();
}
async function loadRequestQueue({more=false,force=false}={}){
  if((saving&&!force)||(more&&(!queueCursor||queueBusy)))return;
  const run=++queueRun,cursor=more?queueCursor:null,filter=get("sr-queue-filter").value||"open";queueBusy=true;queueError="";
  if(!more){queueRows=[];queueCursor=null;queueSkipped=0;}renderRequestQueue();
  get("sr-queue-status").textContent="Loading requests…";
  try{
    const result=await perform("list_document_requests",{status:filter,...(cursor?{cursor}:{})});
    if(run!==queueRun||filter!==(get("sr-queue-filter").value||"open"))return;
    if(!Array.isArray(result?.items)||result.items.some(row=>!row.requestId||!row.personId||!["requested","in_review","ready","released","cancelled"].includes(row.status)))throw Error("Request queue response could not be verified.");
    const rows=new Map((more?queueRows:[]).map(row=>[row.requestId,row]));for(const row of result.items||[])rows.set(row.requestId,row);
    queueRows=[...rows.values()].sort((a,b)=>(b.updatedAt||b.requestedAt||0)-(a.updatedAt||a.requestedAt||0));
    queueCursor=result.nextCursor||null;queueSkipped=(more?queueSkipped:0)+(result.skippedCount||0);renderRequestQueue();
  }catch(error){if(run===queueRun){queueError=error?.message||"Request queue unavailable.";queueCursor=null;}}
  finally{if(run===queueRun){queueBusy=false;renderRequestQueue();}}
}
function showRecordsMode(mode){
  if(saving||!["students","requests"].includes(mode))return false;
  if(mode!=="students"&&profileDirty&&!confirm("Discard unsaved profile changes?"))return false;
  if(mode!=="students"&&profileDirty)clearProfile();
  recordsMode=mode;workspace.hidden=mode!=="students";get("sr-requests-workspace").hidden=mode!=="requests";
  get("sr-mode-students").setAttribute("aria-pressed",String(mode==="students"));get("sr-mode-requests").setAttribute("aria-pressed",String(mode==="requests"));
  if(mode==="requests")void loadRequestQueue();
  return true;
}
get("sr-mode-students").addEventListener("click",()=>showRecordsMode("students"));
get("sr-mode-requests").addEventListener("click",()=>showRecordsMode("requests"));
get("sr-queue-refresh").addEventListener("click",()=>void loadRequestQueue());
get("sr-queue-more").addEventListener("click",()=>void loadRequestQueue({more:true}));
get("sr-queue-filter").addEventListener("change",()=>{queueRows=[];queueCursor=null;renderRequestQueue();void loadRequestQueue();});
get("sr-queue-search").addEventListener("input",renderRequestQueue);
get("sr-queue-type").addEventListener("change",renderRequestQueue);

get("sr-search-button").addEventListener("click",()=>void searchStudents());
get("sr-more").addEventListener("click",()=>void searchStudents({more:true}));
get("sr-search").addEventListener("input",()=>{get("sr-more").hidden=String(get("sr-search").value||"").trim()!==directoryQuery||!directoryCursor;});
get("sr-search").addEventListener("keydown",event=>{if(event.key==="Enter"){event.preventDefault();void searchStudents();}});

const rosterReview=mountRosterReview({anchor:get("sr-lrn-find"),getScope:()=>picker?.scope,getUid:()=>auth.currentUser?.uid,
  canOpen:()=>!saving&&!assistMode(),read:async payload=>(await api(payload)).data,getCatalog:async schoolId=>(await enrollmentApi({schoolId,action:"catalog"})).data,onOpenStudent:(personId,options)=>void openStudent(personId,options)});
auth.onAuthStateChanged(()=>rosterReview.refresh());
picker=createTenantSchoolPicker({
  host:get("sr-school-picker"),status,
  onBeforeChange:async()=>{
    if(saving||approvalPanel.isBusy())throw new Error("Finish the current Student Records or grade approval change before switching schools.");
    if(profileDirty&&!confirm("Discard unsaved profile changes?"))throw new Error("Finish the profile edit before switching schools.");
    if(externalDirty&&!confirm("Discard unsaved source record changes?"))throw new Error("Finish the source record edit before switching schools.");
    approvalPanel.clear();
    rosterReview.clear();
    clearExternal();
    clearProfile();clearAcademicRequest();resetAcademic();clearReadiness();requestPlacement=null;closeCertificate();closeCertificateSettings();clearVerify();clearLrnLookup();
    ++searchRun;++fileRun;requestedPersonId="";requestedQueueStatus="";students=[];current=null;historyBusy=false;fileView="registrations";guardianChange=null;guardianLifecycle=null;requestLifecycle=null;
    directoryCursor=null;directoryQuery="";directoryBusy=false;get("sr-more").hidden=true;get("sr-search-progress").textContent="";
    ++queueRun;queueRows=[];queueCursor=null;queueBusy=false;queueSkipped=0;queueError="";get("sr-queue-summary").replaceChildren();get("sr-queue-type").value="";recordsMode="students";get("sr-requests-workspace").hidden=true;get("sr-workspace-nav").hidden=true;get("sr-queue-list").replaceChildren();get("sr-queue-search").value="";get("sr-queue-filter").value="open";get("sr-queue-status").textContent="";
    setUrlPerson("");get("sr-search").value="";get("sr-student-list").replaceChildren();fileHost.hidden=true;get("sr-empty-file").hidden=false;get("sr-open-people").hidden=true;workspace.hidden=true;
    for(const dialog of document.querySelectorAll("dialog"))if(dialog.open)dialog.close();
  },
  onReady:scope=>{
    const currentScope=scope.current;
    rosterReview.refresh();
    if(!currentScope?.roles.some(role=>["school_admin","registrar"].includes(role))){
      workspace.hidden=true;get("sr-workspace-nav").hidden=true;get("sr-requests-workspace").hidden=true;status.textContent="School Administrator or Registrar access is required for Student Records.";return;
    }
    approvalPanel.setScope(pickerApprovalScope(scope));
    get("sr-workspace-nav").hidden=false;get("sr-certificate-settings").hidden=!currentScope.roles.includes("school_admin")||currentScope.platformOverride===true;showRecordsMode("students");status.textContent="Select a student.";
    const personId=requestedPersonId,queue=requestedQueueStatus;requestedPersonId="";requestedQueueStatus="";
    if(queue&&(!requestedSchoolId||requestedSchoolId===currentScope.schoolId)){get("sr-queue-filter").value=queue;showRecordsMode("requests");}else void searchStudents();
    if(personId&&requestedSchoolId&&requestedSchoolId!==currentScope.schoolId){
      setUrlPerson("");status.textContent="The linked student belongs to a different school. Select the intended school.";
    }else if(personId&&!current)void openStudent(personId);
  }
});
try{
  await picker.load();
  if(!auth.currentUser)status.textContent="Sign in to use Student Records.";
}catch(error){status.textContent=error?.message||"Student Records access could not be verified.";}
