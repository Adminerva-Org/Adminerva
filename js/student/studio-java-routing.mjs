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
export function ordinaryJavaAccess({runnerReady=false,guest=false,assessmentId="",examPolicyPending=false,examRestricted=false,verifiedAssessment=null,assessmentContext=null,projectAssessment=null}={}){
 const deny=reason=>({enabled:false,reason});
 if(!runnerReady)return deny("Browser runtime host unavailable.");
 if(guest)return deny("Browser Java is not included in Guest Studio.");
 if(examPolicyPending||examRestricted)return deny("Assessment execution restrictions are active.");
 if(assessmentId||projectAssessment){
  if(!assessmentId||verifiedAssessment?.assessmentId!==assessmentId)return deny("Open the assignment through its existing verified Studio workflow.");
  if(verifiedAssessment.manualOpenRequired===true||verifiedAssessment.practicalExam===true||Number(verifiedAssessment.manualSessionEpoch||0)>0||Number(projectAssessment?.manualSessionEpoch||0)>0)return deny("Practical examinations require the existing runtime.");
  if(verifiedAssessment.personalizedTask?.enabled===true||verifiedAssessment.assessmentMode==="personalized"||projectAssessment?.personalized===true||assessmentContext?.personalized===true)return deny("Personalized assignments require the existing runtime.");
  if(assessmentContext&&["loading","unavailable"].includes(assessmentContext.status))return deny("Assessment instructions are not ready.");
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
