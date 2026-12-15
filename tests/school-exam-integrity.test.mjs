import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
const {rowKey}=require("../functions/school-academics.js");
const {createExamIntegrityStatusService,pilotConnectionAllowed,schoolConnectionPilotEnabled}=require("../functions/school-exam-integrity.js");
const schoolId="school-a",offeringId="offering-a",taskId="task-a",uid="learner-a",personId="person-a",teacher="teacher-a";
const prefix="schools/"+schoolId+"/";
function fixture(options={}){
 const rows=new Map([
  ["platform_schools/"+schoolId,{state:"active"}],
  [prefix+"memberships/"+uid,{schoolId,status:"active",roles:["student"],personId}],
  [prefix+"memberships/"+teacher,{schoolId,status:"active",roles:["teacher"]}],
  [prefix+"people/"+personId,{schoolId,status:"active",kind:"student",authUid:uid}],
  [prefix+"enrollments/"+rowKey(personId,offeringId),{schoolId,status:"active",personId,offeringId}],
  [prefix+"staff_assignments/"+rowKey(teacher,offeringId),{schoolId,status:"active",teacherUid:teacher,offeringId}],
  [prefix+"course_offerings/"+offeringId,{schoolId,status:"active"}],
  [prefix+"assessments/"+taskId,{schoolId,offeringId,ownerUid:teacher,published:true,lifecycle:"active",submissionSource:"studio",manualOpenRequired:true,manualSessionEpoch:3,manualAccessState:"open"}]
 ]);
 const db={doc:path=>path,collection:path=>({doc:()=>path+"/audit-"+rows.size,limit:n=>({collectionPath:path,limit:n})}),runTransaction:async fn=>fn({get:async path=>typeof path==="object"?({docs:[...rows].filter(([key])=>key.startsWith(path.collectionPath+"/")&&!key.slice(path.collectionPath.length+1).includes("/")).slice(0,path.limit).map(([key,value])=>({id:key.split("/").at(-1),data:()=>value}))}):({exists:rows.has(path),data:()=>rows.get(path)}),set:(path,row)=>rows.set(path,row),delete:path=>rows.delete(path),create:(path,row)=>{if(rows.has(path))throw Error("Already exists");rows.set(path,row);}})};
 const service=createExamIntegrityStatusService({db,serverTimestamp:()=>123,...options});
 return {rows,call:(examRole="student",actor=uid,extra={},request)=>service({ctx:{schoolId,uid:actor,platformOverride:true},input:{taskId,offeringId,examRole,...extra},request})};
}
test("enrolled student and responsible assigned teacher receive only disabled status",async()=>{
 const {call}=fixture();
 for(const [role,actor] of [["student",uid],["teacher",teacher]]){
  const result=await call(role,actor,{monitoringActive:true,sessionEpoch:99,policy:{enabled:true}});
  const {preparation,releaseReadiness,...status}=result;
  assert.deepEqual(status,{session:{schoolId,offeringId,taskId,sessionEpoch:3,open:true},policy:{schoolId,offeringId,taskId,sessionEpoch:3,enabled:false},monitoringActive:false,companionAvailable:false,studioBlocked:false,reason:"policy-not-enabled"});
  if(role==="student"){assert.equal(preparation,undefined);assert.equal(releaseReadiness,undefined);}
  else {assert.equal(preparation.canPrepare,false);assert.equal(releaseReadiness.studentConnectionCountsAvailable,false);assert.equal(releaseReadiness.monitoringActive,false);}
 }
});
test("close immediately removes open readiness even during final save grace",async()=>{
 const {rows,call}=fixture();
 const task=rows.get(prefix+"assessments/"+taskId);
 task.manualAccessState="closed";task.manualCloseGraceUntil={toMillis:()=>Date.now()+60000};
 const result=await call();
 assert.equal(result.session.open,false);assert.equal(result.reason,"no-open-exam");
 task.manualAccessState="open";task.manualSessionEpoch=4;
 assert.equal((await call("student",uid,{sessionEpoch:3})).session.sessionEpoch,4);
});
test("identity, school, enrollment and responsible teacher grants fail closed",async()=>{
 const cases=[
  [prefix+"memberships/"+uid,{status:"suspended"},"student",uid],
  [prefix+"people/"+personId,{authUid:"other"},"student",uid],
  [prefix+"enrollments/"+rowKey(personId,offeringId),{schoolId:"school-b"},"student",uid],
  [prefix+"enrollments/"+rowKey(personId,offeringId),{status:"withdrawn"},"student",uid],
  [prefix+"course_offerings/"+offeringId,{status:"archived"},"student",uid],
  [prefix+"assessments/"+taskId,{offeringId:"offering-b"},"student",uid],
  [prefix+"assessments/"+taskId,{published:false},"student",uid],
  [prefix+"assessments/"+taskId,{reviewerUid:"other"},"teacher",teacher],
  [prefix+"staff_assignments/"+rowKey(teacher,offeringId),{status:"ended"},"teacher",teacher]
 ];
 for(const [path,change,role,actor] of cases){
  const {rows,call}=fixture();Object.assign(rows.get(path),change);
  await assert.rejects(call(role,actor),{code:"permission-denied"});
 }
 const {call}=fixture();
 await assert.rejects(call("teacher",uid),{code:"permission-denied"});
 await assert.rejects(call("teacher","platform-only"),{code:"permission-denied"});
 await assert.rejects(call("student",uid,{offeringId:"../escape"}),{code:"invalid-argument"});
});

test("teacher prepares a frozen inactive draft for the next session, not a student notice",async()=>{
 const {rows,call}=fixture();
 const task=rows.get(prefix+"assessments/"+taskId);
 task.manualAccessState="closed";task.revision=5;
 const draft={schoolId,status:"draft",enabled:false,revision:2,notice:"Teacher preview only",retentionDays:7};
 rows.set(prefix+"exam_integrity_config/policy_draft",draft);
 const status=await call("teacher",teacher);
 assert.equal(status.preparation.targetEpoch,4);
 assert.equal(status.preparation.canPrepare,true);
 const input={action:"exam_integrity_prepare_notice",expectedSessionEpoch:4,expectedAssessmentRevision:5,expectedDraftRevision:2};
 await assert.rejects(call("student",uid,input),{code:"permission-denied"});
 await assert.rejects(call("teacher",teacher,{...input,expectedDraftRevision:1}),{code:"failed-precondition"});
 const saved=await call("teacher",teacher,input);
 assert.equal(saved.monitoringActive,false);assert.equal(saved.preparation.prepared.notice,"Teacher preview only");
 const path=prefix+"exam_integrity_preparations/"+taskId+"/sessions/4";
 assert.equal(rows.get(path).enabled,false);
 assert.equal([...rows.keys()].filter(p=>p.startsWith(prefix+"assessment_audit/")).length,1);
 draft.notice="Changed";draft.revision=3;
 assert.equal((await call("teacher",teacher)).preparation.prepared.notice,"Teacher preview only");
 await assert.rejects(call("teacher",teacher,input),{code:"failed-precondition"});
 task.manualSessionEpoch=4;task.manualAccessState="open";
 const learner=await call();
 assert.equal(learner.preparation,undefined);
 assert.equal(learner.monitoringActive,false);
 assert.equal((await call("teacher",teacher)).preparation.targetEpoch,4);
 await assert.rejects(call("teacher",teacher,input),{code:"failed-precondition"});
 task.manualAccessState="closed";
 assert.equal((await call("teacher",teacher)).preparation.targetEpoch,5);
 assert.equal(rows.get(path).notice,"Teacher preview only");
});
test("stale epoch and deployment revision prevent preparation",async()=>{
 const {rows,call}=fixture();
 const task=rows.get(prefix+"assessments/"+taskId);
 task.manualAccessState="closed";task.revision=5;
 rows.set(prefix+"exam_integrity_config/policy_draft",{schoolId,status:"draft",enabled:false,revision:1,notice:"Draft",retentionDays:7});
 const input={action:"exam_integrity_prepare_notice",expectedSessionEpoch:4,expectedAssessmentRevision:5,expectedDraftRevision:1};
 for(const change of [{expectedSessionEpoch:3},{expectedAssessmentRevision:4},{enabled:true}])await assert.rejects(call("teacher",teacher,{...input,...change}),{code:"failed-precondition"});
 assert.equal([...rows.keys()].some(p=>p.includes("exam_integrity_preparations/")),false);
});

test("approved notice correction preserves history and displays only during its exact open session",async()=>{
 const {rows,call}=fixture();
 const task=rows.get(prefix+"assessments/"+taskId);
 task.manualAccessState="closed";task.revision=5;
 const draft={schoolId,status:"draft",enabled:false,revision:1,notice:"First draft",retentionDays:7};
 rows.set(prefix+"exam_integrity_config/policy_draft",draft);
 const input={action:"exam_integrity_prepare_notice",expectedSessionEpoch:4,expectedAssessmentRevision:5,expectedDraftRevision:1,expectedPreparationRevision:0};
 await call("teacher",teacher,input);
 const approved={schoolId,status:"approved_notice",enabled:false,informationalOnly:true,draftRevision:2,notice:"Approved instructions",retentionDays:7};
 rows.set(prefix+"exam_integrity_config/approved_notice",approved);
 Object.assign(draft,{revision:2,notice:approved.notice});
 const check=await call("teacher",teacher);
 assert.equal(check.preparation.canPrepare,true);
 assert.equal(check.preparation.candidate.approvedNotice,true);
 await assert.rejects(call("teacher",teacher,{...input,expectedDraftRevision:2}),{code:"failed-precondition"});
 const corrected=await call("teacher",teacher,{...input,expectedDraftRevision:2,expectedPreparationRevision:1});
 assert.equal(corrected.preparation.prepared.approvedNotice,true);
 assert.equal(corrected.releaseReadiness.informationalNoticePrepared,true);
 assert.equal(corrected.releaseReadiness.companionConnection,"not-authorized");
 const path=prefix+"exam_integrity_preparations/"+taskId+"/sessions/4";
 assert.equal(rows.get(path+"/revisions/1").notice,"First draft");
 assert.equal((await call()).notice,undefined);
 task.manualAccessState="open";task.manualSessionEpoch=4;
 const status=await call();
 assert.deepEqual(status.notice,{text:"Approved instructions",draftRevision:2,sessionEpoch:4,informationalOnly:true});
 assert.equal(status.monitoringActive,false);
 await assert.rejects(call("teacher",teacher,{...input,expectedDraftRevision:2,expectedPreparationRevision:2}),{code:"failed-precondition"});
 approved.status="withdrawn_notice";
 assert.equal((await call()).notice,undefined);
});

function connectionFixture(options={}){
 const x=fixture({schoolPilotEnabled:()=>true,...options}),notice={schoolId,draftRevision:1,notice:"Optional native connection; no monitoring.",retentionDays:7,enabled:false};
 x.rows.set(prefix+"exam_integrity_config/approved_notice",{...notice,status:"approved_notice",informationalOnly:true});
 x.rows.set(prefix+"exam_integrity_preparations/"+taskId+"/sessions/3",{...notice,offeringId,taskId,sessionEpoch:3,status:"prepared_notice"});
 return x;
}
const nativeRequest={auth:{uid,token:{firebase:{sign_in_provider:"custom"},adminerva_native_handoff:1,adminerva_native_kind:"android",auth_time:100}}};
const connect={action:"exam_companion_connect",expectedSessionEpoch:3,confirmConnectionOnly:true,attemptId:"attempt-a"};
test("connection pilot is default-denied and rejects renderer claims and ordinary browser sign-in",async()=>{
 const x=connectionFixture({verifyAccount:async()=>true});
 await assert.rejects(x.call("student",uid,connect,nativeRequest),{code:"permission-denied"});
 const y=connectionFixture({connectionAllowed:()=>true,verifyAccount:async()=>true});
 for(const request of [undefined,{auth:{uid,token:{...nativeRequest.auth.token,firebase:{sign_in_provider:"google.com"}}}},{auth:{uid:"other",token:nativeRequest.auth.token}}])
  await assert.rejects(y.call("student",uid,{...connect,nativeKind:"android"},request),{code:"permission-denied"});
 await assert.rejects(y.call("student",uid,{...connect,confirmConnectionOnly:false},nativeRequest),{code:"failed-precondition"});
 assert.equal([...y.rows.keys()].some(k=>k.includes("/exam_companion_connections/")),false);
});
test("connection only is scoped, expires, can be revoked, and never authorizes observation",async()=>{
 let clock=100000,enabled=true,verified=true,id=0;
 const x=connectionFixture({now:()=>clock,connectionAllowed:()=>enabled,verifyAccount:async()=>verified,newConnectionId:()=>String(++id)});
 const invoke=input=>x.call("student",uid,input,nativeRequest);
 const first=await invoke(connect);
 assert.equal(first.connection.state,"connected");assert.equal(first.connection.expiresAtMs,160000);
 assert.equal(first.connection.deviceAttested,false);assert.equal(first.connection.monitoringAuthorized,false);
 assert.equal(first.monitoringActive,false);assert.equal(first.studioBlocked,false);
 assert.equal((await invoke(connect)).connection.connectionId,first.connection.connectionId,"idempotent, no automatic renewal");
 const check={action:"exam_companion_connection_check",expectedSessionEpoch:3,connectionId:first.connection.connectionId};
 assert.equal((await invoke(check)).connection.state,"connected");
 await assert.rejects(invoke({...check,expectedSessionEpoch:2}),{code:"failed-precondition"});
 assert.equal((await invoke({...check,connectionId:"forged"})).connection.state,"unavailable");
 verified=false;await assert.rejects(invoke(check),{code:"permission-denied"});verified=true;
 clock=160000;assert.equal((await invoke(check)).connection.state,"unavailable");
 const second=await invoke(connect);assert.notEqual(second.connection.connectionId,first.connection.connectionId);
 enabled=false;await assert.rejects(invoke({...check,connectionId:second.connection.connectionId}),{code:"permission-denied"});
 await invoke({...check,action:"exam_companion_disconnect",connectionId:second.connection.connectionId});
 assert.equal([...x.rows.keys()].some(k=>k.includes("/exam_companion_connections/")),false);
});
test("teacher close, approval withdrawal and enrollment withdrawal invalidate a live grant",async()=>{
 const x=connectionFixture({now:()=>100000,connectionAllowed:()=>true,verifyAccount:async()=>true,newConnectionId:()=>"fixture"});
 const first=await x.call("student",uid,connect,nativeRequest);
 const check={action:"exam_companion_connection_check",expectedSessionEpoch:3,connectionId:first.connection.connectionId};
 const task=x.rows.get(prefix+"assessments/"+taskId);
 task.manualAccessState="closed";task.manualCloseGraceUntil={toMillis:()=>999999};
 await assert.rejects(x.call("student",uid,check,nativeRequest),{code:"failed-precondition"});
 task.manualAccessState="open";
 const approval=x.rows.get(prefix+"exam_integrity_config/approved_notice");approval.status="withdrawn_notice";
 await assert.rejects(x.call("student",uid,check,nativeRequest),{code:"failed-precondition"});
 approval.status="approved_notice";
 x.rows.get(prefix+"enrollments/"+rowKey(personId,offeringId)).status="withdrawn";
 await assert.rejects(x.call("student",uid,check,nativeRequest),{code:"permission-denied"});
});

test("connection controls are advertised only for a native pilot account in an approved open exam",async()=>{
 let allowed=true;
 const x=connectionFixture({connectionAllowed:()=>allowed,verifyAccount:async()=>true});
 assert.equal((await x.call()).connectionPilot,undefined);
 assert.deepEqual((await x.call("student",uid,{},nativeRequest)).connectionPilot,{eligible:true,nativeKind:"android",monitoringAuthorized:false});
 allowed=false;assert.equal((await x.call("student",uid,{},nativeRequest)).connectionPilot,undefined);
});

test("a conflicting connection attempt cannot take over a live grant or be deleted by an earlier attempt",async()=>{
 let clock=100000,id=0;
 const x=connectionFixture({now:()=>clock,connectionAllowed:()=>true,verifyAccount:async()=>true,newConnectionId:()=>String(++id)});
 const call=input=>x.call("student",uid,input,nativeRequest);
 const first=await call(connect);
 await assert.rejects(call({...connect,attemptId:"attempt-b"}),{code:"failed-precondition"});
 clock=160000;
 const next=await call({...connect,attemptId:"attempt-b"});
 await call({action:"exam_companion_disconnect",expectedSessionEpoch:3,connectionId:first.connection.connectionId});
 assert.equal((await call({action:"exam_companion_connection_check",expectedSessionEpoch:3,connectionId:next.connection.connectionId})).connection.state,"connected");
});
test("responsible teacher can stop the entire connection-only pilot without closing the exam or touching saves",async()=>{
 const x=connectionFixture({now:()=>100000,connectionAllowed:()=>true,schoolPilotEnabled:()=>true,verifyAccount:async()=>true});
 const first=await x.call("student",uid,connect,nativeRequest);
 const stop={action:"exam_companion_stop_session",expectedSessionEpoch:3};
 const task=x.rows.get(prefix+"assessments/"+taskId);
 assert.equal((await x.call("teacher",teacher)).releaseReadiness.canStopConnectionPilot,true);
 await assert.rejects(x.call("student",uid,stop,nativeRequest),{code:"permission-denied"});
 await assert.rejects(x.call("teacher",teacher,{...stop,expectedSessionEpoch:2}),{code:"failed-precondition"});
 await x.call("teacher",teacher,stop);await x.call("teacher",teacher,stop);
 assert.equal(task.manualAccessState,"open");assert.equal(task.manualSessionEpoch,3);
 assert.equal((await x.call("teacher",teacher)).releaseReadiness.connectionPilotStopped,true);
 assert.equal((await x.call("student",uid,{},nativeRequest)).connectionPilot,undefined);
 await assert.rejects(x.call("student",uid,{action:"exam_companion_connection_check",expectedSessionEpoch:3,connectionId:first.connection.connectionId},nativeRequest),{code:"failed-precondition"});
 assert.equal([...x.rows.values()].filter(r=>r.action==="exam_companion_session_stopped").length,1);
});

test("teacher readiness summarizes only current unexpired enrolled grants, never device presence or identities",async()=>{
 let clock=100000;
 const x=connectionFixture({now:()=>clock,connectionAllowed:()=>true,schoolPilotEnabled:()=>true,verifyAccount:async()=>true});
 await x.call("student",uid,connect,nativeRequest);
 const grantPath=prefix+"exam_integrity_preparations/"+taskId+"/sessions/3/exam_companion_connections/"+rowKey(uid,offeringId);
 const current=x.rows.get(grantPath);
 x.rows.set(grantPath+"-forged",{...current});
 const check=()=>x.call("teacher",teacher);
 const snapshot=(await check()).releaseReadiness.connectionGrantSummary;
 assert.deepEqual(snapshot,{state:"snapshot",unexpiredGrants:1,checkedAtMs:clock,livePresenceVerified:false,accountRevocationRechecked:false,monitoringActive:false});
 assert.equal((await x.call()).releaseReadiness,undefined);
 x.rows.get(prefix+"enrollments/"+rowKey(personId,offeringId)).status="withdrawn";
 assert.equal((await check()).releaseReadiness.connectionGrantSummary.unexpiredGrants,0);
 x.rows.get(prefix+"enrollments/"+rowKey(personId,offeringId)).status="active";
 clock=160000;assert.equal((await check()).releaseReadiness.connectionGrantSummary.unexpiredGrants,0);
 await x.call("teacher",teacher,{action:"exam_companion_stop_session",expectedSessionEpoch:3});
 assert.equal((await check()).releaseReadiness.connectionGrantSummary,undefined);
});

test("Companion rollout requires verified edge controls, school, account and explicit platform",()=>{
 const env={
  ADMINERVA_EXAM_COMPANION_CONNECTION_ENABLED:"true",
  ADMINERVA_NATIVE_AUTH_HANDOFF_ENABLED:"true",
  ADMINERVA_NATIVE_EDGE_CONTROLS_VERIFIED:"true",
  ADMINERVA_EXAM_COMPANION_PILOT_SCHOOLS:schoolId,
  ADMINERVA_NATIVE_PILOT_UIDS:uid,
  ADMINERVA_NATIVE_ANDROID_PILOT_ENABLED:"true"
 };
 const android={schoolId,uid,kind:"android"};
 assert.equal(schoolConnectionPilotEnabled(schoolId,env),true);
 assert.equal(pilotConnectionAllowed(android,env),true);
 for(const flag of ["ADMINERVA_EXAM_COMPANION_CONNECTION_ENABLED","ADMINERVA_NATIVE_AUTH_HANDOFF_ENABLED","ADMINERVA_NATIVE_EDGE_CONTROLS_VERIFIED","ADMINERVA_NATIVE_ANDROID_PILOT_ENABLED"]){
  assert.equal(pilotConnectionAllowed(android,{...env,[flag]:"false"}),false,flag);
  assert.equal(pilotConnectionAllowed(android,{...env,[flag]:"TRUE"}),false,flag);
 }
 assert.equal(pilotConnectionAllowed({...android,schoolId:"school-b"},env),false);
 assert.equal(pilotConnectionAllowed({...android,uid:"other-account"},env),false);
 for(const [kind,flag] of [["desktop","ADMINERVA_NATIVE_DESKTOP_PILOT_ENABLED"],["ios","ADMINERVA_NATIVE_IOS_PILOT_ENABLED"]]){
  assert.equal(pilotConnectionAllowed({...android,kind},env),false);
  assert.equal(pilotConnectionAllowed({...android,kind},{...env,[flag]:"true"}),true);
 }
 assert.equal(pilotConnectionAllowed({...android,kind:"web"},env),false);
 assert.equal(schoolConnectionPilotEnabled(schoolId,{...env,ADMINERVA_NATIVE_EDGE_CONTROLS_VERIFIED:"false"}),false);
});

test("Android password login honors original authentication time and current linked password identity",()=>{
 const {nativeLogin,nativeAccountCurrent}=require("../functions/school-exam-integrity.js");
 const token={...nativeRequest.auth.token,auth_time:200,adminerva_native_password:1,adminerva_native_password_at:100,email_verified:true,email:"learner@example.edu"};
 const login=nativeLogin({auth:{uid,token}},uid);
 assert.equal(login.originalAuthTime,100);assert.equal(login.authTime,200);
 const person={uid,emailVerified:true,email:"LEARNER@example.edu",providerData:[{providerId:"password"}]};
 assert.equal(nativeAccountCurrent(person,uid,login),true);
 for(const patch of [{tokensValidAfterTime:new Date(150000).toISOString()},{tokensValidAfterTime:new Date(100000).toISOString()},{providerData:[]},{email:"other@example.edu"},{disabled:true},{emailVerified:false}]){
  assert.equal(nativeAccountCurrent({...person,...patch},uid,login),false);
 }
 for(const patch of [{adminerva_native_password_at:201},{adminerva_native_password_at:0},{adminerva_native_password_at:undefined},{adminerva_native_password:2},{adminerva_native_kind:"ios"},{email_verified:false},{email:undefined}]){
  assert.equal(nativeLogin({auth:{uid,token:{...token,...patch}}},uid),null);
 }
 const ordinary=nativeLogin(nativeRequest,uid);
 assert.equal(ordinary.originalAuthTime,ordinary.authTime);
 assert.equal(nativeAccountCurrent({uid,emailVerified:true},uid,ordinary),true);
});

test("readiness states distinguish disabled pilot, missing notice, ineligible client, eligible and stopped without exposing scope lists",async()=>{
 let pilot=false,allowed=false;
 const x=connectionFixture({schoolPilotEnabled:()=>pilot,connectionAllowed:()=>allowed,verifyAccount:async()=>true});
 const student=()=>x.call("student",uid,{},nativeRequest);
 const teacherStatus=()=>x.call("teacher",teacher);
 assert.deepEqual((await student()).connectionReadiness,{state:"pilot-disabled",monitoringActive:false});
 assert.equal((await teacherStatus()).releaseReadiness.connectionPilotState,"pilot-disabled");
 assert.equal((await x.call()).connectionReadiness,undefined);
 pilot=true;
 const approval=x.rows.get(prefix+"exam_integrity_config/approved_notice");
 approval.status="withdrawn_notice";
 assert.equal((await student()).connectionReadiness.state,"notice-required");
 assert.equal((await teacherStatus()).releaseReadiness.connectionPilotState,"notice-required");
 approval.status="approved_notice";
 assert.equal((await student()).connectionReadiness.state,"client-not-eligible");
 assert.equal((await student()).connectionPilot,undefined);
 allowed=true;
 assert.equal((await student()).connectionReadiness.state,"eligible");
 assert.equal((await teacherStatus()).releaseReadiness.connectionPilotState,"eligible-clients-only");
 await x.call("teacher",teacher,{action:"exam_companion_stop_session",expectedSessionEpoch:3});
 assert.equal((await student()).connectionReadiness.state,"stopped");
 assert.equal((await student()).connectionPilot,undefined);
 assert.equal((await teacherStatus()).releaseReadiness.connectionPilotState,"stopped");
 assert.equal([...x.rows.keys()].some(k=>k.includes("/exam_companion_connections/")),false);
});

test("Android password readiness is independently default-off and never opens legacy pairing",()=>{
 const env={
  ADMINERVA_EXAM_COMPANION_CONNECTION_ENABLED:"true",
  ADMINERVA_NATIVE_EDGE_CONTROLS_VERIFIED:"true",
  ADMINERVA_EXAM_COMPANION_PILOT_SCHOOLS:schoolId,
  ADMINERVA_EXAM_COMPANION_ANDROID_PASSWORD_ENABLED:"true",
  ADMINERVA_EXAM_COMPANION_ANDROID_PASSWORD_PILOT_UIDS:uid,
  ADMINERVA_NATIVE_ANDROID_PASSWORD_ENABLED:"true",
  ADMINERVA_NATIVE_ANDROID_SCHOOL_PASSWORD_ENABLED:"true",
  ADMINERVA_NATIVE_AUTH_HANDOFF_ENABLED:"false"
 };
 const account={schoolId,uid,kind:"android",password:true};
 assert.equal(schoolConnectionPilotEnabled(schoolId,env),true);
 assert.equal(pilotConnectionAllowed(account,env),true);
 for(const flag of ["ADMINERVA_EXAM_COMPANION_CONNECTION_ENABLED","ADMINERVA_NATIVE_EDGE_CONTROLS_VERIFIED","ADMINERVA_EXAM_COMPANION_ANDROID_PASSWORD_ENABLED","ADMINERVA_NATIVE_ANDROID_PASSWORD_ENABLED","ADMINERVA_NATIVE_ANDROID_SCHOOL_PASSWORD_ENABLED"]){
  for(const value of [undefined,"false","TRUE"])assert.equal(pilotConnectionAllowed(account,{...env,[flag]:value}),false,flag);
 }
 for(const value of ["","../bad",uid+",bad/uid",Array.from({length:21},(_,i)=>"account-"+i).join(",")])
  assert.equal(pilotConnectionAllowed(account,{...env,ADMINERVA_EXAM_COMPANION_ANDROID_PASSWORD_PILOT_UIDS:value}),false);
 for(const patch of [{uid:"other"},{schoolId:"other"},{kind:"desktop"},{kind:"ios"},{password:false}])
  assert.equal(pilotConnectionAllowed({...account,...patch},env),false);
 // A password token must never fall back to the browser pairing allowlist.
 assert.equal(pilotConnectionAllowed(account,{...env,ADMINERVA_EXAM_COMPANION_ANDROID_PASSWORD_ENABLED:"false",ADMINERVA_NATIVE_AUTH_HANDOFF_ENABLED:"true",ADMINERVA_NATIVE_ANDROID_PILOT_ENABLED:"true",ADMINERVA_NATIVE_PILOT_UIDS:uid}),false);
});

test("password grants remain bound to authentication provenance and are excluded when the password pilot stops",async()=>{
 let passwordEnabled=true;
 const x=connectionFixture({now:()=>200000,connectionAllowed:({password})=>password===true&&passwordEnabled,verifyAccount:async()=>true});
 const request={auth:{uid,token:{...nativeRequest.auth.token,auth_time:200,adminerva_native_password:1,adminerva_native_password_at:100,email_verified:true,email:"learner@example.edu"}}};
 assert.equal((await x.call("student",uid,{},request)).connectionReadiness.state,"eligible");
 const grant=await x.call("student",uid,connect,request);
 const check={action:"exam_companion_connection_check",expectedSessionEpoch:3,connectionId:grant.connection.connectionId};
 const grantPath=prefix+"exam_integrity_preparations/"+taskId+"/sessions/3/exam_companion_connections/"+rowKey(uid,offeringId);
 assert.equal(x.rows.get(grantPath).password,true);
 assert.equal(x.rows.get(grantPath).originalAuthTime,100);
 const different={auth:{uid,token:{...request.auth.token,adminerva_native_password_at:101}}};
 assert.equal((await x.call("student",uid,check,different)).connection.state,"unavailable");
 assert.equal((await x.call("student",uid,check,request)).connection.state,"connected");
 assert.equal((await x.call("teacher",teacher)).releaseReadiness.connectionGrantSummary.unexpiredGrants,1);
 passwordEnabled=false;
 await assert.rejects(x.call("student",uid,check,request),{code:"permission-denied"});
 assert.equal((await x.call("teacher",teacher)).releaseReadiness.connectionGrantSummary.unexpiredGrants,0);
 await x.call("student",uid,{...check,action:"exam_companion_disconnect"},request);
 assert.equal(x.rows.has(grantPath),false);
});

test("interrupted connection can be recovered by exact attempt, without creating or extending a grant",async()=>{
 let clock=100000,issued=0;
 const x=connectionFixture({now:()=>clock,connectionAllowed:()=>true,verifyAccount:async()=>true,newConnectionId:()=>String(++issued)});
 const invoke=input=>x.call("student",uid,input,nativeRequest);
 const lookup={action:"exam_companion_connection_check",expectedSessionEpoch:3,attemptId:connect.attemptId};
 assert.equal((await invoke(lookup)).connection.state,"unavailable");
 assert.equal(issued,0);
 const first=await invoke(connect);
 clock+=10000;
 const recovered=await invoke(lookup);
 assert.equal(recovered.connection.connectionId,first.connection.connectionId);
 assert.equal(recovered.connection.expiresAtMs,first.connection.expiresAtMs);
 assert.equal(recovered.connection.remainingMs,50000);
 assert.equal((await invoke({...lookup,attemptId:"other"})).connection.state,"unavailable");
 await assert.rejects(invoke({...lookup,connectionId:first.connection.connectionId}),{code:"invalid-argument"});
 await assert.rejects(invoke({...lookup,expectedSessionEpoch:4}),{code:"failed-precondition"});
 const otherSession={auth:{uid,token:{...nativeRequest.auth.token,auth_time:101}}};
 assert.equal((await x.call("student",uid,lookup,otherSession)).connection.state,"unavailable");
 clock=160000;
 assert.equal((await invoke(lookup)).connection.state,"unavailable");
 assert.equal(issued,1);
});

test("assigned teacher receives only a draft safeguard summary, never monitoring authorization",async()=>{
 const x=fixture();
 const path=prefix+"exam_integrity_config/policy_draft";
 x.rows.set(path,{schoolId,status:"draft",enabled:false,revision:3,notice:"Proposed exam notice",retentionDays:7,observationProfile:"in_app_status",safeguardPlan:{noticeAndChoice:true,accommodations:true,retentionAndAccess:false,humanReviewAndAppeal:false}});
 const status=await x.call("teacher",teacher);
 assert.deepEqual(status.releaseReadiness.observationPlanning,{proposedProfile:"in_app_status",draftRevision:3,safeguardsAddressed:2,safeguardsTotal:4,observationAuthorized:false});
 assert.equal(status.releaseReadiness.monitoringActive,false);
 assert.equal((await x.call()).releaseReadiness,undefined);
 x.rows.get(path).schoolId="school-b";
 const other=await x.call("teacher",teacher);
 assert.deepEqual(other.releaseReadiness.observationPlanning,{proposedProfile:"none",draftRevision:0,safeguardsAddressed:0,safeguardsTotal:4,observationAuthorized:false});
});

test("session preparation freezes proposed safeguards without authorizing observation",async()=>{
 const x=fixture(),task=x.rows.get(prefix+"assessments/"+taskId);
 task.manualAccessState="closed";task.revision=5;
 const draft={schoolId,status:"draft",enabled:false,revision:1,notice:"Proposed instructions",retentionDays:7,observationProfile:"in_app_status",safeguardPlan:{noticeAndChoice:true,accommodations:true,retentionAndAccess:true,humanReviewAndAppeal:true}};
 x.rows.set(prefix+"exam_integrity_config/policy_draft",draft);
 const path=prefix+"exam_integrity_preparations/"+taskId+"/sessions/4";
 const input={action:"exam_integrity_prepare_notice",expectedSessionEpoch:4,expectedAssessmentRevision:5,expectedDraftRevision:1,expectedPreparationRevision:0};
 const prepared=await x.call("teacher",teacher,input);
 assert.equal(prepared.preparation.prepared.planningSnapshot.proposedProfile,"in_app_status");
 assert.equal(prepared.preparation.prepared.planningSnapshot.observationAuthorized,false);
 assert.equal(x.rows.get(path).enabled,false);
 assert.equal(x.rows.get(path).planningSnapshot.draftRevision,1);
 task.manualAccessState="open";task.manualSessionEpoch=4;
 Object.assign(draft,{revision:2,observationProfile:"none",safeguardPlan:{}});
 const status=await x.call("teacher",teacher);
 assert.equal(status.preparation.prepared.planningSnapshot.proposedProfile,"in_app_status");
 assert.equal(status.releaseReadiness.observationPlanning.proposedProfile,"none");
 assert.equal(status.preparation.canPrepare,false);
 assert.equal(status.monitoringActive,false);
 const student=await x.call();
 assert.equal(student.preparation,undefined);
 assert.equal(student.monitoringActive,false);
 await assert.rejects(x.call("teacher",teacher,input),{code:"failed-precondition"});
});

test("legacy prepared notices never infer a planning snapshot during an open exam",async()=>{
 const x=connectionFixture({connectionAllowed:()=>true,verifyAccount:async()=>true});
 const path=prefix+"exam_integrity_preparations/"+taskId+"/sessions/3";
 x.rows.set(prefix+"exam_integrity_config/policy_draft",{schoolId,status:"draft",enabled:false,revision:1,notice:x.rows.get(path).notice,retentionDays:7,observationProfile:"in_app_status",safeguardPlan:{noticeAndChoice:true}});
 const status=await x.call("teacher",teacher);
 assert.equal(status.preparation.prepared.planningSnapshot,null);
 assert.equal(status.preparation.canPrepare,false);
 assert.equal((await x.call()).notice.informationalOnly,true);
 assert.equal(x.rows.get(path).planningSnapshot,undefined);
 x.rows.get(path).planningSnapshot={draftRevision:1,proposedProfile:"in_app_status",safeguardPlan:{},observationAuthorized:true};
 assert.equal((await x.call("teacher",teacher)).preparation.prepared.planningSnapshot,null);
});
