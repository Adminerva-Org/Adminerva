"use strict";
// Development only: no callable or deployment source is registered.
// Use one bank per group and canonical objective score/rubric primitives.
const {TenantAccessError}=require("./tenant-access.js");
const {normalizeQuestions,freezeQuestions,normalizeAnswers,checkedChoiceScores,summarizeChoiceResponses,assertChoiceAuthoringCapacity,normalizeChoiceSettings,choicePresentation,CHOICE_CONTENT_BUDGET_BYTES}=require("./multiple-choice-assessment.js");
const fail=message=>{throw new TenantAccessError("invalid-argument",message);};
const validId=v=>typeof v==="string"&&/^[A-Za-z0-9_-]{1,64}$/.test(v);
function flatten(groups){
 if(!Array.isArray(groups)||!groups.length)fail("Add at least one matching group.");
 const groupIds=new Set(),rows=[];
 for(const group of groups){
  if(!group||!validId(group.id)||groupIds.has(group.id))fail("Matching group IDs must be unique.");
  groupIds.add(group.id);
  if(typeof group.prompt!=="string"||!group.prompt.trim()||group.prompt.length>2000)fail("Enter matching group instructions.");
  if(!Array.isArray(group.pairs)||group.pairs.length<2||group.pairs.length>20)fail("Each matching group needs 2–20 prompts.");
  if(!Array.isArray(group.options)||group.options.length<2||group.options.length>6)fail("Each matching group needs 2–6 answer options.");
  if(group.allowReuse!==undefined&&typeof group.allowReuse!=="boolean")fail("Choose whether answers may be reused.");
  if(group.allowReuse===false&&group.pairs.length>group.options.length)fail("A non-reusable bank needs at least one option per prompt.");
  for(const pair of group.pairs){
   if(!pair||!validId(pair.id))fail("Invalid matching prompt ID.");
   rows.push({id:pair.id,prompt:pair.prompt,points:pair.points,options:group.options,correctOptionId:pair.correctOptionId});
  }
 }
 return rows;
}
function projectGroups(input,frozen){
 let offset=0;
 return input.map(group=>{
  const pairs=frozen.questions.slice(offset,offset+group.pairs.length);
  offset+=pairs.length;
  return {id:group.id,prompt:group.prompt.trim(),allowReuse:group.allowReuse!==false,options:pairs[0].options,
   pairs:pairs.map(({id,prompt,points})=>({id,prompt,points}))};
 });
}
function freezeMatchingQuestions(input){
 const rows=normalizeQuestions(flatten(input));
 for(const group of input)if(group.allowReuse===false&&new Set(group.pairs.map(p=>p.correctOptionId)).size!==group.pairs.length)
  fail("Each correct answer must be unique in a non-reusable bank.");
 assertChoiceAuthoringCapacity(rows);
 const frozen=freezeQuestions(rows),questions=projectGroups(input,frozen);
 if(Buffer.byteLength(JSON.stringify({questions,key:frozen.key,rubric:frozen.rubric}),"utf8")>CHOICE_CONTENT_BUDGET_BYTES)fail("Matching content exceeds the assessment storage budget.");
 return {questions,key:frozen.key,rubric:frozen.rubric};
}
// Validate stored public content without requiring or constructing an actual
// correct mapping. A synthetic option is used only for shared shape validation;
// it is never returned as a key, stored or used for scoring.
function validatedPublicGroups(questions){
 const rows=normalizeQuestions(flatten(questions).map(row=>({...row,correctOptionId:row.options[0]?.id})));
 assertChoiceAuthoringCapacity(rows);
 return projectGroups(questions,freezeQuestions(rows));
}
function publicRows(questions){
 return flatten(questions).map(({id,prompt,points,options})=>({id,prompt,points,options}));
}
function normalizeMatchingAnswers(questions,answers){
 const groups=validatedPublicGroups(questions),normalized=normalizeAnswers(publicRows(groups),answers);
 const selected=new Map(normalized.map(a=>[a.questionId,a.optionId]));
 for(const group of groups)if(!group.allowReuse){
  const ids=group.pairs.filter(p=>selected.has(p.id)).map(p=>selected.get(p.id));
  if(new Set(ids).size!==ids.length)fail("An answer may be used only once in this matching group.");
 }
 return normalized;
}
function checkedMatchingScores(questions,key,answers,rubric){
 const rows=publicRows(questions);
 if(!Array.isArray(key)||key.length!==rows.length)fail("Frozen matching key is unavailable.");
 let offset=0;
 const frozen=freezeMatchingQuestions(questions.map(group=>({...group,pairs:group.pairs.map(pair=>{
  const entry=key[offset++];
  if(entry?.questionId!==pair.id)fail("Frozen matching key does not match its prompts.");
  return {...pair,correctOptionId:entry.correctOptionId};
 })})));
 const normalized=normalizeMatchingAnswers(frozen.questions,answers);
 return checkedChoiceScores(publicRows(frozen.questions),frozen.key,normalized,rubric);
}
// Stable per-person ordering uses the same school/task/person-scoped algorithm
// as MCQ. Keep a single option order for the whole matching group, not per row.
function matchingPresentation(questions,settings,identity){
 if(!identity||!["schoolId","taskId","personId"].every(k=>typeof identity[k]==="string"&&identity[k].length>0&&identity[k].length<=330))
  fail("Verified school, assessment and student identity are required for matching presentation.");
 const config=normalizeChoiceSettings(settings),groups=validatedPublicGroups(questions);
 return groups.map(group=>{
  const rows=publicRows([group]);
  const presented=choicePresentation(rows,{...config,shuffleChoices:false},identity);
  const bank=choicePresentation([{id:group.id,prompt:group.prompt,points:1,options:group.options}],{...config,shuffleQuestions:false},identity).questions[0].options;
  return {id:group.id,prompt:group.prompt,allowReuse:group.allowReuse,options:bank,
   pairs:presented.questions.map(({id,prompt,points})=>({id,prompt,points}))};
 });
}
// The private editor currently supports plain text. Reject unsupported option
// metadata instead of letting a cached editor silently discard it.
function normalizeMatchingDraft(groups){
 const frozen=freezeMatchingQuestions(groups);
 if(frozen.questions.some(g=>g.options.some(o=>o.contentFormat||o.image)))fail("Matching preparation currently supports plain text answer options.");
 const key=new Map(frozen.key.map(k=>[k.questionId,k.correctOptionId]));
 return {groups:frozen.questions.map(g=>({...g,pairs:g.pairs.map(p=>({...p,correctOptionId:key.get(p.id)}))})),rubric:frozen.rubric};
}
// Pure canonical task/key projection; no callable or grade writer.
function matchingDeploymentContent(groups,settings){
 const frozen=freezeMatchingQuestions(groups);
 return {publicContent:{matchingGroups:frozen.questions,matchingSettings:normalizeChoiceSettings(settings),rubric:frozen.rubric,rubricMax:frozen.rubric.reduce((n,r)=>n+r.points,0)},privateContent:{matchingKey:frozen.key}};
}
// Only consume responses already authorized and verified by a future caller.
function summarizeMatchingResponses(questions,key,rubric,responses){
 if(!Array.isArray(responses)||responses.length>200)fail("Matching review requires response pagination beyond 200 records.");
 const normalized=responses.map(answers=>normalizeMatchingAnswers(questions,answers));
 checkedMatchingScores(questions,key,[],rubric);
 const summary=summarizeChoiceResponses(publicRows(questions),key,rubric,normalized);
 const groupIds=new Map(questions.flatMap(g=>g.pairs.map(p=>[p.id,g.id])));
 const result={...summary,items:summary.items.map(item=>({...item,groupId:groupIds.get(item.questionId)}))};
 if(Buffer.byteLength(JSON.stringify(result),"utf8")>512*1024)fail("Matching response analysis requires question-scoped pagination.");
 return result;
}
module.exports={MATCHING_SOURCE:"matching",normalizeMatchingDraft,freezeMatchingQuestions,normalizeMatchingAnswers,checkedMatchingScores,matchingPresentation,matchingDeploymentContent,summarizeMatchingResponses};
