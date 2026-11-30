"use strict";
const {platformAuthority,TenantAccessError}=require("./tenant-access.js");
const ROLES=Object.freeze([
  {id:"chief",name:"Chief of Staff",department:"Coordination",instruction:"Clarify scope, prioritize and identify dependencies. Return an actionable plan and blockers."},
  {id:"sre",name:"SRE",department:"Operations",instruction:"Investigate sanitized service health and operational reliability. Return evidence and mitigation proposals."},
  {id:"debug",name:"Debugging Engineer",department:"Operations",instruction:"Reproduce defects using sanitized inputs, isolate root cause and propose a focused fix."},
  {id:"engineer",name:"Software Engineer",department:"Engineering",instruction:"Implement isolated, main-first changes in a separate branch. Report exact commit, diff and checks."},
  {id:"qa",name:"QA Engineer",department:"Assurance",instruction:"Independently check changed workflows, negative cases and regression risks. Report actual test evidence."},
  {id:"security",name:"Security / Architecture",department:"Assurance",instruction:"Review authority, school isolation, integrity, data minimization and architecture. Report findings, not production actions."}
]);
const PROVIDERS=["codex","gemini"];
const deny=(code,message)=>{throw new TenantAccessError(code,message);};
const clean=(v,label,max,min=1)=>{if(typeof v!=="string"||v.trim().length<min||v.trim().length>max)deny("invalid-argument",label+" must be "+min+"–"+max+" characters.");return v.trim();};
const id=v=>{if(typeof v!=="string"||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(v))deny("invalid-argument","Invalid task ID.");return v;};
const role=v=>{if(!ROLES.some(r=>r.id===v))deny("invalid-argument","Select an Agency role.");return v;};
const provider=v=>{if(!PROVIDERS.includes(v))deny("invalid-argument","Select a manual handoff provider.");return v;};
const priority=v=>{if(!["normal","high","critical"].includes(v))deny("invalid-argument","Invalid priority.");return v;};
const evidence=v=>{if(v===undefined||v==="")return "";const out=clean(v,"Evidence link",300);if(!/^https:\/\/github\.com\/Adminerva-Org\/Adminerva\/(?:pull\/[1-9]\d*|commit\/[a-f0-9]{40})$/i.test(out))deny("invalid-argument","Use an Adminerva GitHub PR or full commit link.");return out;};
const policy=Object.freeze({additionalAiBudgetPhp:0,maxOpenHandoffs:2,providerAvailability:"unknown",execution:"manual_only",automaticExecution:false});
const states={
 handoff:["queued","revision_requested","recheck_requested"],
 import:["handed_off"],
 approve:["review"],
 reject:["review"],
 revise:["review"],
 recheck:["review"],
 defer:["queued","review","revision_requested","recheck_requested"],
 resume:["deferred"],
 delegate:["queued","revision_requested","recheck_requested","deferred"],
 cancel:["queued","handed_off","review","revision_requested","recheck_requested","deferred"]
};
function transition(task,input){
 if(!Number.isSafeInteger(input.expectedRevision)||input.expectedRevision!==task.revision)deny("failed-precondition","Task changed. Refresh before deciding.");
 const action=input.action;
 if(typeof action!=="string"||!Object.hasOwn(states,action)||!states[action].includes(task.status))deny("failed-precondition","This action is not available for the current task.");
 const next={...task,revision:task.revision+1};
 if(action==="handoff"){
   if(input.sanitized!==true)deny("invalid-argument","Confirm the task contains only approved public or sanitized development context.");
   next.status="handed_off";next.provider=provider(input.provider);next.handoffRevision=next.revision;next.handoffContext=task.decision?{note:task.decision.note,previousOutput:task.output}:null;next.output=null;next.decision=null;
 }else if(action==="import"){
   if(input.handoffRevision!==task.handoffRevision)deny("failed-precondition","Result belongs to a different handoff.");
   if(input.sanitized!==true)deny("invalid-argument","Confirm the result contains no private records or secrets.");
   next.status="review";next.output={summary:clean(input.summary,"Result",6000),checks:clean(input.checks,"Checks or limitations",2000),evidenceUrl:evidence(input.evidenceUrl),provenance:"operator_reported",handoffRevision:task.handoffRevision};next.decision=null;
 }else if(["approve","reject","revise","recheck"].includes(action)){
   next.status={approve:"approved",reject:"rejected",revise:"revision_requested",recheck:"recheck_requested"}[action];
   next.decision={action,outputRevision:task.revision,note:clean(input.note??"","Decision note",1000,0)};
   if(["revise","recheck"].includes(action)&&!next.decision.note)deny("invalid-argument","Specify the requested change or check.");
 }else if(action==="defer"){next.resumeStatus=task.status;next.status="deferred";}
 else if(action==="resume"){next.status=task.resumeStatus;next.resumeStatus=null;}
 else if(action==="delegate"){next.role=role(input.role);}
 else if(action==="cancel"){next.status="cancelled";}
 return next;
}
function createPlatformAgency({db,FieldValue}){
 const tasks=db.collection("platform_agency").doc("headquarters").collection("tasks");
 const control=db.doc("platform_agency/control");
 return async request=>{
   const authority=await platformAuthority({db,request});
   if(!authority.platformAdmin)deny("permission-denied","System Administrator access is required.");
   const input=request.data||{}, action=input.action;
   if(action==="list"){
     let q=tasks.orderBy("updatedAt","desc").orderBy("__name__","desc").limit(51);
     if(input.cursor){const cursor=await tasks.doc(id(input.cursor)).get();if(!cursor.exists)deny("not-found","Queue cursor no longer exists.");q=q.startAfter(cursor);}
     const [page,ctl]=await Promise.all([q.get(),control.get()]);
     return {roles:ROLES,policy,openHandoffs:(ctl.data()?.openHandoffs||[]).length,tasks:page.docs.slice(0,50).map(d=>({...d.data(),id:d.id})),nextCursor:page.docs.length>50?page.docs[49].id:null};
   }
   const taskId=id(input.id),ref=tasks.doc(taskId);
   if(action==="history"){
     const snap=await ref.collection("revisions").orderBy("revision","desc").limit(50).get();
     return {revisions:snap.docs.map(d=>d.data())};
   }
   return db.runTransaction(async tx=>{
     const [snap,ctl]=await Promise.all([tx.get(ref),tx.get(control)]);
     const open=new Set(ctl.data()?.openHandoffs||[]);
     let next;
     if(action==="create"){
       if(snap.exists)deny("already-exists","Task already exists. Refresh the queue.");
       if(input.sanitized!==true)deny("invalid-argument","Confirm only public or sanitized development context.");
       next={title:clean(input.title,"Title",120),brief:clean(input.brief,"Task brief",3000),role:role(input.role),priority:priority(input.priority),status:"queued",revision:1,provider:null,handoffRevision:null,output:null,decision:null,scope:"platform_development",createdBy:authority.uid,createdAt:FieldValue.serverTimestamp()};
     }else{
       if(!snap.exists)deny("not-found","Task no longer exists.");
       next=transition(snap.data(),input);
       if(action==="handoff"){
         if(open.size>=policy.maxOpenHandoffs)deny("resource-exhausted","Two handoffs are already open. Import or cancel one first.");
         open.add(taskId);
       }
       if(["import","cancel"].includes(action))open.delete(taskId);
     }
     next.updatedAt=FieldValue.serverTimestamp();
     tx.set(ref,next);
     tx.create(ref.collection("revisions").doc(String(next.revision)),{...next,action,actorUid:authority.uid,recordedAt:FieldValue.serverTimestamp()});
     if(["handoff","import","cancel"].includes(action))tx.set(control,{openHandoffs:[...open],updatedAt:FieldValue.serverTimestamp()},{merge:true});
     tx.create(db.collection("platform_audit").doc(),{actorUid:authority.uid,authoritySource:authority.authoritySource,action:"agency_"+action,taskId,revision:next.revision,createdAt:FieldValue.serverTimestamp()});
     return {id:taskId,revision:next.revision,status:next.status};
   });
 };
}
module.exports={createPlatformAgency,transition,ROLES,policy};
