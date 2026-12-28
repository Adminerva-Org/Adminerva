"use strict";
// Fixed, read-only project metrics. Never accept metric names, project IDs or tokens from a client.
const CATALOG=Object.freeze([
 ["reads","Firestore document reads","firestore.googleapis.com/document/read_ops_count","firestore.googleapis.com/Database","count"],
 ["writes","Firestore document writes","firestore.googleapis.com/document/write_ops_count","firestore.googleapis.com/Database","count"],
 ["deletes","Firestore document deletes","firestore.googleapis.com/document/delete_ops_count","firestore.googleapis.com/Database","count"],
 ["requests","Cloud Run requests","run.googleapis.com/request_count","cloud_run_revision","count"],
 ["received","Cloud Run received bytes","run.googleapis.com/container/network/received_bytes_count","cloud_run_revision","bytes"],
 ["sent","Cloud Run sent bytes","run.googleapis.com/container/network/sent_bytes_count","cloud_run_revision","bytes"],
 ["cpu","Cloud Run CPU utilization","run.googleapis.com/container/cpu/utilizations","cloud_run_revision","percent","peak_p95"],
 ["memory","Cloud Run memory utilization","run.googleapis.com/container/memory/utilizations","cloud_run_revision","percent","peak_p95"],
 ["storage","Cloud Storage object size","storage.googleapis.com/storage/v2/total_bytes","gcs_bucket","bytes","latest_mean"]
]);
function createCloudMetricsReader({enabled=false,projectId="",getToken,fetcher=fetch,now=Date.now}={}){
 const cache=new Map(),ttl=300000;
 const unavailable=(state)=>({state,metrics:[],scope:"configured_project_only"});
 const configuration=()=>!enabled?"disabled":! /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(projectId)||typeof getToken!=="function"?"incomplete":"configured";
 const read=async function(windowHours){
  if(configuration()!=="configured")return unavailable("not_configured");
  if(![24,168,720,1440].includes(windowHours))return unavailable("invalid_window");
  const at=now(),bucketSeconds=windowHours===24?3600:windowHours===168?21600:windowHours===720?86400:172800;
  const end=Math.floor((at-300000)/1000/bucketSeconds)*bucketSeconds*1000,start=end-windowHours*3600000;
  const old=cache.get(windowHours);if(old&&at>=old.at&&at-old.at<ttl&&old.end===end)return old.promise;
  const promise=(async()=>{
   try{
    const token=await getToken();if(typeof token!=="string"||!token)return unavailable("unavailable");
    // The aligned window excludes the newest five minutes for ingestion latency.
    const metrics=await Promise.all(CATALOG.map(async ([id,label,metric,resource,unit,statistic="sum"])=>{
     const base={id,label,unit,statistic,points:[],total:null,summaryValue:null,summaryAt:null};
     try{
      const url=new URL("https://monitoring.googleapis.com/v3/projects/"+projectId+"/timeSeries");
      const params={filter:'metric.type = "'+metric+'" AND resource.type = "'+resource+'" AND resource.labels.project_id = "'+projectId+'"',"interval.startTime":new Date(start).toISOString(),"interval.endTime":new Date(end).toISOString(),"aggregation.alignmentPeriod":bucketSeconds+"s","aggregation.perSeriesAligner":statistic==="peak_p95"?"ALIGN_PERCENTILE_95":statistic==="latest_mean"?"ALIGN_MEAN":"ALIGN_SUM","aggregation.crossSeriesReducer":statistic==="peak_p95"?"REDUCE_MAX":"REDUCE_SUM",view:"FULL",pageSize:"1000"};
      for(const [k,v] of Object.entries(params))url.searchParams.set(k,v);
      const response=await fetcher(url.toString(),{headers:{Authorization:"Bearer "+token,accept:"application/json"},signal:AbortSignal.timeout(6000),redirect:"error"});
      if(!response.ok)return {...base,state:[401,403].includes(response.status)?"permission_denied":"unavailable"};
      const body=await response.json();
      if(!body||typeof body!=="object"||Array.isArray(body)||body.nextPageToken||body.executionErrors?.length||body.error||("timeSeries" in body&&!Array.isArray(body.timeSeries))||body.timeSeries?.length>1)return {...base,state:"incomplete"};
      const series=body.timeSeries?.[0];
      if(body.timeSeries?.length&&(!series||!Array.isArray(series.points)||series.points.length>1000))return {...base,state:"incomplete"};
      const seen=new Map();
      for(const point of series?.points||[]){
       const time=Date.parse(point?.interval?.endTime),raw=point?.value?.int64Value??point?.value?.doubleValue;
       const value=typeof raw==="number"||typeof raw==="string"&&/^\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(raw)?Number(raw):NaN;
       if(!Number.isFinite(time)||time<=start||time>end||(time-start)%(bucketSeconds*1000)!==0||!Number.isFinite(value)||value<0||seen.has(time))return {...base,state:"incomplete"};
       const normalized=unit==="percent"?value*100:value;
       if(!Number.isFinite(normalized))return {...base,state:"incomplete"};
       seen.set(time,normalized);
      }
      const points=Array.from({length:windowHours*3600/bucketSeconds},(_,i)=>{const at=start+(i+1)*bucketSeconds*1000;return {at,value:seen.get(at)??null};});
      const observed=points.filter(p=>p.value!==null);
      const total=statistic==="sum"&&observed.length?observed.reduce((n,p)=>n+p.value,0):null;
      if(total!==null&&!Number.isFinite(total))return {...base,state:"incomplete"};
      const summary=statistic==="peak_p95"?observed.reduce((best,p)=>!best||p.value>best.value?p:best,null):observed.at(-1);
      return {...base,state:!observed.length?"no_data":observed.length<points.length?"partial":"available",points,total,summaryValue:statistic==="sum"?total:summary?.value??null,summaryAt:summary?.at??null};
     }catch{return {...base,state:"unavailable"};}
    }));
    return {state:metrics.every(m=>m.state==="available")?"available":"partial",scope:"configured_project_only",windowStartAt:start,windowEndAt:end,bucketSeconds,generatedAt:at,metrics};
   }catch{return unavailable("unavailable");}
  })();cache.set(windowHours,{at,end,promise});return promise;
 };
 read.configuration=configuration;return read;
}
module.exports={createCloudMetricsReader,CATALOG};
