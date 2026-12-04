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
