import {app,auth} from "./firebase-core.js?v=1.3.0";
import {fetchNativeReleaseIndex} from "./native-release-index.mjs?v=20261130-1";
import {onAuthStateChanged} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-auth.js";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
const $=id=>document.getElementById(id),api=httpsCallable(getFunctions(app,"asia-southeast1"),"platformOperations");
const view=new URLSearchParams(location.search).get("view"),security=view==="security",permission=view==="permission",accountRecovery=view==="account-recovery",session=view==="session"||accountRecovery,inspect=permission||session,controls=view==="controls",rollout=view==="rollout",pause=view==="pause",integrity=view==="integrity",directoryReview=["orphan","identity","enrollment","repair"].includes(view),recoveryReview=["academic","schema","storage","backup","migration","migration-status"].includes(view),caseReview=view==="cases",configHistory=view==="history",rollback=view==="rollback",infrastructure=["deployments","release","jobs","dependencies","environment-versions","app-distribution","version-compatibility","deployment-verification","rollback-readiness","release-impact","maintenance-mode"].includes(view),resourceReview=["resources","budget","capacity","limits","trends"].includes(view),institutionReview=["institution-usage","institution-quotas","usage-warnings"].includes(view),institutionOverview=["readiness","school-health","module-config","school-comparison"].includes(view),comparison=view==="school-comparison",supportReview=["support-queue","support-analytics"].includes(view),operational=supportReview||institutionOverview||institutionReview||resourceReview||infrastructure||controls||rollout||pause||integrity||directoryReview||recoveryReview||caseReview||configHistory||rollback,schoolReview=institutionOverview||institutionReview||rollout||integrity||directoryReview||recoveryReview||caseReview,audit=!inspect&&!operational&&view!=="access",pageSize=25;
let epoch=0,owner="",busy=false,loaded=false,rows=[],page=0,reviewedPolicy=null;
const el=(tag,value="",cls="")=>{const n=document.createElement(tag);n.textContent=value;n.className=cls;return n;};
const status=message=>$("pg-status").textContent=message;
const format=value=>Number.isFinite(value)&&value>0?new Date(value).toLocaleString("en-PH",{timeZone:"Asia/Manila"})+" PHT":"Not recorded";
const human=value=>String(value||"unknown").replaceAll("_"," ");
const resourceTitles={resources:"Resource Allocation",budget:"Budget Monitoring",capacity:"Capacity Planning",limits:"Usage Limits",trends:"Resource Trends & Demand"};
const institutionTitles={"institution-usage":"Institutional Usage Reports","institution-quotas":"Institutional Quotas","usage-warnings":"Usage Warnings"};
const overviewTitles={readiness:"Institution Readiness Scorecard","school-health":"School Health Overview","module-config":"Module Configuration","school-comparison":"Institution Comparison"};
const infraTitles={deployments:"Deployment History",release:"Release Evidence",jobs:"Scheduled Jobs",dependencies:"Service Dependencies","environment-versions":"Environment Versions","app-distribution":"Application Distribution","version-compatibility":"Version Compatibility","deployment-verification":"Deployment Verification","rollback-readiness":"Rollback Readiness","release-impact":"Release Impact Analysis","maintenance-mode":"Maintenance Readiness"};
const recoveryTitles={academic:"Academic Record Review",schema:"Data Schema Review",storage:"Storage Policy Review",backup:"Backup Receipt Review",migration:"Database Migration Review","migration-status":"Migration Status"};
const directoryTitles={orphan:"Orphan Record Inspector",identity:"Duplicate Identity Review",enrollment:"Enrollment Integrity",repair:"Repair Review Preview"};
$("pg-title").textContent=accountRecovery?"Account Recovery":supportReview?view==="support-queue"?"Support Queue":"Support Analytics":institutionOverview?overviewTitles[view]:institutionReview?institutionTitles[view]:resourceReview?resourceTitles[view]:infrastructure?infraTitles[view]:caseReview?"Recovery Center":configHistory?"Configuration History":rollback?"Configuration Rollback Preview":recoveryReview?recoveryTitles[view]:directoryReview?directoryTitles[view]:controls?"Feature Controls":rollout?"School Rollouts":pause?"Emergency Monitoring Pause":integrity?"Data Integrity Review":permission?"Permission Inspector":session?"Session Review":security?"Security Events":audit?"Platform Audit Log":"Privileged Access Review";
$("pg-description").textContent=accountRecovery?"Review one exact login identity before using authorized recovery controls.":supportReview?"Review existing platform incident metadata, not private school support reports.":institutionOverview?"Review recorded school setup, configuration and bounded operational evidence. No activation or school changes.":institutionReview?"Review one registered school’s media manifest and file policy. No provider usage, school billing or limit changes.":resourceReview?"Review recorded project-wide resources, reported cost and known application limits. This does not assign resources or change quotas.":infrastructure?"Review existing workflow observations, registered job receipts and service-probe evidence; no provider controls or new monitoring collection.":caseReview?"Review recent institution-scoped incident cases; case changes remain in Operations Center.":configHistory?"Inspect the recorded monitoring configuration revisions in the existing audit stream.":rollback?"Compare a selected historical monitoring revision with the reviewed current revision. No changes are applied.":recoveryReview?"Read bounded school recovery metadata. This does not inspect individual grade values, file contents or backup artifacts.":directoryReview?"Review categorized findings from the existing school directory reconciliation. No identities or executable repair operations are returned.":controls?"Review the existing scheduled operational monitoring policy. Other features retain their own server-side gates.":rollout?"Review one institution’s recorded provisioning and feature configuration, not effective access or deployed runtime.":pause?"Disable scheduled operational checks, automatic incident creation and daily digests using the existing revisioned policy. This is not a platform shutdown.":integrity?"Review bounded setup and relationship checks for one school. No record repair or academic evidence review is performed.":permission?"Inspect one exact account and school. This checks membership and explicit platform grants, not individual resource permissions or legacy owner authority.":session?"Review one account’s recorded authentication metadata. Last sign-in is not current presence; active sessions are not enumerated.":security?"Review recorded access and account security changes in the bounded administrative audit sample. This is not a login, threat detection or session monitor.":audit?"Review recorded administrative actions, not ordinary browser activity. Sensitive payloads and free-text reasons are excluded.":"Review explicit administrator grants alongside identity availability. No access is changed from this page.";
$("pg-"+(operational||accountRecovery?view:permission?"permission":session?"session":security?"security":audit?"audit":"access")+"-tab").setAttribute("aria-current","page");$("pg-reason-wrap").hidden=!(audit||inspect||operational);$("pg-target-wrap").hidden=!inspect;$("pg-school-wrap").hidden=!(permission||schoolReview);$("pg-comparison-school-wrap").hidden=!comparison;$("pg-filter-wrap").hidden=inspect||operational;$("pg-paging").hidden=inspect||operational;$("pg-pause-wrap").hidden=!pause;$("pg-audit-id-wrap").hidden=!rollback;$("pg-revision-wrap").hidden=!rollback;
function buttons(){for(const id of ["pg-load","pg-reason","pg-target","pg-school","pg-comparison-school","pg-audit-id","pg-revision"])$(id).disabled=busy||!owner;for(const id of ["pg-search","pg-filter"])$(id).disabled=busy||!loaded;$("pg-confirm-pause").disabled=busy||!reviewedPolicy;$("pg-pause").disabled=busy||!owner||!reviewedPolicy||!reviewedPolicy.automatedChecks&&!reviewedPolicy.automaticIncidents&&!reviewedPolicy.dailyDigest||!$("pg-confirm-pause").checked;}
function clear(){reviewedPolicy=null;$("pg-confirm-pause").checked=false;rows=[];page=0;loaded=false;$("pg-summary").replaceChildren();$("pg-coverage").textContent="";$("pg-rows").replaceChildren();$("pg-page").textContent="—";$("pg-prev").disabled=$("pg-next").disabled=true;$("pg-search").value="";$("pg-filter").replaceChildren();}
function summary(items){const host=$("pg-summary");host.replaceChildren();for(const [label,value] of items){const tile=el("div","","opc-stat");tile.append(el("span",label),el("strong",String(value)));host.append(tile);}}
function render(){
 const q=$("pg-search").value.trim().toLowerCase(),filter=$("pg-filter").value;
 const filtered=rows.filter(row=>(!filter||(security?row.category:audit?row.source:row.status)===filter)&&(!q||Object.values(row).some(v=>String(v??"").toLowerCase().includes(q))));
 page=Math.max(0,Math.min(page,Math.ceil(filtered.length/pageSize)-1));const host=$("pg-rows");host.replaceChildren();
 for(const row of filtered.slice(page*pageSize,(page+1)*pageSize)){
  const card=el("article","","pg-row");
  if(audit){card.append(el("strong",human(row.action)),el("small",format(row.at)+" · "+(security?human(row.category)+" · ":"")+row.source));const d=el("details");d.append(el("summary","View recorded identifiers"));for(const [label,value] of [["Audit ID",row.id],["Actor",row.actorUid],["Target account",row.targetUid],["School",row.schoolId],["Resource",row.resourceId],["Revision",row.revision]])if(value!=null)d.append(el("p",label+": "+value));card.append(d);}
  else{card.append(el("strong",row.uid||"Unrecognized grant identifier"),el("small",human(row.status)+" · "+human(row.identity)+" · "+human(row.role)));if(row.revision!=null)card.append(el("small","Revision "+row.revision));}
  host.append(card);
 }
 if(!filtered.length)host.append(el("p","No matching records in the loaded sample.","opc-muted"));
 $("pg-page").textContent=filtered.length?(page*pageSize+1)+"–"+Math.min((page+1)*pageSize,filtered.length)+" of "+filtered.length+" loaded matches":"0 loaded matches";
 $("pg-prev").disabled=page===0;$("pg-next").disabled=(page+1)*pageSize>=filtered.length;
}
function options(values){$("pg-filter").replaceChildren();for(const v of ["",...values]){const option=el("option",v?human(v):"All");option.value=v;$("pg-filter").append(option);}}
async function load(){
 if(!owner||busy)return;const reason=$("pg-reason").value.trim();if((audit||inspect||operational)&&(reason.length<12||reason.length>300)){status("Enter an investigation reason of 12–300 characters; avoid personal data.");return;}
 const targetUid=$("pg-target").value.trim(),schoolId=$("pg-school").value.trim();if(inspect&&(!targetUid||permission&&!schoolId)){status("Enter the exact account UID and required school ID.");return;}
 if(schoolReview&&!schoolId){status("Enter the exact school ID.");return;}
 const comparisonSchoolId=$("pg-comparison-school").value.trim();if(comparison&&(!comparisonSchoolId||comparisonSchoolId===schoolId)){status("Enter a different exact school ID for comparison.");return;}
 const auditId=$("pg-audit-id").value.trim(),expectedRevision=Number($("pg-revision").value);if(rollback&&(!auditId||!Number.isSafeInteger(expectedRevision)||expectedRevision<1)){status("Select a historical audit ID and a reviewed current revision.");return;}
 const turn=epoch,uid=owner;busy=true;clear();buttons();status("Loading authorized records…");
 try{const data=(await api({action:supportReview?"governance_support_review":institutionOverview?"governance_institution_overview":institutionReview?"governance_institution_resources":resourceReview?"governance_resource_review":infrastructure?"governance_infrastructure_review":caseReview?"governance_recovery_cases":configHistory?"governance_config_history":rollback?"governance_rollback_preview":view==="migration-status"?"governance_migration_status":view==="migration"?"governance_migration_review":controls||pause?"governance_controls":rollout?"governance_rollout":recoveryReview?"governance_recovery_review":directoryReview?"governance_directory_findings":integrity?"governance_integrity":permission?"governance_permission":session?"governance_session":security?"governance_security":audit?"governance_audit":"governance_access",...((audit||inspect||operational)?{reason}:{}),...(resourceReview||infrastructure||supportReview?{mode:view}:rollback?{auditId,expectedRevision}:inspect?{targetUid,...(permission?{schoolId}:{})}:schoolReview?{schoolId,...(directoryReview||recoveryReview||institutionReview||institutionOverview?{mode:view}:{}),...(comparison?{comparisonSchoolId}:{})}:{})})).data;
  if(turn!==epoch||uid!==owner||auth.currentUser?.uid!==uid)return;
  if(operational){
   if(schoolReview&&data.schoolId!==schoolId)throw Error("School scope mismatch");
   const flag=v=>v===true?"Enabled / authorized":v===false?"Disabled / not authorized":"Not recorded";
   if(supportReview){
    if(data.mode!==view||data.coverage!=="platform_incident_support_sample"||data.schoolReportsIncluded!==false||data.assignmentAvailable!==false||!Array.isArray(data.cases)||!data.statusCounts||!data.severityCounts)throw Error("Support evidence unavailable");
    const host=$("pg-rows");
    summary([["Incidents sampled",data.scanned],["Open",data.statusCounts.open],["Investigating",data.statusCounts.investigating],["Resolved",data.statusCounts.resolved]]);
    if(view==="support-queue"){
     for(const row of data.cases){const n=el("article","","pg-row");n.append(el("strong",human(row.status)+" · "+human(row.severity)),el("p","Incident "+row.id),el("small",(row.schoolId||"Platform-wide / scope unknown")+" · "+format(row.updatedAt)));host.append(n);}
     if(!data.cases.length)host.append(el("p","No unresolved platform incidents in this sample.","opc-muted"));
    }else{
     for(const [label,counts] of [["Status",data.statusCounts],["Severity",data.severityCounts]]){
      const n=el("article","","pg-row");n.append(el("strong",label));
      for(const [key,value] of Object.entries(counts)){if(!Number.isSafeInteger(value)||value<0||value>data.projected)throw Error("Invalid count");const line=el("div","","pg-week"),meter=document.createElement("meter");meter.min=0;meter.max=Math.max(1,data.projected);meter.value=value;meter.setAttribute("aria-label",human(key)+" incident count");line.append(el("span",human(key)+" · "+value),meter);n.append(line);}host.append(n);
     }
    }
    const a=el("a","Open canonical Operations Center incidents");a.href="platform-operations.html?view=details#opc-incidents";host.append(a);
    $("pg-coverage").textContent=(data.truncated?"Newest 50 incident records only. ":"")+"Platform incident sample, not the complete support backlog or school-private reports. No reporter identities, narratives, attachments, assignments, resolution-duration estimates or new ticket lifecycle.";
   }else if(institutionOverview){
    if(data.mode!==view||data.activationChanged!==false||data.operationalHealthVerified!==false)throw Error("Institution overview scope mismatch");
    const host=$("pg-rows"),card=(title,value,detail)=>{const n=el("article","","pg-row");n.append(el("strong",title),el("p",String(value)),el("small",detail));host.append(n);return n;};
    const setupCard=(school,details)=>{
     const s=school.setup,r=school.registry;
     if(!s||r?.schoolId!==school.schoolId)throw Error("Setup evidence unavailable");
     const p=s.progress,valid=s.state==="recorded"&&Number.isSafeInteger(p?.completedRequired)&&Number.isSafeInteger(p?.totalRequired)&&p.totalRequired>0&&p.completedRequired>=0&&p.completedRequired<=p.totalRequired;
     const n=card(school.schoolId,valid?p.completedRequired+" / "+p.totalRequired+" required setup checks complete":human(s.state),"Registry: "+human(r.state)+" · Production: "+flag(r.productionAuthorized));
     if(valid){const meter=document.createElement("meter");meter.min=0;meter.max=p.totalRequired;meter.value=p.completedRequired;meter.setAttribute("aria-label",school.schoolId+" required setup checks complete");n.append(meter);}
     if(details&&Array.isArray(s.steps))for(const step of s.steps)card(step.label,human(step.status),step.detail);
    };
    if(view==="module-config"){
     if(data.coverage!=="institution_recorded_configuration"||data.registry?.schoolId!==schoolId||!data.attachmentPolicy)throw Error("Configuration evidence unavailable");
     const r=data.registry,p=data.attachmentPolicy;summary([["School",schoolId],["Registry state",human(r.state)]]);
     card("Production authorization",flag(r.productionAuthorized),"Recorded registry authorization; not release proof.");
     card("School AI registry flag",flag(r.aiEnabled),"No provider credentials or effective AI access reviewed.");
     card("Storage registry flag",flag(r.storageEnabled),"Recorded registry flag only.");
     card("Support attachment policy",flag(p.supportAttachmentsEnabled),"Policy: "+human(p.state)+" · Registry agreement: "+human(p.registryAgreement));
     card("Compatibility mode",human(r.compatibilityMode),"Recorded school configuration.");
     card("Other modules",human(data.otherModulesState),"No implicit module defaults, entitlements or activation inferred.");
     $("pg-coverage").textContent="Recorded registry fields and the school-bound file policy only. This is not a module entitlement engine or evidence of deployed availability. Changes remain in their canonical authorized workflows.";
    }else{
     if(data.coverage!=="institution_registry_and_bounded_setup")throw Error("Setup evidence unavailable");
     if(comparison){
      if(data.comparisonSchoolId!==comparisonSchoolId||data.rankingAvailable!==false||!Array.isArray(data.schools)||data.schools.length!==2||data.schools[0]?.schoolId!==schoolId||data.schools[1]?.schoolId!==comparisonSchoolId)throw Error("Comparison scope mismatch");
      summary([["Schools reviewed",2],["Comparison basis","Required setup checks"]]);for(const school of data.schools)setupCard(school,true);
     }else{
      if(data.institution?.schoolId!==schoolId)throw Error("Institution scope mismatch");
      summary([["School",schoolId],["Registry state",human(data.institution.registry?.state)]]);setupCard(data.institution,true);
      if(view==="school-health"){
       const s=data.incidentSample;if(s?.scope!=="recent_global_sample_filtered_to_school"||!s.counts)throw Error("Incident sample unavailable");
       for(const key of ["open","investigating","acknowledged","resolved","unknown"])card(human(key)+" incident cases",s.counts[key],"Within the latest global incident sample, filtered to this school.");
       card("Incident sample coverage",s.scanned+" global records scanned",s.truncated?"Capped sample; additional school incidents may exist.":"Current returned sample only; not live service health.");
      }
     }
     $("pg-coverage").textContent="Existing bounded onboarding checklist only; each source is capped at 1,000 records and oversized reviews are withheld. Setup completion is not operational availability, compliance, school quality or comparative performance. Pilot institutions may have intentionally incomplete production setup. No school ranking, policy activation, private identities or grades.";
    }
   }else if(institutionReview){
    if(data.mode!==view||data.coverage!=="school_registered_media_and_file_policy"||data.providerUsageVerified!==false||data.costAttributionVerified!==false||data.enforcementChanged!==false||!data.media||!data.filePolicy||!Array.isArray(data.warnings))throw Error("Institution resource evidence unavailable");
    const host=$("pg-rows"),m=data.media,p=data.filePolicy;
    const display=v=>Number.isFinite(v)?v.toLocaleString("en-PH"):"Not recorded";
    const bytes=v=>Number.isFinite(v)?(v/1048576).toLocaleString("en-PH",{maximumFractionDigits:3})+" MiB ("+display(v)+" bytes)":"Not recorded";
    const card=(title,value,detail)=>{const n=el("article","","pg-row");n.append(el("strong",title),el("p",String(value)),el("small",detail));host.append(n);return n;};
    summary([["School",data.schoolId],["Registry state",human(data.schoolState)],["Media evidence",human(m.state)],["File policy",human(p.state)]]);
    if(view!=="usage-warnings"){
     const n=card("Registered display media",display(m.registeredAssets)+" / "+display(m.assetLimit),"All retained registry entries count, including retired assets. Manifest revision: "+display(m.revision)+".");
     if(Number.isSafeInteger(m.registeredAssets)&&Number.isSafeInteger(m.assetLimit)&&m.assetLimit>0&&m.registeredAssets>=0&&m.registeredAssets<=m.assetLimit){const meter=document.createElement("meter");meter.min=0;meter.max=m.assetLimit;meter.value=m.registeredAssets;meter.setAttribute("aria-label","Registered display media slots");n.append(meter);}
     if(view==="institution-usage"){
      card("Registered image payload",bytes(m.registeredBytes),"Logical image bytes from the manifest, not billed storage or independently verified object size.");
      card("Retained status breakdown",display(m.draftAssets)+" draft · "+display(m.reviewedAssets)+" reviewed · "+display(m.retiredAssets)+" retired","Review status does not imply publication.");
     }else{
      card("Media per-asset maximum",bytes(m.perAssetBytes),"Existing application limit; not a configurable institution entitlement.");
      card("Support attachment policy",flag(p.supportAttachmentsEnabled),"Policy revision: "+display(p.revision)+" · Registry agreement: "+human(p.registryAgreement)+".");
      card("Configured support attachment maximum",bytes(p.maxBytes),"Per file only; not total institution capacity.");
      card("Configured support attachment retention",p.retentionDays===0?"Retain until policy changes":Number.isFinite(p.retentionDays)?p.retentionDays+" days":"Not recorded","Recorded policy, not evidence that retention execution occurred.");
     }
    }
    if(view==="usage-warnings"){
     const labels={media_capacity:"Display media slot usage",media_registry:"Display media registry requires review",file_policy:"File policy or registry agreement requires review"};
     for(const w of data.warnings)if(Object.hasOwn(labels,w.id))card(labels[w.id],human(w.level),w.id==="media_capacity"?display(w.observed)+" / "+display(w.limit)+" registered slots; advisory at "+data.advisoryThresholdPercent+"%.":"Review the authoritative school workflow. No changes have been applied.");
     if(!data.warnings.length)card("No recorded warning",m.state==="recorded"&&p.state==="reviewed"&&p.registryAgreement==="reviewed"?"None in the reviewed scope":"Coverage incomplete","No inference about overall school health, provider capacity or unmeasured usage.");
     card("Warning coverage","On-demand review only","No background collection, notifications, automatic throttling or additional enforcement.");
    }
    $("pg-coverage").textContent="Exact selected institution; only registered display-media metadata and the existing support attachment policy. Missing or invalid records are not zeros. No media content, account identities, provider quotas, actual storage usage, network traffic, AI usage or school cost allocation. The advisory threshold does not alter the existing application limit.";
   }else if(resourceReview){
    if(data.mode!==view)throw Error("Resource review scope mismatch");
    const host=$("pg-rows"),number=v=>Number.isFinite(v)?v.toLocaleString(undefined,{maximumFractionDigits:2}):"Not reported";
    const money=(v,c)=>Number.isFinite(v)&&/^[A-Z]{3}$/.test(c)?new Intl.NumberFormat("en-PH",{style:"currency",currency:c}).format(v):"Not reported";
    const add=(label,value,detail)=>{const card=el("article","","pg-row");card.append(el("strong",label),el("p",value),el("small",detail));host.append(card);return card;};
    if(view==="resources"||view==="capacity"){
     if(data.coverage!=="project_resource_observations"||data.tenantAllocationVerified!==false||data.capacityLimitVerified!==false||!Array.isArray(data.metrics))throw Error("Resource evidence unavailable");
     summary([["Source",human(data.sourceState)],["Window end",format(data.windowEndAt)],["Reported metrics",data.metrics.filter(row=>row.value!==null).length]]);
     for(const row of data.metrics){
      const value=row.value===null?"Not reported":row.unit==="bytes"?number(row.value/1048576)+" MiB":number(row.value)+(row.unit==="percent"?"%":"");
      const card=add(row.label,value,human(row.state)+" · "+human(row.statistic)+(row.observedIntervals==null?"":" · "+row.observedIntervals+" / "+row.expectedIntervals+" intervals")+(row.statistic==="latest_mean"?" · "+format(row.summaryAt):""));
      if(row.unit==="percent"&&Number.isFinite(row.value)&&row.value>=0&&row.value<=100){const meter=document.createElement("meter");meter.min=0;meter.max=100;meter.value=row.value;meter.setAttribute("aria-label",row.label+" reported peak interval P95");card.append(meter);}
     }
     $("pg-coverage").textContent="24-hour project-scoped reported observations, not school allocations or capacity limits. CPU/memory are peaks of interval P95 values across revision series, not real-time utilization or quota headroom. Storage is the latest aligned mean, not a live measurement. Missing intervals are not zeros.";
    }else if(view==="trends"){
     if(data.coverage!=="project_weekly_resource_trends"||data.tenantAllocationVerified!==false||data.capacityLimitVerified!==false||data.scenarioDays!==7||!Array.isArray(data.metrics))throw Error("Trend evidence unavailable");
     summary([["Source",human(data.sourceState)],["Window end (UTC)",Number.isFinite(data.windowEndAt)?new Date(data.windowEndAt).toISOString().slice(0,10):"Not reported"],["Planning baseline",data.stale===true?"Stale — withheld":data.metrics.some(r=>Number.isFinite(r.repeatWeekScenario))?"Repeat recent week":"Not available"]]);
     const display=(v,unit)=>!Number.isFinite(v)?"Not reported":unit==="bytes"?number(v/1048576)+" MiB":number(v)+(unit==="percent"?"%":"");
     for(const row of data.metrics){
      const detail=human(row.statistic)+" · Previous "+row.previousDays+"/7 days · Recent "+row.recentDays+"/7 days";
      const card=add(row.label,"Recent: "+display(row.recent,row.unit)+" · Previous: "+display(row.previous,row.unit),detail);
      if(Number.isFinite(row.previous)&&Number.isFinite(row.recent)){
       const max=Math.max(row.previous,row.recent,1);
       for(const [name,value] of [["Previous week",row.previous],["Recent week",row.recent]]){
        const line=el("div","","pg-week");const label=el("span",name+" — "+display(value,row.unit));
        const bar=document.createElement("meter");bar.min=0;bar.max=max;bar.value=value;bar.setAttribute("aria-label",row.label+" "+name+" "+display(value,row.unit));line.append(label,bar);card.append(line);
       }
       card.append(el("small",Number.isFinite(row.changePercent)?"Change: "+(row.changePercent>0?"+":"")+number(row.changePercent)+"%":"Relative change unavailable (zero or invalid baseline)."));
      }
      if(row.statistic==="sum")card.append(el("small","Next 7 days at unchanged recent rate: "+display(row.repeatWeekScenario,row.unit)+" (scenario, not prediction)."));
     }
     if(!data.metrics.length)host.append(el("p","No verified daily project evidence is available. Verify the existing monitoring configuration.","opc-muted"));
     $("pg-coverage").textContent="Two adjacent seven-day UTC windows from the existing 30-day daily reader. The end date is exclusive by usage day; daily buckets ending at midnight describe the preceding day. Only complete weeks are summarized; missing values are not zeros. CPU/memory use the maximum of daily P95 observations, storage uses the final aligned daily mean. Bars compare within one metric only. Repeat-week scenario assumes unchanged recent demand for additive metrics and is withheld if the window is older than 48 hours. No predictive confidence, headroom, school attribution, or quota enforcement.";
    }else if(view==="budget"){
     if(data.coverage!=="project_month_to_date_reported_cost"||data.finalInvoiceVerified!==false||!Array.isArray(data.totals))throw Error("Budget evidence unavailable");
     summary([["Monthly budget (PHP)",data.budgetPHP===null?"Not configured":money(data.budgetPHP,"PHP")],["Cost evidence",human(data.state)],["Budget comparison",human(data.comparison)]]);
     for(const row of data.totals)add("Net reported cost",money(row.net,row.currency),"Gross "+money(row.gross,row.currency)+" · Credits "+money(row.credits,row.currency)+" · "+row.days+" / "+data.expectedDays+" completed UTC days reported");
     if(Number.isFinite(data.reportedBudgetPercent)){
      const card=add("Reported budget utilization",number(data.reportedBudgetPercent)+"%","Reported project costs only; not final invoice or provider budget enforcement.");
      if(data.reportedBudgetPercent>=0){const meter=document.createElement("meter");meter.min=0;meter.max=100;meter.value=Math.min(100,data.reportedBudgetPercent);meter.setAttribute("aria-label","Reported monthly budget utilization");card.append(meter);}
     }
     $("pg-coverage").textContent=data.monthStart+" to "+data.endExclusive+" (exclusive, UTC). Only complete calendar-day coverage in PHP is compared with the existing PHP budget. Late export entries may change reported cost. No conversion, school-level cost allocation, spending cap, forecast or billing change.";
    }else{
     if(data.coverage!=="known_application_limits_and_recorded_quota_sample"||data.providerQuotasVerified!==false||data.schoolEntitlementsVerified!==false)throw Error("Usage limit evidence unavailable");
     summary([["Diagnostic events per account/day",data.diagnosticDailyLimit],["Quota sample",data.quotaSample?"Recorded":"Not available"]]);
     add("Supported attachment size options",data.attachmentSizeOptionsBytes.map(v=>number(v/1048576)+" MiB").join(", "),"Configuration options only, not an institution's selected limit.");
     add("Supported attachment retention options",data.attachmentRetentionOptionsDays.map(v=>v===0?"Until policy changes":v+" days").join(", "),"School-specific file policy remains authoritative.");
     if(data.quotaSample){const q=data.quotaSample;add("Recorded diagnostic quota sample",q.accountsWithCounters+" counters / "+q.accountsSampled+" sampled accounts","UTC day "+q.day+" · "+format(q.observedAt)+(q.olderThanHour?" · Older than one hour":"")+(q.currentUtcDay?"":" · Previous UTC day"));add("Diagnostic caps observed",q.totalCapReached+" total cap · "+q.normalCapReached+" normal-event cap","Bounded sample; not all accounts, active users or service usage.");}
     $("pg-coverage").textContent="Source-defined diagnostic limits and supported attachment settings only. Diagnostic caps limit recording, not school access or assessment submissions. Provider quotas and institutional entitlements remain unverified; no quotas or policies are changed.";
    }
    const link=el("a","Open detailed Operations Center charts");link.href="platform-operations.html?view=details"+(view==="budget"?"#opc-billing-metrics":view==="limits"?"":"#opc-cloud-metrics");host.append(link);
   }else if(infrastructure){
    if(data.mode!==view)throw Error("Infrastructure review scope mismatch");
    const host=$("pg-rows");
    if(view==="rollback-readiness"||view==="release-impact"||view==="maintenance-mode"){
     const card=(title,value,detail)=>{const n=el("article","","pg-row");n.append(el("strong",title),el("p",String(value)),el("small",detail));host.append(n);return n;};
     const runLabel=r=>r&&/^[a-f0-9]{40}$/.test(r.sha)?"Source "+r.sha.slice(0,12)+" · "+format(r.completedAt):"Not observed";
     const runLink=(n,r)=>{if(r&&Number.isSafeInteger(r.runId)&&r.runId>0){const a=el("a","Open workflow receipt");a.href="https://github.com/Adminerva-Org/Adminerva/actions/runs/"+r.runId;a.rel="noopener noreferrer";n.append(a);}};
     if(view==="rollback-readiness"){
      if(data.coverage!=="prior_distinct_workflow_candidates"||data.rollbackExecutable!==false||data.recoveryVerified!==false||!Array.isArray(data.components)||data.components.length!==2)throw Error("Rollback evidence unavailable");
      summary([["Workflow source",human(data.sourceState)],["Rollback authorization","Not granted"],["Recovery","Not verified"]]);
      for(const c of data.components){
       if(!["frontend","backend"].includes(c.kind))throw Error("Unexpected component");
       const n=card(human(c.kind)+" · latest observed",runLabel(c.current),"Successful workflow observation, not current runtime.");runLink(n,c.current);
       const p=card(human(c.kind)+" · prior distinct source",runLabel(c.prior),c.evidence?human(c.evidence.state):"Prior deployment evidence not available");runLink(p,c.prior);
       for(const step of c.evidence?.steps||[])p.append(el("small",step.name+" · "+human(step.state)));
      }
      card("Recovery prerequisites","Not verified","Confirm schema and data compatibility, restorable backups, release artifacts, active work safeguards, authorized scope and post-restore acceptance before any rollback.");
      $("pg-coverage").textContent="Bounded successful workflow sample. The prior distinct source is only a candidate; deployment step evidence does not certify safe recovery. No rollback, restore or release execution.";
     }else if(view==="release-impact"){
      if(data.coverage!=="bounded_release_diagnostic_correlation"||data.causalityVerified!==false||data.rollbackExecutable!==false||!Array.isArray(data.rows))throw Error("Release impact evidence unavailable");
      summary([["Workflow source",human(data.sourceState)],["Diagnostic coverage",human(data.diagnosticsState)],["Window","24 hours"]]);
      const pct=v=>Number.isFinite(v)?(v*100).toFixed(1)+"%":"Not comparable";
      for(const r of data.rows){
       const n=card(human(r.kind)+" · "+human(r.state),runLabel(r),"Before: "+pct(r.beforeRate)+" ("+r.beforeSample+" events) · After: "+pct(r.afterRate)+" ("+r.afterSample+" events)");runLink(n,r);
       if(Number.isFinite(r.beforeRate)&&Number.isFinite(r.afterRate))for(const [label,value] of [["Before",r.beforeRate],["After",r.afterRate]]){const line=el("div","","pg-week"),meter=document.createElement("meter");meter.min=0;meter.max=1;meter.value=value;meter.setAttribute("aria-label",label+" observed failure rate");line.append(el("span",label+" · "+pct(value)),meter);n.append(line);}
      }
      if(!data.rows.length)card("No comparable release observations","Insufficient evidence","A missing release or diagnostic sample is not evidence of zero failures.");
      $("pg-coverage").textContent=(data.truncated?"Diagnostic sample capped. ":"")+"Existing bounded diagnostic correlation, up to three complete hourly buckets on each side of a successful workflow observation. At least 20 events on each side are required; correlation is an investigation lead, not causation, release certification or fleet-wide failure rate.";
     }else{
      if(data.coverage!=="maintenance_prerequisite_review"||data.activationExecutable!==false||data.activeWorkVerified!==false||!Array.isArray(data.requirements))throw Error("Maintenance readiness unavailable");
      summary([["Maintenance activation","Not available"],["Active work","Not verified"],["Requirements",data.requirements.length]]);
      for(const r of data.requirements)card(r.label,human(r.state),r.detail);
      card("Scheduled operational monitoring",flag(data.monitoring?.automatedChecks),"Existing independent monitoring policy; pausing monitoring does not activate maintenance.");
      $("pg-coverage").textContent="Prerequisite checklist only. No active attempts, grades, Studio work or financial transactions are queried or interrupted. No maintenance gate, schedule, notice or access policy is created.";
     }
    }else if(["deployments","release","environment-versions","app-distribution","version-compatibility","deployment-verification"].includes(view)){
     if(data.coverage!=="successful_main_workflow_sample"||data.installedVersionVerified!==false||data.releaseCertified!==false||!["observed","unavailable"].includes(data.state))throw Error("Workflow evidence unavailable");
     const addRun=row=>{
      if(!row||!["frontend","backend"].includes(row.kind)||!/^[a-f0-9]{40}$/.test(row.sha)||!Number.isSafeInteger(row.runId)||row.runId<1)return;
      const card=el("article","","pg-row"),link=el("a",human(row.kind)+" · "+row.sha.slice(0,12));
      link.href="https://github.com/Adminerva-Org/Adminerva/actions/runs/"+row.runId;link.target="_blank";link.rel="noopener noreferrer";
      card.append(link,el("p","Successful workflow · "+format(row.completedAt)));host.append(card);
     };
     summary([["Source",human(data.state)],["Observed",format(data.observedAt)],["Workflow SHA comparison",human(data.relationship)]]);
     if(view==="deployments"){if(!Array.isArray(data.runs))throw Error("Workflow sample unavailable");for(const row of data.runs)addRun(row);}
     else{addRun(data.latest?.frontend);addRun(data.latest?.backend);const link=el("a","Open published Updates & Releases");link.href="patch-notes.html";host.append(link);}
     const card=(title,value,detail)=>{const n=el("article","","pg-row");n.append(el("strong",title),el("p",String(value)),el("small",detail));host.append(n);return n;};
     const addLink=(label,href)=>{const link=el("a",label);link.href=href;host.append(link);};
     if(["environment-versions","app-distribution","version-compatibility"].includes(view)){
      const version=document.documentElement.dataset.adminervaRelease;
      if(view!=="app-distribution")card("Site release manifest",typeof version==="string"&&/^\d+\.\d+\.\d+$/.test(version)?"v"+version:"Not reported","Manifest observed by this browser; not a fingerprint of every loaded asset.");
      let releases=null;
      try{releases=await fetchNativeReleaseIndex();}catch{}
      if(turn!==epoch||uid!==owner||auth.currentUser?.uid!==uid)return;
      for(const [id,label] of [["android","Android"],["windows","Windows"],["macos","macOS"],["ios","iOS / iPadOS"],["tv","Adminerva TV"]]){
       const supported=["android","windows","macos"].includes(id),entry=supported&&releases?.[id];
       const n=card(label,!supported?"Outside official native index":!releases?"Index unavailable":entry?"Official listing · v"+entry.version:"No official entry",id==="android"?"Pilot distribution is separate from the official index; open Downloads for its current link.":id==="tv"?"Web/kiosk gateway release and device acceptance are separate.":id==="ios"?"Store/TestFlight availability is outside this index.": "Developer previews and installed client versions are not established by the index.");
       if(entry&&view==="app-distribution"){for(const asset of entry.assets){const a=el("a","Listed "+asset.arch+" asset");a.href=asset.url;a.rel="noopener noreferrer";n.append(a,el("small","SHA-256 listed: "+asset.sha256));}}
      }
      addLink("Open canonical Downloads and pilot distribution","downloads.html");
      if(view==="version-compatibility"){
       card("Web ↔ backend source evidence",human(data.relationship),"A matching workflow SHA is not a tested API compatibility contract.");
       for(const label of ["Native app ↔ backend authentication","Mobile / desktop academic workflows","TV gateway ↔ classroom feed"])card(label,"Not verified","Requires exact compatible release identities and authenticated acceptance. No compatibility decision or minimum version is enforced here.");
      }
     }
     if(view==="deployment-verification"){
      if(!Array.isArray(data.deploymentSteps)||data.deploymentSteps.length!==2)throw Error("Deployment step evidence unavailable");
      for(const check of data.deploymentSteps){
       const latest=data.latest?.[check.kind];
       if(!["frontend","backend"].includes(check.kind)||check.runtimeVerified!==false||check.runId!==(latest?.runId??null)||check.sha!==(latest?.sha??null)||!Array.isArray(check.steps))throw Error("Deployment step scope mismatch");
       const n=card(human(check.kind)+" deployment steps",human(check.state),"Latest successful workflow sample only; scope may be restricted.");
       for(const step of check.steps)n.append(el("small",step.name+" · "+human(step.state)));
      }
      card("Runtime and authenticated acceptance","Not verified","Deployment step success is not proof of currently installed revisions, all functions deployed, or operational school workflows.");
     }
     $("pg-coverage").textContent="At most 20 matching successful frontend/backend workflow runs from the 50 most recent successful main-branch runs. A successful workflow can skip deployment steps; matching SHAs do not establish a complete release. Recognized deployment step receipts, when requested, describe only the returned run and scope. Native index entries are publication metadata, not independently verified binary signatures or device acceptance. No compatibility, runtime, or release certification is inferred.";
    }else if(view==="jobs"){
     if(data.coverage!=="registered_job_receipts"||data.schedulerConfigurationVerified!==false||!Array.isArray(data.jobs))throw Error("Job coverage unavailable");
     summary([["Registered jobs",data.jobs.length],["Failed or stale",data.jobs.filter(row=>row.status==="failed"||row.stale===true||row.prolonged===true).length],["Not observed or unavailable",data.jobs.filter(row=>["not_observed","unavailable"].includes(row.status)).length]]);
     for(const row of data.jobs){
      const card=el("article","","pg-row");
      card.append(el("strong",row.name+" · "+human(row.status)),el("p","Expected interval: "+row.expectedIntervalMinutes+" min · Last start: "+format(row.startedAt)),el("small",(row.stale===true?"Stale receipt · ":"")+(row.prolonged===true?"Prolonged execution · ":"")+"Consecutive failures: "+(row.consecutiveFailures??"unknown")));
      const detail=el("details");detail.append(el("summary","Recent completed receipts"));
      for(const item of row.history||[])detail.append(el("p",format(item.finishedAt)+" · "+human(item.status)+" · "+(item.durationMs??"unknown")+" ms"));
      if(!row.history?.length)detail.append(el("p","No completed receipts recorded."));card.append(detail);host.append(card);
     }
     $("pg-coverage").textContent="Registered job receipts only (up to ten completed outcomes per job). Expected intervals are source-configured expectations, not provider scheduler verification. Returned does not certify downstream persistence. No job execution or retry.";
    }else{
     if(data.coverage!=="registered_service_probe_receipt"||data.liveTopologyVerified!==false||!Array.isArray(data.services))throw Error("Dependency coverage unavailable");
     summary([["Registered dependencies",data.services.length],["Probe receipt",human(data.sourceState)],["Recorded at",format(data.probeAt)]]);
     for(const row of data.services){const card=el("article","","pg-row");card.append(el("strong",row.label+" · "+human(row.state)),el("p",row.context),el("small",human(row.category)+(row.latencyMs==null?"":" · "+row.latencyMs+" ms")));host.append(card);}
     $("pg-coverage").textContent=(data.olderThanHour?"The last probe is more than an hour old. ":"")+"Static registered dependency context and the last recorded manual probe. Provider-wide status is not tenant-specific integration health. No live topology, credentials, device delivery or individual service configuration is verified.";
    }
    const link=el("a","Open Operations Center");link.href="platform-operations.html?view=details";host.append(link);
   }else if(caseReview){
    if(data.coverage!=="recent_incident_sample"||!Array.isArray(data.cases)||typeof data.truncated!=="boolean")throw Error("Incident coverage unavailable");
    summary([["Institution",schoolId],["Cases in sample",data.cases.length],["Unresolved in sample",data.cases.filter(row=>["open","acknowledged","investigating"].includes(row.status)).length]]);
    for(const row of data.cases){
     const card=el("article","","pg-row");card.append(el("strong",human(row.status)+" · "+human(row.severity)),el("p","Incident "+row.id),el("small",human(row.source)+" · "+format(row.updatedAt)+" · revision "+(row.revision??"unknown")));$("pg-rows").append(card);
    }
    if(!data.cases.length)$("pg-rows").append(el("p","No matching institution incidents in the returned sample.","opc-muted"));
    const link=el("a","Open canonical incident workspace");link.href="platform-operations.html?view=details#opc-incidents";$("pg-rows").append(link);
    $("pg-coverage").textContent="Examined "+data.scanned+" newest platform incidents"+(data.truncated?" (newest 50 only)":"")+". Excludes unscoped incidents and free-text case notes. This is not a complete recovery backlog; case history and transitions remain in Operations Center.";
   }else if(configHistory){
    if(data.coverage!=="monitoring_audit_sample"||!Array.isArray(data.records)||!Number.isSafeInteger(data.current?.revision))throw Error("Configuration history unavailable");
    summary([["Current revision",data.current.revision],["Monitoring revisions observed",data.records.length]]);
    for(const row of data.records){
     const card=el("article","","pg-row");card.append(el("strong","Revision "+(row.revision??"unknown")),el("small",format(row.at)));
     if(row.flags)for(const key of ["automatedChecks","automaticIncidents","dailyDigest"])card.append(el("p",human(key)+": "+flag(row.flags[key])));
     else card.append(el("p","Historical values could not be verified."));
     if(row.previewAvailable){const link=el("a","Compare with current revision");link.href="platform-governance.html?"+new URLSearchParams({view:"rollback",auditId:row.id,revision:String(data.current.revision)}).toString();card.append(link);}
     $("pg-rows").append(card);
    }
    if(!data.records.length)$("pg-rows").append(el("p","No monitoring changes found in the returned audit sample.","opc-muted"));
    $("pg-coverage").textContent="Examined "+data.scanned+" newest operational audit records"+(data.truncated?" (newest 100 only)":"")+". Only monitoring flag changes are included. This is not a complete configuration version history.";
   }else if(rollback){
    if(data.coverage!=="monitoring_rollback_preview"||data.auditId!==auditId||data.currentRevision!==expectedRevision||data.executable!==false||!Array.isArray(data.changes))throw Error("Rollback preview unavailable");
    summary([["Current revision",data.currentRevision],["Historical revision",data.historicalRevision],["Changed flags",data.changes.filter(row=>row.changed).length]]);
    for(const row of data.changes){const card=el("article","","pg-row");card.append(el("strong",human(row.key)),el("p",flag(row.current)+" → "+flag(row.proposed)+(row.changed?" (change)":" (unchanged)")));$("pg-rows").append(card);}
    $("pg-coverage").textContent=(data.enablesMonitoring?"Attention: the proposed values enable one or more monitoring features. ":"")+"Preview only, based on the recorded current revision. No operation is applied, and unrelated policy values are not proposed.";
   }else if(recoveryReview){
    if(data.coverage!=="bounded_recovery_metadata_review"||data.mode!==view||data.repairExecutable!==false||!Array.isArray(data.rows))throw Error("Recovery review coverage unavailable");
    const issues=data.rows.filter(row=>row.state==="attention").length;
    summary([["Institution",schoolId],["Checks needing review",issues],["Not measured or verified",data.rows.filter(row=>["not_recorded","not_measured","not_verified"].includes(row.state)).length]]);
    for(const row of data.rows){const card=el("article","","pg-row");card.append(el("strong",row.label+" · "+human(row.state)),el("p",row.detail));$("pg-rows").append(card);}
    if(view==="migration-status"){const link=el("a","Open selected institution migration controls");link.href="owner-schools.html?view=migration&schoolId="+encodeURIComponent(schoolId);$("pg-rows").append(link);}
    $("pg-coverage").textContent="Limited metadata review only. A reviewed check is not a certification of data integrity, backup availability, or recoverability. No repair, restore, file download or grade change.";
   }else if(directoryReview){
    if(data.coverage!=="canonical_directory_findings_sample"||data.mode!==view||data.repairExecutable!==false||!Array.isArray(data.findings)||typeof data.truncated!=="boolean")throw Error("Directory review coverage unavailable");
    summary([["Institution",schoolId],["Directory findings sampled",data.sampledIssues],["Total directory findings",data.totalDirectoryIssues??"Unavailable"]]);
    for(const finding of data.findings){
     const card=el("article","","pg-row");
     card.append(el("strong",finding.label),el("p",(data.truncated?"At least ":"")+finding.observedCount+" observed finding(s)"),el("small",finding.guidance));
     $("pg-rows").append(card);
    }
    if(!data.findings.length)$("pg-rows").append(el("p","No matching categorized findings in the returned sample.","opc-muted"));
    $("pg-coverage").textContent=(data.truncated?"Partial category counts: the directory service returned only its first 150 findings. Missing categories are not confirmed clear. ":"Counts cover the returned directory findings only. ")+data.unclassified+" sampled findings are outside these categories. Identity review covers linked-account and role conflicts, not all duplicate people. Review with authorized school staff in People & Access or Enrollment & Registration. No data changes, proposed write payloads or repair execution.";
   }else if(controls||pause){
    if(data.coverage!=="operations_monitoring_policy_only"||!Number.isSafeInteger(data.revision)||data.revision<0||["automatedChecks","automaticIncidents","dailyDigest"].some(k=>typeof data[k]!=="boolean"))throw Error("Policy could not be verified");
    reviewedPolicy=data;summary([["Policy revision",data.revision]]);
    for(const [label,key] of [["Scheduled checks","automatedChecks"],["Automatic incidents","automaticIncidents"],["Daily digest","dailyDigest"]]){const card=el("article","","pg-row");card.append(el("strong",label),el("p",flag(data[key])));$("pg-rows").append(card);}
    $("pg-coverage").textContent="Existing operational monitoring controls only. Configuration does not prove a scheduled job is running. A pause does not stop work already executing or unrelated services. Resume via the existing Operations Center monitoring policy.";
   }else if(rollout){
    if(data.coverage!=="registry_configuration_only")throw Error("Registry coverage unavailable");
    summary([["Institution",schoolId]]);
    for(const [label,value] of [["Lifecycle",human(data.state)],["Production authorization",flag(data.productionAuthorized)],["Provisioning",human(data.provisioningMode)],["Compatibility",human(data.compatibilityMode)],["Registry AI flag",flag(data.aiEnabled)],["Registry storage flag",flag(data.storageEnabled)]]){const card=el("article","","pg-row");card.append(el("strong",label),el("p",value));$("pg-rows").append(card);}
    $("pg-coverage").textContent="Registry records only; not a feature entitlement, actual policy activation, runtime availability or release verification. No settings are changed.";
   }else{
    if(data.coverage!=="bounded_setup_relationship_review"||!Array.isArray(data.steps))throw Error("Review unavailable");
    summary([["Institution",schoolId],["Completed setup checks",data.progress.completedRequired+" / "+data.progress.totalRequired]]);
    for(const step of data.steps){const card=el("article","","pg-row");card.append(el("strong",step.label+" · "+human(step.status)),el("p",step.detail));$("pg-rows").append(card);}
    $("pg-coverage").textContent="Bounded school setup checks, not a full integrity certification. Missing configuration and relationship issues may both need attention. No student identifiers, grades, private configuration or repair operations are returned.";
   }
   loaded=true;status("Authorized review loaded.");return;
  }
  if(inspect){
   if(data.uid!==targetUid||permission&&data.schoolId!==schoolId)throw Error("Inspection scope mismatch");
   const fields=permission?[["Account identity",human(data.identity)],["Institution",data.schoolId],["Institution state",human(data.schoolState)],["Membership",human(data.schoolMembership)],["Recognized roles",Array.isArray(data.roles)?data.roles.join(", ")||"None":"Unavailable"],["Explicit platform grant",human(data.explicitPlatformGrant)],["Ordinary active-school access",data.ordinarySchoolAccess===true?"Meets basic conditions":"Not established"]]:[["Account identity",human(data.identity)],["Last recorded sign-in",format(data.lastSignInAt)],["Token validity after",format(data.tokensValidAfter)],["Active sessions","Not measured"]];
   summary([["Account UID",data.uid]]);const card=el("article","","pg-row");for(const [label,value] of fields)card.append(el("p",label+": "+value));$("pg-rows").append(card);
   $("pg-coverage").textContent=permission?"Exact membership and explicit grant snapshot only. Draft onboarding, legacy owner authority, assist mode and resource-specific permissions are not evaluated.":"Authentication metadata only. No device enumeration, token disclosure, forced logout or presence inference.";
   if(accountRecovery){const a=el("a","Open Platform Users for verified account recovery");a.href="system-users.html";$("pg-rows").append(a);const b=el("a","Open School Assistance for membership or student identity recovery");b.href="owner-schools.html?view=assistance";$("pg-rows").append(b);$("pg-coverage").textContent="Exact login identity review only. Re-select and verify the account in Platform Users before generating a reset link or restoring a disabled login. School membership and student person recovery remain separate. No credential or access change is performed here.";}
   loaded=true;status("Authorized review loaded.");return;
  }
  if(audit){rows=Array.isArray(data.rows)?data.rows:[];const sources=Array.isArray(data.sources)?data.sources:[];summary([[security?"Matching security events":"Loaded records",rows.length],["Available sources",sources.filter(s=>s.state==="available").length+" / 2"],["Capped sources",sources.filter(s=>s.capped).length]]);
   $("pg-coverage").textContent=sources.map(s=>s.source+": "+(s.state!=="available"?"unavailable":s.capped?"newest 100 only":"loaded")).join(" · ")+". Records without indexed creation timestamps may be absent. This is not a complete historical audit.";if(security){$("pg-coverage").textContent+=" Scanned "+data.scannedRows+" administrative records. Authentication failures and active sessions are not covered.";options([...new Set(rows.map(r=>r.category))]);}else options(sources.map(s=>s.source));}
  else{rows=Array.isArray(data.grants)?data.grants:[];summary([["Explicit grants loaded",rows.length],["Active grants",rows.filter(r=>r.status==="active"&&r.role==="platform_admin").length],["Active grants needing identity review",data.identityState==="available"?rows.filter(r=>r.status==="active"&&r.identity!=="enabled_verified").length:"Unavailable"]]);$("pg-coverage").textContent=(data.capped?"First 100 grants only. ":"Loaded explicit grants. ")+"Identity lookup: "+human(data.identityState)+". Legacy owner authority is not enumerated here. Use Platform Users for individual authorized changes.";options([...new Set(rows.map(r=>r.status))]);}
  loaded=true;render();status("Authorized review loaded.");
 }catch(e){if(turn===epoch){clear();status(e?.code==="functions/permission-denied"?"Verified Platform Administrator access required.":e?.code==="functions/failed-precondition"?"Review changed or could not be verified. Reload the source before retrying.":"Review unavailable. Retry after checking backend deployment.");}}
 finally{if(turn===epoch){busy=false;buttons();}}
}
$("pg-form").onsubmit=e=>{e.preventDefault();void load();};for(const id of ["pg-search","pg-filter"])$(id).addEventListener(id==="pg-search"?"input":"change",()=>{page=0;render();});$("pg-prev").onclick=()=>{page--;render();};$("pg-next").onclick=()=>{page++;render();};
for(const id of ["pg-target","pg-school","pg-comparison-school","pg-audit-id","pg-revision"])$(id).addEventListener("input",()=>{if((inspect||schoolReview||rollback)&&!busy&&loaded){clear();buttons();status("Account or school changed. Load a fresh review.");}});
$("pg-confirm-pause").addEventListener("change",buttons);
$("pg-pause").addEventListener("click",async()=>{
 if(!pause||busy||!owner||!reviewedPolicy||!$("pg-confirm-pause").checked)return;
 const reason=$("pg-reason").value.trim();if(reason.length<12||reason.length>300){status("Enter an explicit emergency pause reason.");return;}
 const turn=epoch,uid=owner,revision=reviewedPolicy.revision;busy=true;buttons();status("Pausing scheduled operational monitoring…");
 try{
  const {data}=await api({action:"governance_pause_monitoring",reason,revision,confirmPause:true});
  if(turn!==epoch||uid!==owner||auth.currentUser?.uid!==uid)return;
  if(data?.policy?.revision!==revision+1||data.policy.automatedChecks!==false||data.policy.automaticIncidents!==false||data.policy.dailyDigest!==false)throw Error("Pause receipt could not be verified");
  clear();status("Monitoring policy paused. Load records again to verify current configuration.");
 }catch(e){if(turn===epoch){clear();status("Pause not confirmed. Reload the current policy before retrying.");}}
 finally{if(turn===epoch){busy=false;buttons();}}
});
onAuthStateChanged(auth,user=>{epoch++;owner=user?.emailVerified?user.uid:"";busy=false;clear();$("pg-reason").value="";$("pg-target").value="";$("pg-school").value="";$("pg-comparison-school").value="";$("pg-audit-id").value=rollback?new URLSearchParams(location.search).get("auditId")||"":"";$("pg-revision").value=rollback?new URLSearchParams(location.search).get("revision")||"":"";$("pg-tools").hidden=!owner;buttons();status(owner?"Select Load records to request an audited platform review.":"Sign in with a verified Platform Administrator account.");});
