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
 const criteria=scoreAnswers(questions,key,answers,rubric).map((item,index)=>({
  name:String(rubric[index].name),maximum:Number(rubric[index].points),...item
 }));
 assertChoiceGradeCapacity(criteria);
 return {criteria,awarded:criteria.reduce((sum,item)=>sum+item.awardedPoints,0),
  pending:0,total:criteria.reduce((sum,item)=>sum+item.maximum,0)};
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
module.exports={SOURCE,normalizeLearningSupport,hasLearningSupport,hintsAllowed,projectChoiceHints,hasChoiceContent,normalizeChoiceContent,normalizeChoiceSettings,choicePresentation,normalizeQuestions,questionRubric,freezeQuestions,normalizeAnswers,scoreAnswers,checkedChoiceScores,summarizeChoiceResponses,choiceReleaseAllowed,assertChoiceRelease,assertChoiceAuthoringCapacity,assertChoiceGradeCapacity,CHOICE_CONTENT_BUDGET_BYTES,MAX_DEPLOYMENT_POINTS};
