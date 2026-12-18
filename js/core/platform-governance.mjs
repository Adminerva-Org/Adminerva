import {app,auth} from "./firebase-core.js?v=1.3.0";
import {onAuthStateChanged} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-auth.js";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
const $=id=>document.getElementById(id),api=httpsCallable(getFunctions(app,"asia-southeast1"),"platformOperations");
const views={audit:["Platform Audit Log","Bounded administrative audit metadata; reasons, notes and private payloads are excluded.","governance_audit"],security:["Security Events","Administrative access and account changes only; not a complete sign-in or threat log.","governance_security"],access:["Privileged Access Review","Explicit platform administrator grants and verified identity status; not all effective authority or legacy owner access.","governance_access"]};
const requested=new URLSearchParams(location.search).get("view")||"audit",view=Object.hasOwn(views,requested)?requested:null,mode=view?views[view]:null;
let epoch=0,owner="",busy=false,rows=[],page=0;
const el=(tag,value="")=>{const n=document.createElement(tag);n.textContent=String(value);return n;};
const human=v=>String(v??"unknown").replaceAll("_"," ");
const time=v=>Number.isFinite(v)&&v>0?new Date(v).toLocaleString("en-PH",{timeZone:"Asia/Manila"})+" PHT":"Not recorded";
const status=v=>$("pg-status").textContent=v;
const admitted=()=>{const d=$("adminerva-nav").dataset;return Boolean(mode&&owner&&auth.currentUser?.uid===owner&&d.verifiedAccountUid===owner&&d.platformAdmin==="true"&&!d.platformViewSchool&&d.platformTestMode!=="true"&&d.platformAssistMode!=="true");};
function sync(){ $("pg-load").disabled=busy||!admitted(); }
function clear(){rows=[];page=0;$("pg-results").hidden=true;$("pg-rows").replaceChildren();$("pg-filter").value="";$("pg-coverage").textContent="";$("pg-page").textContent="";}
function render(){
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
if(mode){$("pg-title").textContent=mode[0];$("pg-description").textContent=mode[1];$("pg-"+view+"-tab").setAttribute("aria-current","page");}
$("pg-reason-wrap").hidden=view==="access";$("pg-reason").required=Boolean(mode&&view!=="access");
$("pg-form").addEventListener("submit",async e=>{
 e.preventDefault();if(!admitted()||busy)return;
 const reason=$("pg-reason").value.trim();if(view!=="access"&&(reason.length<12||reason.length>300)){status("Enter a 12–300 character investigation reason.");return;}
 const turn=epoch,uid=owner;busy=true;clear();sync();status("Loading audited review…");
 try{
  const result=(await api({action:mode[2],...(view==="access"?{}:{reason})})).data;
  if(turn!==epoch||uid!==owner||!admitted())return;
  if(view==="access"){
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
function roleChanged(){++epoch;busy=false;clear();$("pg-reason").value="";status(!mode?"This governance tool has not been integrated.":admitted()?"Select Load review to continue.":"Verified platform workspace required.");sync();}
document.addEventListener("adminerva:role-ready",roleChanged);
onAuthStateChanged(auth,user=>{owner=user?.emailVerified?user.uid:"";roleChanged();});
