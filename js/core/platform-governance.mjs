import {weeklyResourceComparison,budgetConsumption} from "./platform-operations-visuals.mjs?v=20261225-resource-review2";
import {platformWorkspaceAdmitted,retentionReceipt} from "./platform-operations-attention.mjs?v=20261226-retention2";
import {setApplicationState,beginContentLoading} from "./application-state.mjs?v=20261227-ux1";
import {governanceRoute,governanceContext,maintenanceDecision,validMaintenanceReason,governanceToolMatches} from "./platform-governance-context.mjs?v=20261227-catalog1";
import {app,auth} from "./firebase-core.js?v=1.3.0";
import {onAuthStateChanged} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-auth.js";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
const $=id=>document.getElementById(id),api=httpsCallable(getFunctions(app,"asia-southeast1"),"platformOperations");
const views={audit:["Platform Audit Log","Bounded administrative audit metadata; reasons, notes and private payloads are excluded.","governance_audit"],security:["Security Events","Administrative access and account changes only; not a complete sign-in or threat log.","governance_security"],access:["Privileged Access Review","Explicit platform administrator grants and verified identity status; not all effective authority or legacy owner access.","governance_access"],permission:["Permission Inspector","Inspect one exact account and institution. Recorded membership and explicit grants only; not a resource-level access decision.","governance_permission"],session:["Session Review","Recorded authentication timestamps only. Last sign-in and token-valid-after are not live sessions.","governance_session"],recovery:["Account Recovery Review","Review one exact identity before using existing authorized Platform Users recovery controls.","governance_recovery"],backup:["Backup Evidence","Review one school’s existing continuity export receipt. This is not a backup artifact verification or restore test.","governance_backup"],disaster:["Disaster Recovery Readiness","Review historical continuity evidence and unresolved recovery dependencies for one registered institution.","governance_disaster"],history:["Configuration History","Review bounded changes to the existing scheduled monitoring flags, not all infrastructure configuration.","governance_config_history"],rollback:["Rollback Preview","Compare an earlier recorded monitoring revision with the reviewed current revision. No changes are applied.","governance_config_history"],integrations:["Integration Health & Configuration","Review adapter configuration and historical service observations without querying provider credentials.","governance_integrations"],dependencies:["Infrastructure Dependencies","Review registered dependency context and recorded probe evidence; not a discovered live service topology.","governance_dependencies"],capacity:["Resource Allocation & Capacity","Review fixed project-wide resource observations. Capacity limits and school allocation are not verified.","governance_capacity"],budget:["Budget & Usage Limits","Review reported completed UTC days, configured budget and known application limits. No billing or quota changes.","governance_budget"],institution:["Institutional Usage Report","Review registered display media and file-policy metadata for one exact institution, not total storage or cost.","governance_institution_usage"],quotas:["Institutional Quotas & Warnings","Review existing application limits and advisory warnings from one school’s registered media and file policy.","governance_institution_quotas"],trends:["Resource Trends & Demand","Compare two complete seven-day windows of existing project-level metrics. Not a capacity forecast.","governance_trends"],deployments:["Deployment History & Maintenance Readiness","Review recorded workflow observations, release impact, prior rollback candidates and maintenance prerequisites. Maintenance planning is separate from execution; no service interruption or rollback is performed.","governance_deployment_readiness"],scorecard:["Institutional Readiness Scorecard","Canonical setup checks for an exact active, non-demo school. Not a production certification.","governance_school_readiness"],health:["School Health Overview","Recorded setup evidence and explicitly school-tagged incidents. Not live uptime.","governance_school_health"],modules:["Module Configuration Review","Review registered AI and storage flags, attachment policy and display media registry. Other modules are not evaluated.","governance_school_modules"],comparison:["Institutional Comparison","Compare the same setup indicators for two eligible institutions; no ranking or academic outcome comparison.","governance_school_comparison"],integrity:["Institutional Data Integrity","Aggregate findings from the canonical directory and placement reconciliation. No individual records are displayed.","governance_data_integrity"],identity:["Identity & Membership Reconciliation","Review aggregate identity, membership and invitation findings for one school; no account changes.","governance_data_identity"],privacy:["Privacy & Data Governance","Review recorded institutional authority, privacy decisions and permission attestations without reading policy text or credentials.","governance_data_privacy"],retention:["Retention Policy Oversight","Review institutional policy metadata, attachment retention and the global cleanup scheduler receipt. Not deletion verification.","governance_data_retention"],compliance:["Institutional Compliance Readiness","Review recorded policy prerequisites and outstanding verification. No legal certification.","governance_compliance"],jobs:["Scheduled Job Execution History","Review recorded execution receipts and bounded history for registered jobs. No job is triggered.","governance_jobs"],rollout:["Feature Controls & Rollout Governance","Review existing monitoring controls and one institution’s recorded rollout flags. No changes applied.","governance_rollout"],support:["Administrative Support & Escalation","Prioritize recorded platform incidents, without reading private school support reports.","governance_support"]};
let view=null,mode=null,exact,schoolReview,configReview,resourceReview,institutionReview,readinessReview,oversightReview,dataReview,operationsReview,structured,needsSchool;
function selectView(requested){
 view=Object.hasOwn(views,requested)?requested:null;mode=view?views[view]:null;
 exact=["permission","session","recovery"].includes(view),schoolReview=["backup","disaster"].includes(view),configReview=["history","rollback"].includes(view),resourceReview=["integrations","dependencies","capacity","budget"].includes(view),institutionReview=["institution","quotas"].includes(view),readinessReview=["trends","deployments"].includes(view),oversightReview=["scorecard","health","modules","comparison"].includes(view),dataReview=["integrity","identity","privacy","retention"].includes(view),operationsReview=["compliance","jobs","rollout","support"].includes(view),structured=exact||schoolReview||configReview||resourceReview||institutionReview||readinessReview||oversightReview||dataReview||operationsReview,needsSchool=view==="permission"||schoolReview||institutionReview||oversightReview||dataReview||["compliance","rollout"].includes(view);
}
selectView(new URLSearchParams(location.search).get("view")||"audit");
let epoch=0,owner="",busy=false,rows=[],page=0;
const el=(tag,value="")=>{const n=document.createElement(tag);n.textContent=String(value);return n;};
const human=v=>String(v??"unknown").replaceAll("_"," ");
const time=v=>Number.isFinite(v)&&v>0?new Date(v).toLocaleString("en-PH",{timeZone:"Asia/Manila"})+" PHT":"Not recorded";
const status=(v,state="attention")=>setApplicationState($("pg-status"),state,v);
const reviewDenied=e=>/^(?:functions\/)?(?:permission-denied|unauthenticated)$/.test(String(e?.code||""));
const admitted=()=>Boolean(mode&&owner&&auth.currentUser?.uid===owner&&platformWorkspaceAdmitted($("adminerva-nav").dataset,owner));
function sync(){ $("pg-load").disabled=busy||!admitted();for(const id of ["pg-target","pg-school","pg-comparison"])$(id).disabled=busy||!admitted(); }
let endReviewLoading=null;
function stopReviewLoading(){if(endReviewLoading){endReviewLoading();endReviewLoading=null;}$("pg-loading").hidden=true;}
function clear(){dismissMaintenanceDecision();stopReviewLoading();rows=[];page=0;$("pg-results").hidden=true;$("pg-rows").replaceChildren();$("pg-filter").value="";$("pg-coverage").textContent="";$("pg-page").textContent="";$("pg-exact").replaceChildren();$("pg-preview").replaceChildren();}
function render(){
 if(structured)return;
 const q=$("pg-filter").value.trim().toLowerCase(),filtered=rows.filter(r=>Object.values(r).some(v=>String(v??"").toLowerCase().includes(q))),pages=Math.max(1,Math.ceil(filtered.length/25));
 page=Math.min(page,pages-1);const host=$("pg-rows");host.replaceChildren();
 for(const row of filtered.slice(page*25,(page+1)*25)){
  const n=el("article");n.className="pg-row";
  if(view==="access"){n.append(el("strong",row.uid||"Unrecognized grant ID"),el("p",human(row.role)+" · "+human(row.status)+" · identity: "+human(row.identity)),el("p","Revision: "+(row.revision??"unknown")+" · Demo reservation: "+human(row.demoState)));if(row.uid&&["enabled_verified","enabled_unverified","disabled"].includes(row.identity)&&row.demoState!=="reserved"){const link=el("a","Review exact account in Platform Users");link.href="system-users.html?workspace=platform-governance#account="+encodeURIComponent(row.uid);n.append(link);}}
  else n.append(el("strong",human(row.action)),el("p",time(row.at)+" · "+row.source+(row.category?" · "+human(row.category):"")),el("p","Actor: "+(row.actorUid||"not recorded")+" · Target: "+(row.targetUid||"not recorded")),el("p","School: "+(row.schoolId||"not recorded")+" · Resource: "+(row.resourceId||"not recorded")));
  host.append(n);
 }
 if(!filtered.length)host.append(el("p","No matching records in the returned sample."));
 $("pg-page").textContent=(page+1)+"/"+pages+" · "+filtered.length+" loaded matches";$("pg-prev").disabled=page===0;$("pg-next").disabled=page>=pages-1;
}
function renderExact(result,uid,school){
 if(!result||result.uid!==uid||result.mode!==view||(view==="permission"&&result.schoolId!==school))throw Error("Review scope mismatch");
 const host=$("pg-exact"),row=el("article");row.className="pg-row";
 const field=(label,value)=>{const p=el("p");p.append(el("strong",label+": "),document.createTextNode(String(value??"unknown")));row.append(p);};
 const verdict=v=>v===true?"yes":v===false?"no":"unknown";
 field("Account UID",result.uid);field("Identity",human(result.identity));field("Reviewed",time(result.observedAt));
 if(view==="permission"){
  field("Institution",result.schoolId);field("Institution state",human(result.schoolState));field("Membership",human(result.membershipState));field("Recorded active roles",result.roles?.join(", ")||"None confirmed");field("Explicit platform grant",human(result.explicitPlatformGrant));field("Demo isolation",human(result.demoState));field("Ordinary active/pilot membership eligibility",verdict(result.membershipEligible));field("Draft school administrator eligibility",verdict(result.draftAdminEligible));
  row.append(el("p","Eligibility is not effective access. Legacy owner authority, resource permissions, individual callable gates and current tokens are not evaluated."));
 }else{
  field("Last recorded sign-in",time(result.lastSignInAt));field("Tokens valid after",time(result.tokensValidAfter));field("Active sessions","Not measured");
  if(view==="recovery"){field("Recovery review",human(result.recoveryState));field("Password configured","Not verified");row.append(el("p","No reset, account creation, restoration or other mutation has occurred."));}
 }
 if(["enabled_verified","enabled_unverified","disabled"].includes(result.identity)){
  const link=el("a","Open exact account in Platform Users");link.href="system-users.html?workspace=platform-governance#account="+encodeURIComponent(uid);row.append(link);
 }
 host.append(row);$("pg-coverage").textContent="Exact recorded evidence; no access or session changes performed.";
}
function renderContinuity(result,school){
 if(!result||result.schoolId!==school||result.mode!==view||result.coverage!=="school_continuity_metadata_only"||result.backupVerified!==false||result.restoreVerified!==false||!Array.isArray(result.rows))throw Error("Continuity scope unavailable");
 const host=$("pg-exact");
 const summary=el("article");summary.className="pg-row";
 summary.append(el("strong","Institution: "+school),el("p","Receipt revision: "+(result.receiptRevision??"not verified")+" · prepared: "+time(result.preparedAt)),el("p","Category metadata: "+(result.categoryCoverage??"unknown")+" / "+result.expectedCategories+" · reviewed "+time(result.observedAt)));
 host.append(summary);
 for(const item of result.rows){const row=el("article");row.className="pg-row";row.append(el("strong",item.label+" · "+human(item.state)),el("p",item.detail));host.append(row);}
 $("pg-coverage").textContent="Metadata review only. Backup availability and restoration remain unverified. No recovery action executed.";
}
const flagText=v=>v===true?"Enabled":v===false?"Disabled":"Unknown";
const flagNames={automatedChecks:"Scheduled checks",automaticIncidents:"Automatic incidents",dailyDigest:"Daily digest"};
function renderConfiguration(result){
 if(result?.coverage!=="monitoring_flag_audit_sample"||!Array.isArray(result.records)||!result.current)throw Error("Configuration review unavailable");
 const host=$("pg-exact"),current=result.current.snapshot,summary=el("article");summary.className="pg-row";
 summary.append(el("strong","Current monitoring configuration · "+human(result.current.state)));
 if(current){summary.append(el("p","Revision "+current.revision));for(const [key,label] of Object.entries(flagNames))summary.append(el("p",label+": "+flagText(current[key])));}
 host.append(summary);
 const records=view==="rollback"?result.records.filter(row=>row.previewAvailable):result.records;
 for(const item of records){
  const row=el("article");row.className="pg-row";row.append(el("strong","Revision "+(item.revision??"unknown")),el("p",time(item.at)));
  if(item.flags)for(const [key,label] of Object.entries(flagNames))row.append(el("p",label+": "+flagText(item.flags[key])));
  else row.append(el("p","Historical flags unverified."));
  if(item.previewAvailable&&current){const button=el("button","Preview rollback to revision "+item.revision);button.type="button";button.addEventListener("click",()=>void previewRollback(item,current.revision));row.append(button);}
  host.append(row);
 }
 if(!records.length)host.append(el("p",view==="rollback"?"No eligible earlier revision in the returned sample.":"No monitoring policy changes in the returned sample."));
 $("pg-coverage").textContent=result.scanned+" administrative audit records scanned"+(result.truncated?" (newest 100 only)":"")+" · monitoring flags only · reviewed "+time(result.observedAt)+".";
}
async function previewRollback(item,revision){
 if(!admitted()||busy)return;
 const turn=epoch,uid=owner;busy=true;sync();const host=$("pg-preview");host.replaceChildren(el("p","Loading revision-checked preview…"));status("Checking current configuration…","loading");
 try{
  const result=(await api({action:"governance_rollback_preview",reason:"Routine platform operations review",auditId:item.id,expectedRevision:revision})).data;
  if(turn!==epoch||uid!==owner||!admitted())return;
  if(result?.coverage!=="monitoring_flag_rollback_preview"||result.auditId!==item.id||result.currentRevision!==revision||result.historicalRevision!==item.revision||result.executable!==false||!Array.isArray(result.changes))throw Error("Preview unavailable");
  const panel=el("article");panel.className="pg-row";panel.append(el("strong","Read-only rollback preview: revision "+result.currentRevision+" → "+result.historicalRevision));
  for(const change of result.changes)panel.append(el("p",(flagNames[change.key]||change.key)+": "+flagText(change.current)+" → "+flagText(change.proposed)+(change.changed?" · change":" · unchanged")));
  if(result.enablesMonitoring)panel.append(el("p","Warning: the historical settings would enable one or more automated monitoring functions."));
  panel.append(el("p","No settings applied. Use the existing revisioned Operations Center policy controls only after independent review."));
  host.replaceChildren(panel);status("Preview loaded; no changes applied.","ready");host.scrollIntoView({block:"nearest"});
 }catch(e){if(turn===epoch&&uid===owner){if(reviewDenied(e)||!admitted()){clear();for(const id of ["pg-target","pg-school","pg-comparison"])$(id).value="";status("Verified Platform Administrator access required. Review cleared.","error");}else{host.replaceChildren(el("p","Preview unavailable. Reload history and review the current revision."));status("Rollback preview not confirmed.");}}}
 finally{if(turn===epoch){busy=false;sync();}}
}
function renderResources(result){
 const host=$("pg-exact"),row=(title,details)=>{const n=el("article");n.className="pg-row";n.append(el("strong",title),...details.map(x=>el("p",x)));host.append(n);return n;};
 const number=v=>Number.isFinite(v)?new Intl.NumberFormat("en-PH",{maximumFractionDigits:2}).format(v):"Not observed";
 const link=(title,href)=>{const a=el("a",title);a.href=href;return a;};
 if(view==="integrations"||view==="dependencies"){
  if(result?.coverage!=="registered_integration_evidence"||!Array.isArray(result.services)||!result.configuration)throw Error("Integration evidence unavailable");
  row("Recorded service checks",[human(result.sourceState)+" · "+human(result.freshness)+" · "+time(result.probeAt),"Historical observations only. Public status is not service-specific connectivity."]).append(link("Open existing Operations Center checks","platform-operations.html?view=details#opc-health"));
  if(view==="integrations"){
   const guide=row("Provider setup prerequisites",["Configuration is opt-in. Do not paste credentials or grant broad roles. Confirm the runtime identity and project, then use the existing data-access checks.","Cloud Monitoring: ADMINERVA_CLOUD_METRICS_ENABLED=true; runtime requires monitoring.timeSeries.list on the configured project.","Billing: ADMINERVA_BILLING_METRICS_ENABLED=true; ADMINERVA_BILLING_VIEW and ADMINERVA_BILLING_LOCATION must identify the approved daily view and its dataset location. Runtime needs query-job permission and access to that view, not unrestricted billing export access.","The billing reader caps bytes billed and filters the configured project. No configuration values, tokens or credentials are displayed. Online presence remains not implemented."]);
   guide.append(link("Open authenticated readiness checklist","platform-operations.html#opc-acceptance-guide"));
  }
  if(view==="integrations")for(const [key,label,target] of [["infrastructure","Cloud Monitoring","platform-operations.html?view=details#opc-cloud-metrics"],["billing","Billing view","platform-operations.html?view=details#opc-billing-metrics"],["presence","Live presence",null]]){const card=row(label,[human(result.configuration[key]),"Configuration alone does not verify access or availability."]);if(target)card.append(link("Review existing access evidence",target));}
  for(const service of result.services)row(service.label+" · "+human(service.state),[service.context,human(service.category)+(service.latencyMs===null?"":" · "+number(service.latencyMs)+" ms recorded")]);
  $("pg-coverage").textContent="Fixed service catalog; live topology, credentials and provider access are not verified.";
 }else if(view==="capacity"){
  if(result?.coverage!=="project_capacity_observations"||!Array.isArray(result.metrics))throw Error("Capacity evidence unavailable");
  row("Project resource observations",[human(result.sourceState)+" · window ended "+time(result.windowEndAt),"Fixed 24-hour window. No per-school allocation or provider quota inferred."]).append(link("Open existing resource charts","platform-operations.html?view=details#opc-cloud-metrics"));
  for(const metric of result.metrics){
   const statistic=metric.statistic==="peak_p95"?"Peak reported P95":metric.statistic==="latest_mean"?"Latest reported aligned mean":"Sum of reported intervals";
   row(metric.label+" · "+human(metric.state),[statistic+": "+number(metric.value)+(metric.value===null?"":" "+metric.unit),(metric.observedIntervals??"Unknown")+" / "+metric.expectedIntervals+" intervals reported"]);
  }
  $("pg-coverage").textContent="Project aggregate observations, not capacity limits, resource assignments or institution usage.";
 }else{
  if(result?.coverage!=="project_month_to_date_reported_cost"||!Array.isArray(result.totals)||!result.applicationLimits)throw Error("Budget evidence unavailable");
  row("Month-to-date reported usage cost",[human(result.state)+" · "+result.monthStart+" to "+result.endExclusive+" (exclusive, UTC)",result.expectedDays+" completed days · configured budget: "+(result.budgetPHP===null?"Not recorded":"PHP "+number(result.budgetPHP)),human(result.comparison)+(result.reportedBudgetPercent===null?"":" · "+number(result.reportedBudgetPercent)+"% of budget")]).append(link("Open existing billing charts","platform-operations.html?view=details#opc-billing-metrics"));
  const comparison=budgetConsumption(result),budgetCard=row("Configured budget comparison",[]);
  if(comparison.state==="not_comparable")budgetCard.append(el("p","Not comparable. Complete reported PHP coverage and a valid configured budget are required."));
  else{
   budgetCard.append(el("p",number(comparison.percent)+"% of configured budget · "+(comparison.state==="net_credit"?"Net credit reported":comparison.state==="at_or_above"?"At or above budget reference":"Below budget reference")));
   if(comparison.state!=="net_credit"){const track=el("div");track.className="pg-weekly-track";track.setAttribute("aria-hidden","true");const bar=el("span");bar.style.width=comparison.width+"%";track.append(bar);budgetCard.append(track);}
   budgetCard.append(el("p",(comparison.difference<0?"Amount above reference: PHP ":"Difference to reference: PHP ")+number(Math.abs(comparison.difference))+". Not remaining funds, forecast or a spending limit."));
  }
  for(const total of result.totals)row(total.currency+" "+number(total.net)+" net reported",["Gross "+number(total.gross)+" · signed credits "+number(total.credits),total.days+" / "+result.expectedDays+" days reported"]);
  const limits=result.applicationLimits;row("Known application limits",["Diagnostic events per account per day: "+limits.diagnosticDailyLimit,"Configured attachment-size options: "+limits.attachmentSizeOptionsBytes.map(x=>number(x/1048576)+" MiB").join(", "),"Attachment retention options (days): "+limits.attachmentRetentionOptionsDays.join(", ")]);
  $("pg-coverage").textContent="A budget comparison requires all completed days in PHP; not a final invoice, enforced spending cap, provider quota or tenant entitlement.";
 }
}
function renderInstitution(result,school){
 if(result?.coverage!=="school_registered_media_and_file_policy"||result.schoolId!==school||!result.media||!result.filePolicy||!Array.isArray(result.warnings))throw Error("Institution scope unavailable");
 const host=$("pg-exact"),row=(title,details)=>{const n=el("article");n.className="pg-row";n.append(el("strong",title),...details.map(x=>el("p",String(x))));host.append(n);};
 const shown=v=>v??"Not verified",m=result.media,p=result.filePolicy;
 row("Institution "+school,[human(result.schoolState)+" · "+human(result.tenantPurpose),"Reviewed "+time(result.observedAt)]);
 row("Display media registry · "+human(m.state),["Registered assets: "+shown(m.registeredAssets)+" / "+m.assetLimit,"Recorded bytes: "+shown(m.registeredBytes),"Draft / reviewed / retired: "+shown(m.draftAssets)+" / "+shown(m.reviewedAssets)+" / "+shown(m.retiredAssets),"Per-asset limit: "+m.perAssetBytes+" bytes","Retired registrations still occupy registry capacity."]);
 row("Support attachment policy · "+human(p.state),["Storage registry agreement: "+human(p.registryAgreement),"Enabled: "+shown(p.enabled)+" · support attachments: "+shown(p.supportAttachmentsEnabled),"Per-file limit: "+shown(p.maxBytes)+" bytes","Retention: "+(p.retentionDays===0?"Until policy change":shown(p.retentionDays)+" days"),"Revision: "+shown(p.revision)]);
 row("Advisory warnings",result.warnings.length?result.warnings.map(w=>human(w.id)+": "+human(w.level)+(w.observed==null?"":" · "+w.observed+" / "+w.limit)):["No warnings from the returned metadata; this is not a complete quota check."]);
 $("pg-coverage").textContent="School-bound registered media and policy only. "+result.advisoryThresholdPercent+"% media-count advisory is not a new enforced threshold. No provider usage, school cost or quota change.";
}
// Maintenance planning is a distinct, explicitly loaded section of the existing review.
const maintenanceLabels={assessment:"Active assessments and exam sessions",studio:"Unsaved classroom and Studio work",grades:"Grade submissions and evidence",finance:"Financial transactions and receipts",scope:"Service/school scope, notices and access exceptions",recovery:"Recovery and resume"};
let pendingMaintenanceDecision=null;
function dismissMaintenanceDecision(){
 pendingMaintenanceDecision=null;
 const dialog=$("pg-decision-dialog");if(dialog.open)dialog.close();
 $("pg-decision-form").reset();$("pg-decision-feedback").textContent="";
 $("pg-decision-context").textContent="";
}
function requestMaintenanceDecision(action,fields,host,execute){
 if(!admitted()||busy||!host.isConnected||pendingMaintenanceDecision||$("pg-decision-dialog").open)return;
 const decision=maintenanceDecision(action,fields);if(!decision)return;
 pendingMaintenanceDecision={epoch,owner,host,decision,execute};
 $("pg-decision-form").reset();$("pg-decision-feedback").textContent="";
 $("pg-decision-title").textContent=decision.title;
 $("pg-decision-context").textContent=decision.context;
 $("pg-decision-submit").textContent=decision.button;
 $("pg-decision-reason-wrap").hidden=!decision.requiresReason;$("pg-decision-reason").required=decision.requiresReason;$("pg-decision-reason").disabled=!decision.requiresReason;
 try{$("pg-decision-dialog").showModal();$(decision.requiresReason?"pg-decision-reason":"pg-decision-cancel").focus();}
 catch{dismissMaintenanceDecision();status("Confirmation dialog unavailable. No request made.","error");}
}
$("pg-decision-cancel").addEventListener("click",dismissMaintenanceDecision);
$("pg-decision-dialog").addEventListener("cancel",event=>{event.preventDefault();dismissMaintenanceDecision();});
$("pg-decision-form").addEventListener("submit",event=>{
 event.preventDefault();
 const pending=pendingMaintenanceDecision,reason=$("pg-decision-reason").value.trim();
 if(!pending||pending.epoch!==epoch||pending.owner!==owner||!admitted()||busy||view!=="deployments"||!pending.host.isConnected){dismissMaintenanceDecision();return;}
 if(pending.decision.requiresReason&&!validMaintenanceReason(reason)){setApplicationState($("pg-decision-feedback"),"error","Enter a reason of 12–300 characters.");$("pg-decision-reason").focus();return;}
 dismissMaintenanceDecision();void pending.execute(pending.decision.requiresReason?reason:"Confirmed maintenance planning action");
});
function renderMaintenancePanel(host,plan=null){
 host.replaceChildren(el("h3","Maintenance window planning"),el("p","Planning only. No traffic interruption, access restriction, deployment or automated activation is available. Independent review is required; school activity remains unverified."));
 const info=el("p");info.setAttribute("role","status");host.append(info);
 const controls=el("div");controls.className="pg-controls";host.append(controls);
 const actionButton=(label,action)=>{const b=el("button",label);b.type="button";b.addEventListener("click",action);controls.append(b);return b;};
 function run(action,fields={}){
  if(action==="maintenance_plan"){void execute(action,fields,"Routine platform operations review");return;}
  requestMaintenanceDecision(action,fields,host,reason=>execute(action,fields,reason));
 }
 async function execute(action,fields,reason){
  if(!admitted()||busy||!host.isConnected||(fields.planAction==="cancel"&&!validMaintenanceReason(reason)))return;
  const turn=epoch,uid=owner;busy=true;sync();for(const c of host.querySelectorAll("button,input,select,textarea"))c.disabled=true;
  setApplicationState(info,action==="maintenance_plan"?"loading":"saving",action==="maintenance_plan"?"Loading current planning evidence…":"Recording planning decision…");
  try{
   const result=(await api({action,reason:reason.trim(),...fields,...(action==="change_maintenance_plan"?{confirm:true}:{})})).data;
   if(turn!==epoch||uid!==owner||!admitted()||!host.isConnected)return;
   if(result?.scope!=="platform_planning_only"||result.plan?.maintenanceExecutable!==false||result.plan?.activeWorkVerified!==false)throw Error("Plan response unavailable");
   renderMaintenancePanel(host,result.plan);
  }catch(e){
   if(turn===epoch&&uid===owner&&admitted()&&host.isConnected){
    renderMaintenancePanel(host);
    host.querySelector('[role="status"]').textContent=e?.code==="functions/permission-denied"?"Explicit independent Platform Administrator authority required. Reload to review.":e?.code==="functions/failed-precondition"?"Plan change blocked or not confirmed. Reload; check urgent incidents, coverage, window and revision.":"Plan unavailable or change not confirmed. Reload before retrying.";
   }
  }finally{if(turn===epoch){busy=false;sync();}}
 }
 actionButton("Reload maintenance plan",()=>void run("maintenance_plan"));
 if(!plan){info.textContent="Plan not loaded.";return;}
 if(!["not_recorded","draft","submitted","planning_approved","cancelled","unverified"].includes(plan.state)){info.textContent="Plan evidence unavailable.";return;}
 info.textContent=human(plan.state)+(plan.expired?" · window expired":"")+" · Revision "+(plan.revision??"unknown");
 if(!Number.isSafeInteger(plan.revision))return;
 if(plan.state!=="not_recorded"){
  host.append(el("p",human(plan.component)+" · "+time(plan.startAt)+" to "+time(plan.endAt)),el("p",plan.summary||""),el("p","Author: "+(plan.authorUid||"not recorded")+(plan.reviewerUid?" · Independent reviewer: "+plan.reviewerUid:"")));
  if(plan.checks)for(const [id,label] of Object.entries(maintenanceLabels))host.append(el("strong",label),el("p",plan.checks[id]||"Not recorded"));
  if(plan.state==="planning_approved")host.append(el("p","Recorded planning review at "+time(plan.reviewedAt)+" · "+plan.activeObserved+" active incidents checked; no urgent cases observed in the bounded active-state queries. This is historical evidence, not current clearance."));
  host.append(el("h4","Recorded institutional communications"),el("p","Reports entered by administrators only. Neither delivery nor institutional acknowledgement is independently verified."));
  for(const n of plan.notices||[])host.append(el("p",n.schoolId+" · "+human(n.state)+" · "+time(n.at)+" · "+n.reference));
  if(!plan.notices?.length)host.append(el("p","No communication evidence recorded."));
  if(plan.readiness){host.append(el("h4","Independent readiness observations"),el("p",time(plan.readiness.at)+" · live school activity not verified."));for(const [id,label] of Object.entries(maintenanceLabels)){const a=plan.readiness.areas[id];host.append(el("strong",label+" · "+human(a.state)),el("p",a.note));}}
  if(plan.closeout)host.append(el("h4","Post-window review"),el("p",human(plan.closeout.outcome)+" · "+human(plan.closeout.recovery)+" · "+time(plan.closeout.at)),el("p",plan.closeout.note),el("p","Follow-up: "+plan.closeout.followup),el("p","Recovery is not independently verified."));
 }
 const field=(label,tag,type)=>{const l=el("label",label),f=el(tag);if(type)f.type=type;l.append(f);host.append(l);return f;};
 const change=(planAction,fields={})=>run("change_maintenance_plan",{planAction,revision:plan.revision,...fields});
 const choices=(label,values)=>{const f=field(label,"select");for(const v of values){const o=el("option",human(v));o.value=v;f.append(o);}return f;};
 if(["submitted","planning_approved"].includes(plan.state)&&!plan.expired&&Date.now()<plan.startAt){
  host.append(el("h4","Record external communication evidence"));
  const school=field("Exact registered institution ID","input","text");school.maxLength=64;
  const notice=choices("Reported communication stage",["prepared","reported_sent","reported_acknowledged"]);
  const reference=field("Evidence reference or limitation (no private content)","textarea");reference.maxLength=500;reference.rows=2;
  actionButton("Record communication evidence",()=>void change("record_notice",{noticeSchoolId:school.value.trim(),noticeState:notice.value,reference:reference.value.trim()}));
  if(plan.state==="planning_approved"&&plan.authorUid!==owner){
   host.append(el("h4","Record independent pre-window observations"),el("p","No status confirms active work is safe to interrupt."));
   const areas={};for(const [id,label] of Object.entries(maintenanceLabels)){const state=choices(label,["not_verified","limitations","operator_reviewed"]),note=field("Observation or limitation","textarea");note.maxLength=500;note.rows=2;areas[id]={state,note};}
   actionButton("Record readiness observations",()=>void change("record_readiness",{areas:Object.fromEntries(Object.entries(areas).map(([k,v])=>[k,{state:v.state.value,note:v.note.value.trim()}]))}));
  }
 }
 if(plan.state==="planning_approved"&&plan.expired&&!plan.closeout){
  host.append(el("h4","Record post-window review"),el("p","The platform did not execute this plan. Record what was reported externally, including unknown or not performed."));
  const outcome=choices("Reported outcome",["unknown","not_performed","reported_performed"]),recovery=choices("Recovery observation",["not_verified","not_applicable","operator_check_reported"]),note=field("Observed result or limitation","textarea"),followup=field("Remaining follow-up","textarea");note.maxLength=500;followup.maxLength=500;
  actionButton("Record post-window review",()=>void change("record_closeout",{outcome:outcome.value,recovery:recovery.value,note:note.value.trim(),followup:followup.value.trim()}));
 }
 if(plan.state==="not_recorded"||plan.state==="cancelled"||plan.expired){
  const component=field("Planning component","select");for(const id of ["frontend","backend","platform_infrastructure"]){const o=el("option",human(id));o.value=id;component.append(o);}
  const start=field("Proposed start (UTC)","input","datetime-local"),end=field("Proposed end (UTC)","input","datetime-local"),summary=field("Maintenance purpose and proposed scope","textarea");summary.maxLength=500;summary.rows=3;
  actionButton("Record draft window",()=>{const startAt=Date.parse(start.value+"Z"),endAt=Date.parse(end.value+"Z");if(!Number.isSafeInteger(startAt)||!Number.isSafeInteger(endAt)||summary.value.trim().length<12){info.textContent="Enter valid UTC dates and a clear purpose.";return;}void change("draft",{component:component.value,startAt,endAt,summary:summary.value.trim()});});
 }else{
  if(plan.state==="draft"&&plan.authorUid===owner){
   host.append(el("p","Record the evidence checked, unresolved limitations and proposed safeguards for all six areas. Do not include student data or credentials."));
   const fields={};for(const [id,label] of Object.entries(maintenanceLabels)){fields[id]=field(label,"textarea");fields[id].rows=2;fields[id].maxLength=500;}
   actionButton("Submit for independent planning review",()=>{const checks=Object.fromEntries(Object.entries(fields).map(([k,f])=>[k,f.value.trim()]));if(Object.values(checks).some(v=>v.length<12)){info.textContent="Complete all six observations before submitting.";return;}void change("submit",{checks});});
  }
  if(plan.state==="submitted"&&plan.authorUid!==owner)actionButton("Approve plan only",()=>void change("approve"));
  if(plan.state==="submitted"&&plan.authorUid===owner)host.append(el("p","A different eligible Platform Administrator must review this plan."));
  actionButton("Cancel plan",()=>void change("cancel"));
 }
}
function appendWeeklyComparison(host,metric,number){
 const m=weeklyResourceComparison(metric);
 if(m.state!=="comparable"){host.append(el("p","Visual comparison unavailable: both complete seven-day observations are required."));return;}
 const plot=el("div");plot.className="pg-weekly-comparison";
 for(const [label,value,width] of [["Previous",m.previous,m.previousWidth],["Recent",m.recent,m.recentWidth]]){
  const line=el("div");line.className="pg-weekly-line";const caption=el("div");caption.className="pg-weekly-label";caption.append(el("span",label),el("strong",number(value)+" "+metric.unit));
  const track=el("div");track.className="pg-weekly-track";track.setAttribute("aria-hidden","true");const bar=el("span");bar.style.width=width+"%";track.append(bar);line.append(caption,track);plot.append(line);
 }
 plot.append(el("p",m.changePercent===null?"Percentage change undefined from a zero baseline.":"Change: "+number(m.changePercent)+"% · same metric only."));
 host.append(plot);
}
function renderReadiness(result){
 const host=$("pg-exact"),row=(title,details)=>{const n=el("article");n.className="pg-row";n.append(el("strong",title),...details.map(x=>el("p",String(x))));host.append(n);return n;};
 const number=v=>Number.isFinite(v)?new Intl.NumberFormat("en-PH",{maximumFractionDigits:2}).format(v):"Not observed";
 if(view==="trends"){
  if(result?.coverage!=="project_weekly_resource_trends"||!Array.isArray(result.metrics))throw Error("Trends unavailable");
  row("Project resource trends",[human(result.sourceState)+" · window ended "+time(result.windowEndAt),result.stale===true?"Stale observations; do not extrapolate.":"Two seven-day windows within existing 30-day evidence."]);
  for(const m of result.metrics){const stat=m.statistic==="sum"?"Seven-day sum":m.statistic==="peak_p95"?"Peak reported daily P95":"Latest reported daily mean";const card=row(m.label+" · "+human(m.state),[stat+" ("+m.unit+")","Previous: "+number(m.previous)+" · "+m.previousDays+"/7 days","Recent: "+number(m.recent)+" · "+m.recentDays+"/7 days",...(m.repeatWeekScenario===null||result.stale===true?[]:["Repeat-week scenario (not forecast): "+number(m.repeatWeekScenario)+" "+m.unit])]);appendWeeklyComparison(card,m,number);if(result.stale===true)card.append(el("p","Historical comparison only; evidence is stale."));}
  $("pg-coverage").textContent="Complete weekly intervals required for totals and comparison. No school allocation, quota or future demand is verified.";
 }else{
  if(result?.coverage!=="recorded_workflow_and_maintenance_prerequisites"||!Array.isArray(result.runs)||!Array.isArray(result.requirements))throw Error("Deployment evidence unavailable");
  row("Recorded workflow sample",[human(result.sourceState)+" · "+time(result.observedAt),result.stale===true?"Historical evidence is stale.":"Workflow success is not installed runtime verification."]);
  for(const run of result.runs){const n=row(human(run.kind)+" · "+human(run.evidence),[time(run.completedAt),"Source SHA "+run.sha,"Runtime not verified"]);const a=el("a","Open GitHub workflow run");a.href="https://github.com/Adminerva-Org/Adminerva/actions/runs/"+run.runId;a.target="_blank";a.rel="noopener noreferrer";n.append(a);}
  if(!result.runs.length)row("Deployment evidence",["No usable workflow runs in the recorded monitoring receipt."]);
  const comparison=result.sourceComparison;
  const source=row("Frontend / backend source comparison",[human(comparison?.state||"unverified"),"This compares recorded deployment-step source commits only. Different commits can be expected after frontend-only or backend-only changes. Same commits do not prove compatibility or installed runtime."]);
  if(comparison?.frontendSha&&comparison?.backendSha)source.append(el("p","Frontend: "+comparison.frontendSha),el("p","Backend: "+comparison.backendSha));
  const acceptance=el("a","Open authenticated Operations Center acceptance");acceptance.href="platform-operations.html#opc-acceptance-guide";source.append(acceptance);
  const recovery=result.releaseRecovery;
  row("Release impact and rollback evidence",["Coverage: "+human(recovery?.state),"Historical source candidates only; artifact availability, database compatibility and restore tests remain unverified."]);
  const workflowLink=(n,run,label)=>{if(!run||!Number.isSafeInteger(run.runId)||run.runId<1)return;const a=el("a",label);a.href="https://github.com/Adminerva-Org/Adminerva/actions/runs/"+run.runId;a.target="_blank";a.rel="noopener noreferrer";n.append(a);};
  if(Array.isArray(recovery?.components))for(const component of recovery.components){
   const current=component.latest,prior=component.prior,impact=component.impact;
   const n=row(human(component.kind)+" release recovery",["Latest: "+(current?current.sha+" · "+time(current.completedAt)+" · "+human(current.evidence):"Not observed"),"Prior distinct workflow: "+(prior?prior.sha+" · "+time(prior.completedAt):"Not observed"),"Prior evidence: "+human(component.priorState),"No rollback authorization or execution."]);
   workflowLink(n,current,"Latest workflow");workflowLink(n,prior,"Historical candidate workflow");
   const details=[human(impact?.state),"Comparison uses recorded diagnostic observations and approximate workflow completion time; not proof of causation."];
   if(Number.isSafeInteger(impact?.beforeSample)&&Number.isSafeInteger(impact?.afterSample))details.push(impact.beforeSample+" events before · "+impact.afterSample+" events after");
   if(Number.isFinite(impact?.beforeRate)&&Number.isFinite(impact?.afterRate))details.push((impact.beforeRate*100).toFixed(1)+"% → "+(impact.afterRate*100).toFixed(1)+"% recorded failure rate");
   row(human(component.kind)+" release impact",details);
  }
  row("Monitoring policy",[human(result.monitoring?.state),"Revision "+(result.monitoring?.snapshot?.revision??"not verified")]);
  for(const req of result.requirements)row(req.label+" · "+human(req.state),[req.detail]);
  const planning=el("article");planning.className="pg-row";planning.id="pg-maintenance-plan";host.append(planning);renderMaintenancePanel(planning);
  $("pg-coverage").textContent="Recorded scheduled monitoring evidence only. Active school work, installed runtime and maintenance authorization remain unverified. No maintenance or deployment executed.";
 }
}
function renderOversight(result,school,comparison){
 if(result?.schoolId!==school||result.mode!==({scorecard:"readiness",health:"health",modules:"modules",comparison:"comparison"})[view])throw Error("Institution review scope unavailable");
 const host=$("pg-exact"),row=(title,details)=>{const n=el("article");n.className="pg-row";n.append(el("strong",title),...details.map(x=>el("p",String(x))));host.append(n);return n;};
 const shown=v=>v==null?"Not verified":typeof v==="boolean"?(v?"Yes":"No"):v;
 const registry=r=>{if(!r?.schoolId)throw Error("Registry unavailable");row(r.schoolId,[human(r.state)+" · "+human(r.tenantPurpose),"Production authorization recorded: "+shown(r.productionAuthorized),"Provisioning: "+human(r.provisioningMode)+" · compatibility: "+human(r.compatibilityMode)]);};
 const setup=(s)=>{if(!s||!Array.isArray(s.steps))throw Error("Setup unavailable");const n=row("Setup evidence · "+human(s.state),[s.progress?s.progress.completedRequired+" of "+s.progress.totalRequired+" required checks complete":"No comparable scorecard available"]);if(s.progress){const bar=el("progress");bar.max=s.progress.totalRequired;bar.value=s.progress.completedRequired;bar.setAttribute("aria-label","Required setup checks complete");bar.style.width="100%";n.append(bar);}
  for(const item of s.steps)row(item.label+" · "+human(item.status),[item.detail]);};
 if(view==="modules"){
  if(result.coverage!=="institution_recorded_configuration")throw Error("Configuration unavailable");registry(result.registry);
  row("Registry configuration flags",["AI enabled: "+shown(result.registry.aiEnabled),"Storage enabled: "+shown(result.registry.storageEnabled),"Neither flag establishes provider access or runtime availability."]);
  const p=result.attachmentPolicy;row("Attachment policy · "+human(p?.state),["Storage registry agreement: "+human(p?.registryAgreement),"Support attachments: "+shown(p?.supportAttachmentsEnabled),"Per-file limit: "+shown(p?.maxBytes)+" bytes","Retention: "+(p?.retentionDays===0?"Until policy change":shown(p?.retentionDays)+" days")]);
  row("Display media registry",[human(result.mediaRegistryState),"Other modules: not evaluated"]);
 }else if(view==="comparison"){
  if(result.coverage!=="institution_registry_and_bounded_setup"||result.comparisonSchoolId!==comparison||!Array.isArray(result.schools)||result.schools.length!==2||result.schools[0]?.registry?.schoolId!==school||result.schools[1]?.registry?.schoolId!==comparison)throw Error("Comparison scope unavailable");
  row("Comparison evidence",[result.comparable?"Both institutions returned the same required setup checks.":"Comparison unavailable: one or both reviews incomplete.","No ranking or outcome assessment."]);
  for(const school of result.schools){registry(school.registry);setup(school.setup);}
 }else{
  if(result.coverage!=="institution_registry_and_bounded_setup"||result.institution?.registry?.schoolId!==school)throw Error("School evidence unavailable");
  registry(result.institution.registry);setup(result.institution.setup);
  if(view==="health"){const incidents=result.incidents;row("School-tagged incidents · "+human(incidents?.state),[incidents?.counts?Object.entries(incidents.counts).map(([key,val])=>human(key)+": "+val).join(" · "):"Counts unavailable",incidents?.sampled==null?"Coverage unavailable":incidents.sampled+" recorded incidents sampled (maximum 50)",result.coverageNote]);}
 }
 $("pg-coverage").textContent="Read-only institutional evidence. No operational health, live module access, academic quality or activation is certified.";
}
function renderDataGovernance(result,school){
 if(result?.schoolId!==school||result.mode!==view)throw Error("Data governance scope unavailable");
 const host=$("pg-exact"),row=(title,details)=>{const n=el("article");n.className="pg-row";n.append(el("strong",title),...details.map(x=>el("p",String(x))));host.append(n);return n;};
 const shown=v=>v==null?"Not verified":typeof v==="boolean"?(v?"Yes":"No"):v;
 row("Institution "+school,["Reviewed "+time(result.observedAt)]);
 if(view==="integrity"||view==="identity"){
  if(result.coverage!=="canonical_directory_aggregate"||!Array.isArray(result.findings))throw Error("Directory coverage unavailable");
  row("Directory review · "+human(result.state),[result.counts?"All directory findings: "+result.counts.total+" · integrity "+result.counts.integrity+" · attention "+result.counts.attention+" · review "+result.counts.review:"No counts available for this review.",result.counts?"Unclassified findings: "+result.unclassified+" · enrollment mode: "+human(result.enrollmentMode):"No partial totals shown."]);
  for(const item of result.findings)row(item.label,[human(item.category)+" · "+human(item.severity)+" · "+item.count+" finding(s)"]);
  if(!result.findings.length)row("Findings",[result.counts?"No classified findings for this view; this does not establish effective access or comprehensive integrity.":"Findings unavailable or lifecycle excluded."]);
  row("Follow-up",["Resolve identified relationships using the authorized school People & Access or Registrar workflow. No automatic account linking or repairs."]);
  $("pg-coverage").textContent="Counts cover the canonical bounded directory review, not unique persons or identity-provider verification. Grades and evidence are not inspected.";
 }else{
  if(result.coverage!=="school_recorded_policy_metadata"||!result.decisions||!result.attestations||!result.filePolicy)throw Error("Policy evidence unavailable");
  const d=result.decisions,p=result.filePolicy;
  row("Institutional decision record · "+human(d.state),["Historical cutover record bound to designated first administrator; not proof of current consent or legal compliance."]);
  if(view==="privacy"){
   row("Institutional authority and privacy",["Authority reference: "+human(d.authorityReference),"Privacy reference: "+human(d.privacyReference),"Data steward decision: "+human(d.dataSteward),"First administrator acknowledgement: "+human(d.firstAdminAcknowledgement),"School configuration review: "+human(d.configurationReview)]);
   row("Recorded attestations",Object.entries(result.attestations).map(([key,v])=>key.replace(/([A-Z])/g," $1")+": "+shown(v)));
   row("Recorded permissions",["AI: "+human(d.aiPermission),"External repository: "+human(d.repositoryPermission),"Neither is proof of provider access or current consent."]);
  }else{
   row("Retention decision",["Retention reference: "+human(d.retentionReference),"Mode: "+human(d.retentionMode),"Backup reference: "+human(d.backupReference)]);
   row("Support attachment policy · "+human(p.state),["Registry agreement: "+human(p.registryAgreement),"Attachments enabled: "+shown(p.supportAttachmentsEnabled),"Retention: "+(p.retentionDays===0?"Until policy change":p.retentionDays==null?"Not verified":p.retentionDays+" days"),"Revision: "+shown(p.revision),"Recorded attachment expirations are not recalculated or verified by this review."]);
   const job=result.job;const cleanupRow=row("Global cleanup scheduler · "+human(job?.state),["Started "+time(job?.startedAt),"Finished "+time(job?.finishedAt),job?.stale===true?"Receipt is stale.":"Receipt does not verify school-specific deletion or success of each cleanup item."]);link(cleanupRow,"Review platform cleanup outcomes","platform-operations.html?view=details#opc-jobs");
   row("Outstanding evidence",["School deletion, legal holds, records retention beyond support attachments and restoration are not verified."]);
  }
  $("pg-coverage").textContent="Recorded policy metadata only. No policy text, private references, secrets, legal certification, changes or deletion.";
 }
}
function renderOperationsReview(result,school){
 const host=$("pg-exact"),row=(title,details)=>{const n=el("article");n.className="pg-row";n.append(el("strong",title),...details.map(x=>el("p",String(x))));host.append(n);return n;};
 const link=(n,label,href)=>{const a=el("a",label);a.href=href;n.append(a);};
 const display=v=>v==null?"Not verified":typeof v==="boolean"?(v?"Yes":"No"):v;
 const label=v=>human(v).replace(/([a-z])([A-Z])/g,"$1 $2");
 if(view==="compliance"){
  if(result?.coverage!=="recorded_compliance_prerequisites"||result.schoolId!==school||!Array.isArray(result.rows))throw Error("Compliance scope unavailable");
  row("Institution "+school,[human(result.registry?.state)+" · "+human(result.registry?.tenantPurpose),"Decision record: "+human(result.decisionState),"Reviewed "+time(result.observedAt)]);
  for(const item of result.rows)row(label(item.id),[human(item.state)]);
  $("pg-coverage").textContent="Prerequisites only. No current legal approval, consent, statutory reporting, legal holds or restoration test is verified.";
 }else if(view==="jobs"){
  if(result?.coverage!=="registered_job_receipts"||!Array.isArray(result.jobs))throw Error("Job evidence unavailable");
  for(const job of result.jobs){
   const details=["Expected interval: "+job.expectedIntervalMinutes+" minutes · "+human(job.state),job.latest?human(job.latest.status)+" · started "+time(job.latest.startedAt)+" · finished "+time(job.latest.finishedAt):"No verified latest receipt", "Consecutive failures: "+display(job.consecutiveFailures),"History: "+human(job.historyState)+(job.stale?" · stale receipt":"")+(job.prolonged?" · prolonged execution":"")];
   const cleanup=retentionReceipt({name:job.name,status:job.latest?.status,retention:job.latest?.retention,retentionState:job.latest?.retentionState});
   if(cleanup)details.push(cleanup.headline+" · "+cleanup.detail);
   if(job.recoveryState==="return_after_failure_observed")details.push("Later returned receipt: "+time(job.returnedAfterFailureAt)+"; downstream recovery not verified.");
   if(job.recoveryState==="no_later_return_observed")details.push("No later returned receipt in bounded history.");
   for(const h of job.history)details.push(human(h.status)+" · "+time(h.startedAt)+" → "+time(h.finishedAt)+" · "+h.durationMs+" ms");
   row(label(job.name),details);
  }
  link(row("Existing scheduler dashboard",["At most ten completed receipts per job. Returned does not prove every item succeeded."]),"Open Operations Center jobs","platform-operations.html?view=details#opc-jobs");
  $("pg-coverage").textContent="Recorded execution only. No scheduler configuration, provider execution guarantee or manual trigger.";
 }else if(view==="rollout"){
  if(result?.coverage!=="recorded_monitoring_and_school_rollout"||result.schoolId!==school||result.registry?.schoolId!==school||!result.monitoring)throw Error("Rollout scope unavailable");
  const r=result.registry,m=result.monitoring;
  row("School rollout · "+school,[human(r.state)+" · "+human(r.tenantPurpose),"Production authorization: "+display(r.productionAuthorized),"Compatibility: "+human(r.compatibilityMode),"Provisioning: "+human(r.provisioningMode),"AI flag: "+display(r.aiEnabled)+" · Storage flag: "+display(r.storageEnabled)]);
  const n=row("Platform monitoring controls · "+human(m.state),m.snapshot?["Revision "+m.snapshot.revision,"Scheduled checks: "+display(m.snapshot.automatedChecks),"Automatic incidents: "+display(m.snapshot.automaticIncidents),"Daily digest: "+display(m.snapshot.dailyDigest)]:["No verified recorded monitoring revision"]);
  link(n,"Open existing monitoring controls","platform-operations.html?view=details#opc-monitoring");
  $("pg-coverage").textContent="Recorded flags only; other feature controls and runtime eligibility remain unevaluated. No rollout or configuration change.";
 }else{
  if(result?.coverage!=="platform_incident_escalation_sample"||!result.counts||!Array.isArray(result.cases))throw Error("Incident evidence unavailable");
  row("Incident sample",["Scanned "+result.scanned+(result.truncated?" (capped at 50)":""),"Unverified rows: "+result.unverified,Object.entries(result.counts).map(([k,v])=>human(k)+": "+v).join(" · ")]);
  for(const c of result.cases){const n=row("Incident "+c.id,[human(c.severity)+" · "+human(c.status),c.schoolId||"Platform-wide",human(c.source)+" · updated "+time(c.updatedAt)]);if(/^[A-Za-z0-9_-]{1,120}$/.test(c.id))link(n,"Review exact incident","platform-operations.html?"+new URLSearchParams({view:"details",incident:c.id})+"#opc-incidents");}
  if(!result.cases.length)row("Escalation candidates",["No verified unresolved cases in this sample."]);
  link(row("Existing incident workflow",["Use Operations Center for authorized incident transitions. Private school tickets remain outside this review."]),"Open Operations Center incidents","platform-operations.html?view=details#opc-incidents");
  $("pg-coverage").textContent="Bounded platform incident sample, ordered by recorded severity. No private ticket data, assignment, escalation notification or SLA enforcement.";
 }
}
function configureView(){
 for(const link of $("pg-tool-picker").querySelectorAll("a[aria-current]"))link.removeAttribute("aria-current");
 if(mode){$("pg-title").textContent=mode[0];$("pg-description").textContent=mode[1];$("pg-current-tool").textContent="· "+mode[0];$("pg-"+view+"-tab").setAttribute("aria-current","page");}else{$("pg-title").textContent="Governance & Security";$("pg-description").textContent="Choose an available review.";$("pg-current-tool").textContent="";$("pg-tool-picker").open=true;}
 $("pg-maintenance-boundary").hidden=view!=="deployments";$("pg-target-wrap").hidden=!exact;$("pg-target").required=exact;$("pg-school-wrap").hidden=!needsSchool;$("pg-school").required=needsSchool;$("pg-comparison-wrap").hidden=view!=="comparison";$("pg-comparison").required=view==="comparison";$("pg-list-controls").hidden=structured;

}
configureView();
// Keep the existing catalog discoverable from the compact Reviews entry.
if(view==="audit")$("pg-tool-picker").open=true;
let admittedReviewHref=location.href;
function filterReviewCatalog(){
 const query=$("pg-tool-search").value.trim();let count=0,total=0;
 for(const group of $("pg-tool-picker").querySelectorAll("nav")){
  let visible=0;for(const link of group.querySelectorAll("a")){total++;const match=governanceToolMatches(query,link.textContent,group.getAttribute("aria-label"));link.hidden=!match;if(match){visible++;count++;}}
  group.hidden=visible===0;
 }
 $("pg-tool-count").textContent=query?(count?count+" of "+total+" matching destinations":"No matching reviews. Try another search or clear the filter."):total+" available destinations";
 $("pg-tool-clear").disabled=!query;
}
function resetReviewCatalog(){ $("pg-tool-search").value="";filterReviewCatalog(); }
$("pg-tool-search").addEventListener("input",filterReviewCatalog);
$("pg-tool-clear").addEventListener("click",()=>{resetReviewCatalog();$("pg-tool-search").focus();});
filterReviewCatalog();
function changeReview(route,{push=true}={}){
 if(!route||!admitted()||busy)return false;
 if(route.view===view){admittedReviewHref=location.href;resetReviewCatalog();$("pg-tool-picker").open=false;$("pg-title").focus();return true;}
 const previous={needsSchool,exact,school:$("pg-school").value,target:$("pg-target").value};
 ++epoch;clear();selectView(route.view);configureView();
 const next=governanceContext(previous,{needsSchool,exact});
 $("pg-school").value=next.school;$("pg-target").value=next.target;$("pg-comparison").value="";
 resetReviewCatalog();$("pg-tool-picker").open=false;
 if(push){try{window.history.pushState(null,"",route.href);}catch{location.href=route.href;return true;}}
 admittedReviewHref=location.href;
 document.dispatchEvent(new CustomEvent("adminerva:navigation-context-changed"));
 status(next.school||next.target?"Target carried forward for review. Confirm it and load the review.":"Select the required context and load a new review.");
 sync();$("pg-title").focus();return true;
}
document.querySelector("main.opc").addEventListener("click",event=>{
 if(event.defaultPrevented||event.button!==0||event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;
 const link=event.target?.closest?.("a[href]");if(!link||link.target||link.hasAttribute("download"))return;
 const route=governanceRoute(link.href,location.href,Object.keys(views));
 if(!route)return;
 if(busy){event.preventDefault();status("A review is in progress. Wait for its result before switching.","loading");return;}
 if(changeReview(route))event.preventDefault();
});
window.addEventListener("popstate",()=>{
 const route=governanceRoute(location.href,admittedReviewHref,Object.keys(views));
 if(!changeReview(route,{push:false}))location.reload();
});
$("pg-form").addEventListener("submit",async e=>{
 e.preventDefault();if(!admitted()||busy)return;
 const reason="Routine platform operations review";
 const targetUid=$("pg-target").value.trim(),reviewSchoolId=$("pg-school").value.trim();
 const comparisonSchoolId=$("pg-comparison").value.trim();
 if(view==="comparison"&&(!comparisonSchoolId||comparisonSchoolId===reviewSchoolId)){status("Enter two different exact institution IDs.");return;}
 if(exact&&!targetUid||needsSchool&&!reviewSchoolId){status("Enter the required exact account or institution ID.");return;}
 const turn=epoch,uid=owner;busy=true;clear();sync();status("Loading audited review…","loading");$("pg-loading").hidden=false;endReviewLoading=beginContentLoading($("pg-loading"),{count:3});
 try{
  const result=(await api({action:mode[2],...(view==="access"?{}:{reason}),...(exact?{targetUid}:{}),...(needsSchool?{reviewSchoolId}:{}),...(view==="comparison"?{comparisonSchoolId}:{})})).data;
  if(turn!==epoch||uid!==owner)return;
  if(!admitted()){roleChanged();return;}
  if(exact)renderExact(result,targetUid,reviewSchoolId);
  else if(schoolReview)renderContinuity(result,reviewSchoolId);
  else if(configReview)renderConfiguration(result);
  else if(resourceReview)renderResources(result);
  else if(institutionReview)renderInstitution(result,reviewSchoolId);
  else if(readinessReview)renderReadiness(result);
  else if(oversightReview)renderOversight(result,reviewSchoolId,comparisonSchoolId);
  else if(dataReview)renderDataGovernance(result,reviewSchoolId);
  else if(operationsReview)renderOperationsReview(result,reviewSchoolId);
  else if(view==="access"){
   if(!Array.isArray(result?.grants))throw Error("Unavailable");
   rows=result.grants;
   const c=result.continuity;if(c&&["incomplete","no_candidate_observed","single_candidate_observed","multiple_candidates_observed"].includes(c.state)&&Number.isSafeInteger(c.eligible)&&Number.isSafeInteger(c.reserved)&&Number.isSafeInteger(c.uncertain)){
    const n=el("article");n.className="pg-row";n.append(el("strong","Administrator access continuity"),el("p",human(c.state)+" · "+c.eligible+" eligible recorded candidates · "+c.reserved+" demo-reserved candidates excluded · "+c.uncertain+" uncertain records"),el("p","Explicit grants only. Legacy owner access, actual sign-in, recovery factors and effective permissions are not verified. Do not revoke your own or another grant based on this summary."));
    const link=el("a","Open existing account recovery review");link.href="platform-governance.html?view=recovery";n.append(link);$("pg-exact").append(n);
   }else $("pg-exact").append(el("p","Continuity evidence not returned by backend. No recovery readiness inferred."));
   $("pg-coverage").textContent="Explicit grants: "+rows.length+(result.capped?" (capped at 100)":"")+" · identity source: "+human(result.identityState)+". Missing or unavailable identity evidence is not proof of access.";
  }else{
   if(!Array.isArray(result?.rows)||!Array.isArray(result?.sources))throw Error("Unavailable");
   rows=result.rows;
   $("pg-coverage").textContent=result.sources.map(s=>s.source+": "+human(s.state)+(s.capped?" (newest 100 only)":"")).join(" · ")+(view==="security"?" · "+result.scannedRows+" audit rows reviewed; absence is not proof of security.":"");
  }
  stopReviewLoading();$("pg-results").hidden=false;render();status(view==="deployments"?"Review loaded. Planning records can be changed only through confirmed planning actions; execution remains disabled.":"Review loaded; records are read-only.","ready");
 }catch(e){if(turn===epoch&&uid===owner){clear();if(reviewDenied(e)||!admitted()){for(const id of ["pg-target","pg-school","pg-comparison"])$(id).value="";}status(reviewDenied(e)||!admitted()?"Verified Platform Administrator access required. Review cleared.":"Review unavailable. Retry.","error");}}
 finally{if(turn===epoch){busy=false;sync();}}
});
$("pg-filter").addEventListener("input",()=>{page=0;render();});$("pg-prev").addEventListener("click",()=>{page--;render();});$("pg-next").addEventListener("click",()=>{page++;render();});
for(const id of ["pg-target","pg-school","pg-comparison"])$(id).addEventListener("input",()=>{clear();status("Review target changed. Load review again.");});
function roleChanged(){++epoch;busy=false;clear();resetReviewCatalog();$("pg-target").value="";$("pg-school").value="";$("pg-comparison").value="";status(!mode?"This governance tool has not been integrated.":admitted()?"Select Load review to continue.":"Verified platform workspace required.");sync();}
document.addEventListener("adminerva:role-ready",roleChanged);
onAuthStateChanged(auth,user=>{owner=user?.emailVerified?user.uid:"";roleChanged();});
