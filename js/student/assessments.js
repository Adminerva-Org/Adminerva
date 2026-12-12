import {loadPublishedGrades} from "./published-grades.mjs?v=1.3.0";
/** Student submissions, practice progress and isolated code workspaces: assessments. */
import { app, db, auth } from "../core/firebase-core.js?v=1.3.0";
import { cleanGradeFeedback } from "../core/feedback-format.mjs?v=1.3.0";
import {asDate,assessmentStatus,assessmentTargetDetails} from "./assessment-state.mjs?v=1.3.0";
import {ensureStudentAccessProjection} from "./student-access.mjs?v=1ac0f47bf385";
import {
  collection,
  getDocs,
  query,
  where,
} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-firestore.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.13.0/firebase-auth.js";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";

let allAssessments = [];
let userProfiles = [];
let currentSection = "";
let myGrades = {};
let mySubmitted = {};
let myEvidence = {};
let submissionLookupSucceeded = false;
let myStudioSubmissions={},studioSubmissionsReadable=false;
let profileGeneration=0,assessmentGeneration=0,assignmentOwnerUid="",compatibilityIdentitySource="";
let assessmentModalOpener=null,personalizedAssignmentGeneration=0,studioVariantCallable=null;
const callStudioVariant=input=>{
  if(!studioVariantCallable)studioVariantCallable=httpsCallable(getFunctions(app,"asia-southeast1"),"studioAssessmentVariant");
  return studioVariantCallable(input);
};
const assignmentField=id=>document.getElementById(id);
const assignmentParams=new URLSearchParams(location.search);
const selectedSubjectName=assignmentParams.get("subject")||"Computer Programming";
const selectedSubjectId=assignmentParams.get("subjectId")||"";
const legacySubjectEnabled=!selectedSubjectId||/computer\s*programming|programming/i.test(selectedSubjectName);
const subjectLabel=assignmentField("assignmentSubjectLabel");
if(subjectLabel)subjectLabel.textContent=selectedSubjectName;
const legacySection=assignmentField("legacyAssignmentsSection");
if(legacySection)legacySection.hidden=true;
let legacyAssignmentUid="";
function legacyAssignmentAllowed(user=auth.currentUser){return legacySubjectEnabled&&Boolean(user?.uid)&&user.uid===legacyAssignmentUid;}
function clearLegacyAssignmentScope(){
  ++profileGeneration;++assessmentGeneration;++personalizedAssignmentGeneration;
  allAssessments=[];userProfiles=[];currentSection="";myGrades={};mySubmitted={};myEvidence={};myStudioSubmissions={};
  studioSubmissionsReadable=false;submissionLookupSucceeded=false;compatibilityIdentitySource="";assignmentOwnerUid="";
  window.__adminervaViewedAssessmentId="";window.adminervaStudioAssessmentVariant=null;window.__adminervaLegacyDeepLinkOpened=false;
  assignmentField("assignmentsFeed").replaceChildren();
  const selector=assignmentField("sectionSelectorAssessments");selector.replaceChildren();selector.classList.add("hidden");
  assignmentField("assessmentModal").classList.add("hidden");
  if(legacySection)legacySection.hidden=true;
}
function setLegacyAssignmentScope(allowed){
  const uid=allowed&&legacySubjectEnabled?auth.currentUser?.uid||"":"";
  if(uid&&legacyAssignmentUid===uid)return;
  legacyAssignmentUid=uid;clearLegacyAssignmentScope();
  if(uid){if(legacySection)legacySection.hidden=false;void loadStudentAssignments();}
}
export {setLegacyAssignmentScope};
async function loadPersonalizedAssignment(assessment){
  const panel=assignmentField("personalizedAssignmentPanel"),
    meta=assignmentField("personalizedAssignmentMeta"),
    prompt=assignmentField("personalizedAssignmentPrompt"),
    status=assignmentField("personalizedAssignmentStatus"),
    open=assignmentField("studioOpenProject"),
    generation=++personalizedAssignmentGeneration;
  panel.classList.add("hidden");meta.textContent="";prompt.textContent="";status.textContent="";
  const personalized=assessment?.assessmentMode==="personalized"||assessment?.personalizedTask?.enabled===true;
  if(!personalized)return;
  panel.classList.remove("hidden");
  if(Number(assessment.personalizedTask?.poolSize||0)<1||!assessment.personalizedTask?.poolFingerprint){
    status.textContent="Your teacher is still preparing the personalized task pool. No task has been assigned to you yet.";
    return;
  }
  status.textContent="Assigning your version…";
  try{
    const response=await callStudioVariant({assessmentId:assessment.id});
    if(generation!==personalizedAssignmentGeneration||window.__adminervaViewedAssessmentId!==assessment.id)return;
    const variant=response.data;
    window.adminervaStudioAssessmentVariant=variant;
    meta.textContent="Attempt "+variant.attempt+" · Variant "+variant.variantId;
    prompt.textContent=variant.prompt||"";
    status.textContent=variant.readOnly
      ?"This is the version attached to your submitted attempt."
      :"This version is now frozen to your current attempt. Reloading or reopening keeps the same task.";
    if(open){
      open.href="student-playground.html?assessment="+encodeURIComponent(assessment.id);
      open.removeAttribute("aria-disabled");
      open.classList.remove("opacity-50","pointer-events-none");
      open.textContent="Open Adminerva Studio →";
    }
  }catch(error){
    if(generation!==personalizedAssignmentGeneration||window.__adminervaViewedAssessmentId!==assessment.id)return;
    const message=String(error?.message||"Your personalized task is unavailable.");
    status.textContent=message.includes("outside the Studio submission window")
      ?"Your personalized task will be assigned automatically when the assessment work window opens."
      :"Your personalized task could not be assigned: "+message;
    if(open){
      open.removeAttribute("href");open.setAttribute("aria-disabled","true");
      open.classList.add("opacity-50","pointer-events-none");
    }
  }
}
function assignmentsNotice(message,tone="info",retry=false){
  assignmentField("assignmentsNoticeText").textContent=message;assignmentField("assignmentsNotice").dataset.tone=tone;
  assignmentField("assignmentsNotice").classList.toggle("hidden",!message);assignmentField("assignmentsRetry").classList.toggle("hidden",!retry);
}
function assignmentsFeedState(title,message){assignmentField("assignmentsFeed").innerHTML=`<div class="bg-white border border-slate-200 rounded-xl p-6 text-center"><h2 class="font-bold text-slate-800">${escapeHTML(title)}</h2><p class="text-sm text-slate-600 mt-2">${escapeHTML(message)}</p></div>`;}
function setAssignmentControls(loading){for(const id of ["searchAssInput","filterStatus","sortDate","sectionSelectorAssessments","assignmentsRetry"])assignmentField(id).disabled=loading;}

function escapeHTML(str) {
  if (!str) return "";
  return String(str).replace(
    /[&<>"']/g,
    (m) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#039;",
      })[m],
  );
}

async function loadStudentAssignments(user=auth.currentUser){
  if(!legacyAssignmentAllowed(user))return;
  const version=++profileGeneration,previousSection=assignmentOwnerUid===user?.uid?currentSection:"";
  assessmentGeneration++;allAssessments=[];userProfiles=[];currentSection="";myGrades={};mySubmitted={};myEvidence={};myStudioSubmissions={};studioSubmissionsReadable=false;submissionLookupSucceeded=false;
  assignmentOwnerUid=user?.uid||"";setAssignmentControls(true);assignmentField("assessmentModal").classList.add("hidden");
  const selector=assignmentField("sectionSelectorAssessments");selector.replaceChildren();selector.classList.add("hidden");
  if(!user?.email){assignmentsNotice("Sign in with your school account to view your assignments.");assignmentsFeedState("Sign in to continue","Your class assignments appear after you sign in.");setAssignmentControls(false);return;}
  const end = window.beginLoading?.("Loading assessments and evidence…", document.getElementById("assignmentsFeed")) || (() => {});

  // ✨ UX FIX 1: Remove the white screen instantly!
  const pageBody = document.getElementById("pageBody");
  if (pageBody) pageBody.classList.remove("hidden");

  assignmentsNotice("Finding your class…");assignmentsFeedState("Loading your class","Your assignments will appear here shortly.");

  const targetEmail =
    localStorage.getItem("Adminerva_Impersonate") || user.email;

  try {
    // Recovered accounts must keep the exact legacy student IDs that own
    // compatibility assessments, submissions and personalized variants.
    // The server projection resolves canonical person -> legacyStudentIds first;
    // direct email lookup remains only for legacy-only/impersonated sessions.
    const ownEmail=String(user.email||"").toLowerCase().trim();
    let projectedProfiles=[];
    if(targetEmail.toLowerCase()===ownEmail){
      try{
        const projection=await ensureStudentAccessProjection();
        compatibilityIdentitySource=String(projection?.identitySource||"");
        projectedProfiles=Array.isArray(projection?.profiles)?projection.profiles.filter(profile=>
          profile&&typeof profile.id==="string"&&typeof profile.section==="string"&&profile.section.trim()
        ):[];
      }catch(error){
        console.warn("Canonical compatibility projection unavailable; trying legacy email lookup.",error?.code||error?.message||"unknown");
      }
    }
    if(version!==profileGeneration||auth.currentUser?.uid!==user.uid)return;
    if(projectedProfiles.length){
      userProfiles=projectedProfiles.map(profile=>({
        id:profile.id,
        section:profile.section,
        name:profile.name||"Student",
        repoUrl:String(profile.repoUrl||""),
        githubUsername:String(profile.githubUsername||""),
        accountUid:String(profile.accountUid||user.uid)
      }));
    }else{
      const q = query(
        collection(db, "students"),
        where("email", "==", targetEmail.toLowerCase()),
      );
      const snap = await getDocs(q);
      if(version!==profileGeneration||auth.currentUser?.uid!==user.uid)return;
      userProfiles=[];
      snap.forEach((d) => userProfiles.push({ id: d.id, ...d.data(), accountUid:user.uid }));
    }
    if(userProfiles.length){
      if (selector) {
        selector.classList.toggle("hidden",userProfiles.length<2);
        selector.innerHTML = "";
        userProfiles.forEach((profile, index) => {
          selector.insertAdjacentHTML(
            "beforeend",
            '<option value="'+index+'">'+escapeHTML(profile.section)+'</option>',
          );
        });
        selector.onchange = (e) => {
          currentSection = userProfiles[e.target.value].section;
          assignmentField("assessmentModal").classList.add("hidden");void fetchAssessments();
        };
      }
      const index=Math.max(0,userProfiles.findIndex(profile=>profile.section===previousSection));
      selector.value=String(index);currentSection=userProfiles[index].section;
      await fetchAssessments();
    }else{
      const mappingCode=compatibilityIdentitySource?" Mapping status: "+compatibilityIdentitySource+".":"";
      assignmentsNotice("Your school account has no compatibility class mapping yet."+mappingCode+" Ask your teacher to check the canonical student record and legacy assessment mapping, then retry.","info",true);
      assignmentsFeedState("No student class linked","Your verified school enrollment may be intact, but older programming assignments still need a linked legacy student record."+mappingCode);
    }
  } catch (error) {
    if(version===profileGeneration&&auth.currentUser?.uid===user.uid){assignmentsNotice("Your class could not load. Check your connection and retry.","error",true);assignmentsFeedState("Unable to load your class","Retry loading assignments when your connection is ready.");}
  } finally { end();if(version===profileGeneration)setAssignmentControls(false); }
}
onAuthStateChanged(auth,user=>{
  if(!legacyAssignmentAllowed(user))setLegacyAssignmentScope(false);
});
assignmentField("assignmentsRetry").addEventListener("click",()=>void loadStudentAssignments());

async function fetchAssessments() {
  if(!legacyAssignmentAllowed())return;
  const sequence=++assessmentGeneration,uid=auth.currentUser?.uid,section=currentSection;
  const isCurrent=()=>sequence===assessmentGeneration&&uid===auth.currentUser?.uid&&section===currentSection;
  if (!section){assignmentsNotice("Your student record has no section yet. Ask your teacher to assign a class in User Directory, then retry.","info",true);assignmentsFeedState("No section assigned","Your assignments will appear after your teacher links your class.");return;}
  const end = window.beginLoading?.("Loading assessment records…") || (() => {});
  setAssignmentControls(true);assignmentsNotice("Loading assignments and review status…");assignmentsFeedState("Loading assignments","Checking your tasks, submissions and published feedback.");
  try {
  const container = document.getElementById("assignmentsFeed");

  const studentProfile = userProfiles.find((p) => p.section === currentSection);
  const studentId = studentProfile ? studentProfile.id : null;

  const nextGrades={},nextSubmitted={},nextEvidence={},nextStudio={},nextAssessments=[],lookupFailures=[];
  let receiptsKnown=false;
  if(studentId) {
    try{
      const submissionSnap=await getDocs(query(
        collection(db,"student_submissions"),where("studentId","==",studentId)
      ));
      if(!isCurrent())return;
      submissionSnap.forEach(item=>{
        const entry=item.data();
        const previous=nextSubmitted[entry.assessmentId];
        const timestamp=asDate(entry.submittedAt)?.getTime()||0;
        if(!previous||timestamp>(asDate(previous.submittedAt)?.getTime()||0))
          nextSubmitted[entry.assessmentId]=entry;
      });
      receiptsKnown=true;
    }catch(error){
      lookupFailures.push("submissions");
    }
  }
  if(studentId){
    try{
      const evidenceSnap=await getDocs(query(collection(db,"assessment_evidence"),
        where("studentId","==",studentId)));
      if(!isCurrent())return;
      evidenceSnap.forEach(item=>{const data=item.data();nextEvidence[data.assessmentId]=data;});
    }catch(error){lookupFailures.push("evidence");}
  }
  let studioReadable=false;
  if(studentId){
    try{
      const studioSnap=await getDocs(query(collection(db,"studio_submissions"),where("studentId","==",studentId)));
      if(!isCurrent())return;
      studioSnap.forEach(record=>{nextStudio[record.data().assessmentId]=record.data();});
      studioReadable=true;
    }catch(error){lookupFailures.push("Studio submissions");}
  }
  if (studentId) {
    try {
      const gradeSnap = await loadPublishedGrades(studentId);
      if(!isCurrent())return;
      gradeSnap.forEach((d) => {
        const data = d.data();
        if (data.published === true) nextGrades[data.taskId] = data;
      });
    } catch (e) {
      lookupFailures.push("published feedback");
    }
  }

  try {
    await ensureStudentAccessProjection();
    if(!isCurrent())return;
    const [sectionSnap,legacySnap] = await Promise.all([
      getDocs(query(collection(db, "assessments"),where("sectionIds","array-contains",section))),
      getDocs(query(collection(db, "assessments"),where("targetSections","array-contains",section)))
    ]);
    if(!isCurrent())return;
    const assignedDocs=new Map();
    for(const docSnap of [...sectionSnap.docs,...legacySnap.docs])assignedDocs.set(docSnap.id,docSnap);
    assignedDocs.forEach((docSnap) => {
      const data = docSnap.data();
      if(data.published===false)return;
      let isAssignedToStudent = false;
      let activeDeadline = null;
      let noDeadline = false;
      let allowLateSubmissions = false;
      let activePostDate=asDate(data.createdAt)||new Date();

      if (data.deployments && Array.isArray(data.deployments)) {
        const deployment = data.deployments.find(
          (d) => d.section === section,
        );
        if (deployment) {
          isAssignedToStudent = true;
          noDeadline = deployment.deadlineEnabled === false;
          allowLateSubmissions = deployment.allowLateSubmissions === true && !noDeadline;
          if (deployment.deadline && !noDeadline)
            activeDeadline=asDate(deployment.deadline);
          if (deployment.postDate)
            activePostDate=asDate(deployment.postDate)||activePostDate;
        }
      } else if (data.targetSections && Array.isArray(data.targetSections)) {
        if (data.targetSections.includes(section)) {
          isAssignedToStudent = true;
          if (data.dueDate)
            activeDeadline=asDate(data.dueDate);
        }
      }

      if (isAssignedToStudent) {
        const isUrgent = activeDeadline
          ? new Date(activeDeadline) < new Date()
          : false;
        nextAssessments.push({
          ...data,
          id: docSnap.id,
          isUrgent,
          postedDate: activePostDate,
          dueDate: activeDeadline,
          noDeadline,
          allowLateSubmissions,
        });
      }
    });

    allAssessments=nextAssessments;myGrades=nextGrades;mySubmitted=nextSubmitted;myEvidence=nextEvidence;myStudioSubmissions=nextStudio;studioSubmissionsReadable=studioReadable;submissionLookupSucceeded=receiptsKnown&&lookupFailures.length===0;
    assignmentsNotice(lookupFailures.length?"Some "+lookupFailures.join(", ")+" could not load. Status may be incomplete. Retry to refresh these details.":"",lookupFailures.length?"error":"info",lookupFailures.length>0);renderAssessments();
  } catch (error) {
    if(isCurrent()){assignmentsNotice("Your assignments could not load. Check your connection and retry.","error",true);assignmentsFeedState("Unable to load assignments","Retry loading to reconnect to your class. No submissions or grades have changed.");}
  }
  } finally { end();if(isCurrent())setAssignmentControls(false); }
}

function assessmentPresentation(ass){
  const format=ass?.assessmentFormat||
    (ass?.schemaVersion===3&&ass?.submissionSource==="studio"?"studio_code":"github_repository"),
    mode=ass?.assessmentMode||(ass?.personalizedTask?.enabled===true?"personalized":"default"),
    studio=format==="studio_code",
    personalized=studio&&mode==="personalized";
  if(personalized)return {
    mode:"personalized_studio",
    label:"Personalized Studio",
    chip:"bg-violet-100 text-violet-800 border-violet-200",
    path:"Personalized task · Adminerva Studio project snapshot",
    summary:"Your individual task is assigned when you open the assessment and stays frozen to the current attempt.",
    defaultAction:"Open personalized task",
    revisionAction:"Open revision task",
    submittedAction:"View frozen submission",
    reviewedAction:"View reviewed submission",
    gradedAction:"View grade & feedback"
  };
  if(studio)return {
    mode:"studio",
    label:"Adminerva Studio",
    chip:"bg-teal-100 text-teal-800 border-teal-200",
    path:"Adminerva Studio project snapshot",
    summary:"Work in a named Studio project and submit an immutable snapshot for teacher review.",
    defaultAction:"Open Studio task",
    revisionAction:"Continue revision",
    submittedAction:"View Studio submission",
    reviewedAction:"View reviewed submission",
    gradedAction:"View grade & feedback"
  };
  if(format==="essay_response"||format==="essay")return {
    mode:"essay",
    label:"Written response",
    chip:"bg-amber-100 text-amber-800 border-amber-200",
    path:"Essay / written response",
    summary:"Written-response assessment.",
    defaultAction:"Open response",
    revisionAction:"Revise response",
    submittedAction:"View response",
    reviewedAction:"View reviewed response",
    gradedAction:"View grade & feedback"
  };
  return {
    mode:"repository",
    label:"Repository evidence",
    chip:"bg-indigo-100 text-indigo-800 border-indigo-200",
    path:"GitHub repository evidence",
    summary:"Submit repository evidence, contribution commits and the required project checkpoint.",
    defaultAction:"Open repository task",
    revisionAction:"Revise evidence",
    submittedAction:"View submission",
    reviewedAction:"View reviewed evidence",
    gradedAction:"View grade & feedback"
  };
}
function assignmentStatusFor(ass){
  if(ass.schemaVersion===3&&ass.submissionSource==="studio"){
    if(myGrades[ass.id])return {kind:"graded",text:"Graded"};
    const head=myStudioSubmissions[ass.id],
      personalized=ass.assessmentMode==="personalized"||ass.personalizedTask?.enabled===true,
      poolReady=!personalized||(Number(ass.personalizedTask?.poolSize||0)>0&&Boolean(ass.personalizedTask?.poolFingerprint));
    if(!head&&!studioSubmissionsReadable)return {kind:"unknown",text:"Studio status unavailable — retry"};
    if(head?.status==="revision_requested")return {kind:"revision",text:personalized?"New personalized revision ready":"Revision requested"};
    if(head?.status==="reviewed")return {kind:"reviewed",text:"Teacher reviewed"};
    if(head?.status==="submitted")return {kind:"submitted",text:"Studio revision "+head.revision+" submitted"};
    if(ass.dueDate&&Date.now()>ass.dueDate.getTime())
      return ass.allowLateSubmissions===true
        ?{kind:"revision",text:"Late submission allowed"}
        :{kind:"pastdue",text:"Past due"};
    if(personalized&&!poolReady)return {kind:"preparing",text:"Personalized task being prepared"};
    return {kind:"notSubmitted",text:personalized?"Personalized task ready":"Studio project required"};
  }
  if(ass.allowLateSubmissions===true&&ass.dueDate&&Date.now()>ass.dueDate.getTime()&&!mySubmitted[ass.id])
    return {kind:"revision",text:"Late submission allowed"};
  return assessmentStatus({grade:myGrades[ass.id],submitted:Boolean(mySubmitted[ass.id]),evidenceStatus:myEvidence[ass.id]?.status||null,deadline:ass.noDeadline?null:ass.dueDate,knownSubmissions:submissionLookupSucceeded});
}
function needsStudentAction(ass){return ["notSubmitted","pastdue","revision"].includes(assignmentStatusFor(ass).kind);}

function renderAssessments() {
  const container = document.getElementById("assignmentsFeed");
  const searchQuery = document
    .getElementById("searchAssInput")
    .value.toLowerCase();
  const filterStatus = document.getElementById("filterStatus").value;
  const sortOption = document.getElementById("sortDate").value;

  let filtered = allAssessments.filter((ass) => {
    const matchesSearch =
      String(ass.title||"").toLowerCase().includes(searchQuery) ||
      (ass.taskContext || "").toLowerCase().includes(searchQuery);
    const matchesStatus =
      filterStatus === "all" ||
      (filterStatus === "urgent" && ass.isUrgent) ||
      (filterStatus === "pending" && needsStudentAction(ass));
    return matchesSearch && matchesStatus;
  });

  filtered.sort((a, b) => {
    if (sortOption === "newest") return b.postedDate - a.postedDate;
    if (sortOption === "oldest") return a.postedDate - b.postedDate;
    if (sortOption === "deadline") {
      const dateA = a.dueDate ? new Date(a.dueDate) : a.postedDate;
      const dateB = b.dueDate ? new Date(b.dueDate) : b.postedDate;
      return dateA - dateB;
    }
  });

  container.innerHTML = "";
  const count=assignmentField("assignmentsCount");
  if(count){
    const action=allAssessments.filter(needsStudentAction).length;
    const graded=allAssessments.filter(item=>assignmentStatusFor(item).kind==="graded").length;
    count.textContent=filtered.length+" of "+allAssessments.length+" assignments shown · "+
      action+" need your action · "+graded+" graded";
  }
  if (filtered.length === 0) {
    assignmentsFeedState(allAssessments.length?"No assignments match these filters":"No assignments posted yet",allAssessments.length?"Try All Assignments or clear your search to see more tasks.":"Your teacher has not posted assignments for "+currentSection+" yet. You can explore Practice Lab while you wait.");
    return;
  }

  filtered.forEach((ass) => {
    const typeColor =
      ass.type === "PETA"
        ? "bg-purple-100 text-purple-700 border-purple-200"
        : ass.type === "Formative"
          ? "bg-green-100 text-green-700 border-green-200"
          : "bg-blue-100 text-blue-700 border-blue-200";

    const myGrade=myGrades[ass.id];
    const status=assignmentStatusFor(ass);
    const colors={
      graded:"text-emerald-800 bg-emerald-50 border-emerald-200",
      revision:"text-amber-800 bg-amber-50 border-amber-200",
      submitted:"text-blue-800 bg-blue-50 border-blue-200",
      reviewed:"text-emerald-800 bg-emerald-50 border-emerald-200",
      evidence:"text-indigo-800 bg-indigo-50 border-indigo-200",
      pastdue:"text-rose-700 bg-rose-50 border-rose-200",
      notSubmitted:"text-slate-700 bg-slate-100 border-slate-200",
      preparing:"text-violet-700 bg-violet-50 border-violet-200",
      unknown:"text-amber-700 bg-amber-50 border-amber-200"
    };
    const urgencyBadge=`<span class="text-[10px] font-bold border rounded-full px-2 py-1 ${colors[status.kind]}">${escapeHTML(status.text)}${status.kind==="graded"?" · "+escapeHTML(myGrade.score):""}</span>`;

    const deadlineString = ass.noDeadline
      ? '<span class="text-[10px] text-slate-500 font-medium ml-auto">No deadline</span>'
      : ass.dueDate
      ? `<span class="text-[10px] text-slate-400 font-medium ml-auto">Due: ${ass.dueDate.toLocaleDateString()}</span>`
      : `<span class="text-[10px] text-slate-400 font-medium ml-auto">Posted: ${ass.postedDate.toLocaleDateString()}</span>`;

    const presentation=assessmentPresentation(ass);
    const action=status.kind==="revision"?presentation.revisionAction:
      status.kind==="graded"?presentation.gradedAction:
      status.kind==="submitted"?presentation.submittedAction:
      status.kind==="reviewed"?presentation.reviewedAction:presentation.defaultAction;
    const card = `
      <button type="button" class="w-full text-left bg-white p-4 rounded-xl border ${ass.isUrgent && !myGrade ? "border-rose-300" : "border-slate-200"} hover:border-indigo-300 hover:shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 transition flex flex-col sm:flex-row sm:items-center gap-3" data-assessment-id="${escapeHTML(ass.id)}">
        <div class="flex-grow min-w-0">
          <div class="flex flex-wrap items-center gap-2 mb-1.5">
            <span class="${typeColor} text-[10px] font-bold px-2 py-0.5 rounded uppercase tracking-wide">${escapeHTML(ass.type)}</span>
            <span class="${presentation.chip} text-[10px] font-bold border px-2 py-0.5 rounded uppercase tracking-wide">${escapeHTML(presentation.label)}</span>
            ${urgencyBadge}
            ${deadlineString}
          </div>
          <h3 class="text-base font-bold text-slate-900 leading-snug">${escapeHTML(ass.title)}</h3>
          <p class="text-xs text-slate-600 mt-1 line-clamp-1">${escapeHTML(ass.taskContext || presentation.summary)}</p>
          <p class="text-[11px] text-slate-500 mt-1">${escapeHTML(presentation.summary)}</p>
        </div>
        <span class="shrink-0 inline-flex items-center justify-center rounded-lg border border-indigo-200 bg-indigo-50 text-indigo-800 px-3 py-2 text-xs font-bold sm:ml-auto">${escapeHTML(action)} →</span>
      </button>
    `;
    container.insertAdjacentHTML("beforeend", card);
  });
  const deepLink=decodeURIComponent((location.hash||"").replace(/^#/,""));
  if(deepLink&&!window.__adminervaLegacyDeepLinkOpened&&allAssessments.some(item=>item.id===deepLink)){
    window.__adminervaLegacyDeepLinkOpened=true;
    queueMicrotask(()=>window.viewAssessmentDetails?.(deepLink));
  }
}

window.addEventListener("adminerva:submission-recorded",event=>{
  const {assessmentId,studentId,evidenceStatus}=event.detail||{};
  const profile=userProfiles.find(p=>p.section===currentSection);
  if(profile?.id===studentId && assessmentId){
    if(evidenceStatus)myEvidence[assessmentId]={...(myEvidence[assessmentId]||{}),status:evidenceStatus};
    if(evidenceStatus==="withdrawn")delete mySubmitted[assessmentId];
    else mySubmitted[assessmentId]={assessmentId,submittedAt:new Date()};
    submissionLookupSucceeded=true;
    renderAssessments();
  }
});

window.addEventListener("adminerva:evidence-status",event=>{
  const {assessmentId,studentId,evidenceStatus}=event.detail||{};
  if(userProfiles.find(profile=>profile.section===currentSection)?.id!==studentId||!assessmentId)return;
  myEvidence[assessmentId]={...(myEvidence[assessmentId]||{}),status:evidenceStatus};
  renderAssessments();
});

document.addEventListener("DOMContentLoaded", () => {
  document
    .getElementById("searchAssInput")
    ?.addEventListener("input", renderAssessments);
  document
    .getElementById("filterStatus")
    ?.addEventListener("change", renderAssessments);
  document
    .getElementById("sortDate")
    ?.addEventListener("change", renderAssessments);
});

window.__adminervaSubmissionContext = () => ({
  task: allAssessments.find(a => a.id === window.__adminervaViewedAssessmentId),
  profile: userProfiles.find(p => p.section === currentSection),
  section: currentSection
});
window.viewAssessmentDetails = function (id) {
  if(!legacyAssignmentAllowed())return;
  assessmentModalOpener=document.activeElement;
  window.__adminervaViewedAssessmentId = id;
  const ass = allAssessments.find((a) => a.id === id);
  if (!ass) return;

  const typeColor =
    ass.type === "PETA"
      ? "bg-purple-500/20 text-purple-300 border-purple-500/30"
      : ass.type === "Formative"
        ? "bg-green-500/20 text-green-300 border-green-500/30"
        : "bg-blue-500/20 text-blue-300 border-blue-500/30";
  document.getElementById("modalAssType").className =
    `${typeColor} text-[10px] font-bold px-2 py-0.5 rounded border uppercase tracking-wider mb-2 inline-block`;
  document.getElementById("modalAssType").textContent = ass.type;
  document.getElementById("modalAssTitle").textContent = ass.title;
  document.getElementById("modalAssContext").textContent =
    ass.taskContext || "No instructions provided.";
  document.getElementById("modalAssRubric").textContent =
    ass.evalCriteria || "No specific criteria provided.";

  const scoreArea = document.getElementById("modalScoreArea");
  const myGrade = myGrades[id];
  const provenance=document.getElementById("modalFeedbackProvenance");
  if(provenance){provenance.open=false;provenance.classList.toggle("hidden",!myGrade?.aiAssistance);}
  if (myGrade) {
    document.getElementById("modalScoreValue").textContent = myGrade.score;
    document.getElementById("modalScoreFeedback").textContent =
      cleanGradeFeedback(myGrade.feedback) || "No feedback provided.";
    scoreArea.classList.remove("hidden");
  } else {
    scoreArea.classList.add("hidden");
  }

  const presentation=assessmentPresentation(ass);
  if(presentation.mode==="repository"){
    const fileScope=assessmentTargetDetails(ass);
    document.getElementById("modalAssPath").textContent=
      "Submission: "+presentation.path+" · Target paths: "+fileScope.paths+
      (fileScope.expectedTypes?" · Expected file types: "+fileScope.expectedTypes:"");
  }else{
    document.getElementById("modalAssPath").textContent="Submission: "+presentation.path;
  }
  const isStudio=ass.schemaVersion===3&&ass.submissionSource==="studio";
  const personalized=isStudio&&(ass.assessmentMode==="personalized"||ass.personalizedTask?.enabled===true),
    personalizedReady=!personalized||(
      Number(ass.personalizedTask?.poolSize||0)>0&&
      typeof ass.personalizedTask?.poolFingerprint==="string"&&
      ass.personalizedTask.poolFingerprint.length>0
    );
  if(personalized)
    document.getElementById("modalAssContext").textContent=
      (ass.taskContext||"Complete the assigned Studio task.")+
      "\n\nAdminerva assigns your individual version automatically when you open this assessment. You do not generate or choose a task. The assigned version is frozen to your current attempt; a teacher-requested revision receives another prepared version.";
  document.getElementById("studioAssessmentPanel")?.classList.toggle("hidden",!isStudio);
  document.getElementById("studioExamAdvice")?.classList.toggle("hidden",!isStudio||ass.practicalExam!==true);

  // GitHub receipt submission belongs exclusively to repository assessments.
  // Studio tasks submit immutable source snapshots through the Studio workflow.
  const repositoryOnly=presentation.mode==="repository"&&ass.schemaVersion!==2;
  const repositoryPanel=document.getElementById("legacySubmitPanel");
  if(repositoryPanel){
    repositoryPanel.hidden=!repositoryOnly;
    repositoryPanel.classList.toggle("hidden",!repositoryOnly);
    repositoryPanel.querySelectorAll("input,button").forEach(control=>control.disabled=!repositoryOnly);
  }
  if(isStudio){
    const head=myStudioSubmissions[id],open=document.getElementById("studioOpenProject");
    document.getElementById("studioAssignmentStatus").textContent=!personalizedReady
      ?"Your teacher is preparing the personalized task pool. You can review the instructions now; Studio will unlock when the variants are ready."
      :head
        ?"Revision "+head.revision+" · "+String(head.status||"submitted").replaceAll("_"," ")+
          (head.reviewNote?" · Teacher note: "+head.reviewNote:"")
        :"No Studio project has been submitted yet.";
    if(personalizedReady&&!personalized){
      open.href="student-playground.html?assessment="+encodeURIComponent(id);
      open.removeAttribute("aria-disabled");
      open.classList.remove("opacity-50","pointer-events-none");
      open.textContent="Open Adminerva Studio →";
    }else{
      open.removeAttribute("href");
      open.setAttribute("aria-disabled","true");
      open.classList.add("opacity-50","pointer-events-none");
      open.textContent=personalizedReady?"Assigning personalized task…":"Personalized task preparation pending";
    }
  }
  document.getElementById("assessmentModal").classList.remove("hidden");
  document.getElementById("assessmentModalClose")?.focus({preventScroll:true});
  if(personalized&&personalizedReady)void loadPersonalizedAssignment(ass);
  else{
    personalizedAssignmentGeneration++;
    document.getElementById("personalizedAssignmentPanel")?.classList.add("hidden");
  }
  window.dispatchEvent(new CustomEvent("adminerva:assessment-opened",{detail:{assessmentId:id}}));
};

window.closeAssessmentDetails=function(){
  personalizedAssignmentGeneration++;
  const modal=assignmentField("assessmentModal");
  if(modal.classList.contains("hidden"))return;
  modal.classList.add("hidden");
  if(assessmentModalOpener?.isConnected)assessmentModalOpener.focus({preventScroll:true});
  else assignmentField("searchAssInput")?.focus({preventScroll:true});
  assessmentModalOpener=null;
};
const assignmentFeed=assignmentField("assignmentsFeed");
assignmentFeed?.addEventListener("click",event=>{
  const trigger=event.target.closest?.("button[data-assessment-id]");
  if(trigger)window.viewAssessmentDetails(trigger.dataset.assessmentId);
});
assignmentField("assessmentModal")?.addEventListener("keydown",event=>{
  const modal=assignmentField("assessmentModal");
  if(modal.classList.contains("hidden"))return;
  if(event.key==="Escape"){event.preventDefault();window.closeAssessmentDetails();return;}
  if(event.key!=="Tab")return;
  const focusables=[...modal.querySelectorAll('button:not([disabled]),a[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),summary,[tabindex]:not([tabindex="-1"])')]
    .filter(el=>!el.closest(".hidden,[hidden]")&&el.getClientRects().length);
  if(!focusables.length){event.preventDefault();modal.focus();return;}
  const first=focusables[0],last=focusables.at(-1);
  if(event.shiftKey&&document.activeElement===first){event.preventDefault();last.focus();}
  else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus();}
});
