import {actualSchoolChoices,chooseSchool,schoolHome} from "./school-navigation-context.mjs?v=20261207-school-scope";
import {app,auth} from "./firebase-core.js?v=1.3.0";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";

const api=httpsCallable(getFunctions(app,"asia-southeast1"),"tenantSchools");
const SCHOOL_KEY=uid=>"Adminerva_last_verified_school_"+uid;
const VIEW_SCHOOL="Adminerva_platform_view_school";
const VIEW_ROLE="Adminerva_platform_view_role";
const VIEW_TEST="Adminerva_platform_test_mode";
const VIEW_MODE="Adminerva_platform_school_mode";
let mountSequence=0;

function getSession(key){try{return sessionStorage.getItem(key)||"";}catch{return "";}}
function setSession(key,value){try{value?sessionStorage.setItem(key,value):sessionStorage.removeItem(key);}catch{}}
function rememberSchool(uid,schoolId){try{schoolId?sessionStorage.setItem(SCHOOL_KEY(uid),schoolId):sessionStorage.removeItem(SCHOOL_KEY(uid));}catch{}}
function field(labelText){
  const label=document.createElement("label");
  label.className="block px-2 py-1 text-[11px] font-bold uppercase tracking-wider text-slate-400";
  const text=document.createElement("span");text.textContent=labelText;label.append(text);
  const select=document.createElement("select");
  select.className="mt-1 w-full min-h-9 rounded-lg border border-slate-600 bg-slate-950 px-2 py-1.5 text-xs text-slate-100";
  label.append(select);return {label,select};
}
function routeForRole(role){
  if(role==="student")return "student-home.html";
  if(role==="teacher")return "teacher-home.html";
  if(role==="registrar")return "school-enrollment.html";
  return "school-admin.html";
}
function option(select,value,text,{selected=false}={}){
  const item=document.createElement("option");item.value=value;item.textContent=text;item.selected=selected;select.append(item);
}
function currentSchoolName(schools,id){return schools.find(s=>s.schoolId===id)?.name||id||"";}

export async function mountAccountContextSwitcher(root=document){
  const turn=++mountSequence;
  await auth.authStateReady();
  if(turn!==mountSequence)return;
  const user=auth.currentUser,menu=root.querySelector(".av-account-menu .av-nav-menu-panel");
  if(!user||!menu)return;

  let host=menu.querySelector("#av-account-context");
  if(!host){
    host=document.createElement("div");host.id="av-account-context";
    host.className="border-b border-slate-700 pb-2 mb-2";
    menu.prepend(host);
  }
  host.hidden=false;host.replaceChildren();
  const active=()=>turn===mountSequence&&auth.currentUser?.uid===user.uid&&host.isConnected;
  const loading=document.createElement("p");
  loading.className="px-3 py-2 text-xs text-slate-400";loading.textContent="Loading school context…";host.append(loading);

  let payload;
  try{payload=(await api({preferredSchoolId:getSession(VIEW_SCHOOL)||getSession(SCHOOL_KEY(user.uid))||null})).data||{};}
  catch(error){if(active()){
    loading.textContent=error?.message||"School context unavailable.";
    const retry=document.createElement("button");retry.type="button";retry.className="px-3 py-2 text-xs text-slate-200 underline";retry.textContent="Retry school context";retry.addEventListener("click",()=>void mountAccountContextSwitcher(root));host.append(retry);
  }return;}
  if(!active())return;
  const schools=Array.isArray(payload.schools)?payload.schools:[],platformAdmin=payload.platformAdmin===true;
  host.replaceChildren();

  if(platformAdmin){
    if(getSession(VIEW_SCHOOL)&&!schools.some(s=>s.schoolId===getSession(VIEW_SCHOOL))){for(const key of [VIEW_SCHOOL,VIEW_MODE,VIEW_ROLE,VIEW_TEST])setSession(key,"");rememberSchool(user.uid,"");}
    const schoolField=field("View context");
    option(schoolField.select,"","System administration",{selected:!getSession(VIEW_SCHOOL)});
    const selectedSchool=getSession(VIEW_SCHOOL);
    for(const school of schools){
      const state=String(school.schoolState||"").trim();
      const legacy=(school.compatibilityMode||"legacy_allowed")==="legacy_allowed";
      const suffix=[state?state[0].toUpperCase()+state.slice(1):"",legacy?"legacy":"standard"].filter(Boolean).join(" · ");
      option(schoolField.select,school.schoolId,(school.name||school.schoolId)+(suffix?" · "+suffix:""),{selected:school.schoolId===selectedSchool});
    }
    host.append(schoolField.label);

    const modeField=field("School access mode");
    modeField.label.classList.toggle("hidden",!selectedSchool);
    const selectedMode=getSession(VIEW_MODE)||"preview";
    option(modeField.select,"assist","Assist school · real, audited changes",{selected:selectedMode==="assist"});
    option(modeField.select,"preview","Preview/test role · temporary changes",{selected:selectedMode!=="assist"});
    host.append(modeField.label);

    const roleField=field("Preview as role");
    roleField.label.classList.toggle("hidden",!selectedSchool||selectedMode==="assist");
    const selectedRole=getSession(VIEW_ROLE)||"schooladmin";
    option(roleField.select,"schooladmin","School administrator",{selected:selectedRole==="schooladmin"});
    option(roleField.select,"teacher","Teacher",{selected:selectedRole==="teacher"});
    option(roleField.select,"student","Student",{selected:selectedRole==="student"});
    host.append(roleField.label);

    const note=document.createElement("p");note.className="px-2 pt-1.5 text-[10px] leading-4 text-slate-500";
    note.textContent=!selectedSchool
      ?"System-wide administration"
      :selectedMode==="assist"
        ?"System Admin assistance · "+currentSchoolName(schools,selectedSchool)+" · real changes are saved and attributed to the System Admin"
        :"Temporary System Admin role preview · "+currentSchoolName(schools,selectedSchool)+" · school changes are not saved";
    host.append(note);

    schoolField.select.addEventListener("change",()=>{
      if(!active())return;
      const schoolId=schoolField.select.value;
      if(!schoolId){
        setSession(VIEW_SCHOOL,"");setSession(VIEW_ROLE,"");setSession(VIEW_TEST,"");setSession(VIEW_MODE,"");rememberSchool(user.uid,"");
        location.href="platform-operations.html";return;
      }
      setSession(VIEW_SCHOOL,schoolId);
      const mode=getSession(VIEW_MODE)||"preview";setSession(VIEW_MODE,mode);
      const role=getSession(VIEW_ROLE)||"schooladmin";setSession(VIEW_ROLE,role);
      setSession(VIEW_TEST,mode==="preview"?"1":"");
      rememberSchool(user.uid,schoolId);
      location.href=mode==="assist"?"school-admin.html":routeForRole(role);
    });
    modeField.select.addEventListener("change",()=>{
      if(!active())return;
      const schoolId=getSession(VIEW_SCHOOL);if(!schoolId)return;
      const mode=modeField.select.value==="assist"?"assist":"preview";
      setSession(VIEW_MODE,mode);setSession(VIEW_TEST,mode==="preview"?"1":"");
      if(mode==="assist")setSession(VIEW_ROLE,"schooladmin");
      rememberSchool(user.uid,schoolId);
      location.href=mode==="assist"?"school-admin.html":routeForRole(getSession(VIEW_ROLE)||"schooladmin");
    });
    roleField.select.addEventListener("change",()=>{
      if(!active())return;
      const schoolId=getSession(VIEW_SCHOOL);
      if(!schoolId)return;
      setSession(VIEW_ROLE,roleField.select.value);setSession(VIEW_MODE,"preview");setSession(VIEW_TEST,"1");rememberSchool(user.uid,schoolId);
      location.href=routeForRole(roleField.select.value);
    });
    return;
  }

  const actualSchools=actualSchoolChoices(schools);
  if(actualSchools.length>1){
    const requested=new URLSearchParams(location.search).get("schoolId")||"";
    const selected=chooseSchool(actualSchools,{requested,remembered:getSession(SCHOOL_KEY(user.uid))||payload.selection?.schoolId}).schoolId;
    rememberSchool(user.uid,selected);
    const schoolField=field("School");
    for(const school of actualSchools)option(schoolField.select,school.schoolId,school.name||school.schoolId,{selected:school.schoolId===selected});
    host.append(schoolField.label);
    schoolField.select.addEventListener("change",()=>{
      if(!active())return;
      rememberSchool(user.uid,schoolField.select.value);
      document.dispatchEvent(new CustomEvent("adminerva:context-changed",{detail:{schoolId:schoolField.select.value}}));
      // A previous school's URL can otherwise override the new remembered choice.
      // Do not carry class, task, person or assessment identifiers across schools.
      const target=actualSchools.find(s=>s.schoolId===schoolField.select.value);
      if(!target)return;
      const next=new URL(schoolHome(target),location.href);
      next.searchParams.set("schoolId",target.schoolId);
      location.replace(next.href);
    });
  }else if(actualSchools.length===1){
    const school=document.createElement("div");school.className="px-3 py-2";
    const label=document.createElement("span");label.className="block text-[10px] uppercase tracking-wider text-slate-500";label.textContent="School";
    const name=document.createElement("strong");name.className="block text-xs text-slate-100 mt-1";name.textContent=actualSchools[0].name||actualSchools[0].schoolId;
    school.append(label,name);host.append(school);
  }else host.hidden=true;
}
