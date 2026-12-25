import assert from "node:assert/strict";
import test from "node:test";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
const helpers=require("../functions/school-grade-computation-evidence.js");
function checks({pinnedComputationEvidence:make,releasedComputationEvidenceMatches:verify},assert){
 const schoolId="school",offering={yearId:"year",subjectId:"subject",termId:"term"},settings={gradeComputation:"raw_weighted",categoryWeights:[{category:"Written",weight:100}],appliedSchemeId:"scheme",appliedSchemeRevision:1};
 const receipt=make({schoolId,offering,settings,policy:{subjectId:"subject",termId:"term",schemeId:"scheme",revision:1,subjectAssignmentRevision:1}});
 const old={schoolId,...offering,...settings,revision:2},header={...old,computationEvidence:receipt},grade={computationEvidenceDigest:receipt.digest};
 assert.equal(verify(header,grade,header),true);
 assert.equal(verify(header,grade,{...old,revision:3}),true);
 assert.equal(verify(header,{...grade,computationEvidenceDigest:"wrong"},header),false);
 assert.equal(verify(header,{},header),false);
 assert.equal(verify(old,grade,old),false);
 assert.equal(verify(old,{},header),false);
 assert.equal(verify(header,grade,old),false);
 assert.equal(verify({...header,categoryWeights:[{category:"Written",weight:90}]},grade,header),false);
 assert.equal(verify({...header,schoolId:"foreign"},grade,header),false);
 assert.equal(verify({...header,computationEvidence:{...receipt,assignmentRevision:2}},grade,header),false);
 assert.equal(verify(old,{},old),true);
 assert.equal(verify(old,{}, {...header,revision:3}),true);
 assert.equal(verify({...old,gradeComputation:"exact_table_v1"},{},old),false);
 assert.equal(verify(old,{}, {...old,gradeComputation:"exact_table_v1"}),false);
 assert.equal(verify(null,grade,header),false);
 assert.equal(verify(header,null,header),false);
 assert.equal(verify(header,grade,null),false);
}
test("released computation evidence follows the immutable released revision, not newer head",()=>checks(helpers,assert));
