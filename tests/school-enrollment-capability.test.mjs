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
 assert.match(enrollment,/limit\(3001\)/);
 assert.match(enrollment,/legacyState:"capped"/);
 assert.match(ui,/legacyPlacementReview.person\?\.personId!==data.personId/);
 assert.match(ui,/legacyPlacementReview=reviewed/);
});
