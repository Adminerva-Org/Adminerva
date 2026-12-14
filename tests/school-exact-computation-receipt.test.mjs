import assert from "node:assert/strict";
import test from "node:test";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
const helpers={...require("../functions/school-academic-transmutation.js"),...require("../functions/school-exact-computation-receipt.js"),...require("../functions/school-grade-computation-evidence.js")};
function checks({candidateDigest,exactComputationReceipt:make,exactComputationReceiptMatches:verify,exactStudentComputationReceipt:student,exactStudentComputationReceiptMatches:verifyStudent,exactGradeEvidence,storedComputationEvidenceMatches,computationEvidenceSetMatches,releasedComputationEvidenceMatches},assert){
 const scope={schoolId:"school",offeringId:"class",yearId:"year",programId:"program",termId:"term",sectionId:"section",subjectId:"subject",periodType:"quarter"};
 const academicTable={version:1,precision:2,inputRounding:"floor",gradeFloor:70,bands:[{from:0,to:5999,grade:60},{from:6000,to:10000,grade:75}]};
 const categoryWeights=[{category:"Written",weight:100}],policy={source:"Synthetic test policy",academicTable,categoryWeights,baseComputation:"raw_weighted",applicability:{subjectId:"subject",programId:"program",periodTypes:["quarter"]}};
 const settings={gradeComputation:"exact_table_v1",academicTable,categoryWeights,appliedSchemeId:"scheme",appliedSchemeRevision:2};
 const candidate={revision:3,approvalRevision:4,baseSchemeRevision:2,policy,digest:candidateDigest({schoolId:"school",schemeId:"scheme",baseSchemeRevision:2},3,policy)};
 const args={scope,settings,candidate,assignmentRevision:1,sheetRevision:5,sourceDigest:"a".repeat(64)};
 const receipt=make(args);
 assert.equal(receipt.version,2);assert.equal(receipt.kind,"exact_preview");assert.equal(receipt.finalizationRevision,null);assert.equal(verify(receipt),true);assert.equal(verify(JSON.parse(JSON.stringify(receipt))),true);
 assert.equal(verify({...receipt,schoolId:"other"}),false);assert.equal(verify({...receipt,sourceDigest:"b".repeat(64)}),false);assert.equal(verify({...receipt,assignmentRevision:2}),false);assert.equal(verify({...receipt,candidateRevision:4}),false);assert.equal(verify({...receipt,approvalRevision:5}),false);assert.equal(verify({...receipt,policy:{...receipt.policy,source:"Different evidence"}}),false);
 assert.throws(()=>make({...args,scope:{...scope,schoolId:"other"}}));assert.throws(()=>make({...args,scope:{...scope,subjectId:"other"}}));assert.throws(()=>make({...args,scope:{...scope,periodType:"semester"}}));assert.throws(()=>make({...args,settings:{...settings,academicTable:{...academicTable,gradeFloor:75}}}));assert.throws(()=>make({...args,candidate:{...candidate,approvalRevision:3}}));assert.throws(()=>make({...args,sourceDigest:"bad"}));assert.throws(()=>make({...args,finalizationRevision:1}));assert.throws(()=>make({...args,handoffRevision:1}));
 const contract=make({...args,finalizationRevision:1,handoffRevision:2});
 assert.equal(contract.kind,"exact_finalization_contract");assert.equal(verify(contract),true);assert.notEqual(contract.digest,receipt.digest);
 const futureHeader={...scope,...settings,revision:1,computationEvidence:contract};
 assert.equal(storedComputationEvidenceMatches(futureHeader),false);assert.equal(computationEvidenceSetMatches(futureHeader,futureHeader,[{computationEvidenceDigest:contract.digest}]),false);assert.equal(releasedComputationEvidenceMatches(futureHeader,{computationEvidenceDigest:contract.digest},futureHeader),false);
 assert.equal(candidate.digest,candidateDigest({schemeId:"scheme",baseSchemeRevision:2,schoolId:"school"},3,{...policy,academicTable:{bands:academicTable.bands,gradeFloor:70,inputRounding:"floor",precision:2,version:1}}));
 const grade={personId:"student",...exactGradeEvidence(academicTable,599999n,10000n)},proof=student(receipt,grade);
 assert.equal(proof.finalGrade,70);assert.equal(verifyStudent(receipt,grade,proof),true);
 assert.equal(verifyStudent(receipt,{...grade,personId:"other"},proof),false);assert.equal(verifyStudent(receipt,{...grade,finalGrade:75},proof),false);assert.equal(verifyStudent(contract,grade,proof),false);assert.equal(verifyStudent(receipt,grade,{...proof,sourceDigest:"b".repeat(64)}),false);
 assert.equal(verifyStudent(receipt,grade,{...proof,exactInitial:{version:1,numerator:"60",denominator:"1"}}),false);
 assert.throws(()=>student(receipt,{...grade,exactTransmutation:{...grade.exactTransmutation,initialTicks:6000}}));
 const other=make({...args,sourceDigest:"b".repeat(64)});assert.notEqual(other.digest,receipt.digest);assert.equal(verifyStudent(other,grade,proof),false);
}
test("exact receipt v2 binds candidate, class, source revision and each student without activating official grading",()=>checks(helpers,assert));
