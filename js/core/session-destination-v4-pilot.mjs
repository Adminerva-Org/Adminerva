import {actualSchoolChoices,chooseSchool,schoolHome,scopeMultiSchoolAccess} from "./school-navigation-context.mjs";
/** Same-origin destinations are navigation hints, never proof of access. */
const studentPages=new Set(["student-home.html","student-classroom.html","student-subject.html","student-support.html","wiki.html","student-dashboard.html","student-assessments.html","student-settings.html","student-practice.html","student-playground.html","student-xml-lab.html","issues.html","school-student-projects.html","school-student-settings.html","school-student-assessments.html","school-student-grades.html"]);
const staffPages=new Set(["teacher-home.html","teacher-classroom.html","teacher-advisory.html","future-workspace.html","wiki.html","teacher-analytics.html","practice-analytics.html","learning-follow-up.html","lesson-planner.html","presentation.html","schedule.html","library.html","teacher-assessment-library.html","class-record.html","pilot-sandbox.html","repofetch.html","repobank.html","gradebook.html","grading.html","activity-grader.html","group-inspector.html","contribution-inspector.html","assessment-studio.html","assessment-evidence-review.html","submissions.html","reclaim-inbox.html","studio-submissions.html","settings.html","issues.html","school-gradebook.html"]);
const platformPages=new Set(["platform-operations.html","platform-governance.html","platform-logs.html","system-users.html","owner-schools.html","agency-headquarters.html","platform-runtime-lab.html","admin-analytics.html","patch-notes.html"]);
const adminPages=new Set(["users.html","teacher-accounts.html","admin-analytics.html","manage-sections.html","manage-programs.html","manage-subjects.html","owner-schools.html"]);
const schoolAdminPages=new Set(["school-admin.html","school-pilot.html","school-classes.html","school-profile.html","school-attendance.html","people-access.html","school-enrollment.html","school-student-records.html","reclaim-inbox.html","teacher-assessment-library.html","issues.html","school-grading-schemes.html","school-class-records.html","school-academic-configuration.html","school-academic-structure.html"]);
const registrarPages=new Set(["school-enrollment.html","school-student-records.html","settings.html","issues.html","wiki.html"]);
const guestPages=new Set(["guest-home.html","guest-practice.html","guest-playground.html"]);
// The hint is returned only for the current login's server-owned reservation.
export function demoHomeDestination(access){
  if(access?.demoReserved!==true)return "";
  const entry=access.demoEntry,id=entry?.schoolId;
  if(typeof id!=="string"||!/^[a-z][a-z0-9-]{1,63}$/.test(id))return "join-school.html?mode=demo-check";
  const query="schoolId="+encodeURIComponent(id);
  if(entry.role==="teacher"||entry.role==="student")
    return entry.role+"-home.html?mode=demo&"+query;
  return "join-school.html?mode=demo-check&"+query;
}
export function workspaceHome(access){return access.platformAdmin&&!access.role&&!access.schoolAdmin&&!access.schoolRegistrar&&!access.schoolTeacher?"platform-operations.html":access.schoolAdmin?"school-admin.html":access.schoolRegistrar?"school-enrollment.html":access.role||access.schoolTeacher?"teacher-home.html":access.schoolStudent||access.students?.length?"student-home.html":"guest-home.html";}
function selectedMembership(access,uid,requested=""){
  if(!uid||access.platformAdmin||access.legacyRole==="admin"||actualSchoolChoices(access.v4Schools).length<2)return null;
  let remembered="";try{remembered=sessionStorage.getItem("Adminerva_last_verified_school_"+uid)||"";}catch{}
  return chooseSchool(access.v4Schools,{requested,remembered});
}
const workspaceKey=(uid,schoolId="")=>"Adminerva_last_workspace_"+uid+(schoolId?"_"+schoolId:"");
export function rememberedWorkspace(uid,access){
  if(!uid)return "";
  try{const school=selectedMembership(access,uid);return sessionStorage.getItem(workspaceKey(uid,school?.schoolId))||"";}catch{return "";}
}
/** Home resumes only the account's currently verified school context. */
export function homeResumeCandidate(uid,{storageSchoolId="",verifiedSchoolId=""}={}){
  if(!uid)return "";
  try{
    const candidate=sessionStorage.getItem(workspaceKey(uid,storageSchoolId))||"";
    if(!candidate)return "";
    const target=new URL(candidate,location.href),school=target.searchParams.get("schoolId")||"";
    if(storageSchoolId&&school!==storageSchoolId)return "";
    if(school&&school!==verifiedSchoolId)return "";
    return candidate;
  }catch{return "";}
}
// Public invitation entry is navigation only. Do not resolve or rewrite its
// school using the account's previous workspace, and never grant access here.
export function invitationEntryDestination(candidate){
  // Only our canonical relative invitation route is accepted. Absolute URLs,
  // path normalization, duplicate parameters and additional modes are rejected.
  if(typeof candidate!=="string"||!candidate.startsWith("join-school.html?"))return null;
  const values=Object.create(null);
  try{
    for(const part of candidate.slice("join-school.html?".length).split("&")){
      const pieces=part.split("=");
      if(pieces.length!==2)return null;
      const key=decodeURIComponent(pieces[0]),value=decodeURIComponent(pieces[1]);
      if(!["schoolId","invitationId"].includes(key)||Object.hasOwn(values,key))return null;
      values[key]=value;
    }
  }catch{return null;}
  const schoolId=values.schoolId||"",invitationId=values.invitationId??null;
  if(!/^[a-z][a-z0-9-]{1,63}$/.test(schoolId)||(invitationId!==null&&!/^[a-f0-9]{48}$/.test(invitationId)))return null;
  return {destination:"join-school.html?schoolId="+schoolId+(invitationId?"&invitationId="+invitationId:""),schoolId,invitationId};
}
// Public registration-linked entry, with no student identity in the URL.
export function rosterEntryDestination(candidate){
  if(typeof candidate!=="string"||!candidate.startsWith("join-school.html?"))return null;
  const values=Object.create(null);
  try{
    for(const part of candidate.slice("join-school.html?".length).split("&")){
      const pieces=part.split("=");
      if(pieces.length!==2)return null;
      const key=decodeURIComponent(pieces[0]),value=decodeURIComponent(pieces[1]);
      if(!["schoolId","mode"].includes(key)||Object.hasOwn(values,key))return null;
      values[key]=value;
    }
  }catch{return null;}
  if(values.mode!=="roster"||!(/^[a-z][a-z0-9-]{1,63}$/).test(values.schoolId||""))return null;
  return {schoolId:values.schoolId,destination:"join-school.html?mode=roster&schoolId="+values.schoolId};
}
export function acceptedInvitationDestination(receipt,schoolId){
  if(!/^[a-z][a-z0-9-]{1,63}$/.test(schoolId||"")||receipt?.schoolId!==schoolId||receipt.status!=="active")return "";
  const pages={teacher:"teacher-home.html",registrar:"school-enrollment.html",student:"student-home.html"};
  return Object.hasOwn(pages,receipt.role)?pages[receipt.role]+"?schoolId="+encodeURIComponent(schoolId):"";
}
export function sessionDestination(candidate,access,{uid=""}={}){
  if(access?.demoReserved===true)return demoHomeDestination(access);
  const initialSchool=selectedMembership(access,uid);
  let fallback=initialSchool?schoolHome(initialSchool)+"?schoolId="+encodeURIComponent(initialSchool.schoolId):workspaceHome(access);
  if(!candidate)return fallback;
  try{
    const base=new URL(".",location.href),target=new URL(candidate,base);
    let page=target.pathname.slice(base.pathname.length);
    if(target.origin!==base.origin||!target.pathname.startsWith(base.pathname)||page.includes("/"))return fallback;
    const requested=target.searchParams.get("schoolId")||"";
    const school=selectedMembership(access,uid,requested);
    if(school){
      if(requested&&requested!==school.schoolId)return fallback;
      fallback=schoolHome(school)+"?schoolId="+encodeURIComponent(school.schoolId);
      access=scopeMultiSchoolAccess(access,school);
      access={...access,v4OnlyStudent:school.compatibilityMode==="v4_only"&&access.schoolStudent&&!access.schoolTeacher&&!access.schoolAdmin&&!access.schoolRegistrar,v4OnlyTeacher:school.compatibilityMode==="v4_only"&&access.schoolTeacher};
      target.searchParams.set("schoolId",school.schoolId);
    }
    if(access.v4OnlyStudent){
      const v4StudentRoutes={
        "student-dashboard.html":"school-student-projects.html",
        "student-assessments.html":"school-student-assessments.html",
        "student-settings.html":"school-student-settings.html"
      };
      page=v4StudentRoutes[page]||page;
    }
    if(access.v4OnlyTeacher){
      const v4Routes={
        "gradebook.html":"school-gradebook.html","repofetch.html":"school-gradebook.html",
        "repobank.html":"school-gradebook.html","grading.html":"school-gradebook.html",
        "activity-grader.html":"school-gradebook.html","group-inspector.html":"school-gradebook.html",
        "contribution-inspector.html":"school-gradebook.html","assessment-evidence-review.html":"school-gradebook.html",
        "submissions.html":"school-gradebook.html","studio-submissions.html":"school-gradebook.html",
        "assessment-studio.html":"teacher-assessment-library.html"
      };
      page=v4Routes[page]||page;
    }
    const allowed=page==="platform-announcements.html"&&(access.platformAdmin||access.schoolAdmin||access.schoolRegistrar||access.schoolTeacher||access.schoolStudent||Boolean(access.role)||Boolean(access.students?.length))||page==="school-announcements.html"&&!access.platformAdmin&&(access.schoolAdmin||access.schoolRegistrar||access.schoolTeacher||access.schoolStudent)||page==="join-school.html"||page==="issues.html"||platformPages.has(page)&&access.platformAdmin||page==="owner-schools.html"&&access.role==="admin"||studentPages.has(page)&&(Boolean(access.role)||access.schoolAdmin||access.schoolStudent||access.students?.length)||staffPages.has(page)&&(Boolean(access.role)||access.schoolAdmin||access.schoolTeacher)||registrarPages.has(page)&&Boolean(access.schoolRegistrar)||schoolAdminPages.has(page)&&(access.schoolAdmin||access.role==="admin")||adminPages.has(page)&&access.role==="admin"||guestPages.has(page)&&!access.role&&!access.platformAdmin&&!access.schoolAdmin&&!access.schoolRegistrar&&!access.schoolStudent&&!access.students?.length;
    return allowed?page+target.search+target.hash:fallback;
  }catch{return fallback;}
}
export function rememberWorkspace(uid,schoolId=""){
  if(!uid)return;
  if(/\/(student|teacher)-home\.html$/.test(location.pathname))return;
  try{
    const target=new URL(location.href);
    if(target.searchParams.get("workspace")==="home")return;
    if(schoolId)target.searchParams.set("schoolId",schoolId);
    const candidate=target.pathname.split("/").pop()+target.search+target.hash;
    sessionStorage.setItem(workspaceKey(uid,schoolId),candidate);
  }catch{}
}

export function roleHome(role){
  return role==="student"?"student-home.html":
    role==="platformowner"?"platform-operations.html":
    role==="schooladmin"?"school-admin.html":
    role==="registrar"?"school-enrollment.html":
    role==="teacher"||role==="superadmin"?"teacher-home.html":
    role==="guest"?"guest-home.html":"";
}
function cachedRoleAllows(page,role){
  if(page==="issues.html")return ["student","teacher","registrar","schooladmin","superadmin"].includes(role);
  if(role==="student")return studentPages.has(page);
  if(role==="teacher")return staffPages.has(page);
  if(role==="registrar")return registrarPages.has(page);
  if(role==="schooladmin")return staffPages.has(page)||schoolAdminPages.has(page);
  if(role==="platformowner")return platformPages.has(page)||page==="issues.html"||page==="settings.html";
  if(role==="superadmin")return staffPages.has(page)||schoolAdminPages.has(page)||adminPages.has(page);
  if(role==="guest")return guestPages.has(page);
  return false;
}
/** Fast navigation hint for an already-authenticated session. Auth Guard still verifies access on protected pages. */
export function cachedWorkspaceDestination(user){
  if(!user?.uid)return "";
  let role="";
  try{role=localStorage.getItem("Adminerva_Role")||"";}catch{}
  const fallback=roleHome(role);
  if(!fallback)return "";
  let candidate="";
  try{
    const school=sessionStorage.getItem("Adminerva_last_verified_school_"+user.uid)||"";
    candidate=(school&&sessionStorage.getItem(workspaceKey(user.uid,school)))||sessionStorage.getItem(workspaceKey(user.uid))||"";
    if(school&&candidate){const savedSchool=new URL(candidate,location.href).searchParams.get("schoolId");if(savedSchool&&savedSchool!==school)candidate="";}
  }catch{}
  if(!candidate)return fallback;
  try{
    const base=new URL(".",location.href),target=new URL(candidate,base),page=target.pathname.slice(base.pathname.length);
    if(target.origin!==base.origin||!target.pathname.startsWith(base.pathname)||page.includes("/")||!cachedRoleAllows(page,role))return fallback;
    return page+target.search+target.hash;
  }catch{return fallback;}
}
