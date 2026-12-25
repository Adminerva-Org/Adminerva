import {app,auth} from "./firebase-core.js?v=1.3.0";
import {onAuthStateChanged,signOut} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-auth.js";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
const api=httpsCallable(getFunctions(app,"asia-southeast1"),"tenantSchools");
const schoolId=new URLSearchParams(location.search).get("schoolId")||"";
const role=location.pathname.toLowerCase().endsWith("/teacher-home.html")?"teacher":"student";
const el=(tag,text,cls)=>{const node=document.createElement(tag);if(text)node.textContent=text;if(cls)node.className=cls;return node;};
const main=el("main","","av-home"),hero=el("header","","av-panel"),title=el("h1",role==="teacher"?"Demo teaching home":"Demo student home","text-2xl font-bold");
hero.append(el("p","DEMO · RESTRICTED ACCESS","av-eyebrow"),title,el("p","Your own classes and official weekly timetable. Normal school tools, rosters, grades and writes remain unavailable."));
const status=el("p","Checking your current demo session…");status.setAttribute("role","status");status.setAttribute("aria-live","polite");
const controls=el("div","","av-button-row"),refresh=el("button","Refresh my classes","av-primary-button"),exit=el("button","Sign out","av-secondary-link"),verify=el("a","Verify demo account","av-secondary-link");
refresh.type=exit.type="button";verify.href="join-school.html?mode=demo-check&schoolId="+encodeURIComponent(schoolId);
controls.append(refresh,verify,exit);hero.append(status,controls);
const panel=el("section","","av-panel");panel.hidden=true;panel.setAttribute("aria-label","My classes");main.append(hero,panel);
document.body.replaceChildren(main);document.body.classList.remove("hidden");
document.title=title.textContent+" | Adminerva";
let epoch=0,timer=null,expiry=null,signingOut=false;
function clear(){++epoch;clearTimeout(timer);clearTimeout(expiry);timer=expiry=null;panel.hidden=true;panel.replaceChildren();refresh.disabled=false;}
function schedule(turn,uid,until){
  expiry=setTimeout(()=>{if(turn===epoch){clear();status.textContent="Session expired. Ask your System Administrator to reopen it.";}},Math.max(0,until-Date.now()));
  timer=setTimeout(()=>{if(turn===epoch&&auth.currentUser?.uid===uid&&!document.hidden)void load();},60000);
}
async function load(){
  clear();const turn=epoch,user=auth.currentUser,uid=user?.uid;
  const current=()=>turn===epoch&&auth.currentUser?.uid===uid&&!document.hidden&&!signingOut;
  if(signingOut)return;
  if(!/^[a-z][a-z0-9-]{1,63}$/.test(schoolId)){status.textContent="Use your school's verified demo link.";return;}
  if(!uid){status.textContent="Sign in to your prepared demo account.";const link=el("a","Sign in","av-secondary-link");link.href="login.html?returnTo="+encodeURIComponent(location.pathname.split("/").pop()+location.search);status.append(" ",link);return;}
  if(!user.emailVerified){status.textContent="Verify your email before continuing.";return;}
  if(document.hidden)return;
  refresh.disabled=true;status.textContent="Checking your current account and class access…";
  try{
    const receipt=(await api({demoAdmissionCheck:true,schoolId,includeOwnClasses:true,includeOwnSchedule:true})).data;
    if(!current())return;
    if(receipt?.schoolId!==schoolId||receipt.role!==role||receipt.status!=="verified"||receipt.accessEnabled!==false||
       !Number.isSafeInteger(receipt.validUntil)||receipt.validUntil<=Date.now()||receipt.classPreview?.readOnly!==true||
       !Array.isArray(receipt.classPreview.classes)||receipt.classPreview.classes.length>50)
      throw Error("Class access could not be confirmed.");
    const list=el("ul","","space-y-3");for(const row of receipt.classPreview.classes){
      if(!["subject","section","period","year","division"].every(key=>typeof row[key]==="string"))throw Error("Class data requires review.");
      const item=el("li","","av-panel");item.style.overflowWrap="anywhere";
      item.append(el("strong",row.subject),el("p",row.section+" · "+row.period+" · "+row.year+" · "+row.division));
      const timetable=row.schedule;
      if(!timetable){
        item.append(el("p","Official timetable unavailable. Backend update may be pending."));
      }else if(timetable.state==="review_required"){
        item.append(el("p","Official timetable requires administrator review."));
      }else if(timetable.state==="unscheduled"){
        item.append(el("p","No official weekly meeting times configured."));
      }else if(timetable.state==="scheduled"&&Array.isArray(timetable.meetings)&&timetable.meetings.length>0&&timetable.meetings.length<=18){
        const days={mon:"Monday",tue:"Tuesday",wed:"Wednesday",thu:"Thursday",fri:"Friday",sat:"Saturday"};
        const slots=el("ul","","space-y-1");slots.style.cssText="padding-left:1.2rem;overflow-wrap:anywhere";
        const clock=value=>typeof value==="string"&&/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/.test(value);
        for(const slot of timetable.meetings){
          if(!Object.hasOwn(days,slot.day)||!clock(slot.startTime)||!clock(slot.endTime)||slot.startTime>=slot.endTime||typeof slot.room!=="string"||slot.room.length>120)
            throw Error("Official meeting times require review.");
          slots.append(el("li",days[slot.day]+" · "+slot.startTime+"–"+slot.endTime+(slot.room?" · "+slot.room:"")));
        }
        item.append(el("p","Official weekly meetings"),slots);
      }else throw Error("Official timetable requires review.");
      list.append(item);
    }
    panel.append(el("h2","My classes","text-lg font-bold"),receipt.classPreview.classes.length?list:el("p","No active classes assigned or enrolled yet."));
    panel.hidden=false;status.textContent=receipt.persistent===true?"Restricted access enabled until paused. Verification refreshes every minute.":"Read-only session confirmed until "+new Date(receipt.validUntil).toLocaleString()+".";
    schedule(turn,uid,receipt.validUntil);
  }catch(error){if(current()){clear();status.textContent="Demo class access is unavailable, paused or expired. Verify your account or ask your System Administrator.";}}
  finally{if(current())refresh.disabled=false;}
}
refresh.addEventListener("click",()=>void load());
exit.addEventListener("click",async()=>{signingOut=true;clear();try{await signOut(auth);for(const key of ["Adminerva_Role","Adminerva_Mock_Role","Adminerva_Impersonate"])localStorage.removeItem(key);location.replace("login.html?switch=1");}catch{signingOut=false;status.textContent="Sign-out could not be confirmed. Retry.";}});
onAuthStateChanged(auth,()=>void load());
document.addEventListener("visibilitychange",()=>{if(document.hidden){clear();status.textContent="Refresh to confirm current session.";}else void load();});
window.addEventListener("pagehide",clear);
window.addEventListener("pageshow",event=>{if(event.persisted)void load();});
