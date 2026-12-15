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

test("bounded review window deduplicates exact retries and rejects cross-session and conflicting batches",()=>{
 const {summarizeProposedReviewWindow,MAX_REVIEW_BATCHES}=require("../functions/exam-monitoring-model.js");
 const first={taskId:"exam",sessionEpoch:3,batchId:"batch-a",events:[{kind:"network_offline",clientAt:100},{kind:"page_hidden",clientAt:110}]};
 const second={taskId:"exam",sessionEpoch:3,batchId:"batch-b",events:[{kind:"window_focused",clientAt:80}]};
 const window={taskId:"exam",sessionEpoch:3,batches:[first,{...first,events:first.events.map(e=>({...e,url:"discarded"}))},second]};
 const result=summarizeProposedReviewWindow(window,"in_app_status");
 assert.equal(result.batchCount,2);assert.equal(result.reportedEvents,3);
 assert.deepEqual(result.counts,{lifecycle:0,visibility:1,focus:1,connectivity:1});
 assert.equal(result.chronologyVerified,false);assert.equal(result.automaticFinding,false);assert.equal(result.gradeEffect,false);
 for(const batches of [[],Array(MAX_REVIEW_BATCHES+1).fill(first),[first,{...first,sessionEpoch:4}],[first,{...first,taskId:"other"}],[first,{...first,events:second.events}],[{...first,batchId:"../bad"}]]){
  assert.throws(()=>summarizeProposedReviewWindow({...window,batches},"in_app_status"));
 }
 assert.throws(()=>summarizeProposedReviewWindow(window,"none"));
});
test("review dispositions express triage, never a verdict, authorization or grade change",()=>{
 const {REVIEW_DISPOSITIONS,validateProposedReviewDisposition}=require("../functions/exam-monitoring-model.js");
 for(const disposition of REVIEW_DISPOSITIONS)assert.deepEqual(validateProposedReviewDisposition(disposition),{reviewDisposition:disposition,automaticFinding:false,gradeEffect:false,adjudicationComplete:false});
 for(const value of ["cheating_confirmed","automatic_failure","authorized",null,{}])assert.throws(()=>validateProposedReviewDisposition(value));
});
