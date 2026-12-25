import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
const deps=require("../functions/school-academic-deliberation.js");
function checks({normalizeCriteria,standing,sessionTransition,writable}){
 const criteria=normalizeCriteria({passingGrade:76,borderlineGrade:79,awards:[{name:"Merit",minimumAverage:90,minimumSubjectGrade:85}]});
 let n=0;const ck=x=>{assert.ok(x);n++;},reject=fn=>{assert.throws(fn);n++;};
 const g=(a,b)=>[{subjectId:"s1",finalGrade:a},{subjectId:"s2",finalGrade:b}];
 ck(standing(g(90,91),criteria).average===90.5);
 ck(standing(g(90,90),criteria).awardCandidates[0]==="Merit");
 ck(standing(g(100,84),criteria).flags.includes("award_subject_minimum_review"));
 ck(standing(g(100,84),criteria).awardCandidates.length===0);
 ck(standing(g(75,100),criteria).flags.includes("below_passing_grade"));
 ck(standing(g(79,100),criteria).flags.includes("borderline_grade"));
 ck(!standing(g(null,90),criteria).complete);
 ck(!standing([{subjectId:"s",finalGrade:90},{subjectId:"s",finalGrade:95}],criteria).complete);
 ck(!standing([],criteria).complete);
 reject(()=>normalizeCriteria({passingGrade:80,borderlineGrade:79,awards:[]}));
 reject(()=>normalizeCriteria({passingGrade:"76",borderlineGrade:79,awards:[]}));
 reject(()=>normalizeCriteria({passingGrade:76,borderlineGrade:79,awards:[{name:"A",minimumAverage:101,minimumSubjectGrade:85}]}));
 reject(()=>normalizeCriteria({passingGrade:76,borderlineGrade:79,awards:[{name:"A",minimumAverage:90,minimumSubjectGrade:85},{name:"a",minimumAverage:90,minimumSubjectGrade:85}]}));
 const row={state:"scheduled",revision:1,opensAt:100,closesAt:200};
 ck(sessionTransition(row,"open_deliberation",100,"Reviewed") === "open");
 reject(()=>sessionTransition(row,"open_deliberation",99,"Reviewed"));
 reject(()=>sessionTransition(row,"open_deliberation",200,"Reviewed"));
 const open={...row,state:"open"};
 ck(writable(open,199));ck(!writable(open,200));ck(!writable(row,150));
 ck(sessionTransition(open,"close_deliberation",210,"Reviewed") === "closed");
 reject(()=>sessionTransition(open,"reopen_deliberation",150,"Reopen reason"));
 ck(sessionTransition({...open,state:"closed"},"reopen_deliberation",300,"Reopen reason") === "open");
 reject(()=>sessionTransition({...open,state:"closed"},"reopen_deliberation",300,"short"));
 return n;
}
test("deliberation criteria, incomplete evidence, flags and time-bounded transitions",()=>assert.equal(checks(deps),23));
async function accessChecks({deliberationOperation}){
 const schoolId="school",prefix="schools/school/",scope={schoolId,yearId:"year",programId:"program",termId:"term",sectionId:"section"};
 const active={schoolId,status:"active"},ctx={schoolId,uid:"admin",platformOverride:false};
 const records=new Map([["platform_schools/school",{state:"active"}],[prefix+"memberships/admin",{...active,personId:"admin-p",roles:["school_admin"]}],[prefix+"people/admin-p",{...active,kind:"staff",authUid:"admin"}],[prefix+"academic_years/year",active],[prefix+"academic_programs/program",active],[prefix+"terms/term",{...active,yearId:"year",programId:"program"}],[prefix+"sections/section",{...active,programId:"program"}]]);
 let reads=0,writes=0;
 const db={doc:path=>({path}),collection:path=>{const q={query:true,path,where:()=>q,limit:()=>q};return q;},runTransaction:async fn=>fn({get:async ref=>{reads++;return ref.query?{size:0,docs:[]}:{data:()=>records.get(ref.path)};},create:()=>{writes++},update:()=>{writes++}})};
 const opts={db,ctx,prefix,input:{...scope,action:"get_deliberation"},environment:{ADMINERVA_ENABLE_DELIBERATION:"true"}};
 let n=0;const ck=v=>{assert.ok(v);n++;};const reject=async(fn,code)=>{await assert.rejects(fn,e=>e.code===code);n++;};
 await reject(()=>deliberationOperation({...opts,environment:{}}),"failed-precondition");ck(reads===0);
 await reject(()=>deliberationOperation({...opts,ctx:{...ctx,platformOverride:true}}),"permission-denied");ck(reads===0);
 const metadata=await deliberationOperation(opts);ck(metadata.canSchedule&&!metadata.canReview&&metadata.session===null);
 await reject(()=>deliberationOperation({...opts,input:{...scope,action:"preview_deliberation"}}),"permission-denied");
 records.set(prefix+"memberships/admin",{...active,personId:"admin-p",roles:["teacher"]});
 await reject(()=>deliberationOperation(opts),"permission-denied");
 records.set(prefix+"memberships/admin",{...active,personId:"admin-p",roles:["school_admin"]});
 records.set(prefix+"sections/section",{...active,schoolId:"foreign",programId:"program"});
 await reject(()=>deliberationOperation(opts),"failed-precondition");
 ck(writes===0);return n;
}
test("deliberation activation and school scope fail closed without writes",async()=>assert.equal(await accessChecks(deps),9));

function contextChecks({normalizeCriteria,normalizeObservation,normalizeAwardDecision,normalizeFollowUp,projectAttendance}){
 let n=0;const ck=x=>{assert.ok(x);n++;},reject=fn=>{assert.throws(fn);n++;};
 const criteria=normalizeCriteria({passingGrade:76,borderlineGrade:80,awards:[],conductValues:["Respect","Responsibility"]});
 ck(criteria.conductValues.length===2);
 reject(()=>normalizeCriteria({...criteria,conductValues:["Respect"," respect "]}));
 ck(normalizeObservation({value:"Respect",observation:"observed_strength",note:"Helped a classmate with assigned work."},criteria).value==="Respect");
 reject(()=>normalizeObservation({value:"Unknown",observation:"observed_strength",note:"Observed classroom activity."},criteria));
 reject(()=>normalizeObservation({value:"Respect",observation:"invalid",note:"Observed classroom activity."},criteria));
 reject(()=>normalizeObservation({value:"Respect",observation:"needs_support",note:"short"},criteria));
 const student={standing:{complete:true,awardCandidates:["Merit"]},grades:[{offeringId:"class",revision:2}]};
 ck(normalizeAwardDecision({awardReview:"academic_eligibility_confirmed",awardName:"Merit"},student).awardName==="Merit");
 reject(()=>normalizeAwardDecision({awardReview:"academic_eligibility_confirmed",awardName:"Other"},student));
 reject(()=>normalizeAwardDecision({awardReview:"academic_eligibility_confirmed",awardName:"Merit"},{...student,standing:{...student.standing,complete:false}}));
 reject(()=>normalizeAwardDecision({awardReview:"reviewed",awardName:"Merit"},student));
 const now=1000,followUp={ownerPersonId:"teacher",dueAt:now+10000,offeringId:"class"};
 const referral={decision:"correction_referral",conductReview:"reviewed",awardReview:"reviewed",followUp};
 ck(normalizeFollowUp(referral,student,["teacher"],now).officialRevision===2);
 reject(()=>normalizeFollowUp({...referral,followUp:{...followUp,offeringId:"other"}},student,["teacher"],now));
 reject(()=>normalizeFollowUp(referral,student,["other"],now));
 reject(()=>normalizeFollowUp({...referral,followUp:{...followUp,dueAt:now}},student,["teacher"],now));
 ck(normalizeFollowUp({decision:"retain",conductReview:"reviewed",awardReview:"reviewed"},student,["teacher"],now)===null);
 reject(()=>normalizeFollowUp({decision:"retain",conductReview:"follow_up_required",awardReview:"reviewed"},student,["teacher"],now));
 const scope={schoolId:"school",yearId:"year",sectionId:"section"},dates=["2026-12-07","2026-12-08","2026-12-09","2026-12-10","2026-12-11"];
 const doc=row=>({exists:!!row,data:()=>row});
 const day=(i,entries,dayType="instruction")=>({...scope,date:dates[i],status:"active",revision:1,dayType,entries});
 const records=[doc(day(0,{a:{status:"present",note:"private"},b:{status:"absent"}})),doc(day(1,{a:{status:"unmarked"}})),doc(null),doc(day(3,{},"holiday")),doc(day(4,{a:{status:"late"},b:{status:"present"}}))];
 const calendar=dates.map((_,i)=>({type:i===3||i===4?"holiday":"instruction",revision:i===3||i===4?1:0}));
 const schedule={revision:1,versions:[{effectiveFrom:"2026-12-01",weekdays:[1,2,3,4,5]}]};
 const args={scope,dates,records,calendar,schedule,personIds:["a","b"]},result=projectAttendance(args);
 ck(result.students.a.present===1&&result.students.a.late===0&&result.students.a.absent===0);
 ck(result.students.a.unmarked===1);
 ck(result.students.b.absent===1&&result.students.b.notOnSavedRoster===1);
 ck(result.coverage.missing===1&&result.coverage.conflicts===1&&result.coverage.closures===1);
 ck(!JSON.stringify(result).includes("private"));
 reject(()=>projectAttendance({...args,records:[doc({...day(0,{a:{status:"present"}}),schoolId:"foreign"}),...records.slice(1)]}));
 reject(()=>projectAttendance({...args,records:[doc(day(0,{a:{status:"invalid"}})),...records.slice(1)]}));
 return n;
}
test("attendance context, configured conduct observations, academic award confirmation and exact follow-up validation",()=>{
 const {projectAttendance}=require("../functions/school-deliberation-attendance.js");
 assert.equal(contextChecks({...deps,projectAttendance}),23);
});

function outcomeChecks({conductScale,normalizeConsolidation,conductCurrent,conductDecision,correctionOutcome,nextFollowUp,closedBinding,releaseMatches}){
 let n=0;const ck=v=>{assert.ok(v);n++;},reject=fn=>{assert.throws(fn);n++;};
 const criteria={conductValues:["Respect","Responsibility"],conductScale:conductScale(["Consistent","Developing"],["Respect","Responsibility"])};
 ck(criteria.conductScale.length===2);reject(()=>conductScale(["One"],["Respect"]));reject(()=>conductScale(["Good"," good "],["Respect"]));reject(()=>conductScale(["Good","Fair"],[]));
 const observations=[{value:"Respect",observation:"observed_strength"},{value:"Responsibility",observation:"needs_support"}];
 const payload={ratings:[{value:"Respect",rating:"Consistent"},{value:"Responsibility",rating:"Developing"}],reason:"Reviewed documented observations."};
 const consolidation=normalizeConsolidation(payload,criteria,observations);ck(consolidation.ratings.length===2);
 reject(()=>normalizeConsolidation(payload,criteria,[observations[0]]));reject(()=>normalizeConsolidation({...payload,ratings:[payload.ratings[0],payload.ratings[0]]},criteria,observations));
 reject(()=>normalizeConsolidation({...payload,ratings:[{value:"Respect",rating:"Unknown"},payload.ratings[1]]},criteria,observations));
 const submitted={...consolidation,revision:3,state:"submitted",adviserPersonId:"adviser",observationDigest:"obs"};
 ck(conductCurrent(submitted,"obs",criteria));ck(!conductCurrent(submitted,"changed",criteria));
 reject(()=>conductDecision(submitted,"adviser","approve","Reviewed evidence.","obs",criteria));
 reject(()=>conductDecision(submitted,"leader","approve","Reviewed evidence.","changed",criteria));
 const approved={...submitted,...conductDecision(submitted,"leader","approve","Reviewed evidence.","obs",criteria)};ck(approved.state==="approved"&&conductCurrent(approved,"obs",criteria));ck(!conductCurrent({...approved,approvedByPersonId:"adviser"},"obs",criteria));
 ck(conductDecision(submitted,"leader","return","Review more evidence.","obs",criteria).state==="returned");
 const scope={schoolId:"school",yearId:"year",programId:"program",termId:"term",sectionId:"section"},review={...scope,personId:"student",revision:4,decision:"correction_referral",followUp:{ownerPersonId:"teacher",offeringId:"class",officialRevision:1}};
 const caseRow={...scope,personId:"student",offeringId:"class",officialRevision:1,caseId:"case",state:"applied",revision:5,appliedRevision:2};
 const outcome=correctionOutcome(caseRow,scope,review);ck(outcome.appliedRevision===2);
 ck(!correctionOutcome({...caseRow,schoolId:"foreign"},scope,review));ck(!correctionOutcome({...caseRow,state:"submitted_for_review"},scope,review));ck(!correctionOutcome({...caseRow,appliedRevision:1},scope,review));
 const base={review,leader:"leader",actor:"teacher",action:"report_follow_up",reason:"Formal case was resolved.",caseOutcome:outcome,now:1000};
 const reported=nextFollowUp(base);ck(reported.state==="reported");
 reject(()=>nextFollowUp({...base,actor:"leader"}));reject(()=>nextFollowUp({...base,caseOutcome:null}));
 const verify={...base,actor:"leader",action:"verify_follow_up",prior:reported};ck(nextFollowUp(verify).state==="resolved");
 reject(()=>nextFollowUp({...verify,actor:"teacher"}));reject(()=>nextFollowUp({...verify,caseOutcome:{...outcome,caseRevision:6}}));ck(nextFollowUp({...verify,action:"return_follow_up"}).state==="returned");
 const binding={personId:"student",registrationId:"reg",reviewRevision:4,contextDigest:"context",conductRevision:3,gradeBindings:[{offeringId:"class",subjectId:"subject",revision:1,sourceDigest:"digest"}]};
 const closure={...scope,sessionId:"session",revision:8,studentBindings:[binding]};
 ck(closedBinding(closure,scope,"student","reg","session",8)===binding);ck(!closedBinding(closure,scope,"student","wrong","session",8));ck(!closedBinding({...closure,studentBindings:[binding,binding]},scope,"student","reg","session",8));
 const g=binding.gradeBindings[0],head={schoolId:"school",offeringId:"class",revision:1,releasedRevision:1,sourceDigest:"digest",officialRecording:{schoolId:"school",offeringId:"class",finalizationRevision:1,sourceDigest:"digest"}},grade={...scope,personId:"student",offeringId:"class",subjectId:"subject",finalizationRevision:1,sourceDigest:"digest",status:"finalized",finalGrade:90};
 ck(releaseMatches(head,grade,g,scope,"student"));ck(!releaseMatches({...head,releasedRevision:0},grade,g,scope,"student"));ck(!releaseMatches({...head,academicRecordReview:{state:"pending"}},grade,g,scope,"student"));ck(!releaseMatches(head,{...grade,personId:"other"},g,scope,"student"));ck(!releaseMatches(head,grade,{...g,sourceDigest:"different"},scope,"student"));
 return n;
}
test("independent conduct approval, follow-up verification and closed Registrar evidence bindings",()=>{
 const outcomes=require("../functions/school-deliberation-outcomes.js"),context=require("../functions/school-deliberation-record-context.js");
 assert.equal(outcomeChecks({...outcomes,...context}),34);
});

function awardPolicyChecks({normalizeAwards,normalizePolicy,validPolicy,compatibleConduct,evaluateAward}){
 let n=0;const ck=v=>{assert.ok(v);n++;},reject=fn=>{assert.throws(fn);n++;};
 const raw={name:"Merit",minimumAverage:90.25,minimumSubjectGrade:85,acceptableConductRatings:["Consistent"],maximumAbsences:2,maximumLateDays:1};
 const award=normalizeAwards([raw])[0];ck(award.minimumAverage===90.25);
 reject(()=>normalizeAwards([{...raw,minimumAverage:90.251}]));
 reject(()=>normalizeAwards([raw,{...raw,name:"merit"}]));reject(()=>normalizeAwards([{...raw,maximumAbsences:-1}]));reject(()=>normalizeAwards([{...raw,maximumLateDays:1.5}]));reject(()=>normalizeAwards([{...raw,acceptableConductRatings:["Good"," good "]}]));
 const scope={schoolId:"school",yearId:"year",programId:"program",termId:"term"};
 const policy=normalizePolicy({awards:[award],averageMethod:"equal_subject_unrounded_v1",selectionMode:"one_per_period",approverPersonId:"approver"});
 ck(validPolicy({...scope,...policy,revision:1},scope));ck(!validPolicy({...scope,...policy,revision:1,schoolId:"foreign"},scope));reject(()=>normalizePolicy({...policy,averageMethod:"unspecified"}));reject(()=>normalizePolicy({...policy,awards:[]}));
 ck(compatibleConduct(policy.awards,["Respect"],["Consistent","Developing"]));ck(!compatibleConduct(policy.awards,["Respect"],["Developing"]));
 const grades=[{subjectId:"s1",finalGrade:90},{subjectId:"s2",finalGrade:91},{subjectId:"s3",finalGrade:90},{subjectId:"s4",finalGrade:90}];
 const conduct={current:true,state:"approved",ratings:[{value:"Respect",rating:"Consistent"}]};
 const attendance={present:17,late:1,absent:2,excused:0,unmarked:0,notOnSavedRoster:0};
 const attendanceContext={state:"available",through:"2026-12-10",coverage:{expected:20,recorded:20,missing:0,incomplete:0,unknown:0,recordedOutsideSchedule:0,conflicts:0}};
 const args={award,grades,conduct,attendance,attendanceContext,periodEndDate:"2026-12-10"};
 ck(evaluateAward(args).eligible);ck(evaluateAward({...args,grades:[{subjectId:"s",finalGrade:90}]}).reasons.includes("average_below_minimum"));
 ck(evaluateAward({...args,grades:[{subjectId:"s",finalGrade:84},{subjectId:"t",finalGrade:100}]}).reasons.includes("subject_below_minimum"));
 ck(!evaluateAward({...args,grades:[]}).eligible);ck(!evaluateAward({...args,grades:[grades[0],grades[0]]}).eligible);
 ck(evaluateAward({...args,conduct:{...conduct,current:false}}).reasons.includes("approved_conduct_required"));
 ck(evaluateAward({...args,conduct:{...conduct,ratings:[{rating:"Developing"}]}}).reasons.includes("conduct_requirement_not_met"));
 ck(evaluateAward({...args,attendance:{...attendance,absent:3}}).reasons.includes("absence_limit_exceeded"));
 ck(evaluateAward({...args,attendance:{...attendance,late:2}}).reasons.includes("late_limit_exceeded"));
 ck(evaluateAward({...args,attendance:{...attendance,unmarked:1}}).reasons.includes("complete_period_attendance_required"));
 ck(!evaluateAward({...args,attendanceContext:{...attendanceContext,through:"2026-12-09"}}).eligible);
 ck(!evaluateAward({...args,attendanceContext:{...attendanceContext,coverage:{...attendanceContext.coverage,unknown:1}}}).eligible);
 ck(!evaluateAward({...args,attendance:{...attendance,notOnSavedRoster:1}}).eligible);
 ck(evaluateAward({...args,award:{...award,maximumAbsences:null,maximumLateDays:null,acceptableConductRatings:[]},conduct:null,attendance:null,attendanceContext:null}).eligible);
 const rounded=[{subjectId:"s1",finalGrade:90},{subjectId:"s2",finalGrade:91},{subjectId:"s3",finalGrade:90}];
 ck(!evaluateAward({...args,award:{...award,minimumAverage:90.34},grades:rounded}).eligible);
 return n;
}
test("school-configured award rules, exact decimal average and fail-closed eligibility",()=>{
 const policy=require("../functions/school-academic-award-policy.js");
 assert.equal(awardPolicyChecks(policy),27);
});


test("correction-driven reopening requires the exact previously closed grade binding",()=>{
 const {correctionReopenBinding}=deps;
 const hash=(...v)=>require("node:crypto").createHash("sha256").update(JSON.stringify(v)).digest("hex");
 const scope={schoolId:"s",yearId:"y",programId:"p",termId:"t",sectionId:"sec"};
 const offeringId="o",personId="student",caseId=hash(offeringId,personId,1),sessionId=hash("y","p","t","sec");
 const session={...scope,sessionId,state:"closed",closedRevision:5,evidenceDigest:"old-evidence"};
 const closure={...scope,sessionId,revision:5,evidenceDigest:"old-evidence",studentBindings:[{personId,registrationId:"reg",reviewRevision:4,contextDigest:"context",gradeBindings:[{offeringId,subjectId:"math",revision:1,sourceDigest:"old"}]}]};
 const caseRow={...scope,offeringId,personId,caseId,subjectId:"math",state:"applied",officialRevision:1,officialSourceDigest:"old",appliedRevision:2,appliedSourceDigest:"new"};
 const head={...scope,offeringId,revision:2,sourceDigest:"new",academicRecordReview:{state:"pending_review",caseId,personId,revision:2},officialRecording:{schoolId:"s",offeringId,origin:"approved_grade_correction",correctionCaseId:caseId,finalizationRevision:2,sourceDigest:"new"}};
 const args={scope,session,closure,head,caseRow,offeringId};
 assert.deepEqual(correctionReopenBinding(args),{offeringId,caseId,personId,previousRevision:1,replacementRevision:2});
 for(const change of [{session:{...session,state:"open"}},{closure:{...closure,evidenceDigest:"other"}},{caseRow:{...caseRow,schoolId:"other"}},{caseRow:{...caseRow,officialSourceDigest:"other"}},{caseRow:{...caseRow,state:"approved_pending_application"}},{head:{...head,academicRecordReview:null}},{head:{...head,revision:3}},{closure:{...closure,studentBindings:[]}}])assert.equal(correctionReopenBinding({...args,...change}),null);
});
