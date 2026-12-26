"use strict";
// Fixed public repository metadata only; no diagnostic data leaves Adminerva.
const RUNS_URL="https://api.github.com/repos/Adminerva-Org/Adminerva/actions/runs?branch=main&status=success&per_page=50";
const TYPES={"dynamic/pages/pages-build-deployment":"frontend",".github/workflows/firebase-deploy.yml":"backend"};
// Exact reviewed workflow step names; unknown future names are not evidence.
const DEPLOY_STEPS=Object.freeze({frontend:["Deploy to GitHub Pages"],backend:["Deploy native sign-in callable only","Deploy classroom Java hotfix only","Deploy exact Studio project and assignment lookup","Deploy school Studio project recovery","Deploy closed exam handoff","Deploy Studio submission safeguards","Deploy legacy Studio revision service","Deploy Operations Center and scheduled receipt consumers","Deploy scheduled receipt integrity consumers","Deploy Operations Center callable only","Deploy research module consumers","Deploy platform school registry only","Deploy school directory and invitation acceptance callable consumers","Deploy historical assessment recovery callable only","Deploy advisory navigation and teacher class progress only","Deploy school academics only","Deploy roster activation only","Deploy student readiness consumers only","Deploy Registrar indexes and callable consumers","Deploy historical Registrar query index and enrollment service","Deploy Registrar profile and enrollment review","Deploy canonical enrollment only","Deploy school announcements callable and index","Deploy advisory and attendance only","Deploy indexes for the restricted Class TV release","Deploy verified Class TV handlers only","Deploy classroom TV announcement consumers","Deploy changed institution profile and branding consumer with TV","Deploy changed attendance consumer with TV","Deploy school attendance only","Deploy routine workflow changes","Deploy canonical objective assessment handlers","Deploy Functions and Firestore indexes","Deploy Operations Center and deployment evidence","Deploy shared school onboarding readiness callable","Deploy demo preparation and publication callable consumers"]});
const HEADERS={accept:"application/vnd.github+json","User-Agent":"Adminerva-Operations"};
function deploymentRuns(body,at){
 if(!Array.isArray(body?.workflow_runs))throw Error("Unexpected deployment metadata");
 const rows=[];
 for(const run of body.workflow_runs){
   if(!Object.hasOwn(TYPES,run?.path)||run.head_branch!=="main"||run.status!=="completed"||run.conclusion!=="success"||
      !/^[a-f0-9]{40}$/.test(run.head_sha||"")||!Number.isSafeInteger(run.id)||run.id<1)continue;
   const completedAt=Date.parse(run.updated_at);
   if(!Number.isFinite(completedAt)||completedAt>at||completedAt<=0)continue;
   rows.push({kind:TYPES[run.path],sha:run.head_sha,runId:run.id,completedAt,runAttempt:Number.isSafeInteger(run.run_attempt)&&run.run_attempt>0?run.run_attempt:null});
 }
 return rows.sort((a,b)=>b.completedAt-a.completedAt).slice(0,20);
}
// Inspect at most the latest successful workflow of each kind. A skipped
// deployment never becomes a release boundary; previous unknown runs still
// conservatively clip the comparison window. No credentials or job logs used.
async function inspectDeploymentSteps({fetcher=fetch,run}){
 const base={state:"not_observed",steps:[],runtimeVerified:false};
 if(!run||!Object.hasOwn(DEPLOY_STEPS,run.kind)||!Number.isSafeInteger(run.runId)||run.runId<1||!/^[a-f0-9]{40}$/.test(run.sha)||!Number.isSafeInteger(run.runAttempt)||run.runAttempt<1)return base;
 try{
  const url="https://api.github.com/repos/Adminerva-Org/Adminerva/actions/runs/"+run.runId+"/attempts/"+run.runAttempt+"/jobs?per_page=100";
  const response=await fetcher(url,{headers:HEADERS,signal:AbortSignal.timeout(5000),redirect:"error"});
  if(!response.ok)return {...base,state:"unavailable"};
  const body=await response.json();
  if(!Array.isArray(body?.jobs)||!Number.isSafeInteger(body.total_count)||body.total_count!==body.jobs.length||body.jobs.length>100)return {...base,state:"incomplete"};
  const steps=[];
  for(const job of body.jobs){
   if(job.run_id!==run.runId||job.head_sha!==run.sha||job.run_attempt!==run.runAttempt||!Array.isArray(job.steps)||job.steps.length>100)return {...base,state:"incomplete"};
   for(const step of job.steps){
    if(!DEPLOY_STEPS[run.kind].includes(step?.name))continue;
    const state=step.status==="completed"&&["success","skipped","failure","cancelled","neutral"].includes(step.conclusion)?step.conclusion:"unknown";
    steps.push({name:step.name,state});
   }
  }
  if(steps.length>100)return {...base,state:"incomplete"};
  const state=steps.some(s=>s.state==="success")?"deployment_step_succeeded":steps.length&&steps.every(s=>s.state==="skipped")?"recognized_steps_skipped":steps.length?"deployment_step_not_confirmed":"no_recognized_steps";
  return {...base,state,steps};
 }catch{return {...base,state:"unavailable"};}
}
async function observeDeployments({fetcher=fetch,at}){
 try{
   const response=await fetcher(RUNS_URL,{headers:{accept:"application/vnd.github+json","User-Agent":"Adminerva-Operations"},signal:AbortSignal.timeout(5000),redirect:"error"});
   if(!response.ok)throw Error("Deployment metadata unavailable");
   const runs=deploymentRuns(await response.json(),at);
   const latest=["frontend","backend"].map(kind=>runs.find(run=>run.kind===kind)).filter(Boolean);
   await Promise.all(latest.map(async run=>{run.evidence=await inspectDeploymentSteps({fetcher,run});}));
   return {state:"observed",observedAt:at,source:"successful_github_workflow",runs};
 }catch{return {state:"unavailable",observedAt:at,source:"successful_github_workflow",runs:[]};}
}
function correlateDeployments(deployments,trends){
 const width=(trends.bucketHours||1)*3600000;
 const covered=(trends.series||[]).filter(b=>b.at+width<=trends.windowEndAt&&(!trends.truncated||b.at>trends.oldestSampleAt));
 const result=[];
 for(const kind of ["backend","frontend"]){
   const runs=deployments.runs.filter(r=>r.kind===kind),latest=runs[0];
   if(!latest)continue;
   if(latest.evidence?.state!=="deployment_step_succeeded"){result.push({...latest,beforeSample:null,afterSample:null,beforeRate:null,afterRate:null,state:"deployment_not_confirmed"});continue;}
   const previous=runs[1];
   // Exclude the bucket spanning the release completion. Do not compare across
   // a known prior release. The workflow completion time is only a boundary proxy.
   const before=covered.filter(b=>b.at+width<=latest.completedAt&&(!previous||b.at>=previous.completedAt)).slice(-3);
   const after=covered.filter(b=>b.at>=latest.completedAt).slice(0,3);
   const counts=rows=>rows.reduce((s,b)=>({n:s.n+(kind==="backend"?b.serverReturned+b.serverFailures+b.serverWarnings:b.clientObserved),f:s.f+(kind==="backend"?b.serverFailures:b.clientFailures)}),{n:0,f:0});
   const a=counts(after),b=counts(before);
   const comparable=before.length>0&&after.length>0&&a.n>=20&&b.n>=20&&Number.isFinite(a.f)&&Number.isFinite(b.f);
   const baseline=comparable?b.f/b.n:null,rate=comparable?a.f/a.n:null;
   result.push({...latest,beforeSample:b.n,afterSample:a.n,beforeRate:baseline,afterRate:rate,
     state:!comparable?"insufficient_coverage":a.f>=5&&rate>=Math.max(.1,baseline*2,baseline+.05)?"regression_lead":"threshold_not_crossed"});
 }
 return result;
}
module.exports={observeDeployments,deploymentRuns,correlateDeployments,inspectDeploymentSteps};
