// Presentation only: never infer traffic, online presence or activity beyond the bounded sample.
const number=v=>typeof v==="number"&&Number.isFinite(v)&&v>=0?v:null;
export function visualMetrics(data={}){
 const t=data.sources?.trends==="available"?data.trends:null;
 const a=t?.activity;
 const series=(Array.isArray(t?.series)?t.series:[]).map(row=>{
   const start=number(row.at),end=start+(number(t.bucketHours)||1)*3600000;
   const cutoff=t.truncated?number(t.oldestSampleAt):null;
   const coverage=t.truncated&&(!cutoff||end<=cutoff)?"uncovered":cutoff&&start<cutoff?"partial":"sampled";
   return {at:start,coverage,normal:number(row.normal),warning:number(row.warning),failure:number(row.failure),latency:number(row.backendDurationP95Ms),timed:number(row.backendDurationSample)};
 });
 return {available:!!t,events:number(t?.eventsSampled),accounts:number(t?.observedAccounts),truncated:t?.truncated===true,cap:number(t?.sampleCap),
  series,provenance:[{label:"Browser observations",value:number(t?.summary?.clientObserved)},{label:"Server-confirmed events",value:number(t?.summary?.serverConfirmed)}],
  actions:[{label:"User actions",value:number(a?.userActions)},{label:"Control clicks",value:number(a?.controlClicks)},{label:"Navigation",value:number(a?.navigation)},{label:"Session events",value:number(a?.sessionEvents)},{label:"Offline reports",value:number(a?.networkOffline)},{label:"Online reports",value:number(a?.networkOnline)}],
  modules:Array.isArray(a?.modules)?a.modules.filter(row=>typeof row.module==="string"&&number(row.events)!==null).slice(0,8).map(row=>({label:row.module,value:row.events})):[],
  backend:(Array.isArray(t?.backendServices)?t.backendServices:[]).filter(row=>typeof row.service==="string").slice(0,5).map(row=>({label:row.service,value:number(row.failure),warning:number(row.warning),success:number(row.success)})),
  activityAvailable:!!a,latency:number(t?.backendDurationP95Ms),timed:number(t?.backendDurationSample)};
}
