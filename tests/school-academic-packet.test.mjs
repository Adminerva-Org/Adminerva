import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {readFileSync} from "node:fs";
const require=createRequire(import.meta.url);
const {academicPlacementMatches,releasedAcademicEvidence,currentLrnClaim,duplicateReleasedSubjects}=require("../functions/school-record-credentials.js");
const placement={yearId:"y",termId:"t",sectionId:"s",programId:"p",subjectId:"sub"};
const enrollment={...placement,schoolId:"school",personId:"learner",offeringId:"class",status:"ended"};
const registration={...placement,schoolId:"school",personId:"learner",status:"ended"};
const context={schoolId:"school",personId:"learner",offeringId:"class",placement,enrollment,registration};
test("academic packet rejects placement, person and school mismatches even for historical grades",()=>{
 assert.equal(academicPlacementMatches(context),true);
 for(const key of ["yearId","termId","sectionId","programId","subjectId","personId","schoolId","offeringId","status"]){
  assert.equal(academicPlacementMatches({...context,enrollment:{...enrollment,[key]:"wrong"}}),false,key);
 }
 for(const key of ["yearId","termId","sectionId","programId","personId","schoolId","status"]){
  assert.equal(academicPlacementMatches({...context,registration:{...registration,[key]:"wrong"}}),false,key);
 }
});
test("released academic result requires immutable matching finalization and grade provenance",()=>{
 const grade={...placement,schoolId:"school",personId:"learner",offeringId:"class",status:"finalized",finalizationRevision:2,finalGrade:91,sourceDigest:"digest",sheetRevision:4};
 const header={...placement,schoolId:"school",offeringId:"class",status:"finalized",revision:2,personIds:["learner"],sourceDigest:"digest",sheetRevision:4};
 const args={schoolId:"school",personId:"learner",offeringId:"class",placement,revision:2,grade,header};
 assert.equal(releasedAcademicEvidence(args),true);
 for(const change of [{header:null},{grade:null},{revision:3},{header:{...header,personIds:["other"]}},{header:{...header,personIds:["learner","learner"]}},{header:{...header,schoolId:"other"}},{header:{...header,sectionId:"other"}},{grade:{...grade,sourceDigest:"different"}},{grade:{...grade,sheetRevision:5}},{grade:{...grade,finalGrade:null}}])assert.equal(releasedAcademicEvidence({...args,...change}),false);
});
test("LRN verification requires an active claim belonging to the exact school person",()=>{
 const profile={schoolId:"school",personId:"learner",lrn:"001234567890",lrnState:"verified"};
 const claim={schoolId:"school",personId:"learner",status:"active"};
 assert.equal(currentLrnClaim(profile,claim,"school","learner"),true);
 for(const change of [null,{...claim,status:"superseded"},{...claim,schoolId:"other"},{...claim,personId:"other"}])assert.equal(currentLrnClaim(profile,change,"school","learner"),false);
});
test("multiple released offerings for the same period and subject remain unresolved instead of being silently deduplicated",()=>{
 const row={yearId:"y",termId:"t",subjectId:"sub",state:"released",offeringId:"class1"};
 assert.equal(duplicateReleasedSubjects([row,{...row,offeringId:"class2"}]).length,1);
 assert.equal(duplicateReleasedSubjects([row,{...row,termId:"t2"},{...row,state:"missing_released_grade"}]).length,0);
});


test("academic packet reads the released immutable revision instead of a newer mutable head",async()=>{
 const {createHash}=require("node:crypto");
 const {registrarCredentialAction}=require("../functions/school-record-credentials.js");
 const hash=(...parts)=>createHash("sha256").update(JSON.stringify(parts)).digest("hex");
 const root="schools/school/",regId="reg",gradeId=hash("class","learner");
 const headPath=root+"class_record_period_grades/"+gradeId,finalPath=root+"class_record_finalizations/class";
 const grade={...placement,schoolId:"school",personId:"learner",offeringId:"class",status:"finalized",finalizationRevision:2,finalGrade:91,sourceDigest:"digest",sheetRevision:4};
 const header={...placement,schoolId:"school",offeringId:"class",status:"finalized",revision:2,personIds:["learner"],sourceDigest:"digest",sheetRevision:4};
 const store=new Map([
  [root+"people/learner",{schoolId:"school",kind:"student",displayName:"Learner"}],
  [root+"student_registrar_profiles/learner",{schoolId:"school",personId:"learner",lrn:"001234567890",lrnState:"verified"}],
  [root+"student_lrn_claims/"+hash("lrn","001234567890"),{schoolId:"school",personId:"learner",status:"active"}],
  [root+"student_registrations/"+regId,{...registration,courseCount:1}],
  [root+"enrollments/enr",{...enrollment,registrationId:regId}],
  [root+"course_offerings/class",{...placement,schoolId:"school"}],
  [root+"academic_years/y",{schoolId:"school",name:"2026–2027"}],
  [root+"terms/t",{schoolId:"school",name:"Period 1"}],
  [root+"sections/s",{schoolId:"school",name:"Section"}],
  [root+"subjects/sub",{schoolId:"school",name:"Subject"}],
  [headPath,{...grade,finalizationRevision:3,finalGrade:99}],
  [headPath+"/revisions/2",grade],
  [finalPath,{...header,revision:3,releasedRevision:2}],
  [finalPath+"/revisions/2",header]
 ]);
 function doc(path){return {path,id:path.split("/").at(-1),collection:name=>({doc:key=>doc(path+"/"+name+"/"+key)})};}
 function snapshot(path){return {id:path.split("/").at(-1),exists:store.has(path),data:()=>store.get(path),ref:doc(path)};}
 function query(path,filters=[],max=1000){return {path,filters,max,where:(field,operator,value)=>{assert.equal(operator,"==");return query(path,[...filters,[field,value]],max);},limit:n=>query(path,filters,n)};}
 let memberChecks=0;
 const db={doc,collection:query,async runTransaction(fn,options){
  assert.equal(options.readOnly,true);
  return fn({get:async ref=>{
   if(!ref.filters)return snapshot(ref.path);
   const docs=[...store.keys()].filter(path=>path.startsWith(ref.path+"/")&&path.slice(ref.path.length+1).split("/").length===1&&ref.filters.every(([field,value])=>store.get(path)[field]===value)).slice(0,ref.max).map(snapshot);
   return {docs,size:docs.length};
  }});
 }};
 const requireMembership=async()=>{memberChecks++;};
 const student=async(personId,read)=>{const snap=await read(doc(root+"people/"+personId));return {data:snap.data()};};
 const packet=(reader)=>registrarCredentialAction({db,ctx:{schoolId:"school",uid:"registrar"},input:{action:"academic_record_packet",personId:"learner",mode:"sf9",yearId:"y"},requireMembership,student,...(reader?{readDeliberationRecordContext:reader}:{})});
 const good=await packet();assert.equal(good.rows[0].finalGrade,91);assert.equal(good.rows[0].releasedRevision,2);assert.equal(good.completeWithinScope,true);assert.equal(good.officialForm,false);
 assert.equal(memberChecks,2);
 const reviewed={schoolId:"school",yearId:"y",programId:"p",termId:"t",sectionId:"s",registrationId:regId,sessionId:"session",state:"closed_review_context",closedRevision:3,reviewRevision:2,attendanceEvidenceState:"historical_closed_review",attendance:{present:20,late:1,absent:0,excused:0,unmarked:0,notOnSavedRoster:0},conduct:null};
 const withReview=await packet(async({tx,personId,registrations})=>{assert.equal(typeof tx.get,"function");assert.equal(personId,"learner");assert.deepEqual(registrations,[regId]);return [reviewed];});
 assert.equal(withReview.readiness.deliberationContextState,"historical_review_context_available");
 assert.equal(withReview.readiness.deliberationReviewCount,1);
 assert.deepEqual(withReview.deliberationContext,[reviewed]);
 assert.notEqual(withReview.packetFingerprint,good.packetFingerprint);
 assert.equal(withReview.officialForm,false);
 await assert.rejects(packet(async()=>[{...reviewed,schoolId:"other"}]),/scope requires reconciliation/);
 const {pinnedComputationEvidence}=require("../functions/school-grade-computation-evidence.js");
 const settings={gradeComputation:"raw_weighted",categoryWeights:[{category:"Written",weight:100}],appliedSchemeId:"scheme",appliedSchemeRevision:1};
 const receipt=pinnedComputationEvidence({schoolId:"school",offering:placement,settings,policy:{subjectId:"sub",termId:"t",schemeId:"scheme",revision:1,subjectAssignmentRevision:1}});
 const markedHeader={...header,...settings,computationEvidence:receipt};
 const markedGrade={...grade,computationEvidenceDigest:receipt.digest};
 store.set(finalPath+"/revisions/2",markedHeader);store.set(headPath+"/revisions/2",markedGrade);
 const marked=await packet();assert.equal(marked.rows[0].finalGrade,91);assert.equal(marked.rows[0].computationEvidenceDigest,receipt.digest);
 store.set(headPath+"/revisions/2",{...markedGrade,computationEvidenceDigest:"tampered"});
 const tampered=await packet();assert.equal(tampered.rows[0].state,"unresolved_released_revision");assert.equal(tampered.rows[0].finalGrade,null);assert.equal(tampered.completeWithinScope,false);
 store.set(headPath+"/revisions/2",markedGrade);
 store.set(finalPath,{...header,revision:3,releasedRevision:2,academicRecordReview:{state:"pending_review"}});
 const pending=await packet();assert.equal(pending.rows[0].state,"academic_record_reconciliation_required");assert.equal(pending.rows[0].finalGrade,null);assert.equal(pending.completeWithinScope,false);
 store.set(finalPath,{...header,revision:3,releasedRevision:2});store.set(finalPath+"/revisions/2",header);
 store.delete(headPath+"/revisions/2");
 const missing=await packet();assert.equal(missing.rows[0].state,"unresolved_released_revision");assert.equal(missing.rows[0].finalGrade,null);assert.equal(missing.completeWithinScope,false);
 store.set(headPath+"/revisions/2",grade);
 store.set(root+"student_registrations/"+regId,{...registration,courseCount:1,sectionId:"other"});
 const misplaced=await packet();assert.equal(misplaced.rows[0].state,"unresolved_registration");assert.equal(misplaced.completeWithinScope,false);
 store.set(root+"student_registrations/"+regId,{...registration,courseCount:1});
 store.set(root+"student_lrn_claims/"+hash("lrn","001234567890"),{schoolId:"school",personId:"other",status:"active"});
 const lrn=await packet();assert.equal(lrn.lrnVerified,false);assert.equal(lrn.completeWithinScope,false);
 store.set(root+"enrollments/enr",{...enrollment,schoolId:"other",registrationId:regId});
 await assert.rejects(packet(),/ownership requires reconciliation/);
});


test("period coverage groups by official year, program and level; future and missing periods are not invented",()=>{
 const {periodCoverage,formReadiness,levelFamily}=require("../functions/school-academic-form-readiness.js");
 const registration={schoolId:"school",yearId:"y",programId:"p",gradeLevel:"11",termId:"t1",registrationId:"r1",status:"active"};
 const term={schoolId:"school",yearId:"y",programId:"p",termId:"t1",name:"Semester 1",periodType:"semester",sequence:1,status:"active"};
 const args={schoolId:"school",registrations:[registration],terms:[term,{...term,termId:"t2",name:"Semester 2",sequence:2}],rows:[{registrationId:"r1",yearId:"y",termId:"t1",state:"released"}]};
 const data=periodCoverage(args);
 assert.equal(data.groups[0].formFamily,"senior_high");
 assert.equal(data.groups[0].periods[0].state,"released_evidence");
 assert.equal(data.groups[0].periods[1].state,"no_registration");
 assert.equal(data.officialPeriodMappingVerified,false);
 assert.equal(levelFamily("6"),"elementary");assert.equal(levelFamily("10"),"junior_high");assert.equal(levelFamily("kinder_1"),"review_required");
 const duplicate=periodCoverage({...args,terms:[term,{...term,termId:"t2"}]});assert.ok(duplicate.issues.some(s=>s.includes("share sequence")));
 const gap=periodCoverage({...args,terms:[{...term,sequence:3}]});assert.ok(gap.issues.some(s=>s.includes("gaps")));
 const missing=periodCoverage({...args,terms:[]});assert.ok(missing.issues.some(s=>s.includes("missing")));
 const mixed=periodCoverage({...args,terms:[term,{...term,termId:"t2",periodType:"quarter",sequence:2}]});assert.ok(mixed.issues.some(s=>s.includes("explicit form-period")));
 const readiness=formReadiness({mode:"sf10",yearId:"y",periods:data,sourceComplete:true,lrnVerified:true,profile:{sex:"female"},person:{birthDate:"2010-01-01"},externalRecords:[]});
 assert.equal(readiness.officialFormReady,false);assert.equal(readiness.sourceAndCoverageReady,false);assert.ok(readiness.blockers.some(s=>s.includes("partial")));
});


test("school-reviewed form mappings are exact-scope and stale after catalog changes",()=>{
 const {mappingScope,scopeId,termBasis,subjectBasis,normalizeEntries,mappingProjection}=require("../functions/school-academic-form-mapping.js");
 const scope=mappingScope({mode:"sf9",yearId:"y",programId:"p",gradeLevel:"11"});
 const term={schoolId:"school",yearId:"y",programId:"p",termId:"t",name:"Semester 1",periodType:"semester",sequence:1,status:"active",revision:1};
 const subject={schoolId:"school",subjectId:"sub",name:"Math",status:"active",revision:1};
 const policy={revision:1,templateReference:"Reviewed template v1",periodEntries:[{termId:"t",basis:termBasis(term),slot:"Reviewed slot"}],subjectEntries:[{subjectId:"sub",basis:subjectBasis(subject),classification:"Reviewed category",reportLabel:"Math"}]};
 const args={scope,policy,terms:[term],subjects:[subject],requiredTermIds:["t"],requiredSubjectIds:["sub"]};
 assert.equal(mappingProjection(args).reviewedForCurrentPacket,true);
 assert.equal(mappingProjection(args).officialFormMappingVerified,false);
 assert.equal(mappingProjection(args).signatoryRequirementsState,"not_recorded");
 const reviewedSlots=mappingProjection({...args,policy:{...policy,signatoryRequirements:["Class adviser","School head"]}});
 assert.deepEqual(reviewedSlots.signatoryRequirements,["Class adviser","School head"]);
 assert.equal(reviewedSlots.signatoryRequirementsState,"requirements_recorded");
 assert.equal(reviewedSlots.signatoryAuthorityVerified,false);
 assert.equal(reviewedSlots.officialFormMappingVerified,false);
 assert.equal(mappingProjection({...args,terms:[{...term,revision:2}]}).periodEntries[0].state,"stale");
 assert.equal(mappingProjection({...args,subjects:[]}).subjectEntries[0].state,"unavailable");
 assert.equal(mappingProjection({...args,requiredSubjectIds:["sub","other"]}).reviewedForCurrentPacket,false);
 assert.notEqual(scopeId(scope),scopeId({...scope,mode:"sf10"}));
 assert.notEqual(scopeId(scope),scopeId({...scope,gradeLevel:"12"}));
 assert.throws(()=>normalizeEntries([...policy.periodEntries,{...policy.periodEntries[0],termId:"t2"}],"period"),/unique/);
 assert.throws(()=>normalizeEntries([{...policy.subjectEntries[0],classification:""}],"subject"));
});


test("shared academic result preview uses exact reviewed periods, not latest or missing grades",()=>{
 const {scopeKey,normalizePolicy,roundedMean,resultProjection}=require("../functions/school-academic-results.js");
 const {termBasis,subjectBasis}=require("../functions/school-academic-form-mapping.js");
 const scope={yearId:"y",programId:"p",gradeLevel:"11"};
 const terms=["t1","t2"].map((termId,i)=>({schoolId:"school",...scope,termId,name:termId,periodType:"semester",sequence:i+1,status:"active",revision:1}));
 const subjects=["a","b"].map(subjectId=>({schoolId:"school",subjectId,name:subjectId,status:"active",revision:1}));
 const policy={revision:1,...normalizePolicy({reference:"Reviewed policy",summaryMode:"annual",subjectRounding:"whole",averageRounding:"two_decimals",rules:subjects.map(subject=>({subjectId:subject.subjectId,subjectBasis:subjectBasis(subject),applicability:"required",includeInAverage:true,terms:terms.map(term=>({termId:term.termId,basis:termBasis(term)}))}))})};
 const group={periods:terms.map(term=>({termId:term.termId,state:"released_evidence"}))};
 const rows=subjects.flatMap((subject,i)=>terms.map((term,j)=>({subjectId:subject.subjectId,termId:term.termId,state:"released",finalGrade:80+i*10+j,releasedRevision:2,sourceDigest:"digest",gradeRecordId:subject.subjectId+term.termId,offeringId:subject.subjectId+term.termId})));
 const args={scope,policy,terms,subjects,group,rows,sourceComplete:true};
 const good=resultProjection(args);
 assert.deepEqual(good.results.map(row=>row.grade),[81,91]);assert.equal(good.averages[0].grade,86);assert.equal(good.officialResult,false);
 assert.equal(good.results[0].sources[0].releasedRevision,2);
 assert.equal(resultProjection({...args,rows:rows.slice(0,3)}).averages[0].grade,null);
 assert.equal(resultProjection({...args,rows:[...rows,rows[0]]}).averages[0].grade,null);
 assert.equal(resultProjection({...args,rows:rows.map((row,i)=>i===0?{...row,state:"missing_released_grade",finalGrade:0}:row)}).averages[0].grade,null);
 assert.equal(resultProjection({...args,subjects:[{...subjects[0],revision:2},subjects[1]]}).averages[0].grade,null);
 assert.equal(resultProjection({...args,sourceComplete:false}).averages[0].grade,null);
 const per=resultProjection({...args,policy:{...policy,summaryMode:"by_period"}});
 assert.deepEqual(per.averages.map(row=>row.grade),[85,86]);
 assert.equal(roundedMean([80,81],"whole"),81);
 assert.equal(roundedMean([80.01,80.02],"two_decimals"),80.02);
 assert.equal(scopeKey({...scope,mode:"sf9"}),scopeKey({...scope,mode:"sf10"}));
 assert.throws(()=>normalizePolicy({...policy,rules:[...policy.rules,policy.rules[0]]}));
});


test("registration coverage counts distinct verified offerings, not duplicate or malformed enrollment rows",()=>{
 const {registrationEvidenceCoverage}=require("../functions/school-record-credentials.js");
 const reg={...registration,courseCount:2};
 const one={...enrollment,registrationId:"reg"};
 const evidence={registrationId:"reg",offeringId:"class",state:"released"};
 const incomplete=registrationEvidenceCoverage("reg",reg,[one,one],[evidence]);
 assert.equal(incomplete.linkedCount,1);assert.equal(incomplete.releasedCount,1);assert.ok(incomplete.issues.length);
 const two={...one,offeringId:"class2"};
 const complete=registrationEvidenceCoverage("reg",reg,[one,two],[evidence,{...evidence,offeringId:"class2"}]);
 assert.deepEqual(complete.issues,[]);
 assert.ok(registrationEvidenceCoverage("reg",{...reg,courseCount:"2"},[one,two],[evidence]).issues.length);
 assert.ok(registrationEvidenceCoverage("reg",reg,[one,{...two,programId:"wrong"}],[evidence]).issues.length);
 assert.ok(registrationEvidenceCoverage("reg",reg,[one,two],[evidence]).issues.some(x=>x.includes("released")));
});

test("invalid calendar birth date cannot satisfy academic form identity readiness",()=>{
 const {formReadiness}=require("../functions/school-academic-form-readiness.js");
 const args={mode:"sf9",yearId:"y",periods:{groups:[{}],issues:[]},sourceComplete:true,lrnVerified:true,profile:{sex:"female"},externalRecords:[]};
 for(const birthDate of ["2020-02-30","unknown","",null])assert.ok(formReadiness({...args,person:{birthDate}}).blockers.some(x=>x.includes("Birth date")));
 assert.equal(formReadiness({...args,person:{birthDate:"2020-02-29"}}).sourceAndCoverageReady,true);
});


test("working draft printing and CSV preserve school-bound document context",()=>{
 const ui=readFileSync(new URL("../js/school-admin/student-records.mjs",import.meta.url),"utf8");
 const html=readFileSync(new URL("../school-student-records.html",import.meta.url),"utf8");
 assert.match(ui,/data\?\.schoolId!==picker\.scope\.current\?\.schoolId/);
 assert.match(ui,/data\.officialForm!==false/);
 assert.match(ui,/NOT AN OFFICIAL SCHOOL FORM · NOT VALID FOR RELEASE/);
 assert.match(ui,/receipt\.stillCurrent\(\)/);
 assert.match(ui,/saveSchoolDocument\(blob,/);
 assert.match(ui,/mountRosterReview/);
 assert.match(ui,/afterprint",clearAcademicPrint/);
 assert.match(html,/body\[data-academic-print\] > :not\(#sr-academic-print-sheet\)/);
});


test("certificate verification binds recorded digest, request reference, type and linked registration",()=>{
 const {certificateDigest,certificateReference,certificateSnapshotMatches,issuedCertificateMatches}=require("../functions/school-record-credentials.js");
 const snapshot={registrationId:"reg",type:"transfer_certificate",studentName:"Student"};
 const row={schoolId:"s",type:"transfer_certificate",generationMode:"institutional",status:"released",credentialState:"issued",requestedRegistrationId:"reg",issuedCertificate:snapshot,issuedDigest:certificateDigest(snapshot),releaseReference:certificateReference("s","request","transfer_certificate")};
 assert.equal(issuedCertificateMatches(row,"s","request"),true);
 assert.equal(issuedCertificateMatches({...row,credentialState:"revoked"},"s","request"),true);
 for(const changed of [{schoolId:"other"},{requestedRegistrationId:"other"},{credentialState:"unknown"},{issuedDigest:"wrong"},{releaseReference:"TRF-WRONG"},{type:"graduation_certificate"},{issuedCertificate:{...snapshot,studentName:"Other"}}])assert.equal(issuedCertificateMatches({...row,...changed},"s","request"),false);
 assert.equal(issuedCertificateMatches(row,"s","other-request"),false);
 assert.equal(certificateSnapshotMatches(row,{...snapshot,registrationId:"other"},certificateDigest({...snapshot,registrationId:"other"})),false);
});

test("graduation certificate requires one exact official graduation decision",()=>{
 const {graduationAuditMatches}=require("../functions/school-record-credentials.js");
 const registration={schoolId:"s",personId:"p",status:"ended",endReasonType:"progression",progressionType:"graduation",graduated:true,yearId:"y",programId:"pr",termId:"t",sectionId:"sec"};
 const audit={schoolId:"s",personId:"p",registrationId:"r",action:"student_registration_progressed",progressionType:"graduation",targetRegistrationId:null,fromYearId:"y",fromProgramId:"pr",fromTermId:"t",fromSectionId:"sec"};
 const args={schoolId:"s",personId:"p",registrationId:"r",registration,audits:[audit]};
 assert.equal(graduationAuditMatches(args),true);
 for(const change of [{audits:[]},{audits:[audit,audit]},{audits:[{...audit,personId:"other"}]},{audits:[{...audit,fromTermId:"other"}]},{registration:{...registration,graduated:false}},{registration:{...registration,progressedToRegistrationId:"other"}}])assert.equal(graduationAuditMatches({...args,...change}),false);
});


test("document queue distinguishes loaded counts and verifies exact certificate context",()=>{
 const ui=readFileSync(new URL("../js/school-admin/student-records.mjs",import.meta.url),"utf8");
 const html=readFileSync(new URL("../school-student-records.html",import.meta.url),"utf8");
 assert.match(html,/id="sr-queue-type"/);assert.match(html,/not school-wide totals/);
 assert.match(ui,/data\.requestId!==certificateData\.requestId/);
 assert.match(ui,/data\.personId!==certificateData\.personId/);
 assert.match(ui,/data\.type!==certificateData\.type/);
 assert.match(ui,/saving\|\|queueBusy\|\|Boolean\(queueError\)/);
});


test("working packet evidence fingerprint changes with grade, policy or correction hold, not preparation time",()=>{
 const {academicPacketFingerprint,academicReleaseHold}=require("../functions/school-record-credentials.js");
 const packet={schoolId:"s",personId:"p",mode:"sf9",yearId:"y",rows:[{offeringId:"o",releasedRevision:1,sourceDigest:"old",finalGrade:85,state:"released"}],mappings:[{revision:1}],generatedAt:100};
 const digest=academicPacketFingerprint(packet);assert.match(digest,/^[a-f0-9]{64}$/);
 assert.equal(academicPacketFingerprint({...packet,generatedAt:200,packetFingerprint:digest}),digest);
 for(const change of [{schoolId:"other"},{rows:[{...packet.rows[0],releasedRevision:2,finalGrade:89}]},{mappings:[{revision:2}]},{rows:[{...packet.rows[0],finalGrade:null,state:"academic_record_reconciliation_required"}]}])assert.notEqual(academicPacketFingerprint({...packet,...change}),digest);
 assert.equal(academicReleaseHold({academicRecordReview:null}),true);
 assert.equal(academicReleaseHold({officialRecording:{origin:"approved_grade_correction"}}),true);
 assert.equal(academicReleaseHold({releasedRevision:1}),false);
});


test("a corrected marker is not sufficient to establish a working packet result",()=>{
 const {academicReleaseHold}=require("../functions/school-record-credentials.js");
 const {correctedReleaseMatches}=require("../functions/school-corrected-release-evidence.js");
 const head={officialRecording:{origin:"approved_grade_correction"},correctedReleaseDigest:"a".repeat(64)};
 assert.equal(academicReleaseHold(head),false);
 assert.equal(academicReleaseHold({...head,academicRecordReview:null}),true);
 assert.equal(correctedReleaseMatches({head,receipt:null,scope:{}}),false);
});


test("academic request evidence review is bound to request, form, person, year and immutable revision",()=>{
 const {academicRequestMode,academicReviewDigest,academicReviewMatches,academicReviewState}=require("../functions/school-record-credentials.js");
 const request={schoolId:"school",personId:"student",type:"report_card",revision:3,status:"in_review",generationMode:"external"};
 const record={version:1,schoolId:"school",personId:"student",requestId:"request",type:"report_card",mode:"sf9",yearId:"year",revision:3,actorUid:"uid",actorPersonId:"registrar",reason:"Reviewed source evidence",state:"evidence_reviewed",officialFormReady:false,packetFingerprint:"a".repeat(64),blockers:["Missing period"],remainingReview:["Authorized form"],gradeBindings:[{offeringId:"class",releasedRevision:1,sourceDigest:"source"}]};
 record.digest=academicReviewDigest(record);
 assert.equal(academicRequestMode("report_card"),"sf9");assert.equal(academicRequestMode("transcript_of_records"),"sf10");assert.equal(academicRequestMode("transfer_certificate"),null);
 assert.equal(academicReviewMatches(record,request,"request"),true);
 assert.equal(academicReviewMatches({...record,createdAt:100},request,"request"),true);
 for(const change of [{officialFormReady:true},{personId:"other"},{yearId:null},{revision:4},{blockers:[]},{gradeBindings:[record.gradeBindings[0],record.gradeBindings[0]]},{state:"issued"},{packetFingerprint:"b".repeat(64)}])
   assert.equal(academicReviewMatches({...record,...change},request,"request"),false);
 assert.equal(academicReviewMatches(record,{...request,schoolId:"other"},"request"),false);
 assert.equal(academicReviewMatches(record,request,"other"),false);
 const packet={schoolId:"school",personId:"student",mode:"sf9",yearId:"year",packetFingerprint:record.packetFingerprint};
 assert.equal(academicReviewState(null,packet),"not_reviewed");
 assert.equal(academicReviewState(record,packet),"current_evidence_review");
 assert.equal(academicReviewState(record,{...packet,packetFingerprint:"b".repeat(64)}),"outdated_evidence_review");
 assert.equal(academicReviewState(record,{...packet,yearId:"other"}),"different_scope");
 assert.equal(academicReviewState(record,{...packet,schoolId:"other"}),"different_scope");
});


test("academic identity projection uses the canonical verified structured name, never display-name splitting",()=>{
 const {legalNameIdentityBasis,academicIdentityProjection}=require("../functions/school-legal-identity.js");
 const person={displayName:"Example Student",birthDate:"2010-02-28"};
 const legalNameReview={state:"verified",givenName:"Example",familyName:"Student",middleName:null,middleNameState:"none",suffix:null,suffixState:"none",evidenceReference:"Official record",verifiedByUid:"registrar",verifiedAt:100,identityBasis:legalNameIdentityBasis(person)};
 const profile={legalNameReview,lrn:"001234567890",sex:"female"};
 const args={person,profile,lrnVerified:true};
 assert.equal(academicIdentityProjection(args).state,"fields_available");
 assert.equal(academicIdentityProjection(args).legalName.familyName,"Student");
 assert.equal(academicIdentityProjection({...args,person:{...person,displayName:"Changed"}}).legalName,null);
 assert.equal(academicIdentityProjection({...args,profile:{...profile,legalNameReview:null}}).legalName,null);
 assert.equal(academicIdentityProjection({...args,lrnVerified:false}).lrn,null);
 assert.equal(academicIdentityProjection({...args,person:{...person,birthDate:"2010-02-30"}}).birthDate,null);
});
test("academic progression projection requires recorded decision and matching released references",()=>{
 const {academicProgressionContext}=require("../functions/school-record-credentials.js");
 const scope={schoolId:"s",personId:"p"},registrationId="reg",registration={...scope,yearId:"y",programId:"pr",termId:"t",sectionId:"sec",status:"ended",endReasonType:"progression",progressionType:"graduation",graduated:true};
 const audit={...scope,registrationId,action:"student_registration_progressed",progressionType:"graduation",targetRegistrationId:null,fromYearId:"y",fromProgramId:"pr",fromTermId:"t",fromSectionId:"sec",gradeEvidenceVersion:1,gradeEvidenceToken:"a".repeat(64),completedCourseCount:1,gradeEvidence:[{offeringId:"o",subjectId:"math",releasedRevision:1}]};
 const rows=[{registrationId,offeringId:"o",subjectId:"math",releasedRevision:1,state:"released"}],args={...scope,registrationId,registration,audits:[audit],rows,target:null};
 assert.equal(academicProgressionContext(args).outcome,"graduation");
 const incoming={...registration,status:"active",endReasonType:null,progressionType:"promotion",graduated:false,previousRegistrationId:"earlier"};
 assert.equal(academicProgressionContext({...args,registration:incoming,audits:[]}).state,"active_registration");
 assert.equal(academicProgressionContext({...args,registration:{...incoming,status:"ended",endReasonType:"section_change"},audits:[]}).state,"historical_placement");
 assert.equal(academicProgressionContext({...args,audits:[]}).outcome,null);
 assert.equal(academicProgressionContext({...args,audits:[audit,audit]}).outcome,null);
 assert.equal(academicProgressionContext({...args,rows:[{...rows[0],releasedRevision:2}]}).state,"grade_evidence_changed");
 assert.equal(academicProgressionContext({...args,rows:[{...rows[0],state:"academic_record_reconciliation_required"}]}).outcome,null);
 assert.equal(academicProgressionContext({...args,audits:[{...audit,schoolId:"other"}]}).outcome,null);
});


test("institutional signatory requirements validate labels but never establish actual authority",()=>{
 const {normalizeSignatoryRequirements}=require("../functions/school-academic-form-mapping.js");
 assert.deepEqual(normalizeSignatoryRequirements([" Adviser ","School head"]),["Adviser","School head"]);
 assert.deepEqual(normalizeSignatoryRequirements([]),[]);
 for(const input of [null,"Adviser",[""],["Adviser","adviser"],["Bad\u0001label"],Array.from({length:9},(_,i)=>"Role "+i),["x".repeat(101)]])assert.throws(()=>normalizeSignatoryRequirements(input));
});


test("scope signatory designations are distinct, bound to active staff appointments and do not establish issuance authority",()=>{
 const {normalizeSignatoryAssignments,signatoryStaffProjection}=require("../functions/school-academic-form-mapping.js");
 const slots=["Registrar","School head","Class adviser"];
 const assignments=[{slot:"School head",personId:"head",appointmentRevision:2},{slot:"Registrar",personId:"reg",appointmentRevision:1}];
 assert.deepEqual(normalizeSignatoryAssignments(assignments,slots),[assignments[1],assignments[0]]);
 for(const rows of [[{...assignments[0],slot:"Unknown"}],[assignments[0],assignments[0]],[assignments[0],{...assignments[1],personId:"head"}],[{...assignments[0],appointmentRevision:0}],[{...assignments[0],personId:"foreign/person"}]])assert.throws(()=>normalizeSignatoryAssignments(rows,slots));
 const person={schoolId:"s",kind:"staff",status:"active",displayName:"School Head",authUid:"uid"};
 const member={schoolId:"s",personId:"head",status:"active",roles:["school_admin"]};
 const appointment={schoolId:"s",personId:"head",status:"active",revision:2,classification:"faculty",managementLevel:"executive",positionTitle:"Principal"};
 const args={schoolId:"s",personId:"head",person,member,appointment};
 assert.deepEqual(signatoryStaffProjection(args),{personId:"head",displayName:"School Head",positionTitle:"Principal",appointmentRevision:2});
 for(const change of [{person:{...person,schoolId:"other"}},{person:{...person,kind:"student"}},{person:{...person,status:"inactive"}},{member:{...member,personId:"other"}},{member:{...member,roles:["student"]}},{member:{...member,status:"inactive"}},{appointment:{...appointment,schoolId:"other"}},{appointment:{...appointment,status:"ended"}},{appointment:{...appointment,revision:0}}])assert.equal(signatoryStaffProjection({...args,...change}),null);
 assert.equal(signatoryStaffProjection({...args,appointment:{...appointment,revision:3}}).appointmentRevision,3);
});
test("academic working page layout reuses canonical template normalization and rejects unsafe settings",()=>{
 const {workingPrintLayout}=require("../functions/school-academic-form-mapping.js");
 const {normalizePaperLayout,normalizeDraft}=require("../functions/school-document-template-drafts.js");
 const layout={paperSize:"legal",orientation:"landscape",margins:{top:10,right:12,bottom:15,left:12}};
 assert.deepEqual(workingPrintLayout(layout),normalizePaperLayout(layout));
 assert.equal(workingPrintLayout(null),null);
 for(const change of [{paperSize:"custom"},{paperSize:"a4; color:red"},{orientation:"sideways"},{margins:{...layout.margins,top:4}},{margins:{...layout.margins,right:40.1}},{margins:{...layout.margins,left:NaN}},{margins:{...layout.margins,bottom:12.55}}])assert.throws(()=>workingPrintLayout({...layout,...change}));
 const original=normalizeDraft("remediation-log",{...layout,title:"Remediation Log",department:"",labels:{},signatureLabels:{},useSchoolLogo:false});
 assert.deepEqual({paperSize:original.paperSize,orientation:original.orientation,margins:original.margins},layout);
});


test("student adviser slot follows current unambiguous official placement, not display labels or historical assignment guesses",()=>{
 const {normalizeAdviserSlots,advisoryPlacement}=require("../functions/school-academic-form-mapping.js");
 assert.deepEqual(normalizeAdviserSlots(["Class Adviser"],["Class Adviser","Registrar"]),["Class Adviser"]);
 assert.deepEqual(normalizeAdviserSlots([],["Class Adviser"]),[]);
 for(const slots of [["class adviser"],["Class Adviser","Registrar"],["Class Adviser","Class Adviser"],null])assert.throws(()=>normalizeAdviserSlots(slots,["Class Adviser","Registrar"]));
 const scope={yearId:"y",programId:"pr",gradeLevel:"9"},reg={schoolId:"s",personId:"p",...scope,sectionId:"sec",termId:"t",status:"active"};
 const args={schoolId:"s",personId:"p",scope,registrations:[reg]};
 assert.deepEqual(advisoryPlacement(args),{state:"current_placement",sectionId:"sec"});
 assert.equal(advisoryPlacement({...args,registrations:[{...reg,status:"ended"}]}).state,"historical_adviser_review_required");
 for(const registrations of [[reg,reg],[reg,{...reg,sectionId:"other",status:"ended"}],[{...reg,personId:"other"}],[{...reg,schoolId:"other"}],[]])assert.equal(advisoryPlacement({...args,registrations}).state,"placement_review_required");
});
test("adviser resolution verifies canonical grant, active year and distinct teacher placement before staff projection",async()=>{
 const {createHash}=require("node:crypto");
 const {advisoryGrant,readAdviserCandidate}=require("../functions/school-academic-form-mapping.js");
 const hash=v=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
 const grant={id:hash(["y","sec","uid"]),schoolId:"s",yearId:"y",sectionId:"sec",teacherUid:"uid",status:"active",revision:2};
 const other={...grant,id:hash(["y","other","uid"]),sectionId:"other"};
 const args={schoolId:"s",yearId:"y",sectionId:"sec",sectionGrants:[grant],teacherGrants:[grant]};
 assert.equal(advisoryGrant(args).state,"current_grant");
 assert.equal(advisoryGrant({...args,teacherGrants:[grant,other]}).state,"adviser_review_required");
 assert.equal(advisoryGrant({...args,sectionGrants:[{...grant,id:"wrong"}]}).state,"adviser_review_required");
 assert.equal(advisoryGrant({...args,sectionGrants:[]}).state,"adviser_unassigned");
 const root="schools/s/",scope={yearId:"y",programId:"pr",gradeLevel:"9"};
 const store=new Map([[root+"sections/sec",{schoolId:"s",programId:"pr",gradeLevel:"9",status:"active"}],[root+"academic_years/y",{schoolId:"s",status:"active"}],[root+"memberships/uid",{schoolId:"s",personId:"teacher",roles:["teacher"],status:"active"}],[root+"people/teacher",{schoolId:"s",kind:"staff",status:"active",displayName:"Teacher",authUid:"uid"}],[root+"staff_appointments/teacher",{schoolId:"s",personId:"teacher",status:"active",classification:"faculty",managementLevel:"none",revision:3}],[root+"section_advisers/"+grant.id,grant]]);
 const doc=path=>({path,id:path.split("/").at(-1)}),snapshot=path=>({...doc(path),exists:store.has(path),data:()=>store.get(path)});
 const collection=path=>({where:(field,operator,value)=>({limit:max=>({path,field,value,max})})});
 const read=async ref=>{if(!ref.field)return snapshot(ref.path);const docs=[...store.keys()].filter(k=>k.startsWith(ref.path+"/")&&store.get(k)[ref.field]===ref.value).slice(0,ref.max).map(snapshot);return {docs,size:docs.length};};
 const input={db:{doc,collection},read,schoolId:"s",personId:"p",scope,registrations:[{...scope,schoolId:"s",personId:"p",sectionId:"sec",termId:"t",status:"active"}]};
 const current=await readAdviserCandidate(input);
 assert.equal(current.state,"current_adviser_candidate");assert.equal(current.personId,"teacher");assert.equal(current.grantRevision,2);assert.equal(current.appointmentRevision,3);
 store.set(root+"academic_years/y",{schoolId:"s",status:"archived"});
 assert.equal((await readAdviserCandidate(input)).state,"historical_adviser_review_required");
 store.set(root+"academic_years/y",{schoolId:"s",status:"active"});
 store.set(root+"section_advisers/"+other.id,other);
 assert.equal((await readAdviserCandidate(input)).state,"adviser_review_required");
 store.delete(root+"section_advisers/"+other.id);
 store.set(root+"memberships/uid",{schoolId:"s",personId:"teacher",roles:["registrar"],status:"active"});
 assert.equal((await readAdviserCandidate(input)).state,"adviser_review_required");
});
test("form source review records provenance but cannot establish statutory approval",()=>{
 const {normalizeTemplateSource,mappingProjection}=require("../functions/school-academic-form-mapping.js");
 const source={issuingAuthority:" Education authority ",version:"2026",sourceReference:"Institutional reference",reviewReason:"Reviewed applicable form source"};
 const normalized=normalizeTemplateSource(source);
 assert.equal(normalized.issuingAuthority,"Education authority");
 assert.equal(normalizeTemplateSource(null),null);
 for(const change of [{issuingAuthority:""},{version:""},{sourceReference:"x".repeat(401)},{reviewReason:"short"}])assert.throws(()=>normalizeTemplateSource({...source,...change}));
 const projection=mappingProjection({scope:{mode:"sf9",yearId:"y",programId:"pr",gradeLevel:"9"},policy:{revision:1,templateReference:"School reviewed",periodEntries:[],subjectEntries:[],templateSource:normalized},terms:[],subjects:[],requiredTermIds:[],requiredSubjectIds:[]});
 assert.equal(projection.templateSourceState,"school_source_review_recorded");assert.equal(projection.officialFormMappingVerified,false);assert.equal(projection.signatoryAuthorityVerified,false);
});
