"use strict";

// Anonymous visitor tickets are not student/person/transaction identifiers.
// Only the verified school-admin management path may mutate this record.
const {randomBytes}=require("node:crypto");
const {TenantAccessError}=require("./tenant-access.js");
const {informationTarget,sameInformationScope}=require("./school-display-channel-types.js");
const QUEUE_TYPES=new Set(["registrar","finance","canteen","library","school_store","school_admin"]);
const QUEUE_ACTIONS=new Set(["display_queue_get","display_queue_open","display_queue_issue","display_queue_next","display_queue_finish","display_queue_close"]);
const MAX_WAITING=50,MAX_TICKET=999,MAX_SESSION_MS=12*3600000;
const deny=(code,message)=>{throw new TenantAccessError(code,message);};
const eligible=scope=>Boolean(informationTarget(scope)&&QUEUE_TYPES.has(scope.channelType));
const refFor=(db,scope)=>db.doc("schools/"+scope.schoolId+"/display_queues/"+scope.channelId);
const number=n=>Number.isSafeInteger(n)&&n>=1&&n<=MAX_TICKET;
const count=n=>Number.isSafeInteger(n)&&n>=0&&n<=MAX_TICKET;
function checkedQueue(row,scope){
 if(!row||!eligible(scope)||!sameInformationScope(row,scope)||row.schemaVersion!==1||
   typeof row.sessionId!=="string"||!/^[a-f0-9]{32}$/.test(row.sessionId)||
   !Number.isSafeInteger(row.revision)||row.revision<1||row.revision===Number.MAX_SAFE_INTEGER||
   !["open","closed"].includes(row.state)||!Number.isSafeInteger(row.openedAtMs)||row.openedAtMs<0||
   !Number.isSafeInteger(row.expiresAtMs)||row.expiresAtMs<=row.openedAtMs||row.expiresAtMs>row.openedAtMs+MAX_SESSION_MS||
   !Number.isSafeInteger(row.updatedAtMs)||row.updatedAtMs<row.openedAtMs||
   !count(row.lastTicket)||!Array.isArray(row.waiting)||row.waiting.length>MAX_WAITING||
   row.waiting.some((n,i)=>!number(n)||n>row.lastTicket||(i>0&&row.waiting[i-1]>=n))||
   (row.current!==null&&(!number(row.current)||row.current>row.lastTicket||row.waiting.includes(row.current)||row.waiting.some(n=>n<=row.current)))||
   (row.state==="closed"&&(row.waiting.length||row.current!==null)))return null;
 return row;
}
function publicQueue(row,scope,now){
 const q=checkedQueue(row,scope);
 if(!q||q.state!=="open"||q.expiresAtMs<=now)return null;
 return {current:q.current===null?null:"Q"+String(q.current).padStart(3,"0"),waitingCount:q.waiting.length,expiresAt:q.expiresAtMs};
}
function adminQueue(q,now){
 return q?{sessionId:q.sessionId,revision:q.revision,state:q.state==="open"&&q.expiresAtMs<=now?"expired":q.state,
  expiresAtMs:q.expiresAtMs,lastTicket:q.lastTicket,current:q.current,waiting:[...q.waiting]}:
  {sessionId:null,revision:0,state:"not_started",expiresAtMs:null,lastTicket:0,current:null,waiting:[]};
}
async function manageQueue({db,tx,scope,uid,input,now,enabled}){
 if(!enabled||!eligible(scope))deny("failed-precondition","Anonymous queue management is not enabled for this channel.");
 const fields=["action","schoolId","channelId","expectedRevision",...(input.action==="display_queue_open"?["expiresAtMs"]:[])];
 if(Object.keys(input).some(key=>!fields.includes(key)))deny("invalid-argument","Unsupported queue property.");
 const ref=refFor(db,scope),raw=(await tx.get(ref)).data(),q=checkedQueue(raw,scope);
 if(raw&&!q)deny("failed-precondition","Queue record requires administrator review.");
 if(input.action==="display_queue_get")return {schoolId:scope.schoolId,channelId:scope.channelId,queue:adminQueue(q,now),serverNow:now};
 if(!Number.isSafeInteger(input.expectedRevision)||input.expectedRevision!==(q?.revision??0)||q?.revision===Number.MAX_SAFE_INTEGER)
   deny("failed-precondition","Queue changed. Refresh before continuing.");
 let next,issued=null,completed=null,previous=null;
 if(input.action==="display_queue_open"){
   if(q?.state==="open")deny("failed-precondition","Close the existing or expired queue before opening another.");
   if(!Number.isSafeInteger(input.expiresAtMs)||input.expiresAtMs<=now||input.expiresAtMs>now+MAX_SESSION_MS)
     deny("invalid-argument","Choose a queue deadline within the next 12 hours.");
   if(q)previous={sessionId:q.sessionId,state:q.state,waitingCount:q.waiting.length,current:q.current,lastTicket:q.lastTicket};
   next={...scope,schemaVersion:1,sessionId:randomBytes(16).toString("hex"),revision:(q?.revision??0)+1,state:"open",
     openedAtMs:now,expiresAtMs:input.expiresAtMs,updatedAtMs:now,lastTicket:0,current:null,waiting:[]};
 }else{
   if(!q||q.state!=="open")deny("failed-precondition","Open a queue first.");
   if(q.expiresAtMs<=now&&input.action!=="display_queue_close")deny("failed-precondition","The queue expired. Close it before opening a new session.");
   next={...q,revision:q.revision+1,updatedAtMs:now,waiting:[...q.waiting]};
   switch(input.action){
     case "display_queue_issue":
       if(q.waiting.length>=MAX_WAITING||q.lastTicket>=MAX_TICKET)deny("resource-exhausted","Queue limit reached.");
       issued=++next.lastTicket;next.waiting.push(issued);break;
     case "display_queue_next":
       if(q.current!==null||!q.waiting.length)deny("failed-precondition","Finish the current ticket before calling the next waiting ticket.");
       next.current=next.waiting.shift();break;
     case "display_queue_finish":
       if(q.current===null)deny("failed-precondition","No current ticket to finish.");
       completed=q.current;next.current=null;break;
     case "display_queue_close":
       previous={sessionId:q.sessionId,state:q.state,waitingCount:q.waiting.length,current:q.current,lastTicket:q.lastTicket};
       next.state="closed";next.waiting=[];next.current=null;break;
     default:deny("invalid-argument","Unsupported queue action.");
   }
 }
 if(!checkedQueue(next,scope))deny("failed-precondition","Queue state could not be verified.");
 tx.set(ref,next);
 tx.create(db.collection("schools/"+scope.schoolId+"/display_queue_audit").doc(),{
   ...scope,sessionId:next.sessionId,revision:next.revision,action:input.action,actorUid:uid,atMs:now,
   issued,completed,current:next.current,waitingCount:next.waiting.length,lastTicket:next.lastTicket,previous
 });
 return {schoolId:scope.schoolId,channelId:scope.channelId,queue:adminQueue(next,now),issued,serverNow:now};
}
// Disable must never be blocked by a damaged queue record. Retain the old
// record in an audit snapshot when valid and mark its session closed.
async function closeOnDisable({db,tx,scope,uid,now}){
 if(!eligible(scope))return;
 const ref=refFor(db,scope),raw=(await tx.get(ref)).data();
 if(!raw)return;
 const q=checkedQueue(raw,scope);
 if(!q||q.revision===Number.MAX_SAFE_INTEGER){
   // Invalid records fail closed; subsequent queue operations require review.
   return;
 }
 if(q.state!=="open")return;
 const next={...q,revision:q.revision+1,state:"closed",current:null,waiting:[],updatedAtMs:now};
 tx.set(ref,next);
 tx.create(db.collection("schools/"+scope.schoolId+"/display_queue_audit").doc(),{...scope,sessionId:q.sessionId,
   revision:next.revision,action:"display_queue_channel_disabled",actorUid:uid,atMs:now,current:null,waitingCount:0,lastTicket:q.lastTicket,
   previous:{sessionId:q.sessionId,state:q.state,current:q.current,waitingCount:q.waiting.length,lastTicket:q.lastTicket}});
}
module.exports={QUEUE_ACTIONS,eligible,refFor,checkedQueue,publicQueue,manageQueue,closeOnDisable};
