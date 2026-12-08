import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {createRequire} from "node:module";
import {readFileSync} from "node:fs";
const require=createRequire(new URL("../functions/package.json",import.meta.url));
const {createSchoolFinanceService,createStudentFinanceService,studentEntry,paymentSplit,amount,nextBalance,operation,dayBounds,journalTotals}=require("./school-finance.js");
test("money accepts only bounded positive whole centavos",()=>{
 for(const v of [0,-1,0.01,NaN,Infinity,"100",Number.MAX_SAFE_INTEGER,1000000001])assert.throws(()=>amount(v),{code:"invalid-argument"});
 assert.equal(amount(101),101);assert.equal(nextBalance(101,-101),0);assert.throws(()=>nextBalance(100,-101),{code:"failed-precondition"});assert.throws(()=>operation("not-a-uuid"),{code:"invalid-argument"});
});
test("private finance paths remain within server-owned school namespace",()=>{
 const rules=readFileSync(new URL("../firestore.rules",import.meta.url),"utf8");
 assert.match(rules,/match \/schools\/\{schoolId\}\/\{record=\*\*\} \{ allow read, write: if false; \}/);
 const recovery=readFileSync(new URL("../functions/people-directory.js",import.meta.url),"utf8");
 assert.match(recovery,/finance_student_accounts.*replacementPersonId/);
});
test("posting date boundaries and collection corrections stay distinct",()=>{
 const bounds=dayBounds("2026-12-07","Asia/Manila");
 assert.equal(new Date(bounds.start).toISOString(),"2026-12-06T16:00:00.000Z");
 assert.equal(new Date(bounds.end).toISOString(),"2026-12-07T16:00:00.000Z");
 const dst=dayBounds("2026-03-08","America/New_York");assert.equal(dst.end-dst.start,23*3600000);
 const totals=journalTotals([{type:"post_charge",amountMinor:10000},{type:"record_payment",amountMinor:4000,method:"cash"},{type:"reverse_entry",amountMinor:4000,originalType:"record_payment"}]);
 assert.equal(totals.paymentsMinor,4000);assert.equal(totals.paymentCorrectionsMinor,4000);assert.equal(totals.methods.cash,4000);
});
test("student statement projection does not expose internal references or correction reasons",()=>{
 const row=studentEntry({entryId:"example",sequence:3,type:"reverse_entry",description:"Internal investigation",amountMinor:100,deltaMinor:100,balanceMinor:100,createdAt:1,reversesEntryId:"previous",reference:"private-bank-reference",cashierSessionId:"private-session",actorUid:"private-staff"});
 assert.equal(row.description,"Account correction");for(const name of ["reference","cashierSessionId","actorUid","method"])assert.equal(Object.hasOwn(row,name),false);
});
test("verified receipt splitting preserves gross money and requires review of excess",()=>{
 assert.deepEqual(paymentSplit(900,600),{appliedMinor:600,unappliedMinor:0});
 assert.deepEqual(paymentSplit(900,1000,true),{appliedMinor:900,unappliedMinor:100});
 assert.deepEqual(paymentSplit(0,300,true),{appliedMinor:0,unappliedMinor:300});
 assert.throws(()=>paymentSplit(900,1000),{code:"failed-precondition"});
 const totals=journalTotals([{type:"record_payment",amountMinor:1000,method:"cash",creditDeltaMinor:100},{type:"apply_credit",amountMinor:100,creditDeltaMinor:-100},{type:"reverse_entry",originalType:"apply_credit",amountMinor:100,creditDeltaMinor:100}]);
 assert.equal(totals.paymentsMinor,1000);assert.equal(totals.creditsAllocatedMinor,100);assert.equal(totals.creditAllocationCorrectionsMinor,100);assert.equal(totals.creditMovementMinor,100);assert.equal(totals.methods.cash,1000);
});
const emulator=process.env.FIRESTORE_EMULATOR_HOST||"";
test("Firestore emulator: posting, races, isolation, revocation and reversals",{skip:!emulator,timeout:90000},async()=>{
 assert.match(emulator,/^(127\.0\.0\.1|localhost):\d+$/,"Never run finance integration tests against production");
 const {initializeApp,deleteApp}=require("firebase-admin/app"),{getFirestore}=require("firebase-admin/firestore");
 const app=initializeApp({projectId:"demo-adminerva-finance"},"finance-"+randomUUID()),db=getFirestore(app),service=createSchoolFinanceService({db});
 const suffix=randomUUID().slice(0,8),school="finance-"+suffix,other="other-"+suffix,uid="admin-"+suffix;
 const write=(p,d)=>db.doc(p).set(d),root="schools/"+school+"/",root2="schools/"+other+"/";
 const call=(action,data={},actor=uid,schoolId=school)=>service({auth:{uid:actor,token:{email:actor+"@example.invalid",email_verified:true}},data:{schoolId,action,...data}});
 let paymentSessionId=randomUUID();
 const post=(action,personId,expectedRevision,data={},requestId=randomUUID())=>call(action,{personId,yearId:"year",expectedRevision,requestId,...(action==="record_payment"?{cashierSessionId:paymentSessionId}:{}),...data});
 try{
  await Promise.all([write("platform_schools/"+school,{state:"active"}),write("platform_schools/"+other,{state:"active"}),write(root+"memberships/"+uid,{schoolId:school,status:"active",roles:["school_admin"]}),write(root+"memberships/teacher",{schoolId:school,status:"active",roles:["teacher"]}),write(root+"memberships/registrar",{schoolId:school,status:"active",roles:["registrar"]}),write(root+"memberships/student",{schoolId:school,status:"active",roles:["student"]}),write("platform_admins/platform-test",{status:"active",role:"platform_admin"}),write(root+"academic_years/year",{schoolId:school,status:"active",name:"2026–2027"}),write(root2+"people/foreign",{schoolId:other,kind:"student",status:"active",studentNumber:"999"}),...["alice","bob","unregistered"].map(p=>write(root+"people/"+p,{schoolId:school,kind:"student",status:"active",displayName:p,studentNumber:p})),...["alice","bob"].map(p=>write(root+"student_registrations/"+p,{schoolId:school,personId:p,yearId:"year",status:"active"}))]);
  const reviewer="reviewer-"+suffix,third="third-"+suffix;
  await Promise.all([
   ...[uid,reviewer,third].flatMap(actor=>[write(root+"memberships/"+actor,{schoolId:school,status:"active",roles:["school_admin","finance"],financeResponsibilities:["billing","cashier","approver","reconciler","auditor"],personId:"person-"+actor}),write(root+"people/person-"+actor,{schoolId:school,kind:"staff",status:"active",authUid:actor,displayName:actor})]),
   write(root+"memberships/unlinked",{schoolId:school,status:"active",roles:["school_admin"]}),
   write(root+"configuration/profile",{schoolId:school,timezone:"Asia/Manila"})
  ]);
  assert.equal((await call("setup",{},"unlinked")).canPost,false);
  assert.equal((await call("setup")).canPost,true);
  const cashier="cashier-"+suffix,oversight="oversight-"+suffix;
  await Promise.all([
   write(root+"memberships/"+cashier,{schoolId:school,status:"active",roles:["registrar"],personId:"person-"+cashier,revision:1}),
   write(root+"people/person-"+cashier,{schoolId:school,kind:"staff",status:"active",authUid:cashier,displayName:"Cashier"}),
   write(root+"memberships/"+oversight,{schoolId:school,status:"active",roles:["school_admin"],personId:"person-"+oversight,revision:1}),
   write(root+"people/person-"+oversight,{schoolId:school,kind:"staff",status:"active",authUid:oversight,displayName:"Oversight"})
  ]);
  assert.equal((await call("setup",{},oversight)).canPost,false);
  await assert.rejects(call("create_fee",{yearId:"year",code:"OVERSIGHT",name:"Unauthorized",amountMinor:100},oversight),{code:"permission-denied"});
  const staff=await call("find_finance_staff",{staffPersonId:"person-"+cashier});
  assert.deepEqual(staff.staff.responsibilities,[]);
  const grant={staffPersonId:staff.staff.personId,expectedRevision:1,responsibilities:["cashier"],reason:"Assigned to cashier desk"};
  await assert.rejects(call("set_finance_responsibilities",{...grant,staffPersonId:"person-"+uid}),{code:"permission-denied"});
  await call("set_finance_responsibilities",grant);
  assert.equal((await call("setup",{},cashier)).capabilities.cashier,true);
  assert.equal((await call("setup",{},cashier)).capabilities.billing,false);
  await assert.rejects(call("create_fee",{yearId:"year",code:"CASHIER",name:"Unauthorized",amountMinor:100},cashier),{code:"permission-denied"});
  await assert.rejects(call("daily_journal",{date:"2026-12-07"},cashier),{code:"permission-denied"});
  await assert.rejects(call("set_finance_responsibilities",{...grant,responsibilities:["approver"]},cashier),{code:"permission-denied"});
  await assert.rejects(call("set_finance_responsibilities",grant),{code:"failed-precondition"});
  await call("set_finance_responsibilities",{...grant,expectedRevision:2,responsibilities:[],reason:"End cashier appointment"});
  await assert.rejects(call("setup",{},cashier),{code:"permission-denied"});
  assert.deepEqual((await db.doc(root+"memberships/"+cashier).get()).data().roles,["registrar"]);
  await assert.rejects(call("create_fee",{yearId:"year",code:"UNLINKED",name:"Unauthorized",amountMinor:100},"unlinked"),{code:"permission-denied"});
  for(const actor of ["teacher","registrar","student","platform-test","outsider"])await assert.rejects(call("setup",{},actor),{code:"permission-denied"});
  await assert.rejects(call("setup",{},uid,other),{code:"permission-denied"});
  await assert.rejects(call("statement",{personId:"foreign",yearId:"year"}),{code:"not-found"});
  assert.equal((await call("find_student",{studentNumber:"999"})).student,null);
  const fee=await call("create_fee",{yearId:"year",code:"TUITION",name:"Tuition",amountMinor:10000});
  await assert.rejects(call("create_fee",{yearId:"year",code:"tuition",name:"Changed",amountMinor:1}),{code:"already-exists"});
  await assert.rejects(post("post_charge","unregistered",0,{feeId:fee.feeId}),{code:"failed-precondition"});
  const chargeId=randomUUID(),charge=await post("post_charge","alice",0,{feeId:fee.feeId},chargeId);
  assert.equal(charge.balanceMinor,10000);assert.equal((await post("post_charge","alice",0,{feeId:fee.feeId},chargeId)).replayed,true);
  await assert.rejects(post("post_charge","alice",1,{feeId:fee.feeId}),{code:"already-exists"});
  await post("post_charge","bob",0,{feeId:fee.feeId});
  const payId=randomUUID(),payment={amountMinor:4000,method:"cash",reference:"TEST-123"};
  await assert.rejects(post("record_payment","alice",1,payment,payId),{code:"failed-precondition"});
  const openId=randomUUID();paymentSessionId=openId;const opened=await call("open_cashier_session",{requestId:openId,openingFloatMinor:1000});assert.equal(opened.session.expectedCashMinor,1000);
  assert.equal((await call("open_cashier_session",{requestId:openId,openingFloatMinor:1000})).replayed,true);
  await assert.rejects(call("open_cashier_session",{requestId:randomUUID(),openingFloatMinor:1000}),{code:"failed-precondition"});
  await assert.rejects(post("record_payment","alice",1,{...payment,cashierSessionId:randomUUID()}),{code:"failed-precondition"});
  const p=await post("record_payment","alice",1,payment,payId);assert.equal(p.balanceMinor,6000);
  assert.equal((await post("record_payment","alice",1,payment,payId)).replayed,true);
  await assert.rejects(post("record_payment","alice",1,{...payment,reference:"stale"}),{code:"failed-precondition"});
  await assert.rejects(post("record_payment","alice",2,{...payment,amountMinor:1},payId),{code:"already-exists"});
  await assert.rejects(post("record_payment","bob",1,{...payment,reference:" test-123 "}),{code:"already-exists"});
  await assert.rejects(post("record_payment","alice",2,{...payment,amountMinor:6001,reference:"too much"}),{code:"failed-precondition"});
  const racing=await Promise.allSettled([post("record_payment","alice",2,{amountMinor:1000,method:"cash",reference:"race-a"}),post("record_payment","alice",2,{amountMinor:1000,method:"cash",reference:"race-b"})]);
  assert.equal(racing.filter(x=>x.status==="fulfilled").length,1);assert.equal(racing.find(x=>x.status==="rejected").reason.code,"failed-precondition");
  await assert.rejects(post("reverse_entry","alice",3,{entryId:payId,reason:"Bypass"}),{code:"permission-denied"});
  await assert.rejects(post("request_reversal","alice",3,{entryId:chargeId,reason:"Would create credit"}),{code:"failed-precondition"});
  const reqId=randomUUID(),requestData={personId:"alice",yearId:"year",expectedRevision:3,requestId:reqId,entryId:payId,reason:"Duplicate recording correction"};
  const req=await call("request_reversal",requestData,reviewer);assert.equal(req.status,"pending");assert.equal((await call("request_reversal",requestData,reviewer)).replayed,true);
  assert.equal((await call("statement",{personId:"alice",yearId:"year"})).balanceMinor,5000);
  await assert.rejects(post("request_reversal","alice",3,{entryId:payId,reason:"Duplicate request"}),{code:"already-exists"});
  const approvalData={personId:"alice",yearId:"year",expectedRevision:3,requestId:randomUUID(),approvalId:req.approvalId};
  await assert.rejects(call("approve_reversal",approvalData,reviewer),{code:"permission-denied"});
  await assert.rejects(call("approve_reversal",approvalData,uid),{code:"permission-denied"});
  await assert.rejects(call("list_reversal_requests",{},"teacher"),{code:"permission-denied"});
  assert.equal((await call("list_reversal_requests",{},uid)).requests[0].canReview,false);
  assert.equal((await call("list_reversal_requests",{},third)).requests[0].canReview,true);
  await assert.rejects(call("approve_reversal",{...approvalData,personId:"bob",expectedRevision:1},third),{code:"not-found"});
  const rejection=await call("reject_reversal",{...approvalData,reason:"Review source first"},third);assert.equal(rejection.status,"rejected");
  assert.equal((await call("reject_reversal",{...approvalData,reason:"Review source first"},third)).replayed,true);
  await assert.rejects(call("approve_reversal",approvalData,third),{code:"failed-precondition"});
  const second=await call("request_reversal",{...requestData,requestId:randomUUID()},uid);
  const approval={...approvalData,approvalId:second.approvalId,requestId:randomUUID()};
  const reversal=await call("approve_reversal",approval,reviewer);assert.equal(reversal.balanceMinor,9000);
  assert.equal((await call("approve_reversal",approval,reviewer)).replayed,true);
  await assert.rejects(post("request_reversal","alice",4,{entryId:payId,reason:"Repeat"}),{code:"already-exists"});
  assert.equal((await call("list_reversal_requests",{},third)).requests.length,0);
  const session=(await call("current_cashier_session")).session;assert.equal(session.paymentCount,2);assert.equal(session.methods.cash,5000);assert.equal(session.expectedCashMinor,6000);
  const close={sessionId:session.sessionId,expectedRevision:session.revision,requestId:randomUUID(),countedCashMinor:5900,reason:"Cash short by one peso"};
  await assert.rejects(call("close_cashier_session",{...close,reason:""}),{code:"invalid-argument"});
  await assert.rejects(call("close_cashier_session",{...close,expectedRevision:1}),{code:"failed-precondition"});
  const closed=await call("close_cashier_session",close);assert.equal(closed.session.varianceMinor,-100);assert.equal((await call("close_cashier_session",close)).replayed,true);assert.equal((await call("current_cashier_session")).session,null);
  await assert.rejects(post("record_payment","alice",4,{amountMinor:100,method:"cash",reference:"after-close"}),{code:"failed-precondition"});
  const closingReview={sessionId:session.sessionId,expectedRevision:closed.session.revision,requestId:randomUUID(),outcome:"discrepancy_open",reason:"Investigate drawer shortfall"};
  await assert.rejects(call("review_cashier_closing",closingReview),{code:"permission-denied"});
  await assert.rejects(call("review_cashier_closing",{...closingReview,outcome:"matched"},third),{code:"failed-precondition"});
  const reviewed=await call("review_cashier_closing",closingReview,third);assert.equal(reviewed.session.status,"reviewed");assert.equal((await call("review_cashier_closing",closingReview,third)).replayed,true);
  assert.equal((await call("list_cashier_closings",{},third)).rows[0].reviewOutcome,"discrepancy_open");
  const setup=await call("setup");const journal=await call("daily_journal",{date:setup.postingDate});
  assert.equal(journal.rows.length,5);assert.equal(journal.pageTotals.chargesMinor,20000);assert.equal(journal.pageTotals.paymentsMinor,5000);assert.equal(journal.pageTotals.paymentCorrectionsMinor,4000);assert.equal(journal.pageTotals.methods.cash,5000);assert.ok(journal.rows.every(row=>row.actorName&&row.studentName));
  await assert.rejects(call("daily_journal",{date:setup.postingDate},"teacher"),{code:"permission-denied"});
  const statement=await call("statement",{personId:"alice",yearId:"year"});
  assert.equal(statement.balanceMinor,9000);assert.deepEqual(statement.entries.map(x=>x.sequence),[4,3,2,1]);assert.equal(statement.entries[0].reversesEntryId,payId);
  // Reviewed fee schedule and bounded batch use the exact same annual fee claims.
  await Promise.all([
   write(root+"academic_programs/basic",{schoolId:school,status:"active",name:"Basic education"}),
   ...["alice","bob"].map(p=>db.doc(root+"student_registrations/"+p).update({programId:"basic",gradeLevel:"7",revision:1}))
  ]);
  const nextFee=await call("create_fee",{yearId:"year",code:"LAB",name:"Laboratory",amountMinor:1200});
  const targets=await call("list_billing_targets",{yearId:"year"});assert.equal(targets.targets[0].registrationCount,2);
  const created=await call("create_fee_schedule",{yearId:"year",programId:"basic",gradeLevel:"7",feeId:nextFee.feeId});
  const scheduleId=created.schedule.scheduleId;
  await assert.rejects(call("preview_bulk_billing",{yearId:"year",scheduleId}),{code:"failed-precondition"});
  await assert.rejects(call("approve_fee_schedule",{yearId:"year",scheduleId,expectedRevision:1}),{code:"permission-denied"});
  await call("approve_fee_schedule",{yearId:"year",scheduleId,expectedRevision:1},third);
  const preview=await call("preview_bulk_billing",{yearId:"year",scheduleId});assert.equal(preview.eligibleCount,2);assert.equal(preview.totalMinor,2400);
  const batch={yearId:"year",scheduleId,previewHash:preview.previewHash,requestId:randomUUID()};
  await db.doc(root+"student_registrations/alice").update({revision:2});
  await assert.rejects(call("post_bulk_billing",batch),{code:"failed-precondition"});
  const refreshed=await call("preview_bulk_billing",{yearId:"year",scheduleId});
  const valid={...batch,previewHash:refreshed.previewHash};const posted=await call("post_bulk_billing",valid);assert.equal(posted.eligibleCount,2);
  assert.equal((await call("post_bulk_billing",valid)).replayed,true);
  const repeat=await call("preview_bulk_billing",{yearId:"year",scheduleId});assert.equal(repeat.eligibleCount,0);
  const aliceAfter=await call("statement",{personId:"alice",yearId:"year"});assert.equal(aliceAfter.balanceMinor,10200);
  await assert.rejects(post("post_charge","alice",aliceAfter.revision,{feeId:nextFee.feeId}),{code:"already-exists"});
  // Student portal must be school-authorized, identity-bound and read-only.
  const studentService=createStudentFinanceService({db}),aliceUid="alice-"+suffix,bobUid="bob-"+suffix;
  const own=(action,data={},actor=aliceUid,schoolId=school)=>studentService({auth:{uid:actor,token:{email:actor+"@example.invalid",email_verified:true}},data:{schoolId,action,...data}});
  await Promise.all([write(root+"memberships/"+aliceUid,{schoolId:school,status:"active",roles:["student"],personId:"alice"}),write(root+"memberships/"+bobUid,{schoolId:school,status:"active",roles:["student"],personId:"bob"}),db.doc(root+"people/alice").update({authUid:aliceUid}),db.doc(root+"people/bob").update({authUid:bobUid})]);
  assert.equal((await own("my_finance_setup")).enabled,false);
  await assert.rejects(own("my_statement",{yearId:"year"}),{code:"permission-denied"});
  const publication={enabled:true,expectedRevision:0,reason:"School authorized statement publication"};
  await assert.rejects(call("set_student_statement_policy",publication,"teacher"),{code:"permission-denied"});
  await assert.rejects(call("set_student_statement_policy",publication,"unlinked"),{code:"permission-denied"});
  const published=await call("set_student_statement_policy",publication);assert.equal(published.publicationPolicy.revision,1);
  await assert.rejects(call("set_student_statement_policy",{...publication,enabled:false}),{code:"failed-precondition"});
  const self=await own("my_finance_setup");assert.equal(self.enabled,true);assert.equal(self.years.length,1);
  const my=await own("my_statement",{yearId:"year"});assert.equal(my.balanceMinor,10200);assert.equal(my.entries.find(e=>e.type==="reverse_entry").description,"Account correction");assert.ok(my.entries.every(e=>!Object.hasOwn(e,"reference")&&!Object.hasOwn(e,"cashierSessionId")));
  assert.notEqual((await own("my_statement",{yearId:"year"},bobUid)).balanceMinor,my.balanceMinor);
  await assert.rejects(own("my_statement",{yearId:"year",personId:"bob"}),{code:"invalid-argument"});
  await assert.rejects(own("my_statement",{yearId:"year",accountId:"foreign"}),{code:"invalid-argument"});
  await assert.rejects(own("my_statement",{yearId:"year"},aliceUid,other),{code:"permission-denied"});
  await assert.rejects(own("my_statement",{yearId:"year"},"platform-test"),{code:"permission-denied"});
  await assert.rejects(own("my_statement",{yearId:"not-my-year"}),{code:"not-found"});
  await assert.rejects(own("my_statement",{yearId:"year",beforeSequence:2,expectedRevision:0}),{code:"failed-precondition"});
  await db.doc(root+"memberships/"+aliceUid).update({status:"suspended"});await assert.rejects(own("my_statement",{yearId:"year"}),{code:"permission-denied"});
  await db.doc(root+"memberships/"+aliceUid).update({status:"active"});await db.doc(root+"people/alice").update({authUid:bobUid});await assert.rejects(own("my_statement",{yearId:"year"}),{code:"permission-denied"});
  await db.doc(root+"people/alice").update({authUid:aliceUid});
  // Actual received funds are preserved as credit, never negative receivables or a second collection.
  paymentSessionId=randomUUID();await call("open_cashier_session",{requestId:paymentSessionId,openingFloatMinor:0});
  const excessReceipt=randomUUID(),excess={amountMinor:11000,method:"cash",reference:"EXCESS-1",allowExcess:true};
  const received=await post("record_payment","alice",aliceAfter.revision,excess,excessReceipt);assert.equal(received.balanceMinor,0);assert.equal(received.creditMinor,800);
  assert.equal((await post("record_payment","alice",aliceAfter.revision,excess,excessReceipt)).replayed,true);
  const fullReceipt=randomUUID();const full=await post("record_payment","alice",received.revision,{amountMinor:300,method:"cash",reference:"EXCESS-2",allowExcess:true},fullReceipt);assert.equal(full.balanceMinor,0);assert.equal(full.creditMinor,1100);
  await assert.rejects(post("record_payment","bob",2,excess),{code:"already-exists"});
  const nextCharge=await call("create_fee",{yearId:"year",code:"ACTIVITY",name:"Activity",amountMinor:1000});
  const charged=await post("post_charge","alice",full.revision,{feeId:nextCharge.feeId});assert.equal(charged.balanceMinor,1000);assert.equal(charged.creditMinor,1100);
  await assert.rejects(post("apply_credit","alice",charged.revision,{sourcePaymentId:excessReceipt,amountMinor:801}),{code:"failed-precondition"});
  await assert.rejects(post("apply_credit","bob",2,{sourcePaymentId:excessReceipt,amountMinor:100}),{code:"not-found"});
  await assert.rejects(call("apply_credit",{personId:"alice",yearId:"year",expectedRevision:charged.revision,requestId:randomUUID(),sourcePaymentId:excessReceipt,amountMinor:500},oversight),{code:"permission-denied"});
  const allocationId=randomUUID(),allocation={sourcePaymentId:excessReceipt,amountMinor:500};
  const applied=await post("apply_credit","alice",charged.revision,allocation,allocationId);assert.equal(applied.balanceMinor,500);assert.equal(applied.creditMinor,600);
  assert.equal((await post("apply_credit","alice",charged.revision,allocation,allocationId)).replayed,true);
  const creditStatement=await call("statement",{personId:"alice",yearId:"year"});
  assert.equal(creditStatement.creditSources.find(l=>l.sourcePaymentId===excessReceipt).remainingMinor,300);
  assert.equal(creditStatement.entries.find(e=>e.entryId===excessReceipt).amountMinor,11000);
  assert.equal(creditStatement.entries.find(e=>e.entryId===fullReceipt).deltaMinor,0);
  const studentCredit=await own("my_statement",{yearId:"year"});assert.equal(studentCredit.creditMinor,600);assert.equal(Object.hasOwn(studentCredit,"creditSources"),false);
  assert.ok(studentCredit.entries.every(e=>!Object.hasOwn(e,"sourcePaymentId")&&!Object.hasOwn(e,"reference")));
  await assert.rejects(post("request_reversal","alice",applied.revision,{entryId:excessReceipt,reason:"Payment has allocated credit"}),{code:"failed-precondition"});
  const allocationRequest=await post("request_reversal","alice",applied.revision,{entryId:allocationId,reason:"Correct allocation"});
  const reversedAllocation=await call("approve_reversal",{personId:"alice",yearId:"year",expectedRevision:applied.revision,requestId:randomUUID(),approvalId:allocationRequest.approvalId},third);
  assert.equal(reversedAllocation.balanceMinor,1000);assert.equal(reversedAllocation.creditMinor,1100);
  const receiptRequest=await post("request_reversal","alice",reversedAllocation.revision,{entryId:excessReceipt,reason:"Correct recorded receipt"});
  const reversedReceipt=await call("approve_reversal",{personId:"alice",yearId:"year",expectedRevision:reversedAllocation.revision,requestId:randomUUID(),approvalId:receiptRequest.approvalId},third);
  assert.equal(reversedReceipt.balanceMinor,11200);assert.equal(reversedReceipt.creditMinor,300);
  assert.equal((await call("statement",{personId:"alice",yearId:"year"})).creditSources.length,1);
  const creditSession=(await call("current_cashier_session")).session;assert.equal(creditSession.paymentCount,2);assert.equal(creditSession.methods.cash,11300);
  await call("close_cashier_session",{sessionId:creditSession.sessionId,expectedRevision:creditSession.revision,requestId:randomUUID(),countedCashMinor:11300,reason:""});
  const creditJournal=await call("daily_journal",{date:setup.postingDate});assert.equal(creditJournal.pageTotals.paymentsMinor,16300);assert.equal(creditJournal.pageTotals.creditsAllocatedMinor,500);assert.equal(creditJournal.pageTotals.creditAllocationCorrectionsMinor,500);assert.equal(creditJournal.pageTotals.creditMovementMinor,300);assert.equal(creditJournal.pageTotals.paymentCorrectionsMinor,15000);
  // Corrupt a receipt source in the emulator; both staff reads and new posting must fail closed.
  const {createHash}=await import("node:crypto"),aid=createHash("sha256").update(JSON.stringify(["alice","year"])).digest("hex"),lotRef=db.doc(root+"finance_student_accounts/"+aid+"/credit_lots/"+fullReceipt);
  await lotRef.update({remainingMinor:299});await assert.rejects(call("statement",{personId:"alice",yearId:"year"}),{code:"data-loss"});
  await lotRef.update({remainingMinor:300});
  const creditRace=await Promise.allSettled([post("apply_credit","alice",reversedReceipt.revision,{sourcePaymentId:fullReceipt,amountMinor:200}),post("apply_credit","alice",reversedReceipt.revision,{sourcePaymentId:fullReceipt,amountMinor:200})]);
  assert.equal(creditRace.filter(r=>r.status==="fulfilled").length,1);assert.equal(creditRace.find(r=>r.status==="rejected").reason.code,"failed-precondition");
  const afterRace=await call("statement",{personId:"alice",yearId:"year"});assert.equal(afterRace.creditMinor,100);assert.equal(afterRace.balanceMinor,11000);
  await call("set_student_statement_policy",{enabled:false,expectedRevision:1,reason:"Publication temporarily paused"});
  assert.equal((await own("my_finance_setup")).enabled,false);
  await assert.rejects(own("my_statement",{yearId:"year"}),{code:"permission-denied"});
  await write(root+"memberships/"+uid,{schoolId:school,status:"suspended",roles:["school_admin"]});await assert.rejects(call("statement",{personId:"alice",yearId:"year"}),{code:"permission-denied"});
 }finally{await deleteApp(app);}
});
