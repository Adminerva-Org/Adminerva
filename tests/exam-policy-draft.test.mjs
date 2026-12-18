import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
const {createExamPolicyDraftService,validateExamPolicyDraft}=require("../functions/school-exam-integrity.js");
function fixture(){
 const schoolId="school-a",uid="admin-a",prefix="schools/"+schoolId+"/",path=prefix+"exam_integrity_config/policy_draft";
 const rows=new Map([["platform_schools/"+schoolId,{state:"active"}],
  [prefix+"memberships/"+uid,{schoolId,status:"active",roles:["school_admin"]}]]);
 const db={doc:p=>p,collection:p=>({doc:()=>p+"/audit-"+rows.size}),
  runTransaction:async fn=>fn({get:async p=>({exists:rows.has(p),data:()=>rows.get(p)}),
   set:(p,row)=>rows.set(p,row),create:(p,row)=>rows.set(p,row)})};
 const service=createExamPolicyDraftService({db,serverTimestamp:()=>123});
 const call=(action,input={},actor=uid)=>service({ctx:{schoolId,uid:actor,platformOverride:true},input:{action,...input}});
 return {rows,path,call,prefix,uid};
}
test("draft defaults off, revision checks prevent stale changes, no activation",async()=>{
 const {call,rows,path,prefix}=fixture();
 const initial=await call("exam_policy_draft_get");
 assert.equal(initial.revision,0);assert.equal(initial.enabled,false);
 const saved=await call("exam_policy_draft_save",{notice:"Proposed examination notice",retentionDays:7,expectedRevision:0});
 assert.equal(saved.revision,1);assert.equal(saved.enabled,false);
 assert.equal(rows.get(path).status,"draft");
 assert.equal([...rows.keys()].filter(p=>p.startsWith(prefix+"directory_audit/")).length,1);
 await assert.rejects(call("exam_policy_draft_save",{notice:"Changed",retentionDays:1,expectedRevision:0}),{code:"failed-precondition"});
 await assert.rejects(call("exam_policy_draft_save",{notice:"Changed",retentionDays:1,expectedRevision:1,enabled:true}),{code:"invalid-argument"});
 assert.equal(rows.get(path).revision,1);
});
test("draft restricted to actual active school administrators",async()=>{
 const {call,rows,prefix,uid}=fixture();
 await assert.rejects(call("exam_policy_draft_get",{},"platform-only"),{code:"permission-denied"});
 rows.get(prefix+"memberships/"+uid).roles=["teacher"];
 await assert.rejects(call("exam_policy_draft_get"),{code:"permission-denied"});
 rows.get(prefix+"memberships/"+uid).roles=["school_admin"];
 rows.get(prefix+"memberships/"+uid).schoolId="school-b";
 await assert.rejects(call("exam_policy_draft_save",{notice:"Notice",retentionDays:7,expectedRevision:0}),{code:"permission-denied"});
});
test("notice and proposed retention are bounded",()=>{
 for(const input of [{notice:"",retentionDays:7},{notice:"x".repeat(2001),retentionDays:7},{notice:"Notice",retentionDays:31},{notice:"Notice",retentionDays:0},{notice:"Notice",retentionDays:7,enabled:"false"}])
  assert.throws(()=>validateExamPolicyDraft(input),{code:"invalid-argument"});
});

test("approval and withdrawal are exact, school-scoped, informational-only operations",async()=>{
 const {call,rows,prefix}=fixture();
 await call("exam_policy_draft_save",{notice:"Exam instructions",retentionDays:7,expectedRevision:0});
 const input={expectedRevision:1,expectedApprovedRevision:0,confirmInformationalOnly:true};
 await assert.rejects(call("exam_policy_notice_approve",input,"platform-only"),{code:"permission-denied"});
 await assert.rejects(call("exam_policy_notice_approve",{...input,enabled:true}),{code:"failed-precondition"});
 await assert.rejects(call("exam_policy_notice_approve",{...input,expectedRevision:0}),{code:"failed-precondition"});
 const approved=await call("exam_policy_notice_approve",input);
 assert.equal(approved.approvedRevision,1);assert.equal(approved.monitoringActive,false);
 assert.equal(rows.get(prefix+"exam_integrity_config/approved_notice/revisions/1").informationalOnly,true);
 await call("exam_policy_draft_save",{notice:"New draft",retentionDays:7,expectedRevision:1});
 assert.equal((await call("exam_policy_draft_get")).approvedRevision,1);
 const withdrawn=await call("exam_policy_notice_withdraw",{expectedRevision:2,expectedApprovedRevision:1,confirmInformationalOnly:true});
 assert.equal(withdrawn.approvedRevision,0);assert.equal(withdrawn.lastApprovedRevision,1);
 assert.equal(rows.get(prefix+"exam_integrity_config/approved_notice/revisions/1").notice,"Exam instructions");
});

test("proposed in-app observation scope is revisioned and remains separate from notice approval",async()=>{
 const {call,rows,path,prefix}=fixture();
 assert.equal((await call("exam_policy_draft_get")).observationProfile,"none");
 await assert.rejects(call("exam_policy_draft_save",{notice:"Notice",retentionDays:7,expectedRevision:0,observationProfile:"screen_capture"}),{code:"invalid-argument"});
 const saved=await call("exam_policy_draft_save",{notice:"Notice",retentionDays:7,expectedRevision:0,observationProfile:"in_app_status"});
 assert.equal(saved.observationProfile,"in_app_status");assert.equal(saved.monitoringActive,false);
 assert.equal(rows.get(path).enabled,false);
 const approved=await call("exam_policy_notice_approve",{expectedRevision:1,expectedApprovedRevision:0,confirmInformationalOnly:true});
 assert.equal(approved.monitoringActive,false);
 const record=rows.get(prefix+"exam_integrity_config/approved_notice");
 assert.equal(record.informationalOnly,true);assert.equal(record.observationProfile,undefined);
 assert.equal(record.enabled,false);
});

test("safeguard planning is revision-bound and cannot authorize observation or become notice approval",async()=>{
 const {call,rows,path,prefix}=fixture();
 const empty={noticeAndChoice:false,accommodations:false,retentionAndAccess:false,humanReviewAndAppeal:false};
 assert.deepEqual((await call("exam_policy_draft_get")).safeguardPlan,empty);
 const draft={notice:"Planned safeguards",retentionDays:7,observationProfile:"in_app_status",expectedRevision:0};
 for(const safeguardPlan of [null,[],{noticeAndChoice:"true"},{humanReviewAndAppeal:1},{monitoringAuthorized:true},{unknown:true}]){
  await assert.rejects(call("exam_policy_draft_save",{...draft,safeguardPlan}),{code:"invalid-argument"});
 }
 const safeguardPlan=Object.fromEntries(Object.keys(empty).map(key=>[key,true]));
 const saved=await call("exam_policy_draft_save",{...draft,safeguardPlan});
 assert.deepEqual(saved.safeguardPlan,safeguardPlan);
 assert.equal(saved.observationAuthorized,false);
 assert.equal(saved.monitoringActive,false);
 assert.equal(rows.get(path).enabled,false);
 const decision=await call("exam_policy_notice_approve",{expectedRevision:1,expectedApprovedRevision:0,confirmInformationalOnly:true});
 assert.deepEqual(decision.safeguardPlan,safeguardPlan);
 assert.equal(decision.observationAuthorized,false);
 assert.equal(rows.get(prefix+"exam_integrity_config/approved_notice").safeguardPlan,undefined);
 await assert.rejects(call("exam_policy_draft_save",{...draft,safeguardPlan}),{code:"failed-precondition"});
 const legacy=await call("exam_policy_draft_save",{...draft,expectedRevision:1});
 assert.deepEqual(legacy.safeguardPlan,empty,"older clients cannot carry earlier confirmations forward");
 assert.equal(legacy.observationAuthorized,false);
 assert.equal(rows.get(prefix+"exam_integrity_config/approved_notice/revisions/1").informationalOnly,true);
});
