import {app,auth} from "./firebase-core.js?v=1.3.0";
import {onAuthStateChanged} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-auth.js";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
const $=id=>document.getElementById(id),api=httpsCallable(getFunctions(app,"asia-southeast1"),"platformOperations");
const view=new URLSearchParams(location.search).get("view"),security=view==="security",permission=view==="permission",session=view==="session",inspect=permission||session,audit=!inspect&&view!=="access",pageSize=25;
let epoch=0,owner="",busy=false,loaded=false,rows=[],page=0;
const el=(tag,value="",cls="")=>{const n=document.createElement(tag);n.textContent=value;n.className=cls;return n;};
const status=message=>$("pg-status").textContent=message;
const format=value=>Number.isFinite(value)&&value>0?new Date(value).toLocaleString("en-PH",{timeZone:"Asia/Manila"})+" PHT":"Not recorded";
const human=value=>String(value||"unknown").replaceAll("_"," ");
$("pg-title").textContent=permission?"Permission Inspector":session?"Session Review":security?"Security Events":audit?"Platform Audit Log":"Privileged Access Review";
$("pg-description").textContent=permission?"Inspect one exact account and school. This checks membership and explicit platform grants, not individual resource permissions or legacy owner authority.":session?"Review one account’s recorded authentication metadata. Last sign-in is not current presence; active sessions are not enumerated.":security?"Review recorded access and account security changes in the bounded administrative audit sample. This is not a login, threat detection or session monitor.":audit?"Review recorded administrative actions, not ordinary browser activity. Sensitive payloads and free-text reasons are excluded.":"Review explicit administrator grants alongside identity availability. No access is changed from this page.";
$("pg-"+(permission?"permission":session?"session":security?"security":audit?"audit":"access")+"-tab").setAttribute("aria-current","page");$("pg-reason-wrap").hidden=!(audit||inspect);$("pg-target-wrap").hidden=!inspect;$("pg-school-wrap").hidden=!permission;$("pg-filter-wrap").hidden=inspect;$("pg-paging").hidden=inspect;
function buttons(){for(const id of ["pg-load","pg-reason","pg-target","pg-school"])$(id).disabled=busy||!owner;for(const id of ["pg-search","pg-filter"])$(id).disabled=busy||!loaded;}
function clear(){rows=[];page=0;loaded=false;$("pg-summary").replaceChildren();$("pg-coverage").textContent="";$("pg-rows").replaceChildren();$("pg-page").textContent="—";$("pg-prev").disabled=$("pg-next").disabled=true;$("pg-search").value="";$("pg-filter").replaceChildren();}
function summary(items){const host=$("pg-summary");host.replaceChildren();for(const [label,value] of items){const tile=el("div","","opc-stat");tile.append(el("span",label),el("strong",String(value)));host.append(tile);}}
function render(){
 const q=$("pg-search").value.trim().toLowerCase(),filter=$("pg-filter").value;
 const filtered=rows.filter(row=>(!filter||(security?row.category:audit?row.source:row.status)===filter)&&(!q||Object.values(row).some(v=>String(v??"").toLowerCase().includes(q))));
 page=Math.max(0,Math.min(page,Math.ceil(filtered.length/pageSize)-1));const host=$("pg-rows");host.replaceChildren();
 for(const row of filtered.slice(page*pageSize,(page+1)*pageSize)){
  const card=el("article","","pg-row");
  if(audit){card.append(el("strong",human(row.action)),el("small",format(row.at)+" · "+(security?human(row.category)+" · ":"")+row.source));const d=el("details");d.append(el("summary","View recorded identifiers"));for(const [label,value] of [["Audit ID",row.id],["Actor",row.actorUid],["Target account",row.targetUid],["School",row.schoolId],["Resource",row.resourceId],["Revision",row.revision]])if(value!=null)d.append(el("p",label+": "+value));card.append(d);}
  else{card.append(el("strong",row.uid||"Unrecognized grant identifier"),el("small",human(row.status)+" · "+human(row.identity)+" · "+human(row.role)));if(row.revision!=null)card.append(el("small","Revision "+row.revision));}
  host.append(card);
 }
 if(!filtered.length)host.append(el("p","No matching records in the loaded sample.","opc-muted"));
 $("pg-page").textContent=filtered.length?(page*pageSize+1)+"–"+Math.min((page+1)*pageSize,filtered.length)+" of "+filtered.length+" loaded matches":"0 loaded matches";
 $("pg-prev").disabled=page===0;$("pg-next").disabled=(page+1)*pageSize>=filtered.length;
}
function options(values){$("pg-filter").replaceChildren();for(const v of ["",...values]){const option=el("option",v?human(v):"All");option.value=v;$("pg-filter").append(option);}}
async function load(){
 if(!owner||busy)return;const reason=$("pg-reason").value.trim();if((audit||inspect)&&(reason.length<12||reason.length>300)){status("Enter an investigation reason of 12–300 characters; avoid personal data.");return;}
 const targetUid=$("pg-target").value.trim(),schoolId=$("pg-school").value.trim();if(inspect&&(!targetUid||permission&&!schoolId)){status("Enter the exact account UID and required school ID.");return;}
 const turn=epoch,uid=owner;busy=true;clear();buttons();status("Loading authorized records…");
 try{const data=(await api({action:permission?"governance_permission":session?"governance_session":security?"governance_security":audit?"governance_audit":"governance_access",...((audit||inspect)?{reason}:{}),...(inspect?{targetUid,...(permission?{schoolId}:{})}:{})})).data;
  if(turn!==epoch||uid!==owner||auth.currentUser?.uid!==uid)return;
  if(inspect){
   if(data.uid!==targetUid||permission&&data.schoolId!==schoolId)throw Error("Inspection scope mismatch");
   const fields=permission?[["Account identity",human(data.identity)],["Institution",data.schoolId],["Institution state",human(data.schoolState)],["Membership",human(data.schoolMembership)],["Recognized roles",Array.isArray(data.roles)?data.roles.join(", ")||"None":"Unavailable"],["Explicit platform grant",human(data.explicitPlatformGrant)],["Ordinary active-school access",data.ordinarySchoolAccess===true?"Meets basic conditions":"Not established"]]:[["Account identity",human(data.identity)],["Last recorded sign-in",format(data.lastSignInAt)],["Token validity after",format(data.tokensValidAfter)],["Active sessions","Not measured"]];
   summary([["Account UID",data.uid]]);const card=el("article","","pg-row");for(const [label,value] of fields)card.append(el("p",label+": "+value));$("pg-rows").append(card);
   $("pg-coverage").textContent=permission?"Exact membership and explicit grant snapshot only. Draft onboarding, legacy owner authority, assist mode and resource-specific permissions are not evaluated.":"Authentication metadata only. No device enumeration, token disclosure, forced logout or presence inference.";
   loaded=true;status("Authorized review loaded.");return;
  }
  if(audit){rows=Array.isArray(data.rows)?data.rows:[];const sources=Array.isArray(data.sources)?data.sources:[];summary([[security?"Matching security events":"Loaded records",rows.length],["Available sources",sources.filter(s=>s.state==="available").length+" / 2"],["Capped sources",sources.filter(s=>s.capped).length]]);
   $("pg-coverage").textContent=sources.map(s=>s.source+": "+(s.state!=="available"?"unavailable":s.capped?"newest 100 only":"loaded")).join(" · ")+". Records without indexed creation timestamps may be absent. This is not a complete historical audit.";if(security){$("pg-coverage").textContent+=" Scanned "+data.scannedRows+" administrative records. Authentication failures and active sessions are not covered.";options([...new Set(rows.map(r=>r.category))]);}else options(sources.map(s=>s.source));}
  else{rows=Array.isArray(data.grants)?data.grants:[];summary([["Explicit grants loaded",rows.length],["Active grants",rows.filter(r=>r.status==="active"&&r.role==="platform_admin").length],["Active grants needing identity review",data.identityState==="available"?rows.filter(r=>r.status==="active"&&r.identity!=="enabled_verified").length:"Unavailable"]]);$("pg-coverage").textContent=(data.capped?"First 100 grants only. ":"Loaded explicit grants. ")+"Identity lookup: "+human(data.identityState)+". Legacy owner authority is not enumerated here. Use Platform Users for individual authorized changes.";options([...new Set(rows.map(r=>r.status))]);}
  loaded=true;render();status("Authorized review loaded.");
 }catch(e){if(turn===epoch){clear();status(e?.code==="functions/permission-denied"?"Verified Platform Administrator access required.":"Review unavailable. Retry after checking backend deployment.");}}
 finally{if(turn===epoch){busy=false;buttons();}}
}
$("pg-form").onsubmit=e=>{e.preventDefault();void load();};for(const id of ["pg-search","pg-filter"])$(id).addEventListener(id==="pg-search"?"input":"change",()=>{page=0;render();});$("pg-prev").onclick=()=>{page--;render();};$("pg-next").onclick=()=>{page++;render();};
for(const id of ["pg-target","pg-school"])$(id).addEventListener("input",()=>{if(inspect&&!busy&&loaded){clear();buttons();status("Account or school changed. Load a fresh review.");}});
onAuthStateChanged(auth,user=>{epoch++;owner=user?.emailVerified?user.uid:"";busy=false;clear();$("pg-reason").value="";$("pg-target").value="";$("pg-school").value="";$("pg-tools").hidden=!owner;buttons();status(owner?"Select Load records to request an audited platform review.":"Sign in with a verified Platform Administrator account.");});
