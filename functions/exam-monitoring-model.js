"use strict";
/** Non-persisting, non-grading event contract. Server will bind identity and session. */
const ID=/^[A-Za-z0-9_-]{1,128}$/;
const BROWSER_KINDS=Object.freeze(["exam_started","page_hidden","page_visible","window_blurred","window_focused","network_offline","network_online","exam_stopped"]);
const COMPANION_KINDS=Object.freeze(["companion_started","companion_stopped","foreground_application","running_applications","capture_started","capture_stopped","capture_interrupted"]);
const MAX_EVENTS=20;
// Narrow first-pilot proposal, shared across web and native WebViews.
// These values are a draft scope only, never an observation authorization.
const OBSERVATION_PROFILES=Object.freeze(["none","in_app_status"]);
function validateObservationProfile(value){
 const profile=value===undefined?"none":value;
 if(!OBSERVATION_PROFILES.includes(profile))throw TypeError("Unsupported observation proposal.");
 return profile;
}
function normalizeProposedInAppBatch(input,profile){
 if(validateObservationProfile(profile)!=="in_app_status")throw TypeError("In-app observation scope is not proposed.");
 // Reuse the bounded, content-free browser contract; no native app names or capture.
 return normalizeBrowserBatch(input);
}
function normalizeBrowserBatch(input){
 if(!input||typeof input!=="object"||typeof input.taskId!=="string"||!ID.test(input.taskId)||
  !Number.isSafeInteger(input.sessionEpoch)||input.sessionEpoch<1)throw TypeError("Invalid exam session.");
 if(!Array.isArray(input.events)||input.events.length<1||input.events.length>MAX_EVENTS)
  throw TypeError("Exam event batch must be bounded.");
 return {taskId:input.taskId,sessionEpoch:input.sessionEpoch,source:"browser",events:input.events.map(event=>{
  if(!event||!BROWSER_KINDS.includes(event.kind)||!Number.isSafeInteger(event.clientAt)||event.clientAt<0)
   throw TypeError("Invalid browser activity event.");
  return {kind:event.kind,clientAt:event.clientAt};
 })};
}
// Pure review projection for one proposed in-app batch. These are reported
// signals, not authenticated evidence, attendance, durations or misconduct.
// No persistence, score, risk ranking, identity or automatic verdict.
function summarizeProposedInAppBatch(input,profile){
 const batch=normalizeProposedInAppBatch(input,profile);
 const counts={lifecycle:0,visibility:0,focus:0,connectivity:0};
 const categories={
  exam_started:"lifecycle",exam_stopped:"lifecycle",
  page_hidden:"visibility",page_visible:"visibility",
  window_blurred:"focus",window_focused:"focus",
  network_offline:"connectivity",network_online:"connectivity"
 };
 for(const event of batch.events)counts[categories[event.kind]]++;
 return {taskId:batch.taskId,sessionEpoch:batch.sessionEpoch,source:"browser",
  reportedEvents:batch.events.length,counts,scope:"single-batch",
  chronologyVerified:false,deviceAttested:false,reviewDisposition:"unreviewed",
  automaticFinding:false,gradeEffect:false};
}
// A bounded, non-persisting review workspace. The caller supplies one already
// scoped session and its batches; this helper does not authenticate the caller,
// prove identity, authorize collection, or establish chronology.
const MAX_REVIEW_BATCHES=10;
function summarizeProposedReviewWindow({taskId,sessionEpoch,batches}={},profile){
 if(typeof taskId!=="string"||!ID.test(taskId)||!Number.isSafeInteger(sessionEpoch)||sessionEpoch<1||
    !Array.isArray(batches)||batches.length<1||batches.length>MAX_REVIEW_BATCHES)
  throw TypeError("Invalid bounded review window.");
 const unique=new Map(),counts={lifecycle:0,visibility:0,focus:0,connectivity:0};
 let reportedEvents=0;
 for(const item of batches){
  if(!item||typeof item.batchId!=="string"||!ID.test(item.batchId))throw TypeError("Invalid review batch identifier.");
  const normalized=normalizeProposedInAppBatch(item,profile);
  if(normalized.taskId!==taskId||normalized.sessionEpoch!==sessionEpoch)throw TypeError("Mismatched review session.");
  const signature=JSON.stringify(normalized);
  if(unique.has(item.batchId)){
   if(unique.get(item.batchId)!==signature)throw TypeError("Conflicting review batch.");
   continue;
  }
  unique.set(item.batchId,signature);
  const summary=summarizeProposedInAppBatch(normalized,profile);
  reportedEvents+=summary.reportedEvents;
  for(const key of Object.keys(counts))counts[key]+=summary.counts[key];
 }
 return {taskId,sessionEpoch,source:"browser",scope:"bounded-review-window",batchCount:unique.size,
  reportedEvents,counts,chronologyVerified:false,deviceAttested:false,reviewDisposition:"unreviewed",
  automaticFinding:false,gradeEffect:false};
}
// Reviewer intent vocabulary only. A future authorized service must enforce
// reviewer identity, evidence scope, revisions, student explanation and appeal.
// A disposition is triage, never a cheating verdict or a grade mutation.
const REVIEW_DISPOSITIONS=Object.freeze(["needs_context","technical_interruption","no_further_action","refer_for_human_review"]);
function validateProposedReviewDisposition(value){
 if(!REVIEW_DISPOSITIONS.includes(value))throw TypeError("Unsupported review disposition.");
 return {reviewDisposition:value,automaticFinding:false,gradeEffect:false,adjudicationComplete:false};
}
function cleanApp(value){
 if(typeof value!=="string")throw TypeError("Invalid application name.");
 const label=value.trim();
 if(!label||label.length>80||/[\u0000-\u001f/\\]/.test(label))
  throw TypeError("Application names must not contain paths or control characters.");
 return label;
}
function normalizeCompanionObservation(input){
 if(!input||!COMPANION_KINDS.includes(input.kind))throw TypeError("Invalid Companion event.");
 const result={kind:input.kind};
 if(input.kind==="foreground_application")result.application=cleanApp(input.application);
 if(input.kind==="running_applications"){
  if(!Array.isArray(input.applications)||input.applications.length>40)throw TypeError("Too many applications.");
  result.applications=[...new Set(input.applications.map(cleanApp))].sort();
 }
 return result;
}
module.exports={BROWSER_KINDS,COMPANION_KINDS,MAX_EVENTS,normalizeBrowserBatch,normalizeCompanionObservation,OBSERVATION_PROFILES,validateObservationProfile,normalizeProposedInAppBatch,summarizeProposedInAppBatch,MAX_REVIEW_BATCHES,summarizeProposedReviewWindow,REVIEW_DISPOSITIONS,validateProposedReviewDisposition};
