const test=require("node:test");
const assert=require("node:assert/strict");
const {summarizeCompanionPreflight:summarize}=require("../scripts/companion-readiness-preflight.cjs");
const flags={ADMINERVA_NATIVE_ANDROID_PASSWORD_ENABLED:"true",ADMINERVA_NATIVE_ANDROID_SCHOOL_PASSWORD_ENABLED:"true"};
const config={...flags,ADMINERVA_EXAM_COMPANION_CONNECTION_ENABLED:"true",ADMINERVA_NATIVE_EDGE_CONTROLS_VERIFIED:"true",ADMINERVA_EXAM_COMPANION_PILOT_SCHOOLS:"private-school-id",ADMINERVA_EXAM_COMPANION_ANDROID_PASSWORD_PILOT_UIDS:"private-account-id",ADMINERVA_EXAM_COMPANION_ANDROID_PASSWORD_ENABLED:"true",UNRELATED_SECRET:"private-secret-value"};
const fixture=(a=config,h=flags,ttlState="ACTIVE")=>({assessment:{state:"ACTIVE",serviceConfig:{environmentVariables:a,serviceAccountEmail:"private-service@example.com"}},handoff:{state:"ACTIVE",serviceConfig:{environmentVariables:h}},ttlState});
test("preflight reports only fixed readiness configuration facts; never claims monitoring or device acceptance",()=>{
 const result=summarize(fixture());
 assert.equal(result.configurationPrerequisitesPresent,true);
 assert.equal(result.legacyPairingEnabled,false);
 assert.equal(result.liveAccountOrDeviceVerified,false);
 assert.equal(result.monitoringAuthorized,false);
 assert.doesNotMatch(JSON.stringify(result),/private-|UNRELATED_SECRET/);
});
test("missing, malformed and inconsistent prerequisites fail closed in the summary",()=>{
 for(const key of ["ADMINERVA_EXAM_COMPANION_CONNECTION_ENABLED","ADMINERVA_NATIVE_EDGE_CONTROLS_VERIFIED","ADMINERVA_EXAM_COMPANION_ANDROID_PASSWORD_ENABLED",...Object.keys(flags)])
  assert.equal(summarize(fixture({...config,[key]:"TRUE"})).configurationPrerequisitesPresent,false,key);
 for(const key of ["ADMINERVA_EXAM_COMPANION_PILOT_SCHOOLS","ADMINERVA_EXAM_COMPANION_ANDROID_PASSWORD_PILOT_UIDS"])
  for(const value of ["","../invalid",Array.from({length:21},(_,i)=>"id-"+i).join(",")])
   assert.equal(summarize(fixture({...config,[key]:value})).configurationPrerequisitesPresent,false,key);
 assert.equal(summarize(fixture(config,{})).configurationPrerequisitesPresent,false);
 assert.equal(summarize(fixture(config,flags,"CREATING")).configurationPrerequisitesPresent,false);
 assert.equal(summarize({...fixture(),assessment:{state:"FAILED"}}).configurationPrerequisitesPresent,false);
 assert.equal(summarize().configurationPrerequisitesPresent,false);
});
