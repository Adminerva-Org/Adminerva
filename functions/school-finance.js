"use strict";
// School-scoped student receivables subledger. No card data, payment initiation,
// general ledger, official tax receipt or automatic enrollment side effect.
const {createHash}=require("node:crypto");
const {FieldValue}=require("firebase-admin/firestore");
const {getSchoolContext,TenantAccessError}=require("./tenant-access.js");
const CURRENCY="PHP", MAX_AMOUNT=1000000000, MAX_BALANCE=1000000000000;
function deny(code,message){throw new TenantAccessError(code,message);}
function id(value,label="Identifier"){if(typeof value!=="string"||!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value))deny("invalid-argument",label+" is invalid.");return value;}
function str(value,label,max=120){if(typeof value!=="string"||!value.trim()||value.trim().length>max||/[\x00-\x1f\x7f]/.test(value))deny("invalid-argument",label+" is required and must be valid.");return value.trim();}
function amount(value){if(!Number.isSafeInteger(value)||value<1||value>MAX_AMOUNT)deny("invalid-argument","Enter a positive amount in whole centavos within the transaction limit.");return value;}
function operation(value){if(typeof value!=="string"||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value))deny("invalid-argument","A valid transaction request ID is required.");return value.toLowerCase();}
function key(...parts){return createHash("sha256").update(JSON.stringify(parts)).digest("hex");}
function scoped(doc,schoolId){return doc.exists&&doc.data().schoolId===schoolId;}
function authority(school,member,schoolId){if(!scoped(member,schoolId)||member.data().status!=="active"||!Array.isArray(member.data().roles)||!member.data().roles.includes("school_admin")||!school.exists||!["active","pilot"].includes(school.data().state))deny("permission-denied","An active School Administrator membership is required.");}
function accountState(doc,schoolId,personId,yearId){
 if(!doc.exists)return {balanceMinor:0,revision:0};
 const row=doc.data();
 if(row.schoolId!==schoolId||row.personId!==personId||row.yearId!==yearId||row.currency!==CURRENCY||!Number.isSafeInteger(row.balanceMinor)||row.balanceMinor<0||row.balanceMinor>MAX_BALANCE||!Number.isSafeInteger(row.revision)||row.revision<1)deny("data-loss","Student account integrity requires review.");
 return {balanceMinor:row.balanceMinor,revision:row.revision};
}
function nextBalance(balance,delta){const next=balance+delta;if(!Number.isSafeInteger(next)||next<0||next>MAX_BALANCE)deny("failed-precondition","This transaction would exceed the supported balance or create an unapplied credit. Review the account first.");return next;}
function verifyEntry(doc,schoolId,accountId,personId,yearId){
 const row=doc.data();if(row.schoolId!==schoolId||row.accountId!==accountId||row.personId!==personId||row.yearId!==yearId||row.currency!==CURRENCY||!Number.isSafeInteger(row.sequence)||row.sequence<1||!Number.isSafeInteger(row.deltaMinor)||!row.deltaMinor||Math.abs(row.deltaMinor)!==row.amountMinor||row.amountMinor>MAX_AMOUNT||!Number.isSafeInteger(row.balanceMinor)||row.balanceMinor<0||row.balanceMinor>MAX_BALANCE||!["post_charge","record_payment","reverse_entry"].includes(row.type)||(row.type==="post_charge"&&row.deltaMinor<0)||(row.type==="record_payment"&&row.deltaMinor>0))deny("data-loss","Ledger entry integrity requires review.");return row;
}
function presentEntry(doc){const row=doc.data();return {entryId:doc.id,sequence:row.sequence,type:row.type,description:row.description,amountMinor:row.amountMinor,deltaMinor:row.deltaMinor,balanceMinor:row.balanceMinor,reference:row.reference||null,method:row.method||null,reversesEntryId:row.reversesEntryId||null,createdAt:row.createdAt?.toMillis?.()||null};}
function createSchoolFinanceService({db}){
 return async request=>{
  const input=request.data||{},ctx=await getSchoolContext({db,request,schoolId:input.schoolId,roles:["school_admin"]});
  if(ctx.platformOverride)deny("permission-denied","Platform role preview and assistance cannot access private finance records.");
  const schoolId=ctx.schoolId,root="schools/"+schoolId+"/",ref=path=>db.doc(root+path),col=path=>db.collection(root+path);
  const schoolRef=db.doc("platform_schools/"+schoolId),memberRef=ref("memberships/"+ctx.uid),platformRef=db.doc("platform_admins/"+ctx.uid);
  async function requireAuthority(read){const [school,member,platform]=await Promise.all([read(schoolRef),read(memberRef),read(platformRef)]);authority(school,member,schoolId);if(platform.exists&&platform.data().status==="active"&&platform.data().role==="platform_admin")deny("permission-denied","Platform authority cannot operate school finance.");}
  const atomic=fn=>db.runTransaction(async tx=>{await requireAuthority(r=>tx.get(r));return fn(tx);});
  function checkedPerson(doc,write=false){
   if(!scoped(doc,schoolId)||doc.data().kind!=="student")deny("not-found","Student not found in this school.");
   if(write&&doc.data().mergedIntoPersonId)deny("failed-precondition","This identity has been merged. Finance reconciliation is required.");
   return {personId:doc.id,name:doc.data().displayName||"Student",studentNumber:doc.data().studentNumber||"",status:doc.data().status||"unknown"};
  }
  function checkedYear(doc,active=false){if(!scoped(doc,schoolId)||(active&&doc.data().status!=="active"))deny("failed-precondition","Select a valid "+(active?"active ":"")+"academic year.");return {yearId:doc.id,name:doc.data().name||doc.id,status:doc.data().status};}
  if(input.action==="setup")return atomic(async tx=>{
   const years=await tx.get(col("academic_years").limit(101));if(years.size>100)deny("resource-exhausted","Academic year list exceeds the supported limit.");
   return {schoolId,currency:CURRENCY,years:years.docs.filter(d=>scoped(d,schoolId)).map(d=>checkedYear(d))};
  });
  if(input.action==="find_student")return atomic(async tx=>{
   const number=str(input.studentNumber,"Student number",80),snapshot=await tx.get(col("people").where("studentNumber","==",number).limit(11));
   if(snapshot.size>10)deny("failed-precondition","Student number requires Registrar review.");
   const matches=snapshot.docs.filter(d=>scoped(d,schoolId)&&d.data().kind==="student"&&!d.data().mergedIntoPersonId);
   if(matches.length>1)deny("failed-precondition","Student number is ambiguous. Resolve it with the Registrar.");
   return {schoolId,student:matches.length?checkedPerson(matches[0]):null};
  });
  const yearId=id(input.yearId,"Academic year");
  if(input.action==="list_fees")return atomic(async tx=>{
   checkedYear(await tx.get(ref("academic_years/"+yearId)));
   const snap=await tx.get(col("finance_fee_definitions").where("yearId","==",yearId).limit(201));
   if(snap.size>200)deny("resource-exhausted","Fee catalog exceeds the supported limit.");
   return {schoolId,yearId,fees:snap.docs.map(d=>{const f=d.data();if(!scoped(d,schoolId)||f.yearId!==yearId||f.currency!==CURRENCY)deny("data-loss","Fee scope mismatch.");return {feeId:d.id,code:f.code,name:f.name,amountMinor:f.amountMinor};}).sort((a,b)=>a.code.localeCompare(b.code))};
  });
  if(input.action==="create_fee"){
   const code=str(input.code,"Fee code",32).toUpperCase();if(!/^[A-Z0-9][A-Z0-9_-]{0,31}$/.test(code))deny("invalid-argument","Use letters, numbers, hyphens or underscores in the fee code.");
   const name=str(input.name,"Fee name"),amountMinor=amount(input.amountMinor),feeId=key(yearId,code),feeRef=ref("finance_fee_definitions/"+feeId);
   return atomic(async tx=>{
    const [year,prior]=await Promise.all([tx.get(ref("academic_years/"+yearId)),tx.get(feeRef)]);checkedYear(year,true);
    if(prior.exists){const f=prior.data();if(f.schoolId!==schoolId||f.yearId!==yearId||f.code!==code||f.name!==name||f.amountMinor!==amountMinor||f.currency!==CURRENCY)deny("already-exists","Fee code already exists with different details. Posted fee definitions are immutable.");return {schoolId,yearId,feeId,replayed:true};}
    const catalog=await tx.get(col("finance_fee_definitions").where("yearId","==",yearId).limit(200));if(catalog.size>=200)deny("resource-exhausted","Fee catalog is at the supported limit.");
    tx.create(feeRef,{schoolId,yearId,code,name,amountMinor,currency:CURRENCY,createdByUid:ctx.uid,createdAt:FieldValue.serverTimestamp()});return {schoolId,yearId,feeId,replayed:false};
   });
  }
  const personId=id(input.personId,"Student ID"),accountId=key(personId,yearId),accountRef=ref("finance_student_accounts/"+accountId),personRef=ref("people/"+personId),yearRef=ref("academic_years/"+yearId);
  if(input.action==="statement")return atomic(async tx=>{
   const [person,year,account]=await Promise.all([tx.get(personRef),tx.get(yearRef),tx.get(accountRef)]);
   const student=checkedPerson(person),academicYear=checkedYear(year),state=accountState(account,schoolId,personId,yearId);
   let query=accountRef.collection("entries").orderBy("sequence","desc");
   if(input.beforeSequence!==undefined){if(!Number.isSafeInteger(input.beforeSequence)||input.beforeSequence<1||input.beforeSequence>state.revision||input.expectedRevision!==state.revision)deny("failed-precondition","Statement changed. Reload from the first page.");query=query.startAfter(input.beforeSequence);}
   const snapshot=await tx.get(query.limit(51)),entries=snapshot.docs.slice(0,50).map(d=>{verifyEntry(d,schoolId,accountId,personId,yearId);return presentEntry(d);});
   const start=input.beforeSequence!==undefined?input.beforeSequence-1:state.revision;
   if(entries.length!==Math.min(start,50)||entries.some((entry,i)=>entry.sequence!==start-i||(i>0&&entries[i-1].balanceMinor-entries[i-1].deltaMinor!==entry.balanceMinor)||(entry.sequence===1&&entry.balanceMinor!==entry.deltaMinor))||(!input.beforeSequence&&state.revision>0&&entries[0]?.balanceMinor!==state.balanceMinor))deny("data-loss","Ledger statement and balance are inconsistent.");
   return {schoolId,personId,yearId,student,academicYear,currency:CURRENCY,...state,entries,nextBefore:snapshot.size>50?entries[entries.length-1].sequence:null};
  });
  if(!["post_charge","record_payment","reverse_entry"].includes(input.action))deny("invalid-argument","Unknown finance action.");
  const requestId=operation(input.requestId),expectedRevision=input.expectedRevision;
  if(!Number.isSafeInteger(expectedRevision)||expectedRevision<0)deny("invalid-argument","Reload the account before posting.");
  const entryRef=accountRef.collection("entries").doc(requestId),type=input.action;
  const args=type==="post_charge"?{feeId:id(input.feeId,"Fee ID")}:type==="record_payment"?{amountMinor:amount(input.amountMinor),method:str(input.method,"Payment method",24),reference:str(input.reference,"Verified payment reference",100)}:{entryId:operation(input.entryId),reason:str(input.reason,"Reversal reason",300)};
  if(type==="record_payment"&&!["cash","bank_transfer","ewallet","cheque_cleared","other_verified"].includes(args.method))deny("invalid-argument","Select a verified payment method.");
  const fingerprint=key(type,args,ctx.uid,personId,yearId);
  return atomic(async tx=>{
   const [person,year,account,prior]=await Promise.all([tx.get(personRef),tx.get(yearRef),tx.get(accountRef),tx.get(entryRef)]);
   checkedPerson(person,true);checkedYear(year);const state=accountState(account,schoolId,personId,yearId);
   const latest=await tx.get(accountRef.collection("entries").orderBy("sequence","desc").limit(1));
   const last=latest.docs[0];if(last)verifyEntry(last,schoolId,accountId,personId,yearId);
   if((state.revision===0&&last)||(state.revision>0&&(!last||last.data().sequence!==state.revision||last.data().balanceMinor!==state.balanceMinor)))deny("data-loss","Ledger head and balance are inconsistent.");
   if(prior.exists){const p=verifyEntry(prior,schoolId,accountId,personId,yearId);if(p.schoolId!==schoolId||p.accountId!==accountId||p.personId!==personId||p.yearId!==yearId||p.fingerprint!==fingerprint)deny("already-exists","Request ID was already used for different transaction details.");return {schoolId,personId,yearId,entryId:requestId,...state,replayed:true};}
   if(expectedRevision!==state.revision)deny("failed-precondition","Account changed. Reload the statement and review before posting.");
   let delta,description,claimRef,extra={};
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
    delta=-args.amountMinor;description="Verified payment recorded";extra={method:args.method,reference:args.reference};
    // Reference is unique per school, even across accounts or payment methods.
    claimRef=ref("finance_payment_references/"+key(args.reference.normalize("NFKC").toUpperCase().replace(/\s+/g,"")));
   }else{
    const originalRef=accountRef.collection("entries").doc(args.entryId),original=await tx.get(originalRef);
    if(!original.exists)deny("not-found","Original transaction was not found.");
    const e=verifyEntry(original,schoolId,accountId,personId,yearId);if(e.schoolId!==schoolId||e.accountId!==accountId||e.personId!==personId||e.yearId!==yearId||e.currency!==CURRENCY||!["post_charge","record_payment"].includes(e.type)||!Number.isSafeInteger(e.deltaMinor)||e.deltaMinor===0||Math.abs(e.deltaMinor)>MAX_AMOUNT||!account.exists)deny("failed-precondition","This entry cannot be reversed.");
    delta=-e.deltaMinor;description="Reversal: "+args.reason;extra={reversesEntryId:args.entryId};claimRef=accountRef.collection("claims").doc(key("reversal",args.entryId));
   }
   if((await tx.get(claimRef)).exists)deny("already-exists","This fee, payment reference or reversal was already recorded. Review the existing statement.");
   const balanceMinor=nextBalance(state.balanceMinor,delta),revision=state.revision+1;
   if(!Number.isSafeInteger(revision))deny("resource-exhausted","Account sequence exhausted.");
   const now=FieldValue.serverTimestamp();
   tx.create(entryRef,{schoolId,accountId,personId,yearId,currency:CURRENCY,sequence:revision,type,description,amountMinor:Math.abs(delta),deltaMinor:delta,balanceMinor,fingerprint,...extra,actorUid:ctx.uid,createdAt:now});
   tx.create(claimRef,{schoolId,accountId,personId,yearId,entryId:requestId,type,createdAt:now});
   tx.set(accountRef,{schoolId,personId,yearId,currency:CURRENCY,balanceMinor,revision,updatedAt:now},{merge:true});
   return {schoolId,personId,yearId,entryId:requestId,balanceMinor,revision,replayed:false};
  });
 };
}
module.exports={createSchoolFinanceService,amount,nextBalance,accountState,authority,operation};
