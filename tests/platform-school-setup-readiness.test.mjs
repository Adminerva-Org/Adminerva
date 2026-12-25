import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";

const require=createRequire(import.meta.url);
const {standardSetupStatus,isDemoTenant,assertDemoDesignation,assertNonDemoActivation}=require("../functions/platform-schools.js");

function doc(id,data){return {id,exists:true,data:()=>data};}
function missing(){return {exists:false,data:()=>undefined};}
function snapshot(rows){return {docs:rows,size:rows.length,empty:rows.length===0};}

function dbFixture({termProgram="program-1",offeringProgram="program-1"}={}){
  const schoolId="school-one",prefix="schools/"+schoolId+"/";
  const docs=new Map([
    [prefix+"memberships/admin-1",doc("admin-1",{schoolId,status:"active",roles:["school_admin"]})],
    [prefix+"configuration/profile",doc("profile",{schoolId,revision:1})]
  ]);
  const collections=new Map([
    [prefix+"academic_programs",snapshot([doc("program-1",{schoolId,status:"active"})])],
    [prefix+"academic_years",snapshot([doc("year-1",{schoolId,status:"active"})])],
    [prefix+"terms",snapshot([doc("term-1",{schoolId,status:"active",yearId:"year-1",programId:termProgram})])],
    [prefix+"subjects",snapshot([doc("subject-1",{schoolId,status:"active"})])],
    [prefix+"sections",snapshot([doc("section-1",{schoolId,status:"active",programId:"program-1"})])],
    [prefix+"course_offerings",snapshot([doc("offering-1",{schoolId,status:"active",
      yearId:"year-1",programId:offeringProgram,termId:"term-1",subjectId:"subject-1",sectionId:"section-1"})])]
  ]);
  return {
    schoolId,
    db:{
      doc:path=>({get:async()=>docs.get(path)||missing()}),
      collection:path=>({
        where(){return this;},
        limit(){return this;},
        async get(){return collections.get(path)||snapshot([]);}
      })
    }
  };
}

test("standard activation readiness requires one coherent active academic offering",async()=>{
  const {db,schoolId}=dbFixture();
  const result=await standardSetupStatus({db,schoolId,schoolData:{
    firstAdminUid:"admin-1",state:"draft",compatibilityMode:"v4_only",provisioningMode:"standard"
  }});
  assert.equal(result.ready,true);
  assert.equal(result.coherentOfferingId,"offering-1");
  assert.equal(result.checks.find(check=>check.id==="offering").ok,true);
});

test("independent active catalog rows do not pass when the offering context is inconsistent",async()=>{
  const {db,schoolId}=dbFixture({termProgram:"program-other"});
  const result=await standardSetupStatus({db,schoolId,schoolData:{
    firstAdminUid:"admin-1",state:"draft",compatibilityMode:"v4_only",provisioningMode:"standard"
  }});
  assert.equal(result.ready,false);
  assert.equal(result.coherentOfferingId,null);
  assert.equal(result.checks.find(check=>check.id==="offering").ok,false);
  assert.match(result.checks.find(check=>check.id==="offering").detail,/internally consistent/i);
});


test("demo classification is explicit, draft-only, and never authorizes production or legacy pilot activation",()=>{
 const standard={state:"draft",productionAuthorized:false,compatibilityMode:"v4_only",provisioningMode:"standard"};
 assert.doesNotThrow(()=>assertDemoDesignation(standard));
 assert.doesNotThrow(()=>assertDemoDesignation({...standard,tenantPurpose:"demo"}));
 for(const changes of [{state:"active"},{state:"pilot"},{productionAuthorized:true},{compatibilityMode:"legacy_allowed"},{provisioningMode:"legacy_migration"},{activatedAt:123},{activatedByUid:"prior"},{pilot:{status:"ended"}},{tenantPurpose:"production"}]){
   assert.throws(()=>assertDemoDesignation({...standard,...changes}),/never-activated/);
 }
 assert.equal(isDemoTenant(standard),false);
 assert.equal(isDemoTenant({...standard,tenantPurpose:"demo"}),true);
 assert.doesNotThrow(()=>assertNonDemoActivation(standard));
 assert.throws(()=>assertNonDemoActivation({...standard,tenantPurpose:"demo"}),/Demo tenant activation/);
});
test("a complete demo academic setup still cannot pass production activation readiness",async()=>{
 const {db,schoolId}=dbFixture();
 const data={firstAdminUid:"admin-1",state:"draft",compatibilityMode:"v4_only",provisioningMode:"standard",productionAuthorized:false,tenantPurpose:"demo"};
 const result=await standardSetupStatus({db,schoolId,schoolData:data});
 assert.equal(result.ready,false);
 assert.equal(result.checks.find(check=>check.id==="demo_isolation").ok,false);
 assert.equal(result.checks.filter(check=>!check.ok).length,1);
 assert.equal(result.tenantPurpose,"demo");
});

test("demo account review counts exact school records and distinguishes verified, missing and unknown logins",async()=>{
 const {demoOnboardingReview}=require("../functions/platform-schools.js"),schoolId="demo-one",now=1000;
 const schoolData={state:"draft",productionAuthorized:false,compatibilityMode:"v4_only",provisioningMode:"standard",tenantPurpose:"demo"};
 const person=(id,kind,authUid)=>doc(id,{schoolId,status:"active",kind,authUid});
 const inv=(id,personId,email,requestedRole="teacher",expiry=2000)=>doc(id,{schoolId,status:"pending",personId,email,requestedRole,expiresAt:{toMillis:()=>expiry}});
 const collections={
  people:[person("t1","staff"),person("t2","staff"),person("t3","staff"),person("s1","student"),person("s2","student")],
  memberships:[doc("a",{schoolId,status:"active",roles:["school_admin"]})],
  invitations:[inv("i1","t1","a+1@example.test"),inv("i2","t2","a+2@example.test"),inv("i3","t3","a+3@example.test"),inv("i4","s1","a+4@example.test","student",500)],
  student_registrations:[doc("r1",{schoolId,status:"active",personId:"s1"}),doc("r2",{schoolId,status:"active",personId:"s1"})]
 };
 const db={collection:path=>({limit:n=>({get:async()=>snapshot(collections[path.split("/").at(-1)].slice(0,n))})})};
 const looked=[];const auth={getUserByEmail:async email=>{looked.push(email);if(email.includes("+2"))throw Object.assign(Error(),{code:"auth/user-not-found"});if(email.includes("+3"))throw Error();return {uid:"u1",email,emailVerified:true,disabled:false};}};
 const result=await demoOnboardingReview({db,auth,schoolId,schoolData,now});
 assert.equal(result.accessEnabled,false);assert.equal(result.counts.staffProfiles,3);assert.equal(result.counts.studentProfiles,2);
 assert.equal(result.counts.studentsWithActiveRegistration,1);assert.equal(result.counts.activeAdminMemberships,1);
 assert.equal(result.studentPreparation.registration_review,1);assert.equal(result.studentPreparation.registration_required,1);
 assert.equal(result.staffCandidateReview.reviewedWithCurrentVerifiedLogin,0);
 assert.deepEqual(result.invitationReview,{missingLogin:1,emailUnverified:0,verifiedLogin:1,disabled:0,expired:1,review:0,unavailable:1});
 assert.equal(looked.length,3);assert.doesNotMatch(JSON.stringify(result),/example.test|u1/);
 await assert.rejects(demoOnboardingReview({db,auth,schoolId,schoolData:{...schoolData,tenantPurpose:null},now}));
 collections.invitations.push(inv("i5","s2","a+1@example.test","student"));
 const duplicate=await demoOnboardingReview({db,auth,schoolId,schoolData,now});
 assert.equal(duplicate.invitationReview.review,2);
 collections.invitations=Array.from({length:26},(_,i)=>inv("x"+i,"t1","x"+i+"@example.test"));
 const prior=looked.length;assert.equal((await demoOnboardingReview({db,auth,schoolId,schoolData,now})).invitationReview,null);assert.equal(looked.length,prior);
 collections.people=Array.from({length:101},(_,i)=>person("p"+i,"staff"));
 assert.equal((await demoOnboardingReview({db,auth,schoolId,schoolData,now})).coverage,"limited");
 collections.people=[doc("foreign",{schoolId:"other",status:"active",kind:"staff"})];
 await assert.rejects(demoOnboardingReview({db,auth,schoolId,schoolData,now}),/scope needs review/);
});

test("demo staff candidate is pinned to exact school, person, invitation, role and revisions",()=>{
 const {assertDemoStaffCandidate,assertDemoCandidateIdentity}=require("../functions/platform-schools.js"),{createHash}=require("node:crypto");
 const email="demo+1@example.test",schoolId="demo",personId="p1",invitationId=createHash("sha256").update("teacher\0"+email).digest("hex").slice(0,48);
 const school={state:"draft",productionAuthorized:false,compatibilityMode:"v4_only",provisioningMode:"standard",tenantPurpose:"demo",revision:2};
 const person={schoolId,kind:"staff",status:"active",revision:3};
 const invitation={schoolId,personId,email,requestedRole:"teacher",status:"pending",revision:4,expiresAt:{toMillis:()=>2000}};
 const input={schoolId,school,person,invitation,personId,invitationId,expectedSchoolRevision:2,expectedPersonRevision:3,expectedInvitationRevision:4,confirmEmail:email,now:1000};
 assert.doesNotThrow(()=>assertDemoStaffCandidate(input));
 for(const change of [{school:{...school,tenantPurpose:null}},{school:{...school,state:"active"}},{person:{...person,authUid:"prior"}},{person:{...person,schoolId:"other"}},{expectedPersonRevision:1},{expectedInvitationRevision:3},{confirmEmail:"demo@example.test"},{invitation:{...invitation,requestedRole:"registrar"}},{invitation:{...invitation,status:"revoked"}},{now:2000}])
  assert.throws(()=>assertDemoStaffCandidate({...input,...change}));
 const account={uid:"u1",email,emailVerified:true,disabled:false};
 assert.doesNotThrow(()=>assertDemoCandidateIdentity({account,email,conflicts:[false]}));
 for(const changes of [{disabled:true},{emailVerified:false},{email:"demo@example.test"}])
  assert.throws(()=>assertDemoCandidateIdentity({account:{...account,...changes},email,conflicts:[]}));
 assert.throws(()=>assertDemoCandidateIdentity({account,email,conflicts:[true]}),/reconciliation/);
});

test("ordinary school authority refuses inconsistent demo state and draft teacher/student access",async()=>{
 const {getSchoolContext}=require("../functions/tenant-access.js"),schoolId="demo-one",uid="test-uid";
 const school={tenantPurpose:"demo",state:"draft",productionAuthorized:false,compatibilityMode:"v4_only",provisioningMode:"standard"};
 let data=school,member={schoolId,status:"active",roles:["school_admin","teacher","student"]},platform=null;
 const db={doc:path=>({get:async()=>{const value=path.startsWith("platform_schools/")?data:path.startsWith("platform_admins/")?platform:member;return {exists:!!value,data:()=>value};}})};
 const request={auth:{uid,token:{email:"test@example.test",email_verified:true}}};
 const get=(roles,allowDraftAdmin=false)=>getSchoolContext({db,request,schoolId,roles,allowDraftAdmin});
 assert.deepEqual((await get(["school_admin"],true)).roles,["school_admin"]);
 await assert.rejects(get(["teacher"],true));await assert.rejects(get(["student"],true));await assert.rejects(get(["school_admin"]));
 for(const changes of [{state:"active"},{state:"pilot"},{productionAuthorized:true},{pilot:{status:"ended"}}]){
  data={...school,...changes};await assert.rejects(get(["school_admin"],true));
  platform={status:"active",role:"platform_admin"};await assert.rejects(get(["school_admin"],true));platform=null;
 }
 data={...school,tenantPurpose:null,state:"active",productionAuthorized:true};assert.ok((await get(["teacher"])).roles.includes("teacher"));
});
test("demo student preparation requires official registration, matching roster hash and consistent responsibility",()=>{
 const {assertDemoStudentPreparation}=require("../functions/platform-schools.js"),{rosterEmailHash}=require("../functions/school-roster-identity.js");
 const schoolId="demo-one",personId="student-one",email="demo+student@example.test";
 const school={tenantPurpose:"demo",state:"draft",productionAuthorized:false,compatibilityMode:"v4_only",provisioningMode:"standard",revision:2};
 const person={schoolId,kind:"student",status:"active",accountResponsibility:"student",activationEmailHash:rosterEmailHash(email),revision:3};
 const reg={schoolId,personId,status:"active",accountResponsibility:"student",studentEmailRequired:true};
 const input={schoolId,school,person,personId,registrations:[reg],email,expectedSchoolRevision:2,expectedPersonRevision:3};
 assert.doesNotThrow(()=>assertDemoStudentPreparation(input));
 for(const change of [{email:"demo@example.test"},{registrations:[]},{registrations:[{...reg,schoolId:"other"}]},{registrations:[reg,{...reg,accountResponsibility:"guardian",studentEmailRequired:false}]},{person:{...person,authUid:"old"}},{expectedPersonRevision:2},{school:{...school,tenantPurpose:null}}])
  assert.throws(()=>assertDemoStudentPreparation({...input,...change}));
 const {enabledStandardMcs}=require("../functions/school-roster-activation.js");
 assert.equal(enabledStandardMcs("manila-cathedral-school",school),false);
});

test("demo review counts revision-bound staff preparation only when the current login matches, never admission",async()=>{
 const {demoOnboardingReview}=require("../functions/platform-schools.js"),{createHash}=require("node:crypto");
 const schoolId="demo-one",email="demo+staff@example.test",id=createHash("sha256").update("teacher\0"+email).digest("hex").slice(0,48),now=1000;
 const schoolData={state:"draft",productionAuthorized:false,compatibilityMode:"v4_only",provisioningMode:"standard",tenantPurpose:"demo",revision:2};
 const person={schoolId,status:"active",kind:"staff",revision:3};
 const invitation={schoolId,personId:"p1",email,requestedRole:"teacher",status:"pending",revision:4,expiresAt:{toMillis:()=>2000},
  demoAdmissionReview:{status:"prepared_only",uid:"u1",role:"teacher",personId:"p1",schoolRevision:2,personRevision:3,invitationRevision:4}};
 const data={people:[doc("p1",person)],memberships:[],invitations:[doc(id,invitation)],student_registrations:[]};
 const db={collection:path=>({limit:()=>({get:async()=>snapshot(data[path.split("/").at(-1)])})})};
 let uid="u1";
 const auth={getUserByEmail:async()=>({uid,email,emailVerified:true,disabled:false})};
 const review=()=>demoOnboardingReview({db,auth,schoolId,schoolData,now});
 let result=await review();assert.equal(result.staffCandidateReview.reviewedWithCurrentVerifiedLogin,1);assert.equal(result.accessEnabled,false);
 uid="other";assert.equal((await review()).staffCandidateReview.reviewedWithCurrentVerifiedLogin,0);
 uid="u1";person.revision++;assert.equal((await review()).staffCandidateReview.reviewedWithCurrentVerifiedLogin,0);
});


test("demo identity conflict review covers every tenant, pending invitations and unlinked roster hashes",async()=>{
 const {demoIdentityHasConflicts}=require("../functions/platform-schools.js"),{rosterEmailHash}=require("../functions/school-roster-identity.js");
 const email="demo+teacher@example.test",hash=rosterEmailHash(email),schoolId="demo-one",personId="p1",invitationId="invite-one",uid="login-one";
 const rows=new Map([
  ["platform_schools/demo-one",{state:"draft",tenantPurpose:"demo"}],
  ["platform_schools/real-school",{state:"active"}],
  ["platform_schools/old-school",{state:"archived"}],
  ["schools/demo-one/invitations/invite-one",{schoolId,personId,email,status:"pending"}]
 ]);
 const snapshotFor=path=>({id:path.split("/").at(-1),exists:rows.has(path),data:()=>rows.get(path)});
 const collection=(path,filters=[],cap=Infinity)=>({
  where:(key,op,value)=>{assert.equal(op,"==");return collection(path,[...filters,[key,value]],cap);},
  limit:n=>collection(path,filters,n),
  get:async()=>snapshot([...rows.keys()].filter(key=>key.startsWith(path+"/")&&key.split("/").length===path.split("/").length+1&&filters.every(([field,value])=>rows.get(key)[field]===value)).slice(0,cap).map(snapshotFor))
 });
 const db={doc:path=>({get:async()=>snapshotFor(path)}),collection};
 const staff=()=>demoIdentityHasConflicts({db,schoolId,personId,invitationId,email,uid});
 assert.equal(await staff(),false);
 for(const [path,data] of [
  ["schools/real-school/invitations/other",{email,status:"pending"}],
  ["schools/old-school/invitations/other",{email,status:"revoked"}],
  ["schools/real-school/people/unlinked",{activationEmailHash:hash}],
  ["schools/demo-one/people/unlinked",{activationEmailHash:hash}],
  ["schools/old-school/people/linked",{authUid:uid}],
  ["schools/real-school/memberships/"+uid,{status:"suspended"}],
  ["platform_users/"+uid+"/memberships/real-school",{status:"active"}],
  ["platform_admins/"+uid,{status:"retired"}],
  ["platform_test_accounts/"+uid,{status:"active"}],
  ["students/legacy",{email}],
  ["staff_access/"+email,{status:"active"}],
  ["student_access/"+uid,{studentIds:["legacy"]}],
  ["account_requests/"+uid,{status:"approved"}]
 ]){
  rows.set(path,data);
  assert.equal(await staff(),true,path);
  rows.delete(path);
 }
 rows.set("schools/real-school/invitations/different",{email:"demo@example.test"});
 assert.equal(await staff(),false,"plus alias must match exactly");
 rows.delete("schools/demo-one/invitations/invite-one");
 rows.set("schools/demo-one/people/p1",{schoolId,activationEmailHash:hash});
 const student=(candidateUid=null)=>demoIdentityHasConflicts({db,schoolId,personId,email,uid:candidateUid});
 assert.equal(await student(),false);
 assert.equal(await student(uid),false);
 rows.set("schools/real-school/people/student",{activationEmailHash:hash});
 assert.equal(await student(),true,"collision before login exists");
 rows.delete("schools/real-school/people/student");
 rows.set("schools/demo-one/invitations/other",{email,status:"pending"});
 assert.equal(await student(),true);
 rows.delete("schools/demo-one/invitations/other");
 rows.delete("platform_schools/demo-one");
 await assert.rejects(student(),/bounded school registry/);
 rows.set("platform_schools/demo-one",{state:"draft"});
 for(let i=0;i<100;i++)rows.set("platform_schools/extra-"+i,{state:"active"});
 await assert.rejects(student(),/bounded school registry/);
});


test("reviewed synthetic staff reservation is an atomic UID designation, never a membership grant",async()=>{
 const {createPlatformSchoolService}=require("../functions/platform-schools.js");
 const {createPlatformUserService}=require("../functions/platform-users.js");
 const {getSchoolContext,listVerifiedSchools,platformAuthority}=require("../functions/tenant-access.js");
 const {createHash}=require("node:crypto"),{rosterEmailHash}=require("../functions/school-roster-identity.js");
 const schoolId="demo-one",personId="p1",uid="demo-login",actor="owner-login",email="demo+teacher@example.test";
 const invitationId=createHash("sha256").update("teacher\0"+email).digest("hex").slice(0,48);
 const prefix="schools/"+schoolId+"/",invitePath=prefix+"invitations/"+invitationId,testPath="platform_test_accounts/"+uid;
 const account={uid,email,emailVerified:true,disabled:false,displayName:"Demo teacher"};
 const school={state:"draft",tenantPurpose:"demo",compatibilityMode:"v4_only",provisioningMode:"standard",productionAuthorized:false,revision:2};
 const person={schoolId,kind:"staff",status:"active",revision:3};
 const invitation={schoolId,personId,email,requestedRole:"teacher",status:"pending",revision:4,expiresAt:{toMillis:()=>Date.now()+600000},
  demoAdmissionReview:{status:"prepared_only",uid,personId,role:"teacher",schoolRevision:2,personRevision:3,invitationRevision:4}};
 const rows=new Map([["platform_schools/"+schoolId,school],["platform_schools/real-school",{state:"active",productionAuthorized:true}],
  ["platform_admins/"+actor,{role:"platform_admin",status:"active"}],[prefix+"people/"+personId,person],[invitePath,invitation]]);
 const snap=path=>({id:path.split("/").at(-1),exists:rows.has(path),data:()=>rows.get(path)});
 const ref=path=>({path,get:async()=>snap(path)});
 let serial=0;
 const collection=(path,filters=[],cap=Infinity)=>({
  doc:id=>ref(path+"/"+(id||"audit-"+(++serial))),
  where:(key,op,value)=>{assert.equal(op,"==");return collection(path,[...filters,[key,value]],cap);},
  limit:n=>collection(path,filters,n),
  get:async()=>snapshot([...rows.keys()].filter(key=>key.startsWith(path+"/")&&key.split("/").length===path.split("/").length+1&&filters.every(([field,value])=>rows.get(key)[field]===value)).slice(0,cap).map(snap))
 });
 const writes=[];
 const db={doc:ref,collection,runTransaction:async fn=>{
  const pending=[];
  const result=await fn({get:r=>r.get(),create:(r,v)=>{assert(!rows.has(r.path));pending.push([r.path,v]);},update:(r,v)=>pending.push([r.path,{...rows.get(r.path),...v}]),set:(r,v)=>pending.push([r.path,v])});
  for(const [path,value] of pending){rows.set(path,value);writes.push(path);}return result;
 }};
 const auth={getUserByEmail:async()=>account,getUser:async()=>account};
 const service=createPlatformSchoolService({db,auth});
 const request=(data,actorUid=actor,actorEmail="owner@example.test")=>({auth:{uid:actorUid,token:{email:actorEmail,email_verified:true}},data});
 const input={action:"reserve_demo_staff_identity",schoolId,personId,invitationId,confirmEmail:email,confirmSyntheticOnly:true,
  expectedSchoolRevision:2,expectedPersonRevision:3,expectedInvitationRevision:4,reason:"Reserve dedicated synthetic demo staff login."};
 await assert.rejects(service(request({...input,confirmSyntheticOnly:false})));
 await assert.rejects(service(request({...input,expectedInvitationRevision:3})));
 invitation.demoAdmissionReview.uid="other";await assert.rejects(service(request(input)),/current review/);invitation.demoAdmissionReview.uid=uid;
 rows.set("schools/real-school/invitations/other",{email});await assert.rejects(service(request(input)),/reconciliation/);rows.delete("schools/real-school/invitations/other");
 assert.equal(writes.length,0);
 const result=await service(request(input));
 assert.equal(result.status,"reserved_only");assert.equal(result.accessEnabled,false);
 const reservation=rows.get(testPath);
 assert.equal(reservation.kind,"demo");assert.equal(reservation.status,"reserved");assert.equal(reservation.schoolId,schoolId);
 assert.equal(reservation.emailHash,rosterEmailHash(email));assert.equal(reservation.invitationRevision,4);
 assert.equal(writes.length,2);assert.equal(rows.get(invitePath),invitation);assert.equal(person.authUid,undefined);
 assert.ok(![...rows.keys()].some(key=>key.includes("/memberships/"+uid)));
 await assert.rejects(service(request(input)),/reconciliation/);assert.equal(writes.length,2);
 const listed=await service(request({action:"list_demo_staff_candidates",schoolId}));
 assert.equal(listed.candidates[0].reservationState,"reserved");
 const userRequest=request({},uid,email);
 rows.set("schools/real-school/memberships/"+uid,{schoolId:"real-school",status:"active",roles:["teacher"]});
 rows.set("platform_admins/"+uid,{role:"platform_admin",status:"active"});
 await assert.rejects(getSchoolContext({db,request:userRequest,schoolId:"real-school"}),/reserved/);
 await assert.rejects(getSchoolContext({db,request:userRequest,schoolId,allowDraftAdmin:true}),/reserved/);
 assert.deepEqual(await listVerifiedSchools({db,request:userRequest}),[]);
 assert.equal((await platformAuthority({db,request:userRequest})).platformAdmin,false);
 rows.delete("platform_admins/"+uid);
 const users=createPlatformUserService({db,auth});
 await assert.rejects(users(request({action:"mark_test_student",uid,reason:"Try cross-school test conversion"})),/demo-only reservation/);
 await assert.rejects(users(request({action:"grant_platform_admin",uid,reason:"Try platform authority escalation"})),/reserved/);
 assert.equal(rows.get(testPath),reservation);
 const retirement={action:"retire_demo_reservation",uid,schoolId,expectedRevision:1,confirmKeepRestricted:true,reason:"Retire the reviewed demo reservation without releasing access."};
 await assert.rejects(users(request({...retirement,expectedRevision:2})),/changed/);
 await assert.rejects(users(request({...retirement,confirmKeepRestricted:false})),/confirm/);
 rows.set(prefix+"memberships/"+uid,{schoolId,status:"active",roles:["teacher"]});
 await assert.rejects(users(request(retirement)),/membership/);
 rows.delete(prefix+"memberships/"+uid);
 const retired=await users(request(retirement));
 assert.equal(retired.status,"retired");assert.equal(retired.ordinaryAccessRestricted,true);assert.equal(retired.accessEnabled,false);
 assert.equal(rows.get(testPath).kind,"demo");assert.equal(rows.get(testPath).revision,2);
 assert.equal(rows.get(testPath).emailHash,reservation.emailHash);
 assert.equal(rows.get(testPath).invitationId,reservation.invitationId);
 await assert.rejects(users(request(retirement)),/changed/);
 await assert.rejects(getSchoolContext({db,request:userRequest,schoolId:"real-school"}),/reserved/);
 await assert.rejects(users(request({action:"mark_test_student",uid,reason:"Try converting the retired reservation"})),/demo-only reservation/);
 assert.deepEqual(await listVerifiedSchools({db,request:userRequest}),[]);
});
