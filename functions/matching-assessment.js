"use strict";
// Development only: no callable or deployment source is registered.
// Options can be reused. Each prompt is independently scored using MCQ primitives.
const {TenantAccessError}=require("./tenant-access.js");
const {normalizeQuestions,freezeQuestions,normalizeAnswers,checkedChoiceScores,assertChoiceAuthoringCapacity,CHOICE_CONTENT_BUDGET_BYTES}=require("./multiple-choice-assessment.js");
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
  for(const pair of group.pairs){
   if(!pair||!validId(pair.id))fail("Invalid matching prompt ID.");
   rows.push({id:pair.id,prompt:pair.prompt,points:pair.points,options:group.options,correctOptionId:pair.correctOptionId});
  }
 }
 return rows;
}
function freezeMatchingQuestions(input){
 const rows=normalizeQuestions(flatten(input));
 assertChoiceAuthoringCapacity(rows);
 const frozen=freezeQuestions(rows);
 let offset=0;
 const questions=input.map(group=>{
  const pairs=frozen.questions.slice(offset,offset+group.pairs.length);
  offset+=pairs.length;
  return {id:group.id,prompt:group.prompt.trim(),options:pairs[0].options,pairs:pairs.map(({id,prompt,points})=>({id,prompt,points}))};
 });
 if(Buffer.byteLength(JSON.stringify({questions,key:frozen.key,rubric:frozen.rubric}),"utf8")>CHOICE_CONTENT_BUDGET_BYTES)fail("Matching content exceeds the assessment storage budget.");
 return {questions,key:frozen.key,rubric:frozen.rubric};
}
function publicRows(questions){
 return flatten(questions).map(({id,prompt,points,options})=>({id,prompt,points,options}));
}
function normalizeMatchingAnswers(questions,answers){
 return normalizeAnswers(publicRows(questions),answers);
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
 return checkedChoiceScores(publicRows(frozen.questions),frozen.key,answers,rubric);
}
module.exports={freezeMatchingQuestions,normalizeMatchingAnswers,checkedMatchingScores};
