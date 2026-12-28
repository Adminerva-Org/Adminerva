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

test("staged demo staff has a suspended membership and only exact staged teachers qualify for draft class preparation",async()=>{
 const {assertCurrentDemoStaffReview,stagedDemoStaffMembership}=require("../functions/platform-schools.js");
 const {isStagedDemoTeacher,getSchoolContext}=require("../functions/tenant-access.js");
 const schoolId="demo-one",uid="teacher-uid",personId="staff-one",invitationId="a".repeat(48);
 const school={tenantPurpose:"demo",state:"draft",productionAuthorized:false,compatibilityMode:"v4_only",provisioningMode:"standard"};
 const person={schoolId,kind:"staff",status:"active",authUid:uid};
 const review={status:"prepared_only",uid,personId,role:"teacher",schoolRevision:2,personRevision:3,invitationRevision:4};
 const pending={schoolId,personId,requestedRole:"teacher",demoAdmissionReview:review};
 const input={invitation:pending,account:{uid},schoolRevision:2,personRevision:3,invitationRevision:4,personId};
 assert.doesNotThrow(()=>assertCurrentDemoStaffReview(input));
 for(const change of [{account:{uid:"another"}},{schoolRevision:3},{personRevision:4},{invitationRevision:5},{personId:"another"}])
  assert.throws(()=>assertCurrentDemoStaffReview({...input,...change}));
 const membership=stagedDemoStaffMembership({schoolId,personId,invitationId,role:"teacher",actorUid:"owner",now:123,displayName:"Demo teacher"});
 const invitation={...pending,status:"demo_staged",stagedUid:uid,demoAdmissionReview:{...review,status:"staged"}};
 const reservation={kind:"demo",status:"reserved",staged:true,uid,schoolId,personId,role:"teacher",invitationId};
 const eligibility={school,schoolId,uid,membership,person,invitation,reservation};
 assert.equal(membership.status,"suspended");assert.deepEqual(membership.roles,["teacher"]);
 assert.equal(isStagedDemoTeacher(eligibility),true);
 for(const change of [{reservation:null},{reservation:{...reservation,status:"retired"}},{reservation:{...reservation,schoolId:"other"}},{school:{...school,state:"active"}},{school:{...school,tenantPurpose:null}},{membership:{...membership,status:"active"}},{membership:{...membership,roles:["teacher","school_admin"]}},{person:{...person,authUid:"another"}},{invitation:{...invitation,status:"pending"}},{invitation:{...invitation,stagedUid:"another"}}])
  assert.equal(isStagedDemoTeacher({...eligibility,...change}),false);
 const db={doc:path=>({get:async()=>{const row=path.startsWith("platform_schools/")?school:path.startsWith("schools/")?membership:null;return {exists:!!row,data:()=>row};}})};
 await assert.rejects(getSchoolContext({db,request:{auth:{uid,token:{email:"teacher@example.test",email_verified:true}}},schoolId,roles:["teacher"],allowDraftAdmin:true}),error=>error.code==="permission-denied");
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

test("student staging validates official registrations and retains a suspended canonical membership without granting access",async()=>{
 const {createPlatformSchoolService}=require("../functions/platform-schools.js"),{rosterEmailHash}=require("../functions/school-roster-identity.js");
 const schoolId="demo-one",personId="student-one",targetUid="student-login",actorUid="platform-owner",email="demo+student@example.test",prefix="schools/"+schoolId+"/";
 const school={tenantPurpose:"demo",state:"draft",productionAuthorized:false,compatibilityMode:"v4_only",provisioningMode:"standard",revision:2};
 const student={schoolId,kind:"student",status:"active",accountResponsibility:"student",activationEmailHash:rosterEmailHash(email),revision:3,displayName:"Demo Student"};
 const registration={schoolId,personId,status:"active",accountResponsibility:"student",studentEmailRequired:true,revision:7,accountLinked:false};
 const rows=new Map([["platform_schools/"+schoolId,school],["platform_schools/other-school",{state:"active"}],
  ["platform_admins/"+actorUid,{status:"active",role:"platform_admin"}],[prefix+"people/"+personId,student],[prefix+"student_registrations/reg1",registration]]);
 let seq=0;
 const doc=path=>({path,id:path.split("/").at(-1),get:async()=>snap(path)});
 const snap=path=>({id:path.split("/").at(-1),ref:doc(path),exists:rows.has(path),data:()=>rows.get(path)});
 const query=(path,filters=[],cap=Infinity)=>({path,query:true,doc:(id="audit-"+(++seq))=>doc(path+"/"+id),
  where:(key,op,value)=>{assert.equal(op,"==");return query(path,[...filters,[key,value]],cap);},
  limit:n=>query(path,filters,n),get:async()=>snapshot([...rows.keys()].filter(key=>key.startsWith(path+"/")&&key.split("/").length===path.split("/").length+1&&filters.every(([field,value])=>rows.get(key)[field]===value)).slice(0,cap).map(snap))});
 const db={doc,collection:path=>query(path),runTransaction:async fn=>{
  const writes=[];const result=await fn({get:ref=>ref.get(),
   create:(ref,row)=>{assert.equal(rows.has(ref.path),false);writes.push([ref.path,row]);},
   update:(ref,row)=>{assert.ok(rows.has(ref.path));writes.push([ref.path,{...rows.get(ref.path),...row}]);}});
  for(const [path,row] of writes)rows.set(path,row);return result;
 }};
 const auth={getUserByEmail:async address=>({uid:targetUid,email:address,emailVerified:true,disabled:false}),
  getUser:async uid=>({uid,email,emailVerified:true,disabled:false})};
 const service=createPlatformSchoolService({db,auth});
 const request={auth:{uid:actorUid,token:{email_verified:true,email:"owner@example.test"}},data:{action:"stage_demo_student_identity",schoolId,personId,email,expectedSchoolRevision:2,expectedPersonRevision:3,confirmSyntheticOnly:true,reason:"Stage synthetic student for class setup."}};
 rows.set("schools/other-school/people/conflict",{activationEmailHash:rosterEmailHash(email)});
 await assert.rejects(service(request),/reconciliation/);
 assert.equal(rows.has(prefix+"memberships/"+targetUid),false);
 rows.delete("schools/other-school/people/conflict");
 const result=await service(request);
 assert.equal(result.state,"staged");assert.equal(result.accessEnabled,false);
 assert.equal(rows.get(prefix+"memberships/"+targetUid).status,"suspended");
 assert.equal(rows.get("platform_test_accounts/"+targetUid).kind,"demo");
 assert.equal(rows.get("platform_test_accounts/"+targetUid).staged,true);
 assert.equal(rows.get("platform_test_accounts/"+targetUid).schoolId,schoolId);
 assert.deepEqual(rows.get(prefix+"memberships/"+targetUid).roles,["student"]);
 assert.equal(rows.get("platform_users/"+targetUid+"/memberships/"+schoolId).status,"suspended");
 assert.equal(rows.get(prefix+"people/"+personId).authUid,targetUid);
 assert.equal(rows.get(prefix+"student_registrations/reg1").accountLinked,true);
 assert.equal(rows.get(prefix+"student_registrations/reg1").revision,8);
 assert.equal(rows.get("platform_schools/"+schoolId).state,"draft");
 await assert.rejects(service(request),/unlinked student/);
 const {demoAdmissionReceipt,getSchoolContext}=require("../functions/tenant-access.js");
 const gate=await service({...request,data:{action:"set_demo_admission_check",schoolId,mode:"open",targetUid,expectedSchoolRevision:2,
  expectedCheckRevision:0,confirmSyntheticOnly:true,reason:"Verify registered synthetic student identity."}});
 assert.equal(gate.status,"open");
 const probe={auth:{uid:targetUid,token:{email_verified:true,email}},data:{schoolId,demoAdmissionCheck:true}};
 const receipt=await demoAdmissionReceipt({db,auth,request:probe});assert.equal(receipt.role,"student");assert.equal(receipt.accessEnabled,false);
 const preview={...probe,data:{...probe.data,includeOwnClasses:true}};
 await assert.rejects(demoAdmissionReceipt({db,auth,request:preview}),/did not enable/);
 await service({...request,data:{action:"set_demo_admission_check",schoolId,mode:"pause",expectedSchoolRevision:2,expectedCheckRevision:1,reason:"Pause initial verification window."}});
 await service({...request,data:{action:"set_demo_admission_check",schoolId,mode:"open",targetUid,expectedSchoolRevision:2,
  expectedCheckRevision:2,confirmSyntheticOnly:true,allowOwnClasses:true,reason:"Review own student classes only."}});
 const placement={yearId:"year",termId:"term",programId:"program",sectionId:"section"},course={schoolId,status:"active",...placement,subjectId:"subject"};
 const registrationPath=prefix+"student_registrations/reg1";
 rows.set(registrationPath,{...rows.get(registrationPath),...placement});
 rows.set(prefix+"course_offerings/course",course);
 rows.set(prefix+"course_offerings/other-course",{...course,subjectId:"other-subject"});
 rows.set(prefix+"enrollments/own",{...course,personId,registrationId:"reg1",offeringId:"course"});
 rows.set(prefix+"enrollments/other",{...course,personId:"different-person",registrationId:"other-reg",offeringId:"other-course"});
 for(const [path,row] of [["academic_years/year",{name:"School year"}],["terms/term",{name:"Term 1",yearId:"year",programId:"program"}],
  ["academic_programs/program",{name:"Division"}],["sections/section",{name:"Section A",programId:"program"}],["subjects/subject",{name:"Mathematics"}]])
  rows.set(prefix+path,{schoolId,status:"active",...row});
 const own=await demoAdmissionReceipt({db,auth,request:preview});
 const listRequest={...probe,data:{...probe.data,classroom:{action:"list",offeringId:"course",expectedCheckRevision:3}}};
 await assert.rejects(demoAdmissionReceipt({db,auth,request:listRequest}),/not authorized/);
 // Re-open with explicit classroom testing permission.
 await service({...request,data:{action:"set_demo_admission_check",schoolId,mode:"pause",expectedSchoolRevision:2,expectedCheckRevision:3,reason:"Pause before classroom testing."}});
 await service({...request,data:{action:"set_demo_admission_check",schoolId,mode:"open",targetUid,expectedSchoolRevision:2,
  expectedCheckRevision:4,confirmSyntheticOnly:true,allowOwnClasses:true,allowDemoClassroom:true,reason:"Enable student classroom reading."}});
 listRequest.data.classroom.expectedCheckRevision=5;
 const post={schoolId,offeringId:"course",status:"active",authorRole:"teacher",kind:"material",title:"Lesson",body:"Synthetic text",authorName:"Demo teacher",authorUid:"teacher-private",linkUrl:"https://example.test/private"};
 rows.set(prefix+"classroom_posts/visible",post);
 rows.set(prefix+"classroom_posts/other",{...post,offeringId:"other-course"});
 rows.set(prefix+"classroom_posts/archived",{...post,status:"archived"});
 rows.set(prefix+"classroom_posts/student",{...post,authorRole:"student"});
 const feed=await demoAdmissionReceipt({db,auth,request:listRequest});
 assert.deepEqual(feed.classroom.posts,[{postId:"visible",kind:"material",title:"Lesson",body:"Synthetic text",authorName:"Demo teacher",createdAt:null,pinned:false}]);
 assert.equal(feed.classroom.canPublish,false);
 await assert.rejects(demoAdmissionReceipt({db,auth,request:{...listRequest,data:{...listRequest.data,classroom:{...listRequest.data.classroom,offeringId:"other-course"}}}}),/not authorized/);
 await assert.rejects(demoAdmissionReceipt({db,auth,request:{...listRequest,data:{...listRequest.data,classroom:{...listRequest.data.classroom,action:"publish",operationId:"12345678-1234-1234-1234-123456789abc",kind:"material",title:"No",body:"No"}}}}),/Only an assigned/);
 assert.deepEqual(own.classPreview,{readOnly:true,classes:[{offeringId:"course",year:"School year",period:"Term 1",division:"Division",section:"Section A",subject:"Mathematics"}]});
 const scheduledPreview={...preview,data:{...preview.data,includeOwnSchedule:true}};
 const schedulePath=prefix+"class_schedules/course",schedule={...course,offeringId:"course",revision:1,
  meetings:[{day:"wed",startTime:"10:00",endTime:"11:00",room:"Room 2",privateNote:"not returned"},{day:"mon",startTime:"08:00",endTime:"09:00",room:"Room 1"}],updatedByUid:"administrator"};
 assert.deepEqual((await demoAdmissionReceipt({db,auth,request:scheduledPreview})).classPreview.classes[0].schedule,{state:"unscheduled",meetings:[]});
 rows.set(schedulePath,schedule);
 rows.set(prefix+"class_schedules/other-course",{...schedule,offeringId:"other-course",meetings:[{day:"tue",startTime:"10:00",endTime:"11:00",room:"Unrelated"}]});
 const scheduleReceipt=await demoAdmissionReceipt({db,auth,request:scheduledPreview});
 assert.equal(scheduleReceipt.classPreview.classes.length,1);
 assert.deepEqual(scheduleReceipt.classPreview.classes[0].schedule,{state:"scheduled",meetings:[{day:"mon",startTime:"08:00",endTime:"09:00",room:"Room 1"},{day:"wed",startTime:"10:00",endTime:"11:00",room:"Room 2"}]});
 assert.equal((await demoAdmissionReceipt({db,auth,request:preview})).classPreview.classes[0].schedule,undefined);
 for(const changed of [{...schedule,schoolId:"other-school"},{...schedule,offeringId:"other-course"},
  {...schedule,termId:"other-term"},{...schedule,meetings:[{day:"sun",startTime:"08:00",endTime:"09:00",room:"Private"}]},
  {...schedule,meetings:[{day:"mon",startTime:"09:00",endTime:"08:00",room:"Private"}]},
  {...schedule,meetings:[{day:"mon",startTime:"08:00",endTime:"10:00",room:"Private"},{day:"mon",startTime:"09:00",endTime:"11:00",room:"Private"}]},
  {...schedule,meetings:Array.from({length:19},()=>schedule.meetings[0])}]){
  rows.set(schedulePath,changed);
  assert.deepEqual((await demoAdmissionReceipt({db,auth,request:scheduledPreview})).classPreview.classes[0].schedule,{state:"review_required",meetings:[]});
 }
 rows.set(schedulePath,{...schedule,status:"archived"});
 assert.deepEqual((await demoAdmissionReceipt({db,auth,request:scheduledPreview})).classPreview.classes[0].schedule,{state:"unscheduled",meetings:[]});
 rows.set(schedulePath,schedule);
 await assert.rejects(demoAdmissionReceipt({db,auth,request:{...probe,data:{...probe.data,includeOwnSchedule:true}}}),/own-class preview/);
 const enrollmentPath=prefix+"enrollments/own",ownEnrollment=rows.get(enrollmentPath);
 rows.set(enrollmentPath,{...ownEnrollment,registrationId:"other-reg"});
 await assert.rejects(demoAdmissionReceipt({db,auth,request:preview}),/Class relationships/);
 rows.set(enrollmentPath,ownEnrollment);
 rows.set(prefix+"subjects/subject",{schoolId:"other-school",status:"active",name:"Private"});
 await assert.rejects(demoAdmissionReceipt({db,auth,request:preview}),/Class relationships/);
 rows.set(prefix+"subjects/subject",{schoolId,status:"active",name:"Mathematics"});
 await assert.rejects(getSchoolContext({db,request:probe,schoolId,roles:["student"]}),/reserved/);
 const regPath=prefix+"student_registrations/reg1",current=rows.get(regPath);
 for(const change of [{...current,status:"ended"},{...current,accountLinked:false},{...current,accountResponsibility:"guardian"},
  {...current,studentEmailRequired:false},{...current,schoolId:"other-school"}]){
  rows.set(regPath,change);
  await assert.rejects(demoAdmissionReceipt({db,auth,request:probe}),/requires review/);
 }
 rows.set(regPath,current);
 rows.set(prefix+"student_registrations/reg2",{...current});
 await assert.rejects(demoAdmissionReceipt({db,auth,request:probe}),/requires review/);
 rows.delete(prefix+"student_registrations/reg2");
 assert.equal((await demoAdmissionReceipt({db,auth,request:probe})).status,"verified");
 // A changed membership or person revision invalidates the exact window binding.
 const personPath=prefix+"people/"+personId,linked=rows.get(personPath);
 rows.set(personPath,{...linked,revision:linked.revision+1});
 await assert.rejects(demoAdmissionReceipt({db,auth,request:probe}),/No current/);
 rows.set(personPath,linked);
});

test("bulk student login preparation reviews every registration before writes, preserves plus aliases and stops after uncertainty",async()=>{
 const {normalizeDemoStudentBatch,prepareDemoStudentBatch}=await import("../js/core/demo-student-batch.mjs");
 const people=[{personId:"p1",personRevision:2,displayName:"Student A",state:"review_email"},{personId:"p2",personRevision:1,displayName:"Student B",state:"review_email"},{personId:"p3",personRevision:1,displayName:"Student C",state:"review_email"}];
 const inputs=people.map((row,i)=>({personId:row.personId,email:"Demo+"+i+"@example.test",confirmSyntheticOnly:true}));
 const rows=normalizeDemoStudentBatch(inputs,people);
 assert.equal(rows[0].email,"demo+0@example.test");
 assert.throws(()=>normalizeDemoStudentBatch([inputs[0],{...inputs[1],email:inputs[0].email}],people),/unique/);
 assert.throws(()=>normalizeDemoStudentBatch([{...inputs[0],confirmSyntheticOnly:false}],people),/synthetic/);
 const events=[];
 const options={checkScope:()=>{},review:async row=>{events.push("review:"+row.personId);return row.personId==="p3"?"verified_login":"missing_login";},
  confirmCreate:async missing=>{assert.equal(missing.length,2);events.push("confirm");return true;},
  createLogin:async row=>{events.push("create:"+row.personId);return {uid:row.personId,email:row.email,disabled:false};},
  sendSetup:async row=>{events.push("email:"+row.personId);if(row.personId==="p1")throw Error("Delivery request failed");}};
 const failed=await prepareDemoStudentBatch(rows,options);
 assert.equal(failed.stopped,true);
 assert.deepEqual(events,["review:p1","review:p2","review:p3","confirm","review:p1","create:p1","email:p1"]);
 assert.equal(failed.results[0].state,"email_unconfirmed");assert.equal(failed.results[0].loginConfirmed,true);
 assert.equal(failed.results[1].state,"missing_login");assert.equal(failed.results[2].state,"verified_login");
 const blocked=await prepareDemoStudentBatch(rows,{...options,review:async row=>row.personId==="p2"?"identity_review":"missing_login",confirmCreate:()=>{throw Error("Unexpected creation");}});
 assert.equal(blocked.stopped,true);
 const cancelled=await prepareDemoStudentBatch(rows,{...options,confirmCreate:()=>false});
 assert.equal(cancelled.cancelled,true);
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
 assert.equal(listed.candidates[0].loginState,"verified");
 assert.equal(listed.stagingAuthority,"explicit_active");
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


test("staff staging consumes only an exact current reservation and keeps membership suspended",async()=>{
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
 assert.equal(listed.candidates[0].loginState,"verified");
 assert.equal(listed.stagingAuthority,"explicit_active");

 const staging={...input,action:"stage_demo_staff_candidate"};
 const original=rows.get(testPath);
 rows.set(testPath,{...original,status:"retired"});
 await assert.rejects(service(request(staging)),/Reserve the exact current/);
 rows.set(testPath,{...original,schoolId:"real-school"});
 await assert.rejects(service(request(staging)),/Reserve the exact current/);
 rows.set(testPath,original);
 rows.set("schools/real-school/invitations/competing",{email});
 await assert.rejects(service(request(staging)),/reconciliation/);
 rows.delete("schools/real-school/invitations/competing");
 const staged=await service(request(staging));
 assert.equal(staged.status,"staged");assert.equal(staged.accessEnabled,false);
 assert.equal(rows.get(testPath).staged,true);assert.equal(rows.get(testPath).revision,2);
 assert.equal(rows.get(prefix+"memberships/"+uid).status,"suspended");
 assert.equal(rows.get(prefix+"people/"+personId).authUid,uid);
 assert.equal(rows.get(invitePath).status,"demo_staged");
 assert.equal(rows.get("platform_users/"+uid+"/memberships/"+schoolId).status,"suspended");
 await assert.rejects(getSchoolContext({db,request:request({},uid,email),schoolId,allowDraftAdmin:true}),/reserved/);
 const {demoAdmissionReceipt}=require("../functions/tenant-access.js");
 const check={action:"set_demo_admission_check",schoolId,mode:"open",targetUid:uid,expectedSchoolRevision:2,expectedCheckRevision:0,confirmSyntheticOnly:true,allowOwnClasses:true,allowDemoClassroom:true,reason:"Verify exact staged demo login."};
 const probe=request({schoolId,demoAdmissionCheck:true},uid,email);
 await assert.rejects(demoAdmissionReceipt({db,auth,request:probe}),/No current/);
 const opened=await service(request(check));assert.equal(opened.status,"open");assert.equal(opened.accessEnabled,false);
 const receipt=await demoAdmissionReceipt({db,auth,request:probe});assert.equal(receipt.role,"teacher");assert.equal(receipt.accessEnabled,false);
 const ownPreview=request({schoolId,demoAdmissionCheck:true,includeOwnClasses:true},uid,email);
 const course={schoolId,status:"active",yearId:"year",termId:"term",programId:"program",sectionId:"section",subjectId:"subject"};
 rows.set(prefix+"course_offerings/course",course);
 rows.set(prefix+"course_offerings/other-course",{...course,subjectId:"other-subject"});
 rows.set(prefix+"staff_assignments/own",{...course,teacherUid:uid,offeringId:"course"});
 rows.set(prefix+"staff_assignments/other",{...course,teacherUid:"another-teacher",offeringId:"other-course"});
 for(const [path,row] of [["academic_years/year",{name:"School year"}],["terms/term",{name:"Term 1",yearId:"year",programId:"program"}],
  ["academic_programs/program",{name:"Division"}],["sections/section",{name:"Section A",programId:"program"}],["subjects/subject",{name:"Science"}]])
  rows.set(prefix+path,{schoolId,status:"active",...row});
 const preview=await demoAdmissionReceipt({db,auth,request:ownPreview});
 assert.deepEqual(preview.classPreview,{readOnly:true,classes:[{offeringId:"course",year:"School year",period:"Term 1",division:"Division",section:"Section A",subject:"Science"}]});
 const timetableRequest=request({schoolId,demoAdmissionCheck:true,includeOwnClasses:true,includeOwnSchedule:true},uid,email);
 rows.set(prefix+"class_schedules/course",{...course,offeringId:"course",meetings:[{day:"fri",startTime:"07:30",endTime:"08:30",room:"Laboratory"}]});
 assert.deepEqual((await demoAdmissionReceipt({db,auth,request:timetableRequest})).classPreview.classes[0].schedule,{state:"scheduled",meetings:[{day:"fri",startTime:"07:30",endTime:"08:30",room:"Laboratory"}]});
 const classroomRequest=input=>request({schoolId,demoAdmissionCheck:true,classroom:{offeringId:"course",expectedCheckRevision:1,...input}},uid,email);
 const publication={action:"publish",kind:"announcement",title:"Synthetic announcement",body:"Text for this class",operationId:"12345678-1234-1234-1234-123456789abc"};
 const saved=await demoAdmissionReceipt({db,auth,request:classroomRequest(publication)});
 assert.equal(saved.classroom.publication.status,"active");assert.equal(saved.classroom.publication.alreadyPublished,false);
 const postPath=prefix+"classroom_posts/"+saved.classroom.publication.postId;
 assert.equal(rows.get(postPath).authorUid,uid);assert.equal(rows.get(postPath).authorPersonId,personId);assert.equal(rows.get(postPath).offeringId,"course");
 assert.equal((await demoAdmissionReceipt({db,auth,request:classroomRequest(publication)})).classroom.publication.alreadyPublished,true);
 await assert.rejects(demoAdmissionReceipt({db,auth,request:classroomRequest({...publication,body:"Different"})}),/already been used/);
 await assert.rejects(demoAdmissionReceipt({db,auth,request:classroomRequest({...publication,offeringId:"other-course"})}),/not authorized/);
 assert.equal((await demoAdmissionReceipt({db,auth,request:classroomRequest({action:"list"})})).classroom.posts[0].title,"Synthetic announcement");
 assert.equal([...rows.values()].filter(row=>row.action==="demo_classroom_text_published").length,1);
 const grantPath=prefix+"staff_assignments/own",grant=rows.get(grantPath);
 rows.set(grantPath,{...grant,status:"ended"});
 assert.deepEqual((await demoAdmissionReceipt({db,auth,request:ownPreview})).classPreview.classes,[]);
 assert.deepEqual((await demoAdmissionReceipt({db,auth,request:timetableRequest})).classPreview.classes,[]);
 await assert.rejects(demoAdmissionReceipt({db,auth,request:classroomRequest(publication)}),/not authorized/);
 rows.set(grantPath,{...grant,schoolId:"other-school"});
 await assert.rejects(demoAdmissionReceipt({db,auth,request:ownPreview}),/Class relationships/);
 rows.set(grantPath,grant);
 // The signed token is unchanged throughout these live account changes.
 const liveLookup=auth.getUser;
 for(const replacement of [{...account,disabled:true},{...account,emailVerified:false},{...account,email:"changed@example.test"},{...account,uid:"other"},null]){
  auth.getUser=async()=>replacement;
  await assert.rejects(demoAdmissionReceipt({db,auth,request:probe}),/requires review/);
 }
 auth.getUser=async()=>{throw Object.assign(Error("missing"),{code:"auth/user-not-found"});};
 await assert.rejects(demoAdmissionReceipt({db,auth,request:probe}),/requires review/);
 auth.getUser=liveLookup;
 await assert.rejects(demoAdmissionReceipt({db,auth,request:request({schoolId},uid,"wrong@example.test")}),/requires review/);
 await assert.rejects(demoAdmissionReceipt({db,auth,request:probe,now:opened.expiresAt}),/No current/);
 await assert.rejects(demoAdmissionReceipt({db,auth,request:request({schoolId},"other",email)}),/No current/);
 await assert.rejects(service(request(check)),/changed/);
 const paused=await service(request({...check,mode:"pause",expectedCheckRevision:1}));assert.equal(paused.status,"paused");
 await assert.rejects(demoAdmissionReceipt({db,auth,request:ownPreview}),/No current/);
 await assert.rejects(demoAdmissionReceipt({db,auth,request:timetableRequest}),/No current/);
 await assert.rejects(demoAdmissionReceipt({db,auth,request:classroomRequest(publication)}),/No current/);
 await assert.rejects(demoAdmissionReceipt({db,auth,request:probe}),/No current/);
 // Group verification: seed a second independently bound synthetic identity
 // using the same canonical staged records, then exercise the owner transaction.
 const uid2="demo-login-two",person2="p2",email2="demo+teacher2@example.test";
 const invite2=createHash("sha256").update("teacher\0"+email2).digest("hex").slice(0,48);
 const account2={...account,uid:uid2,email:email2};
 const r1=rows.get(testPath),m1=rows.get(prefix+"memberships/"+uid),i1=rows.get("platform_users/"+uid+"/memberships/"+schoolId),p1=rows.get(prefix+"people/"+personId),v1=rows.get(invitePath);
 rows.set("platform_test_accounts/"+uid2,{...r1,uid:uid2,personId:person2,emailHash:rosterEmailHash(email2),invitationId:invite2});
 rows.set(prefix+"memberships/"+uid2,{...m1,personId:person2,demoPreparation:{...m1.demoPreparation,personId:person2,invitationId:invite2}});
 rows.set("platform_users/"+uid2+"/memberships/"+schoolId,{...i1,demoPreparation:{...i1.demoPreparation,personId:person2,invitationId:invite2}});
 rows.set(prefix+"people/"+person2,{...p1,authUid:uid2});
 rows.set(prefix+"invitations/"+invite2,{...v1,personId:person2,email:email2,stagedUid:uid2,
  demoAdmissionReview:{...v1.demoAdmissionReview,uid:uid2,personId:person2}});
 const {targetUid,...baseCheck}=check;
 const batch={...baseCheck,targetUids:[uid,uid2],durationMinutes:60,expectedCheckRevision:2};
 const schoolPath="platform_schools/"+schoolId;
 const prior=rows.get(schoolPath).demoAdmissionCheck;
 await assert.rejects(service(request({...batch,targetUids:[uid,uid]})),/distinct/);
 await assert.rejects(service(request({...batch,durationMinutes:30})),/duration/);
 await assert.rejects(service(request({...batch,targetUids:Array.from({length:25},(_,i)=>"user-"+i)})),/1–24/);
 auth.getUser=async target=>target===uid2?{...account2,disabled:true}:account;
 await assert.rejects(service(request(batch)),/enabled verified/);
 assert.deepEqual(rows.get(schoolPath).demoAdmissionCheck,prior);
 auth.getUser=async target=>target===uid2?account2:account;
 const openedBatch=await service(request(batch));
 assert.equal(openedBatch.accountCount,2);assert.equal(openedBatch.durationMinutes,60);
 const second=request({schoolId,demoAdmissionCheck:true},uid2,email2);
 assert.equal((await demoAdmissionReceipt({db,auth,request:probe})).role,"teacher");
 assert.equal((await demoAdmissionReceipt({db,auth,request:second})).role,"teacher");
 await assert.rejects(getSchoolContext({db,request:second,schoolId,roles:["teacher"]}),/reserved/);
 const unchangedSecond=JSON.stringify(rows.get(prefix+"memberships/"+uid2));
 const removed=await service(request({...baseCheck,mode:"revoke",targetUid:uid2,expectedCheckRevision:3}));
 assert.equal(removed.status,"open");assert.equal(removed.accountCount,1);assert.equal(removed.expiresAt,openedBatch.expiresAt);
 assert.equal(JSON.stringify(rows.get(prefix+"memberships/"+uid2)),unchangedSecond);
 await assert.rejects(demoAdmissionReceipt({db,auth,request:second}),/No current/);
 assert.equal((await demoAdmissionReceipt({db,auth,request:probe})).status,"verified");
 await assert.rejects(service(request({...baseCheck,mode:"revoke",targetUid:uid2,expectedCheckRevision:3})),/changed/);
 await service(request({...baseCheck,mode:"pause",expectedCheckRevision:4}));
 const ongoing={...batch,expectedCheckRevision:5,durationMinutes:0,persistent:true,confirmPersistent:true};
 await assert.rejects(service(request({...ongoing,confirmPersistent:false})),/Explicitly confirm/);
 await assert.rejects(service(request({...ongoing,persistent:false})),/duration/);
 await assert.rejects(service(request({...ongoing,allowOwnClasses:false})),/Classroom testing requires explicit own-class access/);
 await assert.rejects(service(request({...ongoing,allowOwnClasses:false,allowDemoClassroom:false})),/Explicitly confirm/);
 const enabled=await service(request(ongoing));
 assert.equal(enabled.persistent,true);assert.equal(enabled.expiresAt,0);assert.equal(enabled.accountCount,2);
 const later=Date.now()+24*60*60000;
 const lease=await demoAdmissionReceipt({db,auth,request:probe,now:later});
 assert.equal(lease.persistent,true);assert.equal(lease.validUntil,later+120000);assert.equal(lease.accessEnabled,false);
 assert.equal((await demoAdmissionReceipt({db,auth,request:second,now:later})).status,"verified");
 await assert.rejects(getSchoolContext({db,request:probe,schoolId,roles:["teacher"]}),/reserved/);
 await assert.rejects(service(request({...ongoing,expectedCheckRevision:6})),/Pause the current/);
 const ongoingRemoval=await service(request({...baseCheck,mode:"revoke",targetUid:uid2,expectedCheckRevision:6}));
 assert.equal(ongoingRemoval.persistent,true);assert.equal(ongoingRemoval.accountCount,1);assert.equal(ongoingRemoval.allowDemoClassroom,true);
 const currentClassroom=classroomRequest({action:"list",expectedCheckRevision:7});
 assert.equal((await demoAdmissionReceipt({db,auth,request:currentClassroom})).classroom.canPublish,true);
 await assert.rejects(demoAdmissionReceipt({db,auth,request:classroomRequest({action:"list",expectedCheckRevision:6})}),/not authorized/);
 await assert.rejects(demoAdmissionReceipt({db,auth,request:second,now:later}),/No current/);
 const pausedOngoing=await service(request({...baseCheck,mode:"pause",expectedCheckRevision:7}));
 assert.equal(pausedOngoing.persistent,false);assert.equal(pausedOngoing.accountCount,0);assert.equal(pausedOngoing.allowDemoClassroom,false);
 await assert.rejects(demoAdmissionReceipt({db,auth,request:currentClassroom}),/No current/);
 await assert.rejects(demoAdmissionReceipt({db,auth,request:probe,now:later}),/No current/);
 await service(request({...ongoing,targetUids:[uid],expectedCheckRevision:8}));
 const users=createPlatformUserService({db,auth}),retire={action:"retire_demo_reservation",uid,schoolId,expectedRevision:2,confirmKeepRestricted:true,confirmPreserveSchoolRecords:true,reason:"Quarantine incorrect staged synthetic identity."};
 const memberPath=prefix+"memberships/"+uid,indexPath="platform_users/"+uid+"/memberships/"+schoolId,personPath=prefix+"people/"+personId;
 const before=[memberPath,indexPath,personPath,invitePath].map(path=>[path,JSON.stringify(rows.get(path))]);
 await assert.rejects(users(request({...retire,confirmPreserveSchoolRecords:false})),/Confirm preservation/);
 const pointer=rows.get(indexPath);rows.set(indexPath,{...pointer,status:"active"});
 await assert.rejects(users(request(retire)),/reconciliation/);rows.set(indexPath,pointer);
 await assert.rejects(users(request({...retire,expectedRevision:1})),/changed/);
 const retired=await users(request(retire));
 assert.equal(retired.status,"retired");assert.equal(retired.schoolRecordsPreserved,true);assert.equal(retired.ordinaryAccessRestricted,true);
 assert.equal(rows.get(testPath).revision,3);assert.equal(rows.get(testPath).staged,true);
 for(const [path,value] of before)assert.equal(JSON.stringify(rows.get(path)),value);
 assert.ok([...rows.values()].some(row=>row.action==="demo_staged_identity_quarantined"&&row.targetUid===uid));
 await assert.rejects(demoAdmissionReceipt({db,auth,request:probe}),/requires review/);
 await assert.rejects(users(request(retire)),/changed/);
 await assert.rejects(getSchoolContext({db,request:request({},uid,email),schoolId,allowDraftAdmin:true}),/reserved/);
});

test("demo home routing remains a navigation hint, never an ordinary role grant",async()=>{
 const {demoHomeDestination,sessionDestination}=await import("../js/core/session-destination-v4-pilot.mjs");
 const access={demoReserved:true,demoEntry:{schoolId:"demo-one",role:"teacher"}};
 assert.equal(demoHomeDestination(access),"teacher-home.html?mode=demo&schoolId=demo-one");
 assert.equal(sessionDestination("platform-operations.html",access),"teacher-home.html?mode=demo&schoolId=demo-one");
 assert.equal(demoHomeDestination({...access,demoEntry:{schoolId:"demo-one",role:"student"}}),"student-home.html?mode=demo&schoolId=demo-one");
 assert.equal(demoHomeDestination({...access,demoEntry:{schoolId:"demo-one",role:null}}),"join-school.html?mode=demo-check&schoolId=demo-one");
 assert.equal(demoHomeDestination({...access,demoEntry:{schoolId:"../other",role:"teacher"}}),"join-school.html?mode=demo-check");
 assert.equal(demoHomeDestination({demoReserved:false,demoEntry:access.demoEntry}),"");
 const {readFileSync}=require("node:fs");
 for(const page of ["teacher-home.html","student-home.html"]){
  const html=readFileSync(new URL("../"+page,import.meta.url),"utf8");
  const template=html.match(/<template id="role-home-standard-scripts">([\s\S]*?)<\/template>/)?.[1];
  assert.ok(template?.includes("auth-guard-v4-pilot.js"));
  assert.ok(template?.includes("home-workspace.mjs"));
  assert.ok(!html.replace(template,"").includes('src="js/core/auth-guard-v4-pilot.js'));
  assert.match(html,/role-home-entry\.mjs/);
 }
 const {demoNavigationHint}=require("../functions/tenant-access.js");
 const rows=new Map([["u",{uid:"u",kind:"demo",status:"reserved",staged:true,schoolId:"demo-one",role:"student"}]]);
 const db={doc:path=>({get:async()=>({exists:rows.has(path.split("/").pop()),data:()=>rows.get(path.split("/").pop())})})};
 const request={auth:{uid:"u",token:{email_verified:true,email:"test@example.test"}}};
 assert.deepEqual(await demoNavigationHint({db,request}),{schoolId:"demo-one",role:"student"});
 rows.get("u").status="retired";
 assert.deepEqual(await demoNavigationHint({db,request}),{schoolId:"demo-one",role:null});
 rows.get("u").uid="different";
 assert.deepEqual(await demoNavigationHint({db,request}),{schoolId:null,role:null});
 rows.clear();assert.equal(await demoNavigationHint({db,request}),null);
});

test("shared report, help and accessibility initialization works before and after DOM readiness",()=>{
 const {readFileSync}=require("node:fs"),{runInNewContext}=require("node:vm");
 const source=readFileSync(new URL("../js/core/adminerva-loader.js",import.meta.url),"utf8");
 const start=source.indexOf("function mountAdminervaReportAndHelp(){"),end=source.indexOf("// GLOBAL LOADER FUNCTIONS",start);
 assert.ok(start>=0&&end>start);
 const block=source.slice(start,end);
 // Replace only the dynamic import in this isolated DOM fixture; track that
 // the actual initializer requests help and binds the actual report dialog.
 const executable=block.replace(/import\("\.\.\/help\/page-help\.mjs\?v=[^"]+"\)/,"loadHelp()");
 assert.notEqual(executable,block);
 for(const readyState of ["loading","interactive","complete"]){
  const nodes=new Map(),listeners=new Map(),calls={reports:0,help:0};
  const main={id:"",setAttribute(){}};
  const document={
   readyState,getElementById:id=>nodes.get(id)||null,
   createElement:()=>({}),querySelector:()=>main,
   head:{append:node=>nodes.set(node.id,node)},
   body:{insertAdjacentHTML:(_position,html)=>{assert.match(html,/id="bug-modal"/);nodes.set("bug-modal",{});},
    prepend:node=>nodes.set(node.id,node)},
   addEventListener:(event,fn,options)=>{assert.equal(event,"DOMContentLoaded");assert.equal(options.once,true);listeners.set(event,fn);}
  };
  const context={document,updateLoadingStatus(){},bindBugReporterLogic(){calls.reports++;},loadHelp(){calls.help++;return {then(){return {catch(){}};}};}};
  runInNewContext(executable,context);
  if(readyState==="loading"){assert.equal(calls.reports,0);listeners.get("DOMContentLoaded")();}
  assert.equal(calls.reports,1);assert.equal(calls.help,1);
  assert.ok(nodes.has("bug-modal"));assert.equal(nodes.get("av-skip-link").href,"#av-main-content");
  runInNewContext("mountAdminervaReportAndHelp()",context);
  assert.equal(calls.reports,1);assert.equal(calls.help,1);
 }
});

test("persistent demo policy requires an explicit consistent sentinel",()=>{
 const {demoWindowIsOpen}=require("../functions/tenant-access.js");
 assert.equal(demoWindowIsOpen({status:"open",persistent:true,durationMinutes:0,expiresAt:0}),true);
 assert.equal(demoWindowIsOpen({status:"paused",persistent:true,durationMinutes:0,expiresAt:0}),false);
 assert.throws(()=>demoWindowIsOpen({status:"open",durationMinutes:0,expiresAt:0}),/duration/);
 assert.throws(()=>demoWindowIsOpen({status:"open",persistent:true,durationMinutes:15,expiresAt:0}),/duration/);
 assert.throws(()=>demoWindowIsOpen({status:"open",persistent:true,durationMinutes:0,expiresAt:100}),/duration/);
 assert.equal(demoWindowIsOpen({status:"open",durationMinutes:15,expiresAt:100},101),false);
});

test("guided staff staging reuses canonical revision receipts and stops on uncertainty",async()=>{
 const {stageDemoStaffSelection}=await import("../js/core/demo-staff-stage.mjs");
 const first={personId:"p1",invitationId:"i1",email:"demo+t1@example.test",role:"teacher",personRevision:1,invitationRevision:1,reviewed:false,reservationState:"none",loginState:"verified"};
 const second={...first,personId:"p2",invitationId:"i2",email:"demo+t2@example.test"};
 const run=async fail=>{
  let candidates=[{...first},{...second}],actions=[];
  const outcome=await stageDemoStaffSelection([first,second],{schoolId:"demo",schoolRevision:1,reason:"Synthetic demo setup",checkScope(){},
   readCandidates:async()=>({schoolId:"demo",schoolRevision:1,accessEnabled:false,stagingAuthority:"explicit_active",candidates:candidates.map(row=>({...row}))}),
   execute:async(action,payload)=>{
    actions.push(action+":"+payload.personId);
    const row=candidates.find(row=>row.personId===payload.personId);
    assert.equal(payload.expectedInvitationRevision,row.invitationRevision);assert.equal(payload.confirmSyntheticOnly,true);
    if(fail&&action==="reserve_demo_staff_identity")throw Error("uncertain");
    if(action==="record_demo_staff_candidate"){row.reviewed=true;row.invitationRevision++;}
    if(action==="reserve_demo_staff_identity")row.reservationState="reserved";
    if(action==="stage_demo_staff_candidate"){row.invitationRevision++;candidates=candidates.filter(item=>item!==row);}
    return {schoolId:"demo",invitationId:row.invitationId,revision:row.invitationRevision,status:action==="stage_demo_staff_candidate"?"staged":action==="reserve_demo_staff_identity"?"reserved_only":"prepared_only",accessEnabled:false};
   }});
  return {outcome,actions};
 };
 const ok=await run(false);assert.deepEqual(ok.outcome.results.map(row=>row.state),["staged","staged"]);assert.equal(ok.actions.length,6);
 const failed=await run(true);assert.deepEqual(failed.outcome.results.map(row=>row.state),["unconfirmed","not_started"]);assert.equal(failed.actions.length,2);
 const stale=await stageDemoStaffSelection([first],{schoolId:"demo",schoolRevision:1,reason:"Synthetic demo setup",checkScope(){},readCandidates:async()=>({schoolId:"demo",schoolRevision:1,accessEnabled:false,stagingAuthority:"explicit_active",candidates:[{...first,invitationRevision:2}]}),execute:()=>assert.fail("Stale candidate must not write")});
 assert.equal(stale.results[0].state,"review_required");
});

test("student staging reviews every selected registration before explicit confirmation, skips ineligible and stops on uncertainty",async()=>{
 const {stageDemoStudentBatch}=await import("../js/core/demo-student-batch.mjs");
 const rows=["a","b","c"].map(personId=>({personId,email:personId+"@example.test",expectedPersonRevision:1,confirmSyntheticOnly:true}));
 const run=async({fail=false,cancel=false,unavailable=false}={})=>{
  const calls=[];
  const result=await stageDemoStudentBatch(rows,{checkScope(){},review:async row=>{calls.push("review:"+row.personId);return row.personId==="a"?(unavailable?"unavailable":"email_unverified"):"verified_login";},
   confirmStage:async eligible=>{calls.push("confirm:"+eligible.map(row=>row.personId).join(","));return !cancel;},
   stage:async row=>{calls.push("stage:"+row.personId);if(fail)throw Error("uncertain");return {state:"staged",personId:row.personId,personRevision:2,accessEnabled:false};}});
  return {calls,result};
 };
 const ok=await run();assert.deepEqual(ok.calls,["review:a","review:b","review:c","confirm:b,c","review:b","stage:b","review:c","stage:c"]);
 assert.deepEqual(ok.result.results.map(row=>row.state),["email_unverified","staged","staged"]);
 const failed=await run({fail:true});assert.deepEqual(failed.result.results.map(row=>row.state),["email_unverified","stage_unconfirmed","verified_login"]);assert.equal(failed.calls.includes("stage:c"),false);
 for(const options of [{cancel:true},{unavailable:true}])assert.equal((await run(options)).calls.some(value=>value.startsWith("stage:")),false);
});

test("synthetic staff staging has one explicit selection confirmation and a fixed audit purpose",async()=>{
 const {readFileSync}=await import("node:fs");
 const section=readFileSync(new URL("../js/core/demo-staff-preparation-view.mjs",import.meta.url),"utf8");
 const registry=readFileSync(new URL("../js/core/owner-school-registry.mjs",import.meta.url),"utf8");
 const people=readFileSync(new URL("../js/school-admin/people-access.mjs",import.meta.url),"utf8");
 assert.match(registry,/renderDemoStaffPreparation\(\{/);
 assert.match(people,/renderDemoStaffPreparation\(\{/);
 assert.ok(section.includes("stageDemoStaffSelection(items"));
 assert.match(section,/!confirmInput\.checked\|\|!form\.reportValidity\(\)/);
 assert.match(section,/confirmInput\.checked=false;syncSelection\(\)/);
 assert.match(section,/reason:"Review and stage selected verified synthetic staff identities for demo-only access\."/);
 assert.doesNotMatch(section,/\bconfirm\(/);
 assert.doesNotMatch(section,/Synthetic-only staging reason/);
});

test("compact school registry directly returns between selected institution and directory",async()=>{
 const {readFileSync}=await import("node:fs");
 const client=readFileSync(new URL("../js/core/owner-school-registry.mjs",import.meta.url),"utf8");
 const page=readFileSync(new URL("../owner-schools.html",import.meta.url),"utf8");
 assert.match(page,/id="owner-current" tabindex="-1"/);
 assert.match(page,/id="owner-open-selected"[^>]*hidden/);
 assert.match(page,/id="owner-return-directory"/);
 assert.match(client,/registryReady&&selected&&!actions.hidden\)byId\("owner-current"\)\.focus\(\)/);
 assert.match(client,/registryReady\)byId\("owner-school-search"\)\.focus\(\)/);
 assert.match(client,/byId\("owner-open-selected"\)\.hidden=!selected/);
});

test("demo staff login readiness distinguishes verified, unverified, disabled, absent and unavailable",async()=>{
 const {demoStaffLoginReadiness,explicitDemoStaffGrant}=require("../functions/platform-schools.js");
 const email="teacher@example.test",account={uid:"u",email,disabled:false,emailVerified:true};
 for(const [value,state] of [[account,"verified"],[{...account,emailVerified:false},"email_unverified"],[{...account,disabled:true},"disabled"],[{...account,email:"wrong@example.test"},"unavailable"]]){
   assert.equal(await demoStaffLoginReadiness({getUserByEmail:async()=>value},email),state);
 }
 for(const [code,state] of [["auth/user-not-found","missing_login"],["auth/internal-error","unavailable"]]){
   assert.equal(await demoStaffLoginReadiness({getUserByEmail:async()=>{throw Object.assign(Error(),{code});}},email),state);
 }
 assert.equal(explicitDemoStaffGrant({exists:false}),false);
 assert.equal(explicitDemoStaffGrant({exists:true,data:()=>({role:"platform_admin",status:"archived"})}),false);
 assert.equal(explicitDemoStaffGrant({exists:true,data:()=>({role:"platform_admin",status:"active"})}),true);
});
test("staff staging fails closed on missing authority or unverified identity before any mutation",async()=>{
 const {stageDemoStaffSelection}=await import("../js/core/demo-staff-stage.mjs");
 const item={personId:"p",invitationId:"i",email:"teacher@example.test",role:"teacher",personRevision:1,invitationRevision:1,reviewed:false,reservationState:"none",loginState:"verified"};
 for(const [stagingAuthority,loginState,expected] of [["explicit_grant_required","verified","unconfirmed"],[undefined,"verified","unconfirmed"],["explicit_active","email_unverified","review_required"],["explicit_active","unavailable","review_required"]]){
  const out=await stageDemoStaffSelection([item],{schoolId:"demo",schoolRevision:2,reason:"Synthetic teacher setup",checkScope(){},readCandidates:async()=>({schoolId:"demo",schoolRevision:2,accessEnabled:false,stagingAuthority,candidates:[{...item,loginState}]}),execute:()=>assert.fail("Ineligible candidate must not write")});
  assert.equal(out.results[0].state,expected);
 }
});

test("staff staging reports exact domain blockers without treating unknown errors as confirmed",()=>{
 const {demoStaffBlockedReceipt}=require("../functions/platform-schools.js");
 const {TenantAccessError}=require("../functions/tenant-access.js");
 const input={reportBlocked:true,expectedInvitationRevision:4},scope={schoolId:"demo",invitationId:"i",action:"reserve_demo_staff_identity"};
 assert.deepEqual(demoStaffBlockedReceipt(new TenantAccessError("failed-precondition","Existing legacy request requires reconciliation."),input,scope),{...scope,revision:4,status:"blocked",blocker:"legacy_request",accessEnabled:false});
 for(const error of [new Error("Existing legacy request requires reconciliation."),new TenantAccessError("permission-denied","Existing legacy request requires reconciliation."),new TenantAccessError("failed-precondition","Unknown condition")])
  assert.equal(demoStaffBlockedReceipt(error,input,scope),null);
 assert.equal(demoStaffBlockedReceipt(new TenantAccessError("failed-precondition","Existing legacy request requires reconciliation."),{...input,reportBlocked:false},scope),null);
});
test("confirmed candidate blocker continues other staff; malformed or uncertain receipt stops",async()=>{
 const {stageDemoStaffSelection}=await import("../js/core/demo-staff-stage.mjs");
 const first={personId:"p1",invitationId:"i1",displayName:"First",email:"first@example.test",role:"teacher",personRevision:1,invitationRevision:1,reviewed:true,reservationState:"none",loginState:"verified"};
 const second={...first,personId:"p2",invitationId:"i2",displayName:"Second",email:"second@example.test",reservationState:"reserved"};
 for(const mode of ["blocked","malformed","unknown"]){
  const calls=[];
  const out=await stageDemoStaffSelection([first,second],{schoolId:"demo",schoolRevision:1,reason:"Synthetic staff staging",checkScope(){},readCandidates:async()=>({schoolId:"demo",schoolRevision:1,accessEnabled:false,stagingAuthority:"explicit_active",candidates:[first,second]}),execute:async(action,payload)=>{
   calls.push(payload.personId);
   if(payload.personId==="p1"){
    if(mode==="unknown")throw Object.assign(Error("timeout"),{code:"functions/unavailable"});
    return {schoolId:"demo",invitationId:"i1",revision:1,action,status:"blocked",blocker:mode==="blocked"?"legacy_request":"unrecognized",accessEnabled:false};
   }
   return {schoolId:"demo",invitationId:"i2",revision:2,status:"staged",accessEnabled:false};
  }});
  assert.deepEqual(calls,mode==="blocked"?["p1","p2"]:["p1"]);
  assert.equal(out.results[0].state,mode==="blocked"?"blocked":"unconfirmed");
  assert.equal(out.results[0].phase,"reserve identity");
  assert.equal(out.results[1].state,mode==="blocked"?"staged":"not_started");
  assert.equal(out.stopped,mode!=="blocked");
 }
});

test("one-step demo staff preparation commits the complete restricted binding or nothing",async()=>{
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

 const complete={...input,action:"complete_demo_staff_candidate",reportBlocked:true};
 delete invitation.demoAdmissionReview;
 await assert.rejects(service(request({...complete,confirmSyntheticOnly:false})));
 rows.set("schools/real-school/invitations/other",{email});
 const blocked=await service(request(complete));assert.equal(blocked.status,"blocked");assert.equal(blocked.blocker,"invitation_conflict");assert.equal(writes.length,0);
 rows.delete("schools/real-school/invitations/other");
 rows.set("account_requests/"+uid,{status:"pending"});
 assert.equal((await service(request(complete))).blocker,"legacy_request");assert.equal(writes.length,0);
 rows.delete("account_requests/"+uid);
 const staged=await service(request(complete));assert.equal(staged.status,"staged");assert.equal(staged.revision,5);assert.equal(staged.accessEnabled,false);
 assert.equal(rows.get(testPath).staged,true);assert.equal(rows.get(testPath).revision,1);assert.equal(rows.get(testPath).invitationRevision,5);
 assert.equal(rows.get(prefix+"people/"+personId).authUid,uid);
 assert.equal(rows.get(invitePath).demoAdmissionReview.uid,uid);
 assert.equal(rows.get(prefix+"memberships/"+uid).status,"suspended");
 assert.equal(rows.get("platform_users/"+uid+"/memberships/"+schoolId).status,"suspended");
 assert.deepEqual(await listVerifiedSchools({db,request:request({},uid,email)}),[]);
 const count=writes.length;assert.equal((await service(request(complete))).status,"blocked");assert.equal(writes.length,count);
});

test("atomic staff preparation issues one mutation and refuses an older backend",async()=>{
 const {stageDemoStaffSelection}=await import("../js/core/demo-staff-stage.mjs");
 const item={personId:"p",invitationId:"i",email:"teacher@example.test",role:"teacher",personRevision:1,invitationRevision:1,reviewed:false,reservationState:"none",loginState:"verified"};
 for(const completionMode of ["atomic_v1",undefined]){
  const calls=[];
  const outcome=await stageDemoStaffSelection([item],{schoolId:"demo",schoolRevision:2,reason:"Prepare synthetic teacher",checkScope(){},atomic:true,readCandidates:async()=>({schoolId:"demo",schoolRevision:2,accessEnabled:false,stagingAuthority:"explicit_active",completionMode,candidates:[item]}),execute:async(action)=>{calls.push(action);return {schoolId:"demo",invitationId:"i",revision:2,status:"staged",accessEnabled:false};}});
  assert.deepEqual(calls,completionMode?["complete_demo_staff_candidate"]:[]);
  assert.equal(outcome.results[0].state,completionMode?"staged":"unconfirmed");
 }
});
