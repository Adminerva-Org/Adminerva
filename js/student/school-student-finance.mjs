import {app,auth} from "../core/firebase-core.js?v=1.3.0";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
import {createTenantSchoolPicker} from "../core/tenant-school-picker.mjs?v=4.0.1";
const api=httpsCallable(getFunctions(app,"asia-southeast1"),"schoolStudentFinance");
const el=id=>document.getElementById(id),money=n=>new Intl.NumberFormat("en-PH",{style:"currency",currency:"PHP"}).format(n/100);
const status=message=>{el("studentFinanceStatus").textContent=message;};
const node=(tag,text)=>{const n=document.createElement(tag);n.textContent=String(text);return n;};
let picker,epoch=0,statement=null,years=[],busy=false;
function admitted(){const c=picker?.scope.current;return c&&!c.platformOverride&&c.roles.includes("student")&&c.uid===auth.currentUser?.uid;}
function clearStatement(){el("studentFinancePlan").hidden=true;el("studentFinancePlanRows").replaceChildren();statement=null;el("studentFinanceBalance").hidden=true;el("studentFinanceHistory").hidden=true;el("studentFinanceAmount").textContent="";el("studentFinanceCredit").textContent="";el("studentFinanceYearLabel").textContent="";el("studentFinanceRows").replaceChildren();el("studentFinanceMore").hidden=true;}
function clear(){epoch++;busy=false;years=[];clearStatement();el("studentFinanceYear").replaceChildren();el("studentFinanceWorkspace").hidden=true;controls();}
function controls(){el("studentFinanceYear").disabled=busy||!years.length;el("studentFinanceReload").disabled=busy;el("studentFinanceMore").disabled=busy||!statement?.nextBefore;}
async function request(action,data,run){
 if(!admitted())throw Error("Verified student access is required.");
 const lease=picker.scope.lease(),r=(await api({schoolId:lease.schoolId,action,...data})).data;picker.scope.assertLease(lease);
 if(run!==epoch||auth.currentUser?.uid!==lease.uid||r.schoolId!==lease.schoolId)throw Error("School access changed.");
 return r;
}
function row(entry){
 const card=node("article","");card.className="finance-entry";
 const title=node("strong",entry.description),delta=node("p",money(entry.amountMinor));
 card.append(title,delta,node("p","Balance after transaction: "+money(entry.balanceMinor)));
 if(entry.creditDeltaMinor||entry.type==="record_payment")card.append(node("p","Receivable change: "+money(entry.deltaMinor)+" · Credit change: "+money(entry.creditDeltaMinor||0)));if(entry.createdAt)card.append(node("p",new Date(entry.createdAt).toLocaleString("en-PH")));
 return card;
}
async function loadStatement(run,append=false){
 const yearId=el("studentFinanceYear").value;if(!years.some(y=>y.yearId===yearId)){clearStatement();return;}
 const prior=statement;if(!append)clearStatement();
 const r=await request("my_statement",{yearId,...(append&&prior?{beforeSequence:prior.nextBefore,expectedRevision:prior.revision}:{})},run);
 if(r.yearId!==yearId||r.enabled!==true||r.currency!=="PHP")throw Error("Statement scope changed.");
 statement=r;const plan=r.paymentPlan,planRows=el("studentFinancePlanRows");planRows.replaceChildren();el("studentFinancePlan").hidden=!plan;if(plan){planRows.append(node("p",plan.status==="review_required"?"Your school needs to review this schedule because the account changed. Contact Finance for updated due dates.":"Applied: "+money(plan.appliedMinor)+" · Remaining: "+money(plan.remainingMinor)+" · Overdue: "+money(plan.overdueMinor)));if(plan.status!=="review_required"){const list=node("ul","");list.className="finance-list";for(const t of plan.rows)list.append(node("li",t.dueDate+" · "+(t.kind==="down_payment"?"Down payment":"Installment")+" · "+money(t.amountMinor)+" · "+t.status.replaceAll("_"," ")+" · remaining "+money(t.outstandingMinor)));planRows.append(list);}}el("studentFinanceBalance").hidden=false;el("studentFinanceHistory").hidden=false;el("studentFinanceAmount").textContent=money(r.balanceMinor);el("studentFinanceCredit").textContent=money(r.creditMinor||0);el("studentFinanceYearLabel").textContent=r.academicYear.name;
 const list=el("studentFinanceRows");if(!append)list.replaceChildren();
 if(!r.entries.length&&!append)list.append(node("p","No charges or payments have been posted for this year."));
 for(const entry of r.entries)list.append(row(entry));el("studentFinanceMore").hidden=!r.nextBefore;status("Statement loaded. Contact the school Finance office about any discrepancy.");
}
async function work(fn){if(busy)return;const run=++epoch;busy=true;controls();try{await fn(run);}catch(error){if(run===epoch){clearStatement();status(error?.code==="functions/permission-denied"?"Financial statements are unavailable for your account. Contact your school.":"Could not load the statement. Refresh and try again.");}}finally{if(run===epoch){busy=false;controls();}}}
function refresh(){clear();if(!admitted()){status("A verified student membership is required.");return;}void work(async run=>{
 status("Loading your financial account…");const r=await request("my_finance_setup",{},run);if(!r.enabled){status("Your school has not enabled student financial statements.");return;}
 years=r.years;const select=el("studentFinanceYear");for(const y of years){const o=node("option",y.name+(y.status==="active"?" · current":""));o.value=y.yearId;select.append(o);}el("studentFinanceWorkspace").hidden=false;
 if(!years.length){status("No official registration or financial history is available yet.");return;}await loadStatement(run);
 });}
el("studentFinanceReload").onclick=()=>{if(picker.scope.current)refresh();else picker.load().catch(()=>status("School access is unavailable."));};
el("studentFinanceYear").onchange=()=>void work(run=>loadStatement(run));
el("studentFinanceMore").onclick=()=>void work(run=>loadStatement(run,true));
picker=createTenantSchoolPicker({host:el("studentFinanceSchool"),status:el("studentFinanceStatus"),onBeforeChange:async()=>clear(),onReady:refresh});
auth.onAuthStateChanged(user=>{if(!user||picker.scope.current?.uid&&picker.scope.current.uid!==user.uid){picker.signOut();clear();status("Sign in again to view your financial account.");}});
picker.load().catch(()=>status("School access could not be verified."));
