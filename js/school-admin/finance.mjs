import {app,auth} from "../core/firebase-core.js?v=1.3.0";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
import {createTenantSchoolPicker} from "../core/tenant-school-picker.mjs?v=4.0.1";
const callable=httpsCallable(getFunctions(app,"asia-southeast1"),"schoolFinance");
const el=id=>document.getElementById(id),money=n=>new Intl.NumberFormat("en-PH",{style:"currency",currency:"PHP"}).format(n/100);
let picker,student=null,statement=null,fees=[],years=[],busy=false,epoch=0,pending=null,rows=[],queue=[],queueCursor=null,canPost=false,journalCursor=null,journalDate=null,journalZone=null,caps={},staff=null,cashierSession=null,sessionReady=false,closingCursor=null,publicationPolicy=null;
const status=(message,error=false,target="financeStatus")=>{el(target).textContent=message;el(target).dataset.error=String(error);};
function parseAmount(raw){const value=String(raw).trim();if(!/^\d{1,8}(?:\.\d{1,2})?$/.test(value))throw Error("Enter a positive peso amount with up to two decimal places.");const [whole,fraction=""]=value.split(".");const cents=Number(whole)*100+Number(fraction.padEnd(2,"0"));if(!Number.isSafeInteger(cents)||cents<1||cents>1000000000)throw Error("Amount exceeds the supported transaction limit.");return cents;}
function option(value,label){const o=document.createElement("option");o.value=value;o.textContent=label;return o;}
function text(tag,value){const n=document.createElement(tag);n.textContent=value;return n;}
function yearId(){return el("financeYear").value;}
function activeYear(){return years.some(y=>y.yearId===yearId()&&y.status==="active");}
function permitted(){const c=picker?.scope.current;return Boolean(c&&!c.platformOverride&&c.roles.some(role=>role==="school_admin"||role==="finance")&&auth.currentUser?.uid===c.uid);}
let planQueueCursor=null;
function clearAccount(){el("financePlanActive").replaceChildren();el("financePlanPending").replaceChildren();el("financePlanCreate").reset();el("financePlanCreate").hidden=true;student=null;statement=null;rows=[];el("financeAccount").hidden=true;renderQueue();el("financeStudent").textContent="";el("financeIdentity").textContent="";el("financeBalance").textContent="";el("financeCredit").textContent="";el("financeApplyCredit").hidden=true;el("financeApplyCredit").reset();el("financeApplyCredit").elements.sourcePaymentId.replaceChildren();el("financeRevision").textContent="";el("financeEntries").replaceChildren();el("financeMore").hidden=true;el("financePayment").reset();}
function clear(){planQueueCursor=null;el("financePlanQueueRows").replaceChildren();el("financePlanQueueMore").hidden=true;publicationPolicy=null;el("financePortalPolicy").hidden=true;el("financePortalForm").reset();el("financePortalState").textContent="";resetBilling();el("financeSchedules").hidden=true;cashierSession=null;sessionReady=false;closingCursor=null;el("financeSessionSummary").replaceChildren();el("financeSessionStatus").textContent="";el("financeSessionOpen").reset();el("financeSessionClose").reset();el("financeSessionOpen").hidden=true;el("financeSessionClose").hidden=true;el("financeCashierSession").hidden=true;el("financeClosings").hidden=true;el("financeClosingsRows").replaceChildren();el("financeClosingsMore").hidden=true;caps={};staff=null;el("financeStaffGrant").hidden=true;el("financeStaffGrant").reset();el("financeStaffFind").reset();el("financeStaffName").textContent="";el("financeAccess").hidden=true;canPost=false;journalCursor=null;journalDate=null;journalZone=null;el("financeJournalDate").value="";el("financeJournalZone").textContent="";el("financeJournalRows").replaceChildren();el("financeJournalTotals").replaceChildren();el("financeJournalMore").hidden=true;el("financeOperatorStatus").hidden=true;queue=[];queueCursor=null;el("financeQueue").replaceChildren();el("financeQueueMore").hidden=true;epoch++;pending=null;if(el("financeConfirm").open)el("financeConfirm").close();el("financeWorkspace").hidden=true;clearAccount();fees=[];years=[];el("financeNumber").value="";el("financeYear").replaceChildren();el("financeFeeList").replaceChildren();el("financeCharge").elements.feeId.replaceChildren();el("financeCreateFee").reset();el("financeConfirmDetails").textContent="";el("financeReason").value="";}
function controls(){
 for(const n of el("financePortalForm").querySelectorAll("input,button"))n.disabled=busy||!caps.manage||!publicationPolicy;
 const hasYear=Boolean(yearId()),accountReady=Boolean(statement&&student&&statement.personId===student.personId&&statement.yearId===yearId());
 for(const n of el("financeSchedules").querySelectorAll("input,select,button"))n.disabled=busy||!caps.account;
 for(const n of el("financePlan").querySelectorAll("input,button"))n.disabled=busy||!accountReady;
 for(const n of el("financeApprovals").querySelectorAll("#financePlanQueueLoad,#financePlanQueueMore,#financePlanQueueRows button"))n.disabled=busy;
 el("financeYear").disabled=busy;el("financeNumber").disabled=busy||!hasYear;
 for(const n of el("financeFind").querySelectorAll("button"))n.disabled=busy||!hasYear;
 for(const n of el("financeCreateFee").querySelectorAll("input,button"))n.disabled=busy||!caps.billing||!activeYear();
 for(const n of el("financeCharge").querySelectorAll("select,button"))n.disabled=busy||!caps.billing||!accountReady||!activeYear()||!fees.length||student?.status!=="active";
 for(const n of el("financePayment").querySelectorAll("input,select,button"))n.disabled=busy||!caps.cashier||!sessionReady||!cashierSession||!accountReady||!statement.revision;
 for(const n of el("financeApplyCredit").querySelectorAll("input,select,button"))n.disabled=busy||!caps.billing||!accountReady||statement.balanceMinor<=0||!statement.creditMinor;
 el("financeRefresh").disabled=busy||!student;el("financeMore").disabled=busy||!statement?.nextBefore;
 for(const n of el("financeEntries").querySelectorAll("button"))n.disabled=busy||!caps.request||!accountReady;
 el("financeLoadQueue").disabled=busy;el("financeQueueMore").disabled=busy;
 for(const n of el("financeQueue").querySelectorAll("button"))n.disabled=busy;
 el("financeJournalDate").disabled=busy||!journalZone;el("financeJournalForm").querySelector("button").disabled=busy||!journalZone;el("financeJournalMore").disabled=busy||!journalCursor;
 for(const n of el("financeCashierSession").querySelectorAll("input,button"))n.disabled=busy||!caps.cashier;
 for(const n of el("financeClosings").querySelectorAll("input,select,button"))n.disabled=busy||!caps.journal;
 el("financeSubmit").disabled=busy||!canPost;
 for(const n of el("financeStaffFind").querySelectorAll("input,button"))n.disabled=busy||!caps.manage;
 for(const n of el("financeStaffGrant").querySelectorAll("input,textarea,button"))n.disabled=busy||!caps.manage||!staff||staff.self;el("financeCancel").disabled=busy;
}
async function api(action,data={}){
 if(!permitted())throw Error("Verified school finance access is required.");
 const lease=picker.scope.lease(),run=epoch;
 const result=(await callable({schoolId:lease.schoolId,action,...data})).data;
 picker.scope.assertLease(lease);
 if(run!==epoch||auth.currentUser?.uid!==lease.uid||result?.schoolId!==lease.schoolId)throw Error("School or account changed. Reload the workspace.");
 return result;
}
async function work(fn,{target="financeStatus"}={}){
 if(busy)return;const run=epoch;busy=true;controls();
 try{await fn();}catch(error){if(run===epoch)status(error?.message||"Request could not complete.",true,target);}
 finally{busy=false;controls();}
}
function nonnegativeMoney(value){const s=String(value).trim();if(/^0{1,8}(?:\.0{1,2})?$/.test(s))return 0;return parseAmount(s);}
function renderSession(){
 const box=el("financeSessionSummary");box.replaceChildren();el("financeSessionOpen").hidden=!sessionReady||Boolean(cashierSession);el("financeSessionClose").hidden=!sessionReady||!cashierSession;
 if(!sessionReady){box.append(text("p","Session state unavailable. Refresh before receiving payment."));return;}
 if(!cashierSession){box.append(text("p","No open cashier session."));return;}
 const s=cashierSession;box.append(text("p","Open · "+s.paymentCount+" recorded payments"),text("p","Opening float: "+money(s.openingFloatMinor)),text("strong","Expected physical cash: "+money(s.expectedCashMinor)));
 for(const [method,total] of Object.entries(s.methods))if(total)box.append(text("p",method.replaceAll("_"," ")+": "+money(total)));
}
async function loadSession(){sessionReady=false;cashierSession=null;renderSession();const r=await api("current_cashier_session");cashierSession=r.session;sessionReady=true;renderSession();}
el("financeSessionRefresh").onclick=()=>work(async()=>{await loadSession();status("Cashier session refreshed.",false,"financeSessionStatus");});
el("financeSessionOpen").onsubmit=e=>{e.preventDefault();const data=new FormData(e.currentTarget);work(async()=>{const openingFloatMinor=nonnegativeMoney(data.get("amount"));if(!sessionReady||cashierSession)throw Error("Refresh your cashier session.");if(!window.confirm("Open cashier session with "+money(openingFloatMinor)+" cash float?"))return;sessionReady=false;renderSession();await api("open_cashier_session",{requestId:crypto.randomUUID(),openingFloatMinor});await loadSession();status("Cashier session opened.",false,"financeSessionStatus");},{target:"financeSessionStatus"});};
el("financeSessionClose").onsubmit=e=>{e.preventDefault();const data=new FormData(e.currentTarget),s=cashierSession;work(async()=>{if(!sessionReady||!s)throw Error("Refresh the open session.");const countedCashMinor=nonnegativeMoney(data.get("amount")),reason=String(data.get("reason")).trim(),variance=countedCashMinor-s.expectedCashMinor;if(variance&&!reason)throw Error("Explain the cash discrepancy.");if(!window.confirm("Submit closing? Expected "+money(s.expectedCashMinor)+", counted "+money(countedCashMinor)+", difference "+money(variance)+". This locks the session."))return;sessionReady=false;renderSession();await api("close_cashier_session",{sessionId:s.sessionId,expectedRevision:s.revision,requestId:crypto.randomUUID(),countedCashMinor,reason});el("financeSessionClose").reset();await loadSession();status("Closing submitted for independent review.",false,"financeSessionStatus");},{target:"financeSessionStatus"});};
function renderClosings(result){
 const list=el("financeClosingsRows");list.replaceChildren();if(!result.rows.length)list.append(text("p","No submitted closings on this page."));
 for(const row of result.rows){const card=document.createElement("article");card.className="finance-entry";card.append(text("strong",(row.cashierName||"Staff record unavailable")+" · "+row.status),text("p","Expected cash "+money(row.expectedCashMinor)+" · Counted "+money(row.countedCashMinor)),text("p","Difference "+money(row.varianceMinor)+" · "+row.paymentCount+" payments"));if(row.varianceReason)card.append(text("p",row.varianceReason));if(row.reviewOutcome)card.append(text("p","Review: "+row.reviewOutcome.replaceAll("_"," ")+(row.reviewReason?" · "+row.reviewReason:"")));if(row.canReview&&caps.reconcile){
 const form=document.createElement("form");form.className="finance-row";const select=document.createElement("select");select.setAttribute("aria-label","Review outcome");if(!row.varianceMinor)select.append(option("matched","Cash count matched"));select.append(option("discrepancy_open","Discrepancy remains open"));const reason=document.createElement("input");reason.placeholder="Review note";reason.setAttribute("aria-label","Review note");reason.maxLength=300;const submit=text("button","Submit independent review");submit.type="submit";form.append(select,reason,submit);form.onsubmit=e=>{e.preventDefault();const outcome=select.value,note=reason.value.trim();work(async()=>{if(outcome==="discrepancy_open"&&!note)throw Error("Explain the unresolved discrepancy.");if(!window.confirm("Submit independent cash count review? This does not certify a bank deposit."))return;await api("review_cashier_closing",{sessionId:row.sessionId,expectedRevision:row.revision,requestId:crypto.randomUUID(),outcome,reason:note});await loadClosings();status("Independent review recorded.");});};card.append(form);}list.append(card);
 }el("financeClosingsMore").hidden=!closingCursor;
}
async function loadClosings(next=false){const cursor=next?closingCursor:null;closingCursor=null;el("financeClosingsRows").replaceChildren();el("financeClosingsMore").hidden=true;const r=await api("list_cashier_closings",cursor?{cursor}:{});closingCursor=r.nextCursor;renderClosings(r);}
el("financeClosingsLoad").onclick=()=>work(async()=>{await loadClosings();status("Cashier closings loaded.");});el("financeClosingsMore").onclick=()=>work(async()=>{await loadClosings(true);status("Next closing page loaded.");});
let billingTargets=[],billingSchedules=[],billingPreview=null,billingCursor=null,billingRequestId=null;
function resetBilling(){
 billingTargets=[];billingSchedules=[];clearBillingPreview();el("financeScheduleRows").replaceChildren();el("financeScheduleCreate").hidden=true;el("financeScheduleCreate").reset();
}
function clearBillingPreview(){billingPreview=null;billingCursor=null;billingRequestId=null;el("financeBillingReview").hidden=true;el("financeBillingRows").replaceChildren();el("financeBillingSummary").textContent="";el("financeBillingNext").hidden=true;}
function renderSchedules(){
 const root=el("financeScheduleRows");root.replaceChildren();
 const form=el("financeScheduleCreate"),targets=form.elements.target,feeSelect=form.elements.fee;targets.replaceChildren(option("","Choose official group"));feeSelect.replaceChildren(option("","Choose fee"));
 billingTargets.forEach((t,i)=>targets.append(option(String(i),t.programName+" · "+t.gradeLevel+" ("+t.registrationCount+" registrations)")));
 for(const fee of fees)feeSelect.append(option(fee.feeId,fee.name+" · "+money(fee.amountMinor)));
 form.hidden=!caps.billing||!activeYear();
 if(!billingSchedules.length)root.append(text("p","No fee schedules for this academic year."));
 for(const s of billingSchedules){const t=billingTargets.find(t=>t.programId===s.programId&&t.gradeLevel===s.gradeLevel),card=document.createElement("article");card.className="finance-entry";card.append(text("strong",s.feeName+" · "+money(s.amountMinor)),text("p",(t?.programName||s.programId)+" · "+s.gradeLevel+" · "+s.status));
 if(s.canApprove&&caps.approve){const approve=text("button","Approve schedule");approve.type="button";approve.onclick=()=>work(async()=>{if(!confirm("Approve "+s.feeName+" for "+s.gradeLevel+" at "+money(s.amountMinor)+" per eligible student?"))return;await api("approve_fee_schedule",{yearId:yearId(),scheduleId:s.scheduleId,expectedRevision:s.revision});await loadSchedules();status("Fee schedule approved.");});card.append(approve);}
 if(caps.billing&&activeYear()&&s.status==="approved"){const preview=text("button","Preview billing");preview.type="button";preview.className="finance-secondary";preview.onclick=()=>work(()=>loadBillingPreview(s,null));card.append(preview);}root.append(card);}
}
async function loadSchedules(){resetBilling();if(!yearId()||!caps.account)return;const year=yearId(),[s,t]=await Promise.all([api("list_fee_schedules",{yearId:year}),api("list_billing_targets",{yearId:year})]);if(s.yearId!==year||t.yearId!==year)throw Error("Billing year mismatch.");billingTargets=t.targets;billingSchedules=s.schedules;renderSchedules();}
function renderBillingPreview(){
 const p=billingPreview,root=el("financeBillingRows");root.replaceChildren();el("financeBillingReview").hidden=!p;
 if(!p)return;el("financeBillingSummary").textContent=p.schedule.feeName+" · "+p.schedule.gradeLevel+" · "+p.result.eligibleCount+" eligible charges · "+money(p.result.totalMinor)+(p.posted?" · Posted":"");
 for(const row of p.result.rows){const card=document.createElement("article");card.className="finance-entry";card.append(text("strong",row.studentName+" · "+row.studentNumber),text("p",row.disposition.replaceAll("_"," ")+" · current balance "+money(row.balanceMinor)));root.append(card);}
 el("financeBillingPost").hidden=p.posted||!p.result.eligibleCount;el("financeBillingNext").hidden=!p.result.nextCursor||(!p.posted&&p.result.eligibleCount>0);
}
async function loadBillingPreview(schedule,cursor){clearBillingPreview();const year=yearId(),r=await api("preview_bulk_billing",{yearId:year,scheduleId:schedule.scheduleId,cursor});billingCursor=cursor;billingRequestId=crypto.randomUUID();billingPreview={schedule,result:r,year,posted:false};renderBillingPreview();status("Review all eligible and skipped registrations before posting.");}
el("financeSchedulesLoad").onclick=()=>work(async()=>{await loadSchedules();status("Fee schedules loaded.");});
el("financeScheduleCreate").onsubmit=e=>{e.preventDefault();const data=new FormData(e.currentTarget),idx=String(data.get("target"));if(!idx)return;const target=billingTargets[Number(idx)],feeId=String(data.get("fee"));if(!target||!feeId)return;work(async()=>{await api("create_fee_schedule",{yearId:yearId(),programId:target.programId,gradeLevel:target.gradeLevel,feeId});await loadSchedules();status("Draft created. Independent approval is required.");});};
el("financeBillingPost").onclick=()=>work(async()=>{const p=billingPreview;if(!p||p.posted||p.year!==yearId()||!p.result.eligibleCount||!billingRequestId)return;if(!confirm("Post "+p.result.eligibleCount+" reviewed charges totaling "+money(p.result.totalMinor)+"? These are permanent ledger entries."))return;const r=await api("post_bulk_billing",{yearId:p.year,scheduleId:p.schedule.scheduleId,cursor:billingCursor,previewHash:p.result.previewHash,requestId:billingRequestId});p.posted=true;p.result.nextCursor=r.nextCursor;renderBillingPreview();clearAccount();status("Posted "+r.eligibleCount+" charges totaling "+money(r.totalMinor)+".");});
el("financeBillingNext").onclick=()=>work(async()=>{const p=billingPreview;if(!p||!p.result.nextCursor||(!p.posted&&p.result.eligibleCount))return;await loadBillingPreview(p.schedule,p.result.nextCursor);});
el("financeBillingCancel").onclick=clearBillingPreview;
function renderPortalPolicy(policy){publicationPolicy=policy;const form=el("financePortalForm");el("financePortalPolicy").hidden=!caps.manage||!policy;form.reset();if(policy){form.elements.enabled.checked=policy.studentStatementsEnabled;el("financePortalState").textContent=policy.studentStatementsEnabled?"Student statements are enabled.":"Student statements are disabled.";}}
el("financePortalForm").onsubmit=e=>{e.preventDefault();if(!publicationPolicy||!caps.manage)return;const form=e.currentTarget,enabled=form.elements.enabled.checked,reason=form.elements.reason.value.trim();if(!reason){status("Enter the publication authorization reason.",true);return;}work(async()=>{if(!confirm(enabled?"Allow all eligible students in this school to view their own posted financial statements? Online collection remains disabled.":"Disable student statement access? Existing financial records remain unchanged."))return;const r=await api("set_student_statement_policy",{enabled,reason,expectedRevision:publicationPolicy.revision});renderPortalPolicy(r.publicationPolicy);status("Student statement publication policy saved.");});};
function renderStaff(result){
 staff=result;el("financeStaffGrant").hidden=!staff;
 if(!staff)return;
 el("financeStaffName").textContent=staff.name+(staff.self?" · Another administrator must manage your responsibilities.":" · Membership revision "+staff.revision);
 const form=el("financeStaffGrant");form.reset();
 for(const box of form.querySelectorAll('input[name="responsibility"]'))box.checked=staff.responsibilities.includes(box.value);
}
el("financeStaffFind").onsubmit=e=>{e.preventDefault();const staffPersonId=String(new FormData(e.currentTarget).get("personId")).trim();work(async()=>{renderStaff(null);const r=await api("find_finance_staff",{staffPersonId});renderStaff(r.staff);status("Staff membership loaded.");});};
el("financeStaffGrant").onsubmit=e=>{e.preventDefault();if(!staff||staff.self||!caps.manage)return;const data=new FormData(e.currentTarget),responsibilities=data.getAll("responsibility"),reason=String(data.get("reason")).trim(),target=staff;
 if(!reason){status("Enter the authorization reason.",true);return;}
 if(!window.confirm("Change finance responsibilities for "+target.name+" to "+(responsibilities.join(", ")||"none")+"? Academic access remains unchanged."))return;
 work(async()=>{const r=await api("set_finance_responsibilities",{staffPersonId:target.personId,expectedRevision:target.revision,responsibilities,reason});renderStaff(r.staff);status("Finance responsibilities saved. Access is checked on every request.");});
};
function renderFees(){
 const list=el("financeFeeList"),select=el("financeCharge").elements.feeId;
 list.replaceChildren();select.replaceChildren(option("","Choose a fee"));
 for(const fee of fees){list.append(text("li",fee.code+" · "+fee.name+" — "+money(fee.amountMinor)));select.append(option(fee.feeId,fee.code+" · "+fee.name+" — "+money(fee.amountMinor)));}
 if(!fees.length)list.append(text("li","No fees defined for this year."));
}
async function loadFees(){fees=[];renderFees();if(!yearId())return;const year=yearId(),r=await api("list_fees",{yearId:year});if(r.yearId!==year)throw Error("Fee year mismatch.");fees=r.fees;renderFees();if(billingSchedules.length||billingTargets.length)renderSchedules();}
function renderPlanTerms(root,p){
 const list=document.createElement("ul");list.className="finance-list";for(const t of p.rows||p.terms||[]){const line=text("li",(t.kind==="down_payment"?"Down payment":"Installment")+" · "+t.dueDate+" · "+money(t.amountMinor)+(t.status?" · "+t.status.replaceAll("_"," ")+" · remaining "+money(t.outstandingMinor):""));list.append(line);}root.append(list);
}
function renderPaymentPlan(){
 const p=statement?.paymentPlan,active=el("financePlanActive"),pendingBox=el("financePlanPending"),form=el("financePlanCreate");active.replaceChildren();pendingBox.replaceChildren();
 if(!p){form.hidden=true;return;}
 if(p.active){const a=p.active;active.append(text("h3","Approved plan · "+money(a.scheduledMinor)),text("p","School date: "+a.today+" · "+a.status.replaceAll("_"," ")));if(a.status==="review_required")active.append(text("p","The underlying charges or payment history changed. Finance must review or replace this plan before relying on due dates."));else active.append(text("p","Applied: "+money(a.appliedMinor)+" · Remaining: "+money(a.remainingMinor)+" · Overdue: "+money(a.overdueMinor)));renderPlanTerms(active,a);}else active.append(text("p","No approved payment schedule."));
 if(p.pending){const d=p.pending;pendingBox.append(text("h3","Pending approval · "+money(d.scheduledMinor)),text("p",d.reason||""),text("p",d.stale?"Draft is stale. Reject it and prepare a new schedule.":"Awaiting an independent Finance Approver."));renderPlanTerms(pendingBox,d);if(caps.approve&&d.createdByUid!==auth.currentUser?.uid){if(!d.stale){const btn=text("button","Approve displayed terms");btn.type="button";btn.onclick=()=>review("approve_payment_plan",{planId:d.planId,expectedPlanRevision:p.revision},"Approve the reviewed installment schedule totaling "+money(d.scheduledMinor)+". No charge or payment will be posted.");pendingBox.append(btn);}const reject=text("button","Reject draft");reject.type="button";reject.className="finance-secondary";reject.onclick=()=>review("reject_payment_plan",{planId:d.planId,expectedPlanRevision:p.revision},"Reject the pending payment schedule.");pendingBox.append(reject);}}
 form.hidden=!caps.billing||!statement.balanceMinor||Boolean(p.pending);
}
el("financePlanCreate").onsubmit=e=>{e.preventDefault();try{const f=e.currentTarget,data=new FormData(f),downPaymentMinor=nonnegativeMoney(data.get("down")),installmentCount=Number(data.get("count")),downPaymentDate=String(data.get("downDate")||"")||null,firstDueDate=String(data.get("firstDate")),reason=String(data.get("reason")).trim();if(!statement?.paymentPlan||!reason||downPaymentMinor>=statement.balanceMinor||Boolean(downPaymentMinor)!==Boolean(downPaymentDate)||downPaymentDate&&downPaymentDate>=firstDueDate||!Number.isInteger(installmentCount)||installmentCount<1||installmentCount>24||statement.balanceMinor-downPaymentMinor<installmentCount)throw Error("Check dates, positive installments, down payment and reason.");review("create_payment_plan",{downPaymentMinor,downPaymentDate,installmentCount,firstDueDate,reason,expectedPlanRevision:statement.paymentPlan.revision},"Draft schedule for "+money(statement.balanceMinor)+": "+(downPaymentMinor?money(downPaymentMinor)+" down payment on "+downPaymentDate+"; ":"")+installmentCount+" monthly installments from "+firstDueDate+". Exact amounts will be reviewed by another approver. No new charge.");}catch(error){status(error.message,true);}};
async function loadPlanQueue(next=false){const cursor=next?planQueueCursor:null;if(next&&!cursor)return;const r=await api("list_payment_plan_requests",cursor?{cursor}:{});planQueueCursor=r.nextCursor;const root=el("financePlanQueueRows");if(!next)root.replaceChildren();if(!r.rows.length&&!next)root.append(text("p","No pending installment plans."));for(const item of r.rows){const card=document.createElement("article");card.className="finance-entry";card.append(text("strong",item.studentName+" · "+item.studentNumber),text("p","Proposed schedule: "+money(item.scheduledMinor)));const open=text("button","Open and review schedule");open.type="button";open.onclick=()=>work(async()=>{if(!years.some(y=>y.yearId===item.yearId))throw Error("Academic year unavailable.");el("financeYear").value=item.yearId;resetBilling();clearAccount();await loadFees();student={personId:item.personId};await loadStatement();el("financePlan").open=true;el("financePlan").scrollIntoView({block:"start"});status("Review the proposed installment dates and amounts.");});card.append(open);root.append(card);}el("financePlanQueueMore").hidden=!planQueueCursor;}
el("financePlanQueueLoad").onclick=()=>work(()=>loadPlanQueue());el("financePlanQueueMore").onclick=()=>work(()=>loadPlanQueue(true));
function renderStatement(){
 const s=statement;if(!s||!student)return;
 el("financeAccount").hidden=false;el("financeStudent").textContent=s.student.name;renderPaymentPlan();
 el("financeIdentity").textContent=s.student.studentNumber+" · "+s.academicYear.name+" · "+s.student.status;
 el("financeBalance").textContent=money(s.balanceMinor);el("financeCredit").textContent=money(s.creditMinor||0);const allocation=el("financeApplyCredit");allocation.hidden=!caps.billing||!s.creditMinor||!s.balanceMinor;const select=allocation.elements.sourcePaymentId;select.replaceChildren(option("","Choose original payment"));for(const lot of s.creditSources||[])select.append(option(lot.sourcePaymentId,(lot.reference||lot.sourcePaymentId)+" · "+money(lot.remainingMinor)+" available"));el("financeRevision").textContent=s.revision?"Ledger revision "+s.revision:"No transactions posted yet.";
 const list=el("financeEntries");list.replaceChildren();
 const reversed=new Set(rows.filter(r=>r.reversesEntryId).map(r=>r.reversesEntryId));
 if(!rows.length)list.append(text("p","No transactions recorded."));
 for(const row of rows){
  const card=document.createElement("article");card.className="finance-entry";
  const header=document.createElement("header");header.append(text("strong",row.type==="post_charge"?"Charge":row.type==="record_payment"?"Payment received":row.type==="apply_credit"?"Credit applied":"Reversal"),text("strong",money(row.amountMinor)));card.append(header,text("p",row.description),text("p","Balance after entry: "+money(row.balanceMinor)));
  if(row.creditDeltaMinor||row.type==="record_payment")card.append(text("p","Receivable change: "+money(row.deltaMinor)+" · Credit change: "+money(row.creditDeltaMinor||0)+" · Credit after entry: "+money(row.creditMinor||0)));if(row.sourcePaymentId)card.append(text("p","Source receipt entry: "+row.sourcePaymentId));
  const meta=text("p","#"+row.sequence+(row.createdAt?" · "+new Date(row.createdAt).toLocaleString():"")+(row.reference?" · Ref: "+row.reference:"")+(row.method?" · "+row.method.replaceAll("_"," "):""));meta.className="finance-help";card.append(meta);
  if(row.reversesEntryId)card.append(text("p","Reverses: "+row.reversesEntryId));
  if(reversed.has(row.entryId))card.append(text("p","Reversed"));
  else if(caps.request&&["post_charge","record_payment","apply_credit"].includes(row.type)){const btn=text("button","Request reversal");btn.type="button";btn.className="finance-secondary";btn.onclick=()=>review("request_reversal",{entryId:row.entryId},"Request reversal of entry #"+row.sequence+" ("+money(row.amountMinor)+"). This is a ledger correction, not a refund.");card.append(btn);}
  list.append(card);
 }
 el("financeMore").hidden=!s.nextBefore;
}
async function loadStatement(append=false){
 if(!student||!yearId())throw Error("Choose a student and academic year.");
 const personId=student.personId,year=yearId(),old=statement;
 if(!append){statement=null;rows=[];el("financeAccount").hidden=true;}
 const r=await api("statement",{personId,yearId:year,...(append?{beforeSequence:old.nextBefore,expectedRevision:old.revision}:{})});
 if(r.personId!==personId||r.yearId!==year||r.student?.personId!==personId)throw Error("Statement scope mismatch.");
 statement=r;student=r.student;rows=append?[...rows,...r.entries]:r.entries;renderStatement();renderQueue();
}
function renderJournal(result){
 const totals=el("financeJournalTotals"),list=el("financeJournalRows");totals.replaceChildren();list.replaceChildren();
 const t=result.pageTotals;
 for(const [label,value] of [["Charges posted",t.chargesMinor],["Payments received (gross)",t.paymentsMinor],["Existing credit allocated (not new funds)",t.creditsAllocatedMinor||0],["Credit allocation corrections",t.creditAllocationCorrectionsMinor||0],["Net credit movement",t.creditMovementMinor||0],["Charge corrections",t.chargeCorrectionsMinor],["Payment corrections (not refunds)",t.paymentCorrectionsMinor]])totals.append(text("p",label+": "+money(value)));
 for(const [method,value] of Object.entries(t.methods))totals.append(text("p","Payment method · "+method.replaceAll("_"," ")+": "+money(value)));
 totals.append(text("p","Displayed-page totals only · "+result.rows.length+" transactions"));
 if(!result.rows.length)list.append(text("p","No transactions posted for this page."));
 for(const row of result.rows){
  const card=document.createElement("article");card.className="finance-entry";
  const label=row.type==="post_charge"?"Charge":row.type==="record_payment"?"Payment recorded":row.type==="apply_credit"?"Credit allocated":row.originalType==="apply_credit"?"Credit allocation correction":row.originalType==="record_payment"?"Payment correction":"Charge correction";
  card.append(text("strong",label+" · "+money(row.amountMinor)),text("p",(row.studentName||"Student record unavailable")+" · "+(row.studentNumber||row.personId)),text("p",row.description),text("p","Operator: "+(row.actorName||"Staff record unavailable")+" · "+row.actorPersonId));
  if(row.creditDeltaMinor)card.append(text("p","Credit movement: "+money(row.creditDeltaMinor)));if(row.reference)card.append(text("p","Reference: "+row.reference));
  if(row.method||row.originalMethod)card.append(text("p","Method: "+(row.method||row.originalMethod).replaceAll("_"," ")));
  if(row.createdAt)card.append(text("p",new Date(row.createdAt).toLocaleString(undefined,{timeZone:result.timezone})));
  list.append(card);
 }
 el("financeJournalMore").hidden=!journalCursor;
}
async function loadJournal(next=false){
 const date=el("financeJournalDate").value;if(!date)throw Error("Select a posting date.");
 if(next&&(!journalCursor||journalDate!==date))throw Error("Reload the selected posting date.");
 const cursor=next?journalCursor:null;journalCursor=null;el("financeJournalMore").hidden=true;el("financeJournalRows").replaceChildren();el("financeJournalTotals").replaceChildren();
 const r=await api("daily_journal",{date,...(cursor?{cursor}:{})});
 if(r.date!==date||r.timezone!==journalZone)throw Error("School reporting timezone changed. Reload finance.");
 journalDate=date;journalCursor=r.nextCursor;renderJournal(r);
}
el("financeJournalForm").onsubmit=e=>{e.preventDefault();work(async()=>{await loadJournal();status("Daily posting journal loaded. Verify physical collections separately.");});};
el("financeJournalMore").onclick=()=>work(async()=>{await loadJournal(true);status("Next journal page loaded.");});
el("financeJournalDate").onchange=()=>{journalCursor=null;journalDate=null;el("financeJournalMore").hidden=true;el("financeJournalRows").replaceChildren();el("financeJournalTotals").replaceChildren();};
function renderQueue(){
 const list=el("financeQueue");if(!list)return;list.replaceChildren();
 if(!queue.length){list.append(text("p","No loaded pending requests."));return;}
 for(const item of queue){
  const card=document.createElement("article");card.className="finance-entry";
  card.append(text("strong",item.studentName+" · "+item.studentNumber),text("p","Entry #"+item.originalSequence+" · "+item.originalType.replaceAll("_"," ")+" · "+money(item.amountMinor)),text("p","Reason: "+item.reason));
  if(item.requestedAt)card.append(text("p",new Date(item.requestedAt).toLocaleString()));
  if(!item.canReview)card.append(text("p","Independent reviewer required."));
  const same=statement&&statement.personId===item.personId&&statement.yearId===item.yearId;
  if(!same){
   const open=text("button","Open account");open.type="button";open.className="finance-secondary";open.onclick=()=>work(async()=>{
    if(!years.some(y=>y.yearId===item.yearId))throw Error("Academic year is not available. Reload finance.");
    el("financeYear").value=item.yearId;resetBilling();clearAccount();await loadFees();student={personId:item.personId};await loadStatement();status("Account opened. Review the original transaction before deciding.");
   });card.append(open);
  }else if(item.canReview&&caps.approve){
   const approve=text("button","Review approval");approve.type="button";approve.onclick=()=>review("approve_reversal",{approvalId:item.approvalId},"Approve reversal of entry #"+item.originalSequence+" ("+money(item.amountMinor)+"). Reason: "+item.reason+". This is not a refund.");
   const reject=text("button","Reject request");reject.type="button";reject.className="finance-secondary";reject.onclick=()=>review("reject_reversal",{approvalId:item.approvalId},"Reject reversal of entry #"+item.originalSequence+" ("+money(item.amountMinor)+"). No ledger entry will be posted.");card.append(approve,reject);
  }
  list.append(card);
 }
 el("financeQueueMore").hidden=!queueCursor;
}
async function loadQueue(append=false){const r=await api("list_reversal_requests",append?{cursor:queueCursor}:{});queue=append?[...queue,...r.requests]:r.requests;queueCursor=r.nextCursor;renderQueue();}
el("financeLoadQueue").onclick=()=>work(async()=>{await loadQueue();status("Pending reversal requests loaded.");});
el("financeQueueMore").onclick=()=>work(async()=>{await loadQueue(true);status("More reversal requests loaded.");});
function review(action,args,description){
 const needed={post_charge:"billing",apply_credit:"billing",create_payment_plan:"billing",approve_payment_plan:"approve",reject_payment_plan:"approve",record_payment:"cashier",request_reversal:"request",approve_reversal:"approve",reject_reversal:"approve"}[action];if(!caps[needed]||(action==="record_payment"&&(!sessionReady||!cashierSession)))return;
 if(busy||!canPost||!statement||!student||!permitted())return;
 pending={action,args,personId:student.personId,yearId:yearId(),expectedRevision:statement.revision,requestId:crypto.randomUUID(),attempted:false};
 el("financeConfirmTitle").textContent=action==="request_reversal"?"Request reversal":action==="approve_reversal"?"Approve reversal":action==="reject_reversal"?"Reject reversal":action==="record_payment"?"Review payment":action==="apply_credit"?"Review credit allocation":action==="create_payment_plan"?"Create installment draft":action==="approve_payment_plan"?"Approve installment plan":action==="reject_payment_plan"?"Reject installment draft":"Review charge";
 el("financeConfirmDetails").textContent=student.name+" · "+statement.academicYear.name+" · "+description;
 const needsReason=["request_reversal","reject_reversal","reject_payment_plan"].includes(action);el("financeReasonLabel").hidden=!needsReason;el("financeReason").required=needsReason;el("financeReason").disabled=false;el("financeReason").value="";
 status("",false,"financeConfirmStatus");el("financeSubmit").textContent=action==="request_reversal"?"Submit request":action==="reject_reversal"?"Confirm rejection":"Confirm posting";el("financeConfirm").showModal();
}
function closeReview(){if(busy)return;pending=null;el("financeConfirm").close();el("financeConfirmDetails").textContent="";el("financeReason").value="";}
el("financeCancel").onclick=()=>{if(pending?.attempted){statement=null;el("financeAccount").hidden=true;status("Posting outcome may be uncertain. Find the student again and check the statement before another transaction.",true);}closeReview();controls();};
el("financeConfirm").addEventListener("cancel",e=>{e.preventDefault();el("financeCancel").click();});
el("financeConfirmForm").onsubmit=e=>{
 e.preventDefault();if(!pending||busy)return;
 const p=pending;
 if(!p.attempted&&["request_reversal","reject_reversal","reject_payment_plan"].includes(p.action)){p.args.reason=el("financeReason").value.trim();if(!p.args.reason)return;}
 p.attempted=true;el("financeReason").disabled=true;
 work(async()=>{
  status("Posting transaction…",false,"financeConfirmStatus");
  let result;
  try{result=await api(p.action,{...p.args,personId:p.personId,yearId:p.yearId,expectedRevision:p.expectedRevision,requestId:p.requestId});}
  catch(error){if(pending!==p)return;status((error?.message||"Posting not confirmed.")+" Retry with the same request, or cancel and inspect the statement before posting again.",true,"financeConfirmStatus");el("financeSubmit").textContent="Retry same request";return;}
  if(pending!==p||(p.action==="create_payment_plan"?result.planId!==p.requestId:["approve_payment_plan","reject_payment_plan"].includes(p.action)?result.planId!==p.args.planId:p.action==="reject_reversal"?result.approvalId!==p.args.approvalId:result.entryId!==p.requestId)||result.personId!==p.personId||result.yearId!==p.yearId)throw Error("Posting response could not be verified. Check the statement.");
  pending=null;el("financeConfirm").close();el("financeConfirmDetails").textContent="";el("financeReason").value="";el("financePayment").reset();el("financeApplyCredit").reset();
  statement=null;el("financeAccount").hidden=true;
  const planDecision=["create_payment_plan","approve_payment_plan","reject_payment_plan"].includes(p.action),decision=["request_reversal","reject_reversal","approve_reversal"].includes(p.action),message=planDecision?"Payment schedule "+result.status+"; no funds or charges changed.":p.action==="request_reversal"?"Reversal request saved; no balance changed.":p.action==="reject_reversal"?"Reversal request rejected; no balance changed.":result.replayed?"Existing transaction confirmed; no duplicate posted.":"Transaction recorded successfully.";
  status(message+" Refreshing…");
  try{await loadStatement();if(p.action==="record_payment"&&caps.cashier)await loadSession();if(decision&&caps.queue)await loadQueue();if(planDecision&&caps.queue)await loadPlanQueue();status(message);}
  catch(error){status(message+" Refresh failed. Reload before another action.",true);}
 },{target:"financeConfirmStatus"});
};
el("financeYear").onchange=()=>work(async()=>{resetBilling();clearAccount();await loadFees();status(yearId()?"Find a student to open the account.":"Select an academic year.");});
el("financeFind").onsubmit=e=>{e.preventDefault();work(async()=>{clearAccount();status("Finding official student record…");const r=await api("find_student",{studentNumber:el("financeNumber").value});if(!r.student){status("No matching student in this school. Check the official number.",true);return;}student=r.student;await loadStatement();status("Student account loaded.");});};
el("financeCreateFee").onsubmit=e=>{e.preventDefault();const f=e.currentTarget,data=new FormData(f);work(async()=>{const code=String(data.get("code")).trim(),name=String(data.get("name")).trim(),amountMinor=parseAmount(data.get("amount"));
 if(!window.confirm("Create immutable fee "+code+" · "+name+" ("+money(amountMinor)+")? No student will be billed automatically."))return;
 const year=yearId();await api("create_fee",{yearId:year,code,name,amountMinor});f.reset();await loadFees();status("Fee definition saved.");});};
el("financeCharge").onsubmit=e=>{e.preventDefault();const fee=fees.find(f=>f.feeId===e.currentTarget.elements.feeId.value);if(fee)review("post_charge",{feeId:fee.feeId},"Post "+fee.name+" for "+money(fee.amountMinor)+".");};
el("financePayment").onsubmit=e=>{e.preventDefault();try{const data=new FormData(e.currentTarget),amountMinor=parseAmount(data.get("amount")),method=String(data.get("method")),reference=String(data.get("reference")).trim();if(!reference)throw Error("Enter the verified receipt or reference number.");const applied=Math.min(amountMinor,statement.balanceMinor),excess=amountMinor-applied;review("record_payment",{amountMinor,method,reference,cashierSessionId:cashierSession.sessionId,...(excess?{allowExcess:true}:{})},"Record "+money(amountMinor)+" already received via "+method.replaceAll("_"," ")+", reference "+reference+". Apply "+money(applied)+" to outstanding charges"+(excess?" and preserve "+money(excess)+" as unapplied payment credit. Confirm only if the full amount was received.":"."));}catch(error){status(error.message,true);}};
el("financeApplyCredit").onsubmit=e=>{e.preventDefault();try{const data=new FormData(e.currentTarget),sourcePaymentId=String(data.get("sourcePaymentId")),amountMinor=parseAmount(data.get("amount")),lot=statement?.creditSources?.find(l=>l.sourcePaymentId===sourcePaymentId);if(!lot||amountMinor>lot.remainingMinor||amountMinor>statement.balanceMinor)throw Error("Allocation exceeds available credit or outstanding balance.");review("apply_credit",{sourcePaymentId,amountMinor},"Apply "+money(amountMinor)+" of existing credit from "+(lot.reference||sourcePaymentId)+". No new payment will be recorded.");}catch(error){status(error.message,true);}};
el("financeRefresh").onclick=()=>work(async()=>{await loadStatement();status("Statement refreshed.");});
el("financeMore").onclick=()=>work(async()=>{try{await loadStatement(true);status("Older transactions loaded.");}catch(error){statement=null;el("financeAccount").hidden=true;throw Error("Statement changed or older entries could not be loaded. Find the student again.");}});
picker=createTenantSchoolPicker({host:el("financeSchoolSwitcher"),status:el("financeStatus"),onBeforeChange:async()=>{if(busy||pending)throw Error("Finish or cancel the current transaction review before switching schools.");clear();},onReady:()=>{clear();if(!permitted()){status("Finance requires an authorized school membership. Platform preview and assistance are excluded.",true);return;}work(async()=>{const r=await api("setup");canPost=r.canPost===true;caps=r.capabilities||{};renderPortalPolicy(r.publicationPolicy||null);journalZone=r.timezone||null;el("financeOperatorStatus").hidden=canPost;el("financeOperatorStatus").textContent="Read-only financial oversight. Posting and approvals require explicitly assigned responsibilities and a linked active staff identity.";el("financeAccess").hidden=!caps.manage;el("financeAccountSearch").hidden=!caps.account;el("financeFees").hidden=!caps.account;el("financeSchedules").hidden=!caps.account;el("financeCreateFee").hidden=!caps.billing;el("financeCharge").hidden=!caps.billing;el("financePayment").hidden=!caps.cashier;el("financeJournal").hidden=!caps.journal;el("financeCashierSession").hidden=!caps.cashier;el("financeClosings").hidden=!caps.journal;el("financeApprovals").hidden=!caps.queue;el("financeJournalDate").value=r.postingDate||"";el("financeJournalDate").max=r.postingDate||"";el("financeJournalZone").textContent=journalZone?"School timezone: "+journalZone:"Configure the official school timezone before reviewing collections.";years=r.years;el("financeYear").append(option("","Choose academic year"));for(const y of years)el("financeYear").append(option(y.yearId,y.name+" · "+y.status));const active=years.filter(y=>y.status==="active");if(active.length===1)el("financeYear").value=active[0].yearId;el("financeWorkspace").hidden=false;if(caps.account)await loadFees();if(caps.cashier)await loadSession();status(caps.account?(yearId()?"Find a student to open the account.":"Select an academic year to continue."):"Finance responsibilities loaded.");});}});
auth.onAuthStateChanged(user=>{if(!user||picker.scope.current?.uid&&picker.scope.current.uid!==user.uid){picker.signOut();clear();status("Sign in again to access finance.");}});
picker.load().catch(error=>status(error?.message||"School access could not be verified.",true));
