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
function normalizeChoiceContent(item,label){
 const out={};
 if(item.contentFormat!==undefined&&item.contentFormat!=="plain"&&item.contentFormat!=="formatted_v1")fail(label+": unsupported text format.");
 if(item.contentFormat==="formatted_v1")out.contentFormat="formatted_v1";
 if(item.image!==undefined&&item.image!==null){
  const image=item.image;
  if(typeof image!=="object"||Array.isArray(image)||image.mime!=="image/jpeg"||
     typeof image.base64!=="string"||image.base64.length>65536||! /^[A-Za-z0-9+/]+={0,2}$/.test(image.base64))
   fail(label+": use a compressed JPEG reference image.");
  const bytes=Buffer.from(image.base64,"base64");
  if(bytes.length>48*1024||bytes.toString("base64")!==image.base64||bytes.length<16||
     bytes[0]!==255||bytes[1]!==216||bytes[bytes.length-2]!==255||bytes[bytes.length-1]!==217)
   fail(label+": invalid reference image or image exceeds 48 KiB.");
  // Inspect frame dimensions before accepting. Browser-generated JPEGs use a
  // baseline/progressive frame; no external URLs, SVG or executable markup.
  let offset=2,width=0,height=0;
  while(offset+4<=bytes.length){
   if(bytes[offset++]!==255)break;
   while(bytes[offset]===255)offset++;
   const marker=bytes[offset++];
   if(marker===218||marker===217)break;
   const length=bytes.readUInt16BE(offset);
   if(length<2||offset+length>bytes.length)break;
   if([192,193,194].includes(marker)&&length>=8){
    height=bytes.readUInt16BE(offset+3);width=bytes.readUInt16BE(offset+5);break;
   }
   offset+=length;
  }
  if(!width||!height||width>1200||height>1200)fail(label+": invalid image dimensions (maximum 1200 × 1200).");
  out.image={mime:"image/jpeg",base64:image.base64,alt:cleanText(image.alt,300,label+" image description")};
 }
 return out;
}
function hasChoiceContent(questions){return Array.isArray(questions)&&questions.some(q=>q?.contentFormat==="formatted_v1"||q?.image||q?.options?.some(o=>o?.contentFormat==="formatted_v1"||o?.image));}
function publicQuestion(q){return {id:q.id,prompt:q.prompt,points:q.points,...normalizeChoiceContent(q,"Question"),options:q.options.map(publicOption)};}
function publicOption(o){return {id:o.id,text:o.text,...normalizeChoiceContent(o,"Option")};}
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
 return {questions:includeQuestions?ordered.map(q=>({...publicQuestion(q),
  options:(config.shuffleChoices?ranked(q.options,seed,["options",q.id]):q.options).map(publicOption)
 })):[],order:ordered.map(q=>canonicalIndex.get(q.id))};
}
// Teacher-authored support stays in the private frozen key, never publicQuestion.
function normalizeLearningSupport(value){
 if(value===undefined||value===null)return {};
 if(typeof value!=="object"||Array.isArray(value))fail("Invalid question hints or feedback.");
 const out={};
 for(const name of ["hint","correctFeedback","incorrectFeedback"]){
  if(value[name]===undefined)continue;
  if(typeof value[name]!=="string"||value[name].length>500)fail("Question hints and feedback must be at most 500 characters each.");
  if(value[name].trim())out[name]=value[name].trim();
 }
 if(value.hintEnabled!==undefined&&typeof value.hintEnabled!=="boolean")fail("Invalid hint setting.");
 if(out.hint&&value.hintEnabled===true)out.hintEnabled=true;
 return out;
}
function hasLearningSupport(questions){
 return Array.isArray(questions)&&questions.some(q=>Object.keys(normalizeLearningSupport(q.learningSupport)).length);
}
function hintsAllowed(task){
 // Fail closed for exams/quizzes, custom/unknown purposes and manual exams.
 return task?.manualOpenRequired!==true&&["formative","assignment","practice"].includes(String(task?.assessmentType||"").trim().toLowerCase());
}
function projectChoiceHints(questions,key,task){
 if(!hintsAllowed(task)||!Array.isArray(key)||key.length!==questions.length)return questions;
 const byId=new Map(key.map(row=>[row.questionId,row]));
 if(byId.size!==questions.length||questions.some(q=>!byId.has(q.id)))return questions;
 return questions.map(q=>{
  const support=normalizeLearningSupport(byId.get(q.id).learningSupport);
  return support.hintEnabled&&support.hint?{...q,hint:support.hint}:q;
 });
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
  const options=question.options.map((option,optionIndex)=>{
   if(!option||!validId(option.id)||ids.has(option.id))fail("Option IDs must be valid and unique within each question.");
   const label="Question "+(index+1)+", option "+String.fromCharCode(65+optionIndex);
   const text=cleanText(option.text,500,label),canonical=text.toLowerCase();
   if(texts.has(canonical))fail("Question "+(index+1)+": options within a question must be distinct.");
   ids.add(option.id);texts.add(canonical);
   return {id:option.id,text,...normalizeChoiceContent(option,label)};
  });
  if(!ids.has(question.correctOptionId))fail("Select exactly one correct answer for Question "+(index+1)+".");
  if(!Number.isSafeInteger(question.points)||question.points<1||question.points>100)
   fail("Question "+(index+1)+" must have 1–100 whole points.");
  const learningSupport=normalizeLearningSupport(question.learningSupport);
  return {id:question.id,prompt:cleanText(question.prompt,2000,"Question "+(index+1)),options,
   points:question.points,correctOptionId:question.correctOptionId,...normalizeChoiceContent(question,"Question "+(index+1)),
   ...(Object.keys(learningSupport).length?{learningSupport}:{})};
 });
}
// Multiple-answer foundation only. The deployed single-answer dispatch stays
// unchanged until the authoring, response, summary and capability contracts
// are integrated. Reuse the canonical option/content and rubric validation.
function canonicalMultipleSelection(options,selected,min=0){
 if(!Array.isArray(selected)||selected.length<min||selected.length>options.length||
    new Set(selected).size!==selected.length||selected.some(id=>!options.some(o=>o.id===id)))
  fail("Invalid or duplicate multiple-answer option IDs.");
 const ids=new Set(selected);
 return options.filter(o=>ids.has(o.id)).map(o=>o.id);
}
function freezeMultipleAnswerQuestions(input){
 if(!Array.isArray(input)||!input.length)fail("Add at least one multiple-answer question.");
 const rows=normalizeQuestions(input.map(q=>{
  if(!q||q.selectionMode!=="multiple"||Object.prototype.hasOwnProperty.call(q,"correctOptionId")||
     !Array.isArray(q.correctOptionIds)||q.correctOptionIds.length<2)
   fail("Select at least two correct options for each multiple-answer question.");
  // Only reuse legacy shape validation; the synthetic single key never leaves this function.
  return {...q,correctOptionId:q.correctOptionIds[0]};
 }));
 const questions=rows.map(q=>({...publicQuestion(q),selectionMode:"multiple"}));
 const key=rows.map((q,i)=>({questionId:q.id,correctOptionIds:canonicalMultipleSelection(q.options,input[i].correctOptionIds,2),
  ...(q.learningSupport?{learningSupport:q.learningSupport}:{})}));
 const rubric=questionRubric(rows);
 assertChoiceAuthoringCapacity(rows);
 if(Buffer.byteLength(JSON.stringify({questions,key,rubric}),"utf8")>CHOICE_CONTENT_BUDGET_BYTES)
  fail("Multiple-answer content exceeds the assessment storage budget.");
 return {questions,key,rubric};
}
function normalizeMultipleAnswerResponses(questions,input){
 if(!Array.isArray(questions)||!questions.length||!Array.isArray(input)||input.length>questions.length)
  fail("Invalid multiple-answer response.");
 // Validate frozen public shape with temporary keys, not real answer data.
 const verified=freezeMultipleAnswerQuestions(questions.map(q=>{
  if(!q||Object.prototype.hasOwnProperty.call(q,"correctOptionId")||
     Object.prototype.hasOwnProperty.call(q,"correctOptionIds")||Object.prototype.hasOwnProperty.call(q,"learningSupport"))
   fail("Multiple-answer public question contains private data.");
  return {...q,correctOptionIds:q.options?.slice(0,2).map(o=>o?.id)};
 })).questions;
 const byId=new Map(verified.map(q=>[q.id,q])),seen=new Map();
 for(const answer of input){
  const q=byId.get(answer?.questionId);
  if(!q||seen.has(q.id)||Object.keys(answer).some(k=>!["questionId","optionIds"].includes(k)))
   fail("Invalid, duplicate or unknown multiple-answer response.");
  seen.set(q.id,canonicalMultipleSelection(q.options,answer.optionIds));
 }
 return verified.filter(q=>seen.get(q.id)?.length).map(q=>({questionId:q.id,optionIds:seen.get(q.id)}));
}
function checkedMultipleAnswerScores(questions,key,answers,rubric){
 if(!Array.isArray(questions)||!Array.isArray(key)||key.length!==questions.length||
    !Array.isArray(rubric)||rubric.length!==questions.length)
  fail("Frozen multiple-answer key or rubric is unavailable.");
 const selected=new Map(normalizeMultipleAnswerResponses(questions,answers).map(a=>[a.questionId,a.optionIds]));
 const frozen=freezeMultipleAnswerQuestions(questions.map((q,i)=>{
  if(key[i]?.questionId!==q.id)fail("Frozen multiple-answer key does not match the question set.");
  return {...q,correctOptionIds:key[i].correctOptionIds,learningSupport:key[i].learningSupport};
 }));
 if(JSON.stringify(frozen.rubric)!==JSON.stringify(rubric.map(({name,points})=>({name,points}))))
  fail("Frozen multiple-answer points do not match the deployed rubric.");
 const items=frozen.questions.map((q,i)=>{
  const actual=selected.get(q.id),entry=frozen.key[i],correct=!!actual&&
   actual.length===entry.correctOptionIds.length&&actual.every((id,j)=>id===entry.correctOptionIds[j]);
  const outcome=!actual?"Unanswered":correct?"Correct":"Incorrect";
  const support=entry.learningSupport||{},feedback=correct?support.correctFeedback:support.incorrectFeedback;
  return {awardedPoints:correct?q.points:0,pendingPoints:0,comment:feedback?outcome+" · "+feedback:outcome};
 });
 return normalizedObjectiveScores(items,rubric);
}

// Teacher-only aggregate of verified immutable responses, not published grades.
function summarizeMultipleAnswerResponses(questions,key,rubric,responses){
 if(!Array.isArray(responses)||responses.length>200)fail("Multiple-answer analysis exceeds its response limit.");
 checkedMultipleAnswerScores(questions,key,[],rubric);
 const items=questions.map((q,i)=>({questionId:q.id,number:i+1,points:q.points,
  options:q.options.map(o=>({optionId:o.id,count:0,correct:key[i].correctOptionIds.includes(o.id)})),unanswered:0,correct:0}));
 let total=0,min=null,max=null;const distribution=new Map();
 for(const answers of responses){
  const normalized=normalizeMultipleAnswerResponses(questions,answers);
  const score=checkedMultipleAnswerScores(questions,key,normalized,rubric).awarded;
  total+=score;min=min===null?score:Math.min(min,score);max=max===null?score:Math.max(max,score);
  distribution.set(score,(distribution.get(score)||0)+1);
  const selected=new Map(normalized.map(row=>[row.questionId,new Set(row.optionIds)]));
  for(const item of items){
   const set=selected.get(item.questionId);
   if(!set?.size){item.unanswered++;continue;}
   let correct=true;
   for(const option of item.options){
    const chosen=set.has(option.optionId);
    if(chosen)option.count++;
    if(chosen!==option.correct)correct=false;
   }
   if(correct)item.correct++;
  }
 }
 return {responses:responses.length,maximum:rubric.reduce((sum,row)=>sum+row.points,0),
  mean:responses.length?total/responses.length:null,min,max,
  distribution:[...distribution].sort((a,b)=>a[0]-b[0]).map(([score,count])=>({score,count})),items};
}

// Pure deployment contract only. No task write, source registration or activation.
function multipleAnswerDeploymentContent(input,settings){
 const frozen=freezeMultipleAnswerQuestions(input);
 return {publicContent:{multipleAnswerQuestions:frozen.questions,choiceSettings:normalizeChoiceSettings(settings),
  rubric:frozen.rubric,rubricMax:frozen.rubric.reduce((sum,row)=>sum+row.points,0)},
  privateContent:{multipleAnswerKey:frozen.key}};
}
function multipleAnswerPresentation(questions,settings,identity,{includeQuestions=true}={}){
 if(!identity||!["schoolId","taskId","personId"].every(k=>typeof identity[k]==="string"&&identity[k].trim()&&identity[k].length<=330))
  fail("Verified school, assessment and student identity are required for multiple-answer presentation.");
 if(typeof includeQuestions!=="boolean")fail("Invalid multiple-answer presentation options.");
 // Validate public content independently of the answer key. Reuse the same
 // stable school/task/person ordering algorithm as single-choice questions.
 normalizeMultipleAnswerResponses(questions,[]);
 const result=choicePresentation(questions,settings,identity,{includeQuestions});
 return {questions:result.questions.map(q=>({...q,selectionMode:"multiple"})),order:result.order};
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
 return {questions:questions.map(publicQuestion),
  key:questions.map(({id,correctOptionId,learningSupport})=>({questionId:id,correctOptionId,...(learningSupport?{learningSupport}:{})})),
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
  return {...question,correctOptionId:key[index].correctOptionId,learningSupport:key[index].learningSupport};
 }));
 if(JSON.stringify(frozen.rubric)!==JSON.stringify(rubric.map(({name,points})=>({name,points}))))
  fail("Frozen question points do not match the deployed rubric.");
 const selected=new Map(normalizeAnswers(frozen.questions,answers).map(answer=>[answer.questionId,answer.optionId]));
 return frozen.questions.map((question,index)=>{
  const option=selected.get(question.id),correct=option===frozen.key[index].correctOptionId;
  const support=frozen.key[index].learningSupport||{};
  const feedback=correct?support.correctFeedback:support.incorrectFeedback;
  const outcome=option===undefined?"Unanswered":correct?"Correct":"Incorrect";
  return {awardedPoints:correct?question.points:0,pendingPoints:0,
   comment:feedback?outcome+" · "+feedback:outcome};
 });
}
// Shared normalized score breakdown for manual and submission-triggered checks.
function checkedChoiceScores(questions,key,answers,rubric){
 return normalizedObjectiveScores(scoreAnswers(questions,key,answers,rubric),rubric);
}
// Read-only analysis of latest verified responses, in original question order.
function summarizeChoiceResponses(questions,key,rubric,responses){
 if(!responses.length)checkedChoiceScores(questions,key,[],rubric);
 const items=questions.map((q,i)=>({questionId:q.id,number:i+1,points:q.points,
  options:q.options.map(o=>({optionId:o.id,count:0,correct:o.id===key[i]?.correctOptionId})),unanswered:0,correct:0}));
 let total=0,min=null,max=null;const distribution=new Map();
 for(const answers of responses){
  const score=checkedChoiceScores(questions,key,answers,rubric).awarded;
  total+=score;min=min===null?score:Math.min(min,score);max=max===null?score:Math.max(max,score);
  distribution.set(score,(distribution.get(score)||0)+1);
  const selected=new Map(answers.map(a=>[a.questionId,a.optionId]));
  for(const item of items){
   const option=item.options.find(o=>o.optionId===selected.get(item.questionId));
   if(!option)item.unanswered++;
   else{option.count++;if(option.correct)item.correct++;}
  }
 }
 return {responses:responses.length,maximum:rubric.reduce((sum,r)=>sum+Number(r.points),0),
  mean:responses.length?total/responses.length:null,min,max,
  distribution:[...distribution].sort((a,b)=>a[0]-b[0]).map(([score,count])=>({score,count})),items};
}
// Identification is an objective response format, not a new assessment store.
// Public questions, private key and existing grade criteria use the same
// stable item IDs, deployment snapshot and rubric contract as choice items.
const IDENTIFICATION_SOURCE="identification";
const MAX_IDENTIFICATION_ANSWER_LENGTH=500;
const MAX_IDENTIFICATION_VARIANTS=100;
function normalizeIdentificationMatching(value){
 if(value===undefined||value===null)return {version:1,ignoreCase:true,normalizeWhitespace:true};
 if(typeof value!=="object"||Array.isArray(value)||
    Object.keys(value).some(key=>!["version","ignoreCase","normalizeWhitespace"].includes(key))||
    (value.version!==undefined&&value.version!==1)||
    ["ignoreCase","normalizeWhitespace"].some(key=>value[key]!==undefined&&typeof value[key]!=="boolean"))
  fail("Invalid identification matching settings.");
 return {version:1,ignoreCase:value.ignoreCase!==false,normalizeWhitespace:value.normalizeWhitespace!==false};
}
function identificationMatchValue(text,matching){
 if(typeof text!=="string"||text.length>MAX_IDENTIFICATION_ANSWER_LENGTH)fail("Identification responses must be text of at most 500 characters.");
 const policy=normalizeIdentificationMatching(matching);
 // Do not remove accents, punctuation, symbols, internal word boundaries,
 // units or zero-width characters. Only the explicit matching policy applies.
 let value=text.normalize("NFC");
 if(policy.normalizeWhitespace)value=value.replace(/[ \t\r\n]+/g," ").replace(/^ +| +$/g,"");
 if(policy.ignoreCase)value=value.toLowerCase();
 return value;
}
function normalizeIdentificationQuestions(input){
 if(!Array.isArray(input)||!input.length)fail("Add at least one identification question.");
 const ids=new Set();
 return input.map((question,index)=>{
  const label="Question "+(index+1);
  if(!question||!validId(question.id)||ids.has(question.id))fail("Question IDs must be valid and unique.");
  ids.add(question.id);
  if(!Number.isSafeInteger(question.points)||question.points<1||question.points>100)fail(label+" must have 1–100 whole points.");
  const matching=normalizeIdentificationMatching(question.matching);
  if(!Array.isArray(question.acceptedAnswers)||question.acceptedAnswers.length<1||question.acceptedAnswers.length>MAX_IDENTIFICATION_VARIANTS)
   fail(label+" needs 1–100 accepted answers.");
  const seen=new Set(),acceptedAnswers=question.acceptedAnswers.map(answer=>{
   if(typeof answer!=="string"||!answer.trim()||answer.length>MAX_IDENTIFICATION_ANSWER_LENGTH)fail(label+" has an empty or oversized accepted answer.");
   // Preserve authored text exactly, even with strict whitespace matching.
   const canonical=identificationMatchValue(answer,matching);
   if(!canonical||seen.has(canonical))fail(label+" has duplicate accepted answers under its matching settings.");
   seen.add(canonical);return answer;
  });
  const support=normalizeLearningSupport(question.learningSupport);
  return {id:question.id,prompt:cleanText(question.prompt,2000,label),points:question.points,
   ...normalizeChoiceContent(question,label),matching,acceptedAnswers,
   ...(Object.keys(support).length?{learningSupport:support}:{})};
 });
}
function publicIdentificationQuestion(q){
 return {id:q.id,prompt:q.prompt,points:q.points,...normalizeChoiceContent(q,"Question")};
}
function freezeIdentificationQuestions(input){
 const questions=normalizeIdentificationQuestions(input);
 assertChoiceAuthoringCapacity(questions);
 return {questions:questions.map(publicIdentificationQuestion),
  key:questions.map(({id,matching,acceptedAnswers,learningSupport})=>({questionId:id,matching,acceptedAnswers,...(learningSupport?{learningSupport}:{})})),
  rubric:questionRubric(questions)};
}
function normalizeIdentificationAnswers(questions,input){
 if(!Array.isArray(questions)||!questions.length||!Array.isArray(input)||input.length>questions.length)
  fail("Invalid identification response.");
 const ids=new Set(questions.map(q=>q.id)),seen=new Map();
 if(ids.size!==questions.length)fail("The frozen identification question set is invalid.");
 for(const answer of input){
  if(!answer||!ids.has(answer.questionId)||seen.has(answer.questionId)||
     typeof answer.text!=="string"||answer.text.length>MAX_IDENTIFICATION_ANSWER_LENGTH||
     Object.keys(answer).some(key=>!["questionId","text"].includes(key)))
   fail("Invalid, duplicate or unknown identification response.");
  seen.set(answer.questionId,answer.text);
 }
 // Exact original text is immutable evidence. Matching is a separate step.
 const result=questions.filter(q=>seen.has(q.id)).map(q=>({questionId:q.id,text:seen.get(q.id)}));
 if(Buffer.byteLength(JSON.stringify(result),"utf8")>CHOICE_CONTENT_BUDGET_BYTES)
  fail("Identification responses exceed the assessment storage budget.");
 return result;
}
function verifiedIdentification(questions,key,rubric){
 if(!Array.isArray(questions)||!Array.isArray(key)||key.length!==questions.length||!Array.isArray(rubric)||rubric.length!==questions.length)
  fail("Frozen identification question or answer key is unavailable.");
 const frozen=freezeIdentificationQuestions(questions.map((q,index)=>{
  const row=key[index];
  if(row?.questionId!==q.id)fail("Frozen identification key does not match question IDs.");
  return {...q,matching:row.matching,acceptedAnswers:row.acceptedAnswers,learningSupport:row.learningSupport};
 }));
 if(JSON.stringify(frozen.rubric)!==JSON.stringify(rubric.map(({name,points})=>({name,points}))))
  fail("Frozen identification points do not match the rubric.");
 return frozen;
}
function identificationOutcome(text,key){
 if(text===undefined||!text.trim())return "Unanswered";
 if(key.acceptedAnswers.includes(text))return "Correct";
 const value=identificationMatchValue(text,key.matching);
 return key.acceptedAnswers.some(answer=>identificationMatchValue(answer,key.matching)===value)?"Correct":"Incorrect";
}
function identificationCriteria(frozen,answers){
 const selected=new Map(normalizeIdentificationAnswers(frozen.questions,answers).map(row=>[row.questionId,row.text]));
 return frozen.questions.map((q,index)=>{
  const key=frozen.key[index],outcome=identificationOutcome(selected.get(q.id),key),correct=outcome==="Correct";
  const support=key.learningSupport||{},feedback=correct?support.correctFeedback:support.incorrectFeedback;
  return {awardedPoints:correct?q.points:0,pendingPoints:0,comment:feedback?outcome+" · "+feedback:outcome};
 });
}
function scoreIdentificationAnswers(questions,key,answers,rubric){
 return identificationCriteria(verifiedIdentification(questions,key,rubric),answers);
}
function normalizedObjectiveScores(items,rubric){
 const criteria=items.map((item,index)=>({name:String(rubric[index].name),maximum:Number(rubric[index].points),...item}));
 assertChoiceGradeCapacity(criteria);
 return {criteria,awarded:criteria.reduce((sum,item)=>sum+item.awardedPoints,0),
  pending:criteria.reduce((sum,item)=>sum+item.pendingPoints,0),total:criteria.reduce((sum,item)=>sum+item.maximum,0)};
}
function checkedIdentificationScores(questions,key,answers,rubric){
 return normalizedObjectiveScores(scoreIdentificationAnswers(questions,key,answers,rubric),rubric);
}
// Read-only grouping of verified latest responses. Never fuzzy-match or grant
// points from a similar spelling. Distinct text is grouped only by the teacher's
// configured normalization and keeps original variants/counts for review.
function identificationResponseSummary(questions,key,rubric,responses,{readOnly=false}={}){
 const frozen=verifiedIdentification(questions,key,rubric);
 const limit=readOnly===true?200:100;
 if(!Array.isArray(responses)||responses.length>limit)fail("Identification response review exceeds its "+limit+" verified response limit.");
 const items=frozen.questions.map((q,index)=>({questionId:q.id,number:index+1,points:q.points,
  acceptedAnswers:[...frozen.key[index].acceptedAnswers],matching:frozen.key[index].matching,
  correct:0,unanswered:0,groups:new Map()}));
 let total=0,min=null,max=null;const distribution=new Map();
 for(const answers of responses){
  let score=0;
  const selected=new Map(normalizeIdentificationAnswers(frozen.questions,answers).map(row=>[row.questionId,row.text]));
  for(const [index,item] of items.entries()){
   const text=selected.get(item.questionId),entry=frozen.key[index],outcome=identificationOutcome(text,entry);
   if(outcome==="Correct"){item.correct++;score+=item.points;continue;}
   if(outcome==="Unanswered"){item.unanswered++;continue;}
   const canonical=identificationMatchValue(text,entry.matching);
   if(!item.groups.has(canonical))item.groups.set(canonical,{value:canonical,count:0,variants:new Map()});
   const group=item.groups.get(canonical);group.count++;
   group.variants.set(text,(group.variants.get(text)||0)+1);
  }
  total+=score;min=min===null?score:Math.min(min,score);max=max===null?score:Math.max(max,score);
  distribution.set(score,(distribution.get(score)||0)+1);
 }
 return {responses:responses.length,maximum:frozen.rubric.reduce((sum,row)=>sum+row.points,0),
  mean:responses.length?total/responses.length:null,min,max,
  distribution:[...distribution].sort((a,b)=>a[0]-b[0]).map(([score,count])=>({score,count})),items:items.map(({groups,...item})=>({...item,
  unmatched:[...groups.values()].map(({variants,...group})=>({...group,variants:[...variants].map(([text,count])=>({text,count}))}))
   .sort((a,b)=>b.count-a.count||(a.value<b.value?-1:a.value>b.value?1:0))}))};
}
// Build a proposed replacement key and exact impact, not a write operation.
// Selections must reference a current unmatched group, not arbitrary text.
// Callers must bind this preview to the task, question, key revision, verified
// submission/grade revisions and audit before any actual grade modification.
function previewIdentificationAcceptance(questions,key,rubric,responses,selections){
 const frozen=verifiedIdentification(questions,key,rubric);
 const summary=identificationResponseSummary(questions,key,rubric,responses);
 if(!Array.isArray(selections)||!selections.length||selections.length>100)fail("Select 1–100 unmatched answer groups.");
 const nextKey=frozen.key.map(row=>({...row,acceptedAnswers:[...row.acceptedAnswers]}));
 const seen=new Set();
 for(const selection of selections){
  if(!selection||typeof selection.value!=="string")fail("Invalid alternative answer selection.");
  const index=summary.items.findIndex(item=>item.questionId===selection.questionId);
  const group=index<0?null:summary.items[index].unmatched.find(item=>item.value===selection.value);
  const identity=JSON.stringify([selection.questionId,selection.value]);
  if(seen.has(identity))fail("An unmatched answer selection is duplicated.");
  if(!group)throw new TenantAccessError("failed-precondition","An unmatched answer selection changed. Refresh the response review.");
  seen.add(identity);
  nextKey[index].acceptedAnswers.push(group.variants[0].text);
 }
 const updated=verifiedIdentification(questions,nextKey,rubric);
 const changes=[];
 let affectedResponses=0,pointsAdded=0;
 for(const [index,answers] of responses.entries()){
  const before=normalizedObjectiveScores(identificationCriteria(frozen,answers),rubric);
  const after=normalizedObjectiveScores(identificationCriteria(updated,answers),rubric);
  if(after.awarded!==before.awarded){
   affectedResponses++;pointsAdded+=after.awarded-before.awarded;
   changes.push({responseIndex:index,before:before.awarded,after:after.awarded,
    items:after.criteria.map((item,i)=>({questionId:questions[i].id,before:before.criteria[i].awardedPoints,after:item.awardedPoints})).filter(item=>item.before!==item.after)});
  }
 }
 return {key:updated.key,affectedResponses,pointsAdded,changes};
}
// Generic objective dispatch: callers select format once, while criteria,
// capacities and downstream grade ledger remain identical.
// Lazy format dispatch avoids a circular initialization dependency: matching reuses choice primitives.
const MATCHING_SOURCE="matching";
function isObjectiveSource(source){return source===SOURCE||source===IDENTIFICATION_SOURCE||source===MATCHING_SOURCE;}
function objectiveQuestions(task){return task?.submissionSource===MATCHING_SOURCE?task.matchingGroups:task?.submissionSource===IDENTIFICATION_SOURCE?task.identificationQuestions:task?.multipleChoiceQuestions;}
function objectiveKey(source,privateTask){return source===MATCHING_SOURCE?privateTask?.matchingKey:source===IDENTIFICATION_SOURCE?privateTask?.identificationKey:privateTask?.multipleChoiceKey;}
function projectIdentificationQuestions(questions){
 if(!Array.isArray(questions))return [];
 return questions.map(publicIdentificationQuestion);
}
function freezeObjectiveQuestions(source,input){
 if(source===SOURCE)return freezeQuestions(input);
 if(source===IDENTIFICATION_SOURCE)return freezeIdentificationQuestions(input);
 if(source===MATCHING_SOURCE)return require("./matching-assessment.js").freezeMatchingQuestions(input);
 fail("Unsupported objective assessment format.");
}
function normalizeObjectiveAnswers(source,questions,input){
 if(source===SOURCE)return normalizeAnswers(questions,input);
 if(source===IDENTIFICATION_SOURCE)return normalizeIdentificationAnswers(questions,input);
 if(source===MATCHING_SOURCE)return require("./matching-assessment.js").normalizeMatchingAnswers(questions,input);
 fail("Unsupported objective assessment format.");
}
function checkedObjectiveScores(source,questions,key,answers,rubric){
 if(source===SOURCE)return checkedChoiceScores(questions,key,answers,rubric);
 if(source===IDENTIFICATION_SOURCE)return checkedIdentificationScores(questions,key,answers,rubric);
 if(source===MATCHING_SOURCE)return require("./matching-assessment.js").checkedMatchingScores(questions,key,answers,rubric);
 fail("Unsupported objective assessment format.");
}
// A teacher may check private drafts at any time, but releasing results must
// not reveal item correctness to learners who can still submit in this class.
function choiceReleaseAllowed(task,now=Date.now()){
 if(!isObjectiveSource(task?.submissionSource)&&task?.submissionSource!=="multiple_answer")return true;
 if(task.lifecycle==="closed")return true;
 if((task.lifecycle||"active")!=="active")return false;
 const due=task.dueAt?.toMillis?.();
 return Number.isFinite(now)&&Number.isFinite(due)&&now>due&&
  (task.allowLateSubmissions===undefined||task.allowLateSubmissions===false);
}
function assertChoiceRelease(task,now=Date.now()){
 if(!choiceReleaseAllowed(task,now))
  throw new TenantAccessError("failed-precondition","Close the objective assessment or wait until its submission window ends before publishing grades.");
}
module.exports={summarizeMultipleAnswerResponses,multipleAnswerDeploymentContent,multipleAnswerPresentation,freezeMultipleAnswerQuestions,normalizeMultipleAnswerResponses,checkedMultipleAnswerScores,SOURCE,IDENTIFICATION_SOURCE,MATCHING_SOURCE,isObjectiveSource,objectiveQuestions,objectiveKey,projectIdentificationQuestions,freezeObjectiveQuestions,normalizeObjectiveAnswers,checkedObjectiveScores,normalizeIdentificationMatching,identificationMatchValue,normalizeIdentificationQuestions,freezeIdentificationQuestions,normalizeIdentificationAnswers,scoreIdentificationAnswers,checkedIdentificationScores,identificationResponseSummary,previewIdentificationAcceptance,normalizeLearningSupport,hasLearningSupport,hintsAllowed,projectChoiceHints,hasChoiceContent,normalizeChoiceContent,normalizeChoiceSettings,choicePresentation,normalizeQuestions,questionRubric,freezeQuestions,normalizeAnswers,scoreAnswers,checkedChoiceScores,summarizeChoiceResponses,choiceReleaseAllowed,assertChoiceRelease,assertChoiceAuthoringCapacity,assertChoiceGradeCapacity,CHOICE_CONTENT_BUDGET_BYTES,MAX_DEPLOYMENT_POINTS};
