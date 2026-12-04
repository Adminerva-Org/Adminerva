/** Informational text only. Never starts observation or blocks Studio. */
import {describeCompanionConnection,createCompanionReadinessLease} from "../core/exam-client-readiness.mjs?v=20261204-companion-lease1";
const key=scope=>scope?JSON.stringify([scope.schoolId,scope.offeringId,scope.taskId,scope.sessionEpoch,scope.uid,scope.projectId]):"";
export function createExamNoticeView({scope,read,render,client=()=>undefined,readHost,renderCompanion=()=>{},leaseOptions={}}){
 let generation=0,activeKey="";
 const lease=createCompanionReadinessLease({...leaseOptions,onChange:state=>{
  if(!state&&activeKey)renderCompanion("Native readiness check expired. Close and reopen to check again. Monitoring is off.");
 }});
 function clear(){generation++;activeKey="";lease.clear();render("");renderCompanion("");}
 function refreshScope(){
  if(activeKey&&activeKey!==key(scope()))clear();
  else if(activeKey)lease.current(activeKey);
 }
 async function open(){
  clear();
  const current=scope();
  if(!current){render("School notice is available once the exam session is verified.");return;}
  const turn=++generation;activeKey=key(current);render("Checking the school notice…");
  try{
   const result=await read(current);
   if(turn!==generation||key(scope())!==activeKey)return;
   const session=result?.session;
   if(result?.monitoringActive!==false||session?.open!==true||session.schoolId!==current.schoolId||
      session.offeringId!==current.offeringId||session.taskId!==current.taskId||session.sessionEpoch!==current.sessionEpoch){
    render("School notice could not be verified. Exam controls are unchanged.");return;
   }
   const notice=result.notice;
   if(notice?.informationalOnly===true&&notice.sessionEpoch===current.sessionEpoch&&Number.isSafeInteger(notice.draftRevision)&&notice.draftRevision>0&&typeof notice.text==="string"&&notice.text.length>0&&notice.text.length<=2000)
    render("School notice · informational only (revision "+notice.draftRevision+")\n"+notice.text);
   else render("No approved school notice for this session.");
   // The notice never depends on a native bridge response. No device identifier,
   // user identity or session token is passed to the optional status method.
   const local=client(),initial=describeCompanionConnection({client:local});
   renderCompanion(initial.label);
   if(initial.checkHost&&typeof readHost==="function"){
    try{
     const hostStatus=await readHost();
     if(turn===generation&&key(scope())===activeKey){
      const status=describeCompanionConnection({client:local,hostStatus});
      const ready=lease.establish(activeKey,local,hostStatus);
      renderCompanion(ready?"Native app status checked · "+status.label:status.label);
     }
    }catch{/* An absent or failed host leaves the conservative unavailable state. */}
   }
  }catch{
   if(turn===generation&&key(scope())===activeKey)render("School notice unavailable. Close and reopen to retry. Exam controls are unchanged.");
  }
 }
 return {open,clear,refreshScope};
}
