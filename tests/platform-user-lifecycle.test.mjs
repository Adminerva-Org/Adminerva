import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);

const backend=readFileSync(new URL("../functions/platform-users.js",import.meta.url),"utf8");
const client=readFileSync(new URL("../js/core/platform-users.mjs",import.meta.url),"utf8");
const page=readFileSync(new URL("../system-users.html",import.meta.url),"utf8");
const peopleBackend=readFileSync(new URL("../functions/people-directory.js",import.meta.url),"utf8");
const peopleClient=readFileSync(new URL("../js/school-admin/people-access.mjs",import.meta.url),"utf8");
const peoplePage=readFileSync(new URL("../people-access.html",import.meta.url),"utf8");

test("System Admin loads the complete Firebase Auth directory rather than one 25-user page",()=>{
  assert.match(backend,/if\(action==="list_all"\)/);
  assert.match(backend,/auth\.listUsers\(1000,pageToken\)/);
  assert.match(backend,/if\(users\.length>10000\)/);
  assert.match(client,/api\(\{action:"list_all"\}\)/);
  assert.match(client,/items\.length\+" total"/);
  assert.doesNotMatch(client,/pageSize:25/);
  assert.doesNotMatch(page,/25 Firebase Auth accounts per page/);
  assert.doesNotMatch(page,/id="pu-prev"/);
  assert.doesNotMatch(page,/id="pu-next"/);
});

test("global account lifecycle is audited and preserves school-owned history",()=>{
  for(const action of ["create","update_profile","disable","restore","reset_password"])
    assert.match(backend,new RegExp('action==="'+action+'"'));
  assert.match(backend,/db\.collection\("platform_audit"\)\.add/);
  assert.match(backend,/auth\.createUser\(/);
  assert.match(backend,/auth\.updateUser\(uid,\{displayName\}\)/);
  assert.match(backend,/auth\.updateUser\(uid,\{disabled:disabling\}\)/);
  assert.match(backend,/auth\.generatePasswordResetLink\(/);
  assert.doesNotMatch(backend,/auth\.deleteUser\(/);
  assert.match(page,/School person, enrollment, academic history and evidence remain in their school-scoped canonical workflows/);
});

test("dangerous platform-account lifecycle cases fail closed",()=>{
  assert.match(backend,/uid===authority\.uid&&disabling/);
  assert.match(backend,/Active Platform Administrator accounts must be retired from platform governance before they can be disabled/);
  assert.match(backend,/Restore this account before generating a password reset link/);
  assert.match(backend,/reason\(input\.reason\)/);
  assert.match(backend,/requiredText\(value,label,12,500\)/);
});

test("System Admin UI exposes account create, recovery, restore and profile correction without claiming school-person CRUD",()=>{
  assert.match(page,/id="pu-create"/);
  assert.match(page,/id="pu-save-profile"/);
  assert.match(page,/id="pu-reset-password"/);
  assert.match(page,/id="pu-platform-authority"/);
  assert.match(page,/id="pu-lifecycle"/);
  assert.match(page,/Student account replacement\/reconciliation stays in the canonical school People &amp; Access recovery workflow/);
  assert.match(client,/runDetailAction\("reset_password"/);
  assert.match(client,/currentAccount\.disabled\?"restore":"disable"/);
  assert.match(client,/action:"create",displayName,email,reason/);
});


test("Platform Administrator authority has an audited archive and restore lifecycle",()=>{
  for(const action of ["grant_platform_admin","archive_platform_admin","restore_platform_admin"])
    assert.match(backend,new RegExp(action));
  assert.match(backend,/You cannot retire your own Platform Administrator authority/);
  assert.match(backend,/Designate another active Platform Administrator before retiring this authority/);
  assert.match(backend,/platform_admin_granted/);
  assert.match(backend,/platform_admin_archived/);
  assert.match(backend,/platform_admin_restored/);
  assert.match(client,/platformAdminStatus==="active"\?"archive_platform_admin"/);
  assert.match(page,/Retired Platform admins/);
});


test("explicit test students use platform designation plus school-scoped Assist for access",()=>{
  for(const action of ["mark_test_student","retire_test_student","list_test_school_targets"])
    assert.match(backend,new RegExp(action));
  assert.match(backend,/platform_test_accounts\/"\+uid/);
  assert.doesNotMatch(backend,/grant_test_student_school_access/);
  assert.doesNotMatch(backend,/schools\/"\+targetSchoolId\+"\/memberships/);

  assert.match(peopleBackend,/if\(input\.action==="activate_test_student_access"\)/);
  assert.match(peopleBackend,/Test-student cross-school access requires explicit System Admin Assist/);
  assert.match(peopleBackend,/platform_test_accounts\/"\+targetUid/);
  assert.match(peopleBackend,/roles:\["student"\]/);
  assert.match(peopleBackend,/testStudentAccess:true/);
  assert.match(peopleBackend,/source:"platform_test_student"/);
  assert.match(peopleBackend,/system_admin_assist_test_mobility/);
  assert.match(peopleBackend,/directory_audit/);
  assert.doesNotMatch(peopleBackend,/student_grades.*activate_test_student_access/);
  assert.doesNotMatch(peopleBackend,/assessment_submissions.*activate_test_student_access/);
  assert.doesNotMatch(peopleBackend,/studio_submissions.*activate_test_student_access/);
});

test("System Admin test mobility UI routes placement into the canonical school workflow",()=>{
  for(const id of ["pu-test-toggle","pu-test-school","pu-test-grant","pu-test-status"])
    assert.match(page,new RegExp('id="'+id+'"'));
  assert.match(page,/This does not move or delete the source school/);
  assert.match(page,/ordinary school access remains school-admin owned/);
  assert.match(client,/schoolAccessApi/);
  assert.match(client,/action:"activate_test_student_access"/);
  assert.match(client,/action:"suspend_access"/);
  assert.match(client,/expectedRevision:membership\.revision/);
  assert.match(client,/platformMode:"assist"/);
  assert.match(client,/Suspend test access/);
  assert.match(client,/enrollmentMode==="canonical"\?"school-enrollment\.html":"people-access\.html"/);
  assert.match(client,/Adminerva_platform_school_mode","assist"/);
  assert.match(client,/Manage placement/);
});

test("test-student actions validate audit reason in their own section",()=>{
  assert.match(page,/id="pu-test-reason"/);
  assert.match(page,/Reason for test-student designation or school access/);
  assert.match(page,/at least 12 characters/);
  assert.match(client,/function testStudentReason\(\)/);
  assert.match(client,/el\("pu-test-status"\)\.textContent="Enter a reason of at least 12 characters in Test student mobility/);
  assert.match(client,/const reason=testStudentReason\(\);if\(!reason\)return;\s*if\(!confirm\("Suspend this test student/);
  assert.match(client,/const reason=testStudentReason\(\);if\(!reason\)return;\s*if\(String\(currentTestAccount\?\.status\|\|""\)\.startsWith\("demo_"\)\)\{[\s\S]*?action:"retire_demo_reservation"[\s\S]*?confirmKeepRestricted:true,reason[\s\S]*?return;\s*\}\s*const action=currentTestAccount\.active/);
  assert.match(client,/const target=selectedTestSchool\(\);[\s\S]{0,230}const reason=testStudentReason\(\);if\(!reason\)return;/);
  assert.match(client,/el\("pu-test-reason"\)\.value="";/);
  assert.match(backend,/const uid=checkedUid\(input\.uid\),auditReason=reason\(input\.reason\)/);
  assert.match(backend,/tx\.create\(db\.collection\("platform_audit"\)\.doc\(\),\{/);
});

test("compatibility People and Access mutations preserve explicit System Admin Assist authority",()=>{
  assert.match(peopleClient,/function assistMode\(\)/);
  assert.match(peopleClient,/Adminerva_platform_school_mode/);
  assert.ok((peopleClient.match(/platformMode:"assist"/g)||[]).length>=3);
  assert.match(peoplePage,/people-access\.mjs\?v=[A-Za-z0-9._-]+/);
  assert.doesNotMatch(peoplePage,/people-access\.mjs\?v=e44dd05d2bec/);
});

test("prior consent import is previewed, attested, bounded and preserves saved preferences",async()=>{
 const {importExistingActivityConsent}=require("../functions/existing-activity-consent.js");
 const docs=new Map([
  ["platform_schools/mcs-manila",{compatibilityMode:"legacy_allowed"}],
  ["students/student_a",{email:"a@example.test",status:"active"}],
  ["students/student_b",{email:"b@example.test",status:"active"}],
  ["activity_preferences/user_b",{ownerUid:"user_b",studentId:"student_b",enabled:false}],
  ["students/student_c",{email:"c@example.test",status:"active"}],
  ["activity_preferences/user_c",{ownerUid:"user_c",studentId:"student_c",enabled:true}],
  ["platform_account_diagnostics/user_b",{browserCollectionEnabled:false}],
  ["platform_account_diagnostics/user_c",{browserCollectionEnabled:true}],
  ["platform_test_accounts/user_a",{kind:"student",status:"active"}],
  ["platform_test_accounts/user_b",{kind:"student",status:"active",researchOptOut:true}]
 ]);
 let audit=0;
 const snapshot=path=>({id:path.split("/").at(-1),exists:docs.has(path),data:()=>docs.get(path)});
 const ref=path=>({path,get:async()=>snapshot(path)});
 const db={doc:ref,collection:path=>({
  doc:()=>ref(path+"/audit_"+(++audit)),
  add:async value=>{docs.set(path+"/audit_"+(++audit),value);},
  where:(key,op,value)=>({limit:()=>({get:async()=>({docs:[...docs.keys()].filter(p=>p.startsWith(path+"/")&&docs.get(p)?.[key]===value).map(snapshot)})})})
 }),runTransaction:async callback=>callback({get:async r=>snapshot(r.path),create:(r,value)=>{assert.equal(docs.has(r.path),false);docs.set(r.path,value);}})};
 const auth={getUser:async uid=>({uid,email:uid.slice(-1)+"@example.test",emailVerified:uid!=="user_d",disabled:false})};
 const run=(action,extra={},authority={uid:"admin",platformAdmin:true})=>importExistingActivityConsent({db,auth,FieldValue:{serverTimestamp:()=>123},authority,input:{action,uids:["user_a","user_b","user_c","user_d","user_e"],...extra}});
 const preview=await run("preview_activity_consent");
 assert.deepEqual(preview.rows.map(x=>x.status),["eligible","existing_choice_preserved","already_enabled","account_ineligible","no_active_legacy_student"]);
 assert.equal(docs.has("activity_preferences/user_a"),false);
 assert.equal(preview.rows[0].browserPreference,"default_on");assert.equal(preview.rows[0].researchPreference,"on_if_school_eligible");
 assert.equal(preview.rows[1].browserPreference,"off");assert.equal(preview.rows[1].researchPreference,"off");
 assert.equal(preview.rows[2].browserPreference,"on");assert.equal(preview.rows[2].researchPreference,"not_designated");
 assert.equal(preview.rows[3].browserPreference,undefined);
 assert.equal([...docs.values()].filter(v=>v.action==="existing_student_collection_preferences_previewed").length,1);
 await assert.rejects(run("initialize_activity_consent"),/Confirm previously obtained consent/);
 await assert.rejects(run("initialize_activity_consent",{consentConfirmed:true},{uid:"teacher",platformAdmin:false}),/System Administrator/);
 const result=await run("initialize_activity_consent",{consentConfirmed:true});
 assert.equal(result.rows[0].status,"initialized");
 assert.deepEqual(docs.get("activity_preferences/user_a"),{ownerUid:"user_a",studentId:"student_a",enabled:true,promptDismissed:true,updatedAt:123});
 assert.equal(docs.get("activity_preferences/user_b").enabled,false);
 assert.equal([...docs.values()].filter(v=>v.action==="existing_student_activity_consent_initialized").length,1);
 docs.get("activity_preferences/user_a").enabled=false;
 assert.equal((await run("initialize_activity_consent",{consentConfirmed:true})).rows[0].status,"existing_choice_preserved");
 assert.equal(docs.get("activity_preferences/user_a").enabled,false);
 docs.set("platform_schools/mcs-manila",{compatibilityMode:"v4_only"});
 const v4=(await run("preview_activity_consent",{uids:["user_a"]})).rows[0];
 assert.equal(v4.status,"v4_only_legacy_unavailable");assert.equal(v4.browserPreference,"default_on");
 assert.equal(docs.get("platform_account_diagnostics/user_b").browserCollectionEnabled,false);
 assert.match(page,/id="pu-consent-preview"/);
 assert.match(page,/id="pu-consent-confirm"/);
 assert.match(client,/consentConfirmed:true/);
});

test("account pagination is presentation-only after full directory authorization",()=>{
 assert.match(client,/const displayPageSize=30/);
 assert.match(client,/const filters=\{query:el\("pu-search"\)/);
 assert.match(client,/for\(const item of items\)/);
 assert.match(client,/if\(visible\(item,filters\)\)rows.push\(item\)/);
 assert.match(client,/rows\.slice\(start,end\)/);
 assert.match(client,/directoryLoaded\?String\(value\):"—"/);
 assert.match(client,/if\(!directoryLoaded\|\|!rows\.length\)/);
 assert.match(client,/displayPage=0;render\(\)/);
 for(const id of ["pu-stat-total","pu-stat-enabled","pu-stat-disabled","pu-stat-unverified","pu-stat-admins","pu-page-back","pu-page-forward"])
  assert.match(page,new RegExp('id="'+id+'"'));
});

test("demo mailbox discovery matches only the exact Gmail address and its nonempty plus aliases",async()=>{
 const {demoMailbox,matchesDemoMailbox}=await import("../js/core/demo-account-discovery.mjs");
 const base="demo.mailbox@gmail.com";
 assert.equal(demoMailbox(" DEMO.MAILBOX@GMAIL.COM "),base);
 for(const value of [base,"demo.mailbox+sa@gmail.com","DEMO.MAILBOX+T01@GMAIL.COM","demo.mailbox+student-12@gmail.com"])assert.equal(matchesDemoMailbox(value,base),true,value);
 for(const value of ["demo.mailbox+@gmail.com","demo.mailbox2@gmail.com","other+demo.mailbox@gmail.com","demo.mailbox+sa@example.test","demo.mailbox+sa@gmail.com.evil","demo.mailbox+x@evil@gmail.com",null])assert.equal(matchesDemoMailbox(value,base),false,String(value));
 for(const value of ["demo.mailbox+sa@gmail.com","demo.mailbox@example.test","",null])assert.equal(demoMailbox(value),"");
 assert.equal(matchesDemoMailbox(base,""),false);
 assert.match(client,/if\(selectedDemoMailbox&&!matchesDemoMailbox\(item\.email,selectedDemoMailbox\)\)return false/);
 assert.match(client,/if\(!admitted\(\)\|\|busy\)return;\s*const mailbox=demoMailbox/);
 assert.match(client,/directoryLoaded=false;directoryError=false;creationNeedsRefresh=false;selectedDemoMailbox=""/);
 for(const id of ["pu-demo-mailbox","pu-demo-show","pu-demo-clear","pu-demo-status"])assert.match(page,new RegExp('id="'+id+'"'));
 assert.match(page,/Matching a mailbox is discovery only/);
});


test("demo vault encrypts with fresh authenticated envelopes bound to exact account and owner",()=>{
 const {encryptDemoPassword,decryptDemoPassword,requireRecentAuth}=require("../functions/demo-credential-vault.js");
 const {randomBytes}=require("node:crypto");
 const material={id:"test-v1",key:randomBytes(32)},binding={ownerUid:"owner",targetUid:"teacher",schoolId:"demo-test",personId:"p1",role:"teacher",emailHash:"synthetic",reservationRevision:1};
 const synthetic="Synthetic! Example 🔑",first=encryptDemoPassword(synthetic,binding,material),second=encryptDemoPassword(synthetic,binding,material);
 assert.notEqual(first.iv,second.iv);
 assert.notEqual(first.ciphertext,second.ciphertext);
 assert.equal(decryptDemoPassword(first,binding,material),synthetic);
 assert.equal(JSON.stringify(first).includes(synthetic),false);
 for(const changed of [{ownerUid:"other"},{targetUid:"other"},{schoolId:"other"},{reservationRevision:2},{emailHash:"other"}])
  assert.throws(()=>decryptDemoPassword(first,{...binding,...changed},material),/cannot be opened/);
 assert.throws(()=>decryptDemoPassword({...first,tag:Buffer.alloc(16).toString("base64")},binding,material),/cannot be opened/);
 assert.throws(()=>decryptDemoPassword(first,binding,{...material,key:randomBytes(32)}),/cannot be opened/);
 assert.throws(()=>encryptDemoPassword(synthetic,binding,null),/key is unavailable/);
 assert.throws(()=>encryptDemoPassword("",binding,material),/nonempty/);
 assert.throws(()=>encryptDemoPassword("x".repeat(1025),binding,material),/supported length/);
 const now=1700000000000,auth_time=now/1000;
 assert.equal(requireRecentAuth({auth:{token:{auth_time}}},now),auth_time);
 for(const value of [undefined,auth_time-301,auth_time+1])
  assert.throws(()=>requireRecentAuth({auth:{token:{auth_time:value}}},now),/Sign in again/);
});

test("demo vault requires explicit recent owner authority, staged binding and audited revision-safe operations",async()=>{
 const {createDemoCredentialVault}=require("../functions/demo-credential-vault.js");
 const {rosterEmailHash}=require("../functions/school-roster-identity.js");
 const {randomBytes}=require("node:crypto");
 const owner="vault-owner",target="vault-teacher",other="vault-other-owner",schoolId="demo-vault",personId="person1",invitationId="a".repeat(48),email="synthetic+teacher@example.test";
 let now=1700000000000;const root="schools/"+schoolId+"/",hash=rosterEmailHash(email);
 const preparation={status:"staged",personId,invitationId},member={schoolId,status:"suspended",roles:["teacher"],personId,demoPreparation:preparation,revision:1};
 const designation={kind:"demo",status:"reserved",uid:target,schoolId,personId,role:"teacher",staged:true,emailHash:hash,invitationId,revision:1};
 const grant={role:"platform_admin",status:"active"};
 const docs=new Map([
  ["platform_admins/"+owner,grant],["platform_admins/"+other,grant],
  ["platform_schools/"+schoolId,{tenantPurpose:"demo",state:"draft",productionAuthorized:false,compatibilityMode:"v4_only",provisioningMode:"standard"}],
  ["platform_test_accounts/"+target,designation],
  [root+"memberships/"+target,member],["platform_users/"+target+"/memberships/"+schoolId,member],
  [root+"people/"+personId,{schoolId,kind:"staff",status:"active",authUid:target,revision:1}],
  [root+"invitations/"+invitationId,{schoolId,personId,requestedRole:"teacher",status:"demo_staged",stagedUid:target,email,
    demoAdmissionReview:{status:"staged",uid:target,personId,role:"teacher"}}]
 ]);
 const ref=path=>({path,get:async()=>snapshot(path)}),snapshot=path=>({id:path.split("/").at(-1),exists:docs.has(path),data:()=>docs.get(path)});
 let auditId=0,failAudit=false,key={id:"test-key",key:randomBytes(32)};
 const query=(path,filters=[])=>({doc:()=>ref(path+"/event"+(++auditId)),where:(k,op,v)=>query(path,[...filters,[k,v]]),limit:n=>({path,filters,n,query:true})});
 const read=r=>{
  if(!r.query)return snapshot(r.path);
  const prefix=r.path+"/",found=[...docs].filter(([p,d])=>p.startsWith(prefix)&&!p.slice(prefix.length).includes("/")&&r.filters.every(([k,v])=>d[k]===v)).slice(0,r.n).map(([p])=>snapshot(p));
  return {docs:found,size:found.length};
 };
 const db={doc:ref,collection:query,runTransaction:async cb=>{
  const writes=[],out=await cb({get:async r=>read(r),set:(r,value)=>writes.push([r.path,value]),delete:r=>writes.push([r.path,undefined]),
   create:(r,value)=>{if(failAudit)throw Error("Synthetic audit unavailable");writes.push([r.path,value]);}});
  for(const [path,value] of writes){if(value===undefined)docs.delete(path);else docs.set(path,value);}
  return out;
 }};
 const users=new Map([[owner,{uid:owner,email:"owner@example.test",emailVerified:true}],[other,{uid:other,email:"other@example.test",emailVerified:true}],[target,{uid:target,email,emailVerified:true}]]);
 let authUpdates=[],authFailure=false,holdAuth=null;
 users.get(target).providerData=[{providerId:"password"}];
 const auth={getUser:async uid=>users.get(uid),updateUser:async (uid,fields)=>{authUpdates.push({uid,fields});if(holdAuth)await holdAuth;if(authFailure)throw Error("Synthetic Auth failure");return users.get(uid);}},service=createDemoCredentialVault({db,auth,FieldValue:{serverTimestamp:()=>now},resolveKey:async()=>key,clock:()=>now});
 const request=(action,extra={},actor=owner,auth_time=now/1000)=>({auth:{uid:actor,token:{email_verified:true,email:users.get(actor)?.email,auth_time}},data:{targetUid:target,schoolId,action,...extra}});
 const run=(action,extra={},actor=owner)=>service(request(action,extra,actor));
 const synthetic="Synthetic only! 123";
 const vaultPath="system_private/demo_credentials/owners/"+owner+"/accounts/"+target;
 assert.equal((await run("status")).saved,false);
 await assert.rejects(service(request("status",{},owner,now/1000-301)),/Sign in again/);
 await assert.rejects(run("status",{},target),/Explicit System Administrator/);
 await assert.rejects(run("save",{password:synthetic,expectedRevision:0}),/Explicitly confirm/);
 key=null;
 await assert.rejects(run("save",{password:synthetic,confirm:true,expectedRevision:0}),/key is unavailable/);
 key={id:"test-key",key:randomBytes(32)};
 const saved=await run("save",{password:synthetic,confirm:true,expectedRevision:0});
 assert.equal(saved.revision,1);assert.equal(saved.password,undefined);assert.equal(saved.passwordVerified,false);
 assert.equal(JSON.stringify(docs.get(vaultPath)).includes(synthetic),false);
 assert.equal((await run("status")).password,undefined);
 assert.equal((await run("status",{},other)).saved,false);
 await assert.rejects(run("save",{password:synthetic,confirm:true,expectedRevision:0}),/changed/);
 failAudit=true;
 await assert.rejects(run("reveal",{confirm:true,expectedRevision:1}),/Synthetic audit unavailable/);
 failAudit=false;
 assert.equal((await run("reveal",{confirm:true,expectedRevision:1})).password,synthetic);
 assert.equal([...docs.values()].filter(x=>x.action==="demo_credential_reveal").length,1);
 assert.equal(JSON.stringify([...docs.values()]).includes(synthetic),false);
 docs.set("platform_test_accounts/"+target,{...designation,status:"retired"});
 await assert.rejects(run("reveal",{confirm:true,expectedRevision:1}),/requires review/);
 assert.equal((await run("status")).saved,true);
 const removed=await run("forget",{confirm:true,expectedRevision:1});
 assert.equal(removed.revision,2);assert.equal(removed.saved,false);
 assert.equal(docs.get(vaultPath).envelope,undefined);
 docs.set("platform_test_accounts/"+target,designation);
 await assert.rejects(run("save",{password:synthetic,confirm:true,expectedRevision:0}),/changed/);
 docs.delete("platform_test_accounts/"+target);
 await assert.rejects(run("save",{password:synthetic,confirm:true,expectedRevision:2}),/requires review/);
 docs.set("platform_test_accounts/"+target,designation);
 docs.set("platform_admins/"+owner,{...grant,status:"archived"});
 await assert.rejects(run("status"),/Explicit System Administrator/);
 const set={password:"New synthetic passphrase!",confirm:true,expectedRevision:2};
 await assert.rejects(run("set_password",set),/Explicit System Administrator/);
 docs.set("platform_admins/"+owner,grant);
 await assert.rejects(run("set_password",{...set,password:"short"}),/at least 12/);
 docs.set("staff_access/"+email,{active:true});
 await assert.rejects(run("set_password",set),/not exclusive/);
 docs.delete("staff_access/"+email);
 failAudit=true;await assert.rejects(run("set_password",set),/Synthetic audit unavailable/);failAudit=false;
 assert.equal(authUpdates.length,0);
 await run("save",{password:synthetic,confirm:true,expectedRevision:0},other);
 let release;holdAuth=new Promise(resolve=>{release=resolve;});
 const resetting=run("set_password",set);
 for(let i=0;i<100&&authUpdates.length===0;i++)await new Promise(resolve=>setImmediate(resolve));
 assert.equal(authUpdates.length,1,"Auth mutation reached after durable intent");
 assert.equal((await run("status")).resetPending,true);
 await assert.rejects(run("reveal",{confirm:true,expectedRevision:1},other),/unconfirmed/);
 await assert.rejects(run("set_password",{...set,expectedRevision:1},other),/unconfirmed/);
 release();const reset=await resetting;holdAuth=null;
 assert.equal(reset.passwordSet,true);assert.equal(reset.revision,3);assert.equal(reset.password,undefined);
 assert.deepEqual(authUpdates,[{uid:target,fields:{password:set.password}}]);
 assert.equal((await run("reveal",{confirm:true,expectedRevision:3})).password,set.password);
 assert.equal((await run("status",{},other)).currentCopy,false);
 await assert.rejects(run("reveal",{confirm:true,expectedRevision:1},other),/stale/);
 assert.equal(JSON.stringify([...docs.values()]).includes(set.password),false);
 authFailure=true;
 await assert.rejects(run("set_password",{...set,expectedRevision:3}),/outcome is unconfirmed/);
 assert.equal((await run("status")).resetPending,true);
 await assert.rejects(run("reveal",{confirm:true,expectedRevision:4}),/unconfirmed/);
 await assert.rejects(run("set_password",{...set,expectedRevision:4}),/unconfirmed/);
 assert.equal(authUpdates.length,2);
 const pendingGeneration=docs.get("system_private/demo_credentials/reset_targets/"+target).generation;
 const pendingEnvelope=docs.get(vaultPath).envelope;
 assert.equal((await run("check")).canResume,false);
 await assert.rejects(run("resume_password",{confirm:true,expectedRevision:4}),/cooldown/);
 now+=300000;
 assert.equal((await run("check")).canResume,true);
 assert.equal((await run("check",{},other)).canResume,false);
 await assert.rejects(run("resume_password",{confirm:true,expectedRevision:1},other),/initiating administrator/);
 authFailure=false;
 const resumed=await run("resume_password",{confirm:true,expectedRevision:4,password:"Must never replace candidate!"});
 assert.equal(resumed.passwordSet,true);assert.equal(resumed.revision,5);
 assert.equal(authUpdates.length,3);assert.equal(authUpdates[2].fields.password,set.password);
 assert.equal(docs.get(vaultPath).passwordGeneration,pendingGeneration);
 assert.deepEqual(docs.get(vaultPath).envelope,pendingEnvelope);
 assert.equal((await run("reveal",{confirm:true,expectedRevision:5})).password,set.password);
 await assert.rejects(run("resume_password",{confirm:true,expectedRevision:5}),/cooldown/);
});


test("exclusive demo school admin binding rejects other memberships, legacy records and ambiguous roles",async()=>{
 const {readDemoAdminBinding,parseDemoVaultKey}=require("../functions/demo-credential-vault.js");
 const {randomBytes}=require("node:crypto");
 const uid="synthetic-admin",schoolId="demo-vault",email="synthetic+admin@gmail.com",foreign="other-school";
 const school={tenantPurpose:"demo",state:"draft",productionAuthorized:false,compatibilityMode:"v4_only",provisioningMode:"standard"};
 const row={schoolId,status:"active",roles:["school_admin"],revision:3};
 const docs=new Map([["platform_schools/"+schoolId,school],["platform_schools/"+foreign,{state:"active"}],
   ["schools/"+schoolId+"/memberships/"+uid,row],["platform_users/"+uid+"/memberships/"+schoolId,row]]);
 const snap=path=>({id:path.split("/").at(-1),exists:docs.has(path),data:()=>docs.get(path)});
 const db={doc:path=>({path}),collection:path=>{
  const query=(filters=[])=>({where:(key,op,value)=>query([...filters,[key,value]]),limit:n=>({path,filters,n,query:true})});
  return query();
 }};
 const read=async ref=>{
  if(!ref.query)return snap(ref.path);
  const prefix=ref.path+"/",found=[...docs].filter(([p,d])=>p.startsWith(prefix)&&!p.slice(prefix.length).includes("/")&&ref.filters.every(([k,v])=>d[k]===v)).slice(0,ref.n).map(([p])=>snap(p));
  return {docs:found,size:found.length};
 };
 const run=(extra={})=>readDemoAdminBinding({db,read,schoolId,school,uid,email,...extra});
 assert.deepEqual(await run(),{personId:null,role:"school_admin",reservationRevision:3});
 for(const extra of [{school:{...school,productionAuthorized:true}},{school:{...school,tenantPurpose:"standard"}},{email:"synthetic@gmail.com"},{customClaims:{admin:true}}])
  await assert.rejects(run(extra),/exclusive demo/);
 for(const [path,value] of [
  ["platform_users/"+uid+"/memberships/"+foreign,{schoolId:foreign,status:"suspended"}],
  ["schools/"+foreign+"/memberships/"+uid,{schoolId:foreign,status:"active"}],
  ["schools/"+foreign+"/people/other",{authUid:uid}],
  ["schools/"+foreign+"/invitations/other",{email}],
  ["platform_admins/"+uid,{status:"archived"}],
  ["staff_access/"+email,{status:"active"}],
  ["student_access/"+uid,{status:"active"}],
  ["account_requests/"+uid,{status:"approved"}],
  ["students/other",{email}],
  ["platform_test_accounts/"+uid,{kind:"student"}]
 ]){
  docs.set(path,value);await assert.rejects(run(),/exclusive demo/,path);docs.delete(path);
 }
 docs.set("schools/"+schoolId+"/memberships/"+uid,{...row,roles:["school_admin","teacher"]});
 await assert.rejects(run(),/exclusive demo/);
 docs.set("schools/"+schoolId+"/memberships/"+uid,row);
 docs.set("platform_users/"+uid+"/memberships/"+schoolId,{...row,revision:2});
 await assert.rejects(run(),/exclusive demo/);
 const material=randomBytes(32);assert.deepEqual(parseDemoVaultKey(material.toString("base64")).key,material);
 for(const invalid of ["",material.toString("base64")+"\n","not-a-key",randomBytes(31).toString("base64")])
  assert.throws(()=>parseDemoVaultKey(invalid),/key is unavailable/);
});

test("demo vault UI is transient and uses a dedicated non-diagnostic callable",()=>{
 const vault=readFileSync(new URL("../js/core/demo-credential-vault.mjs",import.meta.url),"utf8");
 const index=readFileSync(new URL("../functions/index.js",import.meta.url),"utf8");
 for(const id of ["pu-vault-password","pu-vault-revealed","pu-vault-check","pu-vault-save","pu-vault-reveal","pu-vault-forget","pu-vault-hide","pu-vault-copy"])
  assert.match(page,new RegExp('id="'+id+'"'));
 assert.match(vault,/setTimeout\(clearSecret,30000\)/);
 assert.match(vault,/field\.value="";output\.value=""/);
 assert.match(vault,/visibilitychange/);assert.match(vault,/pagehide/);
 assert.doesNotMatch(vault,/localStorage|sessionStorage|console\.|innerHTML/);
 assert.match(client,/vault\.reset\(\)/);assert.match(client,/vault\.invalidate\(\)/);
 assert.match(index,/defineSecret\("ADMINERVA_DEMO_VAULT_KEY"\)/);
 assert.match(index,/exports\.platformDemoCredentials=onCall\(\{\.\.\.callOptions,secrets:\[demoVaultKey\],maxInstances:1,concurrency:5\},async request=>/);
});


test("vault discards a backgrounded reveal and prevents duplicate requests until settlement",async()=>{
 const {createDemoVaultControls}=await import("../js/core/demo-credential-vault.mjs");
 const previousDocument=globalThis.document,previousWindow=globalThis.window,previousConfirm=globalThis.confirm;
 const controls=new Map(),events=new Map();
 const el=id=>{if(!controls.has(id))controls.set(id,{value:"",hidden:false,disabled:false,textContent:"",
   addEventListener(type,fn){this[type]=fn;}});return controls.get(id);};
 globalThis.document={hidden:false,addEventListener:(name,fn)=>events.set(name,fn)};
 globalThis.window={addEventListener:(name,fn)=>events.set(name,fn)};globalThis.confirm=()=>true;
 let release,requests=[],busy=false;
 const flush=()=>new Promise(resolve=>setImmediate(resolve));
 try{
  const vault=createDemoVaultControls({el,isCurrent:()=>true,isBusy:()=>busy,call:async data=>{
   requests.push(data.action);
   if(data.action==="reveal")return await new Promise(resolve=>{release=resolve;});
   return {data:{targetUid:"demo-id",schoolId:"demo-vault",revision:1,saved:true,eligible:true}};
  }});
  const configure=()=>vault.configure({target:{uid:"demo-id"},visible:true,testAccount:{status:"demo_reserved",demoStaged:true,demoSchoolId:"demo-vault"}});
  configure();el("pu-vault-check").click();await flush();
  assert.equal(el("pu-vault-reveal").disabled,false);
  busy=true;vault.render();assert.equal(el("pu-vault-reveal").disabled,true);busy=false;vault.render();
  el("pu-vault-reveal").click();await flush();
  globalThis.document.hidden=true;events.get("visibilitychange")();
  globalThis.document.hidden=false;configure();
  assert.equal(el("pu-vault-check").disabled,true);
  el("pu-vault-check").click();assert.deepEqual(requests,["status","check","reveal"]);
  release({data:{targetUid:"demo-id",schoolId:"demo-vault",revision:1,saved:true,password:"Synthetic only"}});await flush();
  assert.equal(el("pu-vault-revealed").value,"");assert.equal(el("pu-vault-revealed").hidden,true);
  assert.equal(el("pu-vault-check").disabled,false);
  el("pu-vault-check").click();await flush();
  assert.equal(el("pu-vault-reveal").disabled,false);
  vault.reset();assert.equal(el("pu-vault-revealed").value,"");
 }finally{
  if(previousDocument===undefined)delete globalThis.document;else globalThis.document=previousDocument;
  if(previousWindow===undefined)delete globalThis.window;else globalThis.window=previousWindow;
  if(previousConfirm===undefined)delete globalThis.confirm;else globalThis.confirm=previousConfirm;
 }
});


test("vault explains operator denial separately from target eligibility denial",async()=>{
 const {createDemoVaultControls}=await import("../js/core/demo-credential-vault.mjs");
 const previousDocument=globalThis.document,previousWindow=globalThis.window;
 const controls=new Map(),el=id=>{if(!controls.has(id))controls.set(id,{value:"",hidden:false,disabled:false,textContent:"",addEventListener(type,fn){this[type]=fn;}});return controls.get(id);};
 globalThis.document={hidden:false,addEventListener(){}};
 globalThis.window={addEventListener(){}};
 let deny="status";
 const calls=[];
 try{
  const vault=createDemoVaultControls({el,isCurrent:()=>true,isBusy:()=>false,call:async data=>{
   calls.push(data.action);
   if(data.action===deny)throw {code:"functions/permission-denied",message:"Internal evidence must not be displayed"};
   return {data:{targetUid:"demo-id",revision:0,saved:false}};
  }});
  const configure=operatorGrant=>vault.configure({target:{uid:"demo-id"},visible:true,operatorGrant,memberships:[{schoolId:"demo-vault",schoolState:"draft",productionAuthorized:false,status:"active",roles:["school_admin"]}]});
  configure("none");
  assert.match(el("pu-vault-status").textContent,/Your platform access is recognized/);
  el("pu-vault-check").click();await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(calls,["status"]);
  assert.match(el("pu-vault-status").textContent,/Your platform access is recognized, but the vault requires an explicit active Platform Administrator grant/);
  configure("active");
  assert.match(el("pu-vault-status").textContent,/Your directory record shows an explicit active Platform Administrator grant/);
  el("pu-vault-check").click();await new Promise(resolve=>setImmediate(resolve));
  assert.match(el("pu-vault-status").textContent,/but the vault denied this session/);
  assert.equal(el("pu-vault-save").disabled,true);
  deny="check";el("pu-vault-check").click();await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(calls,["status","status","status","check"]);
  assert.match(el("pu-vault-status").textContent,/This login could not be verified as exclusive/);
  assert.doesNotMatch(el("pu-vault-status").textContent,/Internal evidence/);
  assert.equal(el("pu-vault-save").disabled,true);
  vault.reset();
 }finally{
  if(previousDocument===undefined)delete globalThis.document;else globalThis.document=previousDocument;
  if(previousWindow===undefined)delete globalThis.window;else globalThis.window=previousWindow;
 }
});


test("vault sets new demo password directly and never sends a manual save request",async()=>{
 const {createDemoVaultControls}=await import("../js/core/demo-credential-vault.mjs");
 const oldDocument=globalThis.document,oldWindow=globalThis.window,oldConfirm=globalThis.confirm;
 const controls=new Map(),el=id=>{if(!controls.has(id))controls.set(id,{value:"",hidden:false,disabled:false,textContent:"",addEventListener(type,fn){this[type]=fn;}});return controls.get(id);};
 globalThis.document={hidden:false,addEventListener(){}};globalThis.window={addEventListener(){}};globalThis.confirm=()=>true;
 const calls=[],targetUid="demo-id",schoolId="demo-vault",password="New synthetic passphrase!";
 try{
  const vault=createDemoVaultControls({el,isCurrent:()=>true,isBusy:()=>false,call:async data=>{
   calls.push(data);
   return {data:{targetUid,schoolId,revision:data.action==="set_password"?1:0,saved:data.action==="set_password",eligible:true,canSet:true,currentCopy:data.action==="set_password",resetPending:false,passwordSet:data.action==="set_password"}};
  }});
  vault.configure({target:{uid:targetUid},visible:true,operatorGrant:"active",memberships:[{schoolId,schoolState:"draft",productionAuthorized:false,status:"active",roles:["school_admin"]}]});
  el("pu-vault-check").click();await new Promise(resolve=>setImmediate(resolve));
  assert.equal(el("pu-vault-save").textContent,"Set & save password");
  assert.equal(el("pu-vault-save").disabled,false);
  el("pu-vault-password").value=password;el("pu-vault-save").click();await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(calls.map(c=>c.action),["status","check","set_password"]);
  assert.deepEqual(calls[2],{action:"set_password",targetUid,schoolId,role:"school_admin",password,confirm:true,expectedRevision:0});
  assert.equal(el("pu-vault-password").value,"");
  assert.equal(el("pu-vault-save").textContent,"Change password");
  assert.equal(el("pu-vault-reveal").disabled,false);
  assert.match(el("pu-vault-status").textContent,/New login password set/);
  vault.configure({target:{uid:targetUid},visible:true,legacy:true,operatorGrant:"active",memberships:[{schoolId,schoolState:"draft",productionAuthorized:false,status:"active",roles:["school_admin"]}]});
  el("pu-vault-check").click();await new Promise(resolve=>setImmediate(resolve));
  assert.equal(el("pu-vault-save").hidden,true);
  assert.equal(el("pu-vault-save").disabled,true);
  assert.equal(el("pu-vault-password").disabled,true);
  assert.match(el("pu-vault-status").textContent,/Use Password recovery above/);
  vault.reset();
 }finally{
  if(oldDocument===undefined)delete globalThis.document;else globalThis.document=oldDocument;
  if(oldWindow===undefined)delete globalThis.window;else globalThis.window=oldWindow;
  if(oldConfirm===undefined)delete globalThis.confirm;else globalThis.confirm=oldConfirm;
 }
});


test("vault retry uses the same pending password without accepting another entry",async()=>{
 const {createDemoVaultControls}=await import("../js/core/demo-credential-vault.mjs");
 const oldDocument=globalThis.document,oldWindow=globalThis.window,oldConfirm=globalThis.confirm;
 const controls=new Map(),el=id=>{if(!controls.has(id))controls.set(id,{value:"",hidden:false,disabled:false,textContent:"",addEventListener(type,fn){this[type]=fn;}});return controls.get(id);};
 globalThis.document={hidden:false,addEventListener(){}};globalThis.window={addEventListener(){}};globalThis.confirm=()=>true;
 const calls=[],targetUid="demo-id",schoolId="demo-vault";
 let ready=false;
 try{
  const vault=createDemoVaultControls({el,isCurrent:()=>true,isBusy:()=>false,call:async data=>{
   calls.push(data);
   const resumed=data.action==="resume_password";
   return {data:{targetUid,schoolId,revision:resumed?5:4,saved:true,eligible:true,canSet:resumed,canResume:!resumed&&ready,currentCopy:resumed,resetPending:!resumed,retryAfterMs:123456,passwordSet:resumed}};
  }});
  vault.configure({target:{uid:targetUid},visible:true,operatorGrant:"active",memberships:[{schoolId,schoolState:"draft",productionAuthorized:false,status:"active",roles:["school_admin"]}]});
  el("pu-vault-check").click();await new Promise(resolve=>setImmediate(resolve));
  assert.equal(el("pu-vault-save").textContent,"Retry pending password");
  assert.equal(el("pu-vault-save").disabled,true);
  ready=true;el("pu-vault-check").click();await new Promise(resolve=>setImmediate(resolve));
  assert.equal(el("pu-vault-save").disabled,false);
  assert.equal(el("pu-vault-password").disabled,true);
  assert.equal(el("pu-vault-reveal").disabled,true);
  el("pu-vault-password").value="Unrelated synthetic text";el("pu-vault-save").click();await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(calls.at(-1),{action:"resume_password",targetUid,schoolId,role:"school_admin",confirm:true,expectedRevision:4});
  assert.equal(el("pu-vault-save").textContent,"Change password");
  assert.equal(el("pu-vault-reveal").disabled,false);
  assert.equal(el("pu-vault-password").value,"");
  vault.reset();
 }finally{
  if(oldDocument===undefined)delete globalThis.document;else globalThis.document=oldDocument;
  if(oldWindow===undefined)delete globalThis.window;else globalThis.window=oldWindow;
  if(oldConfirm===undefined)delete globalThis.confirm;else globalThis.confirm=oldConfirm;
 }
});


test("System Users prioritizes audited reset-link recovery without a permanent reason field",()=>{
 const html=readFileSync(new URL("../system-users.html",import.meta.url),"utf8");
 const ui=readFileSync(new URL("../js/core/platform-users.mjs",import.meta.url),"utf8");
 assert.ok(html.indexOf('id="pu-reset-password"')<html.indexOf('id="pu-vault-legacy"'));
 assert.match(html,/<details id="pu-vault-legacy"[^>]*hidden>/);
 assert.doesNotMatch(html,/id="pu-reason"/);
 assert.match(ui,/action==="reset_password"\?"Administrator requested a password reset link\.":action==="update_profile"\?"Administrator updated account display name\.":administrativeReason\(action\)/);
 assert.match(ui,/const value=prompt\(/);
 assert.match(ui,/visible:legacyVisible,legacy:true/);
 assert.match(ui,/url\.origin==="https:\/\/"\+app\.options\.authDomain/);
 assert.match(ui,/window\.open\(url,"_blank","noopener,noreferrer"\)/);
 assert.match(ui,/resetTurn!==resetLinkEpoch/);
 assert.match(ui,/visibilitychange",\(\)=>\{if\(document\.hidden\)clearResetLink\(\)/);
});

test("ordinary account creation and display-name updates use fixed audit purposes",()=>{
 const ui=readFileSync(new URL("../js/core/platform-users.mjs",import.meta.url),"utf8"),page=readFileSync(new URL("../system-users.html",import.meta.url),"utf8");
 assert.doesNotMatch(page,/id="pu-create-reason"/);assert.doesNotMatch(ui,/pu-create-reason/);assert.match(ui,/Administrator created a standalone login account/);assert.match(ui,/Administrator updated account display name/);
});

test("recovery clipboard feedback is scoped and never claims an unsuccessful copy",()=>{
 const ui=readFileSync(new URL("../js/core/platform-users.mjs",import.meta.url),"utf8");
 const html=readFileSync(new URL("../system-users.html",import.meta.url),"utf8");
 const copy=ui.slice(ui.indexOf("async function copyInput("),ui.indexOf('for(const id of ["pu-search"'));
 assert.match(copy,/input.value===value/);
 assert.match(copy,/input.closest\("dialog"\)\?\.open/);
 assert.match(copy,/resetTurn===resetLinkEpoch/);
 assert.match(copy,/copied=document.execCommand\("copy"\)===true/);
 assert.match(copy,/copied\?"saved":"attention"/);
 assert.match(copy,/Automatic copy unavailable/);
 assert.match(ui,/setApplicationState\(actionStatus,action==="reset_password"\?"loading":"saving"/);
 assert.match(html,/Ordinary display-name edits are automatically audited/);
});
