/** Informational text only. Never starts observation or blocks Studio. */
import {describeCompanionConnection} from "../core/exam-client-readiness.mjs?v=20261204-unified-companion1";
const key=scope=>scope?JSON.stringify([scope.schoolId,scope.offeringId,scope.taskId,scope.sessionEpoch,scope.uid,scope.projectId]):"";
export function createExamNoticeView({scope,read,render,client=()=>undefined,readHost,renderCompanion=()=>{}}){
 let generation=0,activeKey="";
 function clear(){generation++;activeKey="";render("");renderCompanion("");}
 function refreshScope(){if(activeKey&&activeKey!==key(scope()))clear();}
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
     if(turn===generation&&key(scope())===activeKey)
      renderCompanion(describeCompanionConnection({client:local,hostStatus}).label);
    }catch{/* An absent or failed host leaves the conservative unavailable state. */}
   }
  }catch{
   if(turn===generation&&key(scope())===activeKey)render("School notice unavailable. Close and reopen to retry. Exam controls are unchanged.");
  }
 }
 return {open,clear,refreshScope};
}
