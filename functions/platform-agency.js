"use strict";
const {createHash,randomUUID}=require("node:crypto");
const {platformAuthority,TenantAccessError}=require("./tenant-access.js");
const {VM_ENROLL_MS,vmView,RUNNER_MS,runnerConnected,runnerView,PAIR_MS,WORKER_KINDS,reviewNeedsStop,reviewPrompt,promptHash,makeCredential,workerState,writeWorkerRevision}=require("./platform-agency-worker.js");
const ROLES=Object.freeze([
  {id:"chief",name:"Chief of Staff",department:"Coordination",instruction:"Clarify scope, prioritize and identify dependencies. Return an actionable plan and blockers."},
  {id:"sre",name:"SRE",department:"Operations",instruction:"Investigate sanitized service health and operational reliability. Return evidence and mitigation proposals."},
  {id:"debug",name:"Debugging Engineer",department:"Operations",instruction:"Reproduce defects using sanitized inputs, isolate root cause and propose a focused fix."},
  {id:"engineer",name:"Software Engineer",department:"Engineering",instruction:"Implement isolated, main-first changes in a separate branch. Report exact commit, diff and checks."},
  {id:"qa",name:"QA Engineer",department:"Assurance",instruction:"Independently check changed workflows, negative cases and regression risks. Report actual test evidence."},
  {id:"security",name:"Security / Architecture",department:"Assurance",instruction:"Review authority, school isolation, integrity, data minimization and architecture. Report findings, not production actions."}
]);
const PROVIDER_OPTIONS=Object.freeze([
 {id:"codex",label:"ChatGPT / Codex",url:"https://chatgpt.com/codex",mode:"manual",capacity:"unknown",guide:"https://help.openai.com/en/articles/11369540-using-codex-with-your-chatgpt-plan"},
 {id:"gemini",label:"Gemini",url:"https://gemini.google.com/",mode:"manual",capacity:"unknown",guide:"https://ai.google.dev/gemini-api/docs/pricing"},
 {id:"antigravity",label:"Google Antigravity",url:"https://antigravity.google/",mode:"manual",capacity:"unknown",guide:"https://antigravity.google/docs/plans"}
]);
const PROVIDERS=PROVIDER_OPTIONS.map(p=>p.id);
const deny=(code,message)=>{throw new TenantAccessError(code,message);};
const clean=(v,label,max,min=1)=>{if(typeof v!=="string"||v.trim().length<min||v.trim().length>max)deny("invalid-argument",label+" must be "+min+"–"+max+" characters.");return v.trim();};
const id=v=>{if(typeof v!=="string"||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(v))deny("invalid-argument","Invalid task ID.");return v;};
const role=v=>{if(!ROLES.some(r=>r.id===v))deny("invalid-argument","Select an Agency role.");return v;};
const provider=v=>{if(!PROVIDERS.includes(v))deny("invalid-argument","Select a manual handoff provider.");return v;};
const priority=v=>{if(!["normal","high","critical"].includes(v))deny("invalid-argument","Invalid priority.");return v;};
const evidence=v=>{if(v===undefined||v==="")return "";const out=clean(v,"Evidence link",300);if(!/^https:\/\/github\.com\/Adminerva-Org\/Adminerva\/(?:pull\/[1-9]\d*|commit\/[a-f0-9]{40})$/i.test(out))deny("invalid-argument","Use an Adminerva GitHub PR or full commit link.");return out;};
// Public GitHub metadata only: fixed API host/repository, no user-selected
// destination, no credentials, no PR bodies or source sent to an AI provider.
async function verifyRepoEvidence(url,fetchImpl=fetch){
 const valid=evidence(url);
 if(!valid)deny("failed-precondition","Import a GitHub PR or full commit link first.");
 const match=valid.match(/\/(pull|commit)\/([^/]+)$/i),kind=match[1].toLowerCase(),key=match[2];
 const api="https://api.github.com/repos/Adminerva-Org/Adminerva/"+(kind==="pull"?"pulls/":"commits/")+key;
 let response;
 try{response=await fetchImpl(api,{headers:{Accept:"application/vnd.github+json","X-GitHub-Api-Version":"2022-11-28"},redirect:"error",signal:AbortSignal.timeout(8000)});}
 catch{deny("unavailable","GitHub evidence could not be reached. No verification was recorded.");}
 if(response.status===404)deny("not-found","GitHub could not find this public repository reference.");
 if(response.status===403||response.status===429)deny("resource-exhausted","GitHub metadata is unavailable or rate limited. Try later.");
 if(!response.ok)deny("unavailable","GitHub metadata could not be verified.");
 let data;try{data=await response.json();}catch{deny("unavailable","GitHub returned invalid metadata.");}
 const sha=String(kind==="pull"?data?.head?.sha:data?.sha||"").toLowerCase();
 if(!/^[a-f0-9]{40}$/.test(sha))deny("failed-precondition","GitHub did not return an exact commit SHA.");
 if(kind==="pull"){
   if(data?.base?.repo?.full_name?.toLowerCase()!=="adminerva-org/adminerva"||String(data?.number)!==key||!["open","closed"].includes(data?.state))deny("failed-precondition","GitHub reference did not match the Adminerva pull request.");
   return {kind:"pull",number:data.number,headSha:sha,baseSha:/^[a-f0-9]{40}$/.test(data?.base?.sha||"")?data.base.sha:null,state:data.state,merged:data.merged===true,draft:data.draft===true,provenance:"github_public_metadata"};
 }
 if(sha!==key.toLowerCase())deny("failed-precondition","GitHub returned a different commit.");
 return {kind:"commit",headSha:sha,provenance:"github_public_metadata"};
}
// Compare immutable GitHub SHAs, not a moving branch. GitHub exposes at most
// 300 changed files; never certify a truncated comparison. Rename checks
// cover both old and new paths. Only bounded path metadata is retained.
async function verifyFileScope(observation,scopes,fetchImpl=fetch){
 const base=observation?.baseSha,head=observation?.headSha;
 if(observation?.kind!=="pull"||! /^[a-f0-9]{40}$/.test(base||"")||! /^[a-f0-9]{40}$/.test(head||""))deny("failed-precondition","A verified pull request with exact base and head is required.");
 const url="https://api.github.com/repos/Adminerva-Org/Adminerva/compare/"+base+"..."+head+"?per_page=1&page=1";
 let res,data;try{res=await fetchImpl(url,{headers:{Accept:"application/vnd.github+json","X-GitHub-Api-Version":"2022-11-28"},redirect:"error",signal:AbortSignal.timeout(8000)});if(!res.ok)throw Error("unavailable");data=await res.json();}catch{deny("unavailable","GitHub changed-file comparison unavailable. No scope check recorded.");}
 if(data?.base_commit?.sha!==base||! /^[a-f0-9]{40}$/.test(data?.merge_base_commit?.sha||"")||!Array.isArray(data.files)||!["ahead","diverged","identical","behind"].includes(data.status))deny("failed-precondition","GitHub returned an incomplete comparison.");
 const checked=[],outside=[];let incomplete=data.files.length>=300;
 for(const file of data.files.slice(0,300)){
   if(!["added","removed","modified","renamed","copied","changed","unchanged"].includes(file?.status)){incomplete=true;continue;}
   const names=[file.filename];if(file.status==="renamed"||file.status==="copied")names.push(file.previous_filename);
   for(const name of names){
     if(typeof name!=="string"||name.length>500||!name||name.includes("\\")||name.split("/").some(p=>!p||p==="."||p==="..")){incomplete=true;continue;}
     checked.push(name);const path=name.toLowerCase();
     if(scopes?.length&&!scopes.some(s=>path===s||path.startsWith(s+"/")))outside.push(name);
   }
 }
 return {baseSha:base,headSha:head,mergeBaseSha:data.merge_base_commit.sha,changedFileCount:data.files.length,checkedPathCount:checked.length,outsideCount:outside.length,outsidePaths:outside.slice(0,20),status:outside.length?"outside_scope":incomplete?"incomplete":!scopes?.length?"exclusive_scope":"within_declared_scope",provenance:"github_public_compare"};
}
// Immutable dependencies point only to pre-existing tasks, preventing cycles.
// File scopes are conservative reservations for declared work, not a sandbox.
function dependencies(value,taskId){
 if(value===undefined)return [];
 if(!Array.isArray(value)||value.length>8)deny("invalid-argument","Choose up to eight prerequisite tasks.");
 const ids=[...new Set(value.map(id))];if(ids.includes(taskId))deny("invalid-argument","A task cannot depend on itself.");return ids;
}
function fileScopes(value){
 if(value===undefined)return [];
 if(!Array.isArray(value)||value.length>12)deny("invalid-argument","Specify up to twelve repository files or directories.");
 return [...new Set(value.map(v=>{
   const p=clean(v,"Repository path",180).replace(/\/$/,"");
   if(!/^[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*$/.test(p)||p.split("/").some(x=>[".","..",".git"].includes(x.toLowerCase())))deny("invalid-argument","Use relative repository paths without wildcards or traversal.");
   return p.toLowerCase();
 }))];
}
function overlaps(a=[],b=[]){
 return !a.length||!b.length||a.some(x=>b.some(y=>x===y||x.startsWith(y+"/")||y.startsWith(x+"/")));
}
function checkPrerequisites(rows){
 if(rows.some(d=>!d.exists||d.data()?.status!=="approved"))deny("failed-precondition","All prerequisite deliverables must be approved before preparing this handoff.");
}
function checkConflicts(task,rows){
 if(rows.some(d=>!d.exists||d.data()?.status!=="handed_off"||overlaps(task.fileScopes,d.data()?.fileScopes)))deny("failed-precondition","Another open handoff reserves overlapping or unspecified repository paths. Resolve it first.");
}
// An objective is a fixed, reviewable six-task package in the existing
// registry, not an additional mission state machine or an autonomous planner.
const objectiveSteps=Object.freeze([
 ["chief","Scope and priorities",[],"Identify dependencies, urgent work, existing owners and decisions; provide a proposed plan."],
 ["sre","Operational reliability",["chief"],"Identify reliability and resource risks from supplied public/sanitized evidence; propose checks."],
 ["debug","Defect investigation",["chief"],"Prioritize reproducible defects from supplied evidence; identify missing evidence and propose focused investigation."],
 ["security","Security and architecture",["chief"],"Assess authority, school isolation, data integrity and architectural risks from supplied context; propose safeguards."],
 ["engineer","Implementation proposals",["sre","debug","security"],"Synthesize approved findings into bounded implementation proposals. Do not modify code or production records in this objective."],
 ["qa","Validation and acceptance plan",["engineer"],"Review the proposed implementation, regression risks, acceptance criteria and required human verification. Do not claim tests were run."]
]);
function objectiveTaskId(root,role){
 if(role==="chief")return root;
 const bytes=createHash("sha256").update("adminerva-agency-objective-v1\0"+root+"\0"+role).digest().subarray(0,16);
 bytes[6]=(bytes[6]&15)|64;bytes[8]=(bytes[8]&63)|128;
 const h=bytes.toString("hex");return h.slice(0,8)+"-"+h.slice(8,12)+"-"+h.slice(12,16)+"-"+h.slice(16,20)+"-"+h.slice(20);
}
function objectiveTasks(input,root){
 if(input.sanitized!==true)deny("invalid-argument","Confirm public or sanitized development context.");
 const title=clean(input.title,"Objective title",80),goal=clean(input.brief,"Objective",1600),importance=priority(input.priority);
 reviewPrompt(title+"\n"+goal); // Reject control characters in the objective context.
 const objectiveKey=promptHash(JSON.stringify(["objective-v1",title,goal,importance]));
 return objectiveSteps.map(([role,label,deps,step])=>({
   id:objectiveTaskId(root,role),
   task:{objectiveId:root,objectiveTitle:title,objectiveKey,objectiveStep:role,
     title:title+" · "+label,
     brief:"Objective: "+goal+"\n\nAssignment: "+step+"\n\nUse the canonical Adminerva master plan. Do not duplicate active work. Read-only analysis of approved context; distinguish verified evidence from assumptions. No private school records, secrets, production changes, or paid fallback. Include limitations and decisions requiring executive approval.",
     role,priority:importance,fileScopes:[],dependencies:deps.map(d=>objectiveTaskId(root,d))}
 }));
}
// Fixed public repository context only, with an immutable plan revision.
// Never fetch user-selected URLs, PR bodies, logs, private files or school data.
async function readPublicContext(fetchImpl=fetch){
 const api="https://api.github.com/repos/Adminerva-Org/Adminerva";
 async function get(url,max){
   const response=await fetchImpl(url,{headers:{Accept:"application/vnd.github+json"},redirect:"error",signal:AbortSignal.timeout(8000)});
   if(!response.ok)deny("unavailable","Public repository context unavailable; do not assume current evidence.");
   const reader=response.body?.getReader();if(!reader)deny("unavailable","Public repository response unavailable.");
   const decoder=new TextDecoder();let size=0,out="";
   try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>max)deny("resource-exhausted","Public repository response exceeded context limit.");out+=decoder.decode(value,{stream:true});}return out+decoder.decode();}finally{try{await reader.cancel();}catch{}}
 }
 const branch=JSON.parse(await get(api+"/branches/main",65536)),sha=branch.commit?.sha;
 if(typeof sha!=="string"||!/^[a-f0-9]{40}$/.test(sha))deny("unavailable","Current main revision unavailable.");
 const [plan,prText]=await Promise.all([get("https://raw.githubusercontent.com/Adminerva-Org/Adminerva/"+sha+"/docs/adminerva-school-os-master-plan.md",524288),get(api+"/pulls?state=open&per_page=15&sort=updated&direction=desc",524288)]);
 const prs=JSON.parse(prText);if(!Array.isArray(prs)||!plan.startsWith("# Adminerva School OS"))deny("unavailable","Public planning context invalid.");
 const cleanText=v=>String(v).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,"");
 const lines=plan.split("\n"),priorities=lines.filter(l=>/^### Priority [0-9]\b/.test(l)).slice(0,10);
 const next=lines.findIndex(l=>/^## 12\. Immediate next actions/.test(l));
 if(!priorities.length||next<0)deny("unavailable","Canonical plan headings unavailable.");
 const immediate=lines.slice(next+1).filter(l=>l.trim()).slice(0,8).map(l=>cleanText(l).slice(0,450)).join("\n");
 const open=prs.slice(0,15).filter(row=>Number.isSafeInteger(row?.number)&&row.number>0&&typeof row.title==="string").map(row=>"#"+row.number+(row.draft?" [draft]":"")+" "+cleanText(row.title).replace(/\s+/g," ").slice(0,105));
 return {mainSha:sha,planUrl:"https://github.com/Adminerva-Org/Adminerva/blob/"+sha+"/docs/adminerva-school-os-master-plan.md",excerpt:cleanText(priorities.join("\n")+"\n\nImmediate actions (bounded excerpts; not full plan):\n"+immediate).slice(0,3200),openPRs:open,limitations:"Up to 15 recently updated open PRs, selected plan headings and immediate actions only. Not source inspection, live logs, ownership verification or complete audit evidence."};
}
const policy=Object.freeze({additionalAiBudgetPhp:0,ownerRequestedPlanAllowancePercent:100,maxOpenHandoffs:2,providerAvailability:"unknown",execution:"supervised_local_review",automaticExecution:false,workerPreflight:true,workspacePreparation:true,chatgptAuthorizationProbe:true,planReview:true,objectiveTemplate:true,connectedRunner:true,missionWave:true,privateVmRuntime:true,privateVmService:true});
const states={
 handoff:["queued","revision_requested","recheck_requested"],
 import:["handed_off"],
 verify_evidence:["review"],
 verify_scope:["review"],
 approve:["review"],
 reject:["review"],
 revise:["review"],
 recheck:["review"],
 defer:["queued","review","revision_requested","recheck_requested"],
 resume:["deferred"],
 delegate:["queued","revision_requested","recheck_requested","deferred"],
 block:["handed_off"],
 unblock:["blocked"],
 cancel:["queued","handed_off","review","revision_requested","recheck_requested","deferred","blocked"]
};
function transition(task,input,verifiedEvidence=null){
 if(!Number.isSafeInteger(input.expectedRevision)||input.expectedRevision!==task.revision)deny("failed-precondition","Task changed. Refresh before deciding.");
 const action=input.action;
 if(typeof action!=="string"||!Object.hasOwn(states,action)||!states[action].includes(task.status))deny("failed-precondition","This action is not available for the current task.");
 const next={...task,revision:task.revision+1};
 if(action==="handoff"){
   if(input.sanitized!==true)deny("invalid-argument","Confirm the task contains only approved public or sanitized development context.");
   next.status="handed_off";next.worker=null;next.preflight=null;next.provider=provider(input.provider);next.handoffRevision=next.revision;next.handoffContext=task.decision?{note:task.decision.note,previousOutput:task.output||task.handoffContext?.previousOutput||null,returnStatus:task.status}:null;next.output=null;next.decision=null;
 }else if(action==="import"){
   if(input.handoffRevision!==task.handoffRevision)deny("failed-precondition","Result belongs to a different handoff.");
   if(input.sanitized!==true)deny("invalid-argument","Confirm the result contains no private records or secrets.");
   next.status="review";next.output={summary:clean(input.summary,"Result",6000),checks:clean(input.checks,"Checks or limitations",2000),evidenceUrl:evidence(input.evidenceUrl),provenance:"operator_reported",handoffRevision:task.handoffRevision};next.decision=null;
 }else if(action==="verify_evidence"){
   if(!verifiedEvidence||!task.output?.evidenceUrl)deny("failed-precondition","No GitHub observation was available.");
   const previous=task.output.githubObservation,same=previous?.headSha===verifiedEvidence.headSha&&previous?.baseSha===verifiedEvidence.baseSha;
   next.output={...task.output,githubObservation:verifiedEvidence,scopeObservation:same?task.output.scopeObservation||null:null};
 }else if(action==="verify_scope"){
   if(!verifiedEvidence||verifiedEvidence.headSha!==task.output?.githubObservation?.headSha||verifiedEvidence.baseSha!==task.output?.githubObservation?.baseSha)deny("failed-precondition","GitHub observation changed. Verify again.");
   next.output={...task.output,scopeObservation:verifiedEvidence};
 }else if(["approve","reject","revise","recheck"].includes(action)){
   if(action==="approve"){
     const g=task.output?.githubObservation,s=task.output?.scopeObservation;
     if(["outside_scope","incomplete"].includes(s?.status))deny("failed-precondition","Resolve the changed-file scope finding before approving.");
     if(task.fileScopes?.length&&g?.kind==="pull"&&(!s||s.headSha!==g.headSha||s.baseSha!==g.baseSha||s.status!=="within_declared_scope"))deny("failed-precondition","Check changed files against the declared scope for this exact PR revision before approving.");
   }
   next.status={approve:"approved",reject:"rejected",revise:"revision_requested",recheck:"recheck_requested"}[action];
   next.decision={action,outputRevision:task.revision,observedGithubSha:task.output?.githubObservation?.headSha||null,scopeStatus:task.output?.scopeObservation?.status||null,note:clean(input.note??"","Decision note",1000,0)};
   if(["revise","recheck"].includes(action)&&!next.decision.note)deny("invalid-argument","Specify the requested change or check.");
 }else if(action==="block"){
   if(input.externalStopped!==true)deny("invalid-argument","Confirm the external session never started or has been stopped before releasing the reservation.");
   if(!["quota","provider_unavailable","authorization","other"].includes(input.reason))deny("invalid-argument","Select a blocker.");
   next.status="blocked";next.blocker={reason:input.reason,note:clean(input.note??"","Blocker note",1000,0)};
 }else if(action==="unblock"){next.status=task.handoffContext?.returnStatus||"queued";next.blocker=null;next.decision=task.handoffContext?.note?{note:task.handoffContext.note}:null;next.output=task.handoffContext?.previousOutput||null;
 }else if(action==="defer"){next.resumeStatus=task.status;next.status="deferred";}
 else if(action==="resume"){next.status=task.resumeStatus;next.resumeStatus=null;}
 else if(action==="delegate"){next.role=role(input.role);}
 else if(action==="cancel"){if(task.status==="handed_off"&&input.externalStopped!==true)deny("invalid-argument","Confirm the external session never started or has been stopped before releasing the reservation.");next.status="cancelled";}
 return next;
}
function createPlatformAgency({db,FieldValue,fetchImpl=fetch,now=Date.now}){
 const tasks=db.collection("platform_agency").doc("headquarters").collection("tasks");
 const control=db.doc("platform_agency/control"),runner=db.doc("platform_agency/runner"),vm=db.doc("platform_agency/private_vm");
 return async request=>{
   const authority=await platformAuthority({db,request});
   if(!authority.platformAdmin)deny("permission-denied","System Administrator access is required.");
   const input=request.data||{}, action=input.action;
   if(action==="review_context")return readPublicContext(fetchImpl);
   if(action==="list"){
     let q=tasks.orderBy("updatedAt","desc").orderBy("__name__","desc").limit(51);
     if(input.cursor){const cursor=await tasks.doc(id(input.cursor)).get();if(!cursor.exists)deny("not-found","Queue cursor no longer exists.");q=q.startAfter(cursor);}
     const [page,ctl,rs,vs]=await Promise.all([q.get(),control.get(),runner.get(),vm.get()]);
     return {roles:ROLES,providers:PROVIDER_OPTIONS,policy,runner:runnerView(rs.data(),now(),authority.uid),privateVm:vmView(vs.data(),now(),authority.uid,rs.data()),observedAt:now(),paused:ctl.data()?.paused===true,controlRevision:ctl.data()?.revision||0,openHandoffs:(ctl.data()?.openHandoffs||[]).length,tasks:page.docs.slice(0,50).map(d=>({...d.data(),id:d.id})),nextCursor:page.docs.length>50?page.docs[49].id:null};
   }
   if(action==="set_pause"){
     if(typeof input.paused!=="boolean"||!Number.isSafeInteger(input.expectedRevision))deny("invalid-argument","Invalid pause request.");
     return db.runTransaction(async tx=>{
       const ctl=await tx.get(control),revision=ctl.data()?.revision||0;
       if(revision!==input.expectedRevision)deny("failed-precondition","Agency controls changed. Refresh.");
       tx.set(control,{paused:input.paused,revision:revision+1,updatedAt:FieldValue.serverTimestamp()},{merge:true});
       tx.create(db.collection("platform_audit").doc(),{actorUid:authority.uid,authoritySource:authority.authoritySource,action:input.paused?"agency_pause":"agency_resume",revision:revision+1,createdAt:FieldValue.serverTimestamp()});
       return {paused:input.paused,revision:revision+1};
     });
   }
   if(["vm_enroll","vm_revoke","vm_activate"].includes(action)){
     if(action!=="vm_revoke"&&input.planOnly!==true)deny("invalid-argument","Confirm plan-only usage.");
     const enrollmentId=randomUUID(),credential=makeCredential(enrollmentId);
     return db.runTransaction(async tx=>{
       const [vs,rs,ctl]=await Promise.all([tx.get(vm),tx.get(runner),tx.get(control)]),enrolled=vs.data(),row=rs.data(),time=now();
       if(action==="vm_enroll"){
         if(enrolled&&enrolled.revoked!==true&&time<enrolled.expiresAt)deny("failed-precondition","Revoke the existing private VM enrollment first.");
         tx.set(vm,{enrollmentId,leaseId:credential.leaseId,hash:credential.hash,actorUid:authority.uid,expiresAt:time+VM_ENROLL_MS,lastSeen:null,revoked:false});
       }else{
         if(!enrolled||enrolled.actorUid!==authority.uid)deny("permission-denied","Only the enrolling administrator may manage this private VM.");
         if(action==="vm_revoke"){
           tx.update(vm,{revoked:true});
           if(row?.enrollmentId===enrolled.enrollmentId)tx.update(runner,{stopped:true,pending:[],waveOutcome:"stopped"});
         }else{
           const view=vmView(enrolled,time,authority.uid);
           if(!view?.online||enrolled.expiresAt-time<RUNNER_MS)deny("failed-precondition","Private VM is offline or enrollment is expiring.");
           if(ctl.data()?.paused===true||(ctl.data()?.openHandoffs||[]).length)deny("failed-precondition","Resume handoffs and resolve existing reservations first.");
           if(row&&row.stopped!==true&&time<row.expiresAt)deny("failed-precondition","Stop the existing execution session first.");
           tx.set(runner,{sessionId:randomUUID(),enrollmentId:enrolled.enrollmentId,actorUid:authority.uid,runtimeKind:"private_vm_service",expiresAt:time+RUNNER_MS,lastSeen:enrolled.lastSeen,stopped:false,taskId:null,pending:[],waveObjectiveId:null,waveOutcome:null});
         }
       }
       tx.create(db.collection("platform_audit").doc(),{actorUid:authority.uid,authoritySource:authority.authoritySource,action:"agency_"+action,createdAt:FieldValue.serverTimestamp()});
       return action==="vm_enroll"?{credential:credential.token,kind:"vm_enrollment",expiresAt:time+VM_ENROLL_MS}:{state:action==="vm_revoke"?"revoked":"activated"};
     });
   }
   if(["runner_pair","runner_stop"].includes(action)){
     if(action==="runner_pair"&&input.planOnly!==true)deny("invalid-argument","Confirm plan-only usage.");
     const runtimeKind=input.runtimeKind??"local";if(action==="runner_pair"&&!["local","private_vm"].includes(runtimeKind))deny("invalid-argument","Choose a supported worker runtime.");
     const sessionId=randomUUID(),credential=makeCredential(sessionId);
     return db.runTransaction(async tx=>{
       const rs=await tx.get(runner),row=rs.data(),time=now();
       if(action==="runner_pair"){
         if(row&&row.stopped!==true&&time<row.expiresAt)deny("failed-precondition","Stop the existing runner session first.");
         tx.set(runner,{sessionId,leaseId:credential.leaseId,hash:credential.hash,actorUid:authority.uid,runtimeKind,expiresAt:time+RUNNER_MS,lastSeen:null,stopped:false,taskId:null,pending:[],waveObjectiveId:null,waveOutcome:null});
       }else{
         if(!row||row.actorUid!==authority.uid)deny("permission-denied","Only the issuing administrator may stop this session.");
         tx.update(runner,{stopped:true,pending:[],waveOutcome:"stopped"});
       }
       tx.create(db.collection("platform_audit").doc(),{actorUid:authority.uid,authoritySource:authority.authoritySource,action:"agency_"+action,createdAt:FieldValue.serverTimestamp()});
       return action==="runner_pair"?{credential:credential.token,kind:"runner",runtimeKind,expiresAt:time+RUNNER_MS}:{state:"stopped"};
     });
   }
   if(action==="runner_wave_stop"){
     return db.runTransaction(async tx=>{
       const rs=await tx.get(runner),row=rs.data();
       if(!row||row.actorUid!==authority.uid)deny("permission-denied","Only the issuing administrator may stop this wave.");
       tx.update(runner,{pending:[],waveOutcome:"stopped"});
       tx.create(db.collection("platform_audit").doc(),{actorUid:authority.uid,authoritySource:authority.authoritySource,action:"agency_runner_wave_stop",createdAt:FieldValue.serverTimestamp()});
       return {state:"stopped"};
     });
   }
   if(action==="runner_wave"){
     if(input.planOnly!==true||input.sanitized!==true)deny("invalid-argument","Confirm exact sanitized prompts and plan-only usage.");
     const objectiveId=id(input.objectiveId);
     if(!Array.isArray(input.entries)||input.entries.length<1||input.entries.length>6)deny("invalid-argument","Choose one to six ready mission assignments.");
     const entries=input.entries.map(entry=>{
       if(!entry||!Number.isSafeInteger(entry.revision)||!Array.isArray(entry.prerequisites)||entry.prerequisites.length>8)deny("invalid-argument","Invalid assignment snapshot.");
       const prompt=reviewPrompt(entry.prompt),prerequisites=entry.prerequisites.map(dep=>{if(!dep||!Number.isSafeInteger(dep.revision))deny("invalid-argument","Invalid prerequisite snapshot.");return {id:id(dep.id),revision:dep.revision};});
       if(new Set(prerequisites.map(dep=>dep.id)).size!==prerequisites.length)deny("invalid-argument","Duplicate prerequisite.");
       return {id:id(entry.id),revision:entry.revision,prompt,promptHash:promptHash(prompt),prerequisites};
     });
     if(new Set(entries.map(entry=>entry.id)).size!==entries.length)deny("invalid-argument","Duplicate assignment.");
     return db.runTransaction(async tx=>{
       const [rs,ctl,...snapshots]=await Promise.all([tx.get(runner),tx.get(control),...entries.map(entry=>tx.get(tasks.doc(entry.id)))]);
       const row=rs.data(),time=now();
       if(ctl.data()?.paused===true||!runnerConnected(row,time)||row.actorUid!==authority.uid||row.expiresAt-time<PAIR_MS)deny("failed-precondition","Connect an active worker and resume handoffs.");
       if(row.taskId||row.pending?.length||(ctl.data()?.openHandoffs||[]).length)deny("failed-precondition","Resolve existing handoffs and waves before starting another mission wave.");
       for(let i=0;i<entries.length;i++){
         const entry=entries[i],task=snapshots[i].data();
         if(!task||task.objectiveId!==objectiveId||task.status!=="queued"||task.revision!==entry.revision||task.dependencies?.length!==entry.prerequisites.length||!(task.dependencies||[]).every(dep=>entry.prerequisites.some(p=>p.id===dep)))deny("failed-precondition","Mission assignments changed. Refresh and review the prompts again.");
         const deps=await Promise.all(entry.prerequisites.map(dep=>tx.get(tasks.doc(dep.id))));
         if(deps.some((dep,j)=>!dep.exists||dep.data().status!=="approved"||dep.data().revision!==entry.prerequisites[j].revision))deny("failed-precondition","Prerequisite output changed or is not approved.");
       }
       tx.update(runner,{pending:entries,waveObjectiveId:objectiveId,waveOutcome:"queued"});
       tx.create(db.collection("platform_audit").doc(),{actorUid:authority.uid,authoritySource:authority.authoritySource,action:"agency_runner_wave",objectiveId,entries:entries.map(({id,revision,promptHash})=>({id,revision,promptHash})),createdAt:FieldValue.serverTimestamp()});
       return {id:objectiveId,count:entries.length};
     });
   }
   const taskId=id(input.id),ref=tasks.doc(taskId);
   if(action==="runner_queue"){
     if(input.planOnly!==true||input.sanitized!==true)deny("invalid-argument","Confirm the exact sanitized prompt and plan-only usage.");
     const approvedPrompt=reviewPrompt(input.prompt),hash=promptHash(approvedPrompt);
     return db.runTransaction(async tx=>{
       const [snap,ctl,rs]=await Promise.all([tx.get(ref),tx.get(control),tx.get(runner)]),current=snap.data(),row=rs.data(),time=now();
       if(!snap.exists||current.revision!==input.expectedRevision)deny("failed-precondition","Task changed. Refresh.");
       if(ctl.data()?.paused===true||!runnerConnected(row,time)||row.actorUid!==authority.uid||row.expiresAt-time<PAIR_MS)deny("failed-precondition","Connect an active local runner and resume handoffs first.");
       if(row.taskId||row.pending?.length)deny("failed-precondition","Runner has an outstanding assignment or wave; refresh when it finishes.");
       if(!["queued","revision_requested","recheck_requested"].includes(current.status))deny("failed-precondition","This task is not ready to start.");
       const next=transition(current,{action:"handoff",expectedRevision:current.revision,provider:"codex",sanitized:true});
       const prereqs=await Promise.all((next.dependencies||[]).map(v=>tx.get(tasks.doc(v))));checkPrerequisites(prereqs);
       const open=new Set(ctl.data()?.openHandoffs||[]);
       if(open.size>=policy.maxOpenHandoffs)deny("resource-exhausted","Two handoffs already open.");
       const held=await Promise.all([...open].map(v=>tx.get(tasks.doc(v))));checkConflicts(next,held);
       next.worker={leaseId:randomUUID(),state:"paired",kind:"plan_review",baseSha:null,approvedPrompt,promptHash:hash,runnerId:row.sessionId,delivery:"runner_waiting",pairedAt:time,expiresAt:time+PAIR_MS};
       next.preparedAt=FieldValue.serverTimestamp();open.add(taskId);
       tx.delete(ref.collection("worker_grants").doc("current"));
       writeWorkerRevision({tx,db,ref,task:current,next,action:"runner_queue",actorUid:authority.uid,authoritySource:authority.authoritySource,FieldValue});
       tx.set(control,{openHandoffs:[...open],updatedAt:FieldValue.serverTimestamp()},{merge:true});
       tx.update(runner,{taskId,waveObjectiveId:null,waveOutcome:null});
       return {id:taskId,revision:next.revision,status:next.status};
     });
   }
   if(action==="create_objective"){
     const packageRows=objectiveTasks(input,taskId),refs=packageRows.map(row=>tasks.doc(row.id));
     return db.runTransaction(async tx=>{
       const existing=await Promise.all(refs.map(row=>tx.get(row)));
       if(existing.some(row=>row.exists)){
         if(existing.every((row,i)=>row.exists&&row.data().objectiveId===taskId&&row.data().objectiveKey===packageRows[i].task.objectiveKey&&row.data().objectiveStep===packageRows[i].task.objectiveStep))return {id:taskId,taskIds:packageRows.map(row=>row.id),replayed:true};
         deny("already-exists","Objective identity conflicts with existing tasks. Refresh before creating another objective.");
       }
       for(let i=0;i<packageRows.length;i++){
         const row=packageRows[i],target=refs[i],created={...row.task,status:"queued",revision:1,provider:null,handoffRevision:null,output:null,decision:null,scope:"platform_development",createdBy:authority.uid,createdAt:FieldValue.serverTimestamp(),updatedAt:FieldValue.serverTimestamp()};
         tx.create(target,created);
         tx.create(target.collection("revisions").doc("1"),{...created,action:"create_objective",actorUid:authority.uid,recordedAt:FieldValue.serverTimestamp()});
         tx.create(db.collection("platform_audit").doc(),{actorUid:authority.uid,authoritySource:authority.authoritySource,action:"agency_create_objective_task",objectiveId:taskId,taskId:row.id,revision:1,createdAt:FieldValue.serverTimestamp()});
       }
       return {id:taskId,taskIds:packageRows.map(row=>row.id)};
     });
   }
   if(action==="history"){
     const snap=await ref.collection("revisions").orderBy("revision","desc").limit(50).get();
     return {revisions:snap.docs.map(d=>d.data())};
   }
   if(["worker_pair","worker_revoke"].includes(action)){
     const credential=action==="worker_pair"?makeCredential(taskId):null;
     return db.runTransaction(async tx=>{
       const [snap,ctl]=await Promise.all([tx.get(ref),tx.get(control)]),task=snap.data(),time=now();
       if(!snap.exists)deny("not-found","Task no longer exists.");
       if(task.status!=="handed_off"||task.revision!==input.expectedRevision)deny("failed-precondition","Task changed. Refresh before pairing or revoking.");
       const state=workerState(task.worker,time);let next;
       if(action==="worker_pair"){
         if(ctl.data()?.paused===true)deny("failed-precondition","Agency handoffs are paused.");
         if(["paired","claimed"].includes(state))deny("failed-precondition","Revoke the existing worker credential first.");
         const kind=input.kind??"git_preflight";if(!WORKER_KINDS.includes(kind))deny("invalid-argument","Unsupported worker mode.");
         if(kind==="plan_review"&&(task.provider!=="codex"||input.sanitized!==true||input.planOnly!==true))deny("invalid-argument","Select ChatGPT and confirm sanitized prompt and plan-only usage.");
         if(reviewNeedsStop(task.worker)&&input.externalStopped!==true)deny("failed-precondition","Confirm prior external review stopped before pairing again.");
         const approvedPrompt=kind==="plan_review"?reviewPrompt(input.prompt):null,hash=approvedPrompt?promptHash(approvedPrompt):null;
         const baseSha=kind==="workspace_prepare"?task.preflight?.cachedMainSha:null;
         if(kind==="workspace_prepare"&&(!task.preflight||task.preflight.handoffRevision!==task.handoffRevision||task.preflight.outcome!=="ready"||! /^[a-f0-9]{40}$/.test(baseSha||"")))deny("failed-precondition","A successful preflight for this handoff is required.");
         next={...task,worker:{leaseId:credential.leaseId,state:"paired",kind,baseSha,...(kind==="plan_review"?{approvedPrompt,promptHash:hash}:{}),pairedAt:time,expiresAt:time+PAIR_MS}};
         tx.set(ref.collection("worker_grants").doc("current"),{leaseId:credential.leaseId,hash:credential.hash,actorUid:authority.uid,handoffRevision:task.handoffRevision,kind,baseSha,promptHash:hash,expiresAt:next.worker.expiresAt});
       }else{
         if(!["paired","claimed","expired"].includes(state))deny("failed-precondition","No outstanding worker grant.");
         if(reviewNeedsStop(task.worker)&&input.externalStopped!==true)deny("failed-precondition","Confirm the local review stopped before revoking its grant.");
         next={...task,worker:{...task.worker,state:"revoked",revokedAt:time,...(input.externalStopped===true?{externalStopConfirmedAt:time}:{})}};tx.delete(ref.collection("worker_grants").doc("current"));
       }
       writeWorkerRevision({tx,db,ref,task,next,action,actorUid:authority.uid,authoritySource:authority.authoritySource,FieldValue});
       return {id:taskId,revision:next.revision,...(credential?{credential:credential.token,kind:next.worker.kind,expiresAt:next.worker.expiresAt}:{})};
     });
   }
   let observed=null;
   if(["verify_evidence","verify_scope"].includes(action)){
     const snap=await ref.get(),task=snap.data();
     if(!snap.exists)deny("not-found","Task no longer exists.");
     if(task.status!=="review"||task.revision!==input.expectedRevision)deny("failed-precondition","Task changed. Refresh before verifying.");
     observed={...(action==="verify_scope"?await verifyFileScope(task.output?.githubObservation,task.fileScopes||[],fetchImpl):await verifyRepoEvidence(task.output?.evidenceUrl,fetchImpl)),observedAt:FieldValue.serverTimestamp()};
   }
   return db.runTransaction(async tx=>{
     const [snap,ctl]=await Promise.all([tx.get(ref),tx.get(control)]);
     const open=new Set(ctl.data()?.openHandoffs||[]);
     let next;
     if(action==="create"){
       if(snap.exists)deny("already-exists","Task already exists. Refresh the queue.");
       if(input.sanitized!==true)deny("invalid-argument","Confirm only public or sanitized development context.");
       const prereqs=dependencies(input.dependencies,taskId),scopes=fileScopes(input.fileScopes);
       const prereqDocs=await Promise.all(prereqs.map(v=>tx.get(tasks.doc(v))));
       if(prereqDocs.some(d=>!d.exists))deny("not-found","A prerequisite task does not exist.");
       next={dependencies:prereqs,fileScopes:scopes,title:clean(input.title,"Title",120),brief:clean(input.brief,"Task brief",3000),role:role(input.role),priority:priority(input.priority),status:"queued",revision:1,provider:null,handoffRevision:null,output:null,decision:null,scope:"platform_development",createdBy:authority.uid,createdAt:FieldValue.serverTimestamp()};
     }else{
       if(!snap.exists)deny("not-found","Task no longer exists.");
       const current=snap.data();
       if(["import","cancel","block"].includes(action)&&["paired","claimed"].includes(workerState(current.worker,now())))deny("failed-precondition","Revoke the outstanding preflight credential or wait for its expiry before releasing the handoff.");
       if(action==="import"&&reviewNeedsStop(current.worker)&&input.externalStopped!==true)deny("failed-precondition","Confirm the prior external review stopped before importing a replacement result.");
       next=transition(current,input,observed);
       if(action==="handoff"){
         if(ctl.data()?.paused===true)deny("failed-precondition","Agency handoff preparation is paused.");
         const prereqRows=await Promise.all((next.dependencies||[]).map(v=>tx.get(tasks.doc(v))));
         checkPrerequisites(prereqRows);
         if(open.size>=policy.maxOpenHandoffs)deny("resource-exhausted","Two handoffs are already open. Import or cancel one first.");
         const held=await Promise.all([...open].map(v=>tx.get(tasks.doc(v))));
         checkConflicts(next,held);
         open.add(taskId);
         next.preparedAt=FieldValue.serverTimestamp();
       }
       if(["import","cancel","block"].includes(action))open.delete(taskId);
     }
     next.updatedAt=FieldValue.serverTimestamp();
     tx.set(ref,next);
     tx.create(ref.collection("revisions").doc(String(next.revision)),{...next,action,actorUid:authority.uid,recordedAt:FieldValue.serverTimestamp()});
     if(["handoff","import","cancel","block"].includes(action))tx.set(control,{openHandoffs:[...open],updatedAt:FieldValue.serverTimestamp()},{merge:true});
     tx.create(db.collection("platform_audit").doc(),{actorUid:authority.uid,authoritySource:authority.authoritySource,action:"agency_"+action,taskId,revision:next.revision,createdAt:FieldValue.serverTimestamp()});
     return {id:taskId,revision:next.revision,status:next.status};
   });
 };
}
module.exports={createPlatformAgency,transition,ROLES,policy,fileScopes,dependencies,overlaps,checkPrerequisites,checkConflicts,verifyRepoEvidence,verifyFileScope,objectiveTasks,readPublicContext};
