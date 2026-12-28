"use strict";
// Read only a server-configured, project-scoped daily billing view. No client SQL or billing IDs.
function createBillingReader({enabled=false,projectId="",view="",location="",getToken,fetcher=fetch,now=Date.now}={}){
 const cache=new Map(),ttl=900000;
 const unavailable=state=>({state,series:[],scope:"configured_project_usage_cost"});
 const configuration=()=>!enabled?"disabled":! /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(projectId)||!(/^[a-z][a-z0-9-]{4,28}[a-z0-9]\.[A-Za-z0-9_]+\.[A-Za-z0-9_]+$/).test(view)||!/^[A-Za-z0-9-]{2,40}$/.test(location)||typeof getToken!=="function"?"incomplete":"configured";
 const read=async function(windowHours){
  if(![24,168,720,1440].includes(windowHours))return unavailable("invalid_window");
  if(configuration()!=="configured")return unavailable("not_configured");
  const days=Math.ceil(windowHours/24),at=now(),end=new Date(at).toISOString().slice(0,10),start=new Date(Date.parse(end+"T00:00:00Z")-days*86400000).toISOString().slice(0,10);
  const cached=cache.get(days);if(cached&&at>=cached.at&&at-cached.at<ttl&&cached.end===end)return cached.promise;
  const promise=(async()=>{
   try{
    const token=await getToken();if(typeof token!=="string"||!token)return unavailable("unavailable");
    // View contract: usage_day DATE, project_id STRING, currency STRING,
    // gross_cost NUMERIC, credits NUMERIC (signed). Scope enforced again here.
    const query="SELECT usage_day,currency,SUM(gross_cost),SUM(credits) FROM `"+view+"` WHERE project_id=@project AND usage_day>=@start AND usage_day<@end GROUP BY usage_day,currency ORDER BY usage_day,currency LIMIT 241";
    const parameter=(name,type,value)=>({name,parameterType:{type},parameterValue:{value}});
    const response=await fetcher("https://bigquery.googleapis.com/bigquery/v2/projects/"+projectId+"/queries",{method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},signal:AbortSignal.timeout(12000),redirect:"error",body:JSON.stringify({query,useLegacySql:false,location,parameterMode:"NAMED",queryParameters:[parameter("project","STRING",projectId),parameter("start","DATE",start),parameter("end","DATE",end)],maximumBytesBilled:"104857600",timeoutMs:8000,jobTimeoutMs:"10000",maxResults:241,useQueryCache:true})});
    if(!response.ok)return unavailable([401,403].includes(response.status)?"permission_denied":"unavailable");
    const body=await response.json();
    if(!body||typeof body!=="object"||body.jobComplete!==true||body.pageToken||body.errors?.length||body.error)return unavailable("incomplete");
    const count=typeof body.totalRows==="string"&&/^\d+$/.test(body.totalRows)?Number(body.totalRows):NaN;
    if(!Number.isSafeInteger(count)||count>240||("rows" in body&&!Array.isArray(body.rows))||count!==(body.rows||[]).length)return unavailable("incomplete");
    const series=[],seen=new Set();
    for(const row of body.rows||[]){
     if(!Array.isArray(row?.f)||row.f.length!==4)return unavailable("incomplete");
     const [day,currency,gross,credits]=row.f.map(x=>x?.v);
     if(typeof day!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(day)||day<start||day>=end||!/^[A-Z]{3}$/.test(currency||"")||gross==null||credits==null||gross===""||credits==="")return unavailable("incomplete");
     const date=Date.parse(day+"T00:00:00Z");
     if(!Number.isFinite(date)||new Date(date).toISOString().slice(0,10)!==day)return unavailable("incomplete");
     const numeric=v=>typeof v==="string"&&/^-?\d+(?:\.\d+)?$/.test(v)?Number(v):NaN;
     const g=numeric(gross),c=numeric(credits),key=day+" "+currency;
     if(!Number.isFinite(g)||!Number.isFinite(c)||!Number.isFinite(g+c)||seen.has(key))return unavailable("incomplete");
     seen.add(key);series.push({day,currency,gross:g,credits:c,net:g+c});
    }
    const totals=Object.entries(series.reduce((acc,row)=>{const item=acc[row.currency]??={gross:0,credits:0,net:0,days:0};item.gross+=row.gross;item.credits+=row.credits;item.net+=row.net;item.days++;return acc;},Object.create(null))).map(([currency,value])=>({currency,...value}));
    if(totals.some(row=>![row.gross,row.credits,row.net].every(Number.isFinite)))return unavailable("incomplete");
    return {state:series.length?"reported":"no_data",scope:"configured_project_usage_cost",start,endExclusive:end,generatedAt:at,series,totals};
   }catch{return unavailable("unavailable");}
  })();cache.set(days,{at,end,promise});return promise;
 };
 read.configuration=configuration;return read;
}
module.exports={createBillingReader};
