import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {createRequire} from "node:module";
import {readFileSync} from "node:fs";
const require=createRequire(new URL("../functions/package.json",import.meta.url));
const {createSchoolFinanceService,amount,nextBalance,operation}=require("./school-finance.js");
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
const emulator=process.env.FIRESTORE_EMULATOR_HOST||"";
test("Firestore emulator: posting, races, isolation, revocation and reversals",{skip:!emulator,timeout:90000},async()=>{
 assert.match(emulator,/^(127\.0\.0\.1|localhost):\d+$/,"Never run finance integration tests against production");
 const {initializeApp,deleteApp}=require("firebase-admin/app"),{getFirestore}=require("firebase-admin/firestore");
 const app=initializeApp({projectId:"demo-adminerva-finance"},"finance-"+randomUUID()),db=getFirestore(app),service=createSchoolFinanceService({db});
 const suffix=randomUUID().slice(0,8),school="finance-"+suffix,other="other-"+suffix,uid="admin-"+suffix;
 const write=(p,d)=>db.doc(p).set(d),root="schools/"+school+"/",root2="schools/"+other+"/";
 const call=(action,data={},actor=uid,schoolId=school)=>service({auth:{uid:actor,token:{email:actor+"@example.invalid",email_verified:true}},data:{schoolId,action,...data}});
 const post=(action,personId,expectedRevision,data={},requestId=randomUUID())=>call(action,{personId,yearId:"year",expectedRevision,requestId,...data});
 try{
  await Promise.all([write("platform_schools/"+school,{state:"active"}),write("platform_schools/"+other,{state:"active"}),write(root+"memberships/"+uid,{schoolId:school,status:"active",roles:["school_admin"]}),write(root+"memberships/teacher",{schoolId:school,status:"active",roles:["teacher"]}),write(root+"memberships/registrar",{schoolId:school,status:"active",roles:["registrar"]}),write(root+"memberships/student",{schoolId:school,status:"active",roles:["student"]}),write("platform_admins/platform-test",{status:"active",role:"platform_admin"}),write(root+"academic_years/year",{schoolId:school,status:"active",name:"2026–2027"}),write(root2+"people/foreign",{schoolId:other,kind:"student",status:"active",studentNumber:"999"}),...["alice","bob","unregistered"].map(p=>write(root+"people/"+p,{schoolId:school,kind:"student",status:"active",displayName:p,studentNumber:p})),...["alice","bob"].map(p=>write(root+"student_registrations/"+p,{schoolId:school,personId:p,yearId:"year",status:"active"}))]);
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
  const p=await post("record_payment","alice",1,payment,payId);assert.equal(p.balanceMinor,6000);
  assert.equal((await post("record_payment","alice",1,payment,payId)).replayed,true);
  await assert.rejects(post("record_payment","alice",1,{...payment,reference:"stale"}),{code:"failed-precondition"});
  await assert.rejects(post("record_payment","alice",2,{...payment,amountMinor:1},payId),{code:"already-exists"});
  await assert.rejects(post("record_payment","bob",1,{...payment,reference:" test-123 "}),{code:"already-exists"});
  await assert.rejects(post("record_payment","alice",2,{...payment,amountMinor:6001,reference:"too much"}),{code:"failed-precondition"});
  const racing=await Promise.allSettled([post("record_payment","alice",2,{amountMinor:1000,method:"cash",reference:"race-a"}),post("record_payment","alice",2,{amountMinor:1000,method:"cash",reference:"race-b"})]);
  assert.equal(racing.filter(x=>x.status==="fulfilled").length,1);assert.equal(racing.find(x=>x.status==="rejected").reason.code,"failed-precondition");
  await assert.rejects(post("reverse_entry","alice",3,{entryId:chargeId,reason:"Would create credit"}),{code:"failed-precondition"});
  const reversal=await post("reverse_entry","alice",3,{entryId:payId,reason:"Duplicate recording correction"});assert.equal(reversal.balanceMinor,9000);
  await assert.rejects(post("reverse_entry","alice",4,{entryId:payId,reason:"Repeat"}),{code:"already-exists"});
  const statement=await call("statement",{personId:"alice",yearId:"year"});
  assert.equal(statement.balanceMinor,9000);assert.deepEqual(statement.entries.map(x=>x.sequence),[4,3,2,1]);assert.equal(statement.entries[0].reversesEntryId,payId);
  await write(root+"memberships/"+uid,{schoolId:school,status:"suspended",roles:["school_admin"]});await assert.rejects(call("statement",{personId:"alice",yearId:"year"}),{code:"permission-denied"});
 }finally{await deleteApp(app);}
});
