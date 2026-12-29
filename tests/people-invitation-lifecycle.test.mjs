import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";

const require=createRequire(import.meta.url);
const {invitationIsActivePending}=require("../functions/people-directory.js");

test("only unexpired pending invitations block person archival",()=>{
  const now=1_000_000;
  assert.equal(invitationIsActivePending({status:"pending",expiresAt:{toMillis:()=>now+60_000}},now),true);
  assert.equal(invitationIsActivePending({status:"pending",expiresAt:{toMillis:()=>now-1}},now),false);
  assert.equal(invitationIsActivePending({status:"revoked",expiresAt:{toMillis:()=>now+60_000}},now),false);
  assert.equal(invitationIsActivePending({status:"accepted",expiresAt:{toMillis:()=>now+60_000}},now),false);
});

test("pending invitation without a readable expiry fails closed as active",()=>{
  assert.equal(invitationIsActivePending({status:"pending"},1_000_000),true);
});


import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
const {createInvitationAcceptanceService}=require("../functions/people-directory.js");
const schoolId="ads",email="demo+teacher1@example.test",uid="teacher-1";
function invitationKey(role,address=email){return createHash("sha256").update(role+"\0"+address).digest("hex").slice(0,48);}
function fixture({state="active",tenantPurpose,personStatus="active",invitationStatus="pending",expired=false,role="teacher",second=false,otherPerson=false,member=null}={}){
 const prefix="schools/"+schoolId+"/",key=invitationKey(role),personId="person1";
 const rows=new Map([
  ["platform_schools/"+schoolId,{state,tenantPurpose}],
  [prefix+"people/"+personId,{schoolId,kind:role==="student"?"student":"staff",status:personStatus,displayName:"Demo Teacher",revision:1}],
  [prefix+"invitations/"+key,{schoolId,email,personId,requestedRole:role,status:invitationStatus,expiresAt:{toMillis:()=>Date.now()+(expired?-60000:60000)},revision:1}]
 ]);
 if(second)rows.set(prefix+"invitations/"+invitationKey("registrar"),{schoolId,email,personId,requestedRole:"registrar",status:"pending",expiresAt:{toMillis:()=>Date.now()+60000},revision:1});
 if(otherPerson)rows.set(prefix+"people/other",{schoolId,kind:"staff",status:"active",authUid:uid});
 if(member)rows.set(prefix+"memberships/"+uid,member);
 const doc=path=>({path,id:path.split("/").at(-1)});
 const snap=path=>({exists:rows.has(path),id:path.split("/").at(-1),data:()=>rows.get(path)});
 const writes=[];
 const db={doc,collection:path=>({doc:()=>doc(path+"/audit"),where:(field,op,value)=>({limit:n=>({query:path,field,op,value,n})})}),
  runTransaction:async fn=>{
   const pending=[];
   const tx={get:async ref=>ref.query?{docs:[...rows.keys()].filter(path=>path.startsWith(ref.query+"/")&&path.split("/").length===ref.query.split("/").length+1&&rows.get(path)[ref.field]===ref.value).slice(0,ref.n).map(snap)}:snap(ref.path),
    set:(ref,value,options)=>pending.push([ref.path,options?.merge?{...rows.get(ref.path),...value}:value]),
    update:(ref,value)=>pending.push([ref.path,{...rows.get(ref.path),...value}]),
    create:(ref,value)=>pending.push([ref.path,value])};
   const result=await fn(tx);for(const [path,value] of pending){rows.set(path,value);writes.push(path);}return result;
  }};
 const accept=createInvitationAcceptanceService({db});
 return {rows,writes,prefix,key,accept:(data={schoolId},token={email,email_verified:true})=>accept({auth:{uid,token},data})};
}
test("verified plus-address staff invitation activates only the intended school person and is idempotent",async()=>{
 const f=fixture();
 const result=await f.accept();assert.equal(result.role,"teacher");
 assert.equal(f.rows.get(f.prefix+"people/person1").authUid,uid);
 assert.equal(f.rows.get(f.prefix+"memberships/"+uid).personId,"person1");
 assert.equal(f.rows.get(f.prefix+"invitations/"+f.key).status,"accepted");
 const writes=f.writes.length;await f.accept();assert.equal(f.writes.length,writes);
});
test("email lookup refuses unverified, wrong alias, draft, revoked, expired, ambiguous and student-only invitations",async()=>{
 for(const options of [{state:"draft"},{invitationStatus:"revoked"},{expired:true},{second:true},{role:"student"},{personStatus:"archived"},{otherPerson:true},{member:{schoolId,status:"active",roles:["teacher"],personId:"other"}}]){
  const f=fixture(options);await assert.rejects(f.accept());assert.equal(f.writes.length,0);
 }
 const f=fixture();await assert.rejects(f.accept({schoolId},{email:"demo@example.test",email_verified:true}));
 await assert.rejects(f.accept({schoolId},{email,email_verified:false}));
 assert.equal(f.writes.length,0);
});
test("explicit staff invitation remains supported and cannot bypass email or school checks",async()=>{
 const f=fixture();await assert.rejects(f.accept({schoolId,invitationId:f.key},{email:"demo+teacher2@example.test",email_verified:true}));
 assert.equal(f.writes.length,0);
 assert.equal((await f.accept({schoolId,invitationId:f.key})).role,"teacher");
});
test("new login email provisioning uses existing platform account authority and no automatic reset of existing accounts",()=>{
 const read=path=>readFileSync(new URL("../"+path,import.meta.url),"utf8");
 const client=read("js/school-admin/people-access.mjs"),platform=read("js/core/platform-users.mjs"),join=read("join-school.html");
 assert.match(client,/platformOverride!==true\|\|assistMode\(\)!=="assist"/);
 assert.match(client,/platformUserApi\(\{action:"create",email:details.email/);
 assert.match(client,/await sendPasswordResetEmail\(auth,result.account.email\)/);
 assert.match(platform,/await sendPasswordResetEmail\(auth,createdEmail\)/);
 assert.match(join,/Invitation ID \(optional for staff\)/);
});

test("narrow school directory release deploys both callable consumers",()=>{
 const workflow=readFileSync(new URL("../.github/workflows/firebase-deploy.yml",import.meta.url),"utf8");
 assert.match(workflow,/scope == 'school_directory'\n\s+run: .*--only functions:peopleDirectory,functions:acceptSchoolInvitation --non-interactive/);
});

import {staffOnboardingReadiness} from "../js/school-admin/staff-onboarding-readiness.mjs";
test("ordinary invitation acceptance refuses a designated demo even with active or pilot state",async()=>{
 for(const state of ["active","pilot","draft"]){
  const f=fixture({state,tenantPurpose:"demo"});
  await assert.rejects(f.accept());await assert.rejects(f.accept({schoolId,invitationId:f.key}));
  assert.equal(f.writes.length,0);
 }
});
test("demo admission fence covers expedited staff, test-student and restore operations",()=>{
 const {assertDemoAdmissionBlocked}=require("../functions/people-directory.js");
 assert.throws(()=>assertDemoAdmissionBlocked({tenantPurpose:"demo",state:"active"}),/Demonstration account admission/);
 assert.doesNotThrow(()=>assertDemoAdmissionBlocked({state:"active"}));
 const source=readFileSync(new URL("../functions/people-directory.js",import.meta.url),"utf8");
 assert.match(source,/DEMO_ADMISSION_ACTIONS=new Set\(\["activate_test_student_access","activate_linked_staff","restore_access","recover_student_account"\]\)/);
 assert.match(source,/const admission=DEMO_ADMISSION_ACTIONS.has\(input.action\);[\s\S]*?assertDemoAdmissionBlocked\(school.data\(\)\)/);
});
test("staff readiness distinguishes invitation, directory link, membership and unknown login evidence",()=>{
 const person={kind:"staff",status:"active",accountLinked:false},now=1000;
 const read=(changes={})=>staffOnboardingReadiness({person,invitations:[],now,...changes});
 assert.equal(read().state,"not_linked");
 assert.match(read({schoolState:"draft"}).message,/invitation acceptance and staff appointments are not available/);
 assert.equal(read({invitations:[{status:"pending",expiresAt:2000}]}).state,"pending");
 assert.equal(read({invitations:[{status:"pending",expiresAt:500}]}).state,"expired");
 assert.equal(read({invitations:[{status:"pending",expiresAt:null}]}).state,"review");
 assert.equal(read({invitations:[{status:"accepted"}]}).state,"review");
 assert.equal(read({invitations:null}).state,"unavailable");
 assert.equal(read({invitations:Array(50).fill({status:"revoked"})}).state,"review");
 assert.equal(read({person:{...person,accountLinked:true}}).state,"review");
 assert.equal(read({person:{...person,accountLinked:true},membership:{status:"suspended"}}).state,"member_inactive");
 const active=read({person:{...person,accountLinked:true},membership:{status:"active"}});
 assert.equal(active.state,"member_active");
 assert.match(active.message,/have not been checked/);
 assert.equal(read({person:{...person,status:"archived"}}).state,"inactive");
});

import {normalizeStaffBatch,prepareStaffBatch} from "../js/school-admin/staff-invitation-batch.mjs";
test("staff batch requires distinct exact email addresses, current person revisions and staff roles",()=>{
 const people=[{personId:"p1",displayName:"Teacher 1",revision:1},{personId:"p2",displayName:"Teacher 2",revision:2}];
 const rows=[{personId:"p1",email:"demo+1@example.test",role:"teacher"},{personId:"p2",email:"DEMO+2@example.test",role:"registrar"}];
 assert.equal(normalizeStaffBatch(rows,people)[1].email,"demo+2@example.test");
 assert.equal(normalizeStaffBatch(rows,people)[1].expectedPersonRevision,2);
 assert.throws(()=>normalizeStaffBatch([rows[0],{...rows[1],email:"DEMO+1@example.test"}],people),/unique/);
 assert.throws(()=>normalizeStaffBatch([rows[0],{...rows[1],personId:"p1"}],people),/unique/);
 assert.throws(()=>normalizeStaffBatch([{...rows[0],role:"student"}],people),/staff profile and role/);
 assert.throws(()=>normalizeStaffBatch([{...rows[0],email:"invalid"}],people),/valid exact email/);
});
test("batch preparation stops at uncertain invitation or login or email and never replays",async()=>{
 const rows=[{personId:"p1",email:"a@example.test"},{personId:"p2",email:"b@example.test"},{personId:"p3",email:"c@example.test"}];
 for(const failAt of ["invite","login","email"]){
  const calls=[];
  const run=await prepareStaffBatch(rows,{checkScope(){},provision:true,
   invite:async row=>{calls.push("invite:"+row.personId);if(row.personId==="p2"&&failAt==="invite")throw Error();return {invitationId:"i",status:"pending"};},
   createLogin:async row=>{calls.push("login:"+row.personId);if(row.personId==="p2"&&failAt==="login")throw Error();return {uid:row.personId,email:row.email};},
   sendSetup:async row=>{calls.push("email:"+row.personId);if(row.personId==="p2"&&failAt==="email")throw Error();}
  });
  assert.equal(run[0].state,"prepared");assert.equal(run[2].state,"not_started");
  assert.equal(run[1].invitationConfirmed,failAt!=="invite");assert.equal(run[1].loginConfirmed,failAt==="email");
  assert.equal(run[1].emailRequestConfirmed,false);assert.equal(calls.some(value=>value.endsWith(":p3")),false);
 }
});
test("batch stops on scope changes and invitation-only never creates logins",async()=>{
 let valid=true,invites=0;
 const rows=[{personId:"p1"},{personId:"p2"}];
 const results=await prepareStaffBatch(rows,{checkScope(){if(!valid)throw Error();},invite:async()=>{invites++;valid=false;return {status:"pending",invitationId:"i"};},createLogin(){throw Error("must not run");},sendSetup(){throw Error("must not run");}});
 assert.equal(invites,1);assert.equal(results[0].invitationConfirmed,true);assert.equal(results[1].state,"not_started");
});
test("batch server refuses conflicting invitation history while preserving exact pending reuse",()=>{
 const {assertBatchStaffInvitationHistory}=require("../functions/people-directory.js");
 const row={schoolId:"demo",personId:"person",email:"a@example.test",status:"pending"};
 const snap=(id,data=row)=>({size:1,docs:[{id,data:()=>data}]});
 const empty={size:0,docs:[]},input={schoolId:"demo",personId:"person",email:"a@example.test",invitationId:"exact",personMatches:empty,emailMatches:empty};
 assert.doesNotThrow(()=>assertBatchStaffInvitationHistory(input));
 assert.throws(()=>assertBatchStaffInvitationHistory({...input,personMatches:snap("different",row),emailMatches:snap("different",row),recoveryRevisions:new Map([["different",2]])}),/Conflicting/);
 assert.doesNotThrow(()=>assertBatchStaffInvitationHistory({...input,personMatches:snap("exact"),emailMatches:snap("exact")}));
 assert.throws(()=>assertBatchStaffInvitationHistory({...input,personMatches:snap("other")}),/Conflicting invitation/);
 assert.throws(()=>assertBatchStaffInvitationHistory({...input,emailMatches:snap("exact",{...row,status:"revoked"})}),/Conflicting invitation/);
 assert.throws(()=>assertBatchStaffInvitationHistory({...input,emailMatches:{size:51,docs:[]}}),/too large/);
});


test("a demo-reserved login cannot accept ordinary invitations even with an exact verified email",async()=>{
 const f=fixture();
 f.rows.set("platform_test_accounts/"+uid,{kind:"demo",status:"reserved",schoolId:"demo-other",uid});
 await assert.rejects(f.accept(),/reserved/);
 await assert.rejects(f.accept({schoolId,invitationId:f.key}),/reserved/);
 assert.equal(f.writes.length,0);
});

import {staffAliases,staffInvitationReview,staffBatchError} from "../js/school-admin/staff-invitation-batch.mjs";
test("alias filling is explicit, bounded, and does not accept an already aliased mailbox",()=>{
 assert.deepEqual(staffAliases("demo@gmail.com","t",1,3),["demo+t1@gmail.com","demo+t2@gmail.com","demo+t3@gmail.com"]);
 assert.throws(()=>staffAliases("demo+t1@gmail.com","t",1,2));
 assert.throws(()=>staffAliases("demo@gmail.com","t",1,13));
});
test("staff review accepts only exact pending history and current unlinked profile",()=>{
 const row={personId:"p",role:"teacher",expectedPersonRevision:1};
 const record={person:{personId:"p",kind:"staff",status:"active",revision:1,accountLinked:false},invitations:[]};
 assert.equal(staffInvitationReview(row,record,"i").blocked,undefined);
 assert.equal(staffInvitationReview(row,{...record,invitations:[{invitationId:"i",requestedRole:"teacher",status:"pending"}]},"i").blocked,undefined);
 assert.ok(staffInvitationReview(row,{...record,invitations:[{invitationId:"wrong",requestedRole:"teacher",status:"pending"}]},"i").blocked);
 assert.ok(staffInvitationReview(row,{...record,person:{...record.person,revision:2}},"i").blocked);
 assert.ok(staffInvitationReview(row,{...record,invitations:Array(50).fill({})},"i").blocked);
});
test("preflight reviews all rows first, skips read-only conflicts and never resets existing accounts",async()=>{
 const rows=["a","b","c"].map(personId=>({personId,email:personId+"@example.test"})),calls=[];
 const result=await prepareStaffBatch(rows,{checkScope(){},provision:true,
  review:async row=>{calls.push("review:"+row.personId);return row.personId==="a"?{blocked:"conflict"}:row.personId==="b"?{existingLogin:true}:{};},
  confirmReview:()=>{calls.push("confirm");return true;},
  invite:async row=>{calls.push("invite:"+row.personId);return {status:"pending",invitationId:"i"};},
  createLogin:async row=>{calls.push("login:"+row.personId);return {uid:row.personId,email:row.email};},
  sendSetup:async row=>calls.push("email:"+row.personId)});
 assert.deepEqual(calls,["review:a","review:b","review:c","confirm","invite:b","invite:c","login:c","email:c"]);
 assert.deepEqual(result.map(row=>row.state),["review_blocked","existing_login","prepared"]);
});
test("preflight read failure or declined confirmation writes nothing; diagnostic text is bounded",async()=>{
 for(const fail of [true,false]){
  const result=await prepareStaffBatch([{personId:"a"},{personId:"b"}],{checkScope(){},
   review:async row=>{if(fail&&row.personId==="b")throw Object.assign(Error("private provider detail"),{code:"functions/unavailable"});return {};},
   confirmReview:()=>false,invite:()=>assert.fail("No writes before review confirmation")});
  assert.ok(result.every(row=>!row.invitationConfirmed));
  if(fail)assert.match(result[1].error,/service is unavailable/);
 }
 assert.doesNotMatch(staffBatchError(Object.assign(Error("secret"),{code:"functions/internal"})),/secret/);
});

import {isMissingStaffLogin} from "../js/school-admin/staff-invitation-batch.mjs";
test("only explicit callable account absence permits missing-login preparation",()=>{
 assert.equal(isMissingStaffLogin({code:"functions/not-found",message:"No account matches that exact email or account ID."}),true);
 for(const error of [{code:"functions/not-found",message:"NOT FOUND"},{code:"functions/not-found"},{code:"functions/unavailable",message:"No account matches that exact email or account ID."}])assert.equal(isMissingStaffLogin(error),false);
});
test("awaited explicit confirmation starts writes only after approval and scope recheck",async()=>{
 const rows=[{personId:"a"},{personId:"b"}];
 for(const mode of ["approve","cancel","scope"]){
  let valid=true,confirmChoice,invites=0;
  const run=prepareStaffBatch(rows,{checkScope(){if(!valid)throw Error("Scope changed");},review:async()=>({}),
   confirmReview:()=>new Promise(resolve=>{confirmChoice=resolve;}),
   invite:async()=>{invites++;return {status:"pending",invitationId:"i"};}});
  while(!confirmChoice)await Promise.resolve();
  assert.equal(invites,0);
  if(mode==="scope")valid=false;
  confirmChoice(mode!=="cancel");
  const result=await run;
  assert.equal(invites,mode==="approve"?2:0);
  if(mode==="cancel")assert.deepEqual(result.map(row=>row.state),["review_cancelled","review_cancelled"]);
  if(mode==="scope")assert.equal(result[0].state,"review_unavailable");
 }
});
test("staff confirmation is a non-modal section with cancellation, tab navigation and local progress",()=>{
 const read=path=>readFileSync(new URL("../"+path,import.meta.url),"utf8");
 const client=read("js/school-admin/people-access.mjs"),html=read("people-access.html");
 assert.match(html,/<section id="pa-batch-staff-confirm-panel"[^>]*hidden/);
 assert.doesNotMatch(html,/id="pa-batch-staff-confirm-dialog"/);
 assert.match(html,/dialog:not\(\[open\]\)\{display:none!important;pointer-events:none\}/);
 assert.match(html,/id="pa-batch-staff-outcome"/);
 assert.match(client,/confirmReview:async reviewed=>/);
 assert.match(client,/panel\.hidden=false/);
 assert.match(client,/settleStaffBatchConfirmation\(activeTab\(\)==="invites"\)/);
 assert.match(client,/if\(target!=="invites"&&staffBatchConfirmation\)settleStaffBatchConfirmation\(false\)/);
 assert.match(client,/isMissingStaffLogin\(error\)/);
});

test("reviewed roster enrollment and school-access confirmation avoid duplicate input",()=>{
 const client=readFileSync(new URL("../js/school-admin/people-access.mjs",import.meta.url),"utf8");
 const page=readFileSync(new URL("../people-access.html",import.meta.url),"utf8");
 assert.doesNotMatch(client,/Explain this reviewed roster-to-course enrollment/);
 assert.match(client,/reasonText="Reviewed roster-to-course enrollment"/);
 assert.match(client,/performAcademic\("bulk_enroll_students",\{personIds,offeringId,reason:reasonText\}\)/);
 const access=client.slice(client.indexOf('get("pa-suspension-form").addEventListener("submit"'),client.indexOf("function reconciliationTabLabel"));
 assert.match(access,/!accessChange\|\|pendingWrite/);
 assert.match(access,/targetUid:change.targetUid,expectedRevision:change.expectedRevision,reason/);
 assert.doesNotMatch(access,/\bconfirm\(/);
 assert.match(page,/id="pa-access-change-confirm"[^>]*type="submit"/);
 assert.match(page,/id="pa-access-reason-label"/);
});

test("reload recovery reviews existing preparations without opening confirmation or invoking writes",async()=>{
 const rows=[{personId:"a"},{personId:"b"}],calls=[];
 const results=await prepareStaffBatch(rows,{reviewOnly:true,provision:true,checkScope(){},
  review:async row=>{calls.push(row.personId);return row.personId==="a"?{existingLogin:true,invitation:"Matching pending invitation"}:{blocked:"Conflict"};},
  confirmReview:()=>assert.fail("Read-only recovery must not confirm"),
  invite:()=>assert.fail("Read-only recovery must not write"),
  createLogin:()=>assert.fail("Read-only recovery must not create login"),
  sendSetup:()=>assert.fail("Read-only recovery must not send email")});
 assert.deepEqual(calls,["a","b"]);assert.deepEqual(results.map(row=>row.state),["review_complete","review_blocked"]);
 assert.equal(results[0].review.existingLogin,true);
 assert.ok(results.every(row=>!row.invitationConfirmed&&!row.loginConfirmed&&!row.emailRequestConfirmed));
 await assert.rejects(prepareStaffBatch(rows,{reviewOnly:true,checkScope(){},invite:()=>assert.fail("No review cannot write")}),/read-only review/);
});

test("demo revoked history recovery is exact, revision-bound and rejects cross-person or prior admission",()=>{
 const {assertBatchStaffInvitationHistory}=require("../functions/people-directory.js");
 const row={schoolId:"demo",personId:"p",email:"a@example.test",requestedRole:"teacher",status:"revoked",revision:2};
 const snap=(id,data)=>({size:1,docs:[{id,data:()=>data}]});
 const input={schoolId:"demo",personId:"p",email:"a@example.test",invitationId:"exact",role:"teacher",personMatches:snap("exact",row),emailMatches:snap("exact",row),recoveryRevisions:new Map([["exact",2]])};
 assert.doesNotThrow(()=>assertBatchStaffInvitationHistory(input));
 assert.throws(()=>assertBatchStaffInvitationHistory({...input,recoveryRevisions:new Map([["exact",1]])}),/Conflicting/);
 for(const altered of [{...row,email:"other@example.test"},{...row,personId:"other"},{...row,schoolId:"other"},{...row,acceptedByUid:"prior"},{...row,demoAdmissionReview:{status:"prepared_only"}},{...row,requestedRole:"registrar"}])
   assert.throws(()=>assertBatchStaffInvitationHistory({...input,emailMatches:snap("exact",altered)}),/Conflicting/);
 const record={person:{personId:"p",kind:"staff",status:"active",revision:1,accountLinked:false},invitations:[{invitationId:"exact",status:"revoked",requestedRole:"teacher",revision:2,recoverableDemoRevocation:true}]};
 assert.deepEqual(staffInvitationReview({personId:"p",role:"teacher",expectedPersonRevision:1},record,"exact").reviewedRevocations,[{invitationId:"exact",revision:2}]);
 assert.ok(staffInvitationReview({personId:"p",role:"teacher",expectedPersonRevision:1},{...record,invitations:[{...record.invitations[0],recoverableDemoRevocation:false}]},"exact").blocked);
 assert.ok(staffInvitationReview({personId:"p",role:"teacher",expectedPersonRevision:1},{...record,invitations:[{...record.invitations[0],invitationId:"different"}]},"exact").blocked);
});
test("person inspection dialogs live outside hidden tab panels and close before tab shortcut",()=>{
 const client=readFileSync(new URL("../js/school-admin/people-access.mjs",import.meta.url),"utf8"),html=readFileSync(new URL("../people-access.html",import.meta.url),"utf8");
 assert.ok(html.indexOf('<dialog id="pa-person-detail-dialog"')>html.indexOf('id="pa-access"'));
 assert.match(client,/if\(detail\?\.open&&detail\.contains\(button\)\)/);
 assert.match(client,/\+\+detailRun;detail\.close\(\);\s*}\s*setTab\(tab\)/);
});

test("unified invitation creates or reuses one school staff profile atomically",async()=>{
 const {createPeopleDirectoryService}=require("../functions/people-directory.js");
 const {createHash}=require("node:crypto");
 const schoolId="demo-school",uid="school-admin",email="new.teacher@example.test",role="teacher",prefix="schools/"+schoolId+"/";
 const school={state:"active",compatibilityMode:"v4_only",provisioningMode:"standard",productionAuthorized:true};
 const member={schoolId,status:"active",roles:["school_admin"],revision:1};
 const rows=new Map([["platform_schools/"+schoolId,school],[prefix+"memberships/"+uid,member]]);
 const snap=path=>({exists:rows.has(path),id:path.split("/").at(-1),data:()=>rows.get(path)});
 const ref=path=>({path,id:path.split("/").at(-1),get:async()=>snap(path)});
 let serial=0;
 const collection=(path,filters=[],cap=Infinity,after="")=>({
  doc:id=>ref(path+"/"+(id||"audit-"+(++serial))),where:(key,op,value)=>collection(path,[...filters,[key,value]],cap,after),limit:n=>collection(path,filters,n,after),
  orderBy:()=>collection(path,filters,cap,after),startAfter:id=>collection(path,filters,cap,id),
  get:async()=>{const docs=[...rows.keys()].filter(key=>key.startsWith(path+"/")&&key.split("/").length===path.split("/").length+1&&key.split("/").at(-1)>after&&filters.every(([field,value])=>rows.get(key)[field]===value)).sort().slice(0,cap).map(snap);return {size:docs.length,docs};}
 });
 const writes=[],db={doc:ref,collection,runTransaction:async fn=>{
  const pending=[];const result=await fn({get:r=>r.get(),create:(r,v)=>{assert(!rows.has(r.path));pending.push([r.path,v]);},update:(r,v)=>pending.push([r.path,{...rows.get(r.path),...v}]),set:(r,v)=>pending.push([r.path,v])});
  for(const [path,value] of pending){rows.set(path,value);writes.push(path);}return result;
 }};
 let mailEnabled=false,mailOutcome="accepted";const providerCalls=[];
 const mailTransport={enabled:()=>mailEnabled,prepare:async()=>async job=>{providerCalls.push(job);if(mailOutcome==="timeout")throw Error("network timeout");return {state:mailOutcome};}};
 const service=createPeopleDirectoryService({db,mailTransport});
 const request=data=>({auth:{uid,token:{email:"admin@example.test",email_verified:true}},data:{schoolId,...data}});
 const invite={action:"invite",role,email,unifiedStaff:true,createStaffProfile:true,displayName:"New Teacher"};
 const key=createHash("sha256").update(role+"\0"+email).digest("hex").slice(0,48);
 const conflictPath=prefix+"invitations/conflict";
 rows.set(conflictPath,{schoolId,email,personId:"other",requestedRole:"registrar",status:"pending"});
 await assert.rejects(service(request(invite)),/Conflicting invitation/);assert.equal(writes.length,0);rows.delete(conflictPath);
 await assert.rejects(service(request({...invite,role:"student"})));assert.equal(writes.length,0);
 const first=await service(request(invite));assert.equal(first.invitationId,key);assert.equal(first.personCreated,true);assert.equal(first.status,"pending");
 assert.equal(rows.get(prefix+"people/"+first.personId).kind,"staff");
 assert.equal(rows.get(prefix+"invitations/"+key).personId,first.personId);
 assert.equal(rows.get(prefix+"people/"+first.personId).authUid,null);
 assert.equal([...rows.keys()].filter(key=>key.includes("/memberships/")).length,1);
 const n=writes.length,again=await service(request(invite));assert.equal(again.personId,first.personId);assert.equal(again.personCreated,false);assert.equal(writes.length,n);
 await assert.rejects(service(request({...invite,displayName:"Different Person"})),/existing profile/);assert.equal(writes.length,n);
 await assert.rejects(service(request({...invite,createStaffProfile:false,personId:first.personId,expectedPersonRevision:2})),/profile changed/);
 const reused=await service(request({action:"invite",role,email,personId:first.personId,unifiedStaff:true,expectedPersonRevision:1}));assert.equal(reused.personId,first.personId);assert.equal(reused.personCreated,false);assert.equal(writes.length,n);
 member.roles=["teacher"];await assert.rejects(service(request(invite)));assert.equal(writes.length,n);
 member.roles=["school_admin"];
 const invitePath=prefix+"invitations/"+key,prior=rows.get(invitePath);
 let listing=await service(request({action:"list_onboarding_invitations"}));
 assert.equal(listing.items[0].state,"invited");assert.equal(listing.items[0].canShare,true);assert.equal(listing.items[0].canRenew,false);
 rows.set(invitePath,{...prior,expiresAt:{toMillis:()=>Date.now()-1000}});
 listing=await service(request({action:"list_onboarding_invitations"}));assert.equal(listing.items[0].canRenew,true);
 const renew={action:"invite",role,email,personId:first.personId,unifiedStaff:true,expectedPersonRevision:1,expectedInvitationRevision:1};
 await assert.rejects(service(request({...renew,expectedInvitationRevision:99})),/reviewed invitation changed/);assert.equal(writes.length,n);
 await service(request(renew));assert.equal(rows.get(invitePath).revision,2);
 rows.set(invitePath,{...rows.get(invitePath),status:"revoked",revision:3});
 const reissue={...renew,expectedInvitationRevision:3,reviewedRevocations:[{invitationId:key,revision:3}]};
 const beforeRecovery=writes.length;
 await assert.rejects(service(request(reissue)));assert.equal(writes.length,beforeRecovery);
 Object.assign(school,{state:"draft",tenantPurpose:"demo",productionAuthorized:false});
 rows.set("platform_admins/"+uid,{role:"platform_admin",status:"active"});
 listing=await service(request({action:"list_onboarding_invitations",platformMode:"assist"}));assert.equal(listing.items[0].canReissue,true);
 await assert.rejects(service(request({...reissue,platformMode:"assist",expectedInvitationRevision:2})),/reviewed invitation changed/);
 assert.equal(writes.length,beforeRecovery);
 const recovered=await service(request({...reissue,platformMode:"assist"}));assert.equal(recovered.personId,first.personId);assert.equal(recovered.invitationId,key);
 assert.equal(rows.get(invitePath).revision,4);assert.equal(rows.get(invitePath).status,"pending");assert.equal(rows.get(prefix+"people/"+first.personId).authUid,null);
 assert.equal([...rows.keys()].filter(key=>key.startsWith(prefix+"people/")).length,1);
 assert.equal([...rows.keys()].filter(key=>key.includes("/memberships/")).length,1);
 const send={action:"send_invitation_email",invitationId:key,expectedRevision:4,platformMode:"assist"};
 const beforeMail=writes.length;
 assert.equal((await service(request(send))).delivery,"not_configured");assert.equal(writes.length,beforeMail);assert.equal(providerCalls.length,0);
 mailEnabled=true;
 await assert.rejects(service(request({...send,platformMode:""})),/System Admin Assist/);
 await assert.rejects(service(request({...send,expectedRevision:3})),/Refresh/);
 assert.equal(providerCalls.length,0);
 const sent=await service(request(send));assert.equal(sent.delivery,"accepted");assert.equal(providerCalls.length,1);
 assert.equal(providerCalls[0].email,email);assert.equal(providerCalls[0].schoolId,schoolId);assert.equal(providerCalls[0].draft,true);
 assert.equal(rows.get(invitePath).status,"pending");assert.equal(rows.get(invitePath).revision,4);
 assert.equal((await service(request(send))).delivery,"accepted");assert.equal(providerCalls.length,1);
 const repeated=await service(request({...invite,platformMode:"assist",sendEmail:true}));assert.equal(repeated.delivery,"accepted");assert.equal(providerCalls.length,1);
 rows.get(invitePath).mailDelivery.startedAt-=301000;mailOutcome="timeout";
 assert.equal((await service(request(send))).delivery,"uncertain");assert.equal(providerCalls.length,2);
 assert.equal((await service(request(send))).delivery,"uncertain");assert.equal(providerCalls.length,2);
 assert.equal(rows.get(invitePath).mailDelivery.state,"uncertain");
 assert.equal(rows.get(prefix+"people/"+first.personId).authUid,null);
 assert.equal([...rows.keys()].filter(key=>key.startsWith(prefix+"people/")).length,1);
 assert.equal([...rows.keys()].filter(key=>key.includes("/memberships/")).length,1);
});

test("bulk staff invitations validate every row, reuse canonical writer and stop on uncertain receipt",async()=>{
 const {normalizeUnifiedStaffInvites,prepareUnifiedStaffInvites}=await import("../js/school-admin/staff-invitation-batch.mjs");
 const rows=normalizeUnifiedStaffInvites([["First","FIRST@example.test"],["Second","second@example.test","registrar"]]);
 assert.equal(rows[0].email,"first@example.test");assert.equal(rows[1].role,"registrar");
 assert.throws(()=>normalizeUnifiedStaffInvites([["A","same@example.test"],["B","SAME@example.test"]]),/duplicate/);
 assert.throws(()=>normalizeUnifiedStaffInvites([["A","invalid"]]));
 assert.throws(()=>normalizeUnifiedStaffInvites(Array.from({length:101},(_,i)=>["A",i+"@example.test"])));
 const key="a".repeat(48),schoolId="demo-school";
 for(const mode of ["success","wrong-school","wrong-email","timeout"]){
  const calls=[];
  const outcome=await prepareUnifiedStaffInvites(rows,{schoolId,checkScope(){},invite:async row=>{calls.push(row.email);if(mode==="timeout")throw Object.assign(Error("timeout"),{code:"functions/unavailable"});return {schoolId:mode==="wrong-school"?"other":schoolId,email:mode==="wrong-email"?"other@example.test":row.email,role:row.role,personId:"p1",invitationId:key,status:"pending"};}});
  assert.equal(outcome.stopped,mode!=="success");
  assert.equal(calls.length,mode==="success"?2:1);
  assert.equal(outcome.results[0].state,mode==="success"?"invited":"attention");
  assert.equal(outcome.results[1].state,mode==="success"?"invited":"not_started");
 }
});

test("invitation workspace states reflect exact school membership and do not infer login readiness",()=>{
 const {invitationWorkspaceState}=require("../functions/people-directory.js");
 const schoolId="school-one",invitationId="invite",now=1000;
 const invitation={schoolId,personId:"p",requestedRole:"teacher",status:"pending",expiresAt:{toMillis:()=>2000}};
 const person={schoolId,status:"active",kind:"staff",authUid:null};
 const membership={schoolId,personId:"p",roles:["teacher"],status:"active"};
 const state=(changes={})=>invitationWorkspaceState({schoolId,invitationId,invitation,person,now,...changes}).state;
 assert.equal(state(),"invited");
 assert.equal(state({now:3000}),"attention");
 assert.equal(state({invitation:{...invitation,status:"revoked"}}),"attention");
 assert.equal(state({person:{...person,authUid:"u"},invitation:{...invitation,status:"accepted",acceptedByUid:"u"},membership}),"active");
 assert.equal(state({person:{...person,authUid:"u"},invitation:{...invitation,status:"accepted",acceptedByUid:"u"},membership:{...membership,schoolId:"other-school"}}),"attention");
 assert.equal(state({person:{...person,authUid:"u"},invitation:{...invitation,status:"accepted",acceptedByUid:"u"},membership:{...membership,status:"suspended"}}),"suspended");
 assert.equal(state({person:{...person,authUid:"u"},invitation:{...invitation,status:"demo_staged",stagedUid:"u"},membership:{...membership,status:"suspended",demoPreparation:{invitationId}}}),"suspended");
 assert.equal(state({person:{...person,authUid:"other"},invitation:{...invitation,status:"accepted",acceptedByUid:"u"},membership}),"attention");
 assert.equal(state({person:{...person,status:"archived"}}),"attention");
});

test("staff email state fails closed on malformed delivery and blocks duplicate attempts",async()=>{
 const {mailDeliveryState,mailRetryAllowed,createInvitationMailTransport}=require("../functions/staff-invitation-mail.js");
 const row={revision:4,mailDelivery:{revision:4,attempt:1,state:"accepted",startedAt:1000}};
 assert.equal(mailDeliveryState(row),"accepted");assert.equal(mailRetryAllowed(row,1001),false);assert.equal(mailRetryAllowed(row,301001),true);
 for(const state of ["sending","uncertain","cancelled"])assert.equal(mailRetryAllowed({...row,mailDelivery:{...row.mailDelivery,state}},400000),false);
 assert.equal(mailRetryAllowed({...row,mailDelivery:{...row.mailDelivery,attempt:3}},400000),false);
 assert.equal(mailDeliveryState({...row,mailDelivery:{...row.mailDelivery,state:"broken"}}),"uncertain");
 assert.equal(mailDeliveryState({...row,mailDelivery:{...row.mailDelivery,attempt:0}}),"uncertain");
 assert.equal(mailDeliveryState({...row,revision:5}),"not_sent");
 let externalCalls=0;
 const off=createInvitationMailTransport({env:{},fetcher:()=>{externalCalls++;throw Error("unexpected external call");},credential:()=>{externalCalls++;throw Error("unexpected credential call");}});
 assert.equal(off.enabled(),false);assert.equal(await off.prepare(),null);assert.equal(externalCalls,0);
});

test("invitation return stays in its exact school and never accepts an external or demo route",async()=>{
 const {invitationEntryDestination,acceptedInvitationDestination}=await import("../js/core/session-destination-v4-pilot.mjs");
 const base="https://example.test/Adminerva/login.html",key="a".repeat(48);
 const link="join-school.html?schoolId=school-one&invitationId="+key;
 assert.deepEqual(invitationEntryDestination(link,base),{destination:link,schoolId:"school-one",invitationId:key});
 assert.equal(invitationEntryDestination("join-school.html?schoolId=school-one",base).invitationId,null);
 for(const invalid of ["https://other.test/Adminerva/"+link,"../"+link,"//other.test/"+link,link+"&schoolId=school-two",link+"&mode=demo-check",link+"#other","join-school.html?schoolId=school-one&invitationId=bad","join-school.html?mode=roster&schoolId=school-one"])assert.equal(invitationEntryDestination(invalid,base),null);
 assert.equal(acceptedInvitationDestination({schoolId:"school-one",status:"active",role:"teacher"},"school-one"),"teacher-home.html?schoolId=school-one");
 assert.equal(acceptedInvitationDestination({schoolId:"school-one",status:"active",role:"registrar"},"school-one"),"school-enrollment.html?schoolId=school-one");
 assert.equal(acceptedInvitationDestination({schoolId:"school-two",status:"active",role:"teacher"},"school-one"),"");
 assert.equal(acceptedInvitationDestination({schoolId:"school-one",status:"suspended",role:"teacher"},"school-one"),"");
 assert.equal(acceptedInvitationDestination({schoolId:"school-one",status:"active",role:"school_admin"},"school-one"),"");
 assert.equal(acceptedInvitationDestination({schoolId:"school-one",status:"active",role:"__proto__"},"school-one"),"");
 assert.equal(invitationEntryDestination(link+"&%73choolId=school-two"),null);
 assert.equal(invitationEntryDestination(link+"&email=other@example.test"),null);
});
test("invitation sign-in reaches the public acceptance page before unrelated directory writes",()=>{
 const read=path=>readFileSync(new URL("../"+path,import.meta.url),"utf8");
 const login=read("js/core/login.js"),page=read("login.html"),join=read("js/core/school-invitation.mjs");
 const resume=login.slice(login.indexOf("async function continueWorkspace"),login.indexOf("// UI STATE MANAGERS"));
 const fresh=login.slice(login.indexOf("const handleOAuthLogin"),login.indexOf("// EVENT LISTENERS"));
 assert.ok(resume.indexOf("openInvitationEntry(user)")<resume.indexOf("resolveAccountAccess(user)"));
 assert.ok(fresh.indexOf("openInvitationEntry(result.user)")<fresh.indexOf("resolveAccountAccess(result.user)"));
 assert.match(fresh,/passwordLogin\?\.create&&!invitationEntry\?\.invitationId/);
 assert.match(fresh,/passwordLogin.create\?await createInvitedPasswordAccount/);
 const signup=read("js/core/invitation-password-account.mjs");
 assert.match(signup,/!exact\?\.invitationId\|\|exact.invitationId!==entry.invitationId\|\|exact.schoolId!==entry.schoolId\|\|auth.currentUser/);
 assert.match(signup,/return createUserWithEmailAndPassword\(auth,email.trim\(\),password\)/);
 assert.doesNotMatch(login,/createUserWithEmailAndPassword\(/);
 assert.match(page,/id="invitationCreateAccountBtn"[^>]*hidden disabled/);
 assert.match(join,/acceptedInvitationDestination\(data,schoolId\)/);
 assert.match(join,/auth\.currentUser\?\.uid!==actor\|\|!auth\.currentUser\?\.emailVerified/);
});
