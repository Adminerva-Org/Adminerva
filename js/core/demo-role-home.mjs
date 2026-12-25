import {app,auth} from "./firebase-core.js?v=1.3.0";
import {onAuthStateChanged,signOut} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-auth.js";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
const api=httpsCallable(getFunctions(app,"asia-southeast1"),"tenantSchools");
const schoolId=new URLSearchParams(location.search).get("schoolId")||"";
const role=location.pathname.toLowerCase().endsWith("/teacher-home.html")?"teacher":"student";
const el=(tag,text,cls)=>{const node=document.createElement(tag);if(text)node.textContent=text;if(cls)node.className=cls;return node;};
const main=el("main","","av-home"),hero=el("header","","av-panel"),title=el("h1",role==="teacher"?"Demo teaching home":"Demo student home","text-2xl font-bold");
hero.append(el("p","DEMO · RESTRICTED ACCESS","av-eyebrow"),title,el("p","Your own classes, weekly timetable and explicitly authorized Classroom activities. Normal school tools, rosters and grades remain unavailable."));
const status=el("p","Checking your current demo session…");status.setAttribute("role","status");status.setAttribute("aria-live","polite");
const controls=el("div","","av-button-row"),refresh=el("button","Refresh my classes","av-primary-button"),exit=el("button","Sign out","av-secondary-link"),verify=el("a","Verify demo account","av-secondary-link");
refresh.type=exit.type="button";verify.href="join-school.html?mode=demo-check&schoolId="+encodeURIComponent(schoolId);
controls.append(refresh,verify,exit);hero.append(status,controls);
const panel=el("section","","av-panel");panel.hidden=true;panel.setAttribute("aria-label","My classes");main.append(hero,panel);
document.body.replaceChildren(main);document.body.classList.remove("hidden");
document.title=title.textContent+" | Adminerva";
let epoch=0,timer=null,expiry=null,signingOut=false,selectedOffering="",draftUid="",drafts=new Map(),publishing=false;
function resetDraftScope(uid){if(draftUid!==uid){draftUid=uid;drafts.clear();selectedOffering="";}}
function clear(){++epoch;clearTimeout(timer);clearTimeout(expiry);timer=expiry=null;panel.hidden=true;panel.replaceChildren();refresh.disabled=false;}
function schedule(turn,uid,until){
  expiry=setTimeout(()=>{if(turn===epoch){clear();status.textContent="Session expired. Ask your System Administrator to reopen it.";}},Math.max(0,until-Date.now()));
  timer=setTimeout(()=>{if(turn===epoch&&auth.currentUser?.uid===uid&&!document.hidden)void load();},60000);
}
async function load(){
  clear();const turn=epoch,user=auth.currentUser,uid=user?.uid;
  resetDraftScope(uid||"");
  const current=()=>turn===epoch&&auth.currentUser?.uid===uid&&!document.hidden&&!signingOut;
  if(signingOut||publishing)return;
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
    const list=el("ul","","space-y-3");
    if(!receipt.demoClassroomAllowed||!receipt.classPreview.classes.some(row=>row.offeringId===selectedOffering))selectedOffering="";
    for(const row of receipt.classPreview.classes){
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
      if(receipt.demoClassroomAllowed===true){
        const open=el("button",selectedOffering===row.offeringId?"Close classroom":"Open classroom","av-secondary-link");open.type="button";
        open.addEventListener("click",()=>{if(publishing)return;selectedOffering=selectedOffering===row.offeringId?"":row.offeringId;void load();});item.append(open);
      }
      list.append(item);
    }
    panel.append(el("h2","My classes","text-lg font-bold"),receipt.classPreview.classes.length?list:el("p","No active classes assigned or enrolled yet."));
    if(selectedOffering&&receipt.demoClassroomAllowed===true){
      const offering=selectedOffering,row=receipt.classPreview.classes.find(item=>item.offeringId===offering);
      const result=(await api({demoAdmissionCheck:true,schoolId,classroom:{action:"list",offeringId:offering,expectedCheckRevision:receipt.checkRevision}})).data;
      if(!current())return;
      const valid=value=>value?.schoolId===schoolId&&value.role===role&&value.status==="verified"&&value.accessEnabled===false&&
        value.demoClassroomAllowed===true&&value.checkRevision===receipt.checkRevision&&Number.isSafeInteger(value.validUntil)&&value.validUntil>Date.now()&&
        value.classroom?.offeringId===offering&&value.classroom.canPublish===(role==="teacher");
      if(!valid(result)||!Array.isArray(result.classroom.posts)||result.classroom.posts.length>20)throw Error("Classroom authorization changed.");
      const section=el("section","","av-panel");section.append(el("h2",row.subject+" · Classroom","text-lg font-bold"));
      const items=el("div","","space-y-3");
      for(const post of result.classroom.posts){
        if(!["announcement","material"].includes(post.kind)||!["title","body","authorName"].every(key=>typeof post[key]==="string"))throw Error("Classroom content requires review.");
        const article=el("article","","av-panel");
        article.append(el("p",(post.kind==="material"?"Learning material":"Announcement")+" · "+post.authorName),el("h3",post.title||"Classroom update","font-bold"));
        const body=el("p",post.body);body.style.cssText="white-space:pre-wrap;overflow-wrap:anywhere";article.append(body);items.append(article);
      }
      if(!result.classroom.posts.length)items.append(el("p","No published announcements or learning materials yet."));
      if(role==="teacher"){
        const form=el("form","","av-panel");form.style.cssText="display:grid;gap:.6rem;min-width:0";
        const kind=el("select"),titleInput=el("input"),bodyInput=el("textarea");
        for(const [value,label] of [["announcement","Announcement"],["material","Learning material"]]){
          const option=el("option",label);option.value=value;kind.append(option);
        }
        titleInput.maxLength=160;titleInput.placeholder="Title";titleInput.setAttribute("aria-label","Post title");
        bodyInput.maxLength=6000;bodyInput.rows=5;bodyInput.placeholder="Synthetic classroom content only";bodyInput.setAttribute("aria-label","Post text");
        kind.setAttribute("aria-label","Post type");
        let draft=drafts.get(offering)||{kind:"announcement",title:"",body:"",operationId:null,uncertain:false};
        drafts.set(offering,draft);kind.value=draft.kind;titleInput.value=draft.title;bodyInput.value=draft.body;
        const publish=el("button",draft.uncertain?"Retry same publication":"Publish text","av-primary-button");publish.type="submit";
        const message=el("p",draft.uncertain?"Previous publication unconfirmed. Retry uses the same operation ID to prevent duplicate posts. Do not reload this page until resolved.":"Visible only to authorized demo class members. No notifications are sent.");message.setAttribute("role","status");
        const capture=()=>{if(!draft.uncertain&&!publishing){draft.kind=kind.value;draft.title=titleInput.value;draft.body=bodyInput.value;}};
        form.addEventListener("input",capture);form.append(el("h3","Publish classroom text"),kind,titleInput,bodyInput,publish,message);
        if(draft.uncertain)for(const field of [kind,titleInput,bodyInput])field.disabled=true;
        form.addEventListener("submit",async event=>{
          event.preventDefault();if(!current()||publishing||publish.disabled)return;
          capture();if(!draft.title.trim()&&!draft.body.trim()){message.textContent="Enter a title or body.";return;}
          if(!draft.uncertain&&!confirm("Publish this synthetic text to "+row.subject+"?"))return;
          draft.operationId||=crypto.randomUUID();draft.uncertain=true;publishing=true;
          clearTimeout(timer);for(const field of [kind,titleInput,bodyInput,publish,refresh])field.disabled=true;
          message.textContent="Publishing…";
          try{
            const posted=(await api({demoAdmissionCheck:true,schoolId,classroom:{action:"publish",offeringId:offering,
              expectedCheckRevision:receipt.checkRevision,operationId:draft.operationId,kind:draft.kind,title:draft.title,body:draft.body}})).data;
            if(!valid(posted)||posted.classroom.publication?.status!=="active"||typeof posted.classroom.publication.postId!=="string")
              throw Error("Publication outcome unconfirmed.");
            if(draftUid===uid&&drafts.get(offering)===draft)drafts.delete(offering);
            if(current())message.textContent="Published.";
          }catch(error){if(current())message.textContent="Publication unconfirmed. Retry the same text after checking access; no automatic replay.";}
          finally{publishing=false;if(!document.hidden&&!signingOut)void load();}
        });
        section.append(form);
      }
      section.append(items);
      if(receipt.demoAssessmentListAllowed===true){
        const catalog=el("section","","av-panel");catalog.append(el("h2","Published assessments","text-lg font-bold"));
        const notice=el("p","Read-only catalog. Opening questions and submitting answers are not yet enabled.");catalog.append(notice);
        const button=el("button","Load assessments","av-secondary-link");button.type="button";catalog.append(button);
        button.addEventListener("click",async()=>{
          if(!current()||publishing||button.disabled)return;
          button.disabled=true;
          catalog.querySelector("ul")?.remove();
          notice.textContent="Checking published assessments…";
          try{
            const response=(await api({demoAdmissionCheck:true,schoolId,classroom:{action:"assessments",offeringId:offering,expectedCheckRevision:receipt.checkRevision}})).data;
            if(!current())return;
            if(!valid(response)||response.demoAssessmentListAllowed!==true||!Array.isArray(response.classroom.assessments)||response.classroom.assessments.length>200)
              throw Error("Assessment catalog access could not be confirmed.");
            const list=el("ul","","space-y-2"),labels={open:"Open",closed:"Closed",upcoming:"Upcoming",waiting_for_teacher:"Waiting for teacher"};
            for(const task of response.classroom.assessments){
              if(typeof task.title!=="string"||typeof task.assessmentType!=="string"||!Object.hasOwn(labels,task.windowStatus)||
                 !Number.isSafeInteger(task.opensAt)||!Number.isSafeInteger(task.dueAt)||task.dueAt<=task.opensAt)throw Error("Assessment metadata requires review.");
              const li=el("li","","av-panel");li.style.overflowWrap="anywhere";
              li.append(el("strong",task.title),el("p",task.assessmentType+" · "+labels[task.windowStatus]),
                el("p","Opens "+new Date(task.opensAt).toLocaleString()+" · Due "+new Date(task.dueAt).toLocaleString()));list.append(li);
            }
            notice.textContent=response.classroom.assessments.length?"Published tasks only. Read-only.":"No published assessments yet.";
            catalog.append(list);button.textContent="Refresh assessments";
          }catch(error){if(current())notice.textContent="Assessment catalog unavailable. Refresh the classroom and try again.";}
          finally{if(current())button.disabled=false;}
        });
        section.append(catalog);
      }
      panel.append(section);
    }
    panel.hidden=false;status.textContent=receipt.persistent===true?"Restricted access enabled until paused. Verification refreshes every minute.":(receipt.demoClassroomAllowed===true?"Restricted Classroom session":"Read-only session")+" confirmed until "+new Date(receipt.validUntil).toLocaleString()+".";
    schedule(turn,uid,receipt.validUntil);
  }catch(error){if(current()){clear();status.textContent="Demo class access is unavailable, paused or expired. Verify your account or ask your System Administrator.";}}
  finally{if(current())refresh.disabled=false;}
}
refresh.addEventListener("click",()=>{if(!publishing)void load();});
exit.addEventListener("click",async()=>{signingOut=true;clear();try{await signOut(auth);for(const key of ["Adminerva_Role","Adminerva_Mock_Role","Adminerva_Impersonate"])localStorage.removeItem(key);location.replace("login.html?switch=1");}catch{signingOut=false;status.textContent="Sign-out could not be confirmed. Retry.";}});
onAuthStateChanged(auth,user=>{resetDraftScope(user?.uid||"");void load();});
document.addEventListener("visibilitychange",()=>{if(document.hidden){clear();status.textContent="Refresh to confirm current session.";}else void load();});
window.addEventListener("pagehide",clear);
window.addEventListener("pageshow",event=>{if(event.persisted)void load();});
