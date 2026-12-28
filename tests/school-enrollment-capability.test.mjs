import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {readFileSync} from "node:fs";

const require=createRequire(import.meta.url);
const {schoolEnrollmentMode}=require("../functions/tenant-access.js");

test("canonical enrollment is enabled by verified school capability, not by school ID",()=>{
  assert.equal(schoolEnrollmentMode({compatibilityMode:"v4_only",provisioningMode:"standard"}),"canonical");
  assert.equal(schoolEnrollmentMode({compatibilityMode:"v4_only"}),"canonical");
  assert.equal(schoolEnrollmentMode({compatibilityMode:"legacy_allowed",provisioningMode:"standard"}),"compatibility");
  assert.equal(schoolEnrollmentMode({compatibilityMode:"v4_only",provisioningMode:"legacy"}),"compatibility");
});

test("first roster activation requires an eligible same-school official registration",()=>{
 const {hasEligibleRegistration}=require("../functions/school-roster-activation.js");
 const row={schoolId:"s",personId:"p",status:"active",accountResponsibility:"student",studentEmailRequired:true};
 assert.equal(hasEligibleRegistration([row],"s","p"),true);
 for(const change of [{status:"ended"},{schoolId:"other"},{personId:"other"},{accountResponsibility:"guardian"},{studentEmailRequired:false}])
  assert.equal(hasEligibleRegistration([{...row,...change}],"s","p"),false);
 assert.equal(hasEligibleRegistration([],"s","p"),false);
 const source=readFileSync(new URL("../functions/school-roster-activation.js",import.meta.url),"utf8");
 assert.match(source,/tx.get\(registrationQuery\),tx.get\(matchQuery\),tx.get\(uidQuery\)/);
 assert.ok(source.indexOf("alreadyActive=true;return;")<source.indexOf("!hasEligibleRegistration(registrationDocs"));
 assert.match(source,/prior&&prior.status!=="active"/);
});
test("password login and setup reuse existing verified account and school access",()=>{
 const read=path=>readFileSync(new URL("../"+path,import.meta.url),"utf8");
 const login=read("js/core/login.js"),settings=read("js/student/school-student-settings.mjs");
 assert.match(login,/signInWithEmailAndPassword\(auth,passwordLogin.email,passwordLogin.password\)/);
 assert.match(login,/passwordLogin.remember\?browserLocalPersistence:browserSessionPersistence/);
 assert.match(login,/resolveAccountAccess\(result.user\)/);
 assert.match(login,/if\(!result.user.emailVerified\)/);
 assert.match(settings,/await reauthenticateWithPopup\(user,provider\)/);
 assert.match(settings,/fresh.personId!==personId/);
 assert.match(settings,/linkWithCredential\(user,EmailAuthProvider.credential\(email,password\)\)/);
 assert.doesNotMatch(login+settings,/createUserWithEmailAndPassword\(|unlink\(/);
 assert.match(login,/if\(passwordLogin\?\.create&&!invitationEntry\?\.invitationId\)throw/);
 assert.match(login,/passwordLogin.create\?await createInvitedPasswordAccount/);
 assert.doesNotMatch(settings,/createInvitedPasswordAccount/);
});

test("student readiness verifies current school membership and official activation separately",()=>{
 const {studentAccountReadiness}=require("../functions/student-account-readiness.js");
 const person={schoolId:"s",kind:"student",status:"active",activationEmailHash:"hash"};
 const row={schoolId:"s",personId:"p",status:"active",accountResponsibility:"student",studentEmailRequired:true};
 const scope={schoolId:"s",personId:"p",person,registrations:[row],canonical:true,rosterActivationEnabled:true};
 assert.equal(studentAccountReadiness(scope),"verified_email_activation_pending");
 assert.equal(studentAccountReadiness({...scope,rosterActivationEnabled:false}),"activation_not_enabled");
 assert.equal(studentAccountReadiness({...scope,registrations:[]}),"registration_required");
 assert.equal(studentAccountReadiness({...scope,registrations:null}),"unavailable");
 assert.equal(studentAccountReadiness({...scope,canonical:false}),"compatibility_identity_review");
 assert.equal(studentAccountReadiness({...scope,registrations:[{...row,accountResponsibility:"guardian",studentEmailRequired:false}]}),"guardian_managed");
 const linked={...scope,person:{...person,authUid:"u"}},member={schoolId:"s",personId:"p",status:"active",roles:["student"]};
 assert.equal(studentAccountReadiness(linked),"identity_review");
 assert.equal(studentAccountReadiness({...linked,membership:member}),"school_access_active");
 assert.equal(studentAccountReadiness({...linked,membership:{...member,personId:"other"}}),"identity_review");
 assert.equal(studentAccountReadiness({...linked,membership:{...member,status:"suspended"}}),"school_access_inactive");
});
test("registration list isolates capped legacy review and directory placement binds reviewed person",()=>{
 const enrollment=readFileSync(new URL("../functions/school-enrollment.js",import.meta.url),"utf8"),ui=readFileSync(new URL("../js/school-admin/people-access.mjs",import.meta.url),"utf8");
 assert.match(enrollment,/orderBy\(FieldPath\.documentId\(\)\)\.limit\(pageSize\+1\)/);
 assert.match(enrollment,/if\(snap\.size>=51\)\{unavailable\.add\(personId\);return;\}/);
 assert.match(enrollment,/accountReadiness:unavailable\.has\(doc\.data\(\)\.personId\)\?"unavailable"/);
 assert.match(enrollment,/action==="list_legacy_candidates"/);
 assert.match(ui,/legacyPlacementReview.person\?\.personId!==data.personId/);
 assert.match(ui,/legacyPlacementReview=reviewed/);
});


const {canReviewApplication,isReviewedApplicationRevision,normalizeAdmissionRequirements,admissionRequirementsReady,normalizeRequirementTemplate,templateCovered,pendingRequirementsReady}=require("../functions/school-enrollment.js");
test("admissions transitions permit reviewed acceptance and correction, not terminal reversal",()=>{
  assert.equal(canReviewApplication("submitted","accepted"),true);
  assert.equal(canReviewApplication("needs_information","submitted"),true);
  assert.equal(canReviewApplication("needs_information","accepted"),true);
  assert.equal(canReviewApplication("accepted","needs_information"),true);
  for(const status of ["enrolled","rejected","withdrawn","constructor","unknown"])assert.equal(canReviewApplication(status,"accepted"),false);
});
test("only the current accepted revision can be enrolled",()=>{
  const reviewed={requirementsReviewed:true,noRequirements:false,requirements:[{label:"School record",status:"verified"}]};
  assert.equal(isReviewedApplicationRevision({status:"accepted",revision:4,...reviewed},4),true);
  assert.equal(isReviewedApplicationRevision({status:"accepted",revision:5,...reviewed},4),false);
  assert.equal(isReviewedApplicationRevision({status:"accepted",revision:4},4),false);
  for(const status of ["submitted","needs_information","enrolled","rejected"])assert.equal(isReviewedApplicationRevision({status,revision:4},4),false);
  assert.equal(isReviewedApplicationRevision({status:"accepted",revision:4},NaN),false);
});


test("admission requirements must be explicitly reviewed and verified",()=>{
  const pending={requirementsReviewed:true,noRequirements:false,requirements:[{label:"School record",status:"received"}]};
  assert.equal(admissionRequirementsReady(pending),false);
  assert.equal(admissionRequirementsReady({...pending,requirements:[{label:"School record",status:"verified"}]}),true);
  assert.equal(admissionRequirementsReady({requirementsReviewed:false,noRequirements:true,requirements:[]}),false);
  assert.equal(admissionRequirementsReady({requirementsReviewed:true,noRequirements:false,requirements:[]}),false);
  assert.equal(admissionRequirementsReady({requirementsReviewed:true,noRequirements:true,requirements:[]}),true);
  assert.throws(()=>normalizeAdmissionRequirements([],false));
  assert.throws(()=>normalizeAdmissionRequirements([{label:"A",status:"waived"}],false));
  assert.throws(()=>normalizeAdmissionRequirements([{label:"A",status:"verified"},{label:" a ",status:"missing"}],false));
  assert.deepEqual(normalizeAdmissionRequirements([{label:"  School record ",status:"missing"}],false),[{label:"School record",status:"missing"}]);
});


test("school templates cannot be bypassed with an empty or incomplete checklist",()=>{
  const template={revision:2,labels:["Birth certificate","Prior school record"]};
  const reviewed={requirementsReviewed:true,noRequirements:false,requirementsTemplateRevision:2,requirements:[{label:"Birth certificate",status:"verified"},{label:"Prior school record",status:"verified"}]};
  assert.equal(pendingRequirementsReady(reviewed,template),true);
  assert.equal(pendingRequirementsReady({...reviewed,requirementsTemplateRevision:1},template),false);
  assert.equal(pendingRequirementsReady({...reviewed,requirements:reviewed.requirements.slice(0,1)},template),false);
  assert.equal(pendingRequirementsReady({...reviewed,noRequirements:true,requirements:[]},template),false);
  assert.equal(templateCovered([{label:" birth certificate "}],["Birth certificate"]),true);
  assert.throws(()=>normalizeRequirementTemplate(["A"," a "]));
  assert.deepEqual(normalizeRequirementTemplate(["  School record "]),["School record"]);
});


test("admissions document custody validates file size, encoding, type and scoped paths",()=>{
  const {fileBytes,documentPath}=require("../functions/school-admission-documents.js");
  const pdf=Buffer.from("%PDF-1.7 sample");
  assert.deepEqual(fileBytes(pdf.toString("base64"),"application/pdf"),pdf);
  assert.throws(()=>fileBytes(pdf.toString("base64"),"image/png"));
  assert.throws(()=>fileBytes("abcd==","application/pdf"));
  assert.throws(()=>fileBytes(Buffer.alloc(2*1024*1024+1).toString("base64"),"application/pdf"));
  assert.throws(()=>documentPath("school","../other","doc"));
  assert.equal(documentPath("school-a","app-1","doc-1"),"registrar/school-a/applications/app-1/doc-1");
  assert.equal(admissionRequirementsReady({requirementsReviewed:true,noRequirements:true,requirements:[],admissionDocuments:[{state:"pending"}]}),false);
});


test("onsite and online intake share a deterministic school-scoped application key",()=>{
  const {admissionApplicationId,acceptedIdentityMatches}=require("../functions/school-enrollment.js");
  const details={schoolId:"school-a",yearId:"year-1",displayName:"Student A",birthDate:"2012-01-01",guardianEmail:"parent@example.test"};
  assert.equal(admissionApplicationId(details),admissionApplicationId({...details,displayName:"student a"}));
  assert.notEqual(admissionApplicationId(details),admissionApplicationId({...details,schoolId:"school-b"}));
  assert.equal(acceptedIdentityMatches({...details,personId:"student-1"}, {...details,personId:"student-1"}),true);
  assert.equal(acceptedIdentityMatches({...details,personId:"student-1"}, {...details,personId:"student-2"}),false);
  assert.equal(acceptedIdentityMatches(details,{...details,birthDate:"2013-01-01"}),false);
});


test("admissions search uses bounded school-local cursor pages and corrections preserve identity keys",()=>{
  const source=require("node:fs").readFileSync(new URL("../functions/school-enrollment.js",import.meta.url),"utf8");
  assert.match(source,/collection\(root\+"enrollment_applications"\)\.orderBy\(FieldPath\.documentId\(\)\)\.limit\(pageSize\+1\)/);
  assert.match(source,/if\(cursor\)scan=scan.startAfter\(cursor\)/);
  const correction=source.slice(source.indexOf('if(input.action==="correct_application")'),source.indexOf('if(input.action==="list_applications")'));
  assert.match(correction,/staffCorrected:true/);assert.match(correction,/requirementsReviewed:false/);
  assert.doesNotMatch(correction,/changes=\{[^}]*birthDate/);
});


test("official enrollment requires nonempty validated automatic offerings and rejects roster drift",()=>{
  const source=require("node:fs").readFileSync(new URL("../functions/school-enrollment.js",import.meta.url),"utf8");
  assert.match(source,/if\(!offerings.length\|\|offerings.length>60\)/);
  assert.match(source,/The automatic class roster changed/);
  assert.match(source,/An official registration already exists for this placement/);
});


test("registrar summary counts canonical school-scoped records without exporting student identities",()=>{
  const source=require("node:fs").readFileSync(new URL("../functions/school-enrollment.js",import.meta.url),"utf8");
  const block=source.slice(source.indexOf('if(input.action==="registrar_summary")'),source.indexOf('if(input.action==="catalog")'));
  assert.match(block,/where\("schoolId","==",ctx.schoolId\)\.where\("yearId","==",yearId\)/);
  assert.match(block,/query.count\(\).get\(\)/);assert.doesNotMatch(block,/studentEmail|guardianEmail|displayName/);
  assert.match(source,/System Admin preview is read-only/);
});


test("optional enrollment clearance requires current policy and accepted application revisions",()=>{
  const {normalizeClearanceTypes,enrollmentClearanceReady}=require("../functions/school-enrollment.js");
  assert.deepEqual(normalizeClearanceTypes(["returning","new"]),["new","returning"]);assert.throws(()=>normalizeClearanceTypes(["other"]));
  const app={status:"accepted",applicationType:"returning",revision:5,enrollmentClearance:{state:"cleared",policyRevision:2,applicationRevision:5,reference:"Finance office ref"}};
  assert.equal(enrollmentClearanceReady(app,{revision:2,requiredTypes:["returning"]}),true);
  assert.equal(enrollmentClearanceReady(app,{revision:3,requiredTypes:["returning"]}),false);
  assert.equal(enrollmentClearanceReady({...app,revision:6},{revision:2,requiredTypes:["returning"]}),false);
  assert.equal(enrollmentClearanceReady({...app,enrollmentClearance:{...app.enrollmentClearance,state:"held"}},{revision:2,requiredTypes:["returning"]}),false);
  assert.equal(enrollmentClearanceReady({}, {revision:0,requiredTypes:[]}),true);
});


test("active learner report deduplicates person IDs and excludes conflicts from section totals",()=>{
  const {summarizeActivePlacements}=require("../functions/school-enrollment.js");
  const scope={schoolId:"school",yearId:"year",termId:"term",programId:"program"},base={...scope,status:"active",gradeLevel:"7",sectionId:"section"};
  const sections=new Map([["section",{schoolId:"school",programId:"program",gradeLevel:"7",name:"Section A"}]]);
  const result=summarizeActivePlacements([{...base,personId:"a"},{...base,personId:"b"},{...base,personId:"b"},{...base,personId:"c",sectionId:"missing"},{...base,personId:""},{...base,schoolId:"other",personId:"x"}],sections,scope);
  assert.equal(result.uniqueLearners,3);assert.equal(result.duplicateLearners,1);assert.equal(result.unresolvedLearners,1);assert.equal(result.invalidRecords,2);assert.equal(result.assignedLearners,1);assert.equal(result.bySection[0].learnerCount,1);assert.equal(result.byGrade[0].learnerCount,1);
});


test("Registrar overview opens canonical queue scopes and exact transfer handoff validates both record and person",()=>{
  const source=require("node:fs").readFileSync(new URL("../functions/school-enrollment.js",import.meta.url),"utf8");
  assert.match(source,/if\(input.action==="registrar_overview"\)/);assert.match(source,/query.where\("status","==",status\).count\(\).get\(\)/);
  assert.match(source,/scan.where\("status","in",\["submitted","needs_information","accepted"\]\)/);
  assert.match(source,/doc.data\(\).personId!==personId\)deny\("not-found","The linked registration/);
});

test("roster activation is school-neutral for production-authorized standard schools and excludes demos",()=>{
 const {enabledRosterActivation}=require("../functions/school-roster-activation.js");
 const school={state:"active",productionAuthorized:true,compatibilityMode:"v4_only",provisioningMode:"standard"};
 assert.equal(enabledRosterActivation("new-school",school),true);
 for(const change of [{state:"draft"},{state:"pilot"},{state:"suspended"},{state:"archived"},{productionAuthorized:false},{productionAuthorized:undefined},{tenantPurpose:"demo"},{compatibilityMode:"legacy_allowed"},{provisioningMode:"legacy"}])
  assert.equal(enabledRosterActivation("new-school",{...school,...change}),false);
 assert.equal(enabledRosterActivation("manila-cathedral-school",{...school,state:"pilot",productionAuthorized:false}),true);
 assert.equal(enabledRosterActivation("manila-cathedral-school",{...school,tenantPurpose:"demo"}),false);
});

test("registered student entry retains exact school through sign-in and is not an invitation signup",async()=>{
 const {rosterEntryDestination,invitationEntryDestination,acceptedInvitationDestination}=await import("../js/core/session-destination-v4-pilot.mjs");
 const link="join-school.html?mode=roster&schoolId=new-school";
 assert.deepEqual(rosterEntryDestination(link),{schoolId:"new-school",destination:link});
 assert.deepEqual(rosterEntryDestination("join-school.html?schoolId=new-school&mode=roster"),{schoolId:"new-school",destination:link});
 assert.equal(invitationEntryDestination(link),null);
 for(const invalid of [link+"&schoolId=other-school",link+"&mode=demo-check",link+"&invitationId="+"a".repeat(48),link+"&email=learner@example.test",link+"#hash","https://other.test/"+link,"../"+link,"join-school.html?mode=roster&schoolId=bad/tenant"])assert.equal(rosterEntryDestination(invalid),null);
 assert.equal(acceptedInvitationDestination({schoolId:"new-school",role:"student",status:"active"},"new-school"),"student-home.html?schoolId=new-school");
 const read=path=>readFileSync(new URL("../"+path,import.meta.url),"utf8");
 assert.match(read("js/core/login.js"),/const publicSchoolEntry=invitationEntry\|\|rosterEntry/);
 assert.match(read("js/core/login.js"),/createButton.hidden=!invitationEntry\?\.invitationId/);
});
