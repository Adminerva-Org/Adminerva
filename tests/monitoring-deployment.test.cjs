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

test("Class TV workflow keeps manual rollback and changed-path releases scoped", {skip:process.platform === "win32"}, () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  const {spawnSync} = require("node:child_process");
  const workflow = fs.readFileSync(path.resolve(__dirname,"../.github/workflows/firebase-deploy.yml"),"utf8");
  const identity = workflow.indexOf("        id: deploy_scope\n");
  const start = workflow.indexOf("        run: |\n", identity) + "        run: |\n".length;
  const end = workflow.indexOf("\n      - uses:", start);
  assert.ok(identity >= 0 && end > start);
  const script = workflow.slice(start,end).split("\n").map(line => line.slice(10)).join("\n");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),"adminerva-class-tv-release-"));
  try {
    // Simulate only the checked change list. Never invoke the deploy steps.
    fs.writeFileSync(path.join(dir,"git"), '#!/bin/sh\ncase "$1" in cat-file) exit 0;; diff) printf "%s\\n" "$FIXTURE_CHANGED";; show) case "$2" in before:*) printf "%s\\n" "$FIXTURE_BEFORE_ENV";; after:*) printf "%s\\n" "$FIXTURE_AFTER_ENV";; *) exit 99;; esac;; *) exit 99;; esac\n', {mode:0o755});
    const output = path.join(dir,"outputs");
    const select = ({event,ref="refs/heads/main",manual="",native="",vault="",paths=[],beforeEnv="",afterEnv=""}) => {
      fs.writeFileSync(output,"");
      const r = spawnSync("bash",["-c",script],{encoding:"utf8",env:{...process.env,
        PATH:dir+path.delimiter+process.env.PATH, GITHUB_OUTPUT:output,GITHUB_EVENT_NAME:event,
        GITHUB_REF:ref,GITHUB_SHA:"after",BEFORE:"before",CLASS_TV_ONLY:manual,NATIVE_HANDOFF_ONLY:native,DEMO_VAULT_ONLY:vault,FIXTURE_CHANGED:paths.join("\n"),FIXTURE_BEFORE_ENV:beforeEnv,FIXTURE_AFTER_ENV:afterEnv}});
      return {status:r.status,stdout:r.stdout, output:fs.readFileSync(output,"utf8")};
    };
    const narrow = "scope=school_class_tv\nclass_tv_indexes=false\nclass_tv_profile=false\n";
    const broad = "scope=full\nclass_tv_indexes=false\nclass_tv_profile=false\n";
    const ops = "scope=platform_operations\nclass_tv_indexes=false\nclass_tv_profile=false\n";
    assert.equal(select({event:"push",paths:["functions/platform-cloud-metrics.js"]}).output,ops);
    assert.equal(select({event:"push",paths:["functions/platform-billing-metrics.js","functions/platform-operations.js"]}).output,ops);
    assert.equal(select({event:"push",paths:["functions/platform-directory-metrics.js","functions/index.js"]}).output,broad);
    assert.equal(select({event:"push",paths:["functions/platform-cloud-metrics.js","firestore.rules"]}).output,broad);
    assert.equal(select({event:"push",paths:[]}).output,"scope=configuration_only\nclass_tv_indexes=false\nclass_tv_profile=false\n");
    const receiptOnly = "scope=operations_receipt_integrity\nclass_tv_indexes=false\nclass_tv_profile=false\n";
    assert.equal(select({event:"push",paths:["functions/platform-governance-read.js","functions/platform-operations-deployments.js","functions/platform-operations-insights.js","functions/platform-operations-monitor.js"]}).output,receiptOnly);
    assert.equal(select({event:"push",paths:["functions/platform-operations-insights.js"]}).output,receiptOnly);
    assert.equal(select({event:"push",paths:["functions/platform-operations-insights.js","functions/platform-operations-monitor.js"]}).output,receiptOnly);
    assert.equal(select({event:"push",paths:["functions/platform-operations-monitor.js"]}).output,"scope=operations_deployment_evidence\nclass_tv_indexes=false\nclass_tv_profile=false\n");
    assert.equal(select({event:"push",paths:["functions/platform-operations-insights.js","functions/demo-credential-vault.js"]}).output,broad);
    assert.ok(workflow.includes("--only functions:platformOperations,functions:platformOperationsMonitoring,functions:platformDiagnosticRetention,functions:pilotResearchRetention,functions:monitoringMaintenance,functions:schoolFileRetentionCleanup,functions:scheduledAnnouncements --non-interactive"));
    const vaultOnly = "scope=demo_vault\nclass_tv_indexes=false\nclass_tv_profile=false\n";
    assert.deepEqual(select({event:"workflow_dispatch",vault:"true"}),{status:0,stdout:"",output:vaultOnly});
    for(const input of [{vault:"true",native:"true"},{vault:"true",manual:"true"},{vault:"true",ref:"refs/heads/feature"}]){
      const refused=select({event:"workflow_dispatch",...input});assert.equal(refused.status,1);assert.equal(refused.output,"");
    }
    assert.equal(select({event:"push",paths:["functions/demo-credential-vault.js"]}).output,vaultOnly);
    assert.equal(select({event:"push",vault:"true",paths:["functions/demo-credential-vault.js","functions/index.js"]}).output,broad);
    assert.equal(select({event:"push",paths:["functions/demo-credential-vault.js","firestore.rules"]}).output,broad);
    assert.match(workflow,/Deploy demo credential vault only\n[^\n]+scope == 'demo_vault'\n[^\n]+--only functions:platformDemoCredentials --non-interactive/);
    assert.match(workflow,/Verify vault runtime binding and anonymous denial/);
    assert.match(workflow,/if \[\[ "\$code" != 401 \]\]; then\n[^\n]+\n\s+exit 1\n\s+fi\n\s+jq -e/);
    assert.equal(select({event:"workflow_dispatch",manual:"true"}).output,narrow);
    const wrongBranch = select({event:"workflow_dispatch",manual:"true",ref:"refs/heads/feat/adminerva-tv"});
    assert.equal(wrongBranch.status,1);
    assert.match(wrongBranch.stdout,/must use the reviewed main branch/);
    assert.equal(wrongBranch.output,"");
    assert.equal(select({event:"workflow_dispatch",manual:"false"}).output,broad);
    const nativeOnly = "scope=native_handoff\nclass_tv_indexes=false\nclass_tv_profile=false\n";
    assert.deepEqual(select({event:"workflow_dispatch",native:"true"}),{status:0,stdout:"",output:nativeOnly});
    for(const input of [{event:"workflow_dispatch",native:"true",manual:"true"},{event:"workflow_dispatch",native:"true",ref:"refs/heads/feature"}]){
      const refused=select(input);assert.equal(refused.status,1);assert.equal(refused.output,"");
    }
    // Push ignores manual inputs; reviewed native-only paths select only their callable.
    assert.equal(select({event:"push",native:"true",paths:["functions/native-pilot-configuration.js"]}).output,nativeOnly);
    const nativePaths=["functions/native-client-handoff.js","functions/native-handoff-rate-limit.js","functions/native-pilot-configuration.js"];
    assert.equal(select({event:"push",paths:nativePaths}).output,nativeOnly);
    assert.equal(select({event:"push",paths:[...nativePaths,"functions/school-enrollment.js"]}).output,broad);
    const indexBefore="// Native sign-in stays fail-closed\nconst native = 1;\n// Teacher Open/Close writes\nconst other = 1;";
    const indexAfter=indexBefore.replace("native = 1","native = 2");
    const indexPaths=["functions/index.js",...nativePaths];
    assert.equal(select({event:"push",paths:indexPaths,beforeEnv:indexBefore,afterEnv:indexAfter}).output,nativeOnly);
    assert.equal(select({event:"push",paths:indexPaths,beforeEnv:indexBefore,afterEnv:indexAfter.replace("other = 1","other = 2")}).output,broad);
    assert.equal(select({event:"push",paths:indexPaths,beforeEnv:"",afterEnv:""}).output,broad);
    assert.match(workflow,/Deploy native sign-in callable only\n[^\n]+scope == 'native_handoff'\n[^\n]+--only functions:nativeClientHandoff --non-interactive/);
    assert.equal(select({event:"push",paths:["functions/school-class-tv-feed.js"]}).output,narrow);
    assert.equal(select({event:"push",paths:["functions/school-display-channels.js","functions/school-display-channel-types.js"]}).output,narrow);
    assert.equal(select({event:"push",paths:["functions/school-display-queue.js"]}).output,narrow);
    const profile = "scope=school_class_tv\nclass_tv_indexes=false\nclass_tv_profile=true\n";
    assert.equal(select({event:"push",paths:["functions/school-branding.js"]}).output,profile);
    assert.equal(select({event:"push",paths:["functions/school-branding.js","functions/school-profile.js","functions/index.js","functions/school-display-queue.js"]}).output,profile);
    assert.equal(select({event:"push",paths:["functions/school-display-queue.js","functions/school-profile.js","functions/school-attendance.js","firestore.indexes.json"]}).output,
      "scope=school_class_tv_attendance\nclass_tv_indexes=true\nclass_tv_profile=true\n");
    assert.equal(select({event:"push",paths:["functions/school-profile.js"]}).output,broad);
    assert.equal(select({event:"push",paths:["functions/school-branding.js","functions/school-enrollment.js"]}).output,broad);
    assert.equal(select({event:"push",paths:["functions/school-display-queue.js","firestore.rules"]}).output,broad);
    assert.match(workflow, /Deploy changed institution profile and branding consumer with TV\n[^\n]+class_tv_profile == 'true'\n[^\n]+--only functions:schoolProfile --non-interactive/);
    assert.equal(select({event:"push",paths:["functions/school-display-channels.js","functions/school-attendance.js"]}).output,"scope=school_class_tv_attendance\nclass_tv_indexes=false\nclass_tv_profile=false\n");
    assert.equal(select({event:"push",paths:["functions/school-display-channels.js","functions/school-attendance.js","functions/school-enrollment.js"]}).output,broad);
    const envPath = "functions/.env.reporeview-e7ca4";
    const enabled = "ADMINERVA_CLASS_TV_ENABLED=true\nADMINERVA_CLASS_TV_DISPLAY_ORIGIN=https://tv.example.invalid";
    const ownerPassword="ADMINERVA_NATIVE_ANDROID_PASSWORD_ENABLED=true\nADMINERVA_NATIVE_ANDROID_OWNER_PASSWORD_PILOT_ENABLED=true\nADMINERVA_NATIVE_ANDROID_SCHOOL_PASSWORD_ENABLED=true";
    assert.equal(select({event:"push",paths:[envPath,...nativePaths],beforeEnv:enabled,afterEnv:enabled+"\n"+ownerPassword}).output,nativeOnly);
    assert.equal(select({event:"push",paths:[envPath],beforeEnv:enabled,afterEnv:enabled+"\n"+ownerPassword}).output,nativeOnly);
    assert.equal(select({event:"push",paths:[envPath,...nativePaths],beforeEnv:enabled,afterEnv:enabled+"\n"+ownerPassword+"\nOTHER_SETTING=yes"}).output,broad);
    assert.equal(select({event:"push",paths:[envPath],beforeEnv:ownerPassword+"\n"+enabled,afterEnv:ownerPassword+"\n"+enabled+"\nADMINERVA_TV_LOBBY_ENABLED=true"}).output,narrow);
    assert.equal(select({event:"push",paths:[envPath],afterEnv:enabled}).output,narrow);
    for (const flag of ["ADMINERVA_TV_LOBBY_ENABLED","ADMINERVA_TV_DEPARTMENT_INFORMATION_ENABLED","ADMINERVA_TV_QUEUE_ENABLED"]) {
      assert.equal(select({event:"push",paths:[envPath],afterEnv:enabled+"\n"+flag+"=true"}).output,narrow);
      assert.equal(select({event:"push",paths:[envPath],beforeEnv:enabled+"\n"+flag+"=true",afterEnv:enabled}).output,narrow);
      assert.equal(select({event:"push",paths:[envPath],afterEnv:enabled+"\n"+flag+"=invalid"}).output,broad);
    }
    assert.equal(select({event:"push",paths:[envPath],afterEnv:enabled+"\nADMINERVA_TV_ALPHANUMERIC_CODES_ENABLED=true"}).output,narrow);
    assert.equal(select({event:"push",paths:[envPath],beforeEnv:enabled,afterEnv:"ADMINERVA_CLASS_TV_ENABLED=false"}).output,narrow);
    assert.equal(select({event:"push",paths:[envPath],afterEnv:enabled+"\nOTHER_SETTING=yes"}).output,broad);
    assert.equal(select({event:"push",paths:[envPath],beforeEnv:"OTHER_SETTING=yes",afterEnv:enabled}).output,broad);

    assert.equal(select({event:"push",paths:["firestore.indexes.json","functions/index.js","functions/school-class-tv-feed.js"]}).output,
      "scope=school_class_tv\nclass_tv_indexes=true\nclass_tv_profile=false\n");
    assert.equal(select({event:"push",paths:["functions/school-class-tv-feed.js","functions/school-enrollment.js"]}).output,broad);
    assert.equal(select({event:"push",paths:["firestore.rules","functions/school-class-tv-feed.js"]}).output,broad);
    const objective = "scope=multiple_choice_lifecycle\nclass_tv_indexes=false\nclass_tv_profile=false\n";
    const choicePaths=["functions/multiple-choice-assessment.js","functions/school-assessments.js","functions/school-gradebook.js","functions/teacher-blueprints.js"];
    assert.equal(select({event:"push",paths:choicePaths}).output,objective);
    assert.equal(select({event:"push",paths:[choicePaths[0]]}).output,objective);
    assert.equal(select({event:"push",paths:[...choicePaths,"functions/school-assessment-submissions.js"]}).output,objective);
    assert.equal(select({event:"push",paths:[...choicePaths,"functions/school-enrollment.js"]}).output,broad);
    const communicationsPaths = ["firestore.indexes.json","firestore.rules","functions/index.js","functions/people-directory.js","functions/platform-operations-insights.js","functions/scheduled-announcements.js","functions/school-announcements.js","functions/staff-appointments.js"];
    assert.equal(select({event:"push",paths:communicationsPaths}).output,"scope=school_announcements\nclass_tv_indexes=false\nclass_tv_profile=false\n");
    assert.equal(select({event:"push",paths:[...communicationsPaths,"functions/school-display-queue.js"]}).output,broad);
    const classroomCommunications=["functions/school-announcements.js","functions/school-class-tv-feed.js","functions/school-class-tv-lobby.js","functions/tests/school-class-tv.test.js"];
    assert.equal(select({event:"push",paths:classroomCommunications}).output,"scope=school_class_tv_communications\nclass_tv_indexes=false\nclass_tv_profile=false\n");
    assert.equal(select({event:"push",paths:[...classroomCommunications,"functions/school-enrollment.js"]}).output,broad);
    assert.equal(select({event:"push",paths:["firestore.rules",...choicePaths]}).output,broad);
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});


test("Firebase deploy workflow contains exactly one scope selector and no dangling trailing content",()=>{
  const fs=require("node:fs");
  const path=require("node:path");
  const workflow=fs.readFileSync(path.resolve(__dirname,"../.github/workflows/firebase-deploy.yml"),"utf8");
  assert.equal((workflow.match(/^\s*id: deploy_scope$/gm)||[]).length,1);
  assert.equal((workflow.match(/^\s*- name: Deploy Functions and Firestore indexes$/gm)||[]).length,1);
  assert.match(workflow,/run: npx -y firebase-tools@14 deploy --project reporeview-e7ca4 --only firestore:rules,firestore:indexes,functions --non-interactive\n\s*- name: Verify and restore private TV gateway invocation/);
  assert.match(workflow,/bash apps\/adminerva-tv\/ops\/ensure-private-invoker\.sh reporeview-e7ca4 asia-southeast1\s*$/);
  assert.ok(workflow.split("\n").filter(line=>line.startsWith(" ")&&!line.startsWith("  ")).length===0);
});


test("TV IAM recovery is restricted to the verified dedicated gateway on the private backend",()=>{
  const fs=require("node:fs"),os=require("node:os"),path=require("node:path"),{spawnSync}=require("node:child_process");
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"adminerva-tv-iam-"));
  const script=path.resolve(__dirname,"../apps/adminerva-tv/ops/ensure-private-invoker.sh");
  try{
    fs.writeFileSync(path.join(dir,"gcloud"),`#!/usr/bin/env bash
set -eu
case "$3:$4" in
 describe:adminerva-tv-gateway) echo "$FIXTURE_IDENTITY";;
 describe:schoolclasstvdisplay) printf '%s\n' "$FIXTURE_SERVICE";;
 get-iam-policy:schoolclasstvdisplay) cat "$FIXTURE_POLICY";;
 add-iam-policy-binding:schoolclasstvdisplay)
   [[ "$*" == *"--member=serviceAccount:adminerva-tv-gateway@fixture-project.iam.gserviceaccount.com"* && "$*" == *"--role=roles/run.invoker"* && "$*" == *"--condition=None"* ]] || exit 90
   echo changed >> "$FIXTURE_WRITES"
   printf '%s\n' '{"bindings":[{"role":"roles/run.invoker","members":["serviceAccount:adminerva-tv-gateway@fixture-project.iam.gserviceaccount.com"]}]}' > "$FIXTURE_POLICY";;
 *) exit 91;;
esac
`,{mode:0o755});
    const identity="adminerva-tv-gateway@fixture-project.iam.gserviceaccount.com";
    const member="serviceAccount:"+identity;
    const policy=path.join(dir,"policy"),writes=path.join(dir,"writes");
    const run=(bindings,service={},actual=identity)=>{
      fs.writeFileSync(policy,JSON.stringify({bindings}));fs.writeFileSync(writes,"");
      const result=spawnSync("bash",[script,"fixture-project","asia-southeast1"],{encoding:"utf8",env:{...process.env,
        PATH:dir+path.delimiter+process.env.PATH,FIXTURE_IDENTITY:actual,FIXTURE_SERVICE:JSON.stringify(service),FIXTURE_POLICY:policy,FIXTURE_WRITES:writes}});
      return {status:result.status,writes:fs.readFileSync(writes,"utf8")};
    };
    const existing={role:"roles/run.invoker",members:[member]};
    assert.deepEqual(run([existing]),{status:0,writes:""});
    assert.deepEqual(run([]),{status:0,writes:"changed\n"});
    assert.notEqual(run([{role:"roles/run.invoker",members:["allUsers"]}]).status,0);
    assert.deepEqual(run([],{metadata:{annotations:{"run.googleapis.com/invoker-iam-disabled":"true"}}}),{status:1,writes:""});
    assert.deepEqual(run([],{},"unexpected@example.invalid"),{status:1,writes:""});
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});


test("vault deployment probe fails closed for every unexpected HTTP status or error body", {skip:process.platform === "win32"},()=>{
  const fs=require("node:fs"),os=require("node:os"),path=require("node:path"),{spawnSync}=require("node:child_process");
  const workflow=fs.readFileSync(path.resolve(__dirname,"../.github/workflows/firebase-deploy.yml"),"utf8");
  const marker=workflow.indexOf("      - name: Verify vault runtime binding and anonymous denial\n");
  const start=workflow.indexOf("        run: |\n",marker)+"        run: |\n".length;
  const end=workflow.indexOf("\n      - name:",start);
  assert.ok(marker>=0&&end>start);
  const script=workflow.slice(start,end).split("\n").map(line=>line.slice(10)).join("\n");
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"adminerva-vault-probe-"));
  try{
    const executable=(name,content)=>fs.writeFileSync(path.join(dir,name),content,{mode:0o755});
    executable("gcloud",'#!/bin/sh\nif [ "$1" = auth ]; then exit 0; fi\nif [ "$3" = platformUsers ]; then echo fixture@fixture.iam.gserviceaccount.com; else echo "{}"; fi\n');
    executable("jq",'#!/bin/sh\ncase "$*" in *UNAUTHENTICATED*) [ "$FIXTURE_BODY" = valid ];; *) cat >/dev/null; [ "$FIXTURE_BINDING" = valid ];; esac\n');
    executable("curl",'#!/bin/sh\nwhile [ "$#" -gt 0 ]; do if [ "$1" = --output ]; then shift; echo "{}" > "$1"; fi; shift; done\nprintf "%s" "$FIXTURE_CODE"\n');
    const run=(code,body="valid",binding="valid")=>spawnSync("bash",["-c",script],{encoding:"utf8",env:{...process.env,
      PATH:dir+path.delimiter+process.env.PATH,GOOGLE_APPLICATION_CREDENTIALS:"fixture",FIXTURE_CODE:String(code),FIXTURE_BODY:body,FIXTURE_BINDING:binding}});
    assert.equal(run(401).status,0);
    for(const code of [200,403,404,429,500]){
      const result=run(code);
      assert.equal(result.status,1,String(code));
      assert.doesNotMatch(result.stdout,/unauthenticated denial verified/);
    }
    assert.notEqual(run(401,"invalid").status,0);
    assert.notEqual(run(401,"valid","invalid").status,0);
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
