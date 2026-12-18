// Read-only presentation of the existing audited Operations Center response.
// Unknown coverage must never be interpreted as a healthy platform.
// Manual checks are historical observations; 24 hours is a presentation-only
// review threshold, not an SLA or a scheduler configuration.
export function probeFreshness(health,at){
 if(!Number.isFinite(health?.at)||health.at<=0||!Number.isFinite(at)||health.at>at)return "unknown";
 return at-health.at>=86400000?"stale":"recent";
}
export function operationsAttention(data={}){
 const available=name=>data.sources?.[name]==="available";
 const rows=[];
 const push=(kind,title,detail,target)=>rows.push({kind,title,detail,target});
 const incidents=available("incidents")&&Array.isArray(data.incidents)?data.incidents:null;
 const active=incidents?.filter(row=>row.status!=="resolved");
 const critical=active?.filter(row=>["critical","high"].includes(row.severity))||[];
 if(critical.length)push("failure","Urgent incidents",critical.length+" high/critical active in loaded records.","opc-incidents");
 else if(active?.length)push("attention","Active incidents",active.length+" loaded incident(s) need review.","opc-incidents");
 const services=available("health")&&Array.isArray(data.health?.services)?data.health.services:null;
 const freshness=probeFreshness(data.health,data.generatedAt);
 const degraded=services?.filter(row=>["unavailable","degraded"].includes(row.state))||[];
 if(degraded.length)push(freshness==="recent"?"failure":"attention","Dependency checks need attention",degraded.length+" degraded or unavailable at the last recorded probe"+(freshness==="recent"?".":"; refresh historical evidence before assessing current health."),"opc-health");
 const impact=available("impact")?data.impact:null;
 if((impact?.severityCounts?.failure||0)>0)push("attention","Investigate recorded failures",impact.severityCounts.failure+" failure events in the diagnostic sample; not an outage verdict.","opc-patterns");
 else if((impact?.severityCounts?.warning||0)>0)push("attention","Review recorded warnings",impact.severityCounts.warning+" warnings in the diagnostic sample.","opc-patterns");
 const jobs=available("jobs")&&Array.isArray(data.jobs)?data.jobs:null;
 const overdue=jobs?.filter(row=>row.status==="failed"||row.stale===true||row.prolonged===true)||[];
 if(overdue.length)push("attention","Review scheduled jobs",overdue.length+" failed, stale or prolonged receipt(s).","opc-jobs");
 const gaps=[];
 if(!incidents)gaps.push("incident records unavailable");
 else if(data.incidentsTruncated)gaps.push("incident list capped");
 if(!impact)gaps.push("diagnostic sample unavailable");
 else if(impact.truncated)gaps.push("diagnostic sample capped");
 else if(!impact.eventsSampled)gaps.push("no diagnostic events observed");
 if(!services?.length)gaps.push("no available service probe");
 else {
  if(freshness!=="recent")gaps.push(freshness==="stale"?"service probe is over 24 hours old":"service probe time unverified");
  if(services.some(row=>!["healthy","degraded","unavailable"].includes(row.state)))gaps.push("some dependencies lack a verdict");
 }
 if(!jobs?.length||jobs.some(row=>["not_observed","unavailable"].includes(row.status)))gaps.push("incomplete scheduled-job receipts");
 if(gaps.length)push("unknown","Coverage needs review",gaps.join(" · ")+".","opc-coverage");
 return {rows,headline:rows.some(row=>row.kind==="failure")?"Recorded issues need attention":rows.some(row=>row.kind==="attention")?"Review operational signals":gaps.length?"Status incomplete":"No flagged issues in loaded evidence",gaps};
}
