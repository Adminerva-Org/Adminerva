/**
 * Opt-in V4 account-menu school picker. Deploy after tenantSchools backend and
 * school migration are ready; the legacy admission/navigation remains unchanged.
 */
import {app,auth} from "./firebase-core.js?v=1.3.0";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
import {createVerifiedSchoolScope,renderSchoolSwitcher} from "./verified-school-scope.mjs?v=4.0.1";
const callable=httpsCallable(getFunctions(app,"asia-southeast1"),"tenantSchools");
const preferredKey=uid=>"Adminerva_last_verified_school_"+uid;
function preferred(uid) {try{return sessionStorage.getItem(preferredKey(uid))||null;}catch{return null;}}
function requestedSchool(uid){
  try{
    const query=new URL(location.href).searchParams.get("schoolId")||"";
    const nav=document.getElementById("adminerva-nav");
    const verified=nav?.dataset.verifiedAccountUid===uid;
    const platform=verified&&nav.dataset.platformAdmin==="true"?sessionStorage.getItem("Adminerva_platform_view_school")||"":"";
    const candidate=(verified?nav.dataset.verifiedSchoolId:"")||query||platform||preferred(uid)||"";
    return /^[a-z][a-z0-9-]{1,63}$/.test(candidate)?candidate:null;
  }catch{return preferred(uid);}
}
function remember(uid,id) {try{if(id)sessionStorage.setItem(preferredKey(uid),id);}catch{}}
export function createTenantSchoolPicker({host,status,onBeforeChange=async()=>{},onReady=()=>{}}) {
  const scope=createVerifiedSchoolScope({
    loadSchools:async preferredSchoolId=>(await callable({preferredSchoolId})).data,
    beforeChange:onBeforeChange,
    onChange:state=>{
      if(status)status.textContent=state.state==="checking"?"Checking school access…":
        state.state==="unavailable"?"School access is unavailable. Retry when connected.":
        state.state==="no_school"?"No verified school membership. Request an invitation.":
        state.state==="choose_school"?"Choose a school to continue.":"School access confirmed.";
      if(state.context){
        remember(state.context.uid,state.context.schoolId);
        document.documentElement.dataset.adminervaSchoolRoles=(state.context.roles||[]).join(",");
        const detail={
          schoolId:state.context.schoolId,roles:state.context.roles,
          compatibilityMode:state.context.compatibilityMode,enrollmentMode:state.context.enrollmentMode,generation:state.generation
        };
        document.documentElement.dataset.adminervaSchoolContext=JSON.stringify(detail);
        document.dispatchEvent(new CustomEvent("adminerva:school-ready",{detail}));
      }
      if(!state.context){
        delete document.documentElement.dataset.adminervaSchoolContext;
        delete document.documentElement.dataset.adminervaSchoolRoles;
      }
      renderSchoolSwitcher(host,{
        options:state.options||[],schoolId:state.context?.schoolId||null,
        onSelect:async schoolId=>{
          const uid=auth.currentUser?.uid;
          const response=await scope.refresh({uid,preferredSchoolId:schoolId});
          if(response?.schoolId!==schoolId)throw new Error("School access changed. Choose an available school.");
        }
      });
      if(state.context)onReady(scope);
    }
  });
  return {
    scope,
    async load() {
      await auth.authStateReady();
      const uid=auth.currentUser?.uid;
      if(!uid){scope.clear();return null;}
      return scope.refresh({uid,preferredSchoolId:requestedSchool(uid)});
    },
    signOut(){scope.clear();host.replaceChildren();host.hidden=true;}
  };
}
