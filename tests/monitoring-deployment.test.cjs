/** Packaged maintenance handler deployment contracts; no production SDK operations. */
const test = require("node:test");
const assert = require("node:assert/strict");
process.env.GCLOUD_PROJECT = "demo-adminerva-contract";
process.env.FIRESTORE_EMULATOR_HOST = "127.0.0.1:8181";
process.env.FIREBASE_AUTH_EMULATOR_HOST = "127.0.0.1:9199";
const handlers = require("../functions/index.js");

test("existing notifications retain their deployed region instead of creating duplicate regional triggers",()=>{
  for(const handler of Object.values(handlers))assert.deepEqual(handler.__endpoint.region,["asia-southeast1"]);
});

test("scored practice handlers are bounded authenticated callables and roster updates are colocated",()=>{
  for(const name of ["practiceSession","practiceStart","practicePredict","practiceComplete"]){
    assert.equal(typeof handlers[name].run,"function");
    assert.deepEqual(handlers[name].__endpoint.region,["asia-southeast1"]);
    assert.equal(handlers[name].__endpoint.maxInstances,3);
    assert.equal(handlers[name].__endpoint.timeoutSeconds,30);
    assert.ok(handlers[name].__endpoint.callableTrigger);
  }
  assert.equal(handlers.teachingRosterChanged.__endpoint.eventTrigger.eventFilterPathPatterns.document,"students/{studentId}");
});

test("monitoring handlers stay colocated, bounded and independently scoped", () => {
  for (const name of ["monitoringMaintenance", "activityConsentChanged"]) {
    const handler = handlers[name];
    assert.equal(typeof handler.run, "function");
    assert.deepEqual(handler.__endpoint.region, ["asia-southeast1"]);
    assert.equal(handler.__endpoint.maxInstances, 1);
    assert.equal(handler.__endpoint.concurrency, 1);
  }
  assert.equal(handlers.monitoringMaintenance.__endpoint.scheduleTrigger.schedule, "every 60 minutes");
  assert.equal(handlers.monitoringMaintenance.__endpoint.timeoutSeconds, 240);
  assert.equal(handlers.activityConsentChanged.__endpoint.timeoutSeconds, 120);
  assert.equal(handlers.activityConsentChanged.__endpoint.eventTrigger.eventFilterPathPatterns.document, "activity_preferences/{ownerUid}");
});

test("Agency capability worker is a bounded callable, not a scheduled trigger",()=>{
 const handler=handlers.platformAgencyWorker;
 assert.equal(typeof handler.run,"function");assert.ok(handler.__endpoint.callableTrigger);assert.deepEqual(handler.__endpoint.region,["asia-southeast1"]);assert.equal(handler.__endpoint.maxInstances,1);assert.equal(handler.__endpoint.timeoutSeconds,20);
 assert.equal(handler.__endpoint.scheduleTrigger,undefined);
});

test("Class TV binds only its own secrets and the display export is private", () => {
  const management = handlers.schoolClassTv.__endpoint;
  const display = handlers.schoolClassTvDisplay.__endpoint;
  const secretKeys = config => config.secretEnvironmentVariables.map(entry => entry.key).sort();
  assert.ok(management.callableTrigger);
  assert.deepEqual(secretKeys(management), ["ADMINERVA_CLASS_TV_PIN_PEPPER"]);
  assert.deepEqual(secretKeys(display), ["ADMINERVA_CLASS_TV_PIN_PEPPER", "ADMINERVA_CLASS_TV_PROXY_TOKEN"]);
  assert.equal(display.callableTrigger, undefined);
  assert.deepEqual(display.httpsTrigger.invoker, ["private"]);
  assert.equal(display.maxInstances, 2);
  assert.equal(display.timeoutSeconds, 15);
});

test("Class TV publishes the two active-notice indexes before deploying its functions", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const root = path.resolve(__dirname,"..");
  const config = JSON.parse(fs.readFileSync(path.join(root,"firestore.indexes.json"),"utf8"));
  const indexes = config.indexes.filter(index => index.collectionGroup === "class_tv_publications");
  assert.deepEqual(indexes.map(index => index.fields.map(field => field.fieldPath)), [
    ["scopeId","status","audience","visibleUntil"],
    ["scopeId","authorUid","status","audience","visibleUntil"]
  ]);
  assert.ok(indexes.every(index => index.queryScope === "COLLECTION" &&
    index.fields.every(field => field.order === "ASCENDING")));
  const workflow = fs.readFileSync(path.join(root,".github/workflows/firebase-deploy.yml"),"utf8");
  assert.match(workflow, /Deploy indexes for the restricted Class TV release\n[^\n]+class_tv_indexes[^\n]+\n[^\n]+--only firestore:indexes[^\n]*\n\s*- name: Deploy verified Class TV handlers only/);
});
