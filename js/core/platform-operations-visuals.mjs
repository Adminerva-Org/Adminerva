// Presentation only: never infer traffic, online presence or activity beyond the bounded sample.
const number=v=>typeof v==="number"&&Number.isFinite(v)&&v>=0?v:null;
export function visualMetrics(data={}){
 const t=data.sources?.trends==="available"?data.trends:null;
 const a=t?.activity;
 const distribution=key=>Array.isArray(a?.distributions?.[key])?a.distributions[key].filter(row=>typeof row.label==="string"&&number(row.events)!==null).map(row=>({label:row.label,value:row.events})):[];
 const series=(Array.isArray(t?.series)?t.series:[]).map(row=>{
   const start=number(row.at),end=start+(number(t.bucketHours)||1)*3600000;
   const cutoff=t.truncated?number(t.oldestSampleAt):null;
   const coverage=t.truncated&&(!cutoff||end<=cutoff)?"uncovered":cutoff&&start<cutoff?"partial":"sampled";
   return {at:start,coverage,normal:number(row.normal),warning:number(row.warning),failure:number(row.failure),latency:number(row.backendDurationP95Ms),timed:number(row.backendDurationSample),browserAccounts:number(row.observedBrowserAccounts)};
 });
 return {available:!!t,events:number(t?.eventsSampled),accounts:number(t?.observedAccounts),truncated:t?.truncated===true,cap:number(t?.sampleCap),
  series,provenance:[{label:"Browser observations",value:number(t?.summary?.clientObserved)},{label:"Server-confirmed events",value:number(t?.summary?.serverConfirmed)}],
  actions:[{label:"User actions",value:number(a?.userActions)},{label:"Control clicks",value:number(a?.controlClicks)},{label:"Navigation",value:number(a?.navigation)},{label:"Session events",value:number(a?.sessionEvents)},{label:"Offline reports",value:number(a?.networkOffline)},{label:"Online reports",value:number(a?.networkOnline)}],
  modules:Array.isArray(a?.modules)?a.modules.filter(row=>typeof row.module==="string"&&number(row.events)!==null).slice(0,8).map(row=>({label:row.module,value:row.events})):[],
  backend:(Array.isArray(t?.backendServices)?t.backendServices:[]).filter(row=>typeof row.service==="string").slice(0,5).map(row=>({label:row.service,value:number(row.failure),warning:number(row.warning),success:number(row.success)})),
  distributions:{devices:distribution("devices"),browsers:distribution("browsers"),os:distribution("os")},
  accountWindows:Array.isArray(a?.observedAccountWindows)?a.observedAccountWindows.filter(row=>[.25,1,24,168,720].includes(row.hours)&&number(row.accounts)!==null).map(row=>({hours:row.hours,accounts:row.accounts,capped:row.capped===true})):[],
  authentication:[["Session observed","sessionObserved"],["Session started","sessionStarted"],["Sign-in events","signedIn"],["Sign-out events","signedOut"],["Session ended","sessionEnded"],["Auth warnings","authWarnings"],["Auth failures","authFailures"]].map(([label,key])=>({label,value:number(a?.authentication?.[key])})),
  activityAvailable:!!a,latency:number(t?.backendDurationP95Ms),timed:number(t?.backendDurationSample)};
}

export function scheduledJobMetrics(data={}){
 const jobs=data.sources?.jobs==="available"&&Array.isArray(data.jobs)?data.jobs:null;
 if(!jobs)return {available:false,states:[],outcomes:[],jobs:[]};
 const stateCounts={returned:0,failed:0,skipped:0,running:0,not_observed:0,unavailable:0,unverified:0};
 const outcomeCounts={returned:0,failed:0,skipped:0};
 const rows=jobs.map(job=>{
  const state=Object.hasOwn(stateCounts,job.status)?job.status:"not_observed";
  stateCounts[state]++;
  const history=(Array.isArray(job.history)?job.history:[]).filter(run=>Object.hasOwn(outcomeCounts,run.status)&&Number.isFinite(run.finishedAt)).slice(0,10).sort((a,b)=>a.finishedAt-b.finishedAt);
  if(job.historyState!=="partial"&&state!=="unverified")for(const run of history)outcomeCounts[run.status]++;
  return {name:String(job.name||"Unknown job"),state,stale:job.stale===true,prolonged:job.prolonged===true,history,historyState:job.historyState};
 });
 const rowsOf=counts=>Object.entries(counts).map(([label,value])=>({label,value}));
 return {available:true,states:rowsOf(stateCounts),outcomes:rowsOf(outcomeCounts),jobs:rows,stale:rows.filter(j=>j.stale).length,prolonged:rows.filter(j=>j.prolonged).length};
}

// Compare only two complete windows of the same metric; never compare unlike units.
export function weeklyResourceComparison(metric){
 const valid=v=>typeof v==="number"&&Number.isFinite(v)&&v>=0;
 const previous=metric?.previousDays===7&&valid(metric.previous)?metric.previous:null;
 const recent=metric?.recentDays===7&&valid(metric.recent)?metric.recent:null;
 if(metric?.state!=="available"||previous===null||recent===null)return {state:"not_comparable",previous,recent,previousWidth:null,recentWidth:null,changePercent:null};
 const max=Math.max(previous,recent),change=previous>0?(recent-previous)/previous*100:null;
 return {state:"comparable",previous,recent,previousWidth:max===0?0:previous/max*100,recentWidth:max===0?0:recent/max*100,changePercent:Number.isFinite(change)?change:null};
}

// The budget is a configured reference, not an enforced limit or forecast.
export function budgetConsumption(result){
 const invalid={state:"not_comparable",percent:null,width:null,difference:null};
 const budget=result?.budgetPHP,days=result?.expectedDays,rows=result?.totals;
 if(result?.coverage!=="project_month_to_date_reported_cost"||result.state!=="reported"||!Number.isSafeInteger(budget)||budget<1||!Number.isSafeInteger(days)||days<1||days>30||!Array.isArray(rows)||rows.length!==1)return invalid;
 const row=rows[0];if(row?.currency!=="PHP"||row.days!==days||!Number.isFinite(row.net))return invalid;
 const percent=row.net/budget*100,difference=budget-row.net;
 if(!Number.isFinite(percent)||!Number.isFinite(difference))return invalid;
 const comparison=row.net>=budget?"reported_at_or_above_budget":"reported_below_budget";
 if(result.comparison!==comparison||!Number.isFinite(result.reportedBudgetPercent)||Math.abs(result.reportedBudgetPercent-percent)>1e-7*Math.max(1,Math.abs(percent)))return invalid;
 return {state:row.net<0?"net_credit":row.net>=budget?"at_or_above":"below",percent,width:Math.min(100,Math.max(0,percent)),difference};
}
