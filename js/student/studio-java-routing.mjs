// Route only before submitting student source; never replay a submitted job.
export function automaticJavaRoute({eligible,direct,health}={}){
 return eligible===true&&!(direct===true&&health==="available")?"cheerpj":"judge0";
}
export function compilerUnavailableStatus(status){
 return Number.isInteger(status)&&(status===401||status===403||status===429||status>=500&&status<=599);
}

/** Uses only the existing Studio workspace state, never an identity or role API.
 * Bound academic tasks still require their already verified launch metadata.
 * Browser execution is practice, not trusted grading evidence.
 */
export function ordinaryJavaAccess({runnerReady=false,guest=false,assessmentId="",examPolicyPending=false,examRestricted=false,verifiedAssessment=null,assessmentContext=null,projectAssessment=null,verifiedExamSession=null,now=Date.now()}={}){
 const deny=reason=>({enabled:false,reason});
 if(!runnerReady)return deny("Browser runtime host unavailable.");
 if(guest)return deny("Browser Java is not included in Guest Studio.");
 if(examPolicyPending||examRestricted)return deny("Assessment execution restrictions are active.");
 if(assessmentId||projectAssessment){
  if(!assessmentId||verifiedAssessment?.assessmentId!==assessmentId)return deny("Open the assignment through its existing verified Studio workflow.");
  const practical=verifiedAssessment.manualOpenRequired===true||verifiedAssessment.practicalExam===true||Number(verifiedAssessment.manualSessionEpoch||0)>0||Number(projectAssessment?.manualSessionEpoch||0)>0||Number(projectAssessment?.sessionEpoch||0)>0;
  if(practical){
   const epoch=Number(projectAssessment?.sessionEpoch||0);
   if(verifiedAssessment.canonicalV4!==true||verifiedAssessment.manualOpenRequired!==true||
      verifiedAssessment.manualAccessState!=="open"||!Number.isSafeInteger(epoch)||epoch<1||
      Number(verifiedAssessment.manualSessionEpoch||0)!==epoch||
      verifiedExamSession?.taskId!==assessmentId||verifiedExamSession.epoch!==epoch||
      !Number.isFinite(verifiedExamSession.at)||now-verifiedExamSession.at>10000||now<verifiedExamSession.at)
    return deny("Waiting for verification of this open practical exam session.");
  }
  // A verified ordinary school project can run its own code even if the task-panel
  // request is stale, read-only, or unavailable. Variant validation belongs to Submit.
  // Keep the canonical task, course, and project-launch binding mandatory for this path.
  if(!practical&&verifiedAssessment.canonicalV4===true&&verifiedAssessment.offeringId&&
     projectAssessment?.assessmentId===assessmentId&&projectAssessment.taskId===assessmentId&&
     projectAssessment.offeringId===verifiedAssessment.offeringId&&
     projectAssessment.provisionedBy==="assessment-launch"&&projectAssessment.assessmentOrigin==="school")
   return {enabled:true,reason:""};
  const personalized=verifiedAssessment.personalizedTask?.enabled===true||verifiedAssessment.assessmentMode==="personalized"||projectAssessment?.personalized===true||assessmentContext?.personalized===true;
  if(personalized){
   // The already-issued variant stays in Studio; only Java source/entry are sent to the isolated runner.
   if(assessmentContext?.assessmentId!==assessmentId||assessmentContext.status!=="ready"||
      assessmentContext.personalized!==true||typeof assessmentContext.readOnly!=="boolean"||
      typeof assessmentContext.variantId!=="string"||!assessmentContext.variantId.trim()||
      !Number.isSafeInteger(Number(assessmentContext.attempt))||Number(assessmentContext.attempt)<1)
    return deny("Waiting for your verified assigned task version.");
   // A read-only submitted receipt is not an execution ban. For manual exams,
   // the exact matching variant and fresh open-session verification above still apply.
   if(projectAssessment?.assessmentId!==assessmentId||projectAssessment.personalized!==true||
      projectAssessment.variantId!==assessmentContext.variantId||
      Number(projectAssessment.attempt)!==Number(assessmentContext.attempt))
    return deny("Waiting for the project to match your assigned task version.");
  }
  if(assessmentContext&&["loading","unavailable","waiting_for_teacher"].includes(assessmentContext.status))return deny("Assessment instructions are not ready.");
 }
 return {enabled:true,reason:""};
}
// Synthetic compilation tests the actual submission path, rather than a GET
// configuration endpoint which can respond 200 during an execution outage.
// One bounded probe per browser tab per interval. No source from the editor,
// identity, credentials, class information or Firebase call is used.
export function createJudge0Availability({fetcher=(...args)=>fetch(...args),now=Date.now,ttl=60000,timeout=6500}={}){
 let cached=null,pending=null,generation=0;
 function markUnavailable(){generation++;cached={available:false,at:now()};}
 async function check(){
  if(cached&&now()-cached.at<ttl)return cached.available;
  if(pending)return pending;
  const turn=generation;
  pending=(async()=>{
   let available=false;
   try{
    const signal=AbortSignal.timeout(timeout),base="https://ce.judge0.com/submissions",payload={language_id:62,source_code:"public class Main { public static void main(String[] args) { System.out.println(42); } }",stdin:""};
    const submit=await fetcher(base+"?base64_encoded=false&wait=false",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload),signal});
    if(!submit.ok)return false;
    let result=await submit.json();
    if(!result.token)return false;
    const token=result.token;
    for(let i=0;i<8&&!signal.aborted;i++){
     const response=await fetcher(base+"/"+encodeURIComponent(token)+"?base64_encoded=false&fields=status,stdout",{signal});
     if(!response.ok)return false;
     result=await response.json();
     if(result.status?.id>2){available=result.status.id===3&&String(result.stdout||"").trim()==="42";return available;}
     await new Promise(resolve=>setTimeout(resolve,400));
    }
    return false;
   }catch{return false;}
   finally{if(turn===generation)cached={available,at:now()};}
  })().finally(()=>{pending=null;});
  return pending;
 }
 return {check,markUnavailable};
}

// Choose before sending any student code; never replay a submitted batch job.
export function preferredJavaRoute({eligible=false,engine="auto",managedRuntime=false,terminalContinuation=false,cloudUnavailable=false}={}){
 if(terminalContinuation||!eligible)return "existing";
 if(engine==="cheerpj")return "cheerpj";
 return engine==="auto"&&!managedRuntime&&cloudUnavailable?"cheerpj":"existing";
}

// The real cloud run is the health check; no extra submission per student.
export function createJavaCloudCircuit({now=Date.now,ttl=60000}={}){
 let unavailableUntil=0;
 return {
  unavailable:()=>now()<unavailableUntil,
  markUnavailable:()=>{unavailableUntil=now()+ttl;},
  markAvailable:()=>{unavailableUntil=0;}
 };
}
// Only definitive pre-admission refusals can automatically switch this Run.
// A lost response, gateway failure or accepted job may still execute remotely.
export function javaCloudFailure({status,transport=false,timeout=false,accepted=false,continuation=false,hasInput=false}={}){
 const unavailable=transport||timeout||compilerUnavailableStatus(status);
 const rejected=!accepted&&!transport&&!timeout&&[401,403,429,530].includes(status);
 return {unavailable,retryLocally:unavailable&&rejected&&!continuation&&!hasInput};
}
