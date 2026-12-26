import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
const {
  checkedEvent,summarizePilotEvents,createPilotStudioResearchService,platformPilotResearchOverview,RETENTION_DAYS,coverageCounts,ordinaryRecordCoverage,operationalAccountCoverage,releasedGradeCoverage
}=require("../functions/pilot-studio-research.js");

const UID="test_user_001",SCHOOL="pilot-school";
const EVENT_ID="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SESSION_ID="bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const FIXED=Date.UTC(2026,10,23,10,0,0);
const ts=ms=>({toMillis:()=>ms});
const Timestamp={fromMillis:ts};
const FieldValue={serverTimestamp:()=>ts(FIXED)};
const request=(uid=UID,data={})=>({auth:{uid,token:{email:"test@example.com",email_verified:true}},data});

function database(){
  const docs=new Map([
    ["platform_schools/"+SCHOOL,{state:"pilot",displayName:"Pilot School"}],
    ["schools/"+SCHOOL+"/memberships/"+UID,{schoolId:SCHOOL,status:"active",roles:["student"]}],
    ["platform_test_accounts/"+UID,{kind:"student",status:"active",revision:1}]
  ]);
  const counts=new Map([
    ["people",19],["memberships",17],["enrollments",16],["assessments",8],
    ["studio_submissions",12],["github_evidence",13],["student_grades",14]
  ]);
  const snapshot=path=>({id:path.split("/").at(-1),exists:docs.has(path),
    data:()=>docs.get(path)});
  const db={
    records:docs,
    doc(path){return {path,get:async()=>snapshot(path)};},
    runTransaction:async callback=>callback({
      get:async ref=>snapshot(ref.path),
      set:(ref,data)=>docs.set(ref.path,data),
      create:(ref,data)=>{assert.equal(docs.has(ref.path),false);docs.set(ref.path,data);}
    }),
    collection(path){
      if(path==="platform_schools")return {
        limit:n=>({get:async()=>({size:1,docs:[{id:SCHOOL,data:()=>docs.get("platform_schools/"+SCHOOL)}]})})
      };
      if(path.startsWith("schools/"+SCHOOL+"/")){
        const category=path.split("/").at(-1);
        return {
          count:()=>({get:async()=>({data:()=>({count:counts.get(category)||0})})}),
          where:()=>({
            where:()=>({
              count:()=>({get:async()=>({data:()=>({count:2})})}),
              orderBy:()=>({limit:n=>({get:async()=>({size:2,docs:[{
                data:()=>({type:"run_finished",mode:"console",outcome:"success",
                  ownerUid:UID,sessionId:SESSION_ID,projectId:"demo_1",createdAt:ts(FIXED-1000)})
              },{
                data:()=>({type:"editor_activity",editCount:7,ownerUid:UID,
                  sessionId:SESSION_ID,projectId:"demo_1",createdAt:ts(FIXED-2000)})
              }]})})})
            })
          })
        };
      }
      if(["students","assessments","student_grades","student_submissions","assessment_evidence","activity_events"].includes(path))
        return {count:()=>({get:async()=>({data:()=>({count:2})})})};
      throw Error("Unexpected collection "+path);
    }
  };
  return db;
}

test("pilot events are strict metadata without source or typed text",()=>{
  assert.deepEqual(checkedEvent({
    eventId:EVENT_ID,sessionId:SESSION_ID,projectId:"demo_1",
    type:"run_finished",mode:"console",outcome:"compile_error"
  }).outcome,"compile_error");
  for(const leaked of ["code","stdout","stdin","clipboard","fileName","grade"]){
    assert.throws(()=>checkedEvent({
      eventId:EVENT_ID,sessionId:SESSION_ID,projectId:"demo_1",
      type:"project_open",[leaked]:"private data"
    }),/only approved metadata/);
  }
  assert.throws(()=>checkedEvent({
    eventId:EVENT_ID,sessionId:SESSION_ID,projectId:"demo_1",
    type:"editor_activity",editCount:251
  }),/bounded change count/);
});

test("only active designated test students can record and retries are idempotent",async()=>{
  const db=database(),api=createPilotStudioResearchService({db,FieldValue,Timestamp,now:()=>FIXED});
  assert.equal((await api(request(UID,{action:"status",schoolId:SCHOOL}))).enabled,true);
  const event={eventId:EVENT_ID,sessionId:SESSION_ID,projectId:"demo_1",type:"project_open"};
  assert.deepEqual(await api(request(UID,{action:"record",schoolId:SCHOOL,event})),{recorded:true,duplicate:false});
  assert.deepEqual(await api(request(UID,{action:"record",schoolId:SCHOOL,event})),{recorded:true,duplicate:true});
  const recorded=db.records.get("schools/"+SCHOOL+"/pilot_research_events/"+UID+"_"+EVENT_ID);
  assert.equal(recorded.schoolId,SCHOOL);
  assert.equal(recorded.ownerUid,UID);
  assert.equal(recorded.expiresAt.toMillis(),FIXED+RETENTION_DAYS*86400000);
  assert.equal(Object.hasOwn(recorded,"source"),false);
  db.records.set("platform_test_accounts/"+UID,{kind:"student",status:"retired"});
  assert.equal((await api(request(UID,{action:"status",schoolId:SCHOOL}))).enabled,false);
  await assert.rejects(api(request(UID,{action:"record",schoolId:SCHOOL,event})),/restricted to designated test/);
});

test("active school membership is mandatory even for test-designated identities",async()=>{
  const db=database(),api=createPilotStudioResearchService({db,FieldValue,Timestamp,now:()=>FIXED});
  db.records.set("schools/"+SCHOOL+"/memberships/"+UID,
    {schoolId:SCHOOL,status:"suspended",roles:["student"]});
  await assert.rejects(api(request(UID,{action:"status",schoolId:SCHOOL})),/access to this school is not active/);
});

test("pilot process summary excludes identities while preserving run outcomes and daily coverage",()=>{
  const rows=[
    {createdAt:ts(FIXED-1000),ownerUid:UID,sessionId:SESSION_ID,projectId:"demo_1",
      type:"run_finished",mode:"console",outcome:"compile_error"},
    {createdAt:ts(FIXED-2000),ownerUid:UID,sessionId:SESSION_ID,projectId:"demo_1",
      type:"editor_activity",editCount:12},
    {createdAt:ts(FIXED-3000),ownerUid:UID,sessionId:SESSION_ID,projectId:"demo_1",
      type:"cloud_saved"},
    {createdAt:ts(FIXED-31*86400000),ownerUid:"other",sessionId:"old",
      projectId:"old",type:"project_open"}
  ];
  const summary=summarizePilotEvents(rows,{now:FIXED,since:FIXED-30*86400000});
  assert.equal(summary.events,3);
  assert.equal(summary.observedAccounts,1);
  assert.equal(summary.observedSessions,1);
  assert.equal(summary.observedProjects,1);
  assert.equal(summary.editorChanges,12);
  assert.equal(summary.runsByOutcome.compile_error,1);
  assert.equal(summary.dailyEvents[0].count,3);
  assert.equal(JSON.stringify(summary).includes(UID),false);
});

test("platform overview returns only cross-school aggregates to platform authority",async()=>{
  const db=database();
  await assert.rejects(platformPilotResearchOverview({db,request:request(UID),now:()=>FIXED}),
    /Platform Administrator access is required/);
  db.records.set("platform_admins/platform_admin_001",{role:"platform_admin",status:"active"});
  const result=await platformPilotResearchOverview({db,request:request("platform_admin_001"),now:()=>FIXED});
  assert.equal(result.scope,"aggregate_only");
  assert.equal(result.schools[0].counts.studio_submissions,12);
  assert.equal(result.schools[0].pilotSample.observedAccounts,1);
  assert.equal(result.schools[0].pilotSample.totalEvents,2);
  assert.equal(result.schools[0].pilotSample.coveragePercent,100);
  assert.equal(result.schools[0].pilotSample.editorChanges,7);
  assert.equal(result.schools[0].pilotSample.eventsByType.run_finished,1);
  const encoded=JSON.stringify(result);
  assert.equal(encoded.includes(UID),false);
  assert.equal(encoded.includes("private data"),false);
});

test("research opt-out is self-service, persistent and cannot confer test designation",async()=>{
 const db=database(),api=createPilotStudioResearchService({db,FieldValue,Timestamp,now:()=>FIXED});
 const ref="platform_test_accounts/"+UID;
 assert.deepEqual(await api(request(UID,{action:"privacy_status"})),{designated:true,enabled:true});
 assert.deepEqual(await api(request(UID,{action:"set_research_collection",enabled:false})),{designated:true,enabled:false});
 assert.equal(db.records.get(ref).revision,1);assert.equal(db.records.get(ref).status,"active");
 assert.equal((await api(request(UID,{action:"status",schoolId:SCHOOL}))).enabled,false);
 const event={eventId:EVENT_ID,sessionId:SESSION_ID,projectId:"demo_1",type:"project_open"};
 assert.deepEqual(await api(request(UID,{action:"record",schoolId:SCHOOL,event})),{recorded:false,disabled:true});
 assert.equal(db.records.has("schools/"+SCHOOL+"/pilot_research_events/"+UID+"_"+EVENT_ID),false);
 assert.deepEqual(await api(request("other",{action:"privacy_status"})),{designated:false,enabled:false});
 await assert.rejects(api(request("other",{action:"set_research_collection",enabled:true})),/active designated test accounts/);
 await assert.rejects(api(request("other",{action:"set_research_collection",enabled:true,uid:UID})),/own research preference/);
 assert.equal(db.records.get(ref).researchOptOut,true);
 assert.deepEqual(await api(request(UID,{action:"set_research_collection",enabled:true})),{designated:true,enabled:true});
 assert.equal((await api(request(UID,{action:"record",schoolId:SCHOOL,event}))).recorded,true);
});

test("coverage counts unique current roster accounts and excludes opted-out and non-designated observations",()=>{
 const identities=new Map([["a",{uid:"uid_a",designated:true,optedOut:false}],["b",{uid:"uid_b",designated:true,optedOut:true}],["c",{uid:"uid_c",designated:false}],["d",{uid:"uid_d",designated:true,optedOut:false}]]);
 const result=coverageCounts(["a","a","b","c","d","e"],identities,new Set(["uid_a","uid_b","uid_c","unrelated"]));
 assert.deepEqual(result,{rosterPeople:5,linkedActiveAccounts:4,designatedEnabled:2,designatedOptedOut:1,designatedObservedInSample:1});
 assert.equal(JSON.stringify(result).includes("uid_"),false);
});
test("coverage action denies non-platform readers before accessing school data",async()=>{
 await assert.rejects(platformPilotResearchOverview({db:database(),request:request(UID,{action:"research_coverage",schoolId:SCHOOL,reason:"Check evidence availability"}),now:()=>FIXED}),/Platform Administrator access is required/);
});

test("ordinary record coverage uses canonical school offering and person scope without requiring test designation",()=>{
 const base={schoolId:"school",offeringId:"class",personId:"learner",status:"submitted",currentVersion:2};
 const scope={schoolId:"school",offeringId:"class",personIds:["learner"],source:"studio_submissions"};
 const result=ordinaryRecordCoverage([base,{...base,schoolId:"elsewhere"},{...base,offeringId:"other"},{...base,personId:"outsider"},{...base,currentVersion:0}],scope);
 assert.deepEqual(result,{state:"available",limit:1000,records:1,learners:1,revisedRecords:1});
 assert.equal(ordinaryRecordCoverage([base],{...scope,truncated:true}).records,null);
 assert.equal(ordinaryRecordCoverage([{...base,status:"draft"},{...base,status:"published"}],{...scope,source:"student_grades"}).records,1);
});
test("operational availability counts ordinary accounts separately from test status and study consent",()=>{
 const identities=new Map([["a",{uid:"a",designated:false}],["b",{uid:"b",designated:false}]]);
 const result=operationalAccountCoverage(["a","a","b"],identities,new Map([["a",{ownerUid:"a",updatedAt:ts(FIXED-1000)}],["b",{ownerUid:"b",browserCollectionEnabled:false}]]),new Map([["a",{ownerUid:"a",enabled:true}]]),FIXED);
 assert.deepEqual(result,{linkedAccounts:2,diagnosticAccounts:1,browserDiagnosticsOff:1,optionalActivityEnabled:1});
});

test("released period grade coverage follows the immutable released revision, not latest draft finalization",()=>{
 const row={schoolId:"school",offeringId:"class",personId:"learner",finalizationRevision:2,status:"finalized"};
 const scope={schoolId:"school",offeringId:"class",personIds:["learner"],revision:2};
 assert.equal(releasedGradeCoverage([row,{...row,finalizationRevision:3},{...row,schoolId:"other"}],scope).records,1);
 assert.equal(releasedGradeCoverage([row],{...scope,revision:0}).records,0);
});

test("optional operational sources return explicit unknowns without converting failures to zero",async()=>{
 const {optionalCoverage,availabilityCounts,boundedCount}=require("../functions/pilot-studio-research.js");
 const unavailable=await optionalCoverage(async()=>{throw Error("offline");});
 const available=await optionalCoverage(async()=>new Map());
 assert.deepEqual(unavailable,{state:"unavailable",value:null});
 const result=availabilityCounts(["a"],new Map([["a",{uid:"uid"}]]),unavailable,available,FIXED);
 assert.equal(result.linkedAccounts,1);assert.equal(result.diagnosticAccounts,null);
 assert.equal(result.browserDiagnosticsOff,null);assert.equal(result.optionalActivityEnabled,0);
 assert.equal(result.diagnosticState,"unavailable");assert.equal(result.preferenceState,"available");
 assert.equal(boundedCount(null),null);assert.equal(boundedCount(0),0);
});
test("cohort roster review deduplicates active references and records malformed school relationships",()=>{
 const {coverageRoster}=require("../functions/pilot-studio-research.js");
 const base={schoolId:"s",offeringId:"o",personId:"p",status:"active"};
 const result=coverageRoster({docs:[base,base,{...base,schoolId:"other"},{...base,personId:""},{...base,status:"ended"}].map(row=>({data:()=>row}))},"s","o");
 assert.deepEqual(result,{people:["p"],invalidRows:2,duplicateRows:1});
});


test("cohort academic evidence deduplicates people across offerings and suppresses incomplete totals",()=>{
 const {cohortAcademicCoverage}=require("../functions/pilot-studio-research.js");
 const observed=new Set();
 const scope={schoolId:"s",source:"studio_submissions",personIds:["a","b"],observedPeople:observed};
 const row=(offeringId,personId)=>({schoolId:"s",offeringId,personId,status:"submitted",currentVersion:2});
 const first=ordinaryRecordCoverage([row("o1","a")],{...scope,offeringId:"o1"});
 const second=ordinaryRecordCoverage([row("o2","a"),row("o2","b"),row("o2","outsider")],{...scope,offeringId:"o2"});
 const sets=new Map([["studio_submissions",observed]]);
 const complete=cohortAcademicCoverage([{studio_submissions:first},{studio_submissions:second}],sets).studio_submissions;
 assert.equal(complete.records,3);assert.equal(complete.learners,2);assert.equal(complete.revisedRecords,3);assert.equal(complete.availableOfferings,2);
 const capped=cohortAcademicCoverage([{studio_submissions:first},{studio_submissions:{state:"capped"}}],sets).studio_submissions;
 assert.equal(capped.state,"capped");assert.equal(capped.learners,null);assert.equal(capped.records,null);assert.equal(capped.availableOfferings,1);
 const missing=cohortAcademicCoverage([{studio_submissions:first},{}],sets).studio_submissions;
 assert.equal(missing.state,"unavailable");assert.equal(missing.learners,null);assert.equal(missing.totalOfferings,2);
 assert.equal(JSON.stringify(complete).includes("outsider"),false);
});


test("published-task consistency counts stable learner-task pairs and never mistakes historical or ambiguous evidence for confirmed current grades",()=>{
 const {assessmentConsistency}=require("../functions/pilot-studio-research.js");
 const base={schoolId:"s",offeringId:"o"},task={...base,id:"t",status:"deployed",published:true,lifecycle:"active",submissionSource:"studio"};
 const evidence=(personId,id,version)=>({...base,taskId:"t",personId,id,studentUid:personId,status:"submitted",currentVersion:version});
 const grade=(personId,id,version)=>({...base,taskId:"t",personId,studentUid:personId,status:"published",evidenceType:"studio",submissionId:id,submissionVersion:version});
 const states=Object.fromEntries(["assessments","studio_submissions","github_evidence","assessment_submissions","student_grades"].map(key=>[key,"available"]));
 const input={...base,personIds:["a","b","c","d","e"],tasks:[task,{...task,id:"hidden",published:false}],states,rowsBySource:{studio_submissions:[evidence("a","sa",2),evidence("b","sb",2),evidence("c","sc",1),evidence("c","other",1),evidence("outsider","sx",1),{...evidence("e","wrong",1),offeringId:"elsewhere"}],student_grades:[grade("a","sa",2),grade("b","sb",1),grade("c","sc",1),grade("d","missing",1),grade("e","wrong",1),grade("e","other",1)]}};
 const result=assessmentConsistency(input);
 assert.equal(result.publishedTasks,1);assert.equal(result.submittedPairs,3);assert.equal(result.revisedPairs,2);assert.equal(result.currentEvidenceGradePairs,1);assert.equal(result.olderVersionGradePairs,1);assert.equal(result.unmatchedGradePairs,1);assert.equal(result.ambiguousSubmissionPairs,1);assert.equal(result.ambiguousGradePairs,1);
 assert.equal(assessmentConsistency({...input,states:{...states,github_evidence:"capped"}}).submittedPairs,null);
 assert.equal(assessmentConsistency({...input,states:{...states,student_grades:"unavailable"}}).state,"unavailable");
 assert.doesNotMatch(JSON.stringify(result),/outsider|studentUid|submissionId/);
});


test("institutional research overview and targeted coverage exclude demo tenants",async()=>{
 const db=database();
 db.records.set("platform_admins/platform_admin_001",{role:"platform_admin",status:"active"});
 db.records.set("platform_schools/"+SCHOOL,{state:"active",tenantPurpose:"demo",displayName:"Synthetic school"});
 const result=await platformPilotResearchOverview({db,request:request("platform_admin_001"),now:()=>FIXED});
 assert.deepEqual(result.schools,[]);
 await assert.rejects(platformPilotResearchOverview({db,request:request("platform_admin_001",{action:"research_coverage",schoolId:SCHOOL}),now:()=>FIXED}),/non-demo school/);
});

test("pilot retention uses one cutoff and preserves renewed or unverified records",async()=>{
 const {cleanupPilotResearch}=require("../functions/pilot-studio-research.js");
 const cutoff=FIXED,school={id:SCHOOL,ref:{path:"platform_schools/"+SCHOOL}},parent="schools/"+SCHOOL+"/pilot_research_events";
 const item=(id,overrides={})=>({id,ref:{path:parent+"/"+id},updateTime:ts(10),data:()=>({schoolId:SCHOOL,expiresAt:ts(cutoff-1)}),...overrides});
 const good=item("good"),renewed=item("renewed"),wrong=item("wrong",{data:()=>({schoolId:"another-school",expiresAt:ts(cutoff-1)})}),malformed=item("malformed",{updateTime:null}),outside=item("outside",{ref:{path:"schools/another-school/pilot_research_events/outside"}});
 const rows=[good,renewed,wrong,malformed,outside],removed=[],cutoffs=[];let clockCalls=0;
 const db={doc:()=>({get:async()=>({exists:false})}),collection(path){
  if(path==="platform_schools")return {orderBy:()=>({limit:()=>({get:async()=>({docs:[school]})})})};
  return {where:(_field,_op,at)=>{cutoffs.push(at.toMillis());return {limit:()=>({get:async()=>({docs:path===parent?rows:[]})})};}};
 },batch(){const deletes=[];return {delete(ref,precondition){assert.equal(precondition.lastUpdateTime.toMillis(),10);deletes.push(ref.path);},async commit(){
  if(deletes.includes(renewed.ref.path))throw Object.assign(Error("version changed"),{code:9});
  removed.push(...deletes);
 }};}};
 const result=await cleanupPilotResearch({db,Timestamp,now:()=>{clockCalls++;return cutoff;}});
 assert.deepEqual(result,{removed:1,truncated:true,examined:5,changedOrMissing:1,unverified:3,schoolsScanned:1,reachedEnd:true,checkpointAdvanced:false,checkpointConflict:false});
 assert.deepEqual(removed,[good.ref.path]);assert.deepEqual(cutoffs,[cutoff,cutoff]);assert.ok(clockCalls>1);
 await assert.rejects(cleanupPilotResearch({db,Timestamp,maxPerSchool:401}),/limit/);
 const failed={...db,batch(){return {delete(){},commit:async()=>{throw Object.assign(Error("unavailable"),{code:14});}};}};
 await assert.rejects(cleanupPilotResearch({db:failed,Timestamp,now:()=>cutoff}),/unavailable/);
});

test("research retention resumes by school ID, wraps and does not advance partial schools",async()=>{
 const {cleanupPilotResearch}=require("../functions/pilot-studio-research.js");
 const ids=["school-a","school-b","school-c"],rows=new Map(),cursorPath="platform_operations/pilot_research_retention_cursor";
 let clock=FIXED,advanceOnDelete=false,conflictOnDelete=false,scans=[];
 for(const id of ids)for(const sub of ["pilot_research_events","pilot_research_quotas"]){
  const path="schools/"+id+"/"+sub+"/row";rows.set(path,{schoolId:id,expiresAt:ts(FIXED-1)});
 }
 const snap=path=>({id:path.split("/").at(-1),ref:{path},exists:rows.has(path),updateTime:ts(10),data:()=>rows.get(path)});
 const db={doc:path=>({path,get:async()=>snap(path)}),
  collection(path){
   if(path==="platform_schools")return {orderBy:()=>({limit:size=>{
    const get=after=>async()=>({docs:ids.filter(id=>!after||id>after).slice(0,size).map(id=>({id,ref:{path:"platform_schools/"+id}}))});
    return {get:get(null),startAfter:after=>({get:get(after)})};
   }})};
   return {where:()=>({limit:size=>({get:async()=>{scans.push(path);return {docs:[...rows.keys()].filter(k=>k.startsWith(path+"/")).slice(0,size).map(snap)};}})})};
  },
  batch(){const pending=[];return {delete(ref,precondition){assert.equal(precondition.lastUpdateTime.toMillis(),10);pending.push(ref.path);},async commit(){for(const path of pending)rows.delete(path);if(advanceOnDelete)clock+=100;if(conflictOnDelete)rows.set(cursorPath,{schema:"pilot_research_retention_cursor_v1",revision:5,afterSchoolId:"school-z"});}};},
  runTransaction:async fn=>fn({get:async ref=>snap(ref.path),set:(ref,value)=>rows.set(ref.path,value)})
 };
 const run=options=>cleanupPilotResearch({db,Timestamp,now:()=>clock,maxSchoolsPerRun:1,maxPerSchool:2,maxCandidates:4,...options});
 let result=await run();assert.equal(result.removed,2);assert.equal(result.reachedEnd,false);assert.equal(rows.get(cursorPath).afterSchoolId,"school-a");
 result=await run();assert.equal(result.removed,2);assert.equal(rows.get(cursorPath).afterSchoolId,"school-b");
 result=await run();assert.equal(result.removed,2);assert.equal(rows.get(cursorPath).afterSchoolId,"school-c");
 result=await run();assert.equal(result.reachedEnd,true);assert.equal(rows.get(cursorPath).afterSchoolId,null);
 rows.set("schools/school-a/pilot_research_events/row",{schoolId:"school-a",expiresAt:ts(FIXED-1)});
 rows.set("schools/school-a/pilot_research_quotas/row",{expiresAt:ts(FIXED-1)});
 advanceOnDelete=true;result=await run({maxRuntimeMs:100});
 assert.equal(result.removed,1);assert.equal(result.reachedEnd,false);assert.equal(rows.get(cursorPath).afterSchoolId,null);assert.ok(rows.has("schools/school-a/pilot_research_quotas/row"));
 advanceOnDelete=false;conflictOnDelete=true;result=await run();assert.equal(result.checkpointConflict,true);assert.equal(rows.get(cursorPath).afterSchoolId,"school-z");
 rows.set(cursorPath,{schema:"invalid",revision:1,afterSchoolId:null});scans=[];
 await assert.rejects(run(),/checkpoint requires review/);assert.equal(scans.length,0);
});
