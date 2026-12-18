import {app,auth} from "./firebase-core.js?v=1.3.0";
import {onAuthStateChanged} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-auth.js";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
const $=id=>document.getElementById(id),api=httpsCallable(getFunctions(app,"asia-southeast1"),"platformOperations");
const views={audit:["Platform Audit Log","Bounded administrative audit metadata; reasons, notes and private payloads are excluded.","governance_audit"],security:["Security Events","Administrative access and account changes only; not a complete sign-in or threat log.","governance_security"],access:["Privileged Access Review","Explicit platform administrator grants and verified identity status; not all effective authority or legacy owner access.","governance_access"],permission:["Permission Inspector","Inspect one exact account and institution. Recorded membership and explicit grants only; not a resource-level access decision.","governance_permission"],session:["Session Review","Recorded authentication timestamps only. Last sign-in and token-valid-after are not live sessions.","governance_session"],recovery:["Account Recovery Review","Review one exact identity before using existing authorized Platform Users recovery controls.","governance_recovery"]};
const requested=new URLSearchParams(location.search).get("view")||"audit",view=Object.hasOwn(views,requested)?requested:null,mode=view?views[view]:null;
const exact=["permission","session","recovery"].includes(view);
let epoch=0,owner="",busy=false,rows=[],page=0;
const el=(tag,value="")=>{const n=document.createElement(tag);n.textContent=String(value);return n;};
const human=v=>String(v??"unknown").replaceAll("_"," ");
const time=v=>Number.isFinite(v)&&v>0?new Date(v).toLocaleString("en-PH",{timeZone:"Asia/Manila"})+" PHT":"Not recorded";
const status=v=>$("pg-status").textContent=v;
const admitted=()=>{const d=$("adminerva-nav").dataset;return Boolean(mode&&owner&&auth.currentUser?.uid===owner&&d.verifiedAccountUid===owner&&d.platformAdmin==="true"&&!d.platformViewSchool&&d.platformTestMode!=="true"&&d.platformAssistMode!=="true");};
function sync(){ $("pg-load").disabled=busy||!admitted();for(const id of ["pg-target","pg-school","pg-reason"])$(id).disabled=busy||!admitted(); }
function clear(){rows=[];page=0;$("pg-results").hidden=true;$("pg-rows").replaceChildren();$("pg-filter").value="";$("pg-coverage").textContent="";$("pg-page").textContent="";$("pg-exact").replaceChildren();}
function render(){
 if(exact)return;
 const q=$("pg-filter").value.trim().toLowerCase(),filtered=rows.filter(r=>Object.values(r).some(v=>String(v??"").toLowerCase().includes(q))),pages=Math.max(1,Math.ceil(filtered.length/25));
 page=Math.min(page,pages-1);const host=$("pg-rows");host.replaceChildren();
 for(const row of filtered.slice(page*25,(page+1)*25)){
  const n=el("article");n.className="pg-row";
  if(view==="access")n.append(el("strong",row.uid||"Unrecognized grant ID"),el("p",human(row.role)+" · "+human(row.status)+" · identity: "+human(row.identity)),el("p","Revision: "+(row.revision??"unknown")));
  else n.append(el("strong",human(row.action)),el("p",time(row.at)+" · "+row.source+(row.category?" · "+human(row.category):"")),el("p","Actor: "+(row.actorUid||"not recorded")+" · Target: "+(row.targetUid||"not recorded")),el("p","School: "+(row.schoolId||"not recorded")+" · Resource: "+(row.resourceId||"not recorded")));
  host.append(n);
 }
 if(!filtered.length)host.append(el("p","No matching records in the returned sample."));
 $("pg-page").textContent=(page+1)+"/"+pages+" · "+filtered.length+" loaded matches";$("pg-prev").disabled=page===0;$("pg-next").disabled=page>=pages-1;
}
function renderExact(result,uid,school){
 if(!result||result.uid!==uid||result.mode!==view||(view==="permission"&&result.schoolId!==school))throw Error("Review scope mismatch");
 const host=$("pg-exact"),row=el("article");row.className="pg-row";
 const field=(label,value)=>{const p=el("p");p.append(el("strong",label+": "),document.createTextNode(String(value??"unknown")));row.append(p);};
 const verdict=v=>v===true?"yes":v===false?"no":"unknown";
 field("Account UID",result.uid);field("Identity",human(result.identity));field("Reviewed",time(result.observedAt));
 if(view==="permission"){
  field("Institution",result.schoolId);field("Institution state",human(result.schoolState));field("Membership",human(result.membershipState));field("Recorded active roles",result.roles?.join(", ")||"None confirmed");field("Explicit platform grant",human(result.explicitPlatformGrant));field("Ordinary active/pilot membership eligibility",verdict(result.membershipEligible));field("Draft school administrator eligibility",verdict(result.draftAdminEligible));
  row.append(el("p","Eligibility is not effective access. Legacy owner authority, resource permissions, individual callable gates and current tokens are not evaluated."));
 }else{
  field("Last recorded sign-in",time(result.lastSignInAt));field("Tokens valid after",time(result.tokensValidAfter));field("Active sessions","Not measured");
  if(view==="recovery"){field("Recovery review",human(result.recoveryState));field("Password configured","Not verified");row.append(el("p","No reset, account creation, restoration or other mutation has occurred."));}
 }
 if(["enabled_verified","enabled_unverified","disabled"].includes(result.identity)){
  const link=el("a","Open exact account in Platform Users");link.href="system-users.html?workspace=platform-governance#account="+encodeURIComponent(uid);row.append(link);
 }
 host.append(row);$("pg-coverage").textContent="Exact recorded evidence; no access or session changes performed.";
}
if(mode){$("pg-title").textContent=mode[0];$("pg-description").textContent=mode[1];$("pg-"+view+"-tab").setAttribute("aria-current","page");}
$("pg-target-wrap").hidden=!exact;$("pg-target").required=exact;$("pg-school-wrap").hidden=view!=="permission";$("pg-school").required=view==="permission";$("pg-list-controls").hidden=exact;
$("pg-reason-wrap").hidden=view==="access";$("pg-reason").required=Boolean(mode&&view!=="access");
$("pg-form").addEventListener("submit",async e=>{
 e.preventDefault();if(!admitted()||busy)return;
 const reason=$("pg-reason").value.trim();if(view!=="access"&&(reason.length<12||reason.length>300)){status("Enter a 12–300 character investigation reason.");return;}
 const targetUid=$("pg-target").value.trim(),reviewSchoolId=$("pg-school").value.trim();
 if(exact&&(!targetUid||view==="permission"&&!reviewSchoolId)){status("Enter the exact account UID and required institution ID.");return;}
 const turn=epoch,uid=owner;busy=true;clear();sync();status("Loading audited review…");
 try{
  const result=(await api({action:mode[2],...(view==="access"?{}:{reason}),...(exact?{targetUid}:{}),...(view==="permission"?{reviewSchoolId}:{})})).data;
  if(turn!==epoch||uid!==owner||!admitted())return;
  if(exact)renderExact(result,targetUid,reviewSchoolId);
  else if(view==="access"){
   if(!Array.isArray(result?.grants))throw Error("Unavailable");
   rows=result.grants;
   $("pg-coverage").textContent="Explicit grants: "+rows.length+(result.capped?" (capped at 100)":"")+" · identity source: "+human(result.identityState)+". Missing or unavailable identity evidence is not proof of access.";
  }else{
   if(!Array.isArray(result?.rows)||!Array.isArray(result?.sources))throw Error("Unavailable");
   rows=result.rows;
   $("pg-coverage").textContent=result.sources.map(s=>s.source+": "+human(s.state)+(s.capped?" (newest 100 only)":"")).join(" · ")+(view==="security"?" · "+result.scannedRows+" audit rows reviewed; absence is not proof of security.":"");
  }
  $("pg-results").hidden=false;render();status("Review loaded; records are read-only.");
 }catch(e){if(turn===epoch&&uid===owner){clear();status(e?.code==="functions/permission-denied"?"Platform Administrator access required.":"Review unavailable. Retry.");}}
 finally{if(turn===epoch){busy=false;sync();}}
});
$("pg-filter").addEventListener("input",()=>{page=0;render();});$("pg-prev").addEventListener("click",()=>{page--;render();});$("pg-next").addEventListener("click",()=>{page++;render();});
for(const id of ["pg-target","pg-school"])$(id).addEventListener("input",()=>{clear();status("Review target changed. Load review again.");});
function roleChanged(){++epoch;busy=false;clear();$("pg-reason").value="";$("pg-target").value="";$("pg-school").value="";status(!mode?"This governance tool has not been integrated.":admitted()?"Select Load review to continue.":"Verified platform workspace required.");sync();}
document.addEventListener("adminerva:role-ready",roleChanged);
onAuthStateChanged(auth,user=>{owner=user?.emailVerified?user.uid:"";roleChanged();});
