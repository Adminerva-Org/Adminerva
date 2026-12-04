import test from "node:test";
import assert from "node:assert/strict";
import {createExamNoticeView} from "../js/student/exam-notice-view.mjs";
const scope={schoolId:"school-a",offeringId:"offering-a",taskId:"task-a",sessionEpoch:2,uid:"learner",projectId:"project"};
const response={session:{...scope,open:true},monitoringActive:false,notice:{text:"School instructions",draftRevision:1,sessionEpoch:2,informationalOnly:true}};
test("approved informational notice loads only on demand",async()=>{
 const texts=[],calls=[];
 const view=createExamNoticeView({scope:()=>scope,read:async s=>{calls.push(s);return response;},render:t=>texts.push(t)});
 assert.equal(calls.length,0);
 await view.open();assert.equal(calls.length,1);assert.match(texts.at(-1),/informational only.*\nSchool instructions/);
 view.clear();assert.equal(texts.at(-1),"");
});
test("stale account, closed session, invalid notice and request failure are non-blocking",async()=>{
 let current=scope,resolve;const texts=[];
 const view=createExamNoticeView({scope:()=>current,read:()=>new Promise(r=>{resolve=r;}),render:t=>texts.push(t)});
 const pending=view.open();current={...scope,uid:"other"};view.refreshScope();resolve(response);await pending;
 assert.equal(texts.at(-1),"");
 const check=async result=>{const view=createExamNoticeView({scope:()=>scope,read:async()=>result,render:t=>texts.push(t)});await view.open();return texts.at(-1);};
 assert.match(await check({...response,session:{...response.session,open:false}}),/could not be verified/);
 assert.match(await check({...response,notice:{...response.notice,informationalOnly:false}}),/No approved/);
 const failure=createExamNoticeView({scope:()=>scope,read:async()=>{throw Error("offline");},render:t=>texts.push(t)});
 await failure.open();assert.match(texts.at(-1),/Exam controls are unchanged/);
});
