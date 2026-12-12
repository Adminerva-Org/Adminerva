"use strict";
const {TenantAccessError}=require("./tenant-access.js");
const {createHash}=require("node:crypto");
const SOURCE="multiple_choice";
// Capacity is measured in encoded content, not question count. Leave room for
// Firestore record metadata, rubric, revisions, and existing catalog responses.
const CHOICE_CONTENT_BUDGET_BYTES=96*1024;
const CHOICE_GRADE_BUDGET_BYTES=128*1024;
const MAX_DEPLOYMENT_POINTS=2000;
const fail=message=>{throw new TenantAccessError("invalid-argument",message);};
const validId=value=>typeof value==="string"&&/^[A-Za-z0-9_-]{1,64}$/.test(value);
function cleanText(value,max,label){
 if(typeof value!=="string"||!value.trim()||value.length>max)fail(label+" is required and must fit the length limit.");
 return value.trim();
}
// Version 1 is immutable for already-issued assessments. Rank public IDs
// independently of their text, answer key, browser, and login account.
function normalizeChoiceSettings(input){
 if(input===undefined||input===null)return {version:1,shuffleQuestions:false,shuffleChoices:false};
 if(typeof input!=="object"||Array.isArray(input)||
    (input.version!==undefined&&input.version!==1)||
    ["shuffleQuestions","shuffleChoices"].some(key=>input[key]!==undefined&&typeof input[key]!=="boolean"))
  fail("Invalid multiple-choice shuffle settings.");
 return {version:1,shuffleQuestions:input.shuffleQuestions===true,shuffleChoices:input.shuffleChoices===true};
}
function ranked(items,seed,kind){
 return items.map(item=>({item,rank:createHash("sha256").update(JSON.stringify([seed,kind,item.id])).digest("hex")}))
  .sort((a,b)=>a.rank<b.rank?-1:a.rank>b.rank?1:a.item.id<b.item.id?-1:a.item.id>b.item.id?1:0)
  .map(row=>row.item);
}
function choicePresentation(questions,settings,identity,{includeQuestions=true}={}){
 const config=normalizeChoiceSettings(settings);
 const seed=[ "adminerva-choice-order-v1",identity.schoolId,identity.taskId,identity.personId ];
 const canonicalIndex=new Map(questions.map((q,index)=>[q.id,index]));
 const ordered=config.shuffleQuestions?ranked(questions,seed,"questions"):questions;
 return {questions:includeQuestions?ordered.map(q=>({id:q.id,prompt:q.prompt,points:q.points,
  options:(config.shuffleChoices?ranked(q.options,seed,["options",q.id]):q.options).map(o=>({id:o.id,text:o.text}))
 })):[],order:ordered.map(q=>canonicalIndex.get(q.id))};
}
function normalizeQuestions(input){
 if(!Array.isArray(input)||input.length<1)fail("Add at least one multiple-choice question.");
 const questionIds=new Set();
 return input.map((question,index)=>{
  if(!question||!validId(question.id)||questionIds.has(question.id))fail("Question IDs must be valid and unique.");
  questionIds.add(question.id);
  if(!Array.isArray(question.options)||question.options.length<2||question.options.length>6)
   fail("Question "+(index+1)+" needs 2–6 options.");
  const ids=new Set(),texts=new Set();
  const options=question.options.map(option=>{
   if(!option||!validId(option.id)||ids.has(option.id))fail("Option IDs must be valid and unique within each question.");
   const text=cleanText(option.text,500,"Option"),canonical=text.toLowerCase();
   if(texts.has(canonical))fail("Options within a question must be distinct.");
   ids.add(option.id);texts.add(canonical);
   return {id:option.id,text};
  });
  if(!ids.has(question.correctOptionId))fail("Choose exactly one correct option for every question.");
  if(!Number.isSafeInteger(question.points)||question.points<1||question.points>100)
   fail("Each question must have 1–100 whole points.");
  return {id:question.id,prompt:cleanText(question.prompt,2000,"Question"),options,
   points:question.points,correctOptionId:question.correctOptionId};
 });
}
function assertChoiceAuthoringCapacity(questions){
 const rubric=questionRubric(questions);
 if(rubric.reduce((sum,row)=>sum+row.points,0)>MAX_DEPLOYMENT_POINTS)
  fail("Total question points exceed the existing 2,000-point assessment maximum. Adjust item weights before saving.");
 if(Buffer.byteLength(JSON.stringify({questions,rubric}),"utf8")>CHOICE_CONTENT_BUDGET_BYTES)
  fail("This assessment exceeds its content storage budget. Shorten prompts/options or divide it into separate assessments.");
}
function assertChoiceGradeCapacity(criteria){
 if(Buffer.byteLength(JSON.stringify(criteria),"utf8")>CHOICE_GRADE_BUDGET_BYTES)
  fail("The combined item feedback is too large to save safely. Shorten criterion comments.");
}
function questionRubric(questions){
 return questions.map((question,index)=>({name:"Question "+(index+1),points:question.points}));
}
function freezeQuestions(input){
 const questions=normalizeQuestions(input);
 return {questions:questions.map(({id,prompt,options,points})=>({id,prompt,options,points})),
  key:questions.map(({id,correctOptionId})=>({questionId:id,correctOptionId})),
  rubric:questionRubric(questions)};
}
function normalizeAnswers(questions,input){
 if(!Array.isArray(questions)||!questions.length||
    !Array.isArray(input)||input.length>questions.length)fail("Invalid multiple-choice response.");
 const byId=new Map(questions.map(question=>[question.id,question]));
 if(byId.size!==questions.length)fail("The frozen question set is invalid.");
 const chosen=new Map();
 for(const answer of input){
  const question=byId.get(answer?.questionId);
  if(!question||chosen.has(answer.questionId)||!question.options.some(option=>option.id===answer.optionId))
   fail("A response contains an unknown or duplicate question or option.");
  chosen.set(answer.questionId,answer.optionId);
 }
 return questions.filter(question=>chosen.has(question.id)).map(question=>({
  questionId:question.id,optionId:chosen.get(question.id)
 }));
}
function scoreAnswers(questions,key,answers,rubric){
 if(!Array.isArray(questions)||!Array.isArray(key)||key.length!==questions.length||
    !Array.isArray(rubric)||rubric.length!==questions.length)fail("Frozen question or answer key is unavailable.");
 const frozen=freezeQuestions(questions.map((question,index)=>{
  if(key[index]?.questionId!==question.id)fail("Frozen answer key does not match the question set.");
  return {...question,correctOptionId:key[index].correctOptionId};
 }));
 if(JSON.stringify(frozen.rubric)!==JSON.stringify(rubric.map(({name,points})=>({name,points}))))
  fail("Frozen question points do not match the deployed rubric.");
 const selected=new Map(normalizeAnswers(frozen.questions,answers).map(answer=>[answer.questionId,answer.optionId]));
 return frozen.questions.map((question,index)=>{
  const option=selected.get(question.id),correct=option===frozen.key[index].correctOptionId;
  return {awardedPoints:correct?question.points:0,pendingPoints:0,
   comment:option===undefined?"Unanswered":correct?"Correct":"Incorrect"};
 });
}
// A teacher may check private drafts at any time, but releasing results must
// not reveal item correctness to learners who can still submit in this class.
function choiceReleaseAllowed(task,now=Date.now()){
 if(task?.submissionSource!==SOURCE)return true;
 if(task.lifecycle==="closed")return true;
 if(task.lifecycle==="archived"||task.lifecycle==="cancelled")return false;
 const due=task.dueAt?.toMillis?.();
 return Number.isFinite(due)&&now>due&&task.allowLateSubmissions!==true;
}
function assertChoiceRelease(task,now=Date.now()){
 if(!choiceReleaseAllowed(task,now))
  throw new TenantAccessError("failed-precondition","Close the multiple-choice assessment or wait until its submission window ends before publishing grades.");
}
module.exports={SOURCE,normalizeChoiceSettings,choicePresentation,normalizeQuestions,questionRubric,freezeQuestions,normalizeAnswers,scoreAnswers,choiceReleaseAllowed,assertChoiceRelease,assertChoiceAuthoringCapacity,assertChoiceGradeCapacity,CHOICE_CONTENT_BUDGET_BYTES,MAX_DEPLOYMENT_POINTS};
