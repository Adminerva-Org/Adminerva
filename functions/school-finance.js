"use strict";
// School-scoped student receivables subledger. No card data, payment initiation,
// general ledger, official tax receipt or automatic enrollment side effect.
const {createHash}=require("node:crypto");
const {FieldValue,FieldPath,Timestamp}=require("firebase-admin/firestore");
const {getSchoolContext,TenantAccessError}=require("./tenant-access.js");
const CURRENCY="PHP", MAX_AMOUNT=1000000000, MAX_BALANCE=1000000000000;
const METHODS=["cash","bank_transfer","ewallet","cheque_cleared","other_verified"], MAX_SESSION_PAYMENTS=200;
const FINANCE_ROLES=["billing","cashier","approver","reconciler","auditor"];
function responsibilities(member){return member?.roles?.includes("finance")&&Array.isArray(member.financeResponsibilities)?FINANCE_ROLES.filter(r=>member.financeResponsibilities.includes(r)):[];}
function permissions(member){const roles=responsibilities(member),admin=member?.roles?.includes("school_admin")===true;return {manage:admin,account:admin||roles.some(r=>["billing","cashier","approver","auditor"].includes(r)),billing:roles.includes("billing"),cashier:roles.includes("cashier"),request:roles.some(r=>["billing","cashier"].includes(r)),approve:roles.includes("approver"),journal:admin||roles.some(r=>["reconciler","auditor"].includes(r)),reconcile:roles.includes("reconciler"),queue:admin||roles.some(r=>["approver","auditor"].includes(r))};}
function deny(code,message){throw new TenantAccessError(code,message);}
function id(value,label="Identifier"){if(typeof value!=="string"||!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value))deny("invalid-argument",label+" is invalid.");return value;}
function str(value,label,max=120){if(typeof value!=="string"||!value.trim()||value.trim().length>max||/[\x00-\x1f\x7f]/.test(value))deny("invalid-argument",label+" is required and must be valid.");return value.trim();}
function amount(value){if(!Number.isSafeInteger(value)||value<1||value>MAX_AMOUNT)deny("invalid-argument","Enter a positive amount in whole centavos within the transaction limit.");return value;}
function cashCount(value){if(!Number.isSafeInteger(value)||value<0||value>MAX_BALANCE)deny("invalid-argument","Enter a nonnegative amount in whole centavos.");return value;}
function operation(value){if(typeof value!=="string"||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value))deny("invalid-argument","A valid transaction request ID is required.");return value.toLowerCase();}
function key(...parts){return createHash("sha256").update(JSON.stringify(parts)).digest("hex");}
function scoped(doc,schoolId){return doc.exists&&doc.data().schoolId===schoolId;}
function authority(school,member,schoolId){if(!scoped(member,schoolId)||member.data().status!=="active"||!Array.isArray(member.data().roles)||!member.data().roles.some(r=>r==="school_admin"||r==="finance")||!school.exists||!["active","pilot"].includes(school.data().state))deny("permission-denied","An active School Administrator or Finance membership is required.");}
function accountState(doc,schoolId,personId,yearId){
 if(!doc.exists)return {balanceMinor:0,creditMinor:0,revision:0};
 const row=doc.data();
 if(row.schoolId!==schoolId||row.personId!==personId||row.yearId!==yearId||row.currency!==CURRENCY||!Number.isSafeInteger(row.balanceMinor)||row.balanceMinor<0||row.balanceMinor>MAX_BALANCE||!Number.isSafeInteger(row.revision)||row.revision<1)deny("data-loss","Student account integrity requires review.");
 return {balanceMinor:row.balanceMinor,creditMinor:checkedCredit(row.creditMinor),revision:row.revision};
}
function nextBalance(balance,delta){const next=balance+delta;if(!Number.isSafeInteger(next)||next<0||next>MAX_BALANCE)deny("failed-precondition","This transaction would create a negative balance or exceed the supported limit. Review the account first.");return next;}
function checkedCredit(value){const v=value===undefined?0:value;if(!Number.isSafeInteger(v)||v<0||v>MAX_BALANCE)deny("data-loss","Student credit integrity requires review.");return v;}
function creditDeltaOf(row){const v=row.creditDeltaMinor===undefined?0:row.creditDeltaMinor;if(!Number.isSafeInteger(v)||Math.abs(v)>MAX_AMOUNT)deny("data-loss","Credit movement integrity requires review.");return v;}
function paymentSplit(balance,gross,allowExcess=false){amount(gross);if(!Number.isSafeInteger(balance)||balance<0||balance>MAX_BALANCE)deny("data-loss","Invalid receivable balance.");const appliedMinor=Math.min(balance,gross),unappliedMinor=gross-appliedMinor;if(unappliedMinor&&!allowExcess)deny("failed-precondition","Payment exceeds outstanding balance. Explicitly review the excess as unapplied credit.");return {appliedMinor,unappliedMinor};}
function verifyEntry(doc,schoolId,accountId,personId,yearId){
 const row=doc.data(),d=row.deltaMinor,cd=creditDeltaOf(row),a=row.amountMinor;
 const valid=Number.isSafeInteger(d)&&Number.isSafeInteger(a)&&a>0&&a<=MAX_AMOUNT&&(
  row.type==="post_charge"?d===a&&cd===0:
  row.type==="record_payment"?d<=0&&cd>=0&&-d+cd===a:
  row.type==="apply_credit"?d===-a&&cd===-a:
  row.type==="reverse_entry"?((d>0&&cd<=0&&d-cd===a)||(d===0&&cd===-a)||(d===-a&&cd===0)||(d===a&&cd===a)):false);
 if(row.schoolId!==schoolId||row.accountId!==accountId||row.personId!==personId||row.yearId!==yearId||row.currency!==CURRENCY||!Number.isSafeInteger(row.sequence)||row.sequence<1||!valid||!Number.isSafeInteger(row.balanceMinor)||row.balanceMinor<0||row.balanceMinor>MAX_BALANCE)deny("data-loss","Ledger entry integrity requires review.");
 const creditMinor=checkedCredit(row.creditMinor);if(creditMinor-cd<0||creditMinor-cd>MAX_BALANCE||row.balanceMinor-d<0||row.balanceMinor-d>MAX_BALANCE)deny("data-loss","Ledger opening balance is inconsistent.");
 return {...row,creditMinor,creditDeltaMinor:cd};
}
function presentEntry(doc){const row=doc.data();return {entryId:doc.id,sequence:row.sequence,type:row.type,description:row.description,amountMinor:row.amountMinor,deltaMinor:row.deltaMinor,balanceMinor:row.balanceMinor,creditMinor:checkedCredit(row.creditMinor),creditDeltaMinor:creditDeltaOf(row),reference:row.reference||null,method:row.method||null,cashierSessionId:row.cashierSessionId||null,sourcePaymentId:row.sourcePaymentId||null,reversesEntryId:row.reversesEntryId||null,createdAt:row.createdAt?.toMillis?.()||null};}
async function creditLot(tx,accountRef,schoolId,accountId,personId,yearId,sourcePaymentId){
 const lotRef=accountRef.collection("credit_lots").doc(operation(sourcePaymentId)),sourceRef=accountRef.collection("entries").doc(sourcePaymentId);
 const [lot,source]=await Promise.all([tx.get(lotRef),tx.get(sourceRef)]);
 if(!lot.exists||!source.exists)deny("not-found","Payment credit source is unavailable.");
 const l=lot.data(),e=verifyEntry(source,schoolId,accountId,personId,yearId);
 if(!scoped(lot,schoolId)||l.accountId!==accountId||l.personId!==personId||l.yearId!==yearId||l.sourcePaymentId!==sourcePaymentId||e.type!=="record_payment"||e.creditDeltaMinor<=0||l.originalMinor!==e.creditDeltaMinor||!Number.isSafeInteger(l.remainingMinor)||l.remainingMinor<0||l.remainingMinor>l.originalMinor||!["available","allocated","reversed"].includes(l.status)||(l.status==="available")!==(l.remainingMinor>0))deny("data-loss","Receipt credit source is inconsistent.");
 return {...l,ref:lotRef,reference:e.reference||"",createdAt:e.createdAt?.toMillis?.()||null};
}
async function availableCredits(tx,accountRef,schoolId,accountId,personId,yearId,state){
 const snap=await tx.get(accountRef.collection("credit_lots").where("status","==","available").limit(101));
 if(snap.size>100)deny("resource-exhausted","Too many open credit sources. Contact school Finance.");
 const lots=await Promise.all(snap.docs.map(d=>creditLot(tx,accountRef,schoolId,accountId,personId,yearId,d.id)));
 if(lots.reduce((sum,l)=>sum+l.remainingMinor,0)!==state.creditMinor)deny("data-loss","Available receipt credit does not match the account.");
 return lots.map(l=>({sourcePaymentId:l.sourcePaymentId,originalMinor:l.originalMinor,remainingMinor:l.remainingMinor,reference:l.reference,createdAt:l.createdAt}));
}
function checkedDate(value){if(typeof value!=="string"||!/^20[0-9]{2}-[0-9]{2}-[0-9]{2}$/.test(value))deny("invalid-argument","Select a posting date in YYYY-MM-DD format.");const date=new Date(value+"T00:00:00.000Z");if(!Number.isFinite(date.getTime())||date.toISOString().slice(0,10)!==value)deny("invalid-argument","Posting date is invalid.");return value;}
function localDate(timeZone,now=new Date()){try{const parts=new Intl.DateTimeFormat("en-CA",{timeZone,year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(now);const p=Object.fromEntries(parts.map(x=>[x.type,x.value]));return p.year+"-"+p.month+"-"+p.day;}catch{deny("failed-precondition","Configure a valid school timezone before reviewing collections.");}}
function dayBounds(value,timeZone){
 const day=checkedDate(value),midnight=Date.parse(day+"T00:00:00Z"),next=new Date(midnight+86400000).toISOString().slice(0,10);
 // Find the first instant of each local day, including 23/25-hour DST days.
 const boundary=(target,center)=>{let lo=center-36*3600000,hi=center+36*3600000;while(lo<hi){const mid=Math.floor((lo+hi)/2);if(localDate(timeZone,new Date(mid))<target)lo=mid+1;else hi=mid;}return lo;};
 const start=boundary(day,midnight),end=boundary(next,midnight+86400000);
 if(localDate(timeZone,new Date(start))!==day||end<=start)deny("failed-precondition","This local posting date is not supported in the selected timezone.");
 return {start,end};
}
function journalTotals(rows){const totals={chargesMinor:0,paymentsMinor:0,creditsAllocatedMinor:0,creditAllocationCorrectionsMinor:0,creditMovementMinor:0,chargeCorrectionsMinor:0,paymentCorrectionsMinor:0,methods:{}};for(const row of rows){totals.creditMovementMinor+=row.creditDeltaMinor||0;if(row.type==="apply_credit")totals.creditsAllocatedMinor+=row.amountMinor;else if(row.originalType==="apply_credit")totals.creditAllocationCorrectionsMinor+=row.amountMinor;else if(row.type==="post_charge")totals.chargesMinor+=row.amountMinor;else if(row.type==="record_payment"){totals.paymentsMinor+=row.amountMinor;totals.methods[row.method]=(totals.methods[row.method]||0)+row.amountMinor;}else if(row.originalType==="post_charge")totals.chargeCorrectionsMinor+=row.amountMinor;else if(row.originalType==="record_payment")totals.paymentCorrectionsMinor+=row.amountMinor;else deny("data-loss","Journal reversal classification is inconsistent.");}return totals;}
// Plans schedule an existing receivable; they never post a charge or collect money.
function installmentTerms(total,{downPaymentMinor=0,downPaymentDate=null,installmentCount,firstDueDate}){
 if(!Number.isSafeInteger(total)||total<=0||total>MAX_BALANCE||!Number.isSafeInteger(downPaymentMinor)||downPaymentMinor<0||downPaymentMinor>=total||!Number.isInteger(installmentCount)||installmentCount<1||installmentCount>24||total-downPaymentMinor<installmentCount)deny("invalid-argument","Choose positive installment amounts, up to 24 monthly installments, with an optional smaller down payment.");
 const first=checkedDate(firstDueDate),rows=[];
 if(downPaymentMinor){const dueDate=checkedDate(downPaymentDate);if(dueDate>=first)deny("invalid-argument","Down payment date must precede the first monthly installment.");rows.push({kind:"down_payment",dueDate,amountMinor:downPaymentMinor});}
 else if(downPaymentDate)deny("invalid-argument","A down payment date requires a down payment amount.");
 const [y,m,d]=first.split("-").map(Number),remaining=total-downPaymentMinor,base=Math.floor(remaining/installmentCount),extra=remaining%installmentCount;
 for(let n=0;n<installmentCount;n++){const month=new Date(Date.UTC(y,m-1+n,1)),year=month.getUTCFullYear(),monthIndex=month.getUTCMonth(),day=Math.min(d,new Date(Date.UTC(year,monthIndex+1,0)).getUTCDate()),dueDate=checkedDate(new Date(Date.UTC(year,monthIndex,day)).toISOString().slice(0,10));rows.push({kind:"installment",dueDate,amountMinor:base+(n<extra?1:0)});}
 return rows;
}
function installmentProgress(terms,applied,today){
 checkedDate(today);if(!Number.isSafeInteger(applied)||applied<0)deny("data-loss","Plan payment progress is invalid.");
 let left=applied,overdueMinor=0,remainingMinor=0;
 const rows=terms.map(t=>{const paidMinor=Math.min(t.amountMinor,left);left-=paidMinor;const outstandingMinor=t.amountMinor-paidMinor;remainingMinor+=outstandingMinor;const status=!outstandingMinor?"paid":t.dueDate<today?"overdue":t.dueDate===today?"due_today":paidMinor?"partial":"upcoming";if(status==="overdue")overdueMinor+=outstandingMinor;return {...t,paidMinor,outstandingMinor,status};});
 if(left)deny("data-loss","Plan payment exceeds its scheduled amount.");
 return {rows,appliedMinor:applied,remainingMinor,overdueMinor,nextDue:rows.find(t=>t.outstandingMinor>0)||null};
}
function planPointer(doc,schoolId,accountId,personId,yearId){
 if(!doc.exists)return {revision:0,activePlanId:null,pendingPlanId:null};
 const p=doc.data();if(!scoped(doc,schoolId)||p.accountId!==accountId||p.personId!==personId||p.yearId!==yearId||!Number.isSafeInteger(p.revision)||p.revision<1||!(p.activePlanId===null||typeof p.activePlanId==="string")||!(p.pendingPlanId===null||typeof p.pendingPlanId==="string")||(p.activePlanId&&p.activePlanId===p.pendingPlanId))deny("data-loss","Payment plan pointer requires review.");
 return {revision:p.revision,activePlanId:p.activePlanId?operation(p.activePlanId):null,pendingPlanId:p.pendingPlanId?operation(p.pendingPlanId):null};
}
function checkedPlan(doc,schoolId,accountId,personId,yearId,status){
 if(!scoped(doc,schoolId))deny("data-loss","Payment plan is missing.");
 const p=doc.data();if(p.accountId!==accountId||p.personId!==personId||p.yearId!==yearId||p.currency!==CURRENCY||p.status!==status||!Number.isSafeInteger(p.baselineRevision)||p.baselineRevision<1||!Number.isSafeInteger(p.baselineBalanceMinor)||p.baselineBalanceMinor<1||p.baselineBalanceMinor>MAX_BALANCE||!Array.isArray(p.terms)||p.terms.length<1||p.terms.length>25||!p.createdByUid||!p.createdByPersonId||typeof p.timezone!=="string"||!p.timezone||status==="active"&&(!p.approvedByUid||!p.approvedByPersonId||p.approvedByUid===p.createdByUid||p.approvedByPersonId===p.createdByPersonId))deny("data-loss","Payment plan scope or authorization requires review.");
 const canonical=installmentTerms(p.baselineBalanceMinor,p.schedule);if(JSON.stringify(canonical.map(t=>[t.kind,t.dueDate,t.amountMinor]))!==JSON.stringify(p.terms.map(t=>[t.kind,t.dueDate,t.amountMinor])))deny("data-loss","Payment plan terms are inconsistent.");
 return {...p,planId:doc.id,terms:canonical};
}
async function planContext(tx,db,schoolId,accountId,personId,yearId){
 const root="schools/"+schoolId+"/",accountRef=db.doc(root+"finance_student_accounts/"+accountId),pointerRef=accountRef.collection("payment_plan_control").doc("current"),pointer=planPointer(await tx.get(pointerRef),schoolId,accountId,personId,yearId);
 const refFor=planId=>db.doc(root+"finance_payment_plans/"+operation(planId));
 const [active,pending]=await Promise.all([pointer.activePlanId?tx.get(refFor(pointer.activePlanId)):null,pointer.pendingPlanId?tx.get(refFor(pointer.pendingPlanId)):null]);
 return {pointer,pointerRef,refFor,active:active?checkedPlan(active,schoolId,accountId,personId,yearId,"active"):null,pending:pending?checkedPlan(pending,schoolId,accountId,personId,yearId,"draft"):null};
}
function planView(p){return {planId:p.planId,baselineRevision:p.baselineRevision,scheduledMinor:p.baselineBalanceMinor,timezone:p.timezone,terms:p.terms};}
async function activePlanProgress(tx,accountRef,schoolId,accountId,personId,yearId,p,state){
 const base=planView(p),today=localDate(p.timezone);
 if(p.baselineRevision>state.revision)deny("data-loss","Plan baseline exceeds account revision.");
 const count=state.revision-p.baselineRevision;
 if(count>500)return {...base,status:"review_required",reviewReason:"history_limit",today};
 const snap=await tx.get(accountRef.collection("entries").where("sequence",">=",p.baselineRevision).orderBy("sequence").limit(502));
 if(snap.size!==count+1)deny("data-loss","Payment plan ledger evidence is incomplete.");
 let balance=p.baselineBalanceMinor,credit=null,changed=false;
 for(let i=0;i<snap.docs.length;i++){
  const e=verifyEntry(snap.docs[i],schoolId,accountId,personId,yearId);
  if(e.sequence!==p.baselineRevision+i)deny("data-loss","Payment plan ledger sequence is inconsistent.");
  if(i===0){if(e.balanceMinor!==balance)deny("data-loss","Payment plan baseline differs from ledger.");credit=e.creditMinor;continue;}
  if(e.balanceMinor-e.deltaMinor!==balance||e.creditMinor-e.creditDeltaMinor!==credit)deny("data-loss","Payment plan ledger movement is inconsistent.");
  balance=e.balanceMinor;credit=e.creditMinor;
  if(e.type==="post_charge")changed=true;
  else if(e.type==="reverse_entry"){const orig=await tx.get(accountRef.collection("entries").doc(operation(e.reversesEntryId)));if(!orig.exists)deny("data-loss","Payment plan correction source is missing.");const o=verifyEntry(orig,schoolId,accountId,personId,yearId);if(o.deltaMinor!==-e.deltaMinor||o.creditDeltaMinor!==-e.creditDeltaMinor||o.amountMinor!==e.amountMinor)deny("data-loss","Payment plan correction evidence is inconsistent.");if(o.type==="post_charge"||o.sequence<=p.baselineRevision&&e.deltaMinor!==0)changed=true;}
 }
 if(balance!==state.balanceMinor||credit!==state.creditMinor)deny("data-loss","Payment plan ledger head differs from account.");
 if(changed||balance>p.baselineBalanceMinor)return {...base,status:"review_required",reviewReason:changed?"charges_changed":"prior_payment_corrected",today};
 const progress=installmentProgress(p.terms,p.baselineBalanceMinor-balance,today);
 return {...base,...progress,status:balance===0?"settled":"active",today};
}
async function paymentPlanSummary(tx,db,schoolId,accountRef,accountId,personId,yearId,state,staff){
 const ctx=await planContext(tx,db,schoolId,accountId,personId,yearId),active=ctx.active?await activePlanProgress(tx,accountRef,schoolId,accountId,personId,yearId,ctx.active,state):null;
 return staff?{revision:ctx.pointer.revision,active,pending:ctx.pending?{...planView(ctx.pending),createdByPersonId:ctx.pending.createdByPersonId,createdByUid:ctx.pending.createdByUid,reason:ctx.pending.reason,stale:ctx.pending.baselineRevision!==state.revision||ctx.pending.baselineBalanceMinor!==state.balanceMinor}:null}:active;
}
async function readStatement({tx,db,schoolId,personId,yearId,input,includeCreditSources=false}){
 const root="schools/"+schoolId+"/",accountId=key(personId,yearId),accountRef=db.doc(root+"finance_student_accounts/"+accountId),personRef=db.doc(root+"people/"+personId),yearRef=db.doc(root+"academic_years/"+yearId);
   const [person,year,account]=await Promise.all([tx.get(personRef),tx.get(yearRef),tx.get(accountRef)]);
   if(!scoped(person,schoolId)||person.data().kind!=="student")deny("not-found","Student not found in this school.");
   if(!scoped(year,schoolId))deny("failed-precondition","Select a valid academic year.");
   const student={personId,name:person.data().displayName||"Student",studentNumber:person.data().studentNumber||"",status:person.data().status||"unknown"},academicYear={yearId,name:year.data().name||yearId,status:year.data().status},state=accountState(account,schoolId,personId,yearId);
   let query=accountRef.collection("entries").orderBy("sequence","desc");
   if(input.beforeSequence!==undefined){if(!Number.isSafeInteger(input.beforeSequence)||input.beforeSequence<1||input.beforeSequence>state.revision||input.expectedRevision!==state.revision)deny("failed-precondition","Statement changed. Reload from the first page.");query=query.startAfter(input.beforeSequence);}
   const snapshot=await tx.get(query.limit(51)),entries=snapshot.docs.slice(0,50).map(d=>{verifyEntry(d,schoolId,accountId,personId,yearId);return presentEntry(d);});
   const start=input.beforeSequence!==undefined?input.beforeSequence-1:state.revision;
   if(entries.length!==Math.min(start,50)||entries.some((entry,i)=>entry.sequence!==start-i||(i>0&&(entries[i-1].balanceMinor-entries[i-1].deltaMinor!==entry.balanceMinor||entries[i-1].creditMinor-entries[i-1].creditDeltaMinor!==entry.creditMinor))||(entry.sequence===1&&(entry.balanceMinor!==entry.deltaMinor||entry.creditMinor!==entry.creditDeltaMinor)))||(!input.beforeSequence&&state.revision>0&&(entries[0]?.balanceMinor!==state.balanceMinor||entries[0]?.creditMinor!==state.creditMinor)))deny("data-loss","Ledger statement and balance are inconsistent.");
   const creditSources=includeCreditSources||state.creditMinor>0?await availableCredits(tx,accountRef,schoolId,accountId,personId,yearId,state):undefined;
   const paymentPlan=await paymentPlanSummary(tx,db,schoolId,accountRef,accountId,personId,yearId,state,includeCreditSources);
   return {schoolId,personId,yearId,student,academicYear,currency:CURRENCY,...state,entries,paymentPlan,...(includeCreditSources?{creditSources}:{}),nextBefore:snapshot.size>50?entries[entries.length-1].sequence:null};

}
function portalPolicy(doc,schoolId){
 if(!doc.exists)return {studentStatementsEnabled:false,revision:0};
 const p=doc.data();if(!scoped(doc,schoolId)||typeof p.studentStatementsEnabled!=="boolean"||!Number.isSafeInteger(p.revision)||p.revision<1)deny("data-loss","Finance publication policy requires review.");
 return {studentStatementsEnabled:p.studentStatementsEnabled,revision:p.revision};
}
// Deliberately omit staff identity, bank/payment references, session IDs and internal reversal reasons.
function studentEntry(entry){return {entryId:entry.entryId,sequence:entry.sequence,type:entry.type,description:entry.type==="reverse_entry"?"Account correction":entry.type==="record_payment"?"Payment recorded":entry.description,amountMinor:entry.amountMinor,deltaMinor:entry.deltaMinor,balanceMinor:entry.balanceMinor,creditMinor:entry.creditMinor||0,creditDeltaMinor:entry.creditDeltaMinor||0,createdAt:entry.createdAt,reversesEntryId:entry.reversesEntryId};}
function createStudentFinanceService({db}){
 return async request=>{
  const input=request.data||{};
  if(!["my_finance_setup","my_statement"].includes(input.action)||Object.hasOwn(input,"personId")||Object.hasOwn(input,"accountId")||Object.hasOwn(input,"studentUid"))deny("invalid-argument","Only your own financial statement can be requested.");
  const ctx=await getSchoolContext({db,request,schoolId:input.schoolId,roles:["student"]});
  if(ctx.platformOverride)deny("permission-denied","Platform role preview cannot access student finance.");
  const schoolId=ctx.schoolId,root="schools/"+schoolId+"/",ref=path=>db.doc(root+path),col=path=>db.collection(root+path);
  return db.runTransaction(async tx=>{
   const [school,member,platform,policyDoc]=await Promise.all([tx.get(db.doc("platform_schools/"+schoolId)),tx.get(ref("memberships/"+ctx.uid)),tx.get(db.doc("platform_admins/"+ctx.uid)),tx.get(ref("configuration/finance"))]);
   if(!school.exists||!["active","pilot"].includes(school.data().state)||!scoped(member,schoolId)||member.data().status!=="active"||!Array.isArray(member.data().roles)||!member.data().roles.includes("student")||platform.exists&&platform.data().status==="active"&&platform.data().role==="platform_admin")deny("permission-denied","Your school student access has changed.");
   const personId=id(member.data().personId,"Linked student"),person=await tx.get(ref("people/"+personId));
   if(!scoped(person,schoolId)||person.data().kind!=="student"||person.data().status!=="active"||person.data().authUid!==ctx.uid||person.data().mergedIntoPersonId)deny("permission-denied","Your linked student identity requires school review.");
   const policy=portalPolicy(policyDoc,schoolId);
   if(!policy.studentStatementsEnabled){if(input.action==="my_finance_setup")return {schoolId,enabled:false,currency:CURRENCY,years:[]};deny("permission-denied","Your school has not enabled student financial statements.");}
   const [registrations,accounts]=await Promise.all([tx.get(col("student_registrations").where("personId","==",personId).limit(101)),tx.get(col("finance_student_accounts").where("personId","==",personId).limit(101))]);
   if(registrations.size>100||accounts.size>100)deny("resource-exhausted","Your finance history requires school review.");
   const years=new Set();
   for(const d of registrations.docs){const p=d.data();if(!scoped(d,schoolId)||p.personId!==personId)deny("data-loss","Student registration scope mismatch.");if(!["cancelled","void","draft"].includes(p.status))years.add(id(p.yearId,"Academic year"));}
   for(const d of accounts.docs){const p=d.data(),y=id(p.yearId,"Academic year");if(d.id!==key(personId,y))deny("data-loss","Student account ownership is inconsistent.");accountState(d,schoolId,personId,y);years.add(y);}
   if(input.action==="my_finance_setup"){
    const list=[];for(const yearId of years){const y=await tx.get(ref("academic_years/"+yearId));if(!scoped(y,schoolId))deny("data-loss","Academic year history requires review.");list.push({yearId,name:y.data().name||yearId,status:y.data().status});}
    return {schoolId,enabled:true,currency:CURRENCY,studentName:person.data().displayName||"Student",years:list.sort((a,b)=>Number(b.status==="active")-Number(a.status==="active")||b.name.localeCompare(a.name))};
   }
   const yearId=id(input.yearId,"Academic year");if(!years.has(yearId))deny("not-found","No registration or financial account in that academic year.");
   const statement=await readStatement({tx,db,schoolId,personId,yearId,input});
   return {schoolId,yearId,academicYear:statement.academicYear,currency:CURRENCY,balanceMinor:statement.balanceMinor,creditMinor:statement.creditMinor,paymentPlan:statement.paymentPlan,revision:statement.revision,entries:statement.entries.map(studentEntry),nextBefore:statement.nextBefore,enabled:true};
  });
 };
}
function createSchoolFinanceService({db}){
 return async request=>{
  const input=request.data||{},ctx=await getSchoolContext({db,request,schoolId:input.schoolId,roles:["school_admin","finance"]});
  if(ctx.platformOverride)deny("permission-denied","Platform role preview and assistance cannot access private finance records.");
  const schoolId=ctx.schoolId,root="schools/"+schoolId+"/",ref=path=>db.doc(root+path),col=path=>db.collection(root+path);
  const schoolRef=db.doc("platform_schools/"+schoolId),memberRef=ref("memberships/"+ctx.uid),platformRef=db.doc("platform_admins/"+ctx.uid);
  async function requireAuthority(read){const [school,member,platform]=await Promise.all([read(schoolRef),read(memberRef),read(platformRef)]);authority(school,member,schoolId);if(platform.exists&&platform.data().status==="active"&&platform.data().role==="platform_admin")deny("permission-denied","Platform authority cannot operate school finance.");return member.data();}
  const actionPermission={find_student:"account",statement:"account",list_fees:"account",create_fee:"billing",post_charge:"billing",apply_credit:"billing",create_payment_plan:"billing",approve_payment_plan:"approve",reject_payment_plan:"approve",list_payment_plan_requests:"queue",record_payment:"cashier",request_reversal:"request",approve_reversal:"approve",reject_reversal:"approve",list_reversal_requests:"queue",daily_journal:"journal",find_finance_staff:"manage",set_student_statement_policy:"manage",set_finance_responsibilities:"manage",current_cashier_session:"cashier",open_cashier_session:"cashier",close_cashier_session:"cashier",list_cashier_closings:"journal",review_cashier_closing:"reconcile",list_fee_schedules:"account",list_billing_targets:"account",create_fee_schedule:"billing",approve_fee_schedule:"approve",preview_bulk_billing:"billing",post_bulk_billing:"billing"};
  const atomic=fn=>db.runTransaction(async tx=>{const member=await requireAuthority(r=>tx.get(r));const capability=actionPermission[input.action];if(capability&&!permissions(member)[capability])deny("permission-denied","This financial responsibility is not assigned to your membership.");if(!member.roles.includes("school_admin"))await operator(tx,member);return fn(tx,member);});
  async function operator(tx,member){const personId=member.personId;if(typeof personId!=="string"||!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(personId))deny("permission-denied","Financial mutations require a verified staff person linked to this membership.");const person=await tx.get(ref("people/"+personId));if(!scoped(person,schoolId)||person.data().kind!=="staff"||person.data().status!=="active"||person.data().authUid!==ctx.uid||person.data().mergedIntoPersonId)deny("permission-denied","The linked financial operator identity requires review.");return personId;}
  function independent(a,personId){return Boolean(personId&&a.requestedByPersonId&&a.originalActorPersonId&&ctx.uid!==a.requestedByUid&&ctx.uid!==a.originalActorUid&&personId!==a.requestedByPersonId&&personId!==a.originalActorPersonId);}
  function checkedPerson(doc,write=false){
   if(!scoped(doc,schoolId)||doc.data().kind!=="student")deny("not-found","Student not found in this school.");
   if(write&&doc.data().mergedIntoPersonId)deny("failed-precondition","This identity has been merged. Finance reconciliation is required.");
   return {personId:doc.id,name:doc.data().displayName||"Student",studentNumber:doc.data().studentNumber||"",status:doc.data().status||"unknown"};
  }
  function checkedYear(doc,active=false){if(!scoped(doc,schoolId)||(active&&doc.data().status!=="active"))deny("failed-precondition","Select a valid "+(active?"active ":"")+"academic year.");return {yearId:doc.id,name:doc.data().name||doc.id,status:doc.data().status};}
  async function schoolTimezone(tx){const profile=await tx.get(ref("configuration/profile"));if(!scoped(profile,schoolId)||typeof profile.data().timezone!=="string"||!profile.data().timezone) return null;localDate(profile.data().timezone);return profile.data().timezone;}
  if(input.action==="setup")return atomic(async (tx,member)=>{
   let linked=false;try{await operator(tx,member);linked=true;}catch(error){if(error.code!=="permission-denied")throw error;}
   const capabilities=permissions(member);for(const name of ["manage","billing","cashier","request","approve","reconcile"])capabilities[name]=capabilities[name]&&linked;const canPost=capabilities.billing||capabilities.cashier||capabilities.request||capabilities.approve;
   const timezone=await schoolTimezone(tx),years=await tx.get(col("academic_years").limit(101));
   const publicationPolicy=capabilities.manage?portalPolicy(await tx.get(ref("configuration/finance")),schoolId):null;if(years.size>100)deny("resource-exhausted","Academic year list exceeds the supported limit.");
   return {schoolId,currency:CURRENCY,canPost,capabilities,publicationPolicy,responsibilities:responsibilities(member),timezone,postingDate:timezone?localDate(timezone):null,years:years.docs.filter(d=>scoped(d,schoolId)).map(d=>checkedYear(d))};
  });
  if(input.action==="set_student_statement_policy"){
   if(typeof input.enabled!=="boolean"||!Number.isSafeInteger(input.expectedRevision)||input.expectedRevision<0)deny("invalid-argument","Review the current statement publication policy.");
   const reason=str(input.reason,"Publication authorization reason",300),policyRef=ref("configuration/finance");
   return atomic(async(tx,member)=>{
    const actorPersonId=await operator(tx,member),doc=await tx.get(policyRef),prior=portalPolicy(doc,schoolId);
    if(prior.revision!==input.expectedRevision)deny("failed-precondition","Statement publication policy changed. Reload before saving.");
    if(prior.studentStatementsEnabled===input.enabled)return {schoolId,publicationPolicy:prior,unchanged:true};
    const revision=prior.revision+1,now=FieldValue.serverTimestamp(),publicationPolicy={studentStatementsEnabled:input.enabled,revision};
    tx.set(policyRef,{schoolId,...publicationPolicy,updatedAt:now,updatedByUid:ctx.uid,updatedByPersonId:actorPersonId},{merge:true});
    tx.create(col("directory_audit").doc(),{schoolId,actorUid:ctx.uid,actorPersonId,action:"student_finance_publication_changed",before:prior,after:publicationPolicy,reason,createdAt:now});
    return {schoolId,publicationPolicy};
   });
  }
  function sessionView(doc){const s=doc.data();if(!scoped(doc,schoolId)||!["open","submitted","reviewed"].includes(s.status)||!Number.isSafeInteger(s.revision)||s.revision<1||!s.cashierPersonId||!s.cashierUid||!s.methods||typeof s.methods!=="object"||!Number.isSafeInteger(s.paymentCount)||s.paymentCount<0||!Number.isSafeInteger(s.openingFloatMinor)||s.openingFloatMinor<0||s.openingFloatMinor>MAX_BALANCE||METHODS.some(m=>!Number.isSafeInteger(s.methods[m])||s.methods[m]<0||s.methods[m]>MAX_BALANCE))deny("data-loss","Cashier session integrity requires review.");
   const expectedCashMinor=s.openingFloatMinor+s.methods.cash;if(!Number.isSafeInteger(expectedCashMinor)||expectedCashMinor>MAX_BALANCE)deny("data-loss","Cashier cash total is invalid.");
   return {sessionId:doc.id,cashierPersonId:s.cashierPersonId,status:s.status,revision:s.revision,openingFloatMinor:s.openingFloatMinor,expectedCashMinor,methods:s.methods,paymentCount:s.paymentCount,timezone:s.timezone,openedAt:s.openedAt?.toMillis?.()||null,closedAt:s.closedAt?.toMillis?.()||null,countedCashMinor:s.countedCashMinor??null,varianceMinor:s.varianceMinor??null,varianceReason:s.varianceReason||null,reviewOutcome:s.reviewOutcome||null,reviewReason:s.reviewReason||null,reviewedAt:s.reviewedAt?.toMillis?.()||null};
  }
  async function currentSession(tx,personId){const register=ref("finance_cashier_registers/"+personId),pointer=await tx.get(register);if(!pointer.exists)return {register,pointer,session:null,view:null};const p=pointer.data();if(!scoped(pointer,schoolId)||p.cashierPersonId!==personId)deny("data-loss","Cashier register integrity requires review.");if(!p.sessionId)return {register,pointer,session:null,view:null};const session=await tx.get(ref("finance_cashier_sessions/"+operation(p.sessionId)));if(!session.exists)deny("data-loss","Cashier session is missing.");const view=sessionView(session);if(view.status!=="open"||view.cashierPersonId!==personId||session.data().cashierUid!==ctx.uid)deny("failed-precondition","The current cashier session requires independent recovery.");return {register,pointer,session,view};}
  async function verifySessionCollections(tx,v){
   if(v.paymentCount>MAX_SESSION_PAYMENTS)deny("resource-exhausted","Session exceeds the supported reconciliation limit.");
   const q=col("finance_transaction_journal").where("cashierSessionId","==",v.sessionId).limit(MAX_SESSION_PAYMENTS+1),pointers=await tx.get(q);
   if(pointers.size!==v.paymentCount)deny("data-loss","Cashier payment count does not match the journal.");
   const totals=Object.fromEntries(METHODS.map(m=>[m,0]));
   const refs=pointers.docs.map(d=>{const j=d.data();if(!scoped(d,schoolId)||j.type!=="record_payment"||j.accountId!==key(j.personId,j.yearId)||d.id!==key(j.accountId,j.entryId))deny("data-loss","Cashier journal pointer is invalid.");return ref("finance_student_accounts/"+j.accountId+"/entries/"+operation(j.entryId));});
   const entries=refs.length?await tx.getAll(...refs):[];
   for(let i=0;i<entries.length;i++){const doc=entries[i],j=pointers.docs[i].data();if(!doc.exists)deny("data-loss","Cashier payment entry is missing.");const e=verifyEntry(doc,schoolId,j.accountId,j.personId,j.yearId);if(e.type!=="record_payment"||e.cashierSessionId!==v.sessionId||e.actorPersonId!==v.cashierPersonId||!METHODS.includes(e.method)||!e.createdAt?.isEqual?.(j.postedAt))deny("data-loss","Cashier payment evidence does not match its session.");totals[e.method]+=e.amountMinor;}
   if(METHODS.some(m=>totals[m]!==v.methods[m]))deny("data-loss","Cashier collection totals do not match the immutable payment entries.");
  }
  if(input.action==="current_cashier_session")return atomic(async(tx,member)=>{const actor=await operator(tx,member),current=await currentSession(tx,actor);return {schoolId,session:current.view};});
  if(input.action==="open_cashier_session"){
   const sessionId=operation(input.requestId),openingFloatMinor=cashCount(input.openingFloatMinor);if(openingFloatMinor>MAX_AMOUNT)deny("invalid-argument","Opening float exceeds supported limit.");
   return atomic(async(tx,member)=>{
    const actor=await operator(tx,member),sessionRef=ref("finance_cashier_sessions/"+sessionId),prior=await tx.get(sessionRef);
    if(prior.exists){const v=sessionView(prior);if(v.cashierPersonId!==actor||prior.data().cashierUid!==ctx.uid||v.openingFloatMinor!==openingFloatMinor)deny("already-exists","Session request ID was reused.");return {schoolId,session:v,replayed:true};}
    const timezone=await schoolTimezone(tx);if(!timezone)deny("failed-precondition","Configure the official school timezone before opening a cashier session.");
    const current=await currentSession(tx,actor);if(current.view)deny("failed-precondition","Close the existing cashier session before opening another.");
    const now=FieldValue.serverTimestamp(),methods=Object.fromEntries(METHODS.map(m=>[m,0]));
    tx.create(sessionRef,{schoolId,cashierPersonId:actor,cashierUid:ctx.uid,timezone,openingFloatMinor,methods,paymentCount:0,status:"open",revision:1,openedAt:now});
    tx.set(current.register,{schoolId,cashierPersonId:actor,sessionId,updatedAt:now});
    return {schoolId,session:{sessionId,cashierPersonId:actor,status:"open",revision:1,timezone,openingFloatMinor,expectedCashMinor:openingFloatMinor,methods,paymentCount:0},replayed:false};
   });
  }
  if(input.action==="close_cashier_session"){
   const sessionId=operation(input.sessionId),countedCashMinor=cashCount(input.countedCashMinor),closeId=operation(input.requestId),expectedRevision=input.expectedRevision,reason=typeof input.reason==="string"?input.reason.trim():"";
   if(reason.length>300||/[\x00-\x1f\x7f]/.test(reason))deny("invalid-argument","Enter a valid discrepancy reason.");
   return atomic(async(tx,member)=>{
    const actor=await operator(tx,member),sessionRef=ref("finance_cashier_sessions/"+sessionId),doc=await tx.get(sessionRef);
    if(!doc.exists)deny("not-found","Cashier session not found.");
    const v=sessionView(doc);if(v.cashierPersonId!==actor||doc.data().cashierUid!==ctx.uid)deny("permission-denied","Only the original cashier may submit this closing.");
    if(v.status!=="open"){if(doc.data().closeId===closeId&&v.countedCashMinor===countedCashMinor&&(v.varianceReason||"")===reason)return {schoolId,session:v,replayed:true};deny("failed-precondition","Session has already been closed.");}
    const current=await currentSession(tx,actor);if(current.view?.sessionId!==sessionId||v.revision!==expectedRevision)deny("failed-precondition","Session changed. Refresh expected collections before counting and submitting.");
    await verifySessionCollections(tx,v);
    const varianceMinor=countedCashMinor-v.expectedCashMinor;if(varianceMinor!==0&&!reason)deny("invalid-argument","Explain the difference between expected and counted cash.");
    const now=FieldValue.serverTimestamp(),revision=v.revision+1;
    tx.update(sessionRef,{status:"submitted",revision,closeId,countedCashMinor,varianceMinor,varianceReason:reason||null,closedAt:now});
    tx.update(current.register,{sessionId:null,updatedAt:now});
    return {schoolId,session:{...v,status:"submitted",revision,countedCashMinor,varianceMinor,varianceReason:reason||null},replayed:false};
   });
  }
  if(input.action==="list_cashier_closings")return atomic(async(tx,member)=>{
   let q=col("finance_cashier_sessions").where("status","in",["submitted","reviewed"]).orderBy(FieldPath.documentId());if(input.cursor!==undefined)q=q.startAfter(operation(input.cursor));
   const snap=await tx.get(q.limit(51));const rows=await Promise.all(snap.docs.slice(0,50).map(async d=>{const v=sessionView(d),p=await tx.get(ref("people/"+id(v.cashierPersonId,"Cashier ID")));return {...v,cashierName:scoped(p,schoolId)&&p.data().kind==="staff"?p.data().displayName||"Staff member":null,canReview:permissions(member).reconcile&&v.status==="submitted"&&d.data().cashierUid!==ctx.uid&&v.cashierPersonId!==member.personId};}));
   return {schoolId,rows,nextCursor:snap.size>50?rows[rows.length-1].sessionId:null};
  });
  if(input.action==="review_cashier_closing"){
   const sessionId=operation(input.sessionId),reviewId=operation(input.requestId),outcome=input.outcome,reason=typeof input.reason==="string"?input.reason.trim():"";
   if(!["matched","discrepancy_open"].includes(outcome)||reason.length>300||/[\x00-\x1f\x7f]/.test(reason)||outcome==="discrepancy_open"&&!reason)deny("invalid-argument","Choose a review result and explain any unresolved discrepancy.");
   return atomic(async(tx,member)=>{
    const actor=await operator(tx,member),sessionRef=ref("finance_cashier_sessions/"+sessionId),doc=await tx.get(sessionRef);if(!doc.exists)deny("not-found","Closing not found.");const v=sessionView(doc);
    if(v.cashierPersonId===actor||doc.data().cashierUid===ctx.uid)deny("permission-denied","A different staff person must review the closing.");
    if(v.status==="reviewed"&&doc.data().reviewId===reviewId&&doc.data().reviewedByPersonId===actor&&doc.data().reviewedByUid===ctx.uid&&v.reviewOutcome===outcome&&(v.reviewReason||"")===reason)return {schoolId,session:v,replayed:true};
    if(v.status!=="submitted"||v.revision!==input.expectedRevision)deny("failed-precondition","Closing changed. Reload before reviewing.");
    if(!Number.isSafeInteger(v.varianceMinor)||!Number.isSafeInteger(v.countedCashMinor)||v.countedCashMinor-v.expectedCashMinor!==v.varianceMinor)deny("data-loss","Closing count is inconsistent.");
    await verifySessionCollections(tx,v);
    if(v.varianceMinor!==0&&outcome==="matched")deny("failed-precondition","A nonzero cash discrepancy cannot be marked matched.");
    const revision=v.revision+1;tx.update(sessionRef,{status:"reviewed",revision,reviewId,reviewOutcome:outcome,reviewReason:reason||null,reviewedByUid:ctx.uid,reviewedByPersonId:actor,reviewedAt:FieldValue.serverTimestamp()});
    return {schoolId,session:{...v,status:"reviewed",revision,reviewOutcome:outcome,reviewReason:reason||null},replayed:false};
   });
  }
  if(input.action==="find_finance_staff"||input.action==="set_finance_responsibilities"){
   const personId=id(input.staffPersonId,"Staff person ID");
   return atomic(async (tx,member)=>{
    const actorPersonId=await operator(tx,member),person=await tx.get(ref("people/"+personId));
    if(!scoped(person,schoolId)||person.data().kind!=="staff"||person.data().status!=="active"||person.data().mergedIntoPersonId||!person.data().authUid)deny("not-found","Select an active, linked staff person in this school.");
    const targetUid=id(person.data().authUid,"Staff login"),targetRef=ref("memberships/"+targetUid),indexRef=db.doc("platform_users/"+targetUid+"/memberships/"+schoolId);
    const [target,platform]=await Promise.all([tx.get(targetRef),tx.get(db.doc("platform_admins/"+targetUid))]);
    if(!scoped(target,schoolId)||target.data().status!=="active"||target.data().personId!==personId||!Array.isArray(target.data().roles)||target.data().roles.includes("student")||!target.data().roles.some(r=>["school_admin","teacher","registrar","finance"].includes(r)))deny("failed-precondition","An active matching staff membership is required. Use People & Access first.");
    if(platform.exists&&platform.data().status==="active"&&platform.data().role==="platform_admin")deny("permission-denied","Platform administrator accounts cannot receive school finance responsibilities.");
    const prior=target.data(),revision=Number(prior.revision)||1,previous=responsibilities(prior);
    if(input.action==="find_finance_staff")return {schoolId,staff:{personId,name:person.data().displayName||"Staff member",revision,responsibilities:previous,self:targetUid===ctx.uid||personId===actorPersonId}};
    if(targetUid===ctx.uid||personId===actorPersonId)deny("permission-denied","Another School Administrator must assign or change your own finance responsibilities.");
    if(!Number.isSafeInteger(input.expectedRevision)||input.expectedRevision!==revision)deny("failed-precondition","Staff membership changed. Reload before assigning responsibilities.");
    if(!Array.isArray(input.responsibilities)||input.responsibilities.length>FINANCE_ROLES.length||new Set(input.responsibilities).size!==input.responsibilities.length||input.responsibilities.some(r=>!FINANCE_ROLES.includes(r)))deny("invalid-argument","Select valid finance responsibilities.");
    const next=FINANCE_ROLES.filter(r=>input.responsibilities.includes(r)),reason=str(input.reason,"Authorization reason",300);
    if(JSON.stringify(previous)===JSON.stringify(next))return {schoolId,staff:{personId,name:person.data().displayName||"Staff member",revision,responsibilities:next,self:false},unchanged:true};
    const roles=prior.roles.filter(r=>r!=="finance");if(next.length||!roles.length)roles.push("finance");
    const now=FieldValue.serverTimestamp(),newRevision=revision+1;
    tx.update(targetRef,{roles,financeResponsibilities:next,revision:newRevision,updatedAt:now,updatedByUid:ctx.uid});
    tx.set(indexRef,{schoolId,status:"active",roles,revision:newRevision,updatedAt:now},{merge:true});
    tx.create(col("directory_audit").doc(),{schoolId,actorUid:ctx.uid,actorPersonId,targetUid,personId,action:"finance_responsibilities_changed",before:previous,after:next,reason,revision:newRevision,createdAt:now});
    return {schoolId,staff:{personId,name:person.data().displayName||"Staff member",revision:newRevision,responsibilities:next,self:false}};
   });
  }
  if(input.action==="find_student")return atomic(async tx=>{
   const number=str(input.studentNumber,"Student number",80),snapshot=await tx.get(col("people").where("studentNumber","==",number).limit(11));
   if(snapshot.size>10)deny("failed-precondition","Student number requires Registrar review.");
   const matches=snapshot.docs.filter(d=>scoped(d,schoolId)&&d.data().kind==="student"&&!d.data().mergedIntoPersonId);
   if(matches.length>1)deny("failed-precondition","Student number is ambiguous. Resolve it with the Registrar.");
   return {schoolId,student:matches.length?checkedPerson(matches[0]):null};
  });
  if(input.action==="daily_journal")return atomic(async tx=>{
   const timezone=await schoolTimezone(tx);if(!timezone)deny("failed-precondition","Set the school's official timezone before reviewing daily collections.");
   const day=checkedDate(input.date);if(day>localDate(timezone))deny("invalid-argument","Posting date cannot be in the future.");
   const {start,end}=dayBounds(day,timezone);
   let q=col("finance_transaction_journal").where("postedAt",">=",Timestamp.fromMillis(start)).where("postedAt","<",Timestamp.fromMillis(end)).orderBy("postedAt").orderBy(FieldPath.documentId());
   if(input.cursor!==undefined){const cur=input.cursor;if(!cur||typeof cur.id!=="string"||!/^([a-f0-9]{64})$/.test(cur.id)||!Number.isSafeInteger(cur.seconds)||!Number.isInteger(cur.nanoseconds)||cur.nanoseconds<0||cur.nanoseconds>=1000000000)deny("invalid-argument","Invalid journal cursor.");const stamp=new Timestamp(cur.seconds,cur.nanoseconds);if(stamp.toMillis()<start||stamp.toMillis()>=end)deny("invalid-argument","Journal cursor is outside this date.");q=q.startAfter(stamp,cur.id);}
   const snapshot=await tx.get(q.limit(51)),pointers=snapshot.docs.slice(0,50),identities=new Map();
   function identity(personId){const key=id(personId,"Journal person ID");if(!identities.has(key))identities.set(key,tx.get(ref("people/"+key)));return identities.get(key);}
   const rows=await Promise.all(pointers.map(async pointer=>{
    const j=pointer.data();if(!scoped(pointer,schoolId)||j.accountId!==key(j.personId,j.yearId)||pointer.id!==key(j.accountId,j.entryId))deny("data-loss","Journal pointer ownership mismatch.");
    const account=ref("finance_student_accounts/"+j.accountId),entry=await tx.get(account.collection("entries").doc(operation(j.entryId)));
    if(!entry.exists)deny("data-loss","A journal transaction is missing.");
    const e=verifyEntry(entry,schoolId,j.accountId,j.personId,j.yearId);
    if(!e.createdAt?.isEqual?.(j.postedAt)||e.type!==j.type)deny("data-loss","Journal timestamp or transaction type mismatch.");
    let originalType=null,originalMethod=null;
    if(e.type==="reverse_entry"){const original=await tx.get(account.collection("entries").doc(operation(e.reversesEntryId)));if(!original.exists)deny("data-loss","Original reversal transaction is missing.");const originalRow=verifyEntry(original,schoolId,j.accountId,j.personId,j.yearId);if(originalRow.deltaMinor!==-e.deltaMinor||originalRow.creditDeltaMinor!==-e.creditDeltaMinor||originalRow.amountMinor!==e.amountMinor||!["post_charge","record_payment","apply_credit"].includes(originalRow.type))deny("data-loss","Journal reversal does not match original transaction.");originalType=originalRow.type;originalMethod=originalRow.method||null;}
    if(e.type==="record_payment"&&!["cash","bank_transfer","ewallet","cheque_cleared","other_verified"].includes(e.method))deny("data-loss","Journal payment method is invalid.");
    const [person,actor]=await Promise.all([identity(j.personId),identity(e.actorPersonId)]);
    const studentName=scoped(person,schoolId)&&person.data().kind==="student"?person.data().displayName||"Student":null,studentNumber=studentName?person.data().studentNumber||"":"";
    const actorName=scoped(actor,schoolId)&&actor.data().kind==="staff"?actor.data().displayName||"Staff member":null;
    return {...presentEntry(entry),personId:j.personId,yearId:j.yearId,studentName,studentNumber,originalType,originalMethod,actorPersonId:e.actorPersonId,actorName};
   }));
   const last=pointers[pointers.length-1],stamp=last?.data().postedAt;
   return {schoolId,date:day,timezone,rows,pageTotals:journalTotals(rows),nextCursor:snapshot.size>50?{id:last.id,seconds:stamp.seconds,nanoseconds:stamp.nanoseconds}:null,completePageOnly:true};
  });
  if(input.action==="list_reversal_requests")return atomic(async (tx,member)=>{
   let reviewerPersonId=null;try{reviewerPersonId=await operator(tx,member);}catch(error){if(error.code!=="permission-denied")throw error;}
   let q=col("finance_reversal_requests").where("status","==","pending").orderBy(FieldPath.documentId());
   if(input.cursor!==undefined)q=q.startAfter(operation(input.cursor));
   const snap=await tx.get(q.limit(51));
   const requests=snap.docs.slice(0,50).map(d=>{const row=d.data();if(!scoped(d,schoolId)||row.status!=="pending"||row.accountId!==key(row.personId,row.yearId))deny("data-loss","Reversal request scope mismatch.");return {approvalId:d.id,personId:row.personId,yearId:row.yearId,studentName:row.studentName,studentNumber:row.studentNumber,entryId:row.entryId,originalSequence:row.originalSequence,amountMinor:row.amountMinor,originalType:row.originalType,reason:row.reason,requestedAt:row.requestedAt?.toMillis?.()||null,canReview:permissions(member).approve&&independent(row,reviewerPersonId)};});
   return {schoolId,requests,nextCursor:snap.size>50?requests[requests.length-1].approvalId:null};
  });
  if(input.action==="list_payment_plan_requests")return atomic(async(tx,member)=>{
   let q=col("finance_payment_plans").where("status","==","draft").orderBy(FieldPath.documentId());if(input.cursor!==undefined)q=q.startAfter(operation(input.cursor));
   const snap=await tx.get(q.limit(51)),rows=[];
   for(const d of snap.docs.slice(0,50)){const p=d.data(),personId=id(p.personId,"Student"),yearId=id(p.yearId,"Academic year"),accountId=key(personId,yearId),plan=checkedPlan(d,schoolId,accountId,personId,yearId,"draft"),pc=await planContext(tx,db,schoolId,accountId,personId,yearId);if(pc.pointer.pendingPlanId!==d.id)deny("data-loss","Pending plan pointer does not match review queue.");const person=checkedPerson(await tx.get(ref("people/"+personId)));rows.push({planId:d.id,personId,yearId,studentName:person.name,studentNumber:person.studentNumber,scheduledMinor:plan.baselineBalanceMinor});}
   return {schoolId,rows,nextCursor:snap.size>50?rows.at(-1).planId:null};
  });
  const yearId=id(input.yearId,"Academic year");
  // A schedule binds one immutable fee to the official program/grade/year.
  // Posting uses the same account, fee claim, journal and append-only entries as individual charges.
  const BULK_PAGE=20;
  function checkedSchedule(doc){if(!scoped(doc,schoolId))deny("not-found","Fee schedule not found.");const s=doc.data();if(s.yearId!==yearId||s.currency!==CURRENCY||!["draft","approved"].includes(s.status)||!Number.isSafeInteger(s.revision)||s.revision<1||doc.id!==key(yearId,s.programId,s.gradeLevel,s.feeId)||!s.createdByPersonId)deny("data-loss","Fee schedule integrity requires review.");return {...s,scheduleId:doc.id};}
  function scheduleView(s,member){return {scheduleId:s.scheduleId,yearId:s.yearId,programId:s.programId,gradeLevel:s.gradeLevel,feeId:s.feeId,feeName:s.feeName,amountMinor:s.amountMinor,status:s.status,revision:s.revision,canApprove:permissions(member).approve&&s.status==="draft"&&s.createdByUid!==ctx.uid&&s.createdByPersonId!==member.personId};}
  async function scheduleFee(tx,s){const fee=await tx.get(ref("finance_fee_definitions/"+id(s.feeId,"Fee")));if(!scoped(fee,schoolId)||fee.data().yearId!==yearId||fee.data().currency!==CURRENCY||fee.data().amountMinor!==s.amountMinor||fee.data().name!==s.feeName)deny("data-loss","Schedule fee no longer matches its definition.");return fee.data();}
  if(input.action==="list_billing_targets")return atomic(async tx=>{
   checkedYear(await tx.get(ref("academic_years/"+yearId)));
   const registrations=await tx.get(col("student_registrations").where("schoolId","==",schoolId).where("yearId","==",yearId).where("status","==","active").select("schoolId","yearId","status","programId","gradeLevel").limit(5001));
   if(registrations.size>5000)deny("resource-exhausted","School registration count exceeds the supported billing target discovery limit.");
   const targets=new Map();for(const d of registrations.docs){const p=d.data();if(!scoped(d,schoolId)||p.yearId!==yearId||p.status!=="active")deny("data-loss","Registration scope mismatch.");if(typeof p.gradeLevel!=="string"||!p.gradeLevel.trim()||!p.programId)continue;const programId=id(p.programId,"Program");const k=key(programId,p.gradeLevel);if(!targets.has(k))targets.set(k,{programId,gradeLevel:p.gradeLevel,registrationCount:0});targets.get(k).registrationCount++;}
   const programs=new Map();for(const t of targets.values())if(!programs.has(t.programId)){const p=await tx.get(ref("academic_programs/"+t.programId));programs.set(t.programId,scoped(p,schoolId)&&p.data().status==="active"?p.data().name||p.id:null);}
   return {schoolId,yearId,targets:[...targets.values()].filter(t=>programs.get(t.programId)).map(t=>({...t,programName:programs.get(t.programId)})).sort((a,b)=>a.programName.localeCompare(b.programName)||a.gradeLevel.localeCompare(b.gradeLevel,undefined,{numeric:true}))};
  });
  if(input.action==="list_fee_schedules")return atomic(async(tx,member)=>{
   checkedYear(await tx.get(ref("academic_years/"+yearId)));
   const snap=await tx.get(col("finance_fee_schedules").where("yearId","==",yearId).limit(201));if(snap.size>200)deny("resource-exhausted","Fee schedule list exceeds the supported limit.");
   return {schoolId,yearId,schedules:snap.docs.map(d=>scheduleView(checkedSchedule(d),member))};
  });
  if(input.action==="create_fee_schedule"){
   const programId=id(input.programId,"Program"),gradeLevel=str(input.gradeLevel,"Official grade level",80),feeId=id(input.feeId,"Fee"),scheduleId=key(yearId,programId,gradeLevel,feeId),scheduleRef=ref("finance_fee_schedules/"+scheduleId);
   return atomic(async(tx,member)=>{
    const actor=await operator(tx,member),[year,fee,program,prior]=await Promise.all([tx.get(ref("academic_years/"+yearId)),tx.get(ref("finance_fee_definitions/"+feeId)),tx.get(ref("academic_programs/"+programId)),tx.get(scheduleRef)]);checkedYear(year,true);
    if(!scoped(fee,schoolId)||fee.data().yearId!==yearId||fee.data().currency!==CURRENCY)deny("not-found","Choose a fee from this academic year.");
    if(!scoped(program,schoolId)||program.data().status!=="active")deny("failed-precondition","Choose an active official academic program.");
    const sample=await tx.get(col("student_registrations").where("schoolId","==",schoolId).where("yearId","==",yearId).where("status","==","active").where("programId","==",programId).where("gradeLevel","==",gradeLevel).limit(1));
    if(sample.empty)deny("failed-precondition","No active official registration matches this program and grade. Check Registrar placement.");
    if(prior.exists){const s=checkedSchedule(prior);await scheduleFee(tx,s);return {schoolId,schedule:scheduleView(s,member),replayed:true};}
    const existing=await tx.get(col("finance_fee_schedules").where("yearId","==",yearId).limit(200));if(existing.size>=200)deny("resource-exhausted","Fee schedule catalog is full.");
    const s={schoolId,yearId,programId,gradeLevel,feeId,feeName:fee.data().name,amountMinor:amount(fee.data().amountMinor),currency:CURRENCY,status:"draft",revision:1,createdByUid:ctx.uid,createdByPersonId:actor};
    tx.create(scheduleRef,{...s,createdAt:FieldValue.serverTimestamp()});return {schoolId,schedule:scheduleView({...s,scheduleId},member),replayed:false};
   });
  }
  if(input.action==="approve_fee_schedule"){
   const scheduleId=id(input.scheduleId,"Schedule"),scheduleRef=ref("finance_fee_schedules/"+scheduleId);
   return atomic(async(tx,member)=>{
    const actor=await operator(tx,member),[doc,year]=await Promise.all([tx.get(scheduleRef),tx.get(ref("academic_years/"+yearId))]);checkedYear(year,true);const s=checkedSchedule(doc);await scheduleFee(tx,s);
    if(s.createdByUid===ctx.uid||s.createdByPersonId===actor)deny("permission-denied","A different authorized approver must approve this fee schedule.");
    if(s.status==="approved"&&s.approvedByUid===ctx.uid&&s.approvedByPersonId===actor&&s.revision===input.expectedRevision+1)return {schoolId,schedule:scheduleView(s,member),replayed:true};
    if(s.status!=="draft"||s.revision!==input.expectedRevision)deny("failed-precondition","Fee schedule changed. Reload before approval.");
    const revision=s.revision+1;tx.update(scheduleRef,{status:"approved",revision,approvedByUid:ctx.uid,approvedByPersonId:actor,approvedAt:FieldValue.serverTimestamp()});return {schoolId,schedule:scheduleView({...s,status:"approved",revision},member),replayed:false};
   });
  }
  if(input.action==="preview_bulk_billing"||input.action==="post_bulk_billing"){
   const scheduleId=id(input.scheduleId,"Schedule"),cursor=input.cursor==null?null:id(input.cursor,"Registration cursor"),posting=input.action==="post_bulk_billing",requestId=posting?operation(input.requestId):null;
   if(posting&&(typeof input.previewHash!=="string"||!/^([a-f0-9]{64})$/.test(input.previewHash)))deny("invalid-argument","Review a current billing preview before posting.");
   return atomic(async(tx,member)=>{
    const actor=await operator(tx,member),scheduleRef=ref("finance_fee_schedules/"+scheduleId),batchRef=posting?ref("finance_billing_batches/"+requestId):null;
    const fingerprint=posting?key(scheduleId,yearId,cursor,input.previewHash,ctx.uid,actor):null;
    if(posting){const prior=await tx.get(batchRef);if(prior.exists){const p=prior.data();if(!scoped(prior,schoolId)||p.fingerprint!==fingerprint)deny("already-exists","Billing request was reused with different details.");return {schoolId,...p.result,replayed:true};}}
    const [doc,year]=await Promise.all([tx.get(scheduleRef),tx.get(ref("academic_years/"+yearId))]);checkedYear(year,true);const s=checkedSchedule(doc);if(s.status!=="approved"||!s.approvedByPersonId)deny("failed-precondition","An independent approver must approve the fee schedule first.");const feeData=await scheduleFee(tx,s);
    let q=col("student_registrations").where("schoolId","==",schoolId).where("yearId","==",yearId).where("status","==","active").where("programId","==",s.programId).where("gradeLevel","==",s.gradeLevel).orderBy(FieldPath.documentId());if(cursor)q=q.startAfter(cursor);
    const snap=await tx.get(q.limit(BULK_PAGE+1)),page=snap.docs.slice(0,BULK_PAGE),seen=new Set(),items=[];
    for(const reg of page){
     const p=reg.data(),personId=id(p.personId,"Registered person"),accountId=key(personId,yearId),accountRef=ref("finance_student_accounts/"+accountId),claimRef=accountRef.collection("claims").doc(key("fee",s.feeId)),entryRef=posting?accountRef.collection("entries").doc(requestId):null;
     if(!scoped(reg,schoolId)||p.yearId!==yearId||p.status!=="active"||p.programId!==s.programId||p.gradeLevel!==s.gradeLevel)deny("data-loss","Official registration scope mismatch.");
     const [person,account,claim,latest]=await Promise.all([tx.get(ref("people/"+personId)),tx.get(accountRef),tx.get(claimRef),tx.get(accountRef.collection("entries").orderBy("sequence","desc").limit(1))]);
     const student=checkedPerson(person),state=accountState(account,schoolId,personId,yearId),last=latest.docs[0];if(state.creditMinor)await availableCredits(tx,accountRef,schoolId,accountId,personId,yearId,state);if(last)verifyEntry(last,schoolId,accountId,personId,yearId);
     if((!state.revision&&last)||(state.revision&&(!last||last.data().sequence!==state.revision||last.data().balanceMinor!==state.balanceMinor||checkedCredit(last.data().creditMinor)!==state.creditMinor)))deny("data-loss","Student ledger head is inconsistent.");
     let disposition="eligible";
     if(person.data().status!=="active"||person.data().mergedIntoPersonId)disposition="identity_review";
     else if(seen.has(personId))disposition="duplicate_registration";
     else if(claim.exists){const cl=claim.data();if(!scoped(claim,schoolId)||cl.accountId!==accountId||cl.personId!==personId||cl.yearId!==yearId||cl.type!=="post_charge")deny("data-loss","Fee claim is inconsistent.");const existing=await tx.get(accountRef.collection("entries").doc(operation(cl.entryId)));if(!existing.exists||verifyEntry(existing,schoolId,accountId,personId,yearId).feeId!==s.feeId)deny("data-loss","Fee claim does not match ledger evidence.");disposition="already_billed";}
     else if(state.balanceMinor+s.amountMinor>MAX_BALANCE)disposition="balance_limit";
     if(posting&&disposition==="eligible"&&(await tx.get(entryRef)).exists)deny("already-exists","Billing request entry already exists.");
     seen.add(personId);items.push({registrationId:reg.id,registrationRevision:Number(p.revision)||0,personId,studentName:student.name,studentNumber:student.studentNumber,accountId,accountRef,claimRef,entryRef,state,disposition});
    }
    const rows=items.map(i=>({registrationId:i.registrationId,registrationRevision:i.registrationRevision,personId:i.personId,studentName:i.studentName,studentNumber:i.studentNumber,revision:i.state.revision,balanceMinor:i.state.balanceMinor,creditMinor:i.state.creditMinor,disposition:i.disposition})),eligible=items.filter(i=>i.disposition==="eligible"),nextCursor=snap.size>BULK_PAGE?page.at(-1).id:null;
    const previewHash=key(schoolId,ctx.uid,actor,scheduleId,s.revision,cursor,nextCursor,rows),result={scheduleId,rows,eligibleCount:eligible.length,totalMinor:eligible.length*s.amountMinor,previewHash,nextCursor};
    if(!posting)return {schoolId,...result};
    if(previewHash!==input.previewHash)deny("failed-precondition","Registrations or accounts changed. Review a fresh billing preview.");
    if(!eligible.length)deny("failed-precondition","No eligible student charges on this page.");
    const now=FieldValue.serverTimestamp();
    for(const i of eligible){const revision=i.state.revision+1,balanceMinor=nextBalance(i.state.balanceMinor,s.amountMinor);if(!Number.isSafeInteger(revision))deny("resource-exhausted","Account sequence exhausted.");
     tx.create(i.entryRef,{schoolId,accountId:i.accountId,personId:i.personId,yearId,currency:CURRENCY,sequence:revision,type:"post_charge",description:s.feeName,amountMinor:s.amountMinor,deltaMinor:s.amountMinor,balanceMinor,creditMinor:i.state.creditMinor,creditDeltaMinor:0,feeId:s.feeId,feeCode:feeData.code,scheduleId,batchId:requestId,fingerprint:key("post_charge",{feeId:s.feeId},ctx.uid,i.personId,yearId),actorUid:ctx.uid,actorPersonId:actor,createdAt:now});
     tx.create(i.claimRef,{schoolId,accountId:i.accountId,personId:i.personId,yearId,entryId:requestId,type:"post_charge",createdAt:now});
     tx.create(ref("finance_transaction_journal/"+key(i.accountId,requestId)),{schoolId,accountId:i.accountId,personId:i.personId,yearId,entryId:requestId,type:"post_charge",postedAt:now});
     tx.set(i.accountRef,{schoolId,personId:i.personId,yearId,currency:CURRENCY,balanceMinor,creditMinor:i.state.creditMinor,revision,updatedAt:now},{merge:true});
    }
    // Keep source registration/revision and outcomes in the audit record, not a second balance.
    const posted={scheduleId,eligibleCount:eligible.length,totalMinor:result.totalMinor,nextCursor,rows:rows.map(({registrationId,registrationRevision,personId,disposition})=>({registrationId,registrationRevision,personId,disposition}))};
    tx.create(batchRef,{schoolId,yearId,scheduleId,actorUid:ctx.uid,actorPersonId:actor,fingerprint,result:posted,createdAt:now});return {schoolId,...posted,replayed:false};
   });
  }
  if(input.action==="list_fees")return atomic(async tx=>{
   checkedYear(await tx.get(ref("academic_years/"+yearId)));
   const snap=await tx.get(col("finance_fee_definitions").where("yearId","==",yearId).limit(201));
   if(snap.size>200)deny("resource-exhausted","Fee catalog exceeds the supported limit.");
   return {schoolId,yearId,fees:snap.docs.map(d=>{const f=d.data();if(!scoped(d,schoolId)||f.yearId!==yearId||f.currency!==CURRENCY)deny("data-loss","Fee scope mismatch.");return {feeId:d.id,code:f.code,name:f.name,amountMinor:f.amountMinor};}).sort((a,b)=>a.code.localeCompare(b.code))};
  });
  if(input.action==="create_fee"){
   const code=str(input.code,"Fee code",32).toUpperCase();if(!/^[A-Z0-9][A-Z0-9_-]{0,31}$/.test(code))deny("invalid-argument","Use letters, numbers, hyphens or underscores in the fee code.");
   const name=str(input.name,"Fee name"),amountMinor=amount(input.amountMinor),feeId=key(yearId,code),feeRef=ref("finance_fee_definitions/"+feeId);
   return atomic(async (tx,member)=>{
    const actorPersonId=await operator(tx,member);
    const [year,prior]=await Promise.all([tx.get(ref("academic_years/"+yearId)),tx.get(feeRef)]);checkedYear(year,true);
    if(prior.exists){const f=prior.data();if(f.schoolId!==schoolId||f.yearId!==yearId||f.code!==code||f.name!==name||f.amountMinor!==amountMinor||f.currency!==CURRENCY)deny("already-exists","Fee code already exists with different details. Posted fee definitions are immutable.");return {schoolId,yearId,feeId,replayed:true};}
    const catalog=await tx.get(col("finance_fee_definitions").where("yearId","==",yearId).limit(200));if(catalog.size>=200)deny("resource-exhausted","Fee catalog is at the supported limit.");
    tx.create(feeRef,{schoolId,yearId,code,name,amountMinor,currency:CURRENCY,createdByUid:ctx.uid,createdByPersonId:actorPersonId,createdAt:FieldValue.serverTimestamp()});return {schoolId,yearId,feeId,replayed:false};
   });
  }
  const personId=id(input.personId,"Student ID"),accountId=key(personId,yearId),accountRef=ref("finance_student_accounts/"+accountId),personRef=ref("people/"+personId),yearRef=ref("academic_years/"+yearId);
  if(input.action==="statement")return atomic(tx=>readStatement({tx,db,schoolId,personId,yearId,input,includeCreditSources:true}));
  if(["create_payment_plan","approve_payment_plan","reject_payment_plan"].includes(input.action)){
   const creating=input.action==="create_payment_plan",approving=input.action==="approve_payment_plan",planId=operation(creating?input.requestId:input.planId);
   if(!Number.isSafeInteger(input.expectedPlanRevision)||input.expectedPlanRevision<0)deny("invalid-argument","Reload the payment plan before changing it.");
   if((creating||approving)&&(!Number.isSafeInteger(input.expectedRevision)||input.expectedRevision<1))deny("invalid-argument","Reload the account before reviewing the plan.");
   const reason=creating?str(input.reason,"Plan authorization reason",300):approving?null:str(input.reason,"Rejection reason",300);
   return atomic(async(tx,member)=>{
    const actor=await operator(tx,member),[person,year,account,pc]=await Promise.all([tx.get(personRef),tx.get(yearRef),tx.get(accountRef),planContext(tx,db,schoolId,accountId,personId,yearId)]);checkedPerson(person,true);checkedYear(year);const state=accountState(account,schoolId,personId,yearId);
    const planRef=pc.refFor(planId),existing=await tx.get(planRef),p=existing.exists?existing.data():null;
    if(p&&(!scoped(existing,schoolId)||p.accountId!==accountId||p.personId!==personId||p.yearId!==yearId))deny("not-found","Payment plan not found in this account.");
    const schedule=creating?{downPaymentMinor:input.downPaymentMinor??0,downPaymentDate:input.downPaymentDate||null,installmentCount:input.installmentCount,firstDueDate:input.firstDueDate}:null;
    const fingerprint=creating?key("payment_plan",ctx.uid,actor,personId,yearId,input.expectedRevision,input.expectedPlanRevision,schedule,reason):null;
    if(creating&&p){if(p.fingerprint!==fingerprint)deny("already-exists","Plan request already used for different details.");return {schoolId,personId,yearId,planId,status:p.status,replayed:true};}
    if(!creating&&p&&p.status===(approving?"active":"rejected")&&p.reviewedByUid===ctx.uid&&p.reviewedByPersonId===actor&&p.reviewedPlanRevision===input.expectedPlanRevision&&(!approving?p.rejectionReason===reason:true))return {schoolId,personId,yearId,planId,status:p.status,replayed:true};
    if(pc.pointer.revision!==input.expectedPlanRevision)deny("failed-precondition","Payment plan changed. Reload before saving.");
    if(creating||approving){if(state.revision!==input.expectedRevision||!state.balanceMinor||!account.exists)deny("failed-precondition","Account balance changed or is settled. Review a fresh statement.");const latest=await tx.get(accountRef.collection("entries").orderBy("sequence","desc").limit(1));const last=latest.docs[0];if(!last)deny("data-loss","Payment plan ledger baseline is missing.");const e=verifyEntry(last,schoolId,accountId,personId,yearId);if(e.sequence!==state.revision||e.balanceMinor!==state.balanceMinor||e.creditMinor!==state.creditMinor)deny("data-loss","Payment plan ledger baseline is inconsistent.");}
    const now=FieldValue.serverTimestamp(),revision=pc.pointer.revision+1;
    if(creating){
     if(pc.pending)deny("failed-precondition","Resolve the existing pending installment plan first.");
     const timezone=await schoolTimezone(tx);if(!timezone)deny("failed-precondition","Set the official school timezone before scheduling payments.");
     const terms=installmentTerms(state.balanceMinor,schedule);if(terms[0].dueDate<localDate(timezone))deny("invalid-argument","First due date cannot be in the past.");
     tx.create(planRef,{schoolId,accountId,personId,yearId,currency:CURRENCY,status:"draft",schedule,terms,baselineRevision:state.revision,baselineBalanceMinor:state.balanceMinor,timezone,fingerprint,createdByUid:ctx.uid,createdByPersonId:actor,reason,createdAt:now,replacesPlanId:pc.pointer.activePlanId});
     tx.set(pc.pointerRef,{schoolId,accountId,personId,yearId,revision,activePlanId:pc.pointer.activePlanId,pendingPlanId:planId,updatedAt:now});
     return {schoolId,personId,yearId,planId,status:"draft",replayed:false};
    }
    if(pc.pointer.pendingPlanId!==planId||!pc.pending)deny("failed-precondition","This draft is no longer pending.");
    const draft=pc.pending;if(draft.createdByUid===ctx.uid||draft.createdByPersonId===actor)deny("permission-denied","An independent authorized approver must decide the payment plan.");
    if(approving&&(draft.baselineRevision!==state.revision||draft.baselineBalanceMinor!==state.balanceMinor))deny("failed-precondition","The account changed after drafting. Reject the stale draft and create a new plan.");
    if(approving&&draft.replacesPlanId!==pc.pointer.activePlanId)deny("data-loss","Replacement plan pointer changed.");
    if(approving&&pc.active)tx.update(pc.refFor(pc.active.planId),{status:"superseded",supersededByPlanId:planId,supersededAt:now});
    tx.update(planRef,{status:approving?"active":"rejected",reviewedByUid:ctx.uid,reviewedByPersonId:actor,reviewedPlanRevision:input.expectedPlanRevision,reviewedAt:now,...(approving?{approvedByUid:ctx.uid,approvedByPersonId:actor,approvedAt:now}:{rejectionReason:reason})});
    tx.set(pc.pointerRef,{schoolId,accountId,personId,yearId,revision,activePlanId:approving?planId:pc.pointer.activePlanId,pendingPlanId:null,updatedAt:now});
    return {schoolId,personId,yearId,planId,status:approving?"active":"rejected",replayed:false};
   });
  }

  if(input.action==="request_reversal"){
   const approvalId=operation(input.requestId),originalId=operation(input.entryId),reason=str(input.reason,"Reversal reason",300);
   const expectedRevision=input.expectedRevision;if(!Number.isSafeInteger(expectedRevision)||expectedRevision<1)deny("invalid-argument","Reload the statement before requesting a reversal.");
   const approvalRef=ref("finance_reversal_requests/"+approvalId),originalRef=accountRef.collection("entries").doc(originalId),pendingRef=accountRef.collection("claims").doc(key("reversal_request",originalId)),completedRef=accountRef.collection("claims").doc(key("reversal",originalId));
   return atomic(async (tx,member)=>{
    const actorPersonId=await operator(tx,member);
    const [person,year,account,original,approval,pending,completed]=await Promise.all([tx.get(personRef),tx.get(yearRef),tx.get(accountRef),tx.get(originalRef),tx.get(approvalRef),tx.get(pendingRef),tx.get(completedRef)]);
    const student=checkedPerson(person,true);checkedYear(year);const state=accountState(account,schoolId,personId,yearId);
    if(approval.exists){const a=approval.data();if(a.schoolId!==schoolId||a.accountId!==accountId||a.entryId!==originalId||a.requestedByUid!==ctx.uid||a.requestedByPersonId!==actorPersonId||a.reason!==reason)deny("already-exists","Request ID was already used for different reversal details.");return {schoolId,personId,yearId,entryId:approvalId,approvalId,status:a.status,replayed:true};}
    if(expectedRevision!==state.revision||!account.exists)deny("failed-precondition","Account changed. Reload the statement.");
    if(!original.exists)deny("not-found","Original transaction was not found.");
    const e=verifyEntry(original,schoolId,accountId,personId,yearId);
    if(!["post_charge","record_payment","apply_credit"].includes(e.type)||typeof e.actorUid!=="string"||!e.actorUid||typeof e.actorPersonId!=="string"||!e.actorPersonId)deny("failed-precondition","This transaction cannot be reversed.");
    if(completed.exists)deny("already-exists","This transaction was already reversed.");
    if(pending.exists){const p=pending.data();if(p.schoolId!==schoolId||p.accountId!==accountId||p.entryId!==originalId)deny("data-loss","Reversal request claim is inconsistent.");const old=await tx.get(ref("finance_reversal_requests/"+operation(p.approvalId)));if(!old.exists||old.data().accountId!==accountId||old.data().entryId!==originalId||old.data().status!=="rejected")deny("already-exists","A reversal request already exists. Review the approval queue.");}
    nextBalance(state.balanceMinor,-e.deltaMinor);nextBalance(state.creditMinor,-e.creditDeltaMinor);
    if(e.type==="record_payment"&&e.creditDeltaMinor>0){const lot=await creditLot(tx,accountRef,schoolId,accountId,personId,yearId,originalId);if(lot.remainingMinor!==lot.originalMinor||lot.status!=="available")deny("failed-precondition","Reverse dependent credit allocations before correcting this payment.");}
    const now=FieldValue.serverTimestamp();
    tx.create(approvalRef,{schoolId,accountId,personId,yearId,studentName:student.name,studentNumber:student.studentNumber,entryId:originalId,originalSequence:e.sequence,originalType:e.type,originalActorUid:e.actorUid,originalActorPersonId:e.actorPersonId,amountMinor:e.amountMinor,reason,status:"pending",requestedByUid:ctx.uid,requestedByPersonId:actorPersonId,requestedAt:now,requestedRevision:state.revision});
    tx.set(pendingRef,{schoolId,accountId,entryId:originalId,approvalId,updatedAt:now});
    return {schoolId,personId,yearId,entryId:approvalId,approvalId,status:"pending",replayed:false};
   });
  }
  if(input.action==="reject_reversal"){
   const approvalId=operation(input.approvalId),reason=str(input.reason,"Rejection reason",300),approvalRef=ref("finance_reversal_requests/"+approvalId);
   return atomic(async (tx,member)=>{
    const actorPersonId=await operator(tx,member);
    const [person,year,approval]=await Promise.all([tx.get(personRef),tx.get(yearRef),tx.get(approvalRef)]);checkedPerson(person);checkedYear(year);
    if(!scoped(approval,schoolId)||approval.data().accountId!==accountId||approval.data().personId!==personId||approval.data().yearId!==yearId)deny("not-found","Reversal request not found.");
    const a=approval.data();if(!independent(a,actorPersonId))deny("permission-denied","An independent staff person must decide this request.");
    if(a.status==="rejected"&&a.reviewedByUid===ctx.uid&&a.reviewedByPersonId===actorPersonId&&a.rejectionReason===reason)return {schoolId,personId,yearId,approvalId,status:"rejected",replayed:true};
    if(a.status!=="pending")deny("failed-precondition","This request has already been decided.");
    tx.update(approvalRef,{status:"rejected",reviewedByUid:ctx.uid,reviewedByPersonId:actorPersonId,reviewedAt:FieldValue.serverTimestamp(),rejectionReason:reason});
    return {schoolId,personId,yearId,approvalId,status:"rejected",replayed:false};
   });
  }
  if(input.action==="reverse_entry")deny("permission-denied","Direct reversals are disabled. Request independent approval.");
  if(!["post_charge","record_payment","apply_credit","approve_reversal"].includes(input.action))deny("invalid-argument","Unknown finance action.");
  const requestId=operation(input.requestId),expectedRevision=input.expectedRevision;
  if(!Number.isSafeInteger(expectedRevision)||expectedRevision<0)deny("invalid-argument","Reload the account before posting.");
  const entryRef=accountRef.collection("entries").doc(requestId),type=input.action==="approve_reversal"?"reverse_entry":input.action;
  const args=type==="post_charge"?{feeId:id(input.feeId,"Fee ID")}:type==="record_payment"?{amountMinor:amount(input.amountMinor),method:str(input.method,"Payment method",24),reference:str(input.reference,"Verified payment reference",100),cashierSessionId:operation(input.cashierSessionId),...(input.allowExcess===true?{allowExcess:true}:{})}:type==="apply_credit"?{sourcePaymentId:operation(input.sourcePaymentId),amountMinor:amount(input.amountMinor)}:{approvalId:operation(input.approvalId)};
  if(type==="record_payment"&&!["cash","bank_transfer","ewallet","cheque_cleared","other_verified"].includes(args.method))deny("invalid-argument","Select a verified payment method.");
  const fingerprint=key(type,args,ctx.uid,personId,yearId);
  return atomic(async (tx,member)=>{
   const actorPersonId=await operator(tx,member);
   const [person,year,account,prior]=await Promise.all([tx.get(personRef),tx.get(yearRef),tx.get(accountRef),tx.get(entryRef)]);
   checkedPerson(person,true);checkedYear(year);const state=accountState(account,schoolId,personId,yearId);
   const latest=await tx.get(accountRef.collection("entries").orderBy("sequence","desc").limit(1));
   const last=latest.docs[0];if(last)verifyEntry(last,schoolId,accountId,personId,yearId);
   if((state.revision===0&&last)||(state.revision>0&&(!last||last.data().sequence!==state.revision||last.data().balanceMinor!==state.balanceMinor||checkedCredit(last.data().creditMinor)!==state.creditMinor)))deny("data-loss","Ledger head and balance are inconsistent.");
   if(prior.exists){const p=verifyEntry(prior,schoolId,accountId,personId,yearId);if(p.schoolId!==schoolId||p.accountId!==accountId||p.personId!==personId||p.yearId!==yearId||p.fingerprint!==fingerprint||p.actorPersonId!==actorPersonId)deny("already-exists","Request ID was already used for different transaction details.");return {schoolId,personId,yearId,entryId:requestId,...state,replayed:true};}
   if(expectedRevision!==state.revision)deny("failed-precondition","Account changed. Reload the statement and review before posting.");
   let delta,creditDelta=0,gross,description,claimRef,approvalRef=null,cashierSession=null,lotWrite=null,extra={};
   const sources=await availableCredits(tx,accountRef,schoolId,accountId,personId,yearId,state);
   if(type==="post_charge"){
    checkedYear(year,true);if(person.data().status!=="active")deny("failed-precondition","New charges require an active student.");
    const [fee,registrations]=await Promise.all([tx.get(ref("finance_fee_definitions/"+args.feeId)),tx.get(col("student_registrations").where("personId","==",personId).limit(101))]);
    if(registrations.size>100)deny("failed-precondition","Registration history requires review.");
    if(!registrations.docs.some(d=>scoped(d,schoolId)&&d.data().personId===personId&&d.data().yearId===yearId&&d.data().status==="active"))deny("failed-precondition","An active official registration in this academic year is required.");
    if(!scoped(fee,schoolId)||fee.data().yearId!==yearId||fee.data().currency!==CURRENCY)deny("not-found","Fee is not in this academic year.");
    delta=amount(fee.data().amountMinor);description=fee.data().name;extra={feeId:args.feeId,feeCode:fee.data().code};
    claimRef=accountRef.collection("claims").doc(key("fee",args.feeId));
   }else if(type==="record_payment"){
    if(!account.exists)deny("failed-precondition","There is no posted student receivable.");
    cashierSession=await currentSession(tx,actorPersonId);if(!cashierSession.view||cashierSession.view.sessionId!==args.cashierSessionId)deny("failed-precondition","Open or refresh your current cashier session before recording a payment.");
    if(cashierSession.view.paymentCount>=MAX_SESSION_PAYMENTS)deny("resource-exhausted","Close this cashier session before recording more payments.");
    const split=paymentSplit(state.balanceMinor,args.amountMinor,args.allowExcess===true);delta=split.appliedMinor?-split.appliedMinor:0;creditDelta=split.unappliedMinor;gross=args.amountMinor;description="Verified payment recorded";extra={method:args.method,reference:args.reference,cashierSessionId:cashierSession.view.sessionId};
    if(creditDelta){if(sources.length>=100)deny("resource-exhausted","Too many open credit sources. Allocate existing credits first.");const lotRef=accountRef.collection("credit_lots").doc(requestId);if((await tx.get(lotRef)).exists)deny("data-loss","Payment credit source already exists.");lotWrite={ref:lotRef,create:true,value:{schoolId,accountId,personId,yearId,sourcePaymentId:requestId,originalMinor:creditDelta,remainingMinor:creditDelta,status:"available"}};}
    // Reference is unique per school, even across accounts or payment methods.
    claimRef=ref("finance_payment_references/"+key(args.reference.normalize("NFKC").toUpperCase().replace(/\s+/g,"")));
   }else if(type==="apply_credit"){
    const lot=await creditLot(tx,accountRef,schoolId,accountId,personId,yearId,args.sourcePaymentId);if(lot.status!=="available"||args.amountMinor>lot.remainingMinor||args.amountMinor>state.balanceMinor)deny("failed-precondition","Allocation exceeds available receipt credit or outstanding balance.");
    delta=-args.amountMinor;creditDelta=delta;gross=args.amountMinor;description="Existing payment credit applied";extra={sourcePaymentId:args.sourcePaymentId};const remainingMinor=lot.remainingMinor-args.amountMinor;lotWrite={ref:lot.ref,value:{remainingMinor,status:remainingMinor?"available":"allocated"}};claimRef=accountRef.collection("claims").doc(key("credit_allocation",requestId));
   }else{
    approvalRef=ref("finance_reversal_requests/"+args.approvalId);
    const approval=await tx.get(approvalRef);
    if(!scoped(approval,schoolId)||approval.data().accountId!==accountId||approval.data().personId!==personId||approval.data().yearId!==yearId)deny("not-found","Reversal request not found.");
    const a=approval.data();if(a.status!=="pending")deny("failed-precondition","This request has already been decided.");
    if(!independent(a,actorPersonId))deny("permission-denied","An independent staff person must approve this reversal.");
    const originalId=operation(a.entryId),originalRef=accountRef.collection("entries").doc(originalId),pendingRef=accountRef.collection("claims").doc(key("reversal_request",originalId));
    const [original,pending]=await Promise.all([tx.get(originalRef),tx.get(pendingRef)]);
    if(!original.exists||!pending.exists||pending.data().schoolId!==schoolId||pending.data().accountId!==accountId||pending.data().entryId!==originalId||pending.data().approvalId!==args.approvalId)deny("data-loss","Reversal request evidence is inconsistent.");
    const e=verifyEntry(original,schoolId,accountId,personId,yearId);
    if(!account.exists||!["post_charge","record_payment","apply_credit"].includes(e.type)||e.actorUid!==a.originalActorUid||e.actorPersonId!==a.originalActorPersonId||e.sequence!==a.originalSequence||e.amountMinor!==a.amountMinor||e.type!==a.originalType)deny("data-loss","Original transaction no longer matches the request.");
    delta=e.deltaMinor?-e.deltaMinor:0;creditDelta=e.creditDeltaMinor?-e.creditDeltaMinor:0;gross=e.amountMinor;
    if(e.type==="record_payment"&&e.creditDeltaMinor>0){const lot=await creditLot(tx,accountRef,schoolId,accountId,personId,yearId,originalId);if(lot.status!=="available"||lot.remainingMinor!==lot.originalMinor)deny("failed-precondition","Reverse dependent credit allocations before correcting this payment.");lotWrite={ref:lot.ref,value:{remainingMinor:0,status:"reversed"}};}
    if(e.type==="apply_credit"){const lot=await creditLot(tx,accountRef,schoolId,accountId,personId,yearId,e.sourcePaymentId);const remainingMinor=lot.remainingMinor+e.amountMinor;if(lot.status==="reversed"||remainingMinor>lot.originalMinor||lot.status==="allocated"&&sources.length>=100)deny("failed-precondition","Receipt credit restoration requires review.");lotWrite={ref:lot.ref,value:{remainingMinor,status:"available"}};}
    description="Reversal: "+str(a.reason,"Reversal reason",300);extra={...(e.type==="apply_credit"?{sourcePaymentId:e.sourcePaymentId}:{}),reversesEntryId:originalId,approvalId:args.approvalId,requestedByUid:a.requestedByUid,requestedByPersonId:a.requestedByPersonId};claimRef=accountRef.collection("claims").doc(key("reversal",originalId));
   }
   if((await tx.get(claimRef)).exists)deny("already-exists","This fee, payment reference or reversal was already recorded. Review the existing statement.");
   const balanceMinor=nextBalance(state.balanceMinor,delta),creditMinor=nextBalance(state.creditMinor,creditDelta),revision=state.revision+1;
   if(!Number.isSafeInteger(revision))deny("resource-exhausted","Account sequence exhausted.");
   const now=FieldValue.serverTimestamp();
   if(cashierSession){const v=cashierSession.view,methods={...v.methods,[args.method]:v.methods[args.method]+args.amountMinor};cashCount(methods[args.method]);cashCount(v.openingFloatMinor+methods.cash);tx.update(cashierSession.session.ref,{methods,paymentCount:v.paymentCount+1,revision:v.revision+1,updatedAt:now});}
   if(lotWrite){const value={...lotWrite.value,updatedAt:now};if(lotWrite.create)tx.create(lotWrite.ref,{...value,createdAt:now});else tx.update(lotWrite.ref,value);}
   tx.create(entryRef,{schoolId,accountId,personId,yearId,currency:CURRENCY,sequence:revision,type,description,amountMinor:gross??Math.abs(delta),deltaMinor:delta,balanceMinor,creditDeltaMinor:creditDelta,creditMinor,fingerprint,...extra,actorUid:ctx.uid,actorPersonId,createdAt:now});
   tx.create(claimRef,{schoolId,accountId,personId,yearId,entryId:requestId,type,createdAt:now});
   // School-wide ordered pointer, not another financial balance or duplicate money record.
   tx.create(ref("finance_transaction_journal/"+key(accountId,requestId)),{schoolId,accountId,personId,yearId,entryId:requestId,type,postedAt:now,...(cashierSession?{cashierSessionId:cashierSession.view.sessionId}:{})});
   if(approvalRef)tx.update(approvalRef,{status:"approved",reviewedByUid:ctx.uid,reviewedByPersonId:actorPersonId,reviewedAt:now,reversalEntryId:requestId,approvedRevision:revision});
   tx.set(accountRef,{schoolId,personId,yearId,currency:CURRENCY,balanceMinor,creditMinor,revision,updatedAt:now},{merge:true});
   return {schoolId,personId,yearId,entryId:requestId,balanceMinor,creditMinor,revision,replayed:false};
  });
 };
}
module.exports={createSchoolFinanceService,createStudentFinanceService,studentEntry,paymentSplit,installmentTerms,installmentProgress,amount,nextBalance,accountState,authority,operation,dayBounds,journalTotals,permissions};
