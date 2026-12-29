import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
const {requireReviewRole,reviewId,validateSubmission,validateLessonContext,decisionPatch}=require("../functions/school-planning-review.js");
const ctx={schoolId:"school-a",uid:"teacher-a"};
const school={state:"active"},member={schoolId:"school-a",status:"active",roles:["teacher"]};
const lesson={schoolId:"school-a",ownerUid:"teacher-a",kind:"lesson",status:"active",revision:2};
const offering={schoolId:"school-a",status:"active",subjectId:"math",yearId:"year",termId:"term",sectionId:"section"};
const assignment={schoolId:"school-a",teacherUid:"teacher-a",offeringId:"class-a",status:"active",subjectId:"math"};
const validate=(l=lesson,o=offering,a=[assignment],r=2)=>validateSubmission(l,o,a,ctx,"class-a",r);
test("actual active membership, not a platform override or another role, is necessary",()=>{
 assert.doesNotThrow(()=>requireReviewRole(school,member,ctx.schoolId,"teacher"));
 for(const m of [null,{...member,schoolId:"other"},{...member,status:"ended"},{...member,roles:["student"]}])
  assert.throws(()=>requireReviewRole(school,m,ctx.schoolId,"teacher"),{code:"permission-denied"});
 assert.throws(()=>requireReviewRole(school,member,ctx.schoolId,"school_admin"),{code:"permission-denied"});
 assert.throws(()=>requireReviewRole({state:"suspended"},member,ctx.schoolId,"teacher"),{code:"permission-denied"});
});
test("only owned active lessons and exact current assignments can be submitted",()=>{
 assert.doesNotThrow(()=>validate());
 for(const l of [{...lesson,ownerUid:"other"},{...lesson,schoolId:"other"},{...lesson,kind:"presentation"},{...lesson,status:"archived"}])
  assert.throws(()=>validate(l),{code:"not-found"});
 assert.throws(()=>validate(lesson,offering,[assignment],1),{code:"failed-precondition"});
 for(const o of [{...offering,schoolId:"other"},{...offering,status:"ended"},{...offering,termId:""}])
  assert.throws(()=>validate(lesson,o),{code:"failed-precondition"});
 for(const a of [[],[{...assignment,schoolId:"other"}],[{...assignment,teacherUid:"other"}],[{...assignment,offeringId:"other"}],[{...assignment,status:"ended"}],[{...assignment,subjectId:"science"}]])
  assert.throws(()=>validate(lesson,offering,a),{code:"permission-denied"});
});
test("review identifiers are stable for retries and distinct across revisions",()=>{
 assert.equal(reviewId("resource",2),reviewId("resource",2));
 assert.notEqual(reviewId("resource",1),reviewId("resource",2));
 assert.throws(()=>reviewId("resource",0),{code:"invalid-argument"});
});
test("decision is single-use, cannot be self-approved and requires revision feedback",()=>{
 const review={schoolId:"school-a",ownerUid:"teacher-a",status:"submitted"};
 const admin={schoolId:"school-a",uid:"admin-a"};
 assert.deepEqual(decisionPatch(review,admin,"approved",""),{status:"approved",feedback:"",reviewerUid:"admin-a"});
 assert.equal(decisionPatch(review,admin,"changes_requested"," clarify objectives ").feedback,"clarify objectives");
 assert.throws(()=>decisionPatch(review,ctx,"approved",""),{code:"permission-denied"});
 assert.throws(()=>decisionPatch({...review,schoolId:"other"},admin,"approved",""),{code:"not-found"});
 assert.throws(()=>decisionPatch({...review,status:"approved"},admin,"changes_requested","x"),{code:"failed-precondition"});
 assert.throws(()=>decisionPatch(review,admin,"changes_requested"," "),{code:"invalid-argument"});
 assert.throws(()=>decisionPatch(review,admin,"published",""),{code:"invalid-argument"});
});

test("a submitted saved lesson must carry the exact verified class scope",()=>{
 const content={schema:"adminerva-school-lesson-v1",plan:{school_id:ctx.schoolId,offering_id:"class-a",class_context:{schoolId:ctx.schoolId,offeringId:"class-a",subjectId:"math",yearId:"year",termId:"term",sectionId:"section"},sessions:[{session_name:"Session 1"}],weekly_overview:{}}};
 assert.doesNotThrow(()=>validateLessonContext({...lesson,content},offering,ctx,"class-a"));
 for(const patch of [{school_id:"other"},{offering_id:"wrong"},{class_context:null},{class_context:{...content.plan.class_context,termId:"wrong"}},{sessions:[]}])
  assert.throws(()=>validateLessonContext({...lesson,content:{...content,plan:{...content.plan,...patch}}},offering,ctx,"class-a"),{code:"failed-precondition"});
});

const {scopeKey,validateAppointment,expiryForTerm}=require("../functions/school-planning-coordinators.js");
test("coordinator grant is exact, effective, school scoped and independent of ordinary teaching membership",()=>{
 const scope={subjectId:"math",yearId:"year",termId:"term"};
 const term={schoolId:ctx.schoolId,status:"active",yearId:"year",endDate:"2099-01-31"};
 const expiry=expiryForTerm(term),grant={...scope,schoolId:ctx.schoolId,coordinatorUid:ctx.uid,status:"active",expiresAtMs:expiry};
 assert.doesNotThrow(()=>validateAppointment(grant,ctx,scope,term,expiry-1));
 for(const g of [null,{...grant,status:"ended"},{...grant,schoolId:"other"},{...grant,coordinatorUid:"other"},{...grant,subjectId:"science"}])
  assert.throws(()=>validateAppointment(g,ctx,scope,term,expiry-1),{code:"permission-denied"});
 assert.throws(()=>validateAppointment(grant,ctx,scope,term,expiry),{code:"permission-denied"});
 assert.throws(()=>validateAppointment(grant,ctx,scope,{...term,endDate:"2098-01-31"},expiry-1),{code:"permission-denied"});
 assert.notEqual(scopeKey(scope),scopeKey({...scope,termId:"other"}));
 assert.throws(()=>expiryForTerm({endDate:"2099-02-30"}),{code:"failed-precondition"});
});
test("coordinator can endorse or return but never finally approve; administrator retains final authority",()=>{
 const review={schoolId:ctx.schoolId,ownerUid:"other",status:"submitted"};
 assert.equal(decisionPatch(review,ctx,"endorsed","Good",true).status,"endorsed");
 assert.throws(()=>decisionPatch(review,ctx,"approved","",true),{code:"invalid-argument"});
 assert.throws(()=>decisionPatch({...review,ownerUid:ctx.uid},ctx,"endorsed","",true),{code:"permission-denied"});
 assert.throws(()=>decisionPatch({...review,status:"endorsed"},ctx,"endorsed","",true),{code:"failed-precondition"});
 assert.equal(decisionPatch({...review,status:"endorsed"},ctx,"approved","").status,"approved");
});

const {mapKey,validateMap}=require("../functions/school-curriculum.js");
test("curriculum identity shares a map across sections but distinguishes program, grade and period",()=>{
 const scope={programId:"program",gradeLevel:"Grade 11",subjectId:"math",yearId:"year",termId:"term"};
 assert.equal(mapKey({...scope,sectionId:"a"}),mapKey({...scope,sectionId:"b"}));
 for(const patch of [{programId:"other"},{gradeLevel:"Grade 12"},{subjectId:"science"},{yearId:"other"},{termId:"other"}])assert.notEqual(mapKey(scope),mapKey({...scope,...patch}));
});
test("official curriculum requires sourced, consistently coded competencies and valid pacing",()=>{
 const content={title:"Math",source:"School-approved guide",units:[{unitId:"unit-a",week:2,title:"Algebra",competencies:[{code:"M1",description:"Solve equations"}]}]};
 assert.deepEqual(validateMap(content,{publish:true}).units[0].competencies,content.units[0].competencies);
 for(const invalid of [{...content,source:""},{...content,units:[]},{...content,units:[{...content.units[0],week:0}]},{...content,units:[{...content.units[0],competencies:[]}]},{...content,units:[{...content.units[0],competencies:[...content.units[0].competencies,{code:"m1",description:"Duplicate"}]}]}])
  assert.throws(()=>validateMap(invalid,{publish:true}),{code:"invalid-argument"});
 assert.doesNotThrow(()=>validateMap({title:"Draft",source:"",units:[]}));
 assert.doesNotThrow(()=>validateMap({...content,units:[content.units[0],{...content.units[0],unitId:"unit-b",week:3}]},{publish:true}));
 assert.throws(()=>validateMap({...content,units:[content.units[0],{...content.units[0],unitId:"unit-b",week:3,competencies:[{code:"M1",description:"Conflicting definition"}]}]},{publish:true}),{code:"invalid-argument"});
});

const {canonicalSelection}=require("../functions/school-curriculum-alignment.js");
const {planningCoverage}=require("../functions/school-curriculum.js");
test("alignment accepts exact published occurrences and replaces untrusted client wording",()=>{
 const publication={mapId:"map",version:1,content:{title:"Math",source:"Approved guide",units:[{unitId:"unit-a",week:1,title:"Algebra",competencies:[{code:"M1",description:"Original wording"}]}]}};
 const choice={mapId:"map",version:1,selections:[{unitId:"unit-a",code:"M1",description:"Forged wording"}]};
 assert.equal(canonicalSelection(choice,publication).selections[0].description,"Original wording");
 for(const selections of [[],[{unitId:"unit-a",code:"unknown"}],[{unitId:"other",code:"M1"}],[choice.selections[0],choice.selections[0]]])
  assert.throws(()=>canonicalSelection({...choice,selections},publication),{code:"invalid-argument"});
 assert.throws(()=>canonicalSelection({...choice,version:2},publication),{code:"failed-precondition"});
});
test("planned coverage counts latest revisions once, excludes returned and older-version plans, and scopes teacher views",()=>{
 const publication={mapId:"map",version:2,content:{units:[{unitId:"unit-a",competencies:[{code:"M1"},{code:"M2"},{code:"M3"}]}]}};
 const alignment={mapId:"map",version:2,selections:[{unitId:"unit-a",code:"M1"}]};
 const row={schoolId:"school",ownerUid:"teacher",offeringId:"class-a",resourceId:"r1",revision:1,status:"approved",curriculumAlignment:alignment};
 const records=[row,{...row,revision:2,status:"changes_requested"},{...row,resourceId:"r2",status:"submitted",curriculumAlignment:{...alignment,selections:[{unitId:"unit-a",code:"M2"}]}},{...row,resourceId:"r3",curriculumAlignment:{...alignment,version:1}},{...row,resourceId:"r4",ownerUid:"other"},{...row,resourceId:"r5",schoolId:"other"}];
 assert.deepEqual(planningCoverage(publication,records,{schoolId:"school",offeringId:"class-a",ownerUid:"teacher"}),{totalOccurrences:3,approvedOccurrences:0,pendingOccurrences:1,representedClasses:1,olderVersionSubmissions:1});
 assert.equal(planningCoverage(publication,records,{schoolId:"school"}).approvedOccurrences,1);
});

const {deliveryId,dayMeetings,validateOutcome,today}=require("../functions/school-instruction-delivery.js");
const {deliveryCoverage}=require("../functions/school-curriculum.js");
test("delivery identity is class/date/slot scoped and official weekday matching uses the date",()=>{
 assert.equal(deliveryId("class-a","2025-01-06","08:00"),deliveryId("class-a","2025-01-06","08:00"));
 for(const args of [["class-b","2025-01-06","08:00"],["class-a","2025-01-07","08:00"],["class-a","2025-01-06","09:00"]])assert.notEqual(deliveryId(...args),deliveryId("class-a","2025-01-06","08:00"));
 assert.throws(()=>deliveryId("class-a","2025-02-30","08:00"),{code:"invalid-argument"});
 assert.deepEqual(dayMeetings({meetings:[{day:"mon",startTime:"08:00",endTime:"08:50",room:"Lab"},{day:"tue",startTime:"08:00",endTime:"08:50"}]},"2025-01-06"),[{startTime:"08:00",endTime:"08:50",room:"Lab"}]);
 assert.equal(today("Asia/Manila",new Date("2025-01-05T16:00:00Z")),"2025-01-06");
});
test("instruction outcomes only count explicitly reported saved competencies, never cancelled meetings",()=>{
 const alignment={selections:[{unitId:"unit-a",code:"M1"}]},base={status:"conducted",mode:"in_person",delivered:[{unitId:"unit-a",code:"M1"}]};
 assert.equal(validateOutcome(base,alignment,"2025-01-06").delivered.length,1);
 assert.deepEqual(validateOutcome({...base,delivered:[]},alignment,"2025-01-06").delivered,[]);
 for(const patch of [{status:"not_conducted"},{status:"rescheduled"},{status:"voided",note:"Correction"},{delivered:[{unitId:"unit-a",code:"M2"}]},{delivered:[base.delivered[0],base.delivered[0]]}])assert.throws(()=>validateOutcome({...base,...patch},alignment,"2025-01-06"),{code:"invalid-argument"});
 assert.throws(()=>validateOutcome({...base,status:"voided",delivered:[]},alignment,"2025-01-06"),{code:"invalid-argument"});
 assert.throws(()=>validateOutcome({...base,status:"rescheduled",delivered:[],followUpDate:"2025-01-05"},alignment,"2025-01-06"),{code:"invalid-argument"});
});
test("reported coverage is deduplicated per exact class and publication, excluding non-delivery and old versions",()=>{
 const publication={mapId:"map",version:2,content:{units:[{unitId:"unit-a",competencies:[{code:"M1"},{code:"M2"}]}]}};
 const row={schoolId:"school",offeringId:"class-a",status:"conducted",alignment:{mapId:"map",version:2},delivered:[{unitId:"unit-a",code:"M1"}]};
 const records=[row,{...row,status:"partial"},{...row,status:"voided"},{...row,status:"rescheduled"},{...row,offeringId:"class-b"},{...row,schoolId:"other"},{...row,alignment:{mapId:"map",version:1}},{...row,alignment:null,delivered:[]}];
 assert.deepEqual(deliveryCoverage(publication,records,{schoolId:"school",offeringId:"class-a"}),{totalOccurrences:2,reportedOccurrences:1,conductedMeetings:4,olderVersionMeetings:1,unmappedMeetings:1});
});

const {deadline,pacingReport}=require("../functions/school-curriculum-pacing.js");
test("pacing deadlines respect period bounds, global week numbering and explicit targets",()=>{
 const p={startDate:"2025-01-06",endDate:"2025-01-24"};
 assert.equal(deadline({week:10},p,10),"2025-01-12");
 assert.equal(deadline({week:12},p,10),"2025-01-24");
 assert.equal(deadline({week:13},p,10),null);
 assert.equal(deadline({week:9},p,10),null);
 assert.equal(deadline({week:10,targetDate:"2025-01-20"},p,10),"2025-01-20");
 assert.equal(deadline({week:10,targetDate:"2025-01-25"},p,10),null);
 assert.equal(deadline({week:1},{endDate:"2025-01-24"}),null);
 assert.throws(()=>validateMap({title:"Draft",source:"",pacingStartWeek:0,units:[]}),{code:"invalid-argument"});
 assert.throws(()=>validateMap({title:"Draft",source:"",units:[{unitId:"a",week:1,title:"A",targetDate:"2025-02-30",competencies:[]}]}),{code:"invalid-argument"});
});
test("pacing distinguishes due today, past target missing evidence, and later reported carryover",()=>{
 const m1={unitId:"a",code:"M1"},m2={unitId:"b",code:"M2"},m3={unitId:"c",code:"M3"};
 const publication={mapId:"map",version:2,content:{pacingStartWeek:10,units:[{unitId:"a",week:10,title:"A",competencies:[{code:"M1",description:"One"}]},{unitId:"b",week:11,title:"B",competencies:[{code:"M2",description:"Two"}]},{unitId:"c",week:12,title:"C",targetDate:"2025-01-19",competencies:[{code:"M3",description:"Three"}]}]}};
 const row={schoolId:"s",offeringId:"a",date:"2025-01-06",startTime:"08:00",status:"rescheduled",alignment:{mapId:"map",version:2},planned:[m1,m2],delivered:[],followUpDate:"2025-01-07"};
 const opts={schoolId:"s",offeringId:"a",period:{startDate:"2025-01-06",endDate:"2025-01-31"},today:"2025-01-19"};
 const records=[row,{...row,date:"2025-01-08",status:"conducted",delivered:[m1]},{...row,date:"2025-01-08",startTime:"09:00",status:"voided",delivered:[m2]},{...row,offeringId:"other",date:"2025-01-08",status:"conducted",delivered:[m2]},{...row,date:"2025-01-09",status:"conducted",alignment:{mapId:"map",version:1},delivered:[m2]},{...row,date:"2025-01-20",status:"conducted",delivered:[m2]}];
 let report=pacingReport(publication,records,opts);
 assert.equal(report.totals.pastDue,1);assert.equal(report.totals.pastDueMissing,0);assert.equal(report.totals.dueTodayMissing,2);assert.equal(report.counts.pastProposedDate,1);assert.deepEqual(report.followUps[0].outstandingCodes,["M2"]);
 report=pacingReport(publication,[...records,{...row,date:"2025-01-10",status:"conducted",delivered:[m2]}],opts);
 assert.equal(report.counts.subsequentlyReported,1);assert.equal(report.counts.pastProposedDate,0);assert.equal(report.totals.reported,2);
 report=pacingReport(publication,[{...row,planned:undefined}],opts);
 assert.equal(report.counts.unlinkedInterruptions,1);assert.equal(report.counts.unreportedFollowUps,0);
});

const {rubricOf,rubricIdentity,canonicalMappings,summarizeEvidence}=require("../functions/school-assessment-curriculum.js");
test("criterion mappings pin exact published competency occurrences and frozen rubric identity",()=>{
 const task={blueprintId:"b",blueprintRevision:1,title:"Assessment",rubric:[{name:"Correctness",points:5},{name:"Style",points:5}]};
 const publication={mapId:"map",version:2,content:{title:"Math",source:"School guide",units:[{unitId:"unit",week:1,title:"Unit",competencies:[{code:"M1",description:"Official"}]}]}};
 const mapping={criterionIndex:0,unitId:"unit",code:"M1",description:"Forged"};
 assert.equal(canonicalMappings([mapping],publication,rubricOf(task))[0].description,"Official");
 assert.throws(()=>canonicalMappings([mapping,mapping],publication,rubricOf(task)),{code:"invalid-argument"});
 assert.throws(()=>canonicalMappings([{...mapping,code:"wrong"}],publication,rubricOf(task)),{code:"invalid-argument"});
 assert.equal(rubricIdentity(task),rubricIdentity({...task,revision:4,published:true,lifecycle:"closed"}));
 assert.notEqual(rubricIdentity(task),rubricIdentity({...task,rubric:[{name:"Changed",points:5},task.rubric[1]]}));
});
test("competency evidence uses only published unambiguous rubric results without multiplying criterion scores",()=>{
 const task={offeringId:"class",submissionSource:"studio",rubric:[{name:"Correctness",points:5},{name:"Design",points:3},{name:"General",points:2}]};
 const grade={schoolId:"s",taskId:"t",offeringId:"class",status:"published",personId:"p",studentUid:"u",gradeSchema:"rubric_v1",evidenceType:"studio",submissionId:"sub",submissionVersion:1,submissionDigest:"digest",revision:2,pending:0,criteria:[{name:"Correctness",maximum:5,awardedPoints:4,pendingPoints:0},{name:"Design",maximum:3,awardedPoints:2,pendingPoints:0},{name:"General",maximum:2,awardedPoints:2,pendingPoints:0}],awarded:8,total:10};
 const alignment={mappings:[{criterionIndex:0,unitId:"unit",code:"M1",description:"Official"},{criterionIndex:1,unitId:"unit",code:"M1",description:"Official"}]};
 const grades=[grade,{...grade,personId:"draft",status:"draft"},{...grade,personId:"scalar",gradeSchema:"legacy_scalar_v1"},{...grade,personId:"converted",legacyScalarConvertedAt:1},{...grade,personId:"dup"},{...grade,personId:"dup",studentUid:"replacement"},{...grade,personId:"bad",total:100},{...grade,personId:"other",schoolId:"other"}];
 const result=summarizeEvidence({grades,task,taskId:"t",schoolId:"s",alignment});
 assert.equal(result.eligibleRows,1);assert.equal(result.excludedRows,5);assert.equal(result.unpublishedRows,1);assert.equal(result.competencies[0].awarded,6);assert.equal(result.competencies[0].possible,8);
});

const {classify,validatePolicy,DEFAULT_POLICY,buildReport}=require("../functions/school-competency-mastery.js");
test("mastery policy is opt-in and requires multiple distinct recent blueprint results",()=>{
 const now=Date.UTC(2026,11,7),p={...DEFAULT_POLICY,enabled:true},sample={taskId:"a",blueprintId:"a",publishedAt:now-1000,percent:90};
 assert.equal(classify([],p,now).status,"not_assessed");
 assert.equal(classify([sample],DEFAULT_POLICY,now).status,"evidence_only");
 assert.equal(classify([sample,{...sample,taskId:"a2",publishedAt:now-2000}],p,now).status,"insufficient_evidence");
 assert.equal(classify([sample,{...sample,taskId:"b",blueprintId:"b",publishedAt:now-91*86400000}],p,now).status,"insufficient_evidence");
 assert.equal(classify([sample,{...sample,taskId:"b",blueprintId:"b",percent:85}],p,now).status,"consistent_at_target");
 assert.equal(classify([sample,{...sample,taskId:"b",blueprintId:"b",percent:70}],p,now).status,"mixed_evidence");
 assert.equal(classify([{...sample,percent:60},{...sample,taskId:"b",blueprintId:"b",percent:70}],p,now).status,"below_target");
 assert.throws(()=>validatePolicy({...p,minimumAssessments:1}),{code:"invalid-argument"});
});
test("mastery report preserves current person identity and excludes stale, duplicate, foreign and retrospective evidence",()=>{
 const now=Date.UTC(2026,11,7),publication={mapId:"map",version:2,content:{title:"Math",source:"School guide",units:[{unitId:"unit",week:1,title:"Unit",competencies:[{code:"M1",description:"Official"}]}]}};
 const task={offeringId:"class",submissionSource:"studio",title:"Assessment",blueprintId:"b1",rubric:[{name:"A",points:10}]};
 const mapping={schoolId:"s",offeringId:"class",mapId:"map",version:2,revision:1,mappings:[{criterionIndex:0,unitId:"unit",code:"M1"}]};
 const t=(taskId,patch={},link={})=>{const x={...task,...patch};return {taskId,task:x,alignment:{...mapping,taskId,rubricFingerprint:rubricIdentity(x),...link}};};
 const g=(taskId,personId,studentUid,points)=>({schoolId:"s",taskId,offeringId:"class",status:"published",personId,studentUid,gradeSchema:"rubric_v1",evidenceType:"studio",submissionId:"sub",submissionVersion:1,submissionDigest:"digest",revision:2,pending:0,criteria:[{name:"A",maximum:10,awardedPoints:points,pendingPoints:0}],awarded:points,total:10,publishedAt:now-1000});
 const people=[{personId:"p",authUid:"new",previousAuthUids:["old"]},{personId:"q",authUid:"q"}],tasks=[t("a"),t("a-copy"),t("b",{blueprintId:"b2"}),t("c",{blueprintId:"b3"},{retrospective:true}),t("d",{blueprintId:"b4"},{version:1}),t("e",{blueprintId:"b5"},{rubricFingerprint:"bad"})];
 const grades=[g("a","p","old",9),g("a-copy","p","new",9),g("b","p","new",7),g("c","p","new",10),g("d","p","new",10),g("e","p","new",10),g("a","q","q",10),g("a","q","q",10),g("b","q","foreign",10),g("b","foreign","foreign",10)];
 const opts={publication,policy:{...DEFAULT_POLICY,enabled:true},people,tasks,grades,schoolId:"s",offeringId:"class",asOf:now};
 const report=buildReport(opts);assert.deepEqual(report.competencies[0].counts,{not_assessed:1,evidence_only:0,insufficient_evidence:0,consistent_at_target:0,mixed_evidence:1,below_target:0});
 assert.equal(report.diagnostics.retrospectiveTasks,1);assert.equal(report.diagnostics.olderVersionTasks,1);assert.equal(report.diagnostics.excludedTasks,1);
 const individual=buildReport({...opts,personId:"p"}).competencies[0];assert.equal(individual.assessments,2);assert.equal(individual.average,80);
});

const {recommendation,caseId,cleanPlan,transition,laterEvidence}=require("../functions/school-curriculum-interventions.js");
test("remediation suggestions distinguish missing evidence from learning difficulty",()=>{
 assert.equal(recommendation("not_assessed",true).type,"evidence_check");
 assert.equal(recommendation("insufficient_evidence",true).type,"evidence_check");
 assert.equal(recommendation("evidence_only",true).type,"evidence_check");
 assert.equal(recommendation("below_target",true).type,"reteach");
 assert.equal(recommendation("mixed_evidence",true).type,"guided_practice");
 assert.equal(recommendation("consistent_at_target",true).type,"enrichment");
 assert.equal(recommendation("below_target",false).type,"evidence_check");
 assert.notEqual(caseId("class","person","map",1,"unit","M1"),caseId("class","person","map",2,"unit","M1"));
 assert.throws(()=>cleanPlan({type:"reteach",activity:"",targetDate:"2026-02-30"}),{code:"invalid-argument"});
});
test("remediation log timeframe and delivery narrative are bounded optional fields",()=>{
 const plan={type:"reteach",activity:"Practice example",targetDate:"2026-12-16"};
 assert.equal(cleanPlan({...plan,frequency:" Twice a week "}).frequency,"Twice a week");
 assert.equal(cleanPlan({...plan,frequency:" "}).frequency,null);
 assert.equal(Object.hasOwn(cleanPlan(plan),"frequency"),false);
 assert.throws(()=>cleanPlan({...plan,frequency:"x".repeat(161)}),{code:"invalid-argument"});
 const record={status:"planned",frequency:"Twice a week"};
 assert.deepEqual(transition(record,{transition:"delivered",deliveryNote:" Practice completed. "},null,{revision:0},1000),{status:"delivered",deliveryNote:"Practice completed."});
 assert.equal(transition(record,{transition:"delivered"},null,{revision:0},1000).deliveryNote,null);
 assert.throws(()=>transition(record,{transition:"delivered",deliveryNote:"x".repeat(601)},null,{revision:0},1000),{code:"invalid-argument"});
 assert.throws(()=>transition({...record,status:"delivered"},{transition:"delivered",deliveryNote:"Again"},null,{revision:0},1000),{code:"failed-precondition"});
});
test("intervention closure is teacher-confirmed, ignores prior tasks and retains evidence references",()=>{
 const row={status:"delivered",deliveredAt:1000,baseline:{sources:[{taskId:"old"}]}},policy={revision:2};
 const indicator={evidence:[{taskId:"old",publishedAt:2000,gradeRevision:2,mappingRevision:1},{taskId:"before",publishedAt:900,gradeRevision:1,mappingRevision:1},{taskId:"new",publishedAt:3000,gradeRevision:1,mappingRevision:1}]};
 assert.deepEqual(laterEvidence(indicator,row).map(e=>e.taskId),["new"]);
 assert.throws(()=>transition(row,{transition:"close",note:"Review"},null,policy,4000),{code:"failed-precondition"});
 assert.equal(transition(row,{transition:"close",note:"Review",confirmWithoutEvidence:true},null,policy,4000).closureType,"closed_without_later_evidence");
 assert.equal(transition(row,{transition:"close",note:"Review"},indicator,policy,4000).closureType,"reviewed_with_later_publication");
 assert.throws(()=>transition({...row,status:"planned"},{transition:"close",note:"Review"},indicator,policy,4000),{code:"failed-precondition"});
 assert.throws(()=>transition({...row,status:"closed"},{transition:"delivered"},null,policy,4000),{code:"failed-precondition"});
});

test("shared instruction workspace retains context and lazily mounts detailed views",async()=>{
 const prior=globalThis.document;
 class Node {
  constructor(tag){this.tagName=tag;this.children=[];this.hidden=false;this.isConnected=true;this.attributes={};this.classList={toggle:()=>{}};this._text="";}
  set textContent(value){this._text=String(value);this.children=[];}
  get textContent(){return this._text+this.children.map(x=>x.textContent||"").join("");}
  append(...nodes){this.children.push(...nodes);}
  replaceChildren(...nodes){this._text="";this.children=[];this.append(...nodes);}
  setAttribute(name,value){this.attributes[name]=value;}
 }
 globalThis.document={createElement:tag=>new Node(tag)};
 try{
  const {mountInstructionWorkspace}=await import("../js/lesson-review/instruction-workspace.mjs");
  const host=new Node("div"),calls=[];
  const call=async(action,fields)=>{calls.push([action,fields]);if(action==="get_curriculum_planning_coverage")return {planned:{approvedOccurrences:2,totalOccurrences:4,pendingOccurrences:1},scope:"map"};if(action==="get_curriculum_material_coverage")return {schoolId:"school-a",offeringId:"class-a",mapId:"map-a",publishedVersion:2,materials:{totalUnits:4,coveredUnits:1,activeMaterials:2,currentVersionMaterials:1,olderVersionMaterials:1,unlinkedMaterials:0,inconsistentMaterials:0,units:[{unitId:"a",title:"Algebra",week:1,materialCount:1},{unitId:"b",title:"Geometry",week:2,materialCount:0},{unitId:"c",title:"Statistics",week:3,materialCount:0},{unitId:"d",title:"Probability",week:4,materialCount:0}]}};if(action==="get_curriculum_pacing")return {mapId:"map-a",publishedVersion:2,pacing:{totals:{pastDueMissing:0,reported:1,total:4},counts:{pastProposedDate:0},units:[{unitId:"a",reported:0,total:1},{unitId:"b",reported:1,total:1},{unitId:"c",reported:0,total:1},{unitId:"d",reported:0,total:1}]}};if(action==="list_class_assessment_alignment")return {assessments:[]};if(action==="list_interventions")return {summary:{planned:0,delivered:0,closed:0,olderVersion:0}};if(action==="list_delivery")return {records:[],nextCursor:null};throw Error("Unexpected action "+action);};
  const workspace=mountInstructionWorkspace({host,call,isCurrent:()=>true,offeringId:"class-a",scope:"coordinator"});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(workspace.activeView(),"overview");
  assert.equal(calls.length,5);assert.ok(host.textContent.includes("50% · Approved planned alignment"));assert.ok(host.textContent.includes("25% · Units with published materials"));assert.ok(host.textContent.includes("Publication is not evidence of delivery."));assert.ok(host.textContent.includes("Week 1 · Algebra"));assert.ok(host.textContent.includes("0 / 1 competency occurrences explicitly reported covered"));
  assert.ok(calls.every(([,fields])=>fields.offeringId==="class-a"&&fields.scope==="coordinator"));
  assert.equal(calls.find(([action])=>action==="list_interventions")[1].summaryOnly,true);
  workspace.open("delivery");await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls.filter(([action])=>action==="list_delivery").length,1);
  workspace.open("overview");workspace.open("delivery");await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls.filter(([action])=>action==="list_delivery").length,1);
  workspace.dispose();assert.equal(host.children.length,0);
 }finally{globalThis.document=prior;}
});

test("curriculum editor retains draft on refresh and uncertain mutation failures",async()=>{
 const prior=globalThis.document,priorConfirm=globalThis.confirm;
 class Node {
  constructor(tag){this.tagName=tag;this.children=[];this.value="";this.disabled=false;this.isConnected=true;this.events={};this._text="";}
  set textContent(v){this._text=String(v);this.children=[];}
  get textContent(){return this._text+this.children.map(x=>x.textContent).join("");}
  append(...nodes){for(const n of nodes)n.parent=this;this.children.push(...nodes);}
  replaceChildren(...nodes){this._text="";this.children=[];this.append(...nodes);}
  before(n){const i=this.parent.children.indexOf(this);n.parent=this.parent;this.parent.children.splice(i,0,n);}
  setAttribute(){}
  addEventListener(name,fn){this.events[name]=fn;}
  querySelectorAll(selector){return this.children.flatMap(n=>[...(selector.split(",").includes(n.tagName)?[n]:[]),...n.querySelectorAll(selector)]);}
 }
 globalThis.document={createElement:tag=>new Node(tag)};globalThis.confirm=()=>true;
 try{
  const {mountCurriculumMap}=await import("../js/lesson-review/curriculum-map.mjs");
  const host=new Node("div"),calls=[];
  const snapshot={subjectName:"Science",scope:{gradeLevel:"6"},revision:1,publishedVersion:0,canPublish:true,draft:{title:"Original",source:"Official",units:[{unitId:"u1",week:1,title:"Unit A",contentStandard:"",performanceStandard:"",competencies:[{code:"C1",description:"First line\nSecond line"}]}]}};
  let failRead=false,failWrite=true;
  const call=async(action,fields)=>{calls.push([action,fields]);if(action==="get_curriculum_map"){if(failRead)throw Error("Network unavailable");return snapshot;}if(action==="save_curriculum_map"){if(failWrite)throw Error("Connection lost");return {revision:2};}throw Error("Unexpected action "+action);};
  const editor=mountCurriculumMap({host,call,isCurrent:()=>true,offeringId:"class-a",scope:"school"});
  await new Promise(resolve=>setImmediate(resolve));
  const getButton=name=>host.querySelectorAll("button").find(n=>n.textContent===name);
  const title=host.querySelectorAll("input").find(n=>n.value==="Original");
  title.value="Edited title";
  title.parent.parent.events.input();
  failRead=true;await getButton("Refresh curriculum").onclick();
  assert.equal(title.value,"Edited title");assert.ok(host.textContent.includes("Existing content is retained"));assert.equal(editor.hasUnsaved(),true);
  await getButton("Save curriculum draft").onclick();
  const request=calls.find(([a])=>a==="save_curriculum_map")[1];
  assert.equal(request.expectedRevision,1);assert.equal(request.content.title,"Edited title");
  assert.equal(request.content.units[0].competencies[0].description,"First line\nSecond line");
  assert.equal(getButton("Save curriculum draft").disabled,true);assert.equal(getButton("Publish saved draft").disabled,true);
  await getButton("Save curriculum draft").onclick();assert.equal(calls.filter(([a])=>a==="save_curriculum_map").length,1);
  failRead=false;await getButton("Refresh curriculum").onclick();
  assert.equal(editor.hasUnsaved(),false);assert.equal(getButton("Save curriculum draft").disabled,false);
  editor.dispose();
 }finally{globalThis.document=prior;globalThis.confirm=priorConfirm;}
});

test("curriculum exchange round trips without transferring authority or changing wording",async()=>{
 const {encodeExchange,decodeExchange,validateDraft,summarizeDraft,competencyLines,parseCompetencies}=await import("../js/lesson-review/curriculum-exchange.mjs");
 const unit={unitId:"u1",week:1,title:"Energy",contentStandard:"Content",performanceStandard:"Performance",competencies:[{code:"S1",description:"Exact wording\nSecond line"}]};
 const content={title:"Science",source:"Approved school source",pacingStartWeek:1,units:[unit]};
 const validated=validateDraft(content,{publish:true});
 assert.deepEqual(decodeExchange(encodeExchange(content,"Grade 6 Science")).content,validated);
 const malicious=JSON.parse(encodeExchange(content));malicious.schoolId="foreign";malicious.content.scope={schoolId:"foreign"};malicious.content.units[0].offeringId="foreign-class";
 const decoded=decodeExchange(JSON.stringify(malicious));
 assert.deepEqual(decoded.content,validated);assert.equal(Object.hasOwn(decoded,"schoolId"),false);
 assert.deepEqual(parseCompetencies(competencyLines(unit.competencies),unit.competencies),unit.competencies);
 assert.deepEqual(parseCompetencies("A\tFirst wording\r\nB | Second | wording"),[{code:"A",description:"First wording"},{code:"B",description:"Second | wording"}]);
 assert.deepEqual(parseCompetencies("A | Wording\twith tab"),[{code:"A",description:"Wording\twith tab"}]);
 assert.deepEqual(summarizeDraft(validated),{units:1,occurrences:1,uniqueCodes:1});
 assert.throws(()=>decodeExchange("{broken"),/Invalid JSON/);
 assert.throws(()=>decodeExchange(JSON.stringify({...malicious,version:2})),/Unsupported/);
 assert.throws(()=>decodeExchange("x".repeat(1000001)),/1 MB/);
 assert.throws(()=>validateDraft({...content,units:[unit,{...unit}]}),/duplicate unit/);
 assert.throws(()=>validateDraft({...content,units:[{...unit,competencies:[...unit.competencies,{code:"s1",description:"Other"}]}]}),/duplicate competency/);
 assert.throws(()=>validateDraft({...content,units:[unit,{...unit,unitId:"u2",competencies:[{code:"s1",description:"Other"}]}]}),/conflicting wording/);
 assert.throws(()=>validateDraft({...content,units:[{...unit,targetDate:"2026-02-30"}]}),/invalid target/);
 assert.throws(()=>validateDraft({...content,source:""},{publish:true}),/Official source/);
 assert.throws(()=>validateDraft({...content,units:[{...unit,competencies:[]}]},{publish:true}),/1–40/);
});
test("academic search retains selected verified class and never invents options",async()=>{
 const {filterAcademicOptions}=await import("../js/lesson-review/curriculum-exchange.mjs");
 const options=[{offeringId:"a",label:"Science · Grade 6 · Sampaguita"},{offeringId:"b",label:"Math · Grade 9 · Amethyst"}];
 assert.deepEqual(filterAcademicOptions(options,"grade 9 MATH"),[options[1]]);
 assert.deepEqual(filterAcademicOptions(options,"science","b"),options);
 assert.deepEqual(filterAcademicOptions(options,"nonexistent","foreign"),[]);
 assert.deepEqual(filterAcademicOptions(options,""),options);
});

test("curriculum rollover resets explicit dates without mutating source and retains standards",async()=>{
 const {prepareRollover}=await import("../js/lesson-review/curriculum-exchange.mjs");
 const unit={unitId:"u1",week:1,title:"Energy",targetDate:"2026-12-16",contentStandard:"Standard",performanceStandard:"Performance",competencies:[{code:"A",description:"Exact wording"}]};
 const source={title:"Science",source:"Official",pacingStartWeek:1,units:[unit]};
 const result=prepareRollover(source);
 assert.equal(result.removedDates,1);assert.equal(Object.hasOwn(result.content.units[0],"targetDate"),false);
 assert.equal(result.content.units[0].contentStandard,"Standard");assert.equal(source.units[0].targetDate,"2026-12-16");
 assert.equal(prepareRollover(source,{clearDates:false}).content.units[0].targetDate,"2026-12-16");
});
test("review search and coverage indicators use known evidence only",async()=>{
 const {matchesReview,coverageRatio}=await import("../js/lesson-review/curriculum-exchange.mjs");
 const row={title:"Lesson 1",ownerName:"Teacher A",lessonSummary:{subject:"Science",week:"Week 4",term:"Term 1"}};
 assert.equal(matchesReview(row,"science week 4"),true);
 assert.equal(matchesReview(row,"math"),false);
 assert.deepEqual(coverageRatio(2,4),{reported:2,total:4,percent:50});
 assert.deepEqual(coverageRatio(0,4),{reported:0,total:4,percent:0});
 for(const [a,b] of [[0,0],[5,4],[-1,4],[null,4],[2,undefined]])assert.equal(coverageRatio(a,b),null);
});

test("spreadsheet curriculum import handles quoted fields and rejects conflicting rows",async()=>{
 const {CSV_COLUMNS,parseCurriculumCsv}=await import("../js/lesson-review/curriculum-exchange.mjs");
 const header=CSV_COLUMNS.join(","),meta={title:"Science",source:"Official source",pacingStartWeek:1};
 const first='u1,1,Energy,,"Content, standard",Performance,A,"Exact ""wording""\nSecond line"';
 const second='u1,1,Energy,,"Content, standard",Performance,B,Second';
 const result=parseCurriculumCsv("\uFEFF"+header+"\r\n"+first+"\r\n"+second,meta);
 assert.equal(result.units.length,1);assert.equal(result.units[0].competencies.length,2);
 assert.equal(result.units[0].contentStandard,"Content, standard");
 assert.equal(result.units[0].competencies[0].description,'Exact "wording"\nSecond line');
 assert.throws(()=>parseCurriculumCsv(header+"\n"+first+"\n"+second.replace(",1,Energy",",2,Energy"),meta),/inconsistent unit/);
 assert.throws(()=>parseCurriculumCsv(header+"\n"+first+"\n"+first,meta),/duplicate competency/);
 assert.throws(()=>parseCurriculumCsv(header+'\nu1,1,"broken',meta),/Unclosed/);
 assert.throws(()=>parseCurriculumCsv("invalid,header\n1,2",meta),/exact column headers/);
 assert.throws(()=>parseCurriculumCsv(header+"\nu1,1,Energy,,,,A",meta),/eight columns/);
});
test("school curriculum library groups equivalent sections but not different academic scopes",async()=>{
 const {groupCurriculumContexts}=await import("../js/lesson-review/curriculum-exchange.mjs");
 const context={programId:"p",programName:"Elementary",gradeLevel:"6",subjectId:"science",subjectName:"Science",yearId:"y",yearName:"2026–27",termId:"t",termName:"Term 1"};
 const result=groupCurriculumContexts([{...context,offeringId:"a"},{...context,offeringId:"b"},{...context,offeringId:"c",yearId:"next"},{...context,offeringId:"d",gradeLevel:"5"},{offeringId:"incomplete"}]);
 assert.equal(result.length,3);assert.equal(result.find(x=>x.offeringId==="a").sectionCount,2);
 assert.ok(!result.some(x=>x.offeringId==="b"||x.offeringId==="incomplete"));
});

test("curriculum readiness counts only verified map states and retains pathway context",async()=>{
 const {groupCurriculumContexts,summarizeReadiness}=await import("../js/lesson-review/curriculum-exchange.mjs");
 const context={programId:"p",programName:"SHS",gradeLevel:"11",subjectId:"math",subjectName:"Math",yearId:"y",yearName:"2026–27",termId:"t",termName:"Term 1"};
 const groups=groupCurriculumContexts([{...context,offeringId:"a",pathway:"Academic",rosterMode:"section"},{...context,offeringId:"b",pathway:"TechPro",rosterMode:"selective"},{...context,offeringId:"c",gradeLevel:"12"}]);
 assert.equal(groups.length,2);
 assert.deepEqual(groups.find(x=>x.offeringId==="a").pathwayLabels,["Academic","TechPro"]);
 assert.deepEqual(groups.find(x=>x.offeringId==="a").rosterModes,["section","selective"]);
 const states=new Map([["a",{state:"unpublished_changes"}]]);
 const totals=summarizeReadiness(groups,states);
 assert.equal(totals.unpublished_changes,1);
 assert.equal(totals.unchecked,1);
 assert.equal(totals.published,0);
});

test("published material coverage counts exact class and current unit once, not instruction",()=>{
 const {materialCoverage}=require("../functions/school-curriculum.js");
 const publication={mapId:"map",version:2,content:{units:[{unitId:"a",title:"A",week:1},{unitId:"b",title:"B",week:2}]}};
 const scope={schoolId:"school",offeringId:"class"},row={...scope,kind:"material",authorRole:"teacher",status:"active",curriculumUnit:{mapId:"map",version:2,unitId:"a"}};
 assert.deepEqual(materialCoverage(publication,[row,row,{...row,curriculumUnit:null},{...row,curriculumUnit:{mapId:"map",version:1,unitId:"old"}},{...row,curriculumUnit:{mapId:"map",version:2,unitId:"wrong"}},{...row,curriculumUnit:{mapId:"foreign",version:2,unitId:"a"}},{...row,curriculumUnit:{mapId:"map",version:3,unitId:"a"}},{...row,status:"archived"},{...row,schoolId:"foreign"},{...row,offeringId:"other"},{...row,authorRole:"student"},{...row,kind:"announcement"}],scope),{totalUnits:2,coveredUnits:1,activeMaterials:7,currentVersionMaterials:2,olderVersionMaterials:1,unlinkedMaterials:1,inconsistentMaterials:3,units:[{unitId:"a",title:"A",week:1,materialCount:2},{unitId:"b",title:"B",week:2,materialCount:0}]});
});

test("unit progress joins only complete, consistent current publications and preserves explicit zero counts",async()=>{
 const {unitProgressRows}=await import("../js/lesson-review/instruction-workspace.mjs");
 const m={mapId:"m",publishedVersion:2,materials:{units:[{unitId:"a",title:"A",week:1,materialCount:0},{unitId:"b",title:"B",week:2,materialCount:3}]}};
 const p={mapId:"m",publishedVersion:2,pacing:{units:[{unitId:"b",reported:0,total:2,status:"past_target"},{unitId:"a",reported:1,total:1,status:"reported"}]}};
 const rows=unitProgressRows(m,p);
 assert.deepEqual(rows.map(r=>[r.unitId,r.materialCount,r.reported,r.total]),[["a",0,1,1],["b",3,0,2]]);
 for(const stale of [{...p,publishedVersion:3},{...p,mapId:"other"},{...p,limited:true},{...p,pacing:{units:[p.pacing.units[0]]}},{...p,pacing:{units:[p.pacing.units[0],p.pacing.units[0]]}},{...p,pacing:{units:[{...p.pacing.units[0],reported:3},p.pacing.units[1]]}}])assert.equal(unitProgressRows(m,stale),null);
 assert.equal(unitProgressRows({...m,limited:true},p),null);
 assert.equal(unitProgressRows({...m,publishedVersion:0},{...p,publishedVersion:0}),null);
});
