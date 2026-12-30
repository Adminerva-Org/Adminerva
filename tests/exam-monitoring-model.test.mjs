import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
const {normalizeBrowserBatch,normalizeCompanionObservation,MAX_EVENTS,normalizeProposedInAppBatch}=require("../functions/exam-monitoring-model.js");
test("browser telemetry discards content and rejects invalid epochs or events",()=>{
 assert.deepEqual(normalizeBrowserBatch({taskId:"abc_1",sessionEpoch:1,
  events:[{kind:"page_hidden",clientAt:1000,url:"private",code:"private"}]}),
  {taskId:"abc_1",sessionEpoch:1,source:"browser",events:[{kind:"page_hidden",clientAt:1000}]});
 assert.throws(()=>normalizeBrowserBatch({taskId:"abc",sessionEpoch:0,events:[{kind:"page_hidden",clientAt:1}]}));
 assert.throws(()=>normalizeBrowserBatch({taskId:"abc",sessionEpoch:1,events:[{kind:"unrecognized",clientAt:1}]}));
 assert.throws(()=>normalizeBrowserBatch({taskId:"abc",sessionEpoch:1,
  events:Array(MAX_EVENTS+1).fill({kind:"page_hidden",clientAt:1})}));
});
test("companion observations are bounded and stripped of unrelated metadata",()=>{
 assert.deepEqual(normalizeCompanionObservation({
  kind:"running_applications",applications:["Chrome","VS Code","Chrome"],windowTitle:"Private title"
 }),{kind:"running_applications",applications:["Chrome","VS Code"]});
 assert.throws(()=>normalizeCompanionObservation({
  kind:"foreground_application",application:"C:\\secret\\application.exe"
 }));
});

test("first-pilot proposal reuses the minimal content-free in-app event contract",()=>{
 const input={taskId:"exam",sessionEpoch:1,events:[{kind:"page_hidden",clientAt:1000,url:"private",application:"private",screen:"private",code:"private"}]};
 assert.throws(()=>normalizeProposedInAppBatch(input,"none"));
 assert.throws(()=>normalizeProposedInAppBatch(input,"screen_capture"));
 assert.deepEqual(normalizeProposedInAppBatch(input,"in_app_status").events,[{kind:"page_hidden",clientAt:1000}]);
 assert.throws(()=>normalizeProposedInAppBatch({...input,events:[{kind:"foreground_application",clientAt:1000}]},"in_app_status"));
});

test("review projection separates reported connectivity, visibility, focus and lifecycle without a finding",()=>{
 const {summarizeProposedInAppBatch}=require("../functions/exam-monitoring-model.js");
 const input={taskId:"exam",sessionEpoch:2,events:[
  {kind:"exam_started",clientAt:1000},
  {kind:"network_offline",clientAt:900,url:"private"},
  {kind:"page_hidden",clientAt:800,application:"private"},
  {kind:"window_blurred",clientAt:700},
  {kind:"network_online",clientAt:600},
  {kind:"exam_stopped",clientAt:500}
 ]};
 assert.deepEqual(summarizeProposedInAppBatch(input,"in_app_status"),{
  taskId:"exam",sessionEpoch:2,source:"browser",reportedEvents:6,
  counts:{lifecycle:2,visibility:1,focus:1,connectivity:2},scope:"single-batch",
  chronologyVerified:false,deviceAttested:false,reviewDisposition:"unreviewed",automaticFinding:false,gradeEffect:false
 });
 assert.throws(()=>summarizeProposedInAppBatch(input,"none"));
 assert.throws(()=>summarizeProposedInAppBatch({...input,events:[{kind:"capture_started",clientAt:1}]},"in_app_status"));
});
