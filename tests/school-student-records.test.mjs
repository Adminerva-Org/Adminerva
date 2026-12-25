import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {readFileSync} from "node:fs";

const require=createRequire(import.meta.url);
const {
  normalizeGuardianEmail,guardianContactIdForEmail,guardianRelationshipId
}=require("../functions/school-guardian-identity.js");
const {
  REQUEST_TRANSITIONS,requestTypeLabel,transferRequestReview
}=require("../functions/school-student-records.js");

const service=readFileSync(new URL("../functions/school-student-records.js",import.meta.url),"utf8");
const enrollment=readFileSync(new URL("../functions/school-enrollment.js",import.meta.url),"utf8");
const peopleUi=readFileSync(new URL("../js/school-admin/people-access.mjs",import.meta.url),"utf8");
const recordsUi=readFileSync(new URL("../js/school-admin/student-records.mjs",import.meta.url),"utf8");
const recordsHtml=readFileSync(new URL("../school-student-records.html",import.meta.url),"utf8");

test("guardian identity is normalized and shared across sibling relationships",()=>{
  assert.equal(normalizeGuardianEmail(" Parent@Example.COM "),"parent@example.com");
  assert.equal(guardianContactIdForEmail("Parent@example.com"),guardianContactIdForEmail("parent@EXAMPLE.com"));
  assert.notEqual(guardianContactIdForEmail("one@example.com"),guardianContactIdForEmail("two@example.com"));
  const contact=guardianContactIdForEmail("parent@example.com");
  assert.equal(guardianRelationshipId("student-a",contact),guardianRelationshipId("student-a",contact));
  assert.notEqual(guardianRelationshipId("student-a",contact),guardianRelationshipId("student-b",contact));
});

test("document request lifecycle is explicit and terminal release is preserved",()=>{
  assert.deepEqual([...REQUEST_TRANSITIONS.requested].sort(),["cancelled","in_review"]);
  assert.deepEqual([...REQUEST_TRANSITIONS.in_review].sort(),["cancelled","ready"]);
  assert.deepEqual([...REQUEST_TRANSITIONS.ready].sort(),["cancelled","in_review","released"]);
  assert.deepEqual([...REQUEST_TRANSITIONS.released],[]);
  assert.deepEqual([...REQUEST_TRANSITIONS.cancelled],["in_review"]);
  assert.equal(requestTypeLabel("transcript_of_records"),"Transcript of Records");
});

test("Student Records 201 file aggregates canonical records instead of creating a duplicate student master",()=>{
  const start=service.indexOf('if(input.action==="student_file")');
  const end=service.indexOf('if(input.action==="adopt_primary_guardian")');
  const block=service.slice(start,end);
  assert.match(block,/student_registrations/);
  assert.match(block,/guardian_relationships/);
  assert.match(block,/class_record_period_grades/);
  assert.match(block,/student_document_requests/);
  assert.match(block,/class_record_finalizations/);
  assert.doesNotMatch(block,/tx\.create\([^\n]*people/);
});

test("released academic results resolve the exact released Class Record revision",()=>{
  assert.match(service,/releasedRevision=released\.get\(doc\.data\(\)\.offeringId\)\|\|0/);
  assert.match(service,/doc\.ref\.collection\("revisions"\)\.doc\(String\(releasedRevision\)\)/);
  assert.match(service,/Number\(historical\.data\(\)\.finalizationRevision\)!==releasedRevision/);
  assert.match(service,/status==="finalized"/);
});

test("guardian lifecycle is revision-safe and never hard deletes relationships",()=>{
  assert.match(service,/expectedRelationshipRevision/);
  assert.match(service,/expectedContactRevision/);
  assert.match(service,/This guardian relationship changed after you opened it/);
  assert.match(service,/end_guardian/);
  assert.match(service,/restore_guardian/);
  assert.doesNotMatch(service,/\.delete\(/);
});

test("new links reuse an existing canonical guardian contact instead of overwriting it",()=>{
  assert.match(service,/contactReused:contact\.exists&&!relationshipIdInput/);
  assert.match(service,/if\(relationshipIdInput\)[\s\S]*tx\.update\(contactRef/);
});

test("standard enrollment seeds canonical guardian relationships while preserving compatibility snapshots",()=>{
  assert.match(enrollment,/guardian_contacts/);
  assert.match(enrollment,/guardian_relationships/);
  assert.match(enrollment,/guardian_relationship_created_from_enrollment/);
  assert.match(enrollment,/primaryGuardianName:guardianName/);
  assert.match(enrollment,/primaryGuardianEmail:guardianEmail/);
});

test("People & Access no longer submits guardian contact fields as ordinary profile edits",()=>{
  const submit=peopleUi.slice(peopleUi.indexOf('get("pa-person-dialog-form").addEventListener("submit"'),
    peopleUi.indexOf('for(const id of ["pa-person-dialog"'));
  assert.match(submit,/details\.studentNumber/);
  assert.doesNotMatch(submit,/primaryGuardianName|primaryGuardianEmail|primaryGuardianMobile/);
  assert.match(peopleUi,/Guardian relationships belong to Student Records/);
});

test("Student Records UI deep-links to owning identity and enrollment workspaces",()=>{
  assert.match(recordsUi,/people-access\.html\?personId=/);
  assert.match(recordsUi,/school-enrollment\.html\?personId=/);
  assert.doesNotMatch(recordsHtml,/One record, not another student table/);
  assert.match(recordsHtml,/id="sr-open-people" hidden/);
  assert.match(recordsUi,/get\("sr-open-people"\)\.hidden=!picker\.scope\.current\.roles\.includes\("school_admin"\)/);
  assert.match(recordsUi,/schoolQuery="&schoolId="/);
  assert.match(recordsUi,/requestedSchoolId!==currentScope\.schoolId/);
  assert.match(recordsHtml,/js\/core\/adminerva-loader\.js/);
});


test("primary guardian selection is resolved inside the same transaction",()=>{
  assert.match(service,/tx\.get\(db\.collection\(root\+"guardian_relationships"\)\.where\("studentPersonId","==",personId\)\.limit\(51\)\)/);
  assert.match(enrollment,/const guardianRelationships=await tx\.get\(db\.collection\(root\+"guardian_relationships"\)/);
});


test("Student directory uses bounded school-local cursor pages without a whole-school ceiling",()=>{
  const block=service.slice(service.indexOf('if(input.action==="search_students")'),service.indexOf('if(input.action==="student_file")'));
  assert.match(block,/db\.collection\(root\+"people"\)/);
  assert.match(block,/orderBy\(FieldPath\.documentId\(\)\)/);
  assert.match(block,/startAfter\(cursor\)/);
  assert.match(block,/row\.schoolId!==ctx\.schoolId/);
  assert.match(block,/nextCursor,truncated:Boolean\(nextCursor\)/);
  assert.doesNotMatch(block,/limit\(251\)/);
  assert.match(recordsUi,/directoryCursor=result\.nextCursor\|\|null/);
  assert.match(recordsUi,/Search more records/);
  assert.match(recordsHtml,/id="sr-more"/);
});


test("student-file history is independently paged and retains exact released grade resolution",()=>{
  const block=service.slice(service.indexOf('if(input.action==="student_file")'),service.indexOf('if(input.action==="adopt_primary_guardian")'));
  assert.match(block,/async function historyPage/);assert.match(block,/where\(field,"==",personId\)\.orderBy\(FieldPath\.documentId\(\)\)/);
  assert.match(block,/nextCursors\[name\]/);assert.match(block,/nextCursors,historySection:section/);
  assert.doesNotMatch(block,/Student 201-file history requires pagination/);
  assert.match(recordsUi,/run!==fileRun\|\|current\?\.person.personId!==personId/);
  assert.match(recordsUi,/current\[section\]=sortHistory/);
  assert.match(recordsHtml,/data-sr-view="releasedGrades"/);
});


test("school-wide document queue uses school-scoped cursors and reuses canonical request lifecycle",()=>{
  const block=service.slice(service.indexOf('if(input.action==="list_document_requests")'),service.indexOf('if(input.action==="search_students")'));
  assert.match(block,/student_document_requests/);assert.match(block,/where\("schoolId","==",ctx.schoolId\)/);
  assert.match(block,/nextCursor/);assert.match(block,/doc.data\(\).schoolId===ctx.schoolId/);
  assert.match(recordsUi,/openRequestLifecycle\(row,next,true\)/);assert.match(recordsHtml,/id="sr-requests-workspace"/);
});


test("LRN is an existing twelve digit string, never an invented student identifier",()=>{
  const {normalizeLrn,normalizeRegistrarProfile}=require("../functions/school-student-records.js");
  assert.equal(normalizeLrn("001234567890"),"001234567890");assert.equal(normalizeLrn(""),null);
  assert.throws(()=>normalizeLrn(123456789012));assert.throws(()=>normalizeLrn("12345678901"));
  assert.throws(()=>normalizeRegistrarProfile({lrn:"123456789012",lrnState:"unrecorded"}));
  assert.equal(normalizeRegistrarProfile({lrn:"123456789012",lrnState:"verified"}).lrnState,"verified");
  assert.match(service,/student_lrn_claims/);assert.match(service,/status:"superseded"/);
  assert.match(service,/This LRN is already associated/);assert.match(service,/requireRegistrarMembership/);
  assert.doesNotMatch(service.slice(service.indexOf('if(input.action==="search_students")'),service.indexOf('if(input.action==="student_file")')),/row\.lrn/);
});


test("academic preparation resolves released evidence and labels the result non-official",()=>{
  const {releasedGrade,certificateTemplate}=require("../functions/school-record-credentials.js");
  const grade={schoolId:"school",personId:"student",offeringId:"class",status:"finalized",finalizationRevision:2,finalGrade:91};
  assert.equal(releasedGrade(grade,"school","student","class",2),true);
  assert.equal(releasedGrade(grade,"other","student","class",2),false);
  assert.equal(releasedGrade(grade,"school","student","class",3),false);
  assert.equal(releasedGrade({...grade,finalGrade:null},"school","student","class",2),false);
  assert.throws(()=>certificateTemplate({signatoryName:"Registrar"}));
  const credential=readFileSync(new URL("../functions/school-record-credentials.js",import.meta.url),"utf8");
  assert.match(credential,/officialForm:false/);assert.match(credential,/certificateDraftDigest/);
  assert.match(credential,/Source registration, student or template changed/);assert.match(credential,/credentialState:"revoked"/);
  assert.match(credential,/signatureVerified:false/);assert.match(service,/Use the certificate issuance action/);
  assert.match(recordsUi,/UNSIGNED COPY/);
});


test("certificate digest survives Firestore map key ordering and rejects changed content",()=>{
  const {certificateDigest}=require("../functions/school-record-credentials.js");
  const first={studentName:"Student",templateRevision:1,placement:{year:"2026",period:"Q1"}};
  assert.equal(certificateDigest(first),certificateDigest({placement:{period:"Q1",year:"2026"},templateRevision:1,studentName:"Student"}));
  assert.notEqual(certificateDigest(first),certificateDigest({...first,templateRevision:2}));
  assert.match(service,/find_student_by_lrn/);assert.match(service,/claim.data\(\).status!=="active"/);
  assert.match(recordsHtml,/id="sr-lrn-dialog"/);
});


test("previous-school academic evidence is school-local, revisioned and separate from Class Record",()=>{
  const {externalRecordDetails,externalKey}=require("../functions/school-external-academic-records.js");
  const input={sourceSchool:"Prior school",schoolYear:"2025–2026",gradeLevel:"10",period:"Year",sourceReference:"File 1",results:[{subject:"Mathematics",result:"Passed"}]};
  assert.equal(externalRecordDetails(input).results[0].result,"Passed");assert.throws(()=>externalRecordDetails({...input,results:[{subject:"Math",result:"90"},{subject:"math",result:"91"}]}));
  assert.equal(externalKey("student",input),externalKey("student",{...input,sourceSchool:"prior school"}));assert.notEqual(externalKey("student",input),externalKey("other",input));
  const external=readFileSync(new URL("../functions/school-external-academic-records.js",import.meta.url),"utf8");
  assert.match(external,/ref.collection\("revisions"\)/);assert.match(external,/confirmSourceReviewed/);assert.doesNotMatch(external,/class_record_period_grades|student_registrations|enrollments\//);
  const credential=readFileSync(new URL("../functions/school-record-credentials.js",import.meta.url),"utf8");
  assert.match(credential,/mode==="sf10"&&!yearId/);assert.match(credential,/doc.data\(\).state==="verified"/);
});


test("institutional credential eligibility requires exact canonical outcomes and explicit moral attestation",()=>{
  const {eligibleRegistration,CREDENTIAL_TYPES}=require("../functions/school-record-credentials.js");
  assert.equal(eligibleRegistration("graduation_certificate",{status:"ended",endReasonType:"progression",progressionType:"graduation"}),true);
  assert.equal(eligibleRegistration("graduation_certificate",{status:"ended",endReasonType:"progression",progressionType:"promotion"}),false);
  assert.equal(eligibleRegistration("transfer_certificate",{status:"ended",endReasonType:"withdrawal"}),false);
  assert.equal(eligibleRegistration("transfer_certificate",{status:"ended",endReasonType:"transfer_out"}),true);
  assert.equal(eligibleRegistration("transfer_certificate",{status:"ended",endReasonType:"transfer_out",progressionType:"promotion"}),true);
  assert.equal(eligibleRegistration("certificate_of_enrollment",{status:"ended"}),false);
  assert.equal(CREDENTIAL_TYPES.good_moral_certificate.prefix,"GMC");
  const source=readFileSync(new URL("../functions/school-record-credentials.js",import.meta.url),"utf8");
  assert.match(source,/confirmSourceReviewed!==true/);assert.match(source,/attestation.registrationRevision/);assert.match(source,/A verified School Administrator must record/);
});


test("withdrawn office approval invalidates the unissued Good Moral draft",()=>{
  const source=readFileSync(new URL("../functions/school-record-credentials.js",import.meta.url),"utf8");
  const block=source.slice(source.indexOf('if(input.action==="withdraw_good_moral_attestation")'),source.indexOf('if(input.action==="record_good_moral_attestation")'));
  assert.match(block,/certificateDraft:FieldValue.delete\(\)/);assert.match(block,/status:"withdrawn"/);assert.match(block,/school_admin/);assert.match(block,/revision:expected\+1/);
});


test("record review detects duplicate identifiers and placements without treating optional profile fields as enrollment gates",()=>{
  const {studentReadinessIssues}=require("../functions/school-student-records.js");
  const scope={schoolId:"school",personId:"student",person:{displayName:"Student",birthDate:"2012-01-01",studentNumber:"A",status:"active",accountResponsibility:"guardian"},profile:{lrn:"001234567890",lrnState:"verified",sex:"female",addressLine:"Address",cityMunicipality:"City"},claim:{schoolId:"school",personId:"student",status:"active"},numberMatches:1,registrations:[{status:"active",yearId:"year",termId:"term"}],guardians:[{status:"active",isPrimary:true}]};
  assert.deepEqual(studentReadinessIssues(scope).map(row=>row.code),["legal_name_review"]);
  const issues=studentReadinessIssues({...scope,numberMatches:2,claim:{schoolId:"school",personId:"other",status:"active"},registrations:[...scope.registrations,...scope.registrations]});
  assert.deepEqual(issues.filter(row=>row.level==="conflict").map(row=>row.code).sort(),["duplicate_active_placement","duplicate_student_number","lrn_claim_conflict"]);
  assert.match(service,/student_record_readiness/);assert.match(service,/requestedRegistrationId:registrationId/);
  assert.match(recordsUi,/Request transfer certificate/);
});


test("student file only shows exact canonical finite released grades, not missing values as zero",()=>{
  assert.match(service,/doc.id===key\(doc.data\(\).offeringId,personId\)/);
  assert.match(service,/typeof doc.data\(\).finalGrade==="number"&&Number.isFinite/);
  assert.match(recordsHtml,/id="sr-request-status"/);
});


test("canonical identity amendments are revision checked and recovery refuses Registrar evidence",()=>{
  const {checkedBirthDate,studentIdentityChange}=require("../functions/people-directory.js");
  assert.equal(checkedBirthDate("2012-02-29"),"2012-02-29");assert.throws(()=>checkedBirthDate("2011-02-29"));
  assert.deepEqual(studentIdentityChange({displayName:"Original",studentNumber:"001",birthDate:"2012-02-29"},{displayName:"Corrected",studentNumber:"001",birthDate:"2012-02-29"}),{displayName:"Corrected"});
  const directory=readFileSync(new URL("../functions/people-directory.js",import.meta.url),"utf8");
  assert.match(directory,/verified School Administrator must review student identity corrections/);
  assert.match(directory,/Resolve pending linked admissions/);assert.match(directory,/registrarEvidence\[0\].exists/);
  assert.match(directory,/This student number belongs to another directory record/);assert.match(enrollment,/A conflicting school identity exists/);
  assert.match(service,/identityCandidates:\[\.\.\.candidates.values\(\)\]/);
});


test("confirmed archived recovery aliases are distinguished from unresolved identities",()=>{
  assert.match(enrollment,/doc.data\(\).mergedIntoPersonId===personId/);
  assert.match(service,/reviewedAlias:row.status==="archived"/);
  assert.match(recordsUi,/Reviewed archived alias/);
  assert.match(enrollment,/displayName:person.data\(\).displayName\|\|source.displayName/);
});


test("legal-name review preserves exact parts, explicit absence and canonical identity binding",()=>{
  const {normalizeLegalNameReview,legalNameReviewCurrent,legalNameIdentityBasis}=require("../functions/school-student-records.js");
  const person={displayName:"Fixture learner",birthDate:"2012-02-29"};
  const input={state:"verified",givenName:" María José ",familyName:"Dela Cruz",middleNameState:"none",suffixState:"recorded",suffix:"III",evidenceReference:"Birth record R-1"};
  const details=normalizeLegalNameReview(input);
  assert.equal(details.givenName,"María José");assert.equal(details.middleName,null);assert.equal(details.familyName,"Dela Cruz");
  const stored={...details,identityBasis:legalNameIdentityBasis(person),verifiedByUid:"registrar",verifiedAt:123};
  assert.equal(legalNameReviewCurrent(stored,person),true);
  assert.equal(legalNameReviewCurrent(stored,{...person,displayName:"Corrected learner"}),false);
  assert.equal(legalNameReviewCurrent(stored,{...person,birthDate:"2012-03-01"}),false);
  assert.equal(legalNameReviewCurrent({...stored,verifiedAt:null},person),false);
  for(const change of [{givenName:""},{middleNameState:"unknown"},{middleNameState:"recorded"},{suffixState:"none"},{evidenceReference:""},{givenName:"A\nB"},{givenName:12},{state:"unrecorded"}])
    assert.throws(()=>normalizeLegalNameReview({...input,...change}));
});
test("profile updates preserve omitted legal-name reviews and require a current identity snapshot for verification",()=>{
  assert.match(service,/Object.hasOwn\(input.profile\|\|\{\},"legalNameReview"\)/);
  assert.match(service,/input.expectedNameIdentityBasis!==legalNameIdentityBasis\(person.data\(\)\)/);
  assert.match(service,/priorReview:prior.legalNameReview\|\|null,review:payload.legalNameReview/);
  assert.match(recordsUi,/if\(legalNameDirty\)profile.legalNameReview=/);
  assert.match(recordsUi,/result.schoolId!==schoolId\|\|result.personId!==personId/);
});


test("readiness history rejects mismatched school and person ownership without exposing row details",()=>{
  const {readinessOwnedRows}=require("../functions/school-student-records.js");
  const row={schoolId:"school",personId:"student",status:"active"};
  const snapshot=(...rows)=>({docs:rows.map(value=>({data:()=>value}))});
  assert.deepEqual(readinessOwnedRows(snapshot(row),"school","student","personId"),[row]);
  assert.throws(()=>readinessOwnedRows(snapshot(row,{...row,schoolId:"other"}),"school","student","personId"),/ownership could not be verified/);
  assert.throws(()=>readinessOwnedRows(snapshot({...row,personId:"other"}),"school","student","personId"),/ownership could not be verified/);
  assert.throws(()=>readinessOwnedRows(snapshot({schoolId:"school",studentPersonId:"other"}),"school","student","studentPersonId"),/ownership could not be verified/);
});

test("bounded guardian review does not infer missing relationships or missing primary",()=>{
  const {studentReadinessIssues}=require("../functions/school-student-records.js");
  const scope={schoolId:"school",personId:"student",person:{},registrations:[],guardians:[],guardianPartial:true};
  const codes=overrides=>studentReadinessIssues({...scope,...overrides}).map(issue=>issue.code);
  assert.ok(!codes({}).includes("guardian_missing"));
  assert.ok(!codes({guardians:[{status:"active"}]}).includes("guardian_primary_review"));
  assert.ok(codes({guardianPartial:false}).includes("guardian_missing"));
  assert.ok(codes({guardianPartial:false,guardians:[{status:"active"}]}).includes("guardian_primary_review"));
  assert.ok(codes({guardians:[{status:"active",isPrimary:true},{status:"active",isPrimary:true}]}).includes("guardian_primary_review"));
  const block=service.slice(service.indexOf('if(input.action==="student_record_readiness")'),service.indexOf('if(input.action==="preview_missing_lrn")'));
  assert.match(block,/db\.runTransaction/);assert.match(block,/requireRegistrarMembership\(read\)/);assert.match(block,/readOnly:true/);
});


test("record review distinguishes incomplete scans from clearance and discards failed or previous student state",()=>{
  const review=recordsUi.slice(recordsUi.indexOf("async function loadReadiness()"),recordsUi.indexOf('get("sr-readiness-refresh").addEventListener'));
  assert.match(review,/readinessData=null;host\.replaceChildren/);
  assert.match(review,/data\?\.personId!==personId/);
  assert.match(review,/INCOMPLETE scan/);
  assert.match(review,/not academic or document issuance clearance/);
  assert.match(review,/Number\(b\.level==="conflict"\)-Number\(a\.level==="conflict"\)/);
  const open=recordsUi.slice(recordsUi.indexOf("async function openStudent("),recordsUi.indexOf("function openGuardian("));
  assert.match(open,/fileHost\.hidden=true;current=null/);
});


test("transfer certificate lookup is exact, preserves existing lifecycle, and fails closed for ambiguous history",()=>{
 const scope={schoolId:"school",personId:"p",registrationId:"reg"};
 const row={id:"one",schoolId:"school",personId:"p",type:"transfer_certificate",requestedRegistrationId:"reg",generationMode:"institutional",revision:2,status:"requested"};
 assert.equal(transferRequestReview([],scope).state,"available");
 assert.equal(transferRequestReview([{...row,requestedRegistrationId:"other"}],scope).state,"available");
 for(const status of ["requested","in_review","ready","released","cancelled"]){
   const result=transferRequestReview([{...row,status}],scope);
   assert.equal(result.state,"existing");assert.equal(result.request.requestId,"one");assert.equal(result.request.status,status);
 }
 assert.equal(transferRequestReview([{...row,requestedRegistrationId:undefined,issuedCertificate:{registrationId:"reg"}}],scope).state,"existing");
 assert.equal(transferRequestReview([{...row,requestedRegistrationId:undefined}],scope).state,"review");
 assert.equal(transferRequestReview([row,{...row,id:"two"}],scope).state,"review");
 assert.equal(transferRequestReview([{...row,schoolId:"other"}],scope).state,"conflict");
 assert.equal(transferRequestReview([{...row,personId:"other"}],scope).state,"conflict");
 assert.equal(transferRequestReview([{...row,certificateDraft:{registrationId:"other"}}],scope).state,"conflict");
 assert.equal(transferRequestReview([{...row,status:"unknown"}],scope).state,"conflict");
});

test("transfer handoff matches exact recorded student identity without granting login access",()=>{
 const {transferIdentityMatches,tokenMatches,recordId}=require("../functions/school-transfer-handoff.js");
 const {createHash}=require("node:crypto");
 const p={displayName:"Example Student",birthDate:"2010-04-01",accountResponsibility:"student",activationEmailHash:"a".repeat(64)};
 assert.equal(transferIdentityMatches(p,{...p,displayName:" example  student "}),true);
 for(const q of [{...p,displayName:"Different"},{...p,birthDate:"2010-04-02"},{...p,activationEmailHash:"b".repeat(64)},{...p,accountResponsibility:"guardian"},{...p,activationEmailHash:null}])assert.equal(transferIdentityMatches(p,q),false);
 const secret="a".repeat(64),row={state:"issued",expiresAtMs:200,secretHash:createHash("sha256").update(secret).digest("hex")};
 assert.equal(tokenMatches(row,secret,100),true);
 assert.equal(tokenMatches(row,secret,200),false);
 assert.equal(tokenMatches(row,"b".repeat(64),100),false);
 assert.equal(tokenMatches({...row,state:"linked"},secret,100),false);
 assert.equal(tokenMatches({...row,state:"revoked"},secret,100),false);
 assert.notEqual(recordId("source","reg"),recordId("other","reg"));
});


async function transferTransactionChecks({registrarTransferHandoff,assert}){
 const source="source-school",target="target-school",other="other-school",sourceRoot="schools/"+source+"/",targetRoot="schools/"+target+"/",otherRoot="schools/"+other+"/";
 const school={state:"active",compatibilityMode:"v4_only",provisioningMode:"standard"};
 const identity={kind:"student",status:"active",displayName:"Example Student",birthDate:"2010-04-01",accountResponsibility:"student",activationEmailHash:"a".repeat(64),revision:1};
 const makeMember=schoolId=>({schoolId,status:"active",roles:["registrar"]});
 function fixture(){
   const rows=new Map(Object.entries({
     ["platform_schools/"+source]:school,["platform_schools/"+target]:school,["platform_schools/"+other]:school,
     [sourceRoot+"memberships/admin"]:makeMember(source),[targetRoot+"memberships/admin"]:makeMember(target),[otherRoot+"memberships/admin"]:makeMember(other),
     [sourceRoot+"people/p1"]:{...identity,schoolId:source},[targetRoot+"people/p2"]:{...identity,schoolId:target},[otherRoot+"people/p2"]:{...identity,schoolId:other},
     [sourceRoot+"student_registrations/r1"]:{schoolId:source,personId:"p1",status:"ended",endReasonType:"transfer_out",revision:2},
     [targetRoot+"student_registrations/r2"]:{schoolId:target,personId:"p2",status:"active",applicationId:"a2",revision:1},
     [otherRoot+"student_registrations/r2"]:{schoolId:other,personId:"p2",status:"active",applicationId:"a2",revision:1},
     [targetRoot+"enrollment_applications/a2"]:{schoolId:target,personId:"p2",registrationId:"r2",status:"enrolled",applicationType:"transferee"},
     [otherRoot+"enrollment_applications/a2"]:{schoolId:other,personId:"p2",registrationId:"r2",status:"enrolled",applicationType:"transferee"}
   }));
   let serial=0,writes=0,now=1000,sequence=0;
   const ref=path=>({path,id:path.split("/").at(-1)});
   const snap=r=>({id:r.id,ref:r,exists:rows.has(r.path),data:()=>rows.get(r.path)});
   const db={doc:ref,collection:path=>({doc:()=>ref(path+"/audit"+(++serial))}),runTransaction:async fn=>{
     const staged=[];let writeStarted=false;
     const tx={get:async r=>{if(writeStarted)throw Error("read after write");return snap(r);},
       set(r,v){writeStarted=true;staged.push([r.path,v]);},
       create(r,v){writeStarted=true;if(rows.has(r.path))throw Error("duplicate");staged.push([r.path,v]);},
       update(r,v){writeStarted=true;if(!rows.has(r.path))throw Error("missing");staged.push([r.path,{...rows.get(r.path),...v}]);}};
     const result=await fn(tx);for(const [k,v] of staged){rows.set(k,v);writes++;}return result;
   }};
   const call=(schoolId,input,extra={})=>registrarTransferHandoff({db,ctx:{schoolId,uid:"admin",roles:["registrar"],...extra},input,clock:()=>now,random:()=>String(++sequence).padStart(64,"0")});
   const issue=(extra={})=>call(source,{action:"issue_transfer_handoff",personId:"p1",registrationId:"r1",expectedRevision:0,destinationSchoolId:target,consentReference:"authorization 123",reason:"Reviewed institutional transfer",...extra});
   const link=(code,schoolId=target,extra={})=>call(schoolId,{action:"link_transfer_handoff",personId:"p2",registrationId:"r2",expectedRegistrationRevision:1,reason:"Reviewed receiving transfer",code,...extra});
   return {rows,call,issue,link,setNow:v=>now=v,writes:()=>writes};
 }
 const fx=fixture(),issued=await fx.issue();
 assert.equal(issued.state,"issued");assert.equal(issued.code.length,105);
 const stored=[...fx.rows].find(([k])=>k.startsWith("system_private/"))[1];
 assert.equal(JSON.stringify(stored).includes(issued.code.split(".")[1]),false);
 const read=await fx.call(source,{action:"get_transfer_handoff",personId:"p1",registrationId:"r1"});
 assert.equal(read.code,undefined);assert.equal(read.state,"issued");
 const before=fx.writes();
 await assert.rejects(fx.link(issued.code,other),e=>e.code==="permission-denied");assert.equal(fx.writes(),before);
 const linked=await fx.link(issued.code);
 assert.equal(linked.state,"linked");assert.equal(fx.rows.get(targetRoot+"student_registrations/r2").revision,2);
 assert.equal(fx.rows.get(sourceRoot+"student_registrations/r1").status,"ended");
 assert.equal(fx.rows.get(targetRoot+"people/p2").authUid,undefined);
 assert.equal([...fx.rows].filter(([k])=>k.startsWith("system_private/"))[0][1].secretHash,null);
 const linkedWrites=fx.writes();await assert.rejects(fx.link(issued.code,target,{expectedRegistrationRevision:2}));assert.equal(fx.writes(),linkedWrites);
 const rotated=fixture(),first=await rotated.issue(),second=await rotated.issue({expectedRevision:1});
 await assert.rejects(rotated.link(first.code),e=>e.code==="permission-denied");
 await rotated.call(source,{action:"revoke_transfer_handoff",personId:"p1",registrationId:"r1",expectedRevision:2,reason:"Withdraw institutional request"});
 await assert.rejects(rotated.link(second.code),e=>e.code==="permission-denied");
 for(const [label,change,code] of [
   ["expired",x=>x.setNow(8*24*60*60*1000),"permission-denied"],
   ["source restored",x=>x.rows.set(sourceRoot+"student_registrations/r1",{schoolId:source,personId:"p1",status:"active",revision:3}),"failed-precondition"],
   ["source changed",x=>x.rows.set(sourceRoot+"people/p1",{...identity,schoolId:source,revision:2}),"failed-precondition"],
   ["wrong identity",x=>x.rows.set(targetRoot+"people/p2",{...identity,schoolId:target,birthDate:"2010-04-02"}),"failed-precondition"],
   ["not transferee",x=>x.rows.set(targetRoot+"enrollment_applications/a2",{schoolId:target,personId:"p2",registrationId:"r2",status:"enrolled",applicationType:"new"}),"failed-precondition"],
   ["suspended registrar",x=>x.rows.set(targetRoot+"memberships/admin",{schoolId:target,status:"suspended",roles:["registrar"]}),"permission-denied"],
   ["archived target",x=>x.rows.set(targetRoot+"people/p2",{...identity,schoolId:target,status:"archived"}),"failed-precondition"],
   ["test target",x=>x.rows.set(targetRoot+"people/p2",{...identity,schoolId:target,testAccount:true}),"failed-precondition"]
 ]){
   const x=fixture(),receipt=await x.issue();change(x);const count=x.writes();
   await assert.rejects(x.link(receipt.code),e=>e.code===code,label);assert.equal(x.writes(),count,label);
 }
 const noOverride=fixture();await assert.rejects(noOverride.call(source,{action:"get_transfer_handoff",personId:"p1",registrationId:"r1"},{platformOverride:true}),e=>e.code==="permission-denied");
}

test("inter-school handoff transaction preserves school boundaries, single use, and source history",async()=>{
 const {registrarTransferHandoff}=require("../functions/school-transfer-handoff.js");
 await transferTransactionChecks({registrarTransferHandoff,assert});
});

test("alumni graduation view derives only reviewed official decisions and distinguishes continuing enrollment",()=>{
 const {alumniGraduationReview}=require("../functions/school-student-records.js");
 const schoolId="school",registrationId="r",row={schoolId,personId:"p",status:"ended",endReasonType:"progression",progressionType:"graduation",graduated:true,yearId:"y",programId:"pr",termId:"t",sectionId:"s"};
 const person={schoolId,kind:"student",status:"archived",authUid:"u"};
 const event={schoolId,personId:"p",registrationId,action:"student_registration_progressed",progressionType:"graduation",fromYearId:"y",fromProgramId:"pr",fromTermId:"t",fromSectionId:"s"};
 const input={schoolId,registrationId,row,person,registrations:[row],audits:[event]};
 assert.equal(alumniGraduationReview(input).currentEnrollment,"no_active_registration");
 assert.equal(alumniGraduationReview({...input,registrations:[row,{...row,status:"active"}]}).currentEnrollment,"active_registration");
 for(const change of [{row:{...row,status:"active"}},{row:{...row,progressionType:"promotion"}},{row:{...row,progressedToRegistrationId:"next"}},{person:{...person,schoolId:"other"}},{audits:[]},{audits:[event,event]},{audits:[{...event,fromSectionId:"wrong"}]},{registrations:[{...row,schoolId:"other"}]}])assert.equal(alumniGraduationReview({...input,...change}).state,"review");
 assert.equal(alumniGraduationReview({...input,person:{...person,testAccount:true}}).state,"excluded");
 assert.equal(alumniGraduationReview({...input,testDesignation:{kind:"student",status:"retired"}}).state,"excluded");
});

test("reviewed transfer activation requires original school identity and ordinary student roles",()=>{
 const {transferAccountIdentityEligible}=require("../functions/school-transfer-account.js");
 const common={displayName:"Example Student",birthDate:"2010-04-01",kind:"student",status:"active",accountResponsibility:"student",activationEmailHash:"a".repeat(64)};
 const input={schoolId:"target",personId:"p2",person:{...common,schoolId:"target"},registration:{schoolId:"target",personId:"p2",status:"active",accountResponsibility:"student",studentEmailRequired:true},sourcePerson:{...common,schoolId:"source",authUid:"u"},sourceMembership:{schoolId:"source",personId:"p1",status:"suspended",roles:["student"]},sourceSchoolId:"source",sourcePersonId:"p1",emailHash:"a".repeat(64),uid:"u"};
 assert.equal(transferAccountIdentityEligible(input),true);
 for(const change of [{uid:"other"},{emailHash:"b".repeat(64)},{person:{...input.person,testAccount:true}},{person:{...input.person,authUid:"other"}},{registration:{...input.registration,status:"ended"}},{registration:{...input.registration,studentEmailRequired:false}},{sourceMembership:{...input.sourceMembership,roles:["student","teacher"]}},{sourceMembership:{...input.sourceMembership,personId:"other"}},{sourcePerson:{...input.sourcePerson,authUid:"other"}}])assert.equal(transferAccountIdentityEligible({...input,...change}),false);
});

test("graduation departure blocks active study, unrelated roles, ambiguous identity and test accounts",()=>{
 const {departureBlockers,eligibleAlumniReturn}=require("../functions/school-alumni-departure.js");
 const schoolId="school",personId="p",person={schoolId,kind:"student",status:"active",authUid:"u",accountResponsibility:"student"},member={schoolId,personId,status:"active",roles:["student"],revision:1};
 const ended={schoolId,personId,status:"ended"},input={schoolId,personId,person,member,index:{schoolId,status:"active",roles:["student"],revision:1},graduation:{state:"recorded"},registrations:[ended],enrollments:[ended],applications:[],uidMatches:[personId]};
 assert.deepEqual(departureBlockers(input),[]);
 for(const change of [{graduation:{state:"review"}},{registrations:[{...ended,status:"active"}]},{enrollments:[{...ended,status:"active"}]},{applications:[{...ended,status:"accepted"}]},{member:{...member,roles:["student","teacher"]}},{index:{...input.index,revision:2}},{uidMatches:[personId,"other"]},{designation:{kind:"student",status:"retired"}},{platform:{status:"active"}},{registrations:[{...ended,schoolId:"other"}]}])assert.ok(departureBlockers({...input,...change}).length);
 const returning={schoolId,personId,person,member:{...member,status:"suspended"},registrations:[{schoolId,personId,status:"active",accountResponsibility:"student",studentEmailRequired:true}]};
 assert.equal(eligibleAlumniReturn(returning),true);
 for(const change of [{registrations:[]},{registrations:[ended]},{person:{...person,accountResponsibility:"guardian"}},{member:{...returning.member,roles:["student","teacher"]}},{registrations:[{...returning.registrations[0],schoolId:"other"}]}])assert.equal(eligibleAlumniReturn({...returning,...change}),false);
});


async function alumniDepartureTransactionChecks({alumniDepartureAction,alumniGraduationReview,assert}){
 const schoolId="pilot-school",personId="p",registrationId="r",root="schools/"+schoolId+"/",memberPath=root+"memberships/u",indexPath="platform_users/u/memberships/"+schoolId;
 const grad={schoolId,personId,status:"ended",endReasonType:"progression",progressionType:"graduation",graduated:true,yearId:"y",programId:"pr",termId:"t",sectionId:"s",revision:2};
 const event={schoolId,personId,registrationId,action:"student_registration_progressed",progressionType:"graduation",fromYearId:"y",fromProgramId:"pr",fromTermId:"t",fromSectionId:"s"};
 function fixture(){
  const rows=new Map(Object.entries({
   ["platform_schools/"+schoolId]:{state:"active",compatibilityMode:"v4_only",provisioningMode:"standard"},
   [root+"memberships/admin"]:{schoolId,status:"active",roles:["school_admin"]},
   [root+"people/p"]:{schoolId,kind:"student",status:"active",authUid:"u",revision:2},
   [memberPath]:{schoolId,personId,status:"active",roles:["student"],revision:3},
   [indexPath]:{schoolId,status:"active",roles:["student"],revision:3},
   [root+"student_registrations/r"]:grad,[root+"enrollments/e"]:{schoolId,personId,status:"ended",revision:2},
   [root+"directory_audit/graduation"]:event,
   "schools/other-school/memberships/u":{schoolId:"other-school",personId:"other",status:"active",roles:["student"],revision:1}
  }));let serial=0,writes=0;
  const ref=path=>({path,id:path.split("/").at(-1)}),snap=r=>({id:r.id,ref:r,exists:rows.has(r.path),data:()=>rows.get(r.path)});
  function query(path,filters=[],limit=Infinity){return {where:(field,op,value)=>query(path,[...filters,[field,value]],limit),limit:n=>query(path,filters,n),doc:()=>ref(path+"/audit"+(++serial)),read:()=>{const docs=[...rows.keys()].filter(k=>k.startsWith(path+"/")&&k.split("/").length===path.split("/").length+1&&filters.every(([key,v])=>rows.get(k)[key]===v)).slice(0,limit).map(k=>snap(ref(k)));return {docs,size:docs.length};}};}
  const db={doc:ref,collection:query,runTransaction:async fn=>{
   const staged=[];let wrote=false;
   const tx={get:async r=>{if(wrote)throw Error("read after write");return r.read?r.read():snap(r);},update(r,v){wrote=true;if(!rows.has(r.path))throw Error("missing");staged.push([r.path,{...rows.get(r.path),...v}]);},set(r,v){wrote=true;staged.push([r.path,v]);},create(r,v){wrote=true;if(rows.has(r.path))throw Error("duplicate");staged.push([r.path,v]);}};
   const result=await fn(tx);for(const [k,v] of staged){rows.set(k,v);writes++;}return result;
  }};
  const call=(input,ctx={})=>alumniDepartureAction({db,ctx:{schoolId,uid:"admin",roles:["school_admin"],...ctx},input:{personId,registrationId,...input},reviewGraduation:alumniGraduationReview});
  const preview=()=>call({action:"preview_alumni_departure"}),apply=token=>call({action:"confirm_alumni_departure",confirmSchoolDeparture:true,reason:"Confirmed permanent departure",expectedReviewToken:token});
  return {rows,preview,apply,call,writes:()=>writes};
 }
 const x=fixture(),review=await x.preview();assert.equal(review.canApply,true);assert.equal(x.writes(),0);
 assert.equal(review.uid,undefined);
 const result=await x.apply(review.reviewToken);assert.equal(result.status,"suspended");assert.equal(x.writes(),3);
 assert.equal(x.rows.get(memberPath).studentAccessEndReason,"graduation_departure");
 assert.equal(x.rows.get(indexPath).status,"suspended");
 assert.equal(x.rows.get("schools/other-school/memberships/u").status,"active");
 assert.equal(x.rows.get(root+"people/p").authUid,"u");assert.equal(x.rows.get(root+"student_registrations/r").status,"ended");
 await assert.rejects(x.apply(review.reviewToken),e=>e.code==="failed-precondition");assert.equal(x.writes(),3);
 for(const [path,record] of [
  [root+"student_registrations/next",{schoolId,personId,status:"active",revision:1}],
  [root+"enrollments/club",{schoolId,personId,status:"active",revision:1}],
  [root+"enrollment_applications/return",{schoolId,personId,status:"accepted",revision:1}],
  [memberPath,{schoolId,personId,status:"active",roles:["student","teacher"],revision:3}],
  ["platform_test_accounts/u",{kind:"student",status:"retired"}]
 ]){const a=fixture(),p=await a.preview();a.rows.set(path,record);await assert.rejects(a.apply(p.reviewToken),e=>e.code==="failed-precondition");assert.equal(a.writes(),0);}
 const stale=fixture(),p=await stale.preview();stale.rows.set(root+"enrollments/e",{schoolId,personId,status:"ended",revision:3});await assert.rejects(stale.apply(p.reviewToken),e=>e.code==="failed-precondition");assert.equal(stale.writes(),0);
 const unauthorized=fixture();await assert.rejects(unauthorized.call({action:"preview_alumni_departure"},{roles:["registrar"]}),e=>e.code==="permission-denied");await assert.rejects(unauthorized.call({action:"preview_alumni_departure"},{platformOverride:true}),e=>e.code==="permission-denied");
}

test("alumni departure only retires reviewed school membership and preserves identity and history",async()=>{
 const {alumniDepartureAction}=require("../functions/school-alumni-departure.js");
 const {alumniGraduationReview}=require("../functions/school-student-records.js");
 await alumniDepartureTransactionChecks({alumniDepartureAction,alumniGraduationReview,assert});
});

test("historical alumni evidence is documented, level-bound, reviewed and distinct from canonical graduation",()=>{
 const {historicalDetails,historicalKey,conflictsWithCanonical,reviewState,personAllowed}=require("../functions/school-historical-alumni.js");
 const d={level:"senior_high",schoolYear:"2018-2019",outcome:"graduation",programName:"ICT",sourceType:"Graduation register",sourceReference:"Book 3 p. 15",recordedName:"Example Student"};
 assert.equal(historicalDetails(d,2026).schoolYear,"2018-2019");
 for(const change of [{schoolYear:"2018-2020"},{schoolYear:"2027-2028"},{level:"unknown"},{sourceReference:""},{outcome:"unknown"},{recordedName:""}])assert.throws(()=>historicalDetails({...d,...change},2026));
 assert.notEqual(historicalKey("a","senior_high"),historicalKey("b","senior_high"));
 assert.notEqual(historicalKey("a","senior_high"),historicalKey("a","junior_high"));
 assert.equal(conflictsWithCanonical([{graduated:true,gradeLevel:"12"}],"senior_high"),true);
 assert.equal(conflictsWithCanonical([{graduated:true,gradeLevel:"10"}],"senior_high"),false);
 assert.equal(conflictsWithCanonical([{graduated:true,gradeLevel:null}],"senior_high"),true);
 assert.equal(conflictsWithCanonical([{status:"active",gradeLevel:"12"}],"senior_high"),false);
 assert.equal(reviewState("recorded","verified",true),"verified");assert.throws(()=>reviewState("recorded","verified",false));assert.throws(()=>reviewState("archived","verified",true));
 const p={schoolId:"s",kind:"student",status:"archived"};assert.equal(personAllowed(p,"s",null),true);assert.equal(personAllowed(p,"other",null),false);assert.equal(personAllowed({...p,testAccount:true},"s",null),false);assert.equal(personAllowed(p,"s",{kind:"student"}),false);
});


async function historicalAlumniTransactionChecks({historicalAlumniAction,historicalKey,assert}){
 const schoolId="school",personId="p",root="schools/"+schoolId+"/",collection=root+"student_historical_alumni",key=historicalKey(personId,"senior_high"),path=collection+"/"+key;
 const details={level:"senior_high",schoolYear:"2018-2019",outcome:"graduation",programName:"ICT",sectionName:"A",sourceType:"Graduation register",sourceReference:"Book 3 p. 15",recordedName:"Example Student"};
 function fixture(){
   const rows=new Map(Object.entries({[root+"people/p"]:{schoolId,kind:"student",status:"archived",displayName:"Example Student",authUid:"u"},[root+"student_registrations/old"]:{schoolId,personId,status:"ended",gradeLevel:"10",graduated:true},"schools/other/people/p":{schoolId:"other",kind:"student",status:"active"}}));
   let writes=0,serial=0,allowed=true;
   function ref(path){return {path,id:path.split("/").at(-1),get:async()=>snap(ref(path)),collection:name=>query(path+"/"+name)};}
   const snap=r=>({id:r.id,ref:r,exists:rows.has(r.path),data:()=>rows.get(r.path)});
   function query(path,filters=[],limit=Infinity,cursor=null){
     const get=async()=>{const docs=[...rows.keys()].filter(k=>k.startsWith(path+"/")&&k.split("/").length===path.split("/").length+1&&filters.every(([field,value])=>rows.get(k)[field]===value)).sort().filter(k=>!cursor||k.split("/").at(-1)>cursor).slice(0,limit).map(k=>snap(ref(k)));return {docs,size:docs.length};};
     return {get,where:(field,op,value)=>query(path,[...filters,[field,value]],limit,cursor),orderBy:()=>query(path,filters,limit,cursor),limit:n=>query(path,filters,n,cursor),startAfter:k=>query(path,filters,limit,k),doc:k=>ref(path+"/"+(k||"audit"+(++serial)))};
   }
   const db={doc:ref,collection:query,runTransaction:async fn=>{
     const staged=[];let wrote=false;const tx={get:async r=>{if(wrote)throw Error("read after write");return r.get()},create(r,v){wrote=true;if(rows.has(r.path))throw Error("duplicate");staged.push([r.path,v]);},update(r,v){wrote=true;if(!rows.has(r.path))throw Error("missing");staged.push([r.path,{...rows.get(r.path),...v}]);}};
     const result=await fn(tx);for(const [k,v] of staged){rows.set(k,v);writes++;}return result;
   }};
   const call=(input,extra={})=>historicalAlumniAction({db,ctx:{schoolId,uid:"registrar",roles:["registrar"],...extra},input,requireMembership:async()=>{if(!allowed)throw Error("membership revoked")}});
   const save=(revision=0,extra={})=>call({action:"save_historical_alumni",personId,expectedRevision:revision,details,reason:"Reviewed school source",...extra});
   const review=(revision,state,confirmed=true)=>call({action:"review_historical_alumni",personId,recordId:key,expectedRevision:revision,state,confirmSourceReviewed:confirmed,reason:"Reviewed authentic source"});
   const list=(extra={})=>call({action:"list_historical_alumni",...extra});
   return {rows,call,save,review,list,writes:()=>writes,revoke:()=>{allowed=false}};
 }
 const x=fixture(),saved=await x.save();assert.equal(saved.state,"recorded");assert.equal(x.writes(),3);assert.equal((await x.list()).items.length,0);
 assert.equal((await x.call({action:"list_historical_alumni_for_person",personId})).items.length,1);
 await assert.rejects(x.save(),e=>e.code==="failed-precondition");assert.equal(x.writes(),3);
 await assert.rejects(x.review(1,"verified",false),e=>e.code==="invalid-argument");assert.equal(x.writes(),3);
 assert.equal((await x.review(1,"verified")).state,"verified");
 assert.equal((await x.list({schoolYear:"2018-2019",level:"senior_high"})).items.length,1);
 assert.equal((await x.list({schoolYear:"2019-2020"})).items.length,0);
 assert.equal((await x.save(2,{details:{...details,sourceReference:"Book 3 p. 16"}})).state,"recorded");
 assert.equal((await x.list()).items.length,0);assert.equal(x.rows.get(path+"/revisions/2").state,"verified");
 await x.review(3,"verified");await x.review(4,"archived");assert.equal((await x.list()).items.length,0);
 await assert.rejects(x.save(5),e=>e.code==="failed-precondition");
 await x.review(5,"recorded");assert.equal(x.rows.get(path).revision,6);
 assert.equal(x.rows.get(root+"people/p").authUid,"u");assert.equal(x.rows.get(root+"student_registrations/old").gradeLevel,"10");
 assert.equal([...x.rows.keys()].filter(k=>k.startsWith(root+"student_registrations/")).length,1);
 assert.equal([...x.rows.keys()].filter(k=>k.startsWith(root+"memberships/")).length,0);
 const overlap=fixture();await overlap.save();await overlap.review(1,"verified");overlap.rows.set(root+"student_registrations/new",{schoolId,personId,gradeLevel:"12",status:"ended",graduated:true});
 assert.equal((await overlap.list()).items.length,0);
 assert.equal((await overlap.call({action:"list_historical_alumni_for_person",personId})).items[0].canonicalConflict,true);
 for(const [p,value] of [[root+"people/p",{schoolId:"other",kind:"student",status:"active"}],["platform_test_accounts/u",{kind:"student",status:"retired"}],[root+"student_registrations/new",{schoolId,personId,status:"ended",graduated:true,gradeLevel:"12"}]]){
   const a=fixture();a.rows.set(p,value);await assert.rejects(a.save(),e=>e.code==="failed-precondition");assert.equal(a.writes(),0);
 }
 const unauthorized=fixture();await assert.rejects(unauthorized.call({action:"list_historical_alumni"},{platformOverride:true}),e=>e.code==="permission-denied");unauthorized.revoke();await assert.rejects(unauthorized.save());assert.equal(unauthorized.writes(),0);
}

test("historical alumni transaction preserves documentary revision history and never writes enrollment or access",async()=>{
 const {historicalAlumniAction,historicalKey}=require("../functions/school-historical-alumni.js");
 await historicalAlumniTransactionChecks({historicalAlumniAction,historicalKey,assert});
});


test("Registrar queue and alumni refresh clear stale records, retain errors and finish current loads",()=>{
  const queue=recordsUi.slice(recordsUi.indexOf("async function loadRequestQueue("),recordsUi.indexOf("function renderAlumniControls("));
  const alumni=recordsUi.slice(recordsUi.indexOf("async function loadAlumni("),recordsUi.indexOf('get("sr-mode-alumni").addEventListener'));
  assert.match(queue,/queueBusy=true;queueError="";if\(!more\)\{queueRows=\[\];queueCursor=null;queueSkipped=0;\}renderRequestQueue/);
  assert.match(queue,/finally\{if\(run===queueRun\)\{queueBusy=false;renderRequestQueue\(\);\}\}/);
  assert.match(alumni,/if\(run!==alumniRun\)return;/);
  assert.match(alumni,/if\(result.schoolId!==picker.scope.current\?\.schoolId\)throw new Error/);
  assert.match(alumni,/finally\{if\(run===alumniRun\)\{alumniBusy=false;renderAlumni\(\);\}\}/);
  assert.match(recordsUi,/queueBusy\?"Loading requests…":queueError\|\|rows.length/);
  assert.match(recordsUi,/alumniBusy\?"Loading…":alumniError\|\|alumniRows.length/);
  assert.match(recordsUi,/control.disabled=saving\|\|queueBusy\|\|Boolean\(queueError\)/);
  assert.match(recordsUi,/control.disabled=saving\|\|alumniBusy\|\|Boolean\(alumniError\)/);
  assert.match(recordsUi,/queueError=""\;recordsMode="students"/);
  assert.match(recordsUi,/alumniError=""\;requestedAlumni=false/);
});


test("registration clearance evidence is independently revisioned and stale after placement change",()=>{
 const {registrationBasis,clearanceInput,clearanceView}=require("../functions/school-registration-clearance.js");
 const row={schoolId:"s",personId:"p",yearId:"y",termId:"t",programId:"pr",sectionId:"sec",status:"active",revision:1};
 const basis=registrationBasis(row),input={office:"finance",state:"documented_clear",reference:"FIN-123",expectedBasis:basis,expectedRevision:0,confirmOfficeEvidence:true};
 assert.equal(clearanceInput(input).reference,"FIN-123");
 for(const change of [{office:"clinic"},{state:"cleared"},{reference:""},{reference:"student balance 1500"},{confirmOfficeEvidence:false},{expectedRevision:-1},{expectedBasis:"wrong"}])assert.throws(()=>clearanceInput({...input,...change}));
 assert.equal(clearanceInput({...input,state:"pending",reference:"",confirmOfficeEvidence:false}).state,"pending");
 assert.throws(()=>clearanceInput({...input,state:"pending"}));
 const evidence={state:"documented_clear",reference:"FIN-123",revision:1,registrationBasis:basis};
 assert.equal(clearanceView(evidence,basis,"finance").state,"documented_clear");
 for(const change of [{status:"ended"},{revision:2},{sectionId:"other"},{personId:"other"},{schoolId:"other"}]){
  const result=clearanceView(evidence,registrationBasis({...row,...change}),"finance");
  assert.equal(result.state,"pending");assert.equal(result.stale,true);assert.equal(result.revision,1);
 }
 assert.equal(clearanceView(null,basis,"library").revision,0);
 assert.match(service,/REGISTRATION_CLEARANCE_ACTIONS.has\(input.action\).*registrationClearanceAction/);
 assert.match(recordsHtml,/id="sr-clearance-dialog"/);
 assert.match(recordsUi,/expectedBasis:state.data.basis/);
});


test("registration clearance transaction isolates school, preserves history and changes no official records",async()=>{
 const {registrationClearanceAction}=require("../functions/school-registration-clearance.js");
 const root="schools/s/",personPath=root+"people/p",regPath=root+"student_registrations/r",adminPath=root+"memberships/admin";
 const store=new Map([
  ["platform_schools/s",{state:"active",compatibilityMode:"v4_only"}],
  [adminPath,{schoolId:"s",status:"active",roles:["registrar"]}],
  [personPath,{schoolId:"s",kind:"student",status:"active"}],
  [regPath,{schoolId:"s",personId:"p",yearId:"y",termId:"t",programId:"pr",sectionId:"sec",status:"active",revision:1}]
 ]);
 let seq=0;
 const ref=path=>({path,collection:name=>({doc:id=>ref(path+"/"+name+"/"+id)})});
 const db={doc:ref,collection:path=>({doc:()=>ref(path+"/audit"+(++seq))}),async runTransaction(fn){
  const writes=[];
  const tx={get:async ({path})=>({exists:store.has(path),data:()=>store.get(path)}),
   create:(ref,data)=>writes.push({ref,data,create:true}),update:(ref,data)=>writes.push({ref,data,create:false})};
  const result=await fn(tx);
  for(const w of writes){if(w.create&&store.has(w.ref.path))throw Error("duplicate write");if(!w.create&&!store.has(w.ref.path))throw Error("missing write");}
  for(const w of writes)store.set(w.ref.path,w.data);
  return result;
 }};
 const ctx={schoolId:"s",uid:"admin",roles:["registrar"],platformOverride:false};
 const requireMembership=async read=>{const member=await read(ref(adminPath));if(member.data()?.status!=="active")throw Error("membership revoked");};
 const invoke=(input,context=ctx)=>registrationClearanceAction({db,ctx:context,requireMembership,input:{personId:"p",registrationId:"r",...input}});
 const get=()=>invoke({action:"get_registration_clearance"});
 const first=await get();assert.equal(first.items.length,4);assert.equal(store.size,4);
 const save=(office,revision,basis=first.basis,extra={})=>invoke({action:"record_registration_clearance",office,state:"documented_clear",reference:"OFFICE-123",confirmOfficeEvidence:true,expectedRevision:revision,expectedBasis:basis,...extra});
 const saved=await save("finance",0);assert.equal(saved.items.find(x=>x.office==="finance").revision,1);
 assert.equal(saved.items.find(x=>x.office==="library").state,"pending");
 const afterFirst=store.size;
 await assert.rejects(save("finance",0),/changed/);assert.equal(store.size,afterFirst);
 await save("library",0);
 await assert.rejects(invoke({action:"get_registration_clearance"},{...ctx,platformOverride:true}),/Actual school/);
 await assert.rejects(invoke({action:"get_registration_clearance",personId:"other"}),/not found/);
 store.set(regPath,{...store.get(regPath),schoolId:"other"});
 await assert.rejects(get(),/not found/);
 store.set(regPath,{...store.get(regPath),schoolId:"s",revision:2});
 const stale=await get();assert.equal(stale.items.find(x=>x.office==="finance").stale,true);
 await assert.rejects(save("finance",1),/changed/);
 await save("finance",1,stale.basis);
 const revisions=[...store.keys()].filter(path=>path.includes("/registration_clearance_evidence/")&&path.includes("/revisions/"));
 assert.equal(revisions.length,3);
 const financeHistory=revisions.map(path=>store.get(path)).filter(row=>row.office==="finance").sort((a,b)=>a.revision-b.revision);
 assert.equal(financeHistory[0].registrationBasis,first.basis);assert.equal(financeHistory[1].registrationBasis,stale.basis);
 assert.equal(store.get(regPath).revision,2);assert.equal(store.get(personPath).kind,"student");
 store.set(adminPath,{...store.get(adminPath),status:"suspended"});
 const size=store.size;await assert.rejects(get(),/membership revoked/);assert.equal(store.size,size);
 assert.ok([...store.keys()].filter(key=>![personPath,regPath,adminPath,"platform_schools/s"].includes(key)).every(key=>key.startsWith(root+"registration_clearance_evidence/")||key.startsWith(root+"student_records_audit/")));
 store.set(adminPath,{...store.get(adminPath),status:"active"});
 const admin={...ctx,roles:["school_admin"]};
 const policyInput={action:"save_registration_clearance_policy",requiredOffices:["finance"],expectedPolicyRevision:0,confirmSchoolPolicy:true};
 await assert.rejects(invoke(policyInput),/School Administrator/);
 await assert.rejects(invoke(policyInput,admin),/School Administrator/);
 store.set(adminPath,{...store.get(adminPath),roles:["school_admin","registrar"]});
 const enabled=await invoke(policyInput,admin);assert.equal(enabled.policy.revision,1);assert.equal(enabled.review.state,"ready");
 const confirm={action:"confirm_registration_clearance_review",expectedReviewToken:enabled.review.token,expectedReviewRevision:0,confirmReview:true};
 const confirmed=await invoke(confirm);assert.equal(confirmed.review.state,"confirmed");assert.equal(confirmed.review.revision,1);
 await assert.rejects(invoke(confirm),/reviewed/);
 const changed=await invoke({...policyInput,requiredOffices:["finance","library"],expectedPolicyRevision:1},admin);
 assert.equal(changed.review.state,"outdated");assert.equal(changed.review.ready,false);
 await assert.rejects(invoke({...confirm,expectedReviewRevision:1,expectedReviewToken:changed.review.token}),/reviewed/);
 await assert.rejects(invoke(policyInput,admin),/current policy/);
 assert.equal(store.get(regPath).revision,2);
 const refreshed=await save("library",1,stale.basis);
 assert.equal(refreshed.review.ready,true);assert.equal(refreshed.review.state,"outdated");
 const reconfirmed=await invoke({...confirm,expectedReviewRevision:1,expectedReviewToken:refreshed.review.token});
 assert.equal(reconfirmed.review.revision,2);
 assert.equal([...store.keys()].filter(key=>key.startsWith(root+"registration_clearance_reviews/")&&key.includes("/revisions/")).length,2);
 const hold=await save("finance",2,stale.basis,{state:"documented_hold"});
 assert.equal(hold.review.state,"outdated");assert.equal(hold.review.ready,false);
});


test("student clearance projection excludes internal references, token and optional offices",()=>{
 const {studentProjection}=require("../functions/school-registration-clearance.js");
 const args={schoolId:"s",registrationId:"r",policy:{requiredOffices:["finance"]},review:{state:"pending",token:"secret"},items:[{office:"finance",state:"documented_hold",reference:"private",revision:3},{office:"library",state:"documented_clear"}],request:"none"};
 assert.deepEqual(studentProjection(args),{schoolId:"s",registrationId:"r",enabled:true,reviewState:"pending",items:[{office:"finance",state:"documented_hold"}],requestState:"none",canRequest:true});
 assert.equal(studentProjection({...args,request:"pending"}).canRequest,false);
 assert.equal(studentProjection({...args,review:{state:"confirmed"}}).canRequest,false);
});


test("clearance confirmation needs exactly one current documented result for every required office",()=>{
 const {reviewProjection}=require("../functions/school-registration-clearance.js");
 const scope={schoolId:"s",personId:"p",registrationId:"r",basis:"basis",policy:{revision:1,requiredOffices:["finance","library"]},decision:null};
 const finance={office:"finance",state:"documented_clear",revision:1,stale:false};
 const library={...finance,office:"library"};
 assert.equal(reviewProjection({...scope,items:[finance,library]}).ready,true);
 for(const items of [[finance],[finance,finance,library],[finance,{...library,revision:0}],[finance,{...library,stale:true}],[finance,{...library,state:"documented_hold"}]])assert.equal(reviewProjection({...scope,items}).ready,false);
});


test("Registrar clearance triage projects required office status only, fails closed on ownership or stale evidence",()=>{
 const {clearanceQueueOfficeStates}=require("../functions/school-registration-clearance.js");
 const scope={schoolId:"s",personId:"p",registrationId:"r",basis:"current",policy:{requiredOffices:["finance","library"]}};
 const finance={schoolId:"s",personId:"p",registrationId:"r",office:"finance",state:"documented_clear",revision:1,registrationBasis:"current",reference:"PRIVATE-REFERENCE"};
 assert.deepEqual(clearanceQueueOfficeStates({...scope,rows:[finance]}),[{office:"finance",state:"documented_clear"},{office:"library",state:"pending"}]);
 for(const [change,state] of [[{personId:"other"},"review_required"],[{registrationBasis:"old"},"outdated"],[{revision:0},"review_required"]])assert.equal(clearanceQueueOfficeStates({...scope,rows:[{...finance,...change}]})[0].state,state);
 assert.equal(clearanceQueueOfficeStates({...scope,rows:[finance,finance]})[0].state,"review_required");
 assert.match(recordsUi,/openRegistrationClearance\(item\.personId,item,\{displayName:item\.displayName,office\}\)/);
 assert.match(recordsHtml,/id="sr-clearance-queue-office"/);
});


test("reconciled departure candidate retains mainline identity and demo admission safeguards",()=>{
 const directory=readFileSync(new URL("../functions/people-directory.js",import.meta.url),"utf8");
 assert.match(directory,/assertDemoAdmissionBlocked\(school.data\(\)\)/);
 assert.match(directory,/assertBatchStaffInvitationHistory/);
 assert.match(directory,/changeStaffAppointment/);
 assert.match(directory,/expectedTransferUid!==uid/);
 assert.match(directory,/existing school identity requires administrator review/);
});
