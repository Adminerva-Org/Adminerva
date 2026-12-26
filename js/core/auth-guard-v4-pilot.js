import {actualSchoolChoices,chooseSchool,schoolHome,scopeMultiSchoolAccess} from "./school-navigation-context.mjs?v=20261207-school-scope";
import {resolveAccountAccess} from "./staff-session-v4-pilot.mjs?v=20261225-demo-entry1";
import {activateConnectionOwner,writeConnectionPreferences,clearConnectionPreferences} from "./connection-cache.mjs?v=1.3.0";
import {rememberWorkspace,roleHome,demoHomeDestination} from "./session-destination-v4-pilot.mjs?v=20261225-demo-entry1";
/** Verified account admission, workspace visibility and sign-out routing. */
import { auth } from "./firebase-core.js?v=1.3.0";
import {
  onAuthStateChanged,
  signOut,
} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-auth.js";

const currentPath = window.location.pathname.toLowerCase();
const isLoginPage = currentPath.includes("login.html");
const isReservedNavigationPage=currentPath.endsWith("/future-workspace.html");
// Only these four public documents may opt into a verified navigation shell.
// This is presentation-only, never a bypass for protected page admission.
const publicHomeShell=/\/(downloads|opportunities|pulse|patch-notes)\.html$/.test(currentPath)&&new URLSearchParams(location.search).get("workspace")==="home";
let admittedUid;
let checkingAccess=false,accessGate=null,accessEpoch=0;
function replacePage(destination){
  const target=new URL(destination,location.href);
  if(target.href!==location.href)window.location.replace(target.href);
}
const guardedSignOut = async () => {
  try{clearConnectionPreferences();}catch{}
  try{const push=await import("./push-notifications.mjs?v=1.3.6");await push.departPushAccount();}
  catch(error){console.warn("Push registration cleanup skipped during sign-out:",error?.message||error);}
  return signOut(auth);
};

function showAccessRecovery(message){
  if(publicHomeShell)return; // Public content remains available if verification fails.
  if(!accessGate){
    accessGate=document.createElement("section");accessGate.id="account-access-recovery";
    accessGate.setAttribute("role","dialog");accessGate.setAttribute("aria-modal","true");accessGate.setAttribute("aria-labelledby","access-recovery-title");
    accessGate.style.cssText="position:fixed;inset:0;z-index:10000;display:grid;place-content:center;padding:24px;background:#eef3fa;color:#17324d;font:16px/1.6 system-ui;text-align:left;";
    accessGate.innerHTML='<div style="max-width:520px;background:white;padding:32px;border:1px solid #cad7e8;border-radius:18px;box-shadow:0 14px 40px #16395812"><h1 id="access-recovery-title" style="font-size:24px;font-weight:750;margin:0 0 12px">Let’s reconnect your workspace</h1><p data-recovery-message role="status"></p><p style="font-size:14px;color:#567086">Your account stays signed in. School data remains protected while we check access.</p><div style="display:flex;flex-wrap:wrap;gap:12px;margin-top:20px"><button type="button" data-recovery-retry style="padding:12px 18px;background:#2458bd;color:white;border:0;border-radius:8px;font-weight:700">Retry access check</button><a href="wiki.html#support" style="padding:12px;color:#2458bd">Read help</a><button type="button" data-recovery-signout style="padding:12px;background:white;border:1px solid #cad7e8;border-radius:8px">Sign out</button></div></div>';
    document.documentElement.append(accessGate);
    accessGate.querySelector("[data-recovery-retry]").onclick=()=>void checkAccess(auth.currentUser);
    accessGate.querySelector("[data-recovery-signout]").onclick=async()=>{await guardedSignOut();location.assign("login.html?switch=1");};
    accessGate.addEventListener("keydown",event=>{if(event.key!=="Tab")return;const controls=[...accessGate.querySelectorAll("button,a[href]")].filter(control=>!control.disabled),first=controls[0],last=controls.at(-1);if(event.shiftKey&&document.activeElement===first){event.preventDefault();last.focus();}else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus();}});
  }
  document.body.inert=true;
  accessGate.hidden=false;accessGate.querySelector("[data-recovery-message]").textContent=message;
  accessGate.querySelector("[data-recovery-retry]").disabled=false;
  accessGate.querySelector("[data-recovery-retry]").focus();
}
function dismissAccessRecovery(){if(accessGate)accessGate.hidden=true;document.body.inert=false;}
function exitPlatformRoleTest(){
  try{
    sessionStorage.removeItem("Adminerva_platform_view_school");
    sessionStorage.removeItem("Adminerva_platform_view_role");
    sessionStorage.removeItem("Adminerva_platform_test_mode");
    sessionStorage.removeItem("Adminerva_platform_school_mode");
  }catch{}
  replacePage("platform-operations.html");
}
function mountPlatformSchoolBanner({schoolName,role,assist=false}){
  let banner=document.getElementById("adminerva-platform-role-test");
  if(!banner){
    banner=document.createElement("aside");banner.id="adminerva-platform-role-test";
    banner.setAttribute("role","status");
    const inner=document.createElement("div");inner.style.cssText="max-width:1536px;margin:0 auto;display:flex;align-items:center;justify-content:center;gap:.75rem;flex-wrap:wrap;text-align:center";
    const label=document.createElement("span");label.dataset.roleTestLabel="";
    const exit=document.createElement("button");exit.type="button";
    exit.addEventListener("click",exitPlatformRoleTest);inner.append(label,exit);banner.append(inner);
    const nav=document.getElementById("adminerva-nav");
    if(nav?.parentNode)nav.insertAdjacentElement("afterend",banner);else document.body.prepend(banner);
  }
  const label=banner.querySelector("[data-role-test-label]"),exit=banner.querySelector("button");
  if(assist){
    banner.style.cssText="position:relative;z-index:45;background:#ecfeff;border-bottom:1px solid #0891b2;color:#164e63;padding:.55rem 1rem;font:700 13px/1.35 system-ui;";
    exit.textContent="Exit school assistance";
    exit.style.cssText="border:1px solid #0891b2;background:white;color:#155e75;border-radius:.55rem;padding:.35rem .65rem;font-weight:800;cursor:pointer";
    label.textContent="SYSTEM ADMIN ASSIST · "+schoolName+" · real changes are saved and attributed to System Admin";
  }else{
    const readableRole={schooladmin:"School Administrator",registrar:"Registrar",teacher:"Teacher",student:"Student"}[role]||role;
    banner.style.cssText="position:relative;z-index:45;background:#fffbeb;border-bottom:1px solid #f59e0b;color:#78350f;padding:.55rem 1rem;font:600 13px/1.35 system-ui;";
    exit.textContent="Exit role preview";
    exit.style.cssText="border:1px solid #d97706;background:#fff7ed;color:#92400e;border-radius:.55rem;padding:.35rem .65rem;font-weight:800;cursor:pointer";
    label.textContent="SYSTEM ADMIN PREVIEW · "+schoolName+" · "+readableRole+" · temporary test session — school changes are not saved";
  }
}

// 🚨 TIER 1: The Master Key (Can access system API settings)

// 🚨 TIER 2: The Instructor (Can access grading and rosters)

async function checkAccess(user){
  if(checkingAccess)return;
  checkingAccess=true;
  const check=++accessEpoch;
  if(accessGate)accessGate.querySelector("[data-recovery-retry]").disabled=true;
  try{if (user?.uid) activateConnectionOwner(user.uid);else clearConnectionPreferences();}catch{}
  if(admittedUid!==undefined&&admittedUid!==(user?.uid||null)){
    if(publicHomeShell){
      const navigation=document.getElementById("adminerva-nav");
      if(navigation){navigation.hidden=true;delete navigation.dataset.verifiedRole;delete navigation.dataset.verifiedAccountUid;}
      document.getElementById("adminerva-public-nav")?.removeAttribute("hidden");
      const target=new URL(location.href);target.searchParams.delete("workspace");window.location.replace(target.href);
    }
    else window.location.replace("login.html?error=account-changed");checkingAccess=false;return;
  }
  admittedUid=user?.uid||null;
  const endLoading = (!publicHomeShell&&window.beginLoading?.("Checking account and page access…")) || (() => {});
  try {
  if (!user) {
    if (!isLoginPage&&!publicHomeShell) {const destination=new URL("login.html",location.href);destination.searchParams.set("returnTo",location.pathname.split("/").pop()+location.search+location.hash);window.location.replace(destination.href);}
    return;
  }

  if(!user.emailVerified||!user.email){if(!publicHomeShell){await guardedSignOut();replacePage("login.html?error=verified-email-required");}return;}
  const userEmail = user.email.toLowerCase();
  let access;
  try {access=await resolveAccountAccess(user);}
  catch {if(check===accessEpoch&&auth.currentUser?.uid===user.uid)showAccessRecovery("We couldn’t check your school access. Check your connection, then retry. If it continues, ask your school administrator to review access.");return;}
  if(check!==accessEpoch||auth.currentUser?.uid!==user.uid)return;
  if(access.demoReserved===true){
    // Do not set verifiedRole, remember ordinary pages or publish role-ready.
    if(!publicHomeShell)replacePage(demoHomeDestination(access));
    return;
  }
  const hasVerifiedV4Role=Boolean(access.platformAdmin||access.schoolAdmin||access.schoolRegistrar||access.schoolTeacher||access.schoolStudent);
  if(access.staffLookupUnavailable&&!hasVerifiedV4Role){
    showAccessRecovery("Your school access check is temporarily unavailable. Your account remains signed in. Please retry before continuing.");return;
  }
  // Select one verified membership before deriving normal school role flags.
  // Platform assistance/preview and single-school legacy compatibility are unchanged.
  const accountAccess=access;
  const choices=actualSchoolChoices(access.v4Schools);
  let requestedSchool="",rememberedSchool="";
  try{requestedSchool=new URL(location.href).searchParams.get("schoolId")||"";rememberedSchool=sessionStorage.getItem("Adminerva_last_verified_school_"+user.uid)||"";}catch{}
  const schoolChoice=chooseSchool(choices,{requested:requestedSchool,remembered:rememberedSchool});
  if(schoolChoice&&!access.platformAdmin&&access.legacyRole!=="admin"&&choices.length>1){
    try{sessionStorage.setItem("Adminerva_last_verified_school_"+user.uid,schoolChoice.schoolId);}catch{}
    if(requestedSchool&&!choices.some(s=>s.schoolId===requestedSchool)){
      if(!publicHomeShell){replacePage(schoolHome(schoolChoice)+"?schoolId="+encodeURIComponent(schoolChoice.schoolId));return;}
      return; // Invalid explicit school hint: stay public, do not select a different school silently.
    }
    access=scopeMultiSchoolAccess(access,schoolChoice);
  }
  const admittedRole=access.role;
  const v4Cutover=access.v4Cutover===true;
  if (["admin", "teacher"].includes(admittedRole) && auth.currentUser?.uid === user.uid) {
    try{writeConnectionPreferences(user.uid, access.teachers?.[0]?.data?.() || {});}catch{}
  }

  // 1. Strict Whitelist Enforcement
  if (!admittedRole && !access.platformAdmin && !access.schoolAdmin && !access.schoolRegistrar && !access.schoolStudent) {
    try {
      if (access.needsTeacherApproval || !access.students.length) {
        if(!publicHomeShell)replacePage(roleHome("guest"));
        return; // Halt execution
      }
    } catch (error) {
      console.error("Database connection error:", error);
      showAccessRecovery("Your school access could not be confirmed. Retry the check or contact your school administrator.");
      return;
    }
  }

  // 2. Determine absolute hardware role based strictly on the verified email
  let actualRole="student";
  if(admittedRole==="admin")actualRole="superadmin";
  else if(access.platformAdmin)actualRole="platformowner";
  else if(access.schoolAdmin)actualRole="schooladmin";
  else if(access.schoolRegistrar)actualRole="registrar";
  else if(admittedRole==="teacher")actualRole="teacher";

  let activeRole = actualRole;
  let platformViewRole="",platformViewSchool="",platformSchoolMode="";
  if(access.platformAdmin){
    try{
      platformViewRole=sessionStorage.getItem("Adminerva_platform_view_role")||"";
      platformViewSchool=sessionStorage.getItem("Adminerva_platform_view_school")||"";
      platformSchoolMode=sessionStorage.getItem("Adminerva_platform_school_mode")||"";
    }catch{}
    if(!platformViewSchool){
      platformViewRole="";platformSchoolMode="";
    }else{
      if(!["assist","preview"].includes(platformSchoolMode))platformSchoolMode="preview";
      if(platformSchoolMode==="assist")platformViewRole="schooladmin";
      else if(!["schooladmin","registrar","teacher","student"].includes(platformViewRole))platformViewRole="schooladmin";
    }
  }
  const platformSchoolView=Boolean(access.platformAdmin&&platformViewRole&&platformViewSchool);
  const platformAssistMode=Boolean(platformSchoolView&&platformSchoolMode==="assist");
  const platformTestMode=Boolean(platformSchoolView&&!platformAssistMode);

  // Platform administrators may enter an explicit school/role context. This
  // remains server-authorized; browser state only chooses which authorized
  // context the platform admin wants to operate.
  if(platformSchoolView){
    activeRole=platformViewRole;
    localStorage.setItem("Adminerva_Role",activeRole);
    localStorage.removeItem("Adminerva_Mock_Role");
  }else if(actualRole==="superadmin"||(actualRole==="teacher"&&access.legacyRole==="teacher")){
    const mockRole=localStorage.getItem("Adminerva_Mock_Role");
    if((actualRole==="superadmin"?["superadmin","teacher","student"]:["teacher","student"]).includes(mockRole))
      activeRole=mockRole;
    localStorage.setItem("Adminerva_Role",activeRole);
  }else{
    localStorage.setItem("Adminerva_Role",actualRole);
    localStorage.removeItem("Adminerva_Mock_Role");
    activeRole=actualRole;
  }
  // Public Home resources contain no private school data. Keep all ordinary
  // route restrictions intact for every other document.
  const v4OnlyStudent=access.schoolStudent&&
    (v4Cutover||!access.students?.length)&&!access.schoolTeacher&&!access.schoolRegistrar&&!access.schoolAdmin;
  const v4OnlyTeacher=access.schoolTeacher&&!access.schoolRegistrar&&(v4Cutover||!["teacher","admin"].includes(access.legacyRole));
  if(!publicHomeShell){
  // School assist/preview must not silently enter the global operations context.
  if(platformSchoolView&&/\/(owner-schools|system-users|platform-logs|platform-operations|platform-governance|agency-headquarters|platform-runtime-lab|admin-analytics)\.html$/.test(currentPath)){
    replacePage(roleHome(activeRole)+"?schoolId="+encodeURIComponent(platformViewSchool));return;
  }
  const legacyAdminPage=currentPath.match(/\/(teacher-accounts|admin-analytics|admin-hub|users|manage-sections|manage-programs|manage-subjects)\.html$/)?.[1]||null;
  if(legacyAdminPage&&!(legacyAdminPage==="admin-analytics"&&access.platformAdmin&&!platformSchoolView)&&(admittedRole!=="admin"||v4Cutover)){
    if(access.schoolAdmin){
      const destination=legacyAdminPage==="users"?"people-access.html#people":
        ["teacher-accounts","manage-sections","manage-subjects"].includes(legacyAdminPage)?
          "people-access.html#classes":"school-admin.html";
      replacePage(destination);return;
    }
    if(v4Cutover&&access.platformAdmin){replacePage("platform-operations.html");return;}
    replacePage(roleHome(actualRole));return;
  }
  if(v4Cutover&&actualRole==="platformowner"&&currentPath.endsWith("/issues.html")){
    replacePage("platform-operations.html");return;
  }
  if(/\/(agency-headquarters|platform-runtime-lab)\.html$/.test(currentPath)&&(!access.platformAdmin||platformSchoolView||!["platformowner","superadmin"].includes(activeRole))){replacePage(roleHome(actualRole));return;}
  if(/\/platform-governance\.html$/.test(currentPath)&&(!access.platformAdmin||platformSchoolView)){replacePage(roleHome(actualRole));return;}
  if(/\/(owner-schools|system-users|platform-logs|platform-operations)\.html$/.test(currentPath)&&
     !(access.platformAdmin||admittedRole==="admin")){
    replacePage(roleHome(actualRole));return;
  }
  if(/\/(school-enrollment|school-student-records)\.html$/.test(currentPath)&&
     !(access.schoolAdmin||access.schoolRegistrar||admittedRole==="admin"||platformSchoolView)){
    replacePage(roleHome(actualRole));return;
  }
  if(/\/(school-admin|school-pilot|people-access|school-classes|school-profile|school-attendance|school-analytics|school-data-controls|school-cutover-readiness|school-onboarding-readiness|school-grading-schemes|school-class-records|school-academic-configuration|school-academic-structure)\.html$/.test(currentPath)&&
     !(access.schoolAdmin||admittedRole==="admin"||platformSchoolView)){
    replacePage(roleHome(actualRole));return;
  }
  if(/\/(teacher-assessment-library)\.html$/.test(currentPath)&&
     !(["teacher","admin"].includes(admittedRole)||platformSchoolView)){
    replacePage(roleHome(actualRole));return;
  }
  if(/\/(pilot-sandbox)\.html$/.test(currentPath)&&!(access.schoolTeacher||access.legacyRole==="teacher"||admittedRole==="teacher")){replacePage(roleHome(actualRole));return;}
  if(/\/(school-gradebook)\.html$/.test(currentPath)&&!(access.schoolTeacher||platformSchoolView)){
    replacePage(roleHome(actualRole));return;
  }
  if(/\/(class-record)\.html$/.test(currentPath)&&!(access.schoolTeacher||access.schoolAdmin||platformSchoolView)){
    replacePage(roleHome(actualRole));return;
  }
  if(actualRole==="schooladmin"&&!access.platformAdmin&&!access.schoolTeacher&&
     !/\/(platform-announcements|school-announcements|teacher-home|school-admin|school-pilot|people-access|school-enrollment|school-student-records|school-classes|school-profile|school-attendance|school-grading-schemes|school-class-records|school-academic-configuration|school-academic-structure|future-workspace|class-record|reclaim-inbox|settings|issues|join-school|wiki)\.html$/.test(currentPath)){
    replacePage("school-admin.html");return;
  }
  if(actualRole==="registrar"&&!access.schoolAdmin&&!access.schoolTeacher&&!isReservedNavigationPage&&
     !/\/(platform-announcements|school-announcements|school-enrollment|school-student-records|settings|issues|join-school|wiki)\.html$/.test(currentPath)){
    replacePage("school-enrollment.html");return;
  }
  if(actualRole==="platformowner"&&!platformSchoolView&&!access.schoolAdmin&&!access.schoolRegistrar&&!access.schoolTeacher&&!access.schoolStudent&&
     !/\/(platform-announcements|owner-schools|system-users|platform-logs|platform-operations|platform-governance|agency-headquarters|platform-runtime-lab|admin-analytics|settings|issues|wiki|patch-notes|future-workspace)\.html$/.test(currentPath)){
    replacePage("platform-operations.html");return;
  }
  if(/\/(school-student-projects|school-student-settings|school-student-assessments|school-student-grades|student-attendance-officer)\.html$/.test(currentPath)&&
     !(access.schoolStudent||(platformSchoolView&&activeRole==="student"))){
    replacePage(roleHome(actualRole));return;
  }
  if(v4OnlyStudent){
    const page=currentPath.split("/").pop();
    const allowed=new Set([
      "platform-announcements.html","school-announcements.html","student-home.html","student-attendance-officer.html","school-student-projects.html","school-student-settings.html",
      "school-student-assessments.html","school-student-grades.html",
      "student-dashboard.html","student-settings.html","student-assessments.html",
      "student-classroom.html","student-subject.html",
      "student-practice.html","student-playground.html","student-xml-lab.html","student-support.html",
      ...(access.platformAdmin&&!platformSchoolView?["owner-schools.html","system-users.html","platform-logs.html","platform-operations.html","platform-governance.html","agency-headquarters.html","platform-runtime-lab.html","admin-analytics.html","patch-notes.html"]:[]),
      "issues.html","join-school.html","wiki.html"
    ]);
    if(!allowed.has(page)&&!isReservedNavigationPage){replacePage("student-home.html");return;}
  }
  if(v4OnlyTeacher){
    const page=currentPath.split("/").pop();
    const allowed=new Set([
      "platform-announcements.html","school-announcements.html","teacher-home.html","teacher-classroom.html","teacher-advisory.html","teacher-assessment-library.html","school-gradebook.html","class-record.html","pilot-sandbox.html",
      "people-access.html","school-enrollment.html","school-admin.html","school-pilot.html","school-grading-schemes.html","school-class-records.html","school-academic-configuration.html","school-academic-structure.html","future-workspace.html",
      ...(access.schoolAdmin?["school-classes.html","school-profile.html","school-attendance.html","school-student-records.html"]:[]),
      "reclaim-inbox.html","learning-follow-up.html","teacher-analytics.html","practice-analytics.html",
      "assessment-studio.html","submissions.html","gradebook.html","repofetch.html","repobank.html",
      "grading.html","activity-grader.html","group-inspector.html","contribution-inspector.html",
      "assessment-evidence-review.html","studio-submissions.html",
      "lesson-planner.html","presentation.html","schedule.html","library.html",
      "settings.html","issues.html","join-school.html","wiki.html",
      ...(access.platformAdmin&&!platformSchoolView?["owner-schools.html","system-users.html","platform-logs.html","platform-operations.html","platform-governance.html","agency-headquarters.html","platform-runtime-lab.html","admin-analytics.html","patch-notes.html"]:[])
    ]);
    if(!allowed.has(page)){replacePage("teacher-home.html");return;}
  }
  const isIssuesPage = currentPath.includes("issues.html");

  // 4. Strict Routing Enforcement
  if (
    activeRole === "student" &&
    !currentPath.includes("student-") &&
    !currentPath.endsWith("/school-announcements.html") &&
    !currentPath.endsWith("/platform-announcements.html") &&
    !isLoginPage &&
    !isIssuesPage &&
    !isReservedNavigationPage &&
    !currentPath.endsWith("/wiki.html") &&
    !currentPath.endsWith("/join-school.html")
  ) {
    replacePage(roleHome("student"));
    return;
  }
  if (activeRole !== "student" && currentPath.endsWith("/student-home.html")) {
    replacePage(roleHome(activeRole));
    return;
  }

  }

  // Publish presentation state after admission and routing have succeeded.
  // Navigation may have rendered from a stale role cached by an earlier visit.
  const mockNotice = localStorage.getItem("Adminerva_Mock_Role")
    ? ` (Simulating: ${activeRole})` : "";
  const accountEmail = userEmail + mockNotice;
  const navigation = document.getElementById("adminerva-nav");
  const workspaceStorageSchoolId=!accountAccess.platformAdmin&&accountAccess.legacyRole!=="admin"&&choices.length>1?schoolChoice?.schoolId||"":"";
  if(navigation){
    navigation.dataset.verifiedRole=activeRole;
    navigation.dataset.verifiedAccountUid=user.uid;
    const actualSchools=actualSchoolChoices(accountAccess.v4Schools);
    const advisorySchools=actualSchools.filter(s=>s.roles?.includes("teacher")&&["active","pilot"].includes(s.schoolState)).map(s=>s.schoolId);
    const selectedSchool=schoolChoice?.schoolId||"";
    navigation.dataset.verifiedSchoolId=platformSchoolView?platformViewSchool:selectedSchool;
    navigation.dataset.workspaceStorageSchoolId=workspaceStorageSchoolId;
    navigation.dataset.verifiedAdvisorySchools=JSON.stringify(platformSchoolView||activeRole==="student"?[]:advisorySchools);
    navigation.dataset.verifiedAdvisorySchool=!platformSchoolView&&activeRole!=="student"&&advisorySchools.includes(selectedSchool)?selectedSchool:"";
    navigation.dataset.verifiedStudentSchools=JSON.stringify(actualSchools.filter(s=>s.roles?.includes("student")).map(s=>s.schoolId));
    navigation.dataset.accountEmail=accountEmail;
    navigation.dataset.platformAdmin=String(Boolean(access.platformAdmin));
    navigation.dataset.schoolAdmin=String(Boolean(access.schoolAdmin||(
      platformSchoolView&&activeRole==="schooladmin")));
    navigation.dataset.schoolRegistrar=String(Boolean(access.schoolRegistrar||(
      platformSchoolView&&activeRole==="registrar")));
    navigation.dataset.schoolTeacher=String(Boolean(access.schoolTeacher||(
      platformSchoolView&&["schooladmin","teacher"].includes(activeRole))));
    navigation.dataset.schoolStudent=String(Boolean(access.schoolStudent||(
      platformSchoolView&&activeRole==="student")));
    navigation.dataset.platformViewSchool=platformViewSchool;
    navigation.dataset.platformTestMode=String(Boolean(platformTestMode));
    navigation.dataset.platformAssistMode=String(Boolean(platformAssistMode));
    navigation.dataset.v4OnlyTeacher=String(Boolean(v4OnlyTeacher));
    navigation.dataset.v4OnlyStudent=String(Boolean(v4OnlyStudent));
    navigation.dataset.v4Cutover=String(Boolean(v4Cutover));
    navigation.dataset.legacyTeacher=String(access.legacyRole==="teacher");
  }
  document.dispatchEvent(new CustomEvent("adminerva:role-ready", {
    detail:{role:activeRole,platformAdmin:Boolean(access.platformAdmin),
      schoolAdmin:Boolean(access.schoolAdmin||(platformSchoolView&&activeRole==="schooladmin")),
      schoolRegistrar:Boolean(access.schoolRegistrar||(platformSchoolView&&activeRole==="registrar")),
      schoolTeacher:Boolean(access.schoolTeacher||(platformSchoolView&&["schooladmin","teacher"].includes(activeRole))),
      schoolStudent:Boolean(access.schoolStudent||(platformSchoolView&&activeRole==="student")),
      legacyTeacher:access.legacyRole==="teacher",v4OnlyTeacher,v4OnlyStudent,v4Cutover,
      platformTestMode,platformAssistMode,platformViewSchool}
  }));

  // Only verified administrator accounts see management shortcuts.
  if(actualRole==="superadmin"&&activeRole==="superadmin")
    document.querySelectorAll("[data-admin-only]").forEach(el=>el.classList.remove("hidden"));
  if(access.schoolAdmin&&activeRole==="schooladmin")
    document.querySelectorAll("[data-school-admin-only]").forEach(el=>el.classList.remove("hidden"));
  if(access.schoolTeacher&&activeRole!=="student")
    document.querySelectorAll("[data-school-teacher-only]").forEach(el=>el.classList.remove("hidden"));
  if(access.schoolStudent&&activeRole==="student")
    document.querySelectorAll("[data-school-student-only]").forEach(el=>el.classList.remove("hidden"));
  // 5. Security cleared: Display the UI
  dismissAccessRecovery();if(!publicHomeShell&&!platformSchoolView&&!isReservedNavigationPage)rememberWorkspace(user.uid,workspaceStorageSchoolId);
  const pageBody = document.getElementById("pageBody");
  if (pageBody) pageBody.classList.remove("hidden");
  if(platformSchoolView){
    const schoolName=access.v4Schools?.find(item=>item.schoolId===platformViewSchool)?.name||platformViewSchool;
    mountPlatformSchoolBanner({schoolName,role:activeRole,assist:platformAssistMode});
  }else document.getElementById("adminerva-platform-role-test")?.remove();

  const emailDisplay = document.getElementById("userEmailDisplay");
  if (emailDisplay) emailDisplay.textContent = accountEmail;
  } finally { checkingAccess=false;endLoading(); }
}
onAuthStateChanged(auth,user=>{if(checkingAccess&&admittedUid!==(user?.uid||null)){accessEpoch++;checkingAccess=false;}void checkAccess(user);});
window.addEventListener("online",()=>{if((accessGate&&!accessGate.hidden)||(publicHomeShell&&!document.getElementById("adminerva-nav")?.dataset.verifiedRole))void checkAccess(auth.currentUser);});

// Centralized Sign Out
document.addEventListener("click", (e) => {
  if (e.defaultPrevented) return;
  if (e.target && e.target.id === "signOutBtn") {
    e.preventDefault();
    guardedSignOut().then(() => {
      localStorage.removeItem("Adminerva_Role");
      localStorage.removeItem("Adminerva_Mock_Role");
      replacePage("login.html");
    });
  }
});