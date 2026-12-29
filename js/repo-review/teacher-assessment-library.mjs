import {mountAssessmentAlignment} from "../lesson-review/assessment-curriculum.mjs?v=20261207-1";
import {createMatchingResponse,publicMatchingPreview} from "../student/matching-response.mjs?v=20261227-matching-prompt-navigation";
import {createMultipleAnswerResponse,publicMultipleAnswerPreview} from "../student/multiple-answer-response.mjs?v=20261229-multiple-answer-response";
import {createMatchingEditor,readMatchingDraft} from "../assessment/matching-editor.mjs?v=1";
import {teacherDraftFields,readTeacherDraftRecovery,writeTeacherDraftRecovery,clearTeacherDraftRecovery} from "../assessment/teacher-draft-recovery.mjs?v=20261227-multiple-answer-private";
import {readDeploymentRecovery,writeDeploymentRecovery,clearDeploymentRecovery} from "../assessment/teacher-deployment-recovery.mjs?v=20261229-multiple-answer-preparation";
import {questionEnhancementPayload,parseQuestionEnhancement,validateQuestionEnhancement,constrainQuestionProposal,DETAILS_FIELDS,detailsEnhancementPayload,parseDetailsProposal,validateDetailsProposal,inspectQuestionDrafts,qualityInspectionPayload,parseQualityInspection,SUPPORT_FIELDS,learningSupportPayload,parseLearningSupportProposal,identificationEnhancementPayload,parseIdentificationProposal,validateIdentificationProposal,validateIdentificationAcceptedAnswers,identificationMatchValue,shouldPreselectLearningSupport,resolveReviewedLearningSupport,QUESTION_SET_LEVELS,normalizeQuestionSetRequest,questionSetPayload,parseQuestionSet,summarizeQuestionSet,normalizeRubricGenerationRequest,rubricGenerationPayload,parseRubricGeneration} from "../assessment/question-ai-enhancement.mjs?v=7";
import {createAssessmentContentEditor,renderAssessmentContent} from "../assessment/question-content.mjs?v=20261213-draft-snapshot";
import {app,auth} from "../core/firebase-core.js?v=1.3.0";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
import {createTenantSchoolPicker} from "../core/tenant-school-picker.mjs";
import {buildExternalPersonalizationPackage,parseExternalPersonalizationResponse} from "./services/external-personalization.mjs";
let alignmentDialog=null,alignmentEditor=null;
const curriculumApi=httpsCallable(getFunctions(app,"asia-southeast1"),"schoolPlanning");
const api=httpsCallable(getFunctions(app,"asia-southeast1"),"teacherBlueprints");
const scopedAssessmentApi=httpsCallable(getFunctions(app,"asia-southeast1"),"schoolAssessments");
const schoolAcademicsApi=httpsCallable(getFunctions(app,"asia-southeast1"),"schoolAcademics");
const migrationApi=httpsCallable(getFunctions(app,"asia-southeast1"),"schoolAssessmentMigration");
const schoolAIApi=httpsCallable(getFunctions(app,"asia-southeast1"),"schoolAI",{timeout:115000});
const el=id=>document.getElementById(id),status=el("tl-status"),workspace=el("tl-workspace");
const form=el("tl-create"),list=el("tl-list"),shareDialog=el("tl-share-dialog"),
  previewDialog=el("tl-preview-dialog"),personalizationDialog=el("tl-personalization-dialog"),legacyDialog=el("tl-legacy-dialog"),editorDialog=el("tl-editor-dialog");
const requestedFilter=new URL(location.href).searchParams.get("view");
let requestedDeployment=new URL(location.href).searchParams.get("task")||"";
let items=[],archivedItems=[],archivedNextCursor=null,archivedLoading=false,archivedEpoch=0,deployments=[],legacyDeploymentHistory=[],legacyDeploymentWarning="",filter=["mine","shared","school","deployed","archived"].includes(requestedFilter)?requestedFilter:"mine",editing=null,sharing=null,deploying=null,
  lifecycleTask=null,lifecycleAction=null,blueprintLifecycle=null,deploymentSettingsTask=null,pendingWrite=false,personalizing=null,personalizationState=null,shareEpoch=0,deployEpoch=0,deployReady=false,recipientsReady=false,finalSaveRefreshTimer=null;
let multipleAnswerDraftReady=false,multipleAnswerPreparationReady=false;
let choiceContentReady=false,choiceLearningSupportReady=false,identificationDraftReady=false,identificationDeploymentReady=false,matchingDraftReady=false,matchingDeploymentReady=false,aiEditorEpoch=0,editorCreateKey=null;
const say=message=>status.textContent=message;
function editorStatus(message=""){const target=el("tl-editor-status");target.textContent=message;target.hidden=!message;}

const picker=createTenantSchoolPicker({
  host:el("tl-school-switcher"),status,
  onBeforeChange:async()=>{
    if(pendingWrite||editorDialog?.open)throw new Error("Save or close the assessment editor before switching schools.");
    if(alignmentEditor?.hasUnsaved())throw new Error("Save or discard curriculum alignment before switching schools.");
    alignmentDialog?.close();alignmentEditor?.dispose();alignmentEditor=null;
    clearAuthoringAI();multipleAnswerDraftReady=false;multipleAnswerPreparationReady=false;form.elements.defaultSubmissionSource.querySelector('option[value="multiple_answer"]').disabled=true;choiceContentReady=false;choiceLearningSupportReady=false;identificationDraftReady=false;identificationDeploymentReady=false;matchingDraftReady=false;matchingDeploymentReady=false;form.elements.defaultSubmissionSource.querySelector('option[value="matching"]').disabled=true;form.elements.defaultSubmissionSource.querySelector('option[value="identification"]').disabled=true;++shareEpoch;++deployEpoch;deployReady=false;recipientsReady=false;items=[];archivedItems=[];archivedNextCursor=null;archivedEpoch++;archivedLoading=false;deployments=[];legacyDeploymentHistory=[];legacyDeploymentWarning="";editing=null;sharing=null;deploying=null;
    if(finalSaveRefreshTimer){clearTimeout(finalSaveRefreshTimer);finalSaveRefreshTimer=null;}
    deployOfferings=[];deploymentOfferingNames.clear();deploySelectedOfferings.clear();deploySucceededOfferings.clear();deployRequestKeys.clear();
    bulkSettingsDialog?.close();bulkSettingsTasks=[];bulkSettingsSucceeded.clear();
    deployVariantReview=null;deployVariantLoading=false;personalizingOfferings=[];
    lifecycleTask=null;lifecycleAction=null;blueprintLifecycle=null;deploymentSettingsTask=null;personalizing=null;personalizationState=null;list.replaceChildren();workspace.hidden=true;
    shareDialog.close?.();previewDialog.close?.();personalizationDialog.close?.();legacyDialog?.close?.();editorDialog?.close?.();
    el("tl-deploy-dialog").close?.();el("tl-lifecycle-dialog").close?.();el("tl-deployment-settings-dialog").close?.();
    form.reset();loadChoiceQuestions();loadIdentificationQuestions();loadMatchingDraft();toggleStudioProjectProfile();togglePersonalizationFields();
  },
  onReady:scope=>{
    if(!scope.current?.roles.includes("teacher")){
      workspace.hidden=true;say("Your role in this school does not include assessment creation.");
      return;
    }
    workspace.hidden=false;
    void (async()=>{
      const migration=await migrateOwnedLegacyAssessments();
      await refresh();
      if(migration.failed) say("Assessment Studio loaded, but "+migration.failed+" older Computer Programming assessment"+(migration.failed===1?" could":"s could")+" not be consolidated. Refresh once; if it persists, the assessment needs data repair.");
      else if(migration.migrated) say("Consolidated "+migration.migrated+" existing Computer Programming assessment"+(migration.migrated===1?"":"s")+" into My Assessments.");
    })();
  }
});
async function perform(action,details={}) {
  const lease=picker.scope.lease();
  const result=(await api({action,schoolId:lease.schoolId,...details})).data;
  picker.scope.assertLease(lease);
  return result;
}
async function performScoped(api,action,details={}){
  const lease=picker.scope.lease();
  const result=(await api({schoolId:lease.schoolId,action,...details})).data;
  picker.scope.assertLease(lease);
  return result;
}
function parseRubric(text){
  const lines=String(text||"").split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
  if(lines.length>20)throw new Error("Maximum 20 rubric criteria are supported.");
  return lines.map((line,index)=>{
    const position=line.lastIndexOf("|");
    if(position<1)throw new Error("Rubric line "+(index+1)+" must use Criterion | points.");
    const name=line.slice(0,position).trim(),value=line.slice(position+1).trim();
    const points=Number(value);
    if(!name||name.length>160||!value||!Number.isFinite(points)||points<=0||points>100)
      throw new Error("Rubric line "+(index+1)+" needs a name and 1–100 points.");
    return {name,points};
  });
}
function localDateInput(date){
  return new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,16);
}
async function refreshAfterWrite(message){
  try{await refresh();say(message);}
  catch{say(message+" The list could not refresh. Use Refresh before making another change.");}
}
async function write(action,details,success) {
  if(pendingWrite)throw new Error("An assessment operation is still processing.");
  pendingWrite=true;say("Saving within your verified school…");
  const controls=[...workspace.querySelectorAll("button")].filter(button=>!button.disabled);
  controls.forEach(button=>button.disabled=true);
  try{
    const result=await perform(action,details);
    await refreshAfterWrite(success);
    return result;
  }catch(error){
    say(error?.message||"The change was not saved. Check your school access and retry.");
    throw error;
  }finally{
    pendingWrite=false;
    controls.forEach(button=>button.disabled=false);
  }
}
function sourceLabel(source){
  return ({multiple_choice:"Multiple choice",multiple_answer:"Multiple answer",identification:"Identification",matching:"Matching Type",text:"Written response",link:"Submission link",studio:"Adminerva Studio",github:"GitHub / repository evidence"})[source]||source||"Assessment response";
}
function studioProfileLabel(profile){
  return ({
    auto:"Auto project setup",
    "java-console":"Java Console",
    "java-desktop":"Java Desktop",
    "java-database":"Java + Database",
    "java-desktop-database":"Java Desktop + Database",
    web:"Web",
    "python-console":"Python Console"
  })[String(profile||"auto")]||"Auto project setup";
}
function actionButton(text,handler,alternate=false) {
  const button=document.createElement("button");
  button.type="button";button.className="tl-action"+(alternate?" alt":"");
  button.textContent=text;
  button.addEventListener("click",handler);
  return button;
}
const personalized=item=>item?.personalization?.enabled===true;
function choiceId(){return crypto.randomUUID().replaceAll("-","");}
function choiceControl(tag,attributes={}){
 const control=document.createElement(tag);
 for(const [key,value] of Object.entries(attributes))control[key]=value;
 return control;
}
// Keep question navigation bound to stable draft IDs, not position or points.
function syncQuestionJump(jump,rows){
 const ids=rows.map(row=>row.dataset.questionId),previous=jump.value;
 const options=[...jump.options];
 if(options.length!==ids.length+1||options[0]?.value!==""||ids.some((id,index)=>options[index+1]?.value!==id)){
  jump.replaceChildren(new Option("Choose a question…",""),...ids.map((id,index)=>new Option("Question "+(index+1),id)));
  jump.value=ids.includes(previous)?previous:"";
 }
 jump.disabled=!ids.length;
}
function jumpToDraftQuestion(host,jump){
 const row=[...host.children].find(item=>item.dataset.questionId===jump.value);
 if(!row)return;
 row.scrollIntoView({block:"center"});
 row.querySelector("textarea")?.focus({preventScroll:true});
}
function updateChoiceTotal(){
 const host=el("tl-choice-questions");
 if(!host)return;
 const rows=[...host.children];
 const total=rows.reduce((sum,row)=>sum+Number(row.querySelector("[data-choice-points]").value||0),0);
 const summary=rows.length+" question"+(rows.length===1?"":"s")+" · "+total+" point"+(total===1?"":"s");
 el("tl-choice-total").textContent=summary;el("tl-choice-footer-total").textContent=summary;
 syncQuestionJump(el("tl-choice-jump"),rows);
 el("tl-choice-add").disabled=false;
 rows.forEach((row,index)=>{
  const label="Question "+(index+1);
  row.querySelector("[data-choice-heading]").textContent=label;
  const up=row.querySelector("[data-choice-move-up]"),down=row.querySelector("[data-choice-move-down]"),copy=row.querySelector("[data-choice-copy]");
  up.disabled=index===0;down.disabled=index===rows.length-1;
  up.setAttribute("aria-label","Move "+label+" up");down.setAttribute("aria-label","Move "+label+" down");copy.setAttribute("aria-label","Duplicate "+label);
  const error=row.querySelector(".tl-choice-error");if(!error.hidden)error.textContent=error.textContent.replace(/^Question \d+:/,label+":");
 });
}
// Copy the current editor values, not the last saved blueprint. Regenerate
// all IDs and map the selected answer to its new option; never mutate the source.
function convertChoiceDraftMode(drafts,multiple){
 if(!multiple&&drafts.some(q=>(q.correctOptionIds||[]).length>1))
  throw Error("To switch to single-answer questions, reduce each answer key to at most one selected option first.");
 return drafts.map(({correctOptionId,correctOptionIds,selectionMode,...q})=>multiple?
  {...q,selectionMode:"multiple",correctOptionIds:correctOptionIds||(correctOptionId?[correctOptionId]:[])}:
  {...q,correctOptionId:correctOptionIds?.[0]||correctOptionId||null});
}
function copyChoiceDraft(row){
 const prompt=row.querySelector("[data-choice-prompt]").value;
 const points=row.querySelector("[data-choice-points]").value;
 const multiple=row.dataset?.selectionMode==="multiple";
 const selected=row.querySelector('input[type="radio"]:checked')?.closest("[data-option-id]")?.dataset.optionId;
 const options=[],correctOptionIds=[];let correctOptionId;
 for(const line of row.querySelectorAll("[data-option-id]")){
  const option={id:choiceId(),text:line.querySelector('input[type="text"]').value,...line.readOptionContent()};
  if(selected===line.dataset.optionId)correctOptionId=option.id;
  if(multiple&&line.querySelector('input[type="checkbox"]').checked)correctOptionIds.push(option.id);
  options.push(option);
 }
 return {id:choiceId(),prompt,points,options,...(multiple?{selectionMode:"multiple",correctOptionIds}:{correctOptionId}),...row.readPromptContent(),...(row.readLearningSupport?.()||{})};
}
function moveChoiceQuestion(row,direction){
 if(pendingWrite)return;
 const host=row.parentElement;if(!host)return;
 const sibling=direction<0?row.previousElementSibling:row.nextElementSibling;
 if(!sibling)return;
 if(direction<0)host.insertBefore(row,sibling);
 else host.insertBefore(sibling,row);
 updateChoiceTotal();
 const same=row.querySelector(direction<0?"[data-choice-move-up]":"[data-choice-move-down]");
 const opposite=row.querySelector(direction<0?"[data-choice-move-down]":"[data-choice-move-up]");
 const focusTarget=same&&!same.disabled?same:opposite&&!opposite.disabled?opposite:row.querySelector("[data-choice-prompt]");
 focusTarget?.focus({preventScroll:true});
 row.scrollIntoView({block:"nearest"});
}
function appendChoiceQuestion(question={},deferTotal=false,afterRow=null){
 const host=el("tl-choice-questions");
 const row=choiceControl("fieldset",{className:"tl-choice-row"});
 const multiple=question.selectionMode==="multiple"||form.elements.defaultSubmissionSource.value==="multiple_answer";
 row.dataset.selectionMode=multiple?"multiple":"single";
 row.dataset.questionId=question.id||choiceId();
 const title=choiceControl("legend",{className:"font-bold text-sm"});
 title.dataset.choiceHeading="";
 const prompt=choiceControl("textarea",{className:"tl-input tl-choice-prompt",rows:4,maxLength:2000,placeholder:"Question prompt",value:question.prompt||""});
 prompt.dataset.choicePrompt="";prompt.setAttribute("aria-label","Question prompt");
 const promptEditor=createAssessmentContentEditor(prompt,question,()=>choiceContentReady&&!pendingWrite);row.readPromptContent=promptEditor.read;
 const points=choiceControl("input",{className:"tl-input",type:"number",min:"1",max:"100",step:"1",value:String(question.points??1)});
 points.dataset.choicePoints="";points.setAttribute("aria-label","Question points");
 points.addEventListener("input",updateChoiceTotal);
 const options=choiceControl("div",{className:"tl-choice-options"});
 const add=choiceControl("button",{type:"button",className:"tl-choice-add-option",textContent:"+ Add answer option"});
 add.addEventListener("click",()=>{appendOption({});options.lastElementChild?.querySelector('input[type="text"]')?.focus();});
 const remove=actionButton("Remove question",()=>{if((prompt.value.trim()||[...options.querySelectorAll('input[type="text"]')].some(input=>input.value.trim()))&&!confirm("Remove this question from the draft?"))return;row.remove();updateChoiceTotal();},true);
 function appendOption(option={}){
  if(options.children.length>=6)return;
  const line=choiceControl("div",{className:"tl-choice-option min-w-0"});
  line.dataset.optionId=option.id||choiceId();
  const correct=choiceControl("input",multiple?{type:"checkbox",checked:(question.correctOptionIds||[]).includes(line.dataset.optionId)}:{type:"radio",name:"key_"+row.dataset.questionId,checked:question.correctOptionId===line.dataset.optionId});
  correct.setAttribute("aria-label",multiple?"Mark this option as a correct answer":"Mark this option as the single correct answer");
  const correctLabel=choiceControl("label",{className:"tl-choice-key-target",title:"Mark as correct answer"});correctLabel.append(correct);
  const text=choiceControl("input",{type:"text",className:"tl-input min-w-0 flex-1",maxLength:500,placeholder:"Answer option",value:option.text||""});
  text.setAttribute("aria-label","Answer option text");
  const optionEditor=createAssessmentContentEditor(text,option,()=>choiceContentReady&&!pendingWrite);line.readOptionContent=optionEditor.read;line.snapshotOptionContent=optionEditor.snapshot;
  const optionBody=choiceControl("div",{className:"min-w-0"});optionBody.append(text,optionEditor.element);
  const del=choiceControl("button",{type:"button",className:"tl-choice-remove-option",textContent:"×",title:"Remove answer option"});
  del.setAttribute("aria-label","Remove answer option");del.addEventListener("click",()=>{if(options.children.length>2){line.remove();refreshOptions();}});
  del.dataset.removeOption="";line.append(correctLabel,optionBody,del);options.append(line);refreshOptions();
 }
 function refreshOptions(){
  add.disabled=options.children.length>=6;
  add.textContent=add.disabled?"6 options maximum":"+ Add answer option";
  [...options.children].forEach((line,index)=>{
   const letter=String.fromCharCode(65+index);
   line.querySelector("[data-remove-option]").disabled=options.children.length<=2;
   line.querySelector("[data-remove-option]").setAttribute("aria-label","Remove option "+letter);
   line.querySelector(multiple?'input[type="checkbox"]':'input[type="radio"]').setAttribute("aria-label","Mark option "+letter+(multiple?" as a correct answer":" as the single correct answer"));
   const text=line.querySelector('input[type="text"]');text.placeholder="Option "+letter;text.setAttribute("aria-label","Option "+letter+" text");
  });
 }
 const layout=choiceControl("div",{className:"tl-choice-layout"});
 const questionPane=choiceControl("div",{className:"tl-choice-prompt-pane"});
 const pointsLabel=choiceControl("label",{className:"tl-choice-points",textContent:"Points"});pointsLabel.append(points);
 const questionActions=choiceControl("div",{className:"tl-choice-question-actions"});
 const tools=choiceControl("div",{className:"tl-choice-item-tools"});
 const up=actionButton("↑",()=>moveChoiceQuestion(row,-1),true),down=actionButton("↓",()=>moveChoiceQuestion(row,1),true);
 up.dataset.choiceMoveUp="";down.dataset.choiceMoveDown="";up.title="Move question up";down.title="Move question down";
 const duplicate=actionButton("Duplicate",()=>{
  if(pendingWrite)return;
  try{
   const draft=copyChoiceDraft(row);
   const added=appendChoiceQuestion(draft,false,row);
   editorStatus("");
   added.querySelector("[data-choice-prompt]").focus({preventScroll:true});added.scrollIntoView({block:"nearest"});
  }catch(error){editorStatus(error.message||"Complete the question content before duplicating it.");}
 },true);
 duplicate.dataset.choiceCopy="";
 const aiPanel=choiceControl("section",{className:"rounded-lg border border-indigo-200 bg-indigo-50 p-3 space-y-3 mt-2",hidden:true});
 const aiButton=actionButton("Enhance with AI",()=>void suggestQuestion(aiMode.value),true);
 const aiMode=choiceControl("select",{className:"tl-input tl-choice-ai-mode",title:"Choose an AI tool"});aiMode.setAttribute("aria-label","Question AI tool");
 for(const [value,label] of [["all","Enhance question"],["wording","Improve wording"],["distractors","Improve distractors"],["key","Verify answer key"]])aiMode.add(new Option(label,value));
 aiButton.title="Send only plain question and option text to the configured school AI for teacher-reviewed suggestions";
 function aiSnapshot(){
  if(multiple)throw Error("Single-answer AI tools are not available for multiple-answer questions.");
  const lines=[...options.children];
  if(Object.keys(row.readPromptContent()).length||lines.some(line=>Object.keys(line.readOptionContent()).length))
   throw Error("AI enhancement currently supports plain-text questions only. Image and equation questions remain unchanged.");
  return {prompt:prompt.value,options:lines.map(line=>line.querySelector('input[type="text"]').value),
   ids:lines.map(line=>line.dataset.optionId),correctIndex:lines.findIndex(line=>line.querySelector('input[type="radio"]').checked)};
 }
 row.readAIQuestion=aiSnapshot;
 async function suggestQuestion(mode){
  if(pendingWrite||aiButton.disabled||!editorDialog.open)return;
  aiButton.disabled=true;aiPanel.hidden=false;aiPanel.replaceChildren();
  try{
   const original=aiSnapshot(),fingerprint=JSON.stringify(original),lease=picker.scope.lease();
   const epoch=aiEditorEpoch,payload=questionEnhancementPayload(original,mode);
   aiPanel.append(choiceControl("p",{className:"text-sm",textContent:"Generating an editable proposal with the configured school AI…"}));
   const response=await performScoped(schoolAIApi,"generate",{purpose:"assessment_authoring",requestId:choiceId(),payload});
   picker.scope.assertLease(lease);
   if(epoch!==aiEditorEpoch||!editorDialog.open||!row.isConnected)return;
   if(JSON.stringify(aiSnapshot())!==fingerprint)throw Error("The question changed during generation. Request a fresh suggestion.");
   const suggestion=constrainQuestionProposal(original,parseQuestionEnhancement(response,original.options.length),mode);
   aiPanel.replaceChildren(choiceControl("p",{className:"font-bold text-sm",textContent:"Review AI changes"}),
    choiceControl("p",{className:"text-xs",textContent:"Yellow marks proposed changes. Edit any suggestion, choose which to apply, and verify the correct answer. Nothing is saved or applied automatically."}));
   const fields=[];
   function diff(label,before,after,maxLength){
    const wrap=choiceControl("div",{className:"space-y-1 rounded-lg border p-2 "+(before===after?"bg-white":"bg-amber-50 border-amber-300")});
    const accept=choiceControl("input",{type:"checkbox",checked:before!==after});
    const title=choiceControl("label",{className:"flex items-center gap-2 font-bold text-xs",textContent:label+" · apply suggestion"});title.prepend(accept);
    const old=choiceControl("p",{className:"text-xs text-slate-600 break-words",textContent:"Original: "+(before||"(empty)")});
    const value=choiceControl("textarea",{className:"tl-input",rows:2,maxLength,value:after});
    value.setAttribute("aria-label",label+" AI proposal");
    value.addEventListener("input",()=>{accept.checked=true;wrap.classList.add("bg-amber-50","border-amber-300");});
    wrap.append(title,old,value);aiPanel.append(wrap);fields.push({accept,value,before});
   }
   diff("Question",original.prompt,suggestion.prompt,2000);
   suggestion.options.forEach((value,index)=>diff("Option "+String.fromCharCode(65+index),original.options[index],value,500));
   fields.forEach((field,index)=>{
    const editable=mode==="all"||mode==="wording"&&index===0||mode==="distractors"&&index>0&&index-1!==original.correctIndex;
    if(!editable){field.accept.checked=false;field.accept.disabled=true;field.value.readOnly=true;}
   });
   const keyLabel=choiceControl("label",{className:"block text-sm font-semibold",textContent:"Correct answer to apply"});
   const key=choiceControl("select",{className:"tl-input"});key.add(new Option("Keep original answer","keep"));
   suggestion.options.forEach((_,index)=>key.add(new Option("Option "+String.fromCharCode(65+index),String(index))));
   key.value="keep";key.disabled=mode==="wording"||mode==="distractors";keyLabel.append(key);aiPanel.append(keyLabel);
   if(!key.disabled)aiPanel.append(choiceControl("p",{className:"text-xs text-slate-700",textContent:"AI proposes "+(suggestion.correctIndex>=0?"option "+String.fromCharCode(65+suggestion.correctIndex):"no verified answer")+". The original key stays selected unless you explicitly choose another answer. Verify against the final wording and options."}));
   const message=choiceControl("p",{className:"text-xs text-slate-700"});message.setAttribute("role","status");
   const apply=actionButton("Apply selected changes",()=>{
    if(pendingWrite)return;
    try{
     picker.scope.assertLease(lease);
     if(epoch!==aiEditorEpoch||!editorDialog.open||!row.isConnected||JSON.stringify(aiSnapshot())!==fingerprint)throw Error("The question changed. Generate a fresh proposal before applying.");
     if(!fields.some(f=>f.accept.checked&&!f.accept.disabled)&&key.value==="keep")throw Error("Select at least one change or explicitly choose an answer key.");
     const values=fields.map(f=>f.accept.checked&&!f.accept.disabled?f.value.value:f.before);
     const proposedKey=key.value==="keep"?original.correctIndex:Number(key.value);
     // Narrow wording changes may be applied to an otherwise incomplete draft.
     const valid=mode==="wording"?{...original,prompt:values[0].trim()}:
      validateQuestionEnhancement({prompt:values[0],options:values.slice(1),correctIndex:proposedKey},original.options.length);
     if(!valid.prompt||valid.prompt.length>2000)throw Error("Enter a valid question prompt.");
     if(fields[0].accept.checked&&!fields[0].accept.disabled){prompt.value=valid.prompt;prompt.dispatchEvent(new Event("input",{bubbles:true}));}
     [...options.children].forEach((line,index)=>{
      if(fields[index+1].accept.checked&&!fields[index+1].accept.disabled){
       const input=line.querySelector('input[type="text"]');input.value=valid.options[index];input.dispatchEvent(new Event("input",{bubbles:true}));
      }
      if((mode==="all"||mode==="key")&&key.value!=="keep"){
       const radio=line.querySelector('input[type="radio"]');radio.checked=index===valid.correctIndex;radio.dispatchEvent(new Event("input",{bubbles:true}));
      }
     });
     aiPanel.replaceChildren(choiceControl("p",{className:"text-sm text-emerald-800",textContent:"Selected changes applied to the editable draft. Save the assessment when you are satisfied."}));
    }catch(error){message.textContent=error?.message||"The proposal could not be applied.";}
   },true);
   const discard=actionButton("Discard proposal",()=>{aiPanel.hidden=true;aiPanel.replaceChildren();},true);
   const actions=choiceControl("div",{className:"flex flex-wrap gap-2"});actions.append(apply,discard);aiPanel.append(message,actions);
  }catch(error){if(editorDialog.open&&row.isConnected)aiPanel.replaceChildren(choiceControl("p",{className:"text-sm text-amber-900",textContent:error?.message||"AI unavailable. Your draft was not changed."}));}
  finally{aiButton.disabled=false;}
 }
 const supportPanel=choiceControl("details",{className:"rounded-lg border border-slate-200 p-3 mt-2",hidden:!choiceLearningSupportReady&&!question.learningSupport});
 supportPanel.dataset.learningSupportPanel="";
 const supportSummary=choiceControl("summary",{className:"cursor-pointer text-sm font-bold",textContent:"Hints & Feedback"});
 const supportBody=choiceControl("div",{className:"space-y-2 mt-2"});
 const supportInputs={},supportLabels={hint:"Hint",correctFeedback:"Correct-answer feedback",incorrectFeedback:"Incorrect-answer feedback"};
 for(const [key,maxLength] of Object.entries(SUPPORT_FIELDS)){
  const label=choiceControl("label",{className:"block text-sm font-semibold",textContent:supportLabels[key]});
  const control=choiceControl("textarea",{className:"tl-input",rows:2,maxLength,value:question.learningSupport?.[key]||""});
  control.setAttribute("aria-label",supportLabels[key]);label.append(control);supportBody.append(label);supportInputs[key]=control;
 }
 const enabled=choiceControl("input",{type:"checkbox",checked:question.learningSupport?.hintEnabled===true});
 const enableLabel=choiceControl("label",{className:"flex gap-2 items-center text-sm",textContent:"Allow students to reveal this hint when eligible"});enableLabel.prepend(enabled);
 const hintNote=choiceControl("p",{className:"text-xs text-slate-600"});
 function syncHintPolicy(){
  const eligible=["formative","assignment","practice"].includes(form.elements.assessmentType.value.trim().toLowerCase());
  enabled.disabled=!eligible||!choiceLearningSupportReady;
  hintNote.textContent=eligible?"Hints are optional and do not change points. Feedback appears after grade release.":"Hints are unavailable for this assessment type. Feedback appears after grade release.";
  supportPanel.hidden=!choiceLearningSupportReady&&!question.learningSupport;
 }
 row.syncHintPolicy=syncHintPolicy;syncHintPolicy();
 const snapshotSupport=()=>({...Object.fromEntries(Object.keys(SUPPORT_FIELDS).map(k=>[k,supportInputs[k].value])),hintEnabled:enabled.checked});
 row.snapshotRecovery=()=>({id:row.dataset.questionId,prompt:prompt.value,points:points.value,...promptEditor.snapshot(),learningSupport:snapshotSupport(),options:[...options.querySelectorAll("[data-option-id]")].map(line=>({id:line.dataset.optionId,text:line.querySelector('input[type="text"]').value,...line.snapshotOptionContent()})),...(multiple?{selectionMode:"multiple",correctOptionIds:[...options.querySelectorAll('input[type="checkbox"]:checked')].map(control=>control.closest("[data-option-id]").dataset.optionId)}:{correctOptionId:options.querySelector('input[type="radio"]:checked')?.closest("[data-option-id]")?.dataset.optionId||null})});
 row.readLearningSupport=()=>{
  const draft=snapshotSupport(),support=Object.fromEntries(Object.keys(SUPPORT_FIELDS).filter(k=>draft[k].trim()).map(k=>[k,draft[k].trim()]));
  if(support.hint&&draft.hintEnabled)support.hintEnabled=true;
  return Object.keys(support).length?{learningSupport:support}:{};
 };
 const proposals=choiceControl("div",{className:"space-y-2 mt-2",hidden:true});
 const generate=actionButton("Suggest hints & feedback with AI",()=>void (async()=>{
  if(pendingWrite||generate.disabled||!editorDialog.open||!choiceLearningSupportReady)return;
  const epoch=aiEditorEpoch;generate.disabled=true;
  try{
   const original=aiSnapshot(),before=snapshotSupport(),fingerprint=JSON.stringify([original,before]),lease=picker.scope.lease();
   aiPanelStatus(proposals,"Preparing learning support suggestions…");
   const response=await performScoped(schoolAIApi,"generate",{purpose:"assessment_learning_support",requestId:choiceId(),payload:learningSupportPayload(original,before)});
   if(!aiActionCurrent(epoch,lease)||!row.isConnected)return;
   if(JSON.stringify([aiSnapshot(),snapshotSupport()])!==fingerprint)throw Error("Question or feedback changed. Generate a fresh proposal.");
   const suggested=parseLearningSupportProposal(response),fields=[];
   aiPanelStatus(proposals,"Review and edit the proposed changes. Applying a hint does not enable it.");
   for(const [key,maxLength] of Object.entries(SUPPORT_FIELDS)){
    const changed=before[key]!==suggested[key],wrap=choiceControl("div",{className:"rounded-lg border p-2 space-y-1 "+(changed?"bg-amber-50 border-amber-300":"bg-white")});
    const accept=choiceControl("input",{type:"checkbox",checked:shouldPreselectLearningSupport(before[key],suggested[key])}),label=choiceControl("label",{className:"flex gap-2 items-center font-bold text-xs",textContent:supportLabels[key]+" · apply suggestion"});label.prepend(accept);
    const value=choiceControl("textarea",{className:"tl-input",rows:2,maxLength,value:suggested[key]});value.setAttribute("aria-label",supportLabels[key]+" AI proposal");
    value.addEventListener("input",()=>{accept.checked=true;wrap.classList.add("bg-amber-50","border-amber-300");});
    wrap.append(label,choiceControl("p",{className:"text-xs break-words",textContent:"Original: "+(before[key]||"(empty)")}),value);proposals.append(wrap);fields.push({key,accept,value});
   }
   const message=choiceControl("p",{className:"text-xs"});message.setAttribute("role","status");
   const apply=actionButton("Apply selected support",()=>{
    if(pendingWrite||!choiceLearningSupportReady)return;
    try{
     if(!aiActionCurrent(epoch,lease)||!row.isConnected||JSON.stringify([aiSnapshot(),snapshotSupport()])!==fingerprint)throw Error("Question or feedback changed. Generate a fresh proposal.");
     const valid=resolveReviewedLearningSupport(before,fields.map(f=>({key:f.key,selected:f.accept.checked,value:f.value.value})));
     for(const f of fields)if(f.accept.checked){supportInputs[f.key].value=valid[f.key];supportInputs[f.key].dispatchEvent(new Event("input",{bubbles:true}));}
     aiPanelStatus(proposals,"Selected support applied to the draft. Save to keep it.");
    }catch(error){message.textContent=error.message;}
   },true);
   const actions=choiceControl("div",{className:"flex flex-wrap gap-2"});actions.append(apply,actionButton("Discard",()=>{proposals.hidden=true;proposals.replaceChildren();},true));proposals.append(message,actions);
  }catch(error){if(epoch===aiEditorEpoch&&row.isConnected&&editorDialog.open)aiPanelStatus(proposals,error?.message||"AI unavailable. Original support retained.");}
  finally{generate.disabled=false;}
 })(),true);
 generate.hidden=multiple;aiMode.hidden=multiple;aiButton.hidden=multiple;
 supportBody.append(enableLabel,hintNote,generate,proposals);supportPanel.append(supportSummary,supportBody);
 tools.append(up,down,duplicate,aiMode,aiButton,remove);questionActions.append(pointsLabel,tools);
 questionPane.append(choiceControl("p",{className:"tl-choice-label",textContent:"Question"}),prompt,promptEditor.element,questionActions);
 const answerPane=choiceControl("div",{className:"tl-choice-answer-pane"});
 answerPane.append(choiceControl("p",{className:"tl-choice-label",textContent:multiple?"Answer options · select at least two correct answers":"Answer options · select the correct answer"}),options,add);
 const error=choiceControl("p",{className:"tl-choice-error",hidden:true});error.setAttribute("role","alert");error.id="choice-error-"+row.dataset.questionId;
 layout.append(questionPane,answerPane);row.append(title,layout,supportPanel,aiPanel,error);
 row.addEventListener("input",event=>{event.target.removeAttribute?.("aria-invalid");if(event.target.type==="radio"||event.target.type==="checkbox")row.querySelector(".tl-choice-answer-pane").removeAttribute("aria-invalid");});
 if(afterRow?.parentElement===host)host.insertBefore(row,afterRow.nextElementSibling);else host.append(row);
 for(const option of (question.options?.length?question.options:[{},{},{},{}]))appendOption(option);
 if(!deferTotal)updateChoiceTotal();
 return row;
}
function loadChoiceQuestions(questions=[]){
 const host=el("tl-choice-questions");
 if(!host)return;
 host.replaceChildren();questions.forEach(question=>appendChoiceQuestion(question,true));updateChoiceTotal();
}
function readChoiceQuestions(multiple=false){
 const rows=[...el("tl-choice-questions").children];
 if(rows.some(row=>(row.dataset.selectionMode==="multiple")!==multiple))throw Error("Question response mode does not match this draft. Review the answer keys before saving.");
 if(!rows.length)throw Error("Add at least one multiple-choice question.");
 let first=null,invalidCount=0;
 const questions=[];
 for(const [index,row] of rows.entries()){
  const errors=[],promptInput=row.querySelector("[data-choice-prompt]"),pointsInput=row.querySelector("[data-choice-points]");
  const prompt=promptInput.value.trim(),points=Number(pointsInput.value);
  const lines=[...row.querySelectorAll("[data-option-id]")],correct=row.querySelector('input[type="radio"]:checked');
  const correctOptionIds=multiple?lines.filter(line=>line.querySelector('input[type="checkbox"]')?.checked).map(line=>line.dataset.optionId):[];
  const error=row.querySelector(".tl-choice-error");
  row.querySelectorAll("[aria-invalid=true]").forEach(n=>n.removeAttribute("aria-invalid"));
  function invalid(control,message){control?.setAttribute("aria-invalid","true");errors.push(message);if(!first)first={row,control};}
  if(!prompt)invalid(promptInput,"Enter the question prompt.");
  if(!Number.isInteger(points)||points<1||points>100)invalid(pointsInput,"Enter whole points from 1 to 100.");
  const seen=new Set(),options=[];
  for(const [i,line] of lines.entries()){
   const control=line.querySelector('input[type="text"]'),text=control.value.trim(),letter=String.fromCharCode(65+i);
   if(!text)invalid(control,"Enter option "+letter+".");
   else if(seen.has(text.toLowerCase()))invalid(control,"Option "+letter+" duplicates another option.");
   seen.add(text.toLowerCase());
   let metadata={};try{metadata=line.readOptionContent();}catch(e){invalid(control,"Option "+letter+": "+e.message);}
   options.push({id:line.dataset.optionId,text,...metadata});
  }
  if(multiple?correctOptionIds.length<2:!correct){const pane=row.querySelector(".tl-choice-answer-pane");invalid(pane,multiple?"Select at least two correct answers.":"Select a correct answer.");if(first?.control===pane)first.control=row.querySelector(multiple?'input[type="checkbox"]':'input[type="radio"]');}
  let metadata={};try{metadata=row.readPromptContent();}catch(e){invalid(promptInput,e.message);}
  row.classList.toggle("tl-invalid",errors.length>0);
  error.hidden=!errors.length;error.textContent=errors.length?"Question "+(index+1)+": "+errors.join(" "):"";
  if(errors.length){invalidCount++;continue;}
  questions.push({id:row.dataset.questionId,prompt,points,options,...(multiple?{selectionMode:"multiple",correctOptionIds}:{correctOptionId:correct.closest("[data-option-id]").dataset.optionId}),...metadata,...row.readLearningSupport()});
 }
 if(first){first.row.scrollIntoView({block:"center"});first.control?.focus({preventScroll:true});throw Error(invalidCount+" question"+(invalidCount===1?" needs":"s need")+" attention. Correct the highlighted fields before saving.");}
 const rubric=questions.map((q,index)=>({name:"Question "+(index+1),points:q.points}));
 if(questions.reduce((sum,q)=>sum+q.points,0)>2000)throw Error("Total assessment points must not exceed 2,000. Adjust question weights.");
 if(new TextEncoder().encode(JSON.stringify({questions,rubric})).length>96*1024)throw Error("Assessment content is too large. Shorten prompts/options or divide it into separate assessments.");
 return questions;
}
function updateIdentificationTotal(){
 const rows=[...el("tl-identification-questions").children];
 el("tl-identification-total").textContent=rows.length+" question"+(rows.length===1?"":"s")+" · "+rows.reduce((sum,row)=>sum+Number(row.querySelector("[data-id-points]").value||0),0)+" points";
 rows.forEach((row,index)=>row.querySelector("legend").textContent="Question "+(index+1));
 syncQuestionJump(el("tl-identification-jump"),rows);
}
function appendIdentificationQuestion(question={}){
 const host=el("tl-identification-questions"),row=choiceControl("fieldset",{className:"tl-choice-row space-y-3 min-w-0"});
 row.dataset.questionId=question.id||choiceId();
 const heading=choiceControl("legend",{className:"text-sm font-bold"});
 const prompt=choiceControl("textarea",{className:"tl-input",rows:3,maxLength:2000,value:question.prompt||"",placeholder:"Enter the identification question"});
 const promptLabel=choiceControl("label",{className:"block text-sm font-bold",textContent:"Question"});promptLabel.append(prompt);
 const promptEditor=createAssessmentContentEditor(prompt,question,()=>choiceContentReady&&!pendingWrite);
 const points=choiceControl("input",{className:"tl-input",type:"number",min:"1",max:"100",step:"1",value:String(question.points??1)});points.dataset.idPoints="";points.setAttribute("aria-label","Question points");
 points.addEventListener("input",updateIdentificationTotal);
 const pointsLabel=choiceControl("label",{className:"tl-choice-points",textContent:"Points"});pointsLabel.append(points);
 const answers=choiceControl("div",{className:"space-y-2"});
 const add=actionButton("+ Add accepted answer",()=>{appendAnswer("");answers.lastElementChild?.querySelector("textarea").focus();},true);
 function refreshAnswers(){
  [...answers.children].forEach((line,index)=>{
   line.querySelector("textarea").setAttribute("aria-label","Accepted answer "+(index+1));
   line.querySelector("button").disabled=answers.children.length===1;
  });
  add.disabled=answers.children.length>=100;
 }
 function appendAnswer(value){
  if(answers.children.length>=100)return;
  const line=choiceControl("div",{className:"flex gap-2 items-start"});
  const input=choiceControl("textarea",{className:"tl-input min-w-0 flex-1",rows:1,maxLength:500,value,placeholder:"Accepted answer"});
  const remove=actionButton("Remove",()=>{if(answers.children.length>1){line.remove();refreshAnswers();}},true);
  line.append(input,remove);answers.append(line);refreshAnswers();
 }
 const caseControl=choiceControl("input",{type:"checkbox",checked:question.matching?.ignoreCase!==false});
 const spaceControl=choiceControl("input",{type:"checkbox",checked:question.matching?.normalizeWhitespace!==false});
 function setting(control,label){
  const wrap=choiceControl("label",{className:"flex gap-2 items-center text-sm font-semibold"});wrap.append(control,document.createTextNode(label));return wrap;
 }
 const settings=choiceControl("div",{className:"flex flex-wrap gap-3"});
 settings.append(setting(caseControl,"Ignore capitalization"),setting(spaceControl,"Normalize surrounding and repeated spaces"));
 const supportPanel=choiceControl("details",{className:"rounded-lg border border-slate-200 p-3",hidden:!choiceLearningSupportReady&&!question.learningSupport});
 const supportInputs={},supportLabels={hint:"Hint",correctFeedback:"Correct-answer feedback",incorrectFeedback:"Incorrect-answer feedback"};
 supportPanel.append(choiceControl("summary",{className:"cursor-pointer text-sm font-bold",textContent:"Hints & Feedback"}));
 const supportBody=choiceControl("div",{className:"mt-2 space-y-2"});
 for(const [key,maxLength] of Object.entries(SUPPORT_FIELDS)){
  const label=choiceControl("label",{className:"block text-sm font-semibold",textContent:supportLabels[key]});
  const input=choiceControl("textarea",{className:"tl-input",rows:2,maxLength,value:question.learningSupport?.[key]||""});
  input.setAttribute("aria-label",supportLabels[key]);label.append(input);supportBody.append(label);supportInputs[key]=input;
 }
 const hintEnabled=choiceControl("input",{type:"checkbox",checked:question.learningSupport?.hintEnabled===true});
 const hintNote=choiceControl("p",{className:"text-xs text-slate-600"});
 supportBody.append(setting(hintEnabled,"Allow eligible students to reveal this hint"),hintNote);supportPanel.append(supportBody);
 const supportSnapshot=()=>({...Object.fromEntries(Object.keys(SUPPORT_FIELDS).map(key=>[key,supportInputs[key].value])),hintEnabled:hintEnabled.checked});
 const matchingSnapshot=()=>({version:1,ignoreCase:caseControl.checked,normalizeWhitespace:spaceControl.checked});
 const acceptedSnapshot=()=>[...answers.querySelectorAll("textarea")].map(input=>input.value);
 row.snapshotRecovery=()=>({id:row.dataset.questionId,prompt:prompt.value,points:points.value,matching:matchingSnapshot(),acceptedAnswers:acceptedSnapshot(),learningSupport:supportSnapshot(),...promptEditor.snapshot()});
 row.syncHintPolicy=()=>{
  const eligible=["formative","assignment","practice"].includes(form.elements.assessmentType.value.trim().toLowerCase());
  hintEnabled.disabled=!eligible||!choiceLearningSupportReady;
  supportPanel.hidden=!choiceLearningSupportReady&&!question.learningSupport;
  hintNote.textContent=eligible?"Optional hints do not change points. Feedback is released with grades.":"Hints are unavailable for this assessment type. Feedback is released with grades.";
 };
 row.syncHintPolicy();
 const aiTools=choiceControl("div",{className:"flex flex-wrap items-center gap-2"});
 const aiMode=choiceControl("select",{className:"tl-input tl-choice-ai-mode"});aiMode.setAttribute("aria-label","Identification AI tool");
 for(const [value,label] of [["wording","Improve wording"],["answers","Suggest accepted answers"],["key","Verify answer key"],["quality","Quality inspection"],["support","Suggest hints & feedback"]])aiMode.add(new Option(label,value));
 const aiPanel=choiceControl("section",{className:"rounded-lg border border-indigo-200 bg-indigo-50 p-3 space-y-2",hidden:true});
 const aiButton=actionButton("Run AI tool",()=>void (async()=>{
  if(pendingWrite||aiButton.disabled||!identificationDraftReady||!editorDialog.open)return;
  const mode=aiMode.value,epoch=aiEditorEpoch;aiButton.disabled=true;
  const snapshot=()=>({prompt:prompt.value,acceptedAnswers:acceptedSnapshot(),matching:matchingSnapshot(),support:supportSnapshot(),points:points.value,assessmentType:form.elements.assessmentType.value,format:promptEditor.read()});
  try{
   if(mode==="support"&&!choiceLearningSupportReady)throw Error("Hint and feedback service is not available yet.");
   const original=snapshot(),fingerprint=JSON.stringify(original),lease=picker.scope.lease();
   if(Object.keys(original.format).length)throw Error("AI enhancement currently supports plain-text identification questions only.");
   aiPanelStatus(aiPanel,"Preparing a teacher-reviewed identification proposal…");
   const response=await performScoped(schoolAIApi,"generate",{purpose:"assessment_identification_"+mode,requestId:choiceId(),payload:identificationEnhancementPayload(original,mode)});
   const current=()=>aiActionCurrent(epoch,lease)&&row.isConnected&&form.elements.defaultSubmissionSource.value==="identification"&&JSON.stringify(snapshot())===fingerprint;
   if(!current())throw Error("The question changed. Request a fresh proposal.");
   const proposal=parseIdentificationProposal(response,mode,original.matching);
   aiPanelStatus(aiPanel,"Review AI suggestions. Nothing is saved or accepted automatically.");
   for(const finding of proposal.findings||[])aiPanel.append(choiceControl("p",{className:"rounded border bg-white p-2 text-sm break-words",textContent: finding}));
   if((mode==="quality"||mode==="key")&&!proposal.findings?.length)aiPanel.append(choiceControl("p",{className:"text-sm",textContent:"No issues suggested by AI. Teacher verification is still required."}));
   const fields=[];
   function field(label,before,after,maxLength,key){
    const changed=before!==after,wrap=choiceControl("div",{className:"rounded border p-2 space-y-1 "+(changed?"bg-amber-50 border-amber-300":"bg-white")});
    const accept=choiceControl("input",{type:"checkbox",checked:mode==="support"?shouldPreselectLearningSupport(before,after):changed&&mode!=="answers"&&mode!=="key"});
    const title=setting(accept,label+" · apply suggestion");
    const value=choiceControl("textarea",{className:"tl-input",rows:2,maxLength,value:after});value.setAttribute("aria-label",label+" proposal");
    value.addEventListener("input",()=>{accept.checked=true;wrap.classList.add("bg-amber-50","border-amber-300");});
    wrap.append(title,choiceControl("p",{className:"text-xs whitespace-pre-wrap break-words",textContent:"Original: "+(before||"(empty)")}),value);aiPanel.append(wrap);fields.push({key,accept,value});
   }
   if(mode==="wording")field("Question",original.prompt,proposal.prompt,2000,"prompt");
   if(mode==="support")for(const [key,max] of Object.entries(SUPPORT_FIELDS))field(supportLabels[key],original.support[key],proposal[key],max,key);
   if(mode==="answers"||mode==="key"){
    aiPanel.append(choiceControl("p",{className:"text-xs text-slate-600",textContent:"Select only factually equivalent answers. Existing answers are retained; remove any incorrect original manually after checking the findings."}));
    const existing=new Set(original.acceptedAnswers.filter(v=>v.trim()).map(v=>identificationMatchValue(v,original.matching)));
    for(const candidate of proposal.acceptedAnswers.filter(v=>!existing.has(identificationMatchValue(v,original.matching))))field("Additional accepted answer","",candidate,500,"answer");
    if(!fields.length)aiPanel.append(choiceControl("p",{className:"text-sm",textContent:"No new accepted answer candidates."}));
   }
   const message=choiceControl("p",{className:"text-xs"});message.setAttribute("role","status");
   const actions=choiceControl("div",{className:"flex flex-wrap gap-2"});
   if(fields.length)actions.append(actionButton("Apply selected changes",()=>{
    if(pendingWrite)return;
    try{
     if(!current())throw Error("The question changed. Generate a fresh proposal.");
     const chosen=fields.filter(f=>f.accept.checked);
     if(!chosen.length)throw Error("Select at least one change.");
     if(mode==="wording"){prompt.value=validateIdentificationProposal({prompt:chosen[0].value.value},mode).prompt;prompt.dispatchEvent(new Event("input",{bubbles:true}));}
     if(mode==="support"){
      const valid=resolveReviewedLearningSupport(original.support,chosen.map(f=>({key:f.key,selected:true,value:f.value.value})));
      for(const f of chosen){supportInputs[f.key].value=valid[f.key];supportInputs[f.key].dispatchEvent(new Event("input",{bubbles:true}));}
     }
     if(mode==="answers"||mode==="key"){
      const combined=validateIdentificationAcceptedAnswers([...original.acceptedAnswers.filter(v=>v.trim()),...chosen.map(f=>f.value.value)],original.matching);
      answers.replaceChildren();combined.forEach(appendAnswer);answers.querySelector("textarea")?.dispatchEvent(new Event("input",{bubbles:true}));
     }
     aiPanelStatus(aiPanel,"Selected changes applied to the private draft. Save when ready.");
    }catch(error){message.textContent=error.message;}
   },true));
   actions.append(actionButton("Discard",()=>{aiPanel.hidden=true;aiPanel.replaceChildren();},true));aiPanel.append(message,actions);
  }catch(error){if(epoch===aiEditorEpoch&&row.isConnected&&editorDialog.open)aiPanelStatus(aiPanel,error?.message||"AI unavailable. Draft unchanged.");}
  finally{aiButton.disabled=false;}
 })(),true);
 aiTools.append(aiMode,aiButton);
 const error=choiceControl("p",{className:"tl-choice-error",hidden:true});error.setAttribute("role","alert");
 const removeQuestion=actionButton("Remove question",()=>{if(pendingWrite)return;if((prompt.value||[...answers.querySelectorAll("textarea")].some(input=>input.value))&&!confirm("Remove this question from the private draft?"))return;row.remove();updateIdentificationTotal();},true);
 const actions=choiceControl("div",{className:"flex flex-wrap gap-2 items-center"});actions.append(pointsLabel,removeQuestion);
 row.append(heading,promptLabel,promptEditor.element,actions,choiceControl("p",{className:"text-sm font-bold",textContent:"Accepted answers · private key"}),answers,add,settings,choiceControl("p",{className:"text-xs text-slate-600",textContent:"Spelling, punctuation, units and internal word boundaries remain meaningful. Add valid alternatives explicitly."}),aiTools,supportPanel,aiPanel,error);
 for(const answer of question.acceptedAnswers?.length?question.acceptedAnswers:[""])appendAnswer(answer);
 row.readIdentification=()=>{
  const acceptedAnswers=[...answers.querySelectorAll("textarea")].map(input=>input.value);
  const matching={version:1,ignoreCase:caseControl.checked,normalizeWhitespace:spaceControl.checked};
  const canonical=text=>{let v=text.normalize("NFC");if(matching.normalizeWhitespace)v=v.replace(/[ \t\r\n]+/g," ").replace(/^ +| +$/g,"");return matching.ignoreCase?v.toLowerCase():v;};
  const count=Number(points.value);
  if(!prompt.value.trim())throw Error("Enter a question prompt.");
  if(!Number.isInteger(count)||count<1||count>100)throw Error("Enter whole points from 1 to 100.");
  if(acceptedAnswers.some(answer=>!answer.trim()))throw Error("Enter all accepted answers or remove the empty fields.");
  if(new Set(acceptedAnswers.map(canonical)).size!==acceptedAnswers.length)throw Error("Remove duplicate accepted answers under the selected matching rules.");
  const draft=supportSnapshot(),support=Object.fromEntries(Object.keys(SUPPORT_FIELDS).filter(k=>draft[k].trim()).map(k=>[k,draft[k].trim()]));
  if(support.hint&&draft.hintEnabled)support.hintEnabled=true;
  if(!choiceLearningSupportReady){
   const prior=question.learningSupport||{};
   if(Object.keys(SUPPORT_FIELDS).some(k=>(support[k]||"")!==(prior[k]||""))||Boolean(support.hintEnabled)!==Boolean(prior.hintEnabled))throw Error("Hint and feedback service is not available yet.");
  }
  return {id:row.dataset.questionId,prompt:prompt.value.trim(),points:count,matching,acceptedAnswers,...promptEditor.read(),...(Object.keys(support).length?{learningSupport:support}:{})};
 };
 row.showIdentificationError=message=>{error.hidden=!message;error.textContent=message;row.classList.toggle("tl-invalid",Boolean(message));};
 host.append(row);updateIdentificationTotal();return row;
}
function loadIdentificationQuestions(questions=[]){
 el("tl-identification-questions").replaceChildren();questions.forEach(appendIdentificationQuestion);updateIdentificationTotal();
}
function readIdentificationQuestions(){
 const rows=[...el("tl-identification-questions").children],questions=[];
 if(!rows.length)throw Error("Add at least one identification question.");
 let first=null;
 for(const row of rows){try{questions.push(row.readIdentification());row.showIdentificationError("");}catch(error){row.showIdentificationError(error.message);first??=row;}}
 if(first){first.scrollIntoView({block:"center"});throw Error("Correct the highlighted identification questions before saving.");}
 if(questions.reduce((sum,q)=>sum+q.points,0)>2000)throw Error("Total assessment points must not exceed 2,000.");
 const rubric=questions.map((q,index)=>({name:"Question "+(index+1),points:q.points}));
 if(new TextEncoder().encode(JSON.stringify({questions,rubric})).length>96*1024)throw Error("Assessment content exceeds the current storage budget.");
 return questions;
}
const matchingEditor=createMatchingEditor({host:el("tl-matching-groups"),total:el("tl-matching-total"),add:el("tl-matching-add"),locked:()=>pendingWrite});
function matchingSettings(){return {version:1,shuffleQuestions:form.elements.matchingShuffleQuestions.checked,shuffleChoices:form.elements.matchingShuffleChoices.checked};}
function loadMatchingDraft(groups=[],settings={}){matchingEditor.load(groups);form.elements.matchingShuffleQuestions.checked=settings?.shuffleQuestions===true;form.elements.matchingShuffleChoices.checked=settings?.shuffleChoices===true;}
function toggleChoiceEditor(){
 const multiple=form.elements.defaultSubmissionSource.value==="multiple_answer",choice=form.elements.defaultSubmissionSource.value==="multiple_choice"||multiple,identification=form.elements.defaultSubmissionSource.value==="identification";
 const host=el("tl-choice-editor"),identificationHost=el("tl-identification-editor");if(!host)return;
 const matching=form.elements.defaultSubmissionSource.value==="matching",matchingHost=el("tl-matching-editor");
 host.hidden=!choice;identificationHost.hidden=!identification;matchingHost.hidden=!matching;
 el("tl-choice-instructions").textContent=multiple?"Select at least two correct answers per question. Full points require the exact answer set. Private draft only; deployment is not available.":"Select one correct answer for each question using the check control. Points are calculated automatically. The answer key stays private.";
 for(const id of ["tl-ai-question-set","tl-ai-quality","tl-true-false-add"])el(id).hidden=multiple;
 if(matching&&!el("tl-matching-groups").children.length)matchingEditor.add();
 matchingHost.querySelectorAll("input,textarea,select,button").forEach(control=>{control.disabled=!matching;});
 if(matching){form.elements.personalizationMode.value="standard";togglePersonalizationFields();}
 identificationHost.querySelectorAll("input,textarea").forEach(control=>{control.disabled=!identification;});
 if(identification)for(const row of el("tl-identification-questions").children)row.syncHintPolicy?.();
 editorDialog?.classList.toggle("tl-choice-mode",choice||identification||matching);el("tl-choice-footer-total").hidden=!choice;el("tl-rubric-section").hidden=choice||identification||matching;el("tl-assessment-mode-section").hidden=choice||identification||matching;
 if(identification){form.elements.personalizationMode.value="standard";togglePersonalizationFields();if(!el("tl-identification-questions").children.length)appendIdentificationQuestion();}
 // Hidden numeric controls must not block the ordinary form's validation.
 host.querySelectorAll("input,textarea").forEach(control=>{control.disabled=!choice;});
 if(choice){
  form.elements.personalizationMode.value="standard";
  togglePersonalizationFields();
  if(!el("tl-choice-questions").children.length)appendChoiceQuestion();
  updateChoiceTotal();
 }
}
function toggleStudioProjectProfile(){
  const active=form.elements.defaultSubmissionSource?.value==="studio";
  const wrap=el("tl-studio-project-profile-wrap");
  if(wrap)wrap.hidden=!active;
  if(form.elements.studioProjectProfile)form.elements.studioProjectProfile.disabled=!active;
  toggleChoiceEditor();
}
function toggleManualOpening(){
  const deployForm=el("tl-deploy-form"),control=deployForm.elements.manualOpenRequired;
  const isStudio=deployForm.elements.submissionSource.value==="studio";
  el("tl-manual-exam-option").hidden=!isStudio;
  control.disabled=!isStudio;
  if(!isStudio)control.checked=false;
}
function togglePersonalizationFields(){
  const active=form.elements.personalizationMode?.value==="personalized";
  el("tl-personalization-fields").hidden=!active;
  // Variant capacity is calculated after class selection, not authored into the blueprint form.
}
async function sha256Text(value){
  const bytes=new TextEncoder().encode(String(value||""));
  const digest=await crypto.subtle.digest("SHA-256",bytes);
  return [...new Uint8Array(digest)].map(byte=>byte.toString(16).padStart(2,"0")).join("");
}
function renderPersonalizationState(){
  if(!personalizing||!personalizationState)return;
  const data=personalizationState,count=Number(data.count||0),target=Number(data.variantTarget||0),
    scoped=personalizingOfferings.length>0&&data.calculated===true,
    remaining=scoped?Math.max(0,target-count):0,
    existing=deployments.filter(task=>task.blueprintId===personalizing?.id).length;
  el("tl-personalization-status").textContent=scoped
    ?(data.ready?"Ready to deploy":"Private pool not ready")+" · "+count+" saved variants · "+target+
      " required for selected classes"+(remaining?" · "+remaining+" additional variants needed":data.poolActivated?" · no new variants needed":" · activate the existing pool")
    :count+" private variants already saved"+(existing?" · "+existing+" previous deployment(s) remain valid":"")+".";
  el("tl-personalization-roster-note").textContent=scoped
    ?"Current enrollment: "+Number(data.roster?.totalStudents||0)+" student(s) across "+personalizingOfferings.length+
      " class(es). Largest class: "+Number(data.roster?.largestClass||0)+
      ". Variants are unique within each class deployment; a minimum pool of 10 is supported."
    :(personalizing?.legacyImport?.assessmentId
        ?"The original Repository Management variants and completed student work remain in the historical assessment. They were not copied into this school pool. Open the historical assessment to review them; choose new classes in Deploy only if you are preparing a new assessment deployment."
        :"Choose classes and dates in Deploy first. Adminerva will calculate the necessary variant count. Existing student assignments and submitted work are not reset.");
  const host=el("tl-personalization-samples");host.replaceChildren();
  for(const sample of data.samples||[]){
    const article=document.createElement("article");article.className="rounded-lg border border-violet-200 bg-white p-3";
    const title=document.createElement("strong");title.textContent=sample.scenarioTitle||sample.variantId;
    const summary=document.createElement("p");summary.className="text-xs text-slate-600 mt-1";
    summary.textContent=sample.summary||"Saved personalized scenario.";
    article.append(title,summary);host.append(article);
  }
  if(!host.children.length){
    const empty=document.createElement("p");empty.className="text-xs text-violet-800";
    empty.textContent="No personalized variants imported for this blueprint revision yet.";host.append(empty);
  }
  el("tl-personalization-copy").disabled=!scoped||remaining===0;
  el("tl-personalization-import").disabled=!scoped||remaining===0;
  el("tl-personalization-activate").disabled=!scoped||data.ready||remaining>0;
}
let personalizingOfferings=[];
async function loadPersonalization(item,offeringIds=[],initialState=null){
  personalizing=item;personalizingOfferings=[...offeringIds];personalizationState=null;
  for(const id of ["tl-personalization-copy","tl-personalization-import","tl-personalization-activate"])el(id).disabled=true;
  el("tl-personalization-title").textContent=item.title+" · private to your teacher account";
  el("tl-personalization-status").textContent="Loading private pool status…";
  el("tl-personalization-response").value="";
  personalizationDialog.showModal();
  try{
    const state=initialState||await perform("personalization_status",{
      resourceId:item.id,...(personalizingOfferings.length?{offeringIds:personalizingOfferings}:{})
    });
    if(personalizing!==item||!personalizationDialog.open)return;
    personalizationState=state;renderPersonalizationState();syncDeploymentPersonalizationReview();
  }catch(error){
    if(personalizing===item&&personalizationDialog.open)el("tl-personalization-status").textContent=error?.message||"Personalization pool unavailable.";
  }
}
function openLifecycle(task,action){
  blueprintLifecycle=null;lifecycleTask=task;lifecycleAction=action;
  const dialog=el("tl-lifecycle-dialog"),form=el("tl-lifecycle-form"),
    deadlineField=el("tl-lifecycle-deadline-field");
  form.reset();form.elements.reason.required=true;form.elements.reason.parentElement.hidden=false;deadlineField.hidden=action!=="reopen";
  const labels={
    close:["Close assessment","Stops new first submissions. Existing teacher-requested revisions can still be resubmitted."],
    reopen:["Reopen assessment","Allows new submissions again. If the prior deadline passed, set a new deadline."],
    archive:["Archive assessment","Removes the task from active student assignment lists while preserving submissions and grades."],
    restore_archive:["Restore archived assessment","Restores the task to its prior active/closed lifecycle state."],
    cancel:["Cancel assessment","Allowed only when no submission, evidence, or grade history exists."]
  };
  el("tl-lifecycle-heading").textContent=labels[action]?.[0]||"Update deployment";
  const objective=["multiple_choice","identification","matching","multiple_answer"].includes(task.submissionSource);
  el("tl-lifecycle-help").textContent=objective&&action==="close"?"Ends the response window, including late submissions. Saved final responses and grades are preserved. Review answers and release scores in Results.":labels[action]?.[1]||"";
  el("tl-lifecycle-task").textContent=task.title+" · current state: "+(task.lifecycle||"active");
  if(action==="reopen"&&task.dueAt&&task.dueAt<=Date.now()){
    const next=new Date(Date.now()+24*60*60*1000);
    form.elements.newDueAt.value=localDateInput(next);
    form.elements.newDueAt.required=true;
  }else form.elements.newDueAt.required=false;
  dialog.showModal();
}
function openBlueprintLifecycle(item,action){
  if(pendingWrite||!item?.canShare||
     !(action==="restore"&&item.status==="archived"||
       action==="archive"&&item.status==="draft"))return;
  lifecycleTask=null;lifecycleAction=null;blueprintLifecycle={item,action};
  const dialog=el("tl-lifecycle-dialog"),form=el("tl-lifecycle-form");
  form.reset();form.elements.newDueAt.required=false;form.elements.reason.required=false;form.elements.reason.parentElement.hidden=true;
  el("tl-lifecycle-deadline-field").hidden=true;
  el("tl-lifecycle-heading").textContent=action==="restore"?"Restore archived blueprint":"Archive blueprint";
  el("tl-lifecycle-task").textContent=item.title+" · revision "+item.contentRevision;
  el("tl-lifecycle-help").textContent=action==="restore"?
    "Restore this reusable assessment as your private draft. Its rubric, variant pool, independent deployments and academic evidence stay unchanged. Sharing must be deliberate.":
    "Archive this reusable blueprint without deleting its original deployments, submitted evidence, rubric or grade history.";
  dialog.showModal();
}
function openDeploymentSettings(task){
  deploymentSettingsTask=task;
  const dialog=el("tl-deployment-settings-dialog"),form=el("tl-deployment-settings-form");
  form.reset();
  el("tl-deployment-settings-title").textContent=task.title+" · "+sourceLabel(task.submissionSource);
  if(task.opensAt)form.elements.opensAt.value=localDateInput(new Date(task.opensAt));
  if(task.dueAt)form.elements.dueAt.value=localDateInput(new Date(task.dueAt));
  form.elements.allowLateSubmissions.checked=task.allowLateSubmissions===true;
  const manual=el("tl-settings-manual-exam-option");
  manual.hidden=task.submissionSource!=="studio";
  form.elements.manualOpenRequired.disabled=task.submissionSource!=="studio";
  form.elements.manualOpenRequired.checked=task.manualOpenRequired===true;
  dialog.showModal();
}

let bulkSettingsTasks=[],bulkSettingsSucceeded=new Set(),bulkSettingsDialog=null;
function bulkSettingsModal(){
  if(bulkSettingsDialog)return bulkSettingsDialog;
  const host=el("schoolAssessmentStudioHost");
  const dialog=document.createElement("dialog");dialog.id="tl-bulk-settings-dialog";dialog.className="tl-dialog";
  dialog.setAttribute("aria-labelledby","tl-bulk-settings-heading");
  dialog.innerHTML=`
    <form id="tl-bulk-settings-form" class="tl-dialog-inner">
      <header class="bg-slate-800 px-5 py-5 text-white">
        <p class="text-[10px] font-extrabold uppercase tracking-widest text-cyan-300">Assessment group</p>
        <h2 id="tl-bulk-settings-heading" class="mt-1 text-xl font-extrabold">Bulk deployment settings</h2>
        <p id="tl-bulk-settings-subtitle" class="mt-1 text-sm text-slate-300"></p>
      </header>
      <div class="tl-dialog-body">
        <section class="tl-section">
          <h3 class="font-extrabold">1. Choose affected classes</h3>
          <p class="tl-muted mt-1">Each class retains its own assessment, evidence, grades, and revision. Uncheck classes you do not want to change.</p>
          <div id="tl-bulk-settings-classes" class="mt-3 grid gap-2"></div>
        </section>
        <section class="tl-section">
          <h3 class="font-extrabold">2. Select the settings to change</h3>
          <p class="tl-muted mt-1">Unchecked settings retain their existing value for each class.</p>
          <label class="tl-bulk-setting-field"><input type="checkbox" name="changeDates">
            <span class="font-bold">Opening and deadline</span></label>
          <div id="tl-bulk-dates" class="grid sm:grid-cols-2 gap-3 mt-2" hidden>
            <label class="text-sm font-bold">Opens at<input name="opensAt" class="tl-input" type="datetime-local"></label>
            <label class="text-sm font-bold">Deadline<input name="dueAt" class="tl-input" type="datetime-local"></label>
          </div>
          <label class="tl-bulk-setting-field"><input type="checkbox" name="changeLate">
            <span class="font-bold">Late submissions</span></label>
          <label id="tl-bulk-late" class="tl-bulk-setting-value" hidden><input type="checkbox" name="allowLateSubmissions"> Allow late submissions</label>
          <label class="tl-bulk-setting-field"><input type="checkbox" name="changeManual">
            <span class="font-bold">Teacher-controlled Studio sessions</span></label>
          <label id="tl-bulk-manual" class="tl-bulk-setting-value" hidden><input type="checkbox" name="manualOpenRequired"> Require teacher to open/close exam sessions</label>
          <p id="tl-bulk-manual-hint" class="tl-muted mt-2"></p>
          <label class="block text-sm font-bold mt-3">Reason for change
            <textarea name="reason" rows="3" class="tl-input" minlength="12" maxlength="1000" required placeholder="Explain why these class deployments are being updated."></textarea>
          </label>
        </section>
        <section class="tl-section">
          <h3 class="font-extrabold">3. Review changes before applying</h3>
          <div id="tl-bulk-settings-preview" class="mt-2 text-sm text-slate-700" aria-live="polite"></div>
          <p id="tl-bulk-settings-result" class="mt-3 text-sm text-slate-700" role="status" aria-live="polite"></p>
        </section>
      </div>
      <footer class="tl-dialog-footer">
        <button type="button" id="tl-bulk-settings-cancel" class="tl-action alt">Close</button>
        <button type="submit" id="tl-bulk-settings-save" class="tl-action">Apply to selected classes</button>
      </footer>
    </form>
  `;
  host.append(dialog);
  const form=dialog.querySelector("form");
  const update=()=>{
    const selected=bulkSettingsTasks.filter(task=>
      form.querySelector('input[data-task-id="'+CSS.escape(task.taskId)+'"]')?.checked&&!bulkSettingsSucceeded.has(task.taskId));
    const dates=form.elements.changeDates.checked;
    const late=form.elements.changeLate.checked;
    const manual=form.elements.changeManual.checked;
    el("tl-bulk-dates").hidden=!dates;
    el("tl-bulk-late").hidden=!late;
    el("tl-bulk-manual").hidden=!manual;
    const manualAllowed=selected.length>0&&selected.every(task=>task.submissionSource==="studio");
    form.elements.changeManual.disabled=!manualAllowed;
    if(!manualAllowed){form.elements.changeManual.checked=false;el("tl-bulk-manual").hidden=true;}
    el("tl-bulk-manual-hint").textContent=manualAllowed?
      "Only the teacher-control requirement changes; this does not open or close active sessions.":
      "Teacher control can be changed only when all selected classes use Adminerva Studio.";
    const preview=el("tl-bulk-settings-preview");preview.replaceChildren();
    const heading=document.createElement("p");heading.className="font-bold mb-2";
    heading.textContent=selected.length+" class"+(selected.length===1?"":"es")+" selected.";
    preview.append(heading);
    const actualChanges=dates||late||(manual&&manualAllowed);
    for(const task of selected){
      const line=document.createElement("p");line.className="tl-bulk-preview-line";
      const changes=[];
      if(dates)changes.push("Schedule: "+(task.opensAt?new Date(task.opensAt).toLocaleString():"not set")+
        " → "+(form.elements.opensAt.value||"choose opening")+", "+
        (task.dueAt?new Date(task.dueAt).toLocaleString():"not set")+" → "+(form.elements.dueAt.value||"choose deadline"));
      if(late)changes.push("Late: "+(task.allowLateSubmissions?"allowed":"not allowed")+
        " → "+(form.elements.allowLateSubmissions.checked?"allowed":"not allowed"));
      if(manual&&manualAllowed)changes.push("Teacher control: "+(task.manualOpenRequired?"on":"off")+
        " → "+(form.elements.manualOpenRequired.checked?"on":"off"));
      line.textContent=deploymentClassLabel(task)+" — "+(changes.join("; ")||"No changes selected");
      preview.append(line);
    }
    form.elements.opensAt.required=dates;
    form.elements.dueAt.required=dates;
    const button=el("tl-bulk-settings-save");
    button.disabled=pendingWrite||!selected.length||!actualChanges;
    button.textContent="Apply to "+selected.length+" class"+(selected.length===1?"":"es");
  };
  form.addEventListener("change",update);
  form.addEventListener("input",update);
  dialog.querySelector("#tl-bulk-settings-cancel").addEventListener("click",()=>{if(!pendingWrite)dialog.close();});
  dialog.addEventListener("cancel",event=>{if(pendingWrite)event.preventDefault();});
  form.addEventListener("submit",event=>{
    event.preventDefault();
    if(pendingWrite||!form.reportValidity())return;
    const selected=bulkSettingsTasks.filter(task=>
      form.querySelector('input[data-task-id="'+CSS.escape(task.taskId)+'"]')?.checked&&!bulkSettingsSucceeded.has(task.taskId));
    if(!selected.length)return;
    const dates=form.elements.changeDates.checked,late=form.elements.changeLate.checked,manual=form.elements.changeManual.checked;
    if(!dates&&!late&&!manual)return;
    const opensAt=dates?new Date(form.elements.opensAt.value):null;
    const dueAt=dates?new Date(form.elements.dueAt.value):null;
    if(dates&&(!Number.isFinite(opensAt.getTime())||!Number.isFinite(dueAt.getTime())||dueAt<=opensAt)){
      el("tl-bulk-settings-result").textContent="Choose a valid opening time and later deadline.";return;
    }
    const reason=String(form.elements.reason.value||"").trim();
    if(reason.length<12){el("tl-bulk-settings-result").textContent="Provide at least 12 characters explaining the change.";return;}
    if(!confirm("Apply these audited settings to "+selected.length+" independent class deployments? Each class is updated separately."))return;
    void (async()=>{
      pendingWrite=true;const button=el("tl-bulk-settings-save");
      const result=el("tl-bulk-settings-result");const failures=[];let completed=0;
      for(const input of form.querySelectorAll("input,textarea,button"))input.disabled=true;
      try{
        for(const task of selected){
          result.textContent="Updating "+(completed+failures.length+1)+" of "+selected.length+": "+deploymentClassLabel(task)+"…";
          try{
            const originalOpens=new Date(task.opensAt),originalDue=new Date(task.dueAt);
            if(!dates&&(!Number.isFinite(originalOpens.getTime())||!Number.isFinite(originalDue.getTime())))
              throw new Error("Original schedule unavailable; edit this class individually.");
            const details={
              taskId:task.taskId,expectedRevision:task.revision||1,
              opensAt:dates?opensAt.toISOString():originalOpens.toISOString(),
              dueAt:dates?dueAt.toISOString():originalDue.toISOString(),
              allowLateSubmissions:late?form.elements.allowLateSubmissions.checked:task.allowLateSubmissions===true,
              manualOpenRequired:manual?form.elements.manualOpenRequired.checked:task.manualOpenRequired===true,
              reason
            };
            await performScoped(scopedAssessmentApi,"update_settings",details);
            bulkSettingsSucceeded.add(task.taskId);completed++;
            const selection=form.querySelector('input[data-task-id="'+CSS.escape(task.taskId)+'"]');
            if(selection){selection.checked=false;selection.disabled=true;}
          }catch(error){failures.push(deploymentClassLabel(task)+": "+(error?.message||"Could not save"));}
        }
        result.textContent="Updated "+completed+" of "+selected.length+" classes."+
          (failures.length?" Failed: "+failures.join(" | ")+". Unchanged classes can be retried.":" All selected settings saved.");
        // Refresh source revisions before permitting a retry; never send stale revision IDs.
        try{
          const refreshed=await performScoped(scopedAssessmentApi,"list_teacher");
          deployments=refreshed.assessments||[];
          const byId=new Map(deployments.map(task=>[task.taskId,task]));
          bulkSettingsTasks=bulkSettingsTasks.map(task=>byId.get(task.taskId)||task);
          render();
        }catch(error){
          result.textContent+=" Refresh Deployed Tasks before retrying; current class revisions could not be verified.";
          button.disabled=true;
          return;
        }
        if(!failures.length){dialog.close();say("Bulk deployment settings updated for "+completed+" classes.");}
      }finally{
        pendingWrite=false;
        for(const input of form.querySelectorAll("input,textarea,button"))input.disabled=false;
        update();
      }
    })();
  });
  bulkSettingsDialog=dialog;
  return dialog;
}
function openBulkDeploymentSettings(tasks){
  if(pendingWrite||!tasks.length)return;
  bulkSettingsTasks=tasks.filter(task=>["active","closed"].includes(task.lifecycle||"active"));
  bulkSettingsSucceeded.clear();
  const dialog=bulkSettingsModal(),form=dialog.querySelector("form");
  form.reset();
  el("tl-bulk-settings-subtitle").textContent=tasks[0].title+" · "+bulkSettingsTasks.length+" eligible classes";
  const classes=el("tl-bulk-settings-classes");classes.replaceChildren();
  for(const task of bulkSettingsTasks){
    const label=document.createElement("label");label.className="tl-bulk-class-select";
    const input=document.createElement("input");input.type="checkbox";input.checked=true;
    input.dataset.taskId=task.taskId;
    const desc=document.createElement("span");desc.textContent=deploymentClassLabel(task)+
      " · "+(task.published?"Published":"Private")+" · Revision "+(task.revision||1);
    label.append(input,desc);classes.append(label);
  }
  el("tl-bulk-settings-result").textContent="";
  form.elements.changeManual.disabled=false;
  const first=bulkSettingsTasks[0];
  if(first){
    if(first.opensAt)form.elements.opensAt.value=localDateInput(new Date(first.opensAt));
    if(first.dueAt)form.elements.dueAt.value=localDateInput(new Date(first.dueAt));
    form.elements.allowLateSubmissions.checked=first.allowLateSubmissions===true;
    form.elements.manualOpenRequired.checked=first.manualOpenRequired===true;
  }
  dialog.showModal();
  form.dispatchEvent(new Event("change"));
}
function choiceSettingsLabel(settings){return "Question order: "+(settings?.shuffleQuestions?"shuffled per student":"as authored")+" · Choice order: "+(settings?.shuffleChoices?"shuffled per student":"as authored");}
// Presentation only: authorized teacher data remains in this private workspace.
function setPreviewAnswerKeyVisible(visible){
 const toggle=el("tl-preview-key-toggle"),list=el("tl-preview-rubric");
 const show=visible===true&&!toggle.hidden;
 for(const marker of list.querySelectorAll("[data-preview-key]"))marker.hidden=!show;
 list.hidden=toggle.dataset.interactive==="true"&&!show;
 toggle.setAttribute("aria-expanded",String(show));
 toggle.textContent=show?"Hide teacher answer key":"Show teacher answer key";
}
function showPreview(item){
  el("tl-preview-heading").textContent=item.title;
  el("tl-preview-meta").textContent=(item.subject||"General")+" · "+(item.assessmentType||"Assessment")+" · "+sourceLabel(item.defaultSubmissionSource||"text")+
    (item.defaultSubmissionSource==="studio"?" · "+studioProfileLabel(item.studioProjectProfile):"")+
    " · "+(item.canShare?"Owned by you":"Shared by teacher "+item.ownerUid.slice(0,8))+" · "+item.visibility;
  el("tl-preview-description").textContent=item.description||"No description provided.";
  el("tl-preview-instructions").textContent=item.instructions||"No instructions provided.";
  const rubric=el("tl-preview-rubric");rubric.replaceChildren();
  const objective=["multiple_choice","identification","matching","multiple_answer"].includes(item.defaultSubmissionSource);
  const interactive=["matching","multiple_answer"].includes(item.defaultSubmissionSource);
  const keyToggle=el("tl-preview-key-toggle");keyToggle.hidden=!objective;keyToggle.dataset.interactive=String(interactive);
  el("tl-preview-rubric-title").textContent=interactive?"Teacher answer key":objective?"Questions":"Rubric";
  if(!item.rubric?.length){
    const li=document.createElement("li");li.textContent="No rubric criteria in this blueprint.";rubric.append(li);
  }else if(["multiple_choice","multiple_answer"].includes(item.defaultSubmissionSource)){
    for(const question of (item.multipleAnswerQuestions||item.multipleChoiceQuestions||[])){
      const li=document.createElement("li");li.className="mb-3 break-words";
      const prompt=document.createElement("p");prompt.className="font-bold";renderAssessmentContent(prompt,question.prompt,question);prompt.append(document.createTextNode(" · "+question.points+" pt(s)"));li.append(prompt);
      for(const [index,option] of question.options.entries()){
        const line=document.createElement("p");line.textContent=String.fromCharCode(65+index)+". ";renderAssessmentContent(line,option.text,option);
        if(option.id===question.correctOptionId||question.correctOptionIds?.includes(option.id)){const marker=choiceControl("span",{className:"ml-2 font-bold text-emerald-800",textContent:" · Correct",hidden:true});marker.dataset.previewKey="";line.append(marker);}
        li.append(line);
      }
      rubric.append(li);
    }
  }else if(item.defaultSubmissionSource==="identification"){
    for(const question of item.identificationQuestions||[]){const li=choiceControl("li",{className:"mb-3 break-words"}),prompt=choiceControl("p",{className:"font-bold"});renderAssessmentContent(prompt,question.prompt,question);li.append(prompt,choiceControl("p",{textContent:question.points+" points"}));for(const answer of question.acceptedAnswers){const marker=choiceControl("p",{textContent:"Accepted · "+answer,hidden:true});marker.dataset.previewKey="";li.append(marker);}rubric.append(li);}
  }else if(item.defaultSubmissionSource==="matching"){
    for(const group of item.matchingGroups||[]){
      const li=choiceControl("li",{className:"mb-3 break-words"});li.append(choiceControl("p",{className:"font-bold",textContent:group.prompt}),choiceControl("p",{textContent:group.allowReuse?"Options may repeat":"Use each option once"}));
      for(const pair of group.pairs)li.append(choiceControl("p",{textContent:pair.prompt+" → "+(group.options.find(o=>o.id===pair.correctOptionId)?.text||"Missing answer")+" · "+pair.points+" pt(s)"}));
      rubric.append(li);
    }
  }else for(const criterion of item.rubric){
    const li=document.createElement("li");li.textContent=criterion.name+" · "+criterion.points+" points";
    rubric.append(li);
  }
  el("tl-preview-personalization").textContent=["multiple_choice","multiple_answer"].includes(item.defaultSubmissionSource)?choiceSettingsLabel(item.choiceSettings):personalized(item)
    ?"Personalized Studio assessment · variant count calculated when deployment classes are selected. Private prompts/evaluator notes are not included in shared previews."
    :"Standard assessment · one task for the class.";
  const matchingPreview=el("tl-preview-matching"),matchingHost=el("tl-preview-matching-response");
  matchingHost.replaceChildren();matchingPreview.hidden=!interactive;
  if(interactive){try{
    if(item.defaultSubmissionSource==="multiple_answer")createMultipleAnswerResponse(matchingHost,publicMultipleAnswerPreview(item.multipleAnswerQuestions));
    else createMatchingResponse(matchingHost,publicMatchingPreview(item.matchingGroups));
  }catch(error){matchingHost.textContent="Preview unavailable: "+error.message;}}
  setPreviewAnswerKeyVisible(false);
  previewDialog.showModal();
}

let deploymentOfferingNames=new Map();
function deploymentClassLabel(task){
  const saved=[task.subjectName,task.sectionName].filter(Boolean).join(" · ");
  const known=deploymentOfferingNames.get(task.offeringId);
  return saved||known||("Class offering · "+String(task.offeringId||task.taskId||"unknown"));
}
function deployedActionLink(label,href,primary=false){
  const link=document.createElement("a");
  link.className="tl-action"+(primary?"":" alt");link.href=href;link.textContent=label;
  return link;
}
function openCurriculumAlignment(task){
 if(alignmentEditor?.hasUnsaved()&&!confirm("Discard unsaved curriculum mapping?"))return;
 alignmentEditor?.dispose();alignmentEditor=null;
 if(!alignmentDialog){
  alignmentDialog=document.createElement("dialog");alignmentDialog.className="w-[min(94vw,48rem)] max-h-[90vh] overflow-auto rounded-xl p-4 border shadow-lg";
  const close=actionButton("Close",()=>{if(!alignmentEditor?.hasUnsaved()||confirm("Discard unsaved mapping changes?"))alignmentDialog.close();},true);
  const body=document.createElement("div");body.className="space-y-3 mt-3";body.dataset.alignmentHost="true";
  alignmentDialog.append(close,body);document.body.append(alignmentDialog);
  alignmentDialog.addEventListener("cancel",event=>{if(alignmentEditor?.hasUnsaved()&&!confirm("Discard unsaved mapping changes?"))event.preventDefault();});
  alignmentDialog.addEventListener("close",()=>{alignmentEditor?.dispose();alignmentEditor=null;});
 }
 const lease=picker.scope.lease(),current=()=>{try{return alignmentDialog.open&&auth.currentUser?.uid===lease.uid&&picker.scope.assertLease(lease);}catch{return false;}};
 if(!alignmentDialog.open)alignmentDialog.showModal();
 alignmentEditor=mountAssessmentAlignment({host:alignmentDialog.querySelector("[data-alignment-host]"),taskId:task.taskId,isCurrent:current,call:async(action,fields)=>{if(!current())throw Error("School context changed.");const result=(await curriculumApi({...fields,action,schoolId:lease.schoolId})).data;if(!current())throw Error("School context changed.");return result;}});
}
function deploymentClassRow(task){
  const lifecycle=task.lifecycle||"active";
  const row=document.createElement("article");row.className="tl-deploy-class";row.dataset.deploymentTask=task.taskId;row.tabIndex=-1;
  const main=document.createElement("div");main.className="tl-deploy-class-main";
  const info=document.createElement("div");info.className="tl-deploy-class-info";
  const name=document.createElement("h4");name.className="font-extrabold text-slate-900";
  name.textContent=deploymentClassLabel(task);
  const meta=document.createElement("p");meta.className="tl-muted";
  const manualState=task.manualAccessState==="open"?"Exam open":
    ["closing","closed","held"].includes(task.manualAccessState)?"Exam closed":"Awaiting teacher";
  const due=task.dueAt?new Date(task.dueAt):null;
  const dueLabel=due&&Number.isFinite(due.getTime())?due.toLocaleString():"Not scheduled";
  meta.textContent=(task.published?"Published":"Private")+" · "+
    (lifecycle==="active"?"Active":lifecycle)+" · Due "+dueLabel+
    (task.manualOpenRequired?" · "+manualState:"")+
    (task.allowLateSubmissions?" · Late allowed":"")+(task.choiceResultsReleased?" · Results released; responses final":"");
  info.append(name,meta);
  if(task.submissionSource==="multiple_answer"&&!task.published)info.append(choiceControl("p",{className:"tl-muted",textContent:"Prepared privately · student publication not enabled"}));
  if(["multiple_choice","multiple_answer"].includes(task.submissionSource)){const ordering=document.createElement("p");ordering.className="tl-muted";ordering.textContent=choiceSettingsLabel(task.choiceSettings);info.append(ordering);}
  const quick=document.createElement("div");quick.className="tl-deploy-quick";
  if(lifecycle!=="cancelled"&&(task.submissionSource!=="multiple_answer"||task.published)){
    quick.append(deployedActionLink("Review & Grade",
      "school-gradebook.html?view=review&task="+encodeURIComponent(task.taskId),true));
    if(["multiple_choice","identification","matching","multiple_answer"].includes(task.submissionSource))quick.append(deployedActionLink("Results","school-gradebook.html?view=results&task="+encodeURIComponent(task.taskId),true));
  }
  if(["active","closed"].includes(lifecycle)&&(task.submissionSource!=="matching"||task.published||matchingDeploymentReady)&&(task.submissionSource!=="multiple_answer"||task.published)){
    quick.append(actionButton(task.published?"Unpublish":"Publish",
      ()=>void setPublication(task,!task.published),!task.published));
  }
  if(lifecycle==="active"&&task.published&&task.manualOpenRequired&&task.submissionSource==="studio"){
    const isOpen=task.manualAccessState==="open";
    const finalSaving=["closed","closing"].includes(task.manualAccessState)&&
      Number(task.manualCloseGraceUntil||0)>Date.now();
    const control=actionButton(isOpen?"Close exam":finalSaving?"Finalizing saves…":"Open exam",
      ()=>void setExamOpening(task,!isOpen),isOpen);
    control.disabled=finalSaving;
    if(finalSaving)control.title="Previous session's final cloud checkpoints are still being accepted.";
    quick.append(control);
  }
  const objective=["multiple_choice","identification","matching","multiple_answer"].includes(task.submissionSource);
  if(objective&&task.published&&lifecycle==="active"&&!task.choiceResultsReleased){
    quick.append(actionButton("Close responses",()=>openLifecycle(task,"close"),true));
  }
  main.append(info,quick);
  const more=document.createElement("details");more.className="tl-deploy-class-more";
  const summary=document.createElement("summary");
  summary.textContent="More actions";
  more.append(summary);
  const extra=document.createElement("div");extra.className="tl-deploy-more-actions";
  if(lifecycle!=="cancelled"){
    if(task.offeringId&&task.taskId)
      extra.append(deployedActionLink("Add to Class Record",
        "class-record.html?"+new URLSearchParams({
          offering:task.offeringId,assessment:task.taskId,source:"school"
        }).toString()));
    extra.append(actionButton("Curriculum alignment",()=>openCurriculumAlignment(task),true));
    if(!task.choiceResultsReleased)extra.append(actionButton("Deployment settings",()=>openDeploymentSettings(task),true));
  }
  if(task.submissionSource==="studio"&&Number(task.manualSessionEpoch||0)>0)
    extra.append(actionButton("Class save history",()=>void showExamCloseReport(task),true));
  if(lifecycle==="active"){
    if(!objective||!task.published||task.choiceResultsReleased)extra.append(actionButton("Close assessment",()=>openLifecycle(task,"close"),true));
    extra.append(actionButton("Archive",()=>openLifecycle(task,"archive"),true));
    extra.append(actionButton("Cancel assessment",()=>openLifecycle(task,"cancel"),true));
  }else if(lifecycle==="closed"){
    if(!task.choiceResultsReleased)extra.append(actionButton("Reopen assessment",()=>openLifecycle(task,"reopen"),true));
    extra.append(actionButton("Archive",()=>openLifecycle(task,"archive"),true));
    extra.append(actionButton("Cancel assessment",()=>openLifecycle(task,"cancel"),true));
  }else if(lifecycle==="archived"){
    extra.append(actionButton("Restore",()=>openLifecycle(task,"restore_archive"),true));
  }
  const context=document.createElement("p");context.className="tl-muted";
  const handedOver=task.ownerUid&&task.reviewerUid&&task.ownerUid!==task.reviewerUid;
  context.textContent="Response: "+sourceLabel(task.submissionSource)+
    (task.submissionSource==="studio"?" · "+studioProfileLabel(task.studioProjectProfile):"")+
    " · Revision "+(task.revision||1)+
    (handedOver?" · Review responsibility transferred; blueprint ownership retained.":"");
  more.append(extra,context);
  if(lifecycle==="active"&&task.published&&task.manualOpenRequired&&task.submissionSource==="studio"){
    const readiness=document.createElement("p");readiness.className="tl-muted";readiness.setAttribute("role","status");
    const preparation=document.createElement("section");preparation.hidden=true;preparation.className="space-y-3 rounded-xl border border-slate-300 p-3";preparation.setAttribute("aria-label","Exam Integrity and Companion");
    function renderPreparation(result){
      preparation.replaceChildren();preparation.hidden=false;
      const info=result.preparation;
      if(!info){preparation.hidden=true;return;}
      const heading=document.createElement("strong");heading.className="text-sm";heading.textContent="Exam Integrity · session "+info.targetEpoch;preparation.append(heading);
      const gates=result.releaseReadiness;
      if(gates?.monitoringActive===false){
        const readinessStates={"pilot-disabled":"Readiness pilot is not enabled for this school.","notice-required":"Prepare the approved informational notice before testing readiness.","waiting-session":"Notice prepared; open the test session to check readiness.","eligible-clients-only":"Eligible native clients may request a short readiness-only connection.","stopped":"Readiness connections stopped for this session."};
        const pilotState=Object.hasOwn(readinessStates,gates.connectionPilotState)?readinessStates[gates.connectionPilotState]:"Readiness pilot status unavailable.";
        const state=document.createElement("p");state.className="tl-muted";state.textContent=(gates.informationalNoticePrepared?"Informational notice ready.":"Informational notice not prepared.")+" "+pilotState+" Monitoring is off. Readiness grants are not live presence or cheating evidence. Use Class save history for confirmed code checkpoints.";preparation.append(state);
        const grants=gates.connectionGrantSummary;
        const overview=document.createElement("dl");overview.className="grid grid-cols-1 sm:grid-cols-2 gap-2";
        const addStatus=(label,value)=>{
          const card=document.createElement("div");card.className="min-w-0 rounded-lg border border-slate-300 p-2";
          const title=document.createElement("dt");title.className="tl-muted";title.textContent=label;
          const detail=document.createElement("dd");detail.className="text-sm font-semibold break-words";detail.textContent=value;
          card.append(title,detail);overview.append(card);
        };
        addStatus("Exam access",result.session.open?"Open":"Not open");
        addStatus("School notice",gates.informationalNoticePrepared?"Prepared · informational only":"Not prepared");
        addStatus("Observation","Off");
        addStatus("Incident review","Not available · no observation data");
        preparation.append(overview);
        const planning=gates.observationPlanning;
        if(planning?.observationAuthorized===false&&Number.isSafeInteger(planning.draftRevision)&&planning.draftRevision>0&&
          ["none","in_app_status"].includes(planning.proposedProfile)&&planning.safeguardsTotal===4&&
          Number.isSafeInteger(planning.safeguardsAddressed)&&planning.safeguardsAddressed>=0&&planning.safeguardsAddressed<=4){
          const summary=document.createElement("p");summary.className="tl-muted";
          summary.textContent="School draft revision "+planning.draftRevision+" · "+(planning.proposedProfile==="in_app_status"?"Proposed in-app signals":"No observation proposed")+
            " · "+planning.safeguardsAddressed+" of 4 planning items addressed. Draft only; not institutional authorization, consent or this session's policy.";
          preparation.append(summary);
        }
        if(grants?.state==="snapshot"&&Number.isSafeInteger(grants.unexpiredGrants)&&grants.unexpiredGrants>=0&&Number.isSafeInteger(grants.checkedAtMs)&&grants.checkedAtMs>0&&grants.checkedAtMs<=8640000000000000){
          const count=document.createElement("p");count.className="tl-muted";count.textContent=grants.unexpiredGrants+" unexpired readiness grant"+(grants.unexpiredGrants===1?"":"s")+" at "+new Date(grants.checkedAtMs).toLocaleString()+". Snapshot only; grants expire within 60 seconds. Not live attendance, device presence, monitoring or cheating evidence. Refresh readiness for a new snapshot.";preparation.append(count);
        }else if(grants?.state==="unavailable"){const unavailable=document.createElement("p");unavailable.className="tl-muted";unavailable.textContent="Readiness grant summary unavailable for this class. Exam controls and saving are unchanged.";preparation.append(unavailable);}
        if(gates.canStopConnectionPilot===true&&result.session.open){
          const stop=actionButton("Stop Companion connections for this session",async()=>{
            if(pendingWrite||stop.disabled||!row.isConnected)return;
            stop.disabled=true;check.disabled=true;pendingWrite=true;
            try{
              const stopped=await performScoped(scopedAssessmentApi,"exam_companion_stop_session",{taskId:task.taskId,offeringId:task.offeringId,examRole:"teacher",expectedSessionEpoch:result.session.sessionEpoch});
              if(row.isConnected&&stopped?.connectionPilotStopped===true&&stopped.session?.taskId===task.taskId&&stopped.session.offeringId===task.offeringId&&stopped.session.sessionEpoch===result.session.sessionEpoch){renderPreparation({...result,releaseReadiness:{...gates,connectionPilotStopped:true,connectionPilotState:"stopped",canStopConnectionPilot:false,connectionGrantSummary:undefined}});readiness.textContent="Companion connections stopped for this session. Exam access and saving are unchanged.";}
              else if(row.isConnected)readiness.textContent="Stop could not be confirmed. Refresh readiness.";
            }catch(error){if(row.isConnected)readiness.textContent=error?.message||"Stop could not be confirmed. Refresh readiness.";}
            finally{pendingWrite=false;check.disabled=false;stop.disabled=false;}
          },true);preparation.append(stop);
        }
      }
      const candidate=info.candidate||info.prepared;
      const detail=document.createElement("p");detail.className="tl-muted";detail.textContent=info.canPrepare?(info.prepared?"Review the replacement notice. The earlier preparation stays in history.":"Review the school notice before preparing the next session.")+" Monitoring stays off.":info.prepared?"Prepared revision "+info.prepared.draftRevision+(info.prepared.approvedNotice?" · approved informational notice":" · teacher-only draft or withdrawn approval"):"No saved notice was prepared. Monitoring is off.";preparation.append(detail);
      if(candidate){
        const notice=document.createElement("p");notice.className="tl-muted";notice.style.whiteSpace="pre-wrap";notice.style.overflowWrap="anywhere";notice.textContent=candidate.notice;preparation.append(notice);
        const approval=document.createElement("p");approval.className="tl-muted";approval.textContent=candidate.approvedNotice?"Approved for informational display only.":"Unapproved draft — not visible to students.";preparation.append(approval);
        const retention=document.createElement("p");retention.className="tl-muted";retention.textContent="Proposed retention: "+candidate.retentionDays+" days · not enforced.";preparation.append(retention);
      }
      if(info.canPrepare&&candidate){
        const prepare=actionButton(info.prepared?"Correct preparation":"Prepare notice for next session",async()=>{
          if(pendingWrite||prepare.disabled||!row.isConnected)return;
          prepare.disabled=true;check.disabled=true;pendingWrite=true;
          try{
            const saved=await performScoped(scopedAssessmentApi,"exam_integrity_prepare_notice",{
              taskId:task.taskId,offeringId:task.offeringId,examRole:"teacher",expectedSessionEpoch:info.targetEpoch,
              expectedAssessmentRevision:info.assessmentRevision,expectedDraftRevision:candidate.draftRevision,expectedPreparationRevision:info.preparationRevision
            });
            if(row.isConnected&&saved?.session?.taskId===task.taskId&&saved.session.offeringId===task.offeringId&&saved.monitoringActive===false&&saved.preparation?.prepared){renderPreparation(saved);readiness.textContent="Notice preparation saved. Monitoring remains off.";}
            else if(row.isConnected)readiness.textContent="Preparation could not be confirmed. Refresh readiness.";
          }catch(error){if(row.isConnected)readiness.textContent=(error?.message||"Draft not prepared.")+" Refresh readiness before retrying.";}
          finally{pendingWrite=false;check.disabled=false;prepare.disabled=false;}
        },true);preparation.append(prepare);
      }
    }
    const check=actionButton("Check integrity readiness",async()=>{
      if(check.disabled||pendingWrite)return;
      preparation.hidden=true;preparation.replaceChildren();
      check.disabled=true;readiness.textContent="Checking current class session…";
      try{
        const result=await performScoped(scopedAssessmentApi,"exam_integrity_status",{
          taskId:task.taskId,offeringId:task.offeringId,examRole:"teacher"
        });
        if(!row.isConnected)return;
        if(result?.session?.taskId!==task.taskId||result.session.offeringId!==task.offeringId||result.monitoringActive!==false)
          throw Error("Integrity readiness could not be verified.");
        readiness.textContent=(result.session.open?"Open session "+result.session.sessionEpoch:"No open session")+" · Monitoring off; see Companion readiness below.";
        renderPreparation(result);
      }catch(error){if(row.isConnected)readiness.textContent="Integrity readiness unavailable. Exam controls and saving are unchanged.";}
      finally{check.disabled=false;}
    },true);
    extra.append(check);more.append(readiness,preparation);
  }
  row.append(main,more);return row;
}
function renderDeployedTasks(){
  if(finalSaveRefreshTimer){clearTimeout(finalSaveRefreshTimer);finalSaveRefreshTimer=null;}
  const current=deployments.filter(task=>task.lifecycle!=="archived"&&task.lifecycle!=="cancelled");
  const historic=deployments.filter(task=>task.lifecycle==="archived"||task.lifecycle==="cancelled");
  const summary=document.createElement("div");summary.className="tl-deploy-overview";
  const title=document.createElement("h3");title.textContent="Class deployments";
  const count=document.createElement("p");count.className="tl-muted";
  count.textContent=current.length+" current class deployment"+(current.length===1?"":"s")+
    " · "+current.filter(task=>task.published).length+" published · "+
    current.filter(task=>!task.published).length+" private";
  summary.append(title,count);list.append(summary);
  if(legacyDeploymentWarning){
    const warning=document.createElement("p");warning.className="tl-deploy-notice";
    warning.textContent="Historical deployments could not be loaded: "+legacyDeploymentWarning+
      ". No original records were changed.";
    list.append(warning);
  }
  const groups=new Map();
  for(const task of current){
    const key=task.blueprintId||("unlinked:"+String(task.taskId||"unknown"));
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push(task);
  }
  if(!current.length){
    const empty=document.createElement("p");empty.className="tl-deploy-notice";
    empty.textContent="No current class deployments. Open My Assessments to deploy a blueprint.";
    list.append(empty);
  }
  for(const tasks of [...groups.values()].sort((a,b)=>
    String(a[0]?.title||"").localeCompare(String(b[0]?.title||"")))){
    const group=document.createElement("section");group.className="tl-deploy-group";
    const header=document.createElement("div");header.className="tl-deploy-group-header";
    const label=document.createElement("div");
    const h=document.createElement("h3");h.textContent=tasks[0].title||"Assessment";
    const meta=document.createElement("p");meta.className="tl-muted";
    meta.textContent=tasks.length+" class"+(tasks.length===1?"":"es")+" · "+
      sourceLabel(tasks[0].submissionSource)+" · "+
      tasks.filter(task=>task.published).length+" published";
    label.append(h,meta);header.append(label);
    if(tasks.length>1){
      const bulk=actionButton("Bulk settings",()=>openBulkDeploymentSettings(tasks),true);
      bulk.classList.add("tl-deploy-bulk-button");
      header.append(bulk);
    }
    group.append(header);
    for(const task of tasks.sort((a,b)=>deploymentClassLabel(a).localeCompare(deploymentClassLabel(b))))
      group.append(deploymentClassRow(task));
    list.append(group);
  }
  if(historic.length){
    const past=document.createElement("details");past.className="tl-deploy-history";
    const toggle=document.createElement("summary");
    toggle.textContent="Archived / cancelled deployments ("+historic.length+")";
    past.append(toggle);
    for(const task of historic)past.append(deploymentClassRow(task));
    list.append(past);
  }
  const nextFinalSaveExpiry=current
    .filter(task=>["closed","closing"].includes(task.manualAccessState)&&Number(task.manualCloseGraceUntil||0)>Date.now())
    .map(task=>Number(task.manualCloseGraceUntil))
    .sort((a,b)=>a-b)[0];
  if(nextFinalSaveExpiry){
    finalSaveRefreshTimer=setTimeout(()=>{
      finalSaveRefreshTimer=null;
      if(filter!=="deployed")return;
      render();
      say("Final exam save window ended. Use Class save history to verify each student's confirmed checkpoint.");
    },Math.max(50,nextFinalSaveExpiry-Date.now()+75));
  }
  if(legacyDeploymentHistory.length){
    const legacy=document.createElement("details");legacy.className="tl-deploy-history";
    const toggle=document.createElement("summary");
    toggle.textContent="Historical Repository Management assessments ("+legacyDeploymentHistory.length+")";
    legacy.append(toggle);
    const explanation=document.createElement("p");explanation.className="tl-muted tl-deploy-history-help";
    explanation.textContent="Original class deployments and evidence are preserved. Their schedules use the historical editor; new deployments create separate school assessments.";
    legacy.append(explanation);
    for(const historical of legacyDeploymentHistory){
      const assessment=document.createElement("details");assessment.className="tl-deploy-legacy-item";
      const header=document.createElement("summary");
      header.textContent=(historical.title||"Historical assessment")+" · "+
        (historical.deploymentCount||historical.deployments?.length||0)+" classes";
      assessment.append(header);
      const entries=Array.isArray(historical.deployments)?historical.deployments:[];
      for(const assigned of entries){
        const entry=document.createElement("div");entry.className="tl-deploy-legacy-class";
        const line=document.createElement("p");line.className="tl-muted";
        const rawDue=assigned.deadline?new Date(assigned.deadline):null;
        const validDue=rawDue&&Number.isFinite(rawDue.getTime());
        line.textContent=(assigned.section||"Unassigned section")+" · "+
          (assigned.deadlineEnabled===false?"No enforced deadline":
            validDue?"Due "+rawDue.toLocaleString():"Deadline not set")+
          (assigned.allowLateSubmissions?" · Late allowed":"");
        entry.append(line,deployedActionLink("Edit schedule",
          "repository-assessment-studio.html?"+new URLSearchParams({
            legacyAssessment:historical.legacyAssessmentId,legacyDeployment:assigned.id
          }).toString()));
        assessment.append(entry);
      }
      const footer=document.createElement("div");footer.className="tl-deploy-more-actions";
      if(historical.submissionSource==="studio")
        footer.append(deployedActionLink("Review in V4",
          "school-gradebook.html?"+new URLSearchParams({
            view:"review",task:"legacy:"+historical.legacyAssessmentId
          }).toString(),true));
      footer.append(deployedActionLink("Open original deployment",
        "repository-assessment-studio.html?"+new URLSearchParams({
          legacyAssessment:historical.legacyAssessmentId,legacyView:"deployments"
        }).toString()));
      assessment.append(footer);legacy.append(assessment);
    }
    list.append(legacy);
  }
}
function render(){
  document.querySelectorAll("[data-filter]").forEach(button=>
    button.setAttribute("aria-pressed",String(button.dataset.filter===filter)));
  list.replaceChildren();
  const uid=picker.scope.current?.uid;
  if(filter==="deployed"){
    renderDeployedTasks();
    if(requestedDeployment){
      const target=[...list.querySelectorAll("[data-deployment-task]")].find(row=>row.dataset.deploymentTask===requestedDeployment);
      if(target){const parent=target.closest("details.tl-deploy-history");if(parent)parent.open=true;requestAnimationFrame(()=>{if(target.isConnected){target.scrollIntoView({block:"center"});target.focus({preventScroll:true});}});requestedDeployment="";}
    }
    return;
  }
  const visible=(filter==="archived"?archivedItems:items).filter(item=>{
    if(filter==="archived")return item.ownerUid===uid&&item.status==="archived";
    if(filter==="mine")return item.ownerUid===uid;
    if(filter==="shared")return item.ownerUid!==uid&&item.visibility==="selected_teachers";
    return item.ownerUid!==uid&&item.visibility==="school_teachers";
  });
  if(!visible.length){
    const empty=document.createElement("p");empty.className="tl-muted";
    empty.textContent=filter==="archived"?"No archived blueprints. Archived tasks are available separately under Deployed Tasks.":
       filter==="mine"?"You have no private assessments yet.":
      filter==="shared"?"No assessments have been shared specifically with you.":
      "No school-wide shared assessments are available.";
    list.append(empty);
  }
  for(const item of visible){
    const row=document.createElement("article");row.className="tl-row";row.setAttribute("role","listitem");
    const info=document.createElement("div"),heading=document.createElement("h3"),meta=document.createElement("p");
    heading.style.fontWeight="750";heading.textContent=item.title;
    const badges=document.createElement("div");badges.className="mt-2 flex flex-wrap gap-1.5";
    const subjectBadge=document.createElement("span");
    subjectBadge.className="rounded-full border border-cyan-400/30 bg-cyan-400/10 px-2 py-1 text-[10px] font-extrabold uppercase tracking-wide text-cyan-200";
    subjectBadge.textContent=item.subject||"General";
    const sourceBadge=document.createElement("span");
    sourceBadge.className="rounded-full border border-slate-500 bg-slate-700 px-2 py-1 text-[10px] font-extrabold uppercase tracking-wide text-slate-100";
    sourceBadge.textContent=sourceLabel(item.defaultSubmissionSource||"text");
    badges.append(subjectBadge,sourceBadge);
    meta.className="tl-muted";meta.textContent=(item.assessmentType||"Assessment")+
      " · "+(personalized(item)?"personalized":"standard")+
      (item.defaultSubmissionSource==="studio"?" · "+studioProfileLabel(item.studioProjectProfile):"")+
      " · "+(item.canShare?"Owned by you":"Shared by teacher "+item.ownerUid.slice(0,8))+
      " · revision "+item.contentRevision;
    info.append(heading,badges,meta);
    const controls=document.createElement("div");controls.className="tl-actions";
    controls.append(actionButton("Preview",()=>showPreview(item),true));
    if(item.canShare&&item.legacyImport?.assessmentId){
      const legacy=document.createElement("a");legacy.className="tl-action alt";
      legacy.href="repository-assessment-studio.html?"+new URLSearchParams({
        legacyAssessment:item.legacyImport.assessmentId,legacyView:"deployments"
      }).toString();
      legacy.textContent="View original deployments";controls.append(legacy);
    }
    if(filter==="archived"){
      controls.append(actionButton("Restore private draft",()=>openBlueprintLifecycle(item,"restore")));
    }else if(item.canShare){
      controls.append(actionButton("Edit",()=>edit(item),true));
      if(["matching","multiple_answer"].includes(item.defaultSubmissionSource))controls.append(actionButton("Make a copy",()=>void write("copy",{resourceId:item.id},"Independent private copy created. The source remains unchanged.").catch(()=>{}),true));
      controls.append(actionButton("Share",()=>void share(item)));
      if(personalized(item))controls.append(actionButton(item.legacyImport?.assessmentId?"New school pool":"Personalization",()=>void loadPersonalization(item)));
      if((item.defaultSubmissionSource==="multiple_answer"&&!multipleAnswerPreparationReady)||(item.defaultSubmissionSource==="matching"&&!matchingDeploymentReady)||(item.defaultSubmissionSource==="identification"&&!identificationDeploymentReady)){controls.append(choiceControl("span",{className:"tl-muted",textContent:"Private preparation · deployment pending"}));}
      else controls.append(actionButton(item.legacyImport?.assessmentId?"Deploy new":"Deploy",()=>void prepareDeployment(item),true));
      controls.append(actionButton("Archive",()=>openBlueprintLifecycle(item,"archive"),true));
    }else{
      controls.append(actionButton("Make a copy",()=>void write("copy",{resourceId:item.id},
        "Independent private copy created. The source remains unchanged.").catch(()=>{})));
    }
    row.append(info,controls);list.append(row);
  }
  if(filter==="archived"&&archivedNextCursor){
    const more=document.createElement("div");more.className="col-span-full flex justify-center p-3";
    const control=actionButton(archivedLoading?"Loading archived records…":"Load more archived blueprints",
      ()=>void loadMoreArchived());
    control.disabled=archivedLoading||pendingWrite;
    more.append(control);list.append(more);
  }
}
async function loadMoreArchived(){
  if(archivedLoading||pendingWrite||filter!=="archived"||!archivedNextCursor)return;
  const epoch=archivedEpoch,cursor=archivedNextCursor;
  archivedLoading=true;render();
  try{
    const result=await perform("list_archived",{cursor});
    if(epoch!==archivedEpoch||filter!=="archived"||archivedNextCursor!==cursor)return;
    const existing=new Set(archivedItems.map(row=>row.id));
    archivedItems.push(...(result.items||[]).filter(row=>!existing.has(row.id)));
    archivedNextCursor=result.nextCursor||null;
    say("Showing "+archivedItems.length+" archived blueprint"+(archivedItems.length===1?"":"s")+
      (archivedNextCursor?" · more available.":"."));
  }catch(error){
    if(epoch===archivedEpoch)say(error?.message||"Archived history could not be loaded.");
  }finally{
    if(epoch===archivedEpoch){archivedLoading=false;render();}
  }
}
// General details and inspection never mutate the blueprint until ordinary Save.
function clearAuthoringAI(){
 aiEditorEpoch++;
 for(const id of ["tl-ai-details-panel","tl-ai-quality-panel","tl-ai-question-set-panel","tl-ai-identification-set-panel","tl-ai-rubric-panel"]){const panel=el(id);if(panel){panel.hidden=true;panel.replaceChildren();}}
 for(const id of ["tl-ai-details","tl-ai-quality","tl-ai-question-set","tl-ai-identification-set","tl-ai-rubric"]){const button=el(id);if(button)button.disabled=false;}
}
function detailsSnapshot(){return Object.fromEntries(Object.keys(DETAILS_FIELDS).map(key=>[key,form.elements[key].value]));}
function aiPanelStatus(panel,message){panel.hidden=false;panel.replaceChildren(choiceControl("p",{className:"text-sm",textContent:message}));}
function aiActionCurrent(epoch,lease){
 if(epoch!==aiEditorEpoch||!editorDialog.open)return false;
 picker.scope.assertLease(lease);return true;
}
async function enhanceDetails(){
 const button=el("tl-ai-details"),panel=el("tl-ai-details-panel");if(pendingWrite||button.disabled||!editorDialog.open)return;
 const epoch=aiEditorEpoch;button.disabled=true;
 try{
  const original=detailsSnapshot(),fingerprint=JSON.stringify(original),lease=picker.scope.lease();
  aiPanelStatus(panel,"Preparing suggestions for title, description and instructions only…");
  const response=await performScoped(schoolAIApi,"generate",{purpose:"assessment_details",requestId:choiceId(),payload:detailsEnhancementPayload(original)});
  if(!aiActionCurrent(epoch,lease))return;
  if(JSON.stringify(detailsSnapshot())!==fingerprint)throw Error("The details changed. Generate a fresh proposal.");
  const proposal=parseDetailsProposal(response),fields=[];
  aiPanelStatus(panel,"Review suggested changes. Academic settings and questions are not modified.");
  for(const [key,maxLength] of Object.entries(DETAILS_FIELDS)){
   const changed=original[key]!==proposal[key],wrap=choiceControl("div",{className:"rounded-lg border p-2 space-y-1 "+(changed?"bg-amber-50 border-amber-300":"bg-white")});
   const accept=choiceControl("input",{type:"checkbox",checked:changed}),label=choiceControl("label",{className:"flex items-center gap-2 font-bold text-sm",textContent:key[0].toUpperCase()+key.slice(1)+" · apply suggestion"});label.prepend(accept);
   const before=choiceControl("p",{className:"text-xs whitespace-pre-wrap break-words",textContent:"Original: "+(original[key]||"(empty)")});
   const value=choiceControl("textarea",{className:"tl-input",rows:key==="instructions"?5:2,maxLength,value:proposal[key]});value.setAttribute("aria-label","AI "+key+" proposal");
   value.addEventListener("input",()=>{accept.checked=true;wrap.classList.add("bg-amber-50","border-amber-300");});wrap.append(label,before,value);panel.append(wrap);fields.push({key,accept,value});
  }
  const message=choiceControl("p",{className:"text-xs text-slate-700"});message.setAttribute("role","status");
  const apply=actionButton("Apply selected details",()=>{
   if(pendingWrite)return;
   try{
    if(!aiActionCurrent(epoch,lease)||JSON.stringify(detailsSnapshot())!==fingerprint)throw Error("The details changed. Generate a fresh proposal.");
    if(!fields.some(f=>f.accept.checked&&f.value.value!==original[f.key]))throw Error("Select at least one changed detail before applying.");
    const selected=validateDetailsProposal(Object.fromEntries(fields.map(f=>[f.key,f.accept.checked?f.value.value:original[f.key]])));
    for(const f of fields)if(f.accept.checked){form.elements[f.key].value=selected[f.key];form.elements[f.key].dispatchEvent(new Event("input",{bubbles:true}));}
    aiPanelStatus(panel,"Selected details applied to the private draft. Save when ready.");
   }catch(error){message.textContent=error.message;}
  },true),discard=actionButton("Discard",()=>{panel.hidden=true;panel.replaceChildren();},true);
  const actions=choiceControl("div",{className:"flex flex-wrap gap-2"});actions.append(apply,discard);panel.append(message,actions);
 }catch(error){if(epoch===aiEditorEpoch&&editorDialog.open)aiPanelStatus(panel,error?.message||"AI unavailable. No details changed.");}
 finally{if(epoch===aiEditorEpoch)button.disabled=false;}
}
function qualityRows(){
 return [...el("tl-choice-questions").children].map(row=>{
  const lines=[...row.querySelectorAll("[data-option-id]")];
  return {id:row.dataset.questionId,prompt:row.querySelector("[data-choice-prompt]").value,
   options:lines.map(line=>line.querySelector('input[type="text"]').value),
   correctIndex:lines.findIndex(line=>line.querySelector('input[type="radio"]').checked)};
 });
}
function renderQualityFinding(host,finding,source){
 const row=choiceControl("div",{className:"rounded-lg border bg-white p-2 flex flex-wrap items-start justify-between gap-2"});
 const target=[...el("tl-choice-questions").children].find(q=>q.dataset.questionId===finding.id);
 const number=target?[...target.parentElement.children].indexOf(target)+1:"?";
 row.append(choiceControl("p",{className:"text-sm min-w-0 break-words",textContent:source+" · Question "+number+": "+finding.message}));
 row.append(actionButton("Go to question",()=>{if(target?.isConnected){target.scrollIntoView({block:"nearest"});target.querySelector("[data-choice-prompt]").focus({preventScroll:true});}},true));host.append(row);
}

function openQuestionSetGenerator(source="multiple_choice"){
 if(form.elements.defaultSubmissionSource.value==="multiple_answer")return;
 if(pendingWrite||!editorDialog.open||form.elements.defaultSubmissionSource.value!==source)return;
 const identification=source==="identification";
 if(identification&&!identificationDraftReady)return;
 const panel=el(identification?"tl-ai-identification-set-panel":"tl-ai-question-set-panel"),host=el(identification?"tl-identification-questions":"tl-choice-questions"),epoch=aiEditorEpoch,lease=picker.scope.lease();
 const current=()=>aiActionCurrent(epoch,lease)&&form.elements.defaultSubmissionSource.value===source&&(!identification||identificationDraftReady);
 const snapshot=()=>JSON.stringify({details:detailsSnapshot(),type:form.elements.assessmentType.value,questions:[...host.children].map(row=>row.snapshotRecovery())});
 aiPanelStatus(panel,"Generate a private question batch. No existing questions are replaced. Review every answer key before adding.");
 const field=(label,control)=>{const wrap=choiceControl("label",{className:"block text-sm font-semibold",textContent:label});control.setAttribute("aria-label",label);wrap.append(control);panel.append(wrap);return control;};
 const topic=field("Topic or teaching instructions",choiceControl("textarea",{className:"tl-input",rows:3,maxLength:2000,placeholder:"Describe the content and intended learners. Do not include student information."}));
 const objectives=field("Learning objectives (optional, one per line)",choiceControl("textarea",{className:"tl-input",rows:3,maxLength:2408,placeholder:"Copy the exact relevant objectives from your curriculum map."}));
 const format=field("Question format",choiceControl("select",{className:"tl-input"}));
 if(identification)format.add(new Option("Identification","identification"));
 else{format.add(new Option("Multiple choice","multiple_choice"));format.add(new Option("True/False","true_false"));}
 const inputs={};
 for(const level of QUESTION_SET_LEVELS)inputs[level]=field(level[0].toUpperCase()+level.slice(1)+" questions",choiceControl("input",{className:"tl-input",type:"text",inputMode:"numeric",maxLength:2,value:level==="foundational"?"2":level==="intermediate"?"2":"1"}));
 panel.append(choiceControl("p",{className:"text-xs text-slate-600",textContent:"1–12 questions per request, one point each. Identification uses case-insensitive and whitespace-normalized answers initially; review the matching settings after adding. Cognitive-demand labels are AI estimates, not measured difficulty. Objectives are supplied by you, not verified curriculum links."}));
 const status=choiceControl("p",{className:"text-sm"});status.setAttribute("role","status");
 const preview=choiceControl("div",{className:"space-y-2"});
 const readRequest=()=>normalizeQuestionSetRequest({format:format.value,topic:topic.value,objectives:objectives.value.split(/\r?\n/).map(v=>v.trim()).filter(Boolean),counts:Object.fromEntries(QUESTION_SET_LEVELS.map(level=>[level,inputs[level].value===""?NaN:Number(inputs[level].value)]))});
 const generate=actionButton("Generate proposals",()=>void(async()=>{
  if(pendingWrite||generate.disabled)return;
  let fingerprint,request;
  try{
   if(!current()||!panel.contains(generate))return;
   request=readRequest();fingerprint=snapshot();
   const prompts=[...host.children].map(row=>row.snapshotRecovery().prompt);
   generate.disabled=true;preview.replaceChildren();status.textContent="Generating question proposals…";
   const response=await performScoped(schoolAIApi,"generate",{purpose:"assessment_authoring",requestId:choiceId(),payload:questionSetPayload(request)});
   if(!current()||!panel.contains(generate))return;
   if(snapshot()!==fingerprint||JSON.stringify(readRequest())!==JSON.stringify(request))throw Error("Draft or request changed. Generate a fresh proposal.");
   const questions=parseQuestionSet(response,request,prompts);
   const selected=[];
   const summary=choiceControl("div",{className:"rounded border bg-white p-2 space-y-1"});
   function renderSummary(){
    const chosen=questions.filter((_,index)=>selected[index]?.checked),stats=summarizeQuestionSet(chosen,request.objectives.length);
    summary.replaceChildren(choiceControl("p",{className:"font-semibold text-sm",textContent:"Provisional specification · "+stats.count+" of "+questions.length+" selected"}));
    summary.append(choiceControl("p",{className:"text-sm",textContent:QUESTION_SET_LEVELS.map(level=>level+": "+stats.levels[level]+" / "+request.counts[level]).join(" · ")}));
    request.objectives.forEach((objective,index)=>summary.append(choiceControl("p",{className:"text-xs break-words",textContent:"Objective "+(index+1)+" · "+stats.objectives[index]+" selected: "+objective})));
   }
   preview.append(summary);
   for(const [index,q] of questions.entries()){
    const card=choiceControl("div",{className:"rounded-lg border bg-white p-3 space-y-1 min-w-0"});
    card.append(choiceControl("p",{className:"font-bold text-sm break-words",textContent:(index+1)+". "+q.prompt}));
    card.append(choiceControl("p",{className:"text-xs text-slate-600 break-words",textContent:q.level+(q.objectiveIndex>=0?" · Objective "+(q.objectiveIndex+1):"")}));
    if(identification){card.append(choiceControl("p",{className:"text-xs font-semibold",textContent:"Proposed accepted answers · verify each equivalent"}));q.acceptedAnswers.forEach(answer=>card.append(choiceControl("p",{className:"text-sm break-words text-emerald-800",textContent:answer})));}
    else q.options.forEach((option,i)=>card.append(choiceControl("p",{className:"text-sm break-words"+(i===q.correctIndex?" font-semibold text-emerald-800":""),textContent:String.fromCharCode(65+i)+". "+option+(i===q.correctIndex?" (proposed key)":"")})));
    const accept=choiceControl("input",{type:"checkbox"}),label=choiceControl("label",{className:"flex items-center gap-2 text-sm font-semibold",textContent:"I reviewed this question and its proposed key; add it"});label.prepend(accept);accept.addEventListener("change",renderSummary);selected.push(accept);card.append(label);preview.append(card);
   }
   renderSummary();status.textContent="Review the proposed questions and select the ones to add. Nothing has changed in your draft.";
   preview.append(actionButton("Add reviewed questions",()=>{
    if(pendingWrite)return;
    try{
     if(!current()||!panel.contains(generate)||snapshot()!==fingerprint||JSON.stringify(readRequest())!==JSON.stringify(request))throw Error("Draft or request changed. Generate a fresh proposal.");
     const chosen=questions.filter((_,index)=>selected[index].checked);if(!chosen.length)throw Error("Select at least one reviewed question.");
     const total=[...host.children].reduce((sum,row)=>sum+Number(row.querySelector(identification?"[data-id-points]":"[data-choice-points]").value),0);
     if(!Number.isFinite(total)||total+chosen.length>2000)throw Error("Review existing points; the assessment cannot exceed 2,000 points.");
     for(const q of chosen){if(identification)appendIdentificationQuestion({id:choiceId(),prompt:q.prompt,points:1,acceptedAnswers:q.acceptedAnswers,matching:{version:1,ignoreCase:true,normalizeWhitespace:true}});else{const options=q.options.map(text=>({id:choiceId(),text}));appendChoiceQuestion({id:choiceId(),prompt:q.prompt,points:1,options,correctOptionId:options[q.correctIndex].id},true);}}
     if(identification)updateIdentificationTotal();else updateChoiceTotal();preview.replaceChildren();status.textContent=chosen.length+" reviewed questions added to the private draft. Existing questions were retained; save when ready.";
    }catch(error){status.textContent=error?.message||"Unable to add proposals.";}
   },true));
  }catch(error){if(epoch===aiEditorEpoch&&panel.contains(generate))status.textContent=error?.message||"AI generation unavailable. No questions changed.";}
  finally{if(panel.contains(generate))generate.disabled=false;}
 })(),true);
 const close=actionButton("Close",()=>{panel.hidden=true;panel.replaceChildren();},true);
 const actions=choiceControl("div",{className:"flex flex-wrap gap-2"});actions.append(generate,close);panel.append(actions,status,preview);
}


function openRubricGenerator(){
 const rubric=form.elements.rubric,panel=el("tl-ai-rubric-panel"),epoch=aiEditorEpoch,lease=picker.scope.lease(),source=form.elements.defaultSubmissionSource.value;
 const permitted=()=>!["multiple_choice","identification","matching"].includes(source);
 if(pendingWrite||!editorDialog.open||!permitted())return;
 const current=()=>aiActionCurrent(epoch,lease)&&form.elements.defaultSubmissionSource.value===source&&permitted();
 const snapshot=()=>JSON.stringify({details:detailsSnapshot(),type:form.elements.assessmentType.value,rubric:rubric.value});
 aiPanelStatus(panel,"Generate a proposed analytic rubric using the existing criteria format. Nothing is saved automatically.");
 const field=(label,control)=>{const wrap=choiceControl("label",{className:"block text-sm font-semibold",textContent:label});control.setAttribute("aria-label",label);wrap.append(control);panel.append(wrap);return control;};
 const task=field("Task and intended performance criteria",choiceControl("textarea",{className:"tl-input",rows:4,maxLength:4000,placeholder:"Describe the required work; do not include student information."}));
 const count=field("Number of criteria (1–10)",choiceControl("input",{className:"tl-input",type:"text",inputMode:"numeric",maxLength:2,value:"5"}));
 const total=field("Total points",choiceControl("input",{className:"tl-input",type:"text",inputMode:"numeric",maxLength:4,value:"100"}));
 const status=choiceControl("p",{className:"text-sm"});status.setAttribute("role","status");
 const preview=choiceControl("div",{className:"space-y-2"});
 const request=()=>normalizeRubricGenerationRequest({task:task.value,count:Number(count.value),total:Number(total.value)});
 const generate=actionButton("Generate rubric proposal",()=>void(async()=>{
  if(pendingWrite||generate.disabled)return;
  try{
   if(!current()||!panel.contains(generate))return;
   const input=request(),fingerprint=snapshot(),prior=rubric.value;
   generate.disabled=true;preview.replaceChildren();status.textContent="Preparing rubric proposal…";
   const response=await performScoped(schoolAIApi,"generate",{purpose:"assessment_authoring",requestId:choiceId(),payload:rubricGenerationPayload(input)});
   if(!current()||!panel.contains(generate))return;
   if(snapshot()!==fingerprint||JSON.stringify(request())!==JSON.stringify(input))throw Error("Task or rubric changed. Generate a fresh proposal.");
   const criteria=parseRubricGeneration(response,input),text=criteria.map(row=>row.name+" | "+row.points).join("\n");
   preview.append(choiceControl("p",{className:"font-semibold text-sm",textContent:criteria.length+" criteria · "+input.total+" points"}));
   criteria.forEach(row=>preview.append(choiceControl("p",{className:"rounded border bg-white p-2 text-sm break-words",textContent:row.name+" · "+row.points+" points"})));
   if(prior.trim())preview.append(choiceControl("p",{className:"text-sm font-semibold text-amber-800",textContent:"Applying this proposal replaces the current private rubric, not any previously deployed rubric. Your existing criteria remain until you explicitly accept."}));
   const reviewed=choiceControl("input",{type:"checkbox"}),label=choiceControl("label",{className:"flex items-center gap-2 text-sm font-semibold",textContent:prior.trim()?"I reviewed the criteria and authorize replacing my current private rubric":"I reviewed all criteria and points"});label.prepend(reviewed);preview.append(label);
   preview.append(actionButton("Apply reviewed rubric",()=>{
    if(pendingWrite)return;
    try{
     if(!current()||!panel.contains(generate)||snapshot()!==fingerprint||JSON.stringify(request())!==JSON.stringify(input))throw Error("Task or rubric changed. Generate a fresh proposal.");
     if(!reviewed.checked)throw Error("Confirm your review before applying.");
     parseRubric(text);rubric.value=text;rubric.dispatchEvent(new Event("input",{bubbles:true}));preview.replaceChildren();status.textContent="Reviewed rubric applied to your private draft. Edit or save when ready.";
    }catch(error){status.textContent=error?.message||"Rubric was not applied.";}
   },true));
   status.textContent="Review the proposed criteria and point weights before applying.";
  }catch(error){if(epoch===aiEditorEpoch&&panel.contains(generate))status.textContent=error?.message||"AI generation unavailable. Original rubric retained.";}
  finally{if(panel.contains(generate))generate.disabled=false;}
 })(),true);
 const actions=choiceControl("div",{className:"flex flex-wrap gap-2"});actions.append(generate,actionButton("Close",()=>{panel.hidden=true;panel.replaceChildren();},true));panel.append(actions,status,preview);
}

function inspectQuality(){
 if(form.elements.defaultSubmissionSource.value==="multiple_answer")return;
 if(pendingWrite||!editorDialog.open||form.elements.defaultSubmissionSource.value!=="multiple_choice")return;
 const panel=el("tl-ai-quality-panel"),rows=qualityRows(),fingerprint=JSON.stringify(rows),epoch=aiEditorEpoch,lease=picker.scope.lease();
 const targets=[...el("tl-choice-questions").children],plain=[];
 for(const target of targets){try{target.readAIQuestion();plain.push(rows.find(q=>q.id===target.dataset.questionId));}catch{/* Media/formatting excluded from provider requests. */}}
 aiPanelStatus(panel,"Quality inspection · local checks across "+rows.length+" questions. Findings are advisory, not automatic edits.");
 const local=inspectQuestionDrafts(rows);
 panel.append(choiceControl("p",{className:"text-sm font-semibold",textContent:rows.length+" questions · "+new Set(local.map(f=>f.id)).size+" with structural findings · "+local.length+" findings · "+plain.length+" eligible for AI text review"}));
 if(!local.length)panel.append(choiceControl("p",{className:"text-sm",textContent:"No basic structural issues found."}));
 for(const finding of local)renderQualityFinding(panel,finding,"Local check");
 const controls=choiceControl("div",{className:"flex flex-wrap gap-2"}),range=choiceControl("select",{className:"tl-input"});range.setAttribute("aria-label","Plain-text question group to inspect");
 for(let i=0;i<plain.length;i+=20)range.add(new Option("Plain-text questions "+(i+1)+"–"+Math.min(i+20,plain.length),String(i)));
 const result=choiceControl("div",{className:"space-y-2"});result.setAttribute("aria-live","polite");
 const ai=actionButton("Inspect selected group with AI",()=>void (async()=>{
  if(pendingWrite||ai.disabled)return;
  try{
   if(!aiActionCurrent(epoch,lease)||!panel.contains(ai)||JSON.stringify(qualityRows())!==fingerprint)throw Error("Questions changed. Run quality inspection again.");
   const group=plain.slice(Number(range.value),Number(range.value)+20);
   // Recheck rich metadata before sending; text alone cannot represent an image or equation.
   for(const q of group){const target=targets.find(t=>t.dataset.questionId===q.id);target.readAIQuestion();}
   ai.disabled=true;range.disabled=true;result.replaceChildren(choiceControl("p",{className:"text-sm",textContent:"Inspecting selected questions…"}));
   const response=await performScoped(schoolAIApi,"generate",{purpose:"assessment_quality",requestId:choiceId(),payload:qualityInspectionPayload(group)});
   if(!aiActionCurrent(epoch,lease)||!panel.contains(ai))return;
   if(JSON.stringify(qualityRows())!==fingerprint)throw Error("Questions changed. Run quality inspection again.");
   for(const q of group)targets.find(t=>t.dataset.questionId===q.id).readAIQuestion();
   const findings=parseQualityInspection(response,group);result.replaceChildren();
   if(!findings.length)result.append(choiceControl("p",{className:"text-sm",textContent:"No issues suggested by AI for this group. Teacher verification is still required."}));
   for(const finding of findings)renderQualityFinding(result,finding,"AI suggestion");
  }catch(error){if(epoch===aiEditorEpoch&&panel.contains(ai))result.replaceChildren(choiceControl("p",{className:"text-sm",textContent:error?.message||"AI inspection unavailable."}));}
  finally{ai.disabled=false;range.disabled=false;}
 })(),true);ai.disabled=!plain.length;range.disabled=!plain.length;
 controls.append(range,ai,actionButton("Close inspection",()=>{panel.hidden=true;panel.replaceChildren();},true));panel.append(controls,result);
 if(plain.length!==rows.length)panel.append(choiceControl("p",{className:"text-xs",textContent:(rows.length-plain.length)+" image, formatted or unfinished-content questions excluded from AI inspection; review them manually."}));
}
el("tl-ai-question-set").addEventListener("click",()=>openQuestionSetGenerator("multiple_choice"));
el("tl-ai-identification-set").addEventListener("click",()=>openQuestionSetGenerator("identification"));
el("tl-ai-rubric").addEventListener("click",openRubricGenerator);
el("tl-ai-details").addEventListener("click",()=>void enhanceDetails());
el("tl-ai-quality").addEventListener("click",inspectQuality);
let editorRecovery=null,editorRecoveryTimer=null;
function recoveryNotice(message){el("tl-draft-recovery-status").textContent=message;}
function assertEditorRecovery(context){
 picker.scope.assertLease(context.lease);
 if(auth.currentUser?.uid!==context.lease.uid||(editing?.id||"new")!==context.scope.slot)throw Error("Teacher draft context changed.");
}
function captureEditorRecovery(){
 const c=editorRecovery;if(!c?.enabled)return;
 try{
  assertEditorRecovery(c);
  const record={version:1,...c.scope,revision:c.revision,createKey:editorCreateKey,
   fields:Object.fromEntries(Object.keys(teacherDraftFields).map(name=>[name,form.elements[name].value])),
   shuffleQuestions:form.elements.shuffleQuestions.checked,shuffleChoices:form.elements.shuffleChoices.checked,
   multipleChoiceQuestions:[...el("tl-choice-questions").children].map(row=>row.snapshotRecovery()),
   identificationQuestions:[...el("tl-identification-questions").children].map(row=>row.snapshotRecovery()),matchingGroups:matchingEditor.snapshot(),matchingSettings:matchingSettings()};
  const serialized=JSON.stringify(record);
  if(serialized!==c.last){writeTeacherDraftRecovery(sessionStorage,c.scope,record);c.last=serialized;}
  recoveryNotice("Private recovery copy saved in this tab, not on the server.");
 }catch(error){recoveryNotice("Recovery copy not updated: "+error.message);}
}
function stopEditorRecovery({capture=false,confirmed=false}={}){
 if(capture)captureEditorRecovery();
 if(confirmed&&editorRecovery?.enabled){
  try{assertEditorRecovery(editorRecovery);clearTeacherDraftRecovery(sessionStorage,editorRecovery.scope);}
  catch{say("Assessment saved, but its tab recovery copy could not be removed.");}
 }
 if(editorRecoveryTimer!==null){clearInterval(editorRecoveryTimer);editorRecoveryTimer=null;}
 editorRecovery=null;
}
function beginEditorRecovery(item){
 stopEditorRecovery();
 const lease=picker.scope.lease();if(auth.currentUser?.uid!==lease.uid)return;
 const c={lease,scope:{uid:lease.uid,schoolId:lease.schoolId,slot:item?.id||"new"},revision:item?.contentRevision||0,enabled:false,saved:null,last:null};
 editorRecovery=c;
 const toggle=el("tl-draft-recovery-enabled"),restore=el("tl-draft-recovery-restore"),discard=el("tl-draft-recovery-discard");
 toggle.checked=false;toggle.disabled=false;restore.hidden=true;discard.hidden=true;
 recoveryNotice("Optional: retain private questions and answer keys in this tab across reloads. Do not enable on a shared device.");
 try{
  c.saved=readTeacherDraftRecovery(sessionStorage,c.scope);
  if(c.saved){
   toggle.disabled=true;discard.hidden=false;restore.hidden=c.saved.revision!==c.revision;
   recoveryNotice(restore.hidden?"An older-revision recovery copy exists and was not applied. Discard it explicitly to start a new copy.":"A private recovery copy is available. Restore or discard it explicitly.");
  }
 }catch(error){toggle.disabled=true;discard.hidden=false;recoveryNotice("Recovery could not be verified: "+error.message);}
 editorRecoveryTimer=setInterval(()=>{if(editorDialog.open&&!pendingWrite)captureEditorRecovery();},1200);
}
function restoreEditorRecovery(){
 const c=editorRecovery,saved=c?.saved;if(!saved||pendingWrite||!editorDialog.open)return;
 try{
  assertEditorRecovery(c);if(saved.revision!==c.revision)throw Error("Assessment revision changed.");
  if(saved.fields.defaultSubmissionSource==="multiple_answer"&&!multipleAnswerDraftReady)throw Error("Multiple-answer draft support is unavailable.");
  if(saved.fields.defaultSubmissionSource==="matching"&&!matchingDraftReady)throw Error("Matching draft support is unavailable.");
  if(saved.fields.defaultSubmissionSource==="identification"&&!identificationDraftReady)throw Error("Identification draft support is unavailable.");
  for(const name of Object.keys(teacherDraftFields)){
   const control=form.elements[name],value=saved.fields[name];
   if(!control||control.tagName==="SELECT"&&![...control.options].some(option=>option.value===value))throw Error("A saved editor option is no longer available.");
  }
  for(const name of Object.keys(teacherDraftFields))form.elements[name].value=saved.fields[name];
  form.elements.shuffleQuestions.checked=saved.shuffleQuestions;form.elements.shuffleChoices.checked=saved.shuffleChoices;
  loadChoiceQuestions(saved.multipleChoiceQuestions);loadIdentificationQuestions(saved.identificationQuestions);loadMatchingDraft(saved.matchingGroups||[],saved.matchingSettings);
  toggleStudioProjectProfile();togglePersonalizationFields();
  editorCreateKey=saved.createKey;c.enabled=true;c.saved=null;
  el("tl-draft-recovery-enabled").checked=true;el("tl-draft-recovery-enabled").disabled=false;
  el("tl-draft-recovery-restore").hidden=true;el("tl-draft-recovery-discard").hidden=false;
  captureEditorRecovery();editorStatus("Private draft restored. Review it before saving.");
 }catch(error){recoveryNotice("Recovery retained: "+error.message);}
}
el("tl-draft-recovery-restore").addEventListener("click",restoreEditorRecovery);
el("tl-draft-recovery-discard").addEventListener("click",()=>{
 const c=editorRecovery;if(!c||pendingWrite||!confirm("Discard the private recovery copy in this tab? Current editor content and the saved assessment will not change."))return;
 try{
  assertEditorRecovery(c);clearTeacherDraftRecovery(sessionStorage,c.scope);c.enabled=false;c.saved=null;c.last=null;
  el("tl-draft-recovery-enabled").checked=false;el("tl-draft-recovery-enabled").disabled=false;
  el("tl-draft-recovery-restore").hidden=true;el("tl-draft-recovery-discard").hidden=true;recoveryNotice("Recovery copy discarded.");
 }catch(error){recoveryNotice(error.message);}
});
el("tl-draft-recovery-enabled").addEventListener("change",event=>{
 const c=editorRecovery;if(!c||pendingWrite)return;
 try{
  assertEditorRecovery(c);
  if(event.target.checked){c.enabled=true;c.last=null;el("tl-draft-recovery-discard").hidden=false;captureEditorRecovery();}
  else{clearTeacherDraftRecovery(sessionStorage,c.scope);c.enabled=false;c.last=null;el("tl-draft-recovery-discard").hidden=true;recoveryNotice("Tab recovery disabled; private recovery copy removed.");}
 }catch(error){event.target.checked=c.enabled;recoveryNotice(error.message);}
});
window.addEventListener("pagehide",captureEditorRecovery);
document.addEventListener("visibilitychange",()=>{if(document.visibilityState==="hidden")captureEditorRecovery();});

function edit(item){
  if(item.defaultSubmissionSource==="multiple_answer"&&!multipleAnswerDraftReady){say("Multiple-answer preparation is not available yet. Refresh and retry.");return;}
  clearAuthoringAI();editorCreateKey=null;editing=item;editorStatus();
  form.elements.title.value=item.title;
  form.elements.description.value=item.description||"";
  form.elements.instructions.value=item.instructions||"";
  form.elements.subject.value=item.subject||"General";
  form.elements.assessmentType.value=item.assessmentType||"Assessment";
  form.elements.defaultSubmissionSource.value=item.defaultSubmissionSource||"text";
  loadChoiceQuestions(item.multipleAnswerQuestions||item.multipleChoiceQuestions||[]);loadIdentificationQuestions(item.identificationQuestions||[]);loadMatchingDraft(item.matchingGroups||[],item.matchingSettings);
  form.elements.shuffleQuestions.checked=item.choiceSettings?.shuffleQuestions===true;
  form.elements.shuffleChoices.checked=item.choiceSettings?.shuffleChoices===true;
  form.elements.studioProjectProfile.value=item.studioProjectProfile||"auto";
  toggleStudioProjectProfile();
  form.elements.checkingInstructions.value=item.checkingInstructions||"";
  form.elements.personalizationMode.value=personalized(item)?"personalized":"standard";
  form.elements.variationGuidance.value=item.personalization?.variationGuidance||"";
  togglePersonalizationFields();
  form.elements.rubric.value=(item.rubric||[]).map(criterion=>criterion.name+" | "+criterion.points).join("\n");
  form.querySelector("h2").textContent="Edit private draft";
  form.querySelector('button[type="submit"]').textContent="Save draft revision";
  if(editorDialog){editorDialog.showModal();beginEditorRecovery(item);}else form.scrollIntoView({behavior:"smooth",block:"start"});
  form.elements.title.focus();
}
function resetEditor({close=true}={}){
  stopEditorRecovery();clearAuthoringAI();editorCreateKey=null;editing=null;editorStatus();form.reset();loadChoiceQuestions();loadIdentificationQuestions();loadMatchingDraft();
  if(form.elements.studioProjectProfile)form.elements.studioProjectProfile.value="auto";
  toggleStudioProjectProfile();togglePersonalizationFields();
  form.querySelector("h2").textContent="New private blueprint";
  form.querySelector('button[type="submit"]').textContent="Create private assessment";
  if(close&&editorDialog?.open)editorDialog.close();
}
function openNewEditor(){
  resetEditor({close:false});
  if(editorDialog){editorDialog.showModal();beginEditorRecovery(null);}
  form.elements.title.focus();
}
async function migrateOwnedLegacyAssessments(){
  try{
    const result=await performScoped(migrationApi,"list_legacy");
    const pending=(result.items||[]).filter(item=>!item.alreadyImported);
    if(!pending.length)return {migrated:0,total:(result.items||[]).length};
    say("Migrating "+pending.length+" existing Repository Management assessment"+(pending.length===1?"":"s")+" into Assessment Studio…");
    let migrated=0,failed=0;
    for(const item of pending){
      try{
        await performScoped(migrationApi,"import_legacy",{legacyAssessmentId:item.legacyAssessmentId});
        migrated++;
      }catch(error){
        failed++;
        console.warn("Legacy assessment migration skipped:",item.legacyAssessmentId,error);
      }
    }
    return {migrated,failed,total:(result.items||[]).length};
  }catch(error){
    console.warn("Automatic legacy assessment migration unavailable:",error);
    return {migrated:0,total:0,error};
  }
}
async function refresh(){
  // The V4 deployed list is not the authoritative source for historical
  // Repository Management deployments. Read their owner-scoped summaries
  // separately without importing, re-deploying or mutating legacy records.
  const legacyRead=(async()=>{
    try{return await performScoped(migrationApi,"list_legacy_deployments");}
    catch(error){
      // Older deployed school callables may not yet have the dedicated list.
      // The existing owner-scoped legacy listing carries the same deployment
      // summaries and is already used by the assessment migration.
      try{
        const fallback=await performScoped(migrationApi,"list_legacy");
        return {items:(fallback.items||[]).filter(row=>row.deploymentCount>0)};
      }catch(fallbackError){
        console.warn("Legacy deployment listing unavailable:",error,fallbackError);
        return {items:[],error:String(fallbackError?.message||"Service unavailable")};
      }
    }
  })();
  const archiveFetchEpoch=++archivedEpoch;
  const [result,deployed,historical,archived]=await Promise.all([
    perform("list"),performScoped(scopedAssessmentApi,"list_teacher"),legacyRead,
    filter==="archived"?perform("list_archived"):Promise.resolve(null)
  ]);
  choiceContentReady=result.choiceContentVersion===1&&deployed.choiceContentVersion===1;
  choiceLearningSupportReady=result.choiceLearningSupportVersion===1&&deployed.choiceLearningSupportVersion===1;
  multipleAnswerDraftReady=result.multipleAnswerDraftVersion===1;
  multipleAnswerPreparationReady=multipleAnswerDraftReady&&deployed.multipleAnswerPreparationVersion===1;
  form.elements.defaultSubmissionSource.querySelector('option[value="multiple_answer"]').textContent=multipleAnswerPreparationReady?"Multiple answer · prepare classes":"Multiple answer · private draft";
  form.elements.defaultSubmissionSource.querySelector('option[value="multiple_answer"]').disabled=!multipleAnswerDraftReady;
  matchingDraftReady=result.matchingDraftVersion===1;
  matchingDeploymentReady=matchingDraftReady&&deployed.matchingDeploymentVersion===1;
  form.elements.defaultSubmissionSource.querySelector('option[value="matching"]').textContent=matchingDeploymentReady?"Matching Type":"Matching Type · private draft";
  form.elements.defaultSubmissionSource.querySelector('option[value="matching"]').disabled=!matchingDraftReady;
  identificationDraftReady=result.identificationDraftVersion===1;
  identificationDeploymentReady=identificationDraftReady&&deployed.identificationDeploymentVersion===1;
  const identificationOption=form.elements.defaultSubmissionSource.querySelector('option[value="identification"]');
  identificationOption.disabled=!identificationDraftReady;
  identificationOption.textContent=identificationDeploymentReady?"Identification":"Identification · private draft";
  el("tl-identification-description").textContent=identificationDeploymentReady
    ?"Set questions and accepted answers. Each class deployment freezes its own private key; alternate-answer approval is available after the submission window ends and before results are released."
    :"Prepare private questions and accepted answers. Deployment is not yet enabled for this school.";
  for(const id of ["tl-choice-questions","tl-identification-questions"])for(const row of el(id).children)row.syncHintPolicy?.();
  items=result.items||[];
  if(archiveFetchEpoch===archivedEpoch){
    archivedItems=archived?.items||[];
    archivedNextCursor=archived?.nextCursor||null;
    archivedLoading=false;
  }
  deployments=deployed.assessments||[];
  legacyDeploymentHistory=historical.items||[];
  legacyDeploymentWarning=historical.error||"";
  deploymentOfferingNames=new Map();
  if(filter==="deployed"){
    try{
      const options=await performScoped(schoolAcademicsApi,"planning_options",{assignmentScope:"teacher"});
      for(const offering of options.offerings||[])
        if(offering.offeringId)deploymentOfferingNames.set(offering.offeringId,deploymentOfferingLabel(offering));
    }catch(error){
      console.warn("Class labels unavailable; showing stable offering identifiers.",error);
    }
  }
  render();
  if(result.truncated||archived?.truncated)say("Only the first assessment records are shown. Pagination is required for more.");
  if(filter==="deployed"&&legacyDeploymentWarning)
    say("School deployments loaded, but historical deployments could not be checked. The original records are unchanged.");
}
document.querySelectorAll("[data-filter]").forEach(button=>button.addEventListener("click",()=>{
  filter=button.dataset.filter;
  const url=new URL(location.href);url.searchParams.set("view",filter);url.searchParams.delete("task");requestedDeployment="";history.replaceState(null,"",url);
  if(filter!=="deployed"&&finalSaveRefreshTimer){
    clearTimeout(finalSaveRefreshTimer);finalSaveRefreshTimer=null;
  }
  if(filter==="archived"||(filter==="deployed"&&!deploymentOfferingNames.size))
    void refresh().catch(error=>say(error.message));
  else render();
}));
el("tl-new-assessment")?.addEventListener("click",openNewEditor);
el("tl-editor-cancel")?.addEventListener("click",()=>{if(!pendingWrite)editorDialog?.close();});
editorDialog?.addEventListener("cancel",event=>{if(pendingWrite)event.preventDefault();});
editorDialog?.addEventListener("close",()=>{stopEditorRecovery({capture:true});clearAuthoringAI();});
el("tl-refresh").addEventListener("click",()=>void refresh().catch(error=>say(error.message)));

form.addEventListener("invalid",event=>{
  const field=event.target;
  if(!field.matches("input,textarea,select"))return;
  const row=field.closest(".tl-choice-row");
  field.setAttribute("aria-invalid","true");
  if(row){row.classList.add("tl-invalid");const error=row.querySelector(".tl-choice-error");error.hidden=false;error.textContent=row.querySelector("[data-choice-heading]").textContent+": "+field.validationMessage;}
  editorStatus(field.validationMessage||"Complete the required fields before saving.");
},true);
form.addEventListener("input",event=>event.target.removeAttribute?.("aria-invalid"));
form.elements.assessmentType.addEventListener("change",()=>{for(const id of ["tl-choice-questions","tl-identification-questions"])for(const row of el(id).children)row.syncHintPolicy?.();});
form.addEventListener("submit",event=>{
  event.preventDefault();if(pendingWrite||!form.reportValidity())return;
  editorStatus();
  const data=new FormData(form);
  if(!String(data.get("title")||"").trim()){editorStatus("Enter an assessment title.");form.elements.title.setAttribute("aria-invalid","true");form.elements.title.focus();return;}
  if(!String(data.get("subject")||"").trim()){editorStatus("Enter a subject.");form.elements.subject.setAttribute("aria-invalid","true");form.elements.subject.focus();return;}
  let criteria,choiceQuestions,identificationQuestions,matchingGroups;
  const isMultiple=data.get("defaultSubmissionSource")==="multiple_answer",isChoice=data.get("defaultSubmissionSource")==="multiple_choice"||isMultiple,isIdentification=data.get("defaultSubmissionSource")==="identification",isMatching=data.get("defaultSubmissionSource")==="matching";
  try{if(isMultiple&&!multipleAnswerDraftReady)throw Error("Multiple-answer preparation is not available yet. Refresh and retry.");
    if(isMatching&&!matchingDraftReady)throw Error("Matching preparation is not available yet. Refresh and retry.");
    if(isIdentification&&!identificationDraftReady)throw Error("Identification preparation is not available yet. Refresh and retry.");
    choiceQuestions=isChoice?readChoiceQuestions(isMultiple):null;identificationQuestions=isIdentification?readIdentificationQuestions():null;matchingGroups=isMatching?readMatchingDraft(matchingEditor.snapshot()):null;criteria=isChoice||isIdentification||isMatching?[]:parseRubric(data.get("rubric"));
    if(isChoice&&!choiceContentReady&&choiceQuestions.some(q=>q.contentFormat||q.image||q.options.some(o=>o.contentFormat||o.image)))throw Error("Formatting service is not available yet. Refresh and retry without losing your draft.");
    if(isChoice&&!choiceLearningSupportReady&&choiceQuestions.some(q=>q.learningSupport))throw Error("Hint and feedback service is not available yet. Refresh and retry without losing your draft.");}
  catch(error){say(error.message);editorStatus(error.message);if(!isChoice&&!isIdentification&&!isMatching)form.elements.rubric.focus();return;}
  const isPersonalized=String(data.get("personalizationMode")||"standard")==="personalized";
  const blueprint={
    title:String(data.get("title")||""),description:String(data.get("description")||""),
    instructions:String(data.get("instructions")||""),subject:String(data.get("subject")||"General"),
    assessmentType:String(data.get("assessmentType")||"Assessment"),
    defaultSubmissionSource:String(data.get("defaultSubmissionSource")||"text"),
    studioProjectProfile:String(data.get("studioProjectProfile")||"auto"),
    checkingInstructions:String(data.get("checkingInstructions")||""),rubric:criteria,
    ...(isChoice?{...(isMultiple?{multipleAnswerQuestions:choiceQuestions,multipleAnswerDraftVersion:1}:{multipleChoiceQuestions:choiceQuestions}),choiceContentVersion:1,...(choiceLearningSupportReady?{choiceLearningSupportVersion:1}:{}),choiceSettings:{version:1,shuffleQuestions:data.has("shuffleQuestions"),shuffleChoices:data.has("shuffleChoices")}}:{}),
    ...(isIdentification?{identificationQuestions,identificationDraftVersion:1}:{}),
    ...(isMatching?{matchingGroups,matchingSettings:matchingSettings(),matchingDraftVersion:1}:{}),
    personalization:isPersonalized?{
      enabled:true,mode:"ai_blueprint_pool_v1",
      variantTarget:editing?.personalization?.variantTarget||10,
      variationGuidance:String(data.get("variationGuidance")||"")
    }:{enabled:false,mode:"standard"}
  };
  const action=editing?"update":"create",details=editing?{
    resourceId:editing.id,expectedRevision:editing.contentRevision,blueprint
  }:{blueprint,requestKey:editorCreateKey??=crypto.randomUUID()};
  captureEditorRecovery();
  editorStatus("Saving your assessment…");
  const controls=[...form.querySelectorAll("button,input,textarea,select")].filter(control=>!control.disabled);
  controls.forEach(control=>control.disabled=true);
  void write(action,details,action==="create"?"Private assessment created.":"Assessment draft updated.")
    .then(()=>{controls.forEach(control=>control.disabled=false);stopEditorRecovery({confirmed:true});resetEditor();})
    .catch(error=>{controls.forEach(control=>control.disabled=false);editorStatus((error?.message||"Assessment save could not be confirmed.")+(action==="create"?" Retry the same draft to recover the save without creating a duplicate. If the content changed, refresh your library first.":" Reload and compare the saved revision if the outcome is uncertain."));});
});
async function share(item){
  const turn=++shareEpoch;sharing=item;recipientsReady=false;el("tl-share-title").textContent=item.title;
  el("tl-recipients").textContent="Loading verified teachers…";
  const radios=[...shareDialog.querySelectorAll('input[name="visibility"]')];
  radios.forEach(radio=>radio.checked=radio.value===item.visibility);
  toggleRecipients();
  shareDialog.showModal();
  try{
    const data=await perform("recipients");
    if(turn!==shareEpoch||!shareDialog.open||sharing?.id!==item.id)return;
    recipientsReady=true;const host=el("tl-recipients");host.replaceChildren();
    for(const teacher of data.teachers||[]){
      const label=document.createElement("label");label.style.cssText="display:flex;gap:.6rem;align-items:center;padding:.55rem 0";
      const check=document.createElement("input");check.type="checkbox";check.value=teacher.uid;
      check.checked=(item.sharedWithUids||[]).includes(teacher.uid);
      const caption=document.createElement("span");caption.textContent=teacher.name;
      label.append(check,caption);host.append(label);
    }
    if(!host.children.length){
      const empty=document.createElement("p");empty.className="tl-muted";
      empty.textContent="There are no other active teachers in this school.";host.append(empty);
    }
    if(data.truncated){
      const warning=document.createElement("p");warning.textContent="Showing the first 100 active teachers.";host.append(warning);
    }
  }catch(error){if(turn===shareEpoch&&shareDialog.open){el("tl-recipients").textContent="Teacher directory not available. Reopen sharing to retry.";say(error?.message||"Teacher directory unavailable.");}}
}
function toggleRecipients(){
  const chosen=shareDialog.querySelector('input[name="visibility"]:checked')?.value;
  el("tl-recipient-container").hidden=chosen!=="selected_teachers";
}
shareDialog.querySelectorAll('input[name="visibility"]').forEach(radio=>
  radio.addEventListener("change",toggleRecipients));
el("tl-cancel-share").addEventListener("click",()=>{if(!pendingWrite)shareDialog.close();});
shareDialog.addEventListener("cancel",event=>{if(pendingWrite)event.preventDefault();});
shareDialog.addEventListener("close",()=>{++shareEpoch;sharing=null;recipientsReady=false;});
el("tl-share-form").addEventListener("submit",event=>{
  event.preventDefault();if(!sharing||pendingWrite)return;
  const visibility=shareDialog.querySelector('input[name="visibility"]:checked')?.value;
  const teacherUids=visibility==="selected_teachers"?
    [...el("tl-recipients").querySelectorAll('input:checked')].map(input=>input.value):[];
  if(visibility==="selected_teachers"&&!recipientsReady){say("Wait for the verified teacher list before saving.");return;}
  if(visibility==="selected_teachers"&&!teacherUids.length){
    say("Select at least one verified school teacher.");return;
  }
  void write("share",{resourceId:sharing.id,visibility,teacherUids},
    "Assessment sharing updated. Recipients receive view and independent copy rights only.")
    .then(()=>{shareDialog.close();sharing=null;}).catch(()=>{});
});
async function setPublication(task,publish){
  if(pendingWrite)return;
  if(publish&&task.submissionSource==="multiple_answer"){say("Multiple-answer classroom publication is not enabled.");return;}
  if(publish&&task.submissionSource==="matching"&&!matchingDeploymentReady){say("Matching publication is not enabled for this school.");return;}
  const action=publish?"publish":"unpublish";
  if(!confirm(publish?
    "Publish this prepared assessment to enrolled students? Assignment notifications will be sent now.":
    "Unpublish this assessment? Existing submissions and grades are preserved, but the task will disappear from student assignment lists until republished."))return;
  pendingWrite=true;
  try{
    say(publish?"Publishing assessment to students…":"Removing assessment from student assignment lists…");
    const result=await performScoped(scopedAssessmentApi,action,{
      taskId:task.taskId,expectedRevision:task.revision||1
    });
    await refreshAfterWrite(result.alreadyCurrent?
      "Assessment publication was already in the requested state.":
      publish?"Assessment published. Enrolled students can now see it.":
        "Assessment unpublished. Existing evidence and grades were preserved.");
  }catch(error){say(error?.message||"Assessment publication could not be changed.");}
  finally{pendingWrite=false;}
}
async function showExamCloseSnapshot(task,epoch,student){
  const holder=document.getElementById("schoolAssessmentStudioHost")||document.body;
  let dialog=document.getElementById("tl-closed-exam-source");
  if(!dialog){
    dialog=document.createElement("dialog");dialog.id="tl-closed-exam-source";
    dialog.className="tl-dialog";
    dialog.style.cssText="width:min(880px,calc(100vw - 20px));max-height:92dvh;overflow:auto;border:0;border-radius:16px;padding:0;box-shadow:0 24px 90px #02061788;";
    const root=document.createElement("section");root.className="bg-white p-4 sm:p-6";
    const header=document.createElement("div");header.className="flex items-center justify-between gap-3";
    const heading=document.createElement("h2");heading.id="tl-close-source-title";
    heading.className="text-lg font-extrabold text-slate-900";
    const close=document.createElement("button");close.textContent="Close";close.className="tl-action alt";
    close.type="button";close.addEventListener("click",()=>dialog.close());
    header.append(heading,close);
    const meta=document.createElement("p");meta.id="tl-close-source-meta";
    meta.className="mt-2 text-xs text-slate-600";
    const label=document.createElement("label");label.className="mt-4 block text-sm font-bold text-slate-700";
    label.textContent="Saved file / project data";
    const fileSelect=document.createElement("select");fileSelect.id="tl-close-source-file";
    fileSelect.className="tl-input";label.append(fileSelect);
    const pre=document.createElement("pre");pre.id="tl-close-source-code";
    pre.className="mt-3 max-h-[60dvh] overflow-auto rounded-lg bg-slate-950 p-4 text-xs leading-6 text-slate-100";
    pre.style.tabSize="4";
    root.append(header,meta,label,pre);
    root.insertBefore(label,pre);dialog.append(root);holder.append(dialog);
  }
  const title=dialog.querySelector("#tl-close-source-title"),
    meta=dialog.querySelector("#tl-close-source-meta"),
    fileSelect=dialog.querySelector("#tl-close-source-file"),
    pre=dialog.querySelector("#tl-close-source-code");
  title.textContent=student.displayName+" · Session "+epoch;
  meta.textContent="Loading the immutable school-received project checkpoint…";
  fileSelect.replaceChildren();fileSelect.disabled=true;pre.textContent="";
  if(!dialog.open)dialog.showModal();
  try{
    const frozen=await performScoped(scopedAssessmentApi,"exam_close_project",{
      taskId:task.taskId,sessionEpoch:epoch,studentUid:student.receiptStudentUid||student.studentUid
    });
    if(!dialog.open)return;
    meta.textContent="School received project revision "+frozen.projectRevision+
      (frozen.savedAt?" · "+new Date(frozen.savedAt).toLocaleString():"")+
      " · Project SHA-256 "+String(frozen.contentDigest||"").slice(0,20)+
      "… · Evidence of the server-received checkpoint, not a graded submission.";
    const files=Array.isArray(frozen.files)?frozen.files:[];
    fileSelect.replaceChildren();
    for(let i=0;i<files.length;i++){
      const option=document.createElement("option");
      option.value=String(i);option.textContent=files[i].path||"Source file "+(i+1);fileSelect.append(option);
    }
    const artifacts=frozen.artifacts||{};
    for(const [key,label] of [
      ["database","Database tables / history"],["design","Design / diagrams"],
      ["config","Project configuration"],["workspace","Workspace structure"],
      ["evidence","Execution evidence"],["assessment","Assessment binding"]
    ]){
      if(!Object.prototype.hasOwnProperty.call(artifacts,key))continue;
      const option=document.createElement("option");option.value="artifact:"+key;
      option.textContent=label;fileSelect.append(option);
    }
    const renderFile=()=>{
      const value=String(fileSelect.value||"");
      if(value.startsWith("artifact:")){
        const key=value.slice(9);
        pre.textContent=JSON.stringify(artifacts[key]??{},null,2);
      }else pre.textContent=files[Number(value)||0]?.content||"";
    };
    fileSelect.onchange=renderFile;fileSelect.disabled=!fileSelect.options.length;
    pre.textContent=fileSelect.options.length?"": "No files or project artifacts were captured.";
    if(fileSelect.options.length)renderFile();
  }catch(error){
    if(dialog.open){
      meta.textContent=error?.message||"The saved exam source could not be opened.";
      pre.textContent="No source content was returned.";
    }
  }
}
async function showExamCloseReport(task){
  if(pendingWrite)return;
  const holder=document.getElementById("schoolAssessmentStudioHost")||document.body;
  let dialog=document.getElementById("tl-close-checkpoint-report");
  if(!dialog){
    dialog=document.createElement("dialog");
    dialog.id="tl-close-checkpoint-report";
    dialog.className="tl-dialog";
    dialog.style.cssText="width:min(760px,calc(100vw - 20px));max-height:90dvh;overflow:auto;border:0;border-radius:16px;padding:0;box-shadow:0 24px 90px #02061766;";
    const body=document.createElement("div");
    body.className="p-4 sm:p-6 bg-white text-slate-900";
    const header=document.createElement("div");header.className="flex items-start justify-between gap-3";
    const heading=document.createElement("h2");heading.id="tl-close-report-title";heading.className="text-xl font-extrabold";
    heading.textContent="Practical exam · Final save checkpoints";
    const close=document.createElement("button");close.type="button";close.className="tl-action alt";
    close.textContent="Close";close.addEventListener("click",()=>dialog.close());
    header.append(heading,close);
    const help=document.createElement("p");help.className="mt-2 text-sm text-slate-600";
    help.textContent="This is a cloud-confirmed progress checkpoint, not a formal submission or grade. Students with no final checkpoint may still have an earlier autosaved school revision.";
    const controls=document.createElement("div");controls.className="mt-4 flex flex-wrap items-end gap-3";
    const label=document.createElement("label");label.className="text-sm font-semibold";
    label.textContent="Class session";
    const select=document.createElement("select");select.id="tl-close-report-session";
    select.className="tl-input";select.style.minWidth="150px";
    label.append(select);
    const olderLabel=document.createElement("label");olderLabel.className="text-sm font-semibold";
    olderLabel.textContent="Earlier session number";
    const older=document.createElement("input");older.id="tl-close-report-older";older.type="number";
    older.className="tl-input";older.min="1";older.step="1";
    older.placeholder="e.g. 1";older.style.width="110px";olderLabel.append(older);
    const refresh=document.createElement("button");refresh.id="tl-close-report-refresh";refresh.type="button";
    refresh.className="tl-action";refresh.textContent="Refresh confirmations";
    const exportButton=document.createElement("button");exportButton.id="tl-close-report-export";
    exportButton.type="button";exportButton.className="tl-action alt";
    exportButton.textContent="Export receipt CSV";exportButton.disabled=true;
    controls.append(label,olderLabel,refresh,exportButton);
    const summary=document.createElement("p");summary.id="tl-close-report-summary";
    summary.className="mt-3 text-sm font-bold text-slate-700";summary.setAttribute("role","status");
    const tableWrap=document.createElement("div");tableWrap.id="tl-close-report-table";
    tableWrap.className="mt-3 overflow-x-auto rounded-lg border border-slate-200";
    body.append(header,help,controls,summary,tableWrap);dialog.append(body);holder.append(dialog);
  }
  const title=dialog.querySelector("#tl-close-report-title"),
    select=dialog.querySelector("#tl-close-report-session"),
    older=dialog.querySelector("#tl-close-report-older"),
    refresh=dialog.querySelector("#tl-close-report-refresh"),
    exportButton=dialog.querySelector("#tl-close-report-export"),
    summary=dialog.querySelector("#tl-close-report-summary"),
    tableWrap=dialog.querySelector("#tl-close-report-table");
  title.textContent=task.title+" · Final cloud save checkpoints";
  select.replaceChildren();
  const current=Number(task.manualSessionEpoch||0);
  for(let epoch=current;epoch>=Math.max(1,current-19);epoch--){
    const option=document.createElement("option");option.value=String(epoch);
    option.textContent="Class session "+epoch;select.append(option);
  }
  older.max=String(current);
  older.value="";
  let generation=0,lastReport=null;
  exportButton.disabled=true;
  exportButton.onclick=()=>{
    if(!lastReport)return;
    const escapeCsv=value=>{
      let cell=String(value??"");
      // Imported student names can be spreadsheet formulas. Preserve the
      // literal value rather than executing it in Excel/Sheets after export.
      if(/^[\s]*[=+@-]/.test(cell))cell="'"+cell;
      return '"'+cell.replaceAll('"','""')+'"';
    };
    const rows=[
      ["Session","Student","Saved account UID","Final checkpoint","Project revision","Saved at","Project SHA-256","Source SHA-256","Payload bytes"],
      ...(lastReport.students||[]).map(student=>[
        lastReport.sessionEpoch,student.displayName,student.receiptStudentUid||student.studentUid||"",
        student.checkpointConfirmed?"Confirmed":lastReport.sessionClosed?"Unconfirmed":"In progress",
        student.projectRevision||"",
        student.savedAt?new Date(student.savedAt).toISOString():"",
        student.contentDigest||"",student.sourceDigest||"",student.payloadBytes||0
      ])
    ];
    const csv=rows.map(row=>row.map(escapeCsv).join(",")).join("\r\n");
    const url=URL.createObjectURL(new Blob(["\ufeff",csv],{type:"text/csv;charset=utf-8"}));
    const link=document.createElement("a");link.href=url;
    link.download="adminerva-exam-checkpoints-"+lastReport.taskId.slice(0,20)+
      "-session-"+lastReport.sessionEpoch+".csv";
    document.body.append(link);link.click();link.remove();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  };
  const load=async()=>{
    const epoch=Number(older.value||select.value),turn=++generation;
    if(!Number.isSafeInteger(epoch)||epoch<1||epoch>current){
      summary.textContent="Choose a valid class session number.";return;
    }
    refresh.disabled=true;lastReport=null;exportButton.disabled=true;
    summary.textContent="Loading school-confirmed checkpoints…";
    tableWrap.replaceChildren();
    try{
      const report=await performScoped(scopedAssessmentApi,"exam_close_report",{
        taskId:task.taskId,sessionEpoch:epoch
      });
      if(turn!==generation||!dialog.open)return;
      lastReport=report;exportButton.disabled=false;
      summary.textContent=report.sessionClosed
        ?report.confirmed+" of "+report.enrolledStudents+
          " students have a confirmed final cloud save for class session "+report.sessionEpoch+"."
        :"Class session "+report.sessionEpoch+" is still open. Final checkpoints are not expected until the teacher closes it.";
      const payloadBytes=Number(report.confirmedPayloadBytes||0);
      if(payloadBytes>0)
        summary.textContent+=" Approximate retained source/project payload: "+
          (payloadBytes/1048576).toFixed(2)+" MiB (excludes Firestore overhead).";
      if(report.rosterSource==="capture_pending")
        summary.textContent+=" School roster capture is still processing; the current enrollment shown is provisional. Refresh to check again.";
      else if(report.rosterSource!=="close_snapshot")
        summary.textContent+=" Historical roster unavailable; showing the current enrollment roster.";
      const table=document.createElement("table");table.className="min-w-full text-left text-sm";
      const thead=document.createElement("thead");thead.className="bg-slate-100";
      const headings=document.createElement("tr");
      for(const label of ["Student","Final checkpoint","Project revision","Confirmed at","Saved code"]){
        const th=document.createElement("th");th.className="px-3 py-2 font-bold";th.textContent=label;
        headings.append(th);
      }
      thead.append(headings);table.append(thead);
      const tbody=document.createElement("tbody");
      for(const student of report.students||[]){
        const tr=document.createElement("tr");tr.className="border-t border-slate-200";
        const cells=[
          student.displayName||"Student",
          student.checkpointConfirmed?"Saved to school cloud":report.sessionClosed?"Unconfirmed":"In progress",
          student.projectRevision?"Revision "+student.projectRevision:"—",
          student.savedAt?new Date(student.savedAt).toLocaleString():"—"
        ];
        cells.forEach((value,index)=>{
          const td=document.createElement("td");td.className="px-3 py-2 align-top";
          if(index===1)td.className+=" font-bold "+
            (student.checkpointConfirmed?"text-emerald-700":"text-amber-800");
          td.textContent=value;tr.append(td);
        });
        const codeCell=document.createElement("td");codeCell.className="px-3 py-2";
        if(student.checkpointConfirmed&&(student.receiptStudentUid||student.studentUid)){
          const inspect=document.createElement("button");inspect.type="button";
          inspect.className="tl-action alt";inspect.textContent="View code";
          inspect.addEventListener("click",()=>void showExamCloseSnapshot(task,epoch,student));
          codeCell.append(inspect);
        }else codeCell.textContent="—";
        tr.append(codeCell);
        tbody.append(tr);
      }
      table.append(tbody);tableWrap.replaceChildren(table);
      if(!tbody.children.length)
        summary.textContent+=report.rosterSource==="close_snapshot"
          ?" No students were recorded in this session's closing roster."
          :" There are no currently enrolled students in the provisional roster.";
    }catch(error){
      if(turn===generation)summary.textContent=error?.message||"Could not load final exam save confirmations.";
    }finally{if(turn===generation)refresh.disabled=false;}
  };
  select.onchange=()=>{older.value="";void load();};
  older.onchange=()=>void load();
  refresh.onclick=()=>void load();
  if(!dialog.open)dialog.showModal();
  void load();
}

async function setExamOpening(task,opening){
  if(pendingWrite)return;
  if(!confirm(opening?
    "Open this Studio examination for the assigned section now? Students will be able to see their tasks and create or resume their assessment project.":
    "Close this section's Studio exam now? All connected student editors will lock on their next session check, final school cloud saves will be requested, and students will automatically leave once their save is confirmed."))return;
  pendingWrite=true;
  try{
    say(opening?"Opening this section's Studio exam…":"Closing this section's Studio exam and locking student sessions…");
    await performScoped(scopedAssessmentApi,opening?"open_exam":"close_exam",{
      taskId:task.taskId,expectedRevision:task.revision||1
    });
    await refreshAfterWrite(task.title+(opening?" is open for this section.":" is closed for this class session. Student sessions are finalizing their cloud checkpoints."));
  }catch(error){say(error?.message||"Exam access could not be changed.");}
  finally{pendingWrite=false;}
}
const MAX_BULK_DEPLOYMENTS=20;
let deployOfferings=[],deploySelectedOfferings=new Set(),deploySucceededOfferings=new Set(),
  deployRequestKeys=new Map(),deployDatePicker=null,deployTimesEdited=false,deployAttempted=false,deployRangePending=false,
  deployVariantReview=null,deployVariantLoading=false,deployRun=null;
function deploymentRecoveryScope(lease,blueprintId){return {uid:lease.uid,schoolId:lease.schoolId,blueprintId};}
function deploymentRecoveryRecord(run){return {version:1,uid:run.lease.uid,schoolId:run.lease.schoolId,settings:run.settings,entries:run.ids.map(offeringId=>({offeringId,requestKey:deployRequestKeys.get(offeringId),confirmed:deploySucceededOfferings.has(offeringId)}))};}
function persistDeploymentRecovery(run){
 picker.scope.assertLease(run.lease);
 if(auth.currentUser?.uid!==run.lease.uid)throw Error("The verified account changed.");
 return writeDeploymentRecovery(localStorage,deploymentRecoveryScope(run.lease,run.settings.blueprintId),deploymentRecoveryRecord(run));
}
function deploySelectionKey(){return [...deploySelectedOfferings].sort().join("|");}
function syncDeploymentPersonalizationReview(){
  if(!deploying||!personalized(deploying)||!personalizationState?.calculated||
     !personalizingOfferings.length||personalizing?.id!==deploying.id)return;
  const key=[...personalizingOfferings].sort().join("|");
  if(key!==deploySelectionKey())return;
  deployVariantReview={key,ready:personalizationState.ready===true,status:personalizationState};
  renderDeploymentOfferings();
}
function updateDeploymentVariantMessage(){
  const review=el("tl-deploy-variant-review");
  if(!review)return;
  const existing=previouslyDeployedOfferingIds().size,ids=[...deploySelectedOfferings];
  const applicable=personalized(deploying);
  review.hidden=!applicable;
  if(!applicable)return;
  if(!ids.length){
    review.textContent=existing
      ?existing+" class deployment(s) already exist for this blueprint. Their original student variants are preserved. Select only a new class if you need another deployment."
      :deploying?.legacyImport?.assessmentId
        ?"This is a legacy-imported blueprint. Its original personalized tasks and completed student submissions remain in Repository Management. Open the historical assessment to review them; select a new class only if you intend another deployment."
        :"Choose at least one assigned class. Variant requirements will be calculated automatically.";
    return;
  }
  if(deployVariantLoading){
    review.textContent="Checking verified class rosters and existing private variants…";
    return;
  }
  const plan=deployVariantReview&&(deployAttempted||deployVariantReview.key===deploySelectionKey())?deployVariantReview:null;
  if(!plan){
    review.textContent="Deployment settings are ready. Continue to calculate variants for "+ids.length+
      " class(es); no variants will be regenerated if the existing pool is sufficient.";
    return;
  }
  const data=plan.status;
  review.textContent="Current students: "+Number(data.roster?.totalStudents||0)+
    " across "+ids.length+" class(es) · largest class "+Number(data.roster?.largestClass||0)+
    " · needed pool "+Number(data.variantTarget||0)+" · existing pool "+Number(data.count||0)+
    (plan.ready?" · ready, no additional variants required.":" · complete or activate the pool before deploying.");
}
async function reviewDeploymentPersonalization(item,ids){
  if(deployVariantLoading||pendingWrite||!item||!ids.length)return;
  const key=[...ids].sort().join("|"),turn=deployEpoch;
  deployVariantLoading=true;renderDeploymentOfferings();
  try{
    const state=await perform("personalization_status",{resourceId:item.id,offeringIds:ids});
    if(state?.calculated!==true)
      throw Error("Roster-based personalization is not available on the school backend yet. Existing deployments are unchanged; deploy the matching school Functions release before continuing.");
    if(deploying!==item||turn!==deployEpoch||deploySelectionKey()!==key||
       !el("tl-deploy-dialog").open)return;
    deployVariantReview={key,ready:state.ready===true,status:state};
    renderDeploymentOfferings();
    if(!state.ready)await loadPersonalization(item,ids,state);
  }catch(error){
    el("tl-deploy-feedback").textContent=error?.message||"Could not calculate the class variant requirement.";
    say("Variant requirements could not be verified. Try again.");
  }finally{
    deployVariantLoading=false;
    if(el("tl-deploy-dialog").open)renderDeploymentOfferings();
  }
}


function deploymentOfferingLabel(offering){
  return [offering.subjectName||offering.subjectId||"Subject",
    offering.sectionName||offering.sectionId||"Section",
    offering.yearName||offering.yearId,
    offering.termName||offering.termId].filter(Boolean).join(" · ");
}
function previouslyDeployedOfferingIds(){
  return new Set(deployments.filter(task=>task.blueprintId===deploying?.id &&
    task.lifecycle!=="cancelled").map(task=>task.offeringId).filter(Boolean));
}
function matchingDeployOfferings(){
  const term=el("tl-deploy-offering-search").value.trim().toLocaleLowerCase();
  return deployOfferings.filter(offering=>deploymentOfferingLabel(offering).toLocaleLowerCase().includes(term));
}
function eligibleDeploymentIds(visible,selected,existing,succeeded,limit){
  const remaining=Math.max(0,limit-selected.size),ids=[];
  for(const {offeringId:id} of visible){
    if(!id||selected.has(id)||existing.has(id)||succeeded.has(id)||ids.includes(id))continue;
    if(ids.length>=remaining)break;
    ids.push(id);
  }
  return ids;
}
function renderDeploymentOfferings(){
  if(!deployAttempted&&deployVariantReview?.key!==deploySelectionKey())deployVariantReview=null;
  const selected=el("tl-deploy-selected"),list=el("tl-deploy-offerings"),
    status=el("tl-deploy-selection-status"),existing=previouslyDeployedOfferingIds();
  const focused=document.activeElement,focusId=focused?.dataset?.deploymentOffering,
    focusWasRebuilt=Boolean(focused&&(list.contains(focused)||selected.contains(focused))),scrollTop=list.scrollTop;
  selected.replaceChildren();list.replaceChildren();
  const visible=matchingDeployOfferings(),visibleIds=new Set(visible.map(o=>o.offeringId));
  const outside=[...deploySelectedOfferings].filter(id=>!visibleIds.has(id));
  selected.hidden=!outside.length;
  if(outside.length){
    const hint=document.createElement("span");hint.className="text-xs font-semibold text-slate-600";
    hint.textContent=outside.length+" selected outside this view";selected.append(hint);
  }
  for(const id of outside){
    const offering=deployOfferings.find(entry=>entry.offeringId===id);
    if(!offering)continue;
    const chip=document.createElement("span");
    chip.className="inline-flex max-w-full items-center gap-2 rounded-full border border-blue-200 bg-blue-50 px-3 py-1 text-xs font-semibold text-blue-900";
    const label=document.createElement("span");label.className="min-w-0 break-words";
    label.textContent=deploymentOfferingLabel(offering);
    const remove=document.createElement("button");remove.type="button";remove.className="rounded-full px-1 text-blue-800 hover:bg-blue-100";
    remove.setAttribute("aria-label","Remove "+deploymentOfferingLabel(offering));
    remove.dataset.deploymentOffering=id;remove.textContent="×";remove.disabled=pendingWrite||deployAttempted;
    remove.addEventListener("click",()=>{if(deployAttempted||pendingWrite)return;deploySelectedOfferings.delete(id);deployRequestKeys.delete(id);renderDeploymentOfferings();});
    chip.append(label,remove);selected.append(chip);
  }
  for(const offering of visible){
    const already=existing.has(offering.offeringId)||deploySucceededOfferings.has(offering.offeringId);
    const label=document.createElement("label");
    label.className="flex min-h-11 cursor-pointer items-start gap-3 border-b border-slate-100 px-3 py-2 text-sm last:border-0";
    if(already)label.className+=" bg-slate-50 text-slate-500";
    const checkbox=document.createElement("input");checkbox.type="checkbox";
    checkbox.className="mt-1 h-4 w-4 shrink-0";
    checkbox.dataset.deploymentOffering=offering.offeringId;
    checkbox.checked=deploySelectedOfferings.has(offering.offeringId);
    checkbox.disabled=already||pendingWrite||deployAttempted;
    checkbox.addEventListener("change",()=>{
      if(deployAttempted||pendingWrite)return;
      if(checkbox.checked){
        if(deploySelectedOfferings.size>=MAX_BULK_DEPLOYMENTS){
          checkbox.checked=false;el("tl-deploy-feedback").textContent="Select no more than "+MAX_BULK_DEPLOYMENTS+" classes at a time.";return;
        }
        deploySelectedOfferings.add(offering.offeringId);
      }else{deploySelectedOfferings.delete(offering.offeringId);deployRequestKeys.delete(offering.offeringId);}
      renderDeploymentOfferings();
    });
    const span=document.createElement("span");span.className="min-w-0 break-words";
    span.textContent=deploymentOfferingLabel(offering)+(already?" · already deployed":"");
    label.append(checkbox,span);list.append(label);
  }
  if(!visible.length){
    const empty=document.createElement("p");empty.className="p-3 text-xs text-slate-500";
    empty.textContent=deployOfferings.length?"No classes match this search.":"No active teaching assignments available.";
    list.append(empty);
  }
  const eligible=eligibleDeploymentIds(visible,deploySelectedOfferings,existing,deploySucceededOfferings,MAX_BULK_DEPLOYMENTS);
  status.textContent=deploySelectedOfferings.size+" selected · "+visible.length+" visible · "+MAX_BULK_DEPLOYMENTS+" maximum per operation."+
    (outside.length?" "+outside.length+" selected outside this view.":"")+
    (existing.size?" Already-deployed classes cannot be selected again.":"");
  const submit=el("tl-deploy-submit");
  submit.disabled=!deployReady||!deploySelectedOfferings.size||pendingWrite||deployRangePending||deployVariantLoading;
  const reviewReady=Boolean(deployVariantReview?.ready&&
    (deployAttempted||deployVariantReview.key===deploySelectionKey()));
  submit.textContent=personalized(deploying)&&!reviewReady
    ?"Continue · check variants"
    :"Deploy to "+deploySelectedOfferings.size+" class"+(deploySelectedOfferings.size===1?"":"es");
  updateDeploymentVariantMessage();
  const selectVisible=el("tl-deploy-select-visible");
  selectVisible.textContent=eligible.length?"Select "+eligible.length+" available":"Select available";
  selectVisible.disabled=!deployReady||pendingWrite||deployAttempted||!eligible.length;
  el("tl-deploy-clear").disabled=!deploySelectedOfferings.size||pendingWrite||deployAttempted;
  list.scrollTop=scrollTop;
  if(focusWasRebuilt){
    const replacement=[...list.querySelectorAll("[data-deployment-offering]"),...selected.querySelectorAll("[data-deployment-offering]")]
      .find(control=>control.dataset.deploymentOffering===focusId&&!control.disabled);
    (replacement||el("tl-deploy-offering-search")).focus({preventScroll:true});
  }
}
function calendarDateStamp(date){
  return [date.getFullYear(),String(date.getMonth()+1).padStart(2,"0"),String(date.getDate()).padStart(2,"0")].join("-");
}
function setDeploymentRange(first,second){
  const dates=[first,second].sort((a,b)=>a.getTime()-b.getTime());
  const form=el("tl-deploy-form");
  const opensTime=deployTimesEdited?String(form.elements.opensAt.value).slice(11)||"00:00":"00:00";
  const dueTime=deployTimesEdited?String(form.elements.dueAt.value).slice(11)||"23:59":"23:59";
  form.elements.opensAt.value=calendarDateStamp(dates[0])+"T"+opensTime;
  form.elements.dueAt.value=calendarDateStamp(dates[1])+"T"+dueTime;
  deployRangePending=false;
  if(!deployAttempted)deployRequestKeys.clear();
  renderDeploymentOfferings();
  el("tl-deploy-feedback").textContent="Schedule set: "+dates[0].toLocaleDateString()+
    " to "+dates[1].toLocaleDateString()+". Review the exact times below.";
}
function ensureDeploymentCalendar(){
  if(deployDatePicker)return;
  if(typeof window.flatpickr!=="function"){
    el("tl-deploy-feedback").textContent="The two-click calendar is unavailable. Enter opening and deadline dates in the fields below.";
    return;
  }
  deployDatePicker=window.flatpickr(el("tl-deploy-date-range"),{
    mode:"range",dateFormat:"M j, Y",allowInput:false,disableMobile:true,
    // Keep the calendar in the input's local coordinate system. Appending an
    // absolutely positioned calendar to the scrollable <dialog> mixes
    // viewport and dialog scroll offsets and can place it far above the field.
    static:true,
    onOpen(_selectedDates,_dateString,instance){
      requestAnimationFrame(()=>{
        const dialog=el("tl-deploy-dialog"),calendar=instance.calendarContainer;
        if(!dialog?.open||!calendar)return;
        const dialogRect=dialog.getBoundingClientRect(),calendarRect=calendar.getBoundingClientRect();
        if(calendarRect.bottom>dialogRect.bottom-12)
          dialog.scrollBy({top:calendarRect.bottom-dialogRect.bottom+20,behavior:"auto"});
      });
    },
    onChange(selectedDates){
      if(selectedDates.length===1){
        deployRangePending=true;el("tl-deploy-feedback").textContent="Choose the second date to complete this range.";
        renderDeploymentOfferings();
      }
      if(selectedDates.length===2)setDeploymentRange(selectedDates[0],selectedDates[1]);
    }
  });
}
function freezeBulkDeploymentSettings(){
  const form=el("tl-deploy-form");
  for(const name of ["submissionSource","manualOpenRequired","opensAt","dueAt","allowLateSubmissions"])
    form.elements[name].disabled=true;
  for(const button of form.querySelectorAll("[data-deploy-range-days], #tl-deploy-custom-range"))
    button.disabled=true;
  el("tl-deploy-date-range").disabled=true;
}
async function prepareDeployment(item){
  if(pendingWrite)return;
  if(item.defaultSubmissionSource==="multiple_answer"&&!multipleAnswerPreparationReady){say("Multiple-answer classroom preparation is not enabled. Refresh before retrying.");return;}
  if(item.defaultSubmissionSource==="matching"&&!matchingDeploymentReady){say("Matching deployment is not enabled for this school. Refresh before retrying.");return;}
  if(item.defaultSubmissionSource==="identification"&&!identificationDeploymentReady){say("Identification deployment is not enabled for this school. Refresh and retry after activation.");return;}
  if(!choiceContentReady&&item.defaultSubmissionSource==="multiple_choice"&&item.multipleChoiceQuestions?.some(q=>q.contentFormat||q.image||q.options?.some(o=>o.contentFormat||o.image))){say("Formatted assessment deployment is not available yet. Refresh and retry.");return;}
  if(!choiceLearningSupportReady&&[...(item.multipleChoiceQuestions||[]),...(item.identificationQuestions||[])].some(q=>q.learningSupport)){say("Hint and feedback deployment is not available yet. Refresh and retry.");return;}
  const lease=picker.scope.lease();
  let recovered;
  try{
    if(auth.currentUser?.uid!==lease.uid)throw Error("Your signed-in account changed.");
    recovered=readDeploymentRecovery(localStorage,deploymentRecoveryScope(lease,item.id));
  }catch(error){say("Deployment recovery could not be verified. "+error.message);return;}
  const turn=++deployEpoch;deployReady=false;
  // Deployment settings come first; do not force the blueprint's old
  // variant target before knowing which new course offerings are selected.
  deploying=item;deployOfferings=[];deploySelectedOfferings.clear();deploySucceededOfferings.clear();
  deployRequestKeys.clear();deployRun=null;deployAttempted=false;deployTimesEdited=false;deployRangePending=false;
  deployVariantReview=null;deployVariantLoading=false;
  el("tl-deploy-title").textContent=item.title;
  const shuffleSummary=el("tl-deploy-choice-settings");shuffleSummary.hidden=!["multiple_choice","matching","multiple_answer"].includes(item.defaultSubmissionSource);shuffleSummary.textContent=choiceSettingsLabel(item.defaultSubmissionSource==="matching"?item.matchingSettings:item.choiceSettings)+". This order policy is frozen for the class deployment.";
  const form=el("tl-deploy-form");form.reset();
  form.elements.submissionSource.disabled=personalized(item)||["multiple_choice","identification","matching","multiple_answer"].includes(item.defaultSubmissionSource);
  form.elements.submissionSource.querySelector('option[value="multiple_choice"]').disabled=item.defaultSubmissionSource!=="multiple_choice";
  form.elements.submissionSource.querySelector('option[value="identification"]').disabled=item.defaultSubmissionSource!=="identification"||!identificationDeploymentReady;
  form.elements.submissionSource.querySelector('option[value="matching"]').disabled=item.defaultSubmissionSource!=="matching"||!matchingDeploymentReady;
  form.elements.submissionSource.querySelector('option[value="multiple_answer"]').disabled=item.defaultSubmissionSource!=="multiple_answer"||!multipleAnswerPreparationReady;
  form.elements.submissionSource.value=personalized(item)?"studio":(item.defaultSubmissionSource||"text");
  for(const name of ["manualOpenRequired","opensAt","dueAt","allowLateSubmissions"])
    form.elements[name].disabled=false;
  for(const button of form.querySelectorAll("[data-deploy-range-days], #tl-deploy-custom-range"))
    button.disabled=false;
  el("tl-deploy-date-range").disabled=false;
  el("tl-deploy-offering-search").value="";
  el("tl-deploy-feedback").textContent="";
  el("tl-deploy-forget").hidden=true;
  toggleManualOpening();
  // Practical-exam deployments default to teacher-controlled class sessions.
  form.elements.manualOpenRequired.checked=
    form.elements.submissionSource.value==="studio"&&
    /\b(?:practical\s+)?exam(?:ination)?\b/i.test(String(item.assessmentType||""));
  const now=new Date(),tomorrow=new Date(now.getTime()+24*60*60*1000);
  form.elements.opensAt.value=localDateInput(now);
  form.elements.dueAt.value=localDateInput(tomorrow);
  ensureDeploymentCalendar();
  if(deployDatePicker)deployDatePicker.clear(false);
  if(recovered){
    deployRun={lease,settings:Object.freeze(recovered.settings),ids:Object.freeze(recovered.entries.map(e=>e.offeringId))};
    deployAttempted=true;
    for(const entry of recovered.entries){
      deployRequestKeys.set(entry.offeringId,entry.requestKey);
      if(entry.confirmed)deploySucceededOfferings.add(entry.offeringId);else deploySelectedOfferings.add(entry.offeringId);
    }
    const s=recovered.settings;
    form.elements.submissionSource.value=s.submissionSource;toggleManualOpening();
    form.elements.opensAt.value=localDateInput(new Date(s.opensAt));form.elements.dueAt.value=localDateInput(new Date(s.dueAt));
    form.elements.allowLateSubmissions.checked=s.allowLateSubmissions;form.elements.manualOpenRequired.checked=s.manualOpenRequired;
    freezeBulkDeploymentSettings();
    el("tl-deploy-forget").hidden=false;
    el("tl-deploy-feedback").textContent="Recovered "+deploySucceededOfferings.size+" of "+deployRun.ids.length+" confirmed class deployments. Retry only unconfirmed requests; original settings and revision are retained."+
      (s.expectedBlueprintRevision!==item.contentRevision?" The private assessment changed; new writes using the old revision will be refused.":"");
    if(deploySucceededOfferings.size===deployRun.ids.length){
      try{clearDeploymentRecovery(localStorage,deploymentRecoveryScope(lease,item.id),recovered);}catch(error){say(error.message);return;}
      await refreshAfterWrite("All class deployments were already confirmed. Reopen the assessment to prepare additional classes.");return;
    }
  }
  el("tl-deploy-dialog").showModal();
  renderDeploymentOfferings();
  try{
    const offerings=(await performScoped(schoolAcademicsApi,"planning_options",{assignmentScope:"teacher"})).offerings||[];
    if(turn!==deployEpoch||!el("tl-deploy-dialog").open||deploying?.id!==item.id)return;
    deployOfferings=offerings.filter(o=>o?.offeringId).sort((a,b)=>
      deploymentOfferingLabel(a).localeCompare(deploymentOfferingLabel(b)));
    deployReady=deployOfferings.length>0;
    renderDeploymentOfferings();
    if(!deployReady)el("tl-deploy-feedback").textContent="No active teaching assignments are available for deployment. Existing recovery is retained.";
  }catch(error){
    el("tl-deploy-feedback").textContent=error?.message||"Could not load assigned classes.";
    say("Could not load assigned classes.");
  }
}
el("tl-deployment-settings-cancel").addEventListener("click",()=>{
  deploymentSettingsTask=null;el("tl-deployment-settings-dialog").close();
});
el("tl-deployment-settings-form").addEventListener("submit",event=>{
  event.preventDefault();if(!deploymentSettingsTask||pendingWrite)return;
  const form=event.currentTarget;if(!form.reportValidity())return;
  const opensAt=new Date(String(form.elements.opensAt.value||"")),
    dueAt=new Date(String(form.elements.dueAt.value||""));
  if(!Number.isFinite(opensAt.getTime())||!Number.isFinite(dueAt.getTime())||dueAt<=opensAt){
    say("Choose a valid opening time and later deadline.");return;
  }
  const task=deploymentSettingsTask,details={
    taskId:task.taskId,expectedRevision:task.revision||1,
    opensAt:opensAt.toISOString(),dueAt:dueAt.toISOString(),
    allowLateSubmissions:form.elements.allowLateSubmissions.checked===true,
    manualOpenRequired:form.elements.manualOpenRequired.checked===true,
    reason:String(form.elements.reason.value||"")
  };
  void (async()=>{
    pendingWrite=true;[...form.elements].forEach(control=>control.disabled=true);
    try{
      say("Saving audited deployment settings…");
      await performScoped(scopedAssessmentApi,"update_settings",details);
      el("tl-deployment-settings-dialog").close();deploymentSettingsTask=null;
      await refreshAfterWrite(task.title+" deployment settings updated.");
    }catch(error){say(error?.message||"Deployment settings could not be saved.");}
    finally{pendingWrite=false;[...form.elements].forEach(control=>control.disabled=false);}
  })();
});
el("tl-lifecycle-cancel").addEventListener("click",()=>{
  lifecycleTask=null;lifecycleAction=null;blueprintLifecycle=null;el("tl-lifecycle-dialog").close();
});
el("tl-lifecycle-dialog").addEventListener("close",()=>{
  lifecycleTask=null;lifecycleAction=null;blueprintLifecycle=null;
});
el("tl-lifecycle-form").addEventListener("submit",event=>{
  event.preventDefault();
  if(pendingWrite||(!blueprintLifecycle&&(!lifecycleTask||!lifecycleAction)))return;
  const form=event.currentTarget;if(!form.reportValidity())return;
  if(blueprintLifecycle){
    const {item,action}=blueprintLifecycle,
      reason=action==="restore"?"Private draft blueprint restored":"Private draft blueprint archived";
    void (async()=>{
      pendingWrite=true;
      [...form.elements].forEach(control=>control.disabled=true);
      try{
        say((action==="restore"?"Restoring private blueprint":"Archiving blueprint")+" with an audit record…");
        await perform(action,{resourceId:item.id,expectedRevision:item.contentRevision,reason});
        el("tl-lifecycle-dialog").close();blueprintLifecycle=null;
        await refreshAfterWrite(action==="restore"?
          "Blueprint restored as a private draft. Review it before deploying or sharing.":
          "Blueprint archived. Independent deployments, submitted evidence and grades remain unchanged.");
      }catch(error){say(error?.message||"Blueprint lifecycle change was not saved.");}
      finally{pendingWrite=false;[...form.elements].forEach(control=>control.disabled=false);}
    })();
    return;
  }
  const values=new FormData(form),details={
    taskId:lifecycleTask.taskId,expectedRevision:lifecycleTask.revision||1,
    reason:String(values.get("reason")||"")
  };
  if(lifecycleAction==="reopen"){
    const raw=String(values.get("newDueAt")||"");
    if(raw){
      const due=new Date(raw);
      if(!Number.isFinite(due.getTime())){say("Choose a valid reopened deadline.");return;}
      details.newDueAt=due.toISOString();
    }
  }
  const action=lifecycleAction,task=lifecycleTask;
  void (async()=>{
    pendingWrite=true;
    [...form.elements].forEach(control=>control.disabled=true);
    try{
      say("Saving audited assessment lifecycle change…");
      const result=await performScoped(scopedAssessmentApi,action,details);
      el("tl-lifecycle-dialog").close();lifecycleTask=null;lifecycleAction=null;
      await refreshAfterWrite(task.title+" is now "+result.lifecycle+".");
    }catch(error){say(error?.message||"Assessment lifecycle change could not be saved.");}
    finally{pendingWrite=false;[...form.elements].forEach(control=>control.disabled=false);}
  })();
});
function canCloseDeployment(){
  if(pendingWrite)return false;
  if(deployAttempted&&deployRun&&deploySucceededOfferings.size<deployRun.ids.length)
    return window.confirm("Some deployment requests have not been confirmed. The recovery record is retained on this browser. Reopen Deploy for this assessment to retry. Close anyway?");
  return true;
}
el("tl-deploy-forget").addEventListener("click",()=>void (async()=>{
  if(pendingWrite||!deployRun)return;
  const run=deployRun;
  if(!window.confirm("Discard this local retry record? This does not cancel or undo any deployments. Review the refreshed class deployment list before creating another request."))return;
  pendingWrite=true;
  try{
    picker.scope.assertLease(run.lease);if(auth.currentUser?.uid!==run.lease.uid)throw Error("Account changed.");
    await refresh();
    picker.scope.assertLease(run.lease);
    clearDeploymentRecovery(localStorage,deploymentRecoveryScope(run.lease,run.settings.blueprintId),deploymentRecoveryRecord(run));
    el("tl-deploy-dialog").close();say("Local retry record discarded. Existing deployments were not changed.");
  }catch(error){el("tl-deploy-feedback").textContent="Recovery retained: "+error.message;}
  finally{pendingWrite=false;}
})());
el("tl-cancel-deploy").addEventListener("click",()=>{if(canCloseDeployment())el("tl-deploy-dialog").close();});
el("tl-deploy-dialog").addEventListener("cancel",event=>{if(!canCloseDeployment())event.preventDefault();});
el("tl-deploy-dialog").addEventListener("close",()=>{
  ++deployEpoch;deployReady=false;deploying=null;deployOfferings=[];
  deploySelectedOfferings.clear();deploySucceededOfferings.clear();deployRequestKeys.clear();deployRun=null;deployAttempted=false;deployRangePending=false;
  deployVariantReview=null;deployVariantLoading=false;
});
el("tl-deploy-offering-search").addEventListener("input",renderDeploymentOfferings);
el("tl-deploy-select-visible").addEventListener("click",()=>{
  if(deployAttempted||pendingWrite||!deployReady)return;
  const ids=eligibleDeploymentIds(matchingDeployOfferings(),deploySelectedOfferings,previouslyDeployedOfferingIds(),deploySucceededOfferings,MAX_BULK_DEPLOYMENTS);
  for(const id of ids)deploySelectedOfferings.add(id);
  renderDeploymentOfferings();
  if(el("tl-deploy-select-visible").disabled)el("tl-deploy-offering-search").focus({preventScroll:true});
});
el("tl-deploy-clear").addEventListener("click",()=>{
  if(deployAttempted||pendingWrite)return;
  for(const id of deploySelectedOfferings)deployRequestKeys.delete(id);
  deploySelectedOfferings.clear();renderDeploymentOfferings();
});
el("tl-deploy-custom-range").addEventListener("click",()=>{
  ensureDeploymentCalendar();
  if(deployDatePicker)deployDatePicker.open();
  else el("tl-deploy-form").elements.opensAt.focus();
});
for(const button of document.querySelectorAll("#tl-deploy-form [data-deploy-range-days]")){
  button.addEventListener("click",()=>{
    if(deployAttempted)return;
    const start=new Date();start.setHours(0,0,0,0);
    const end=new Date(start);end.setDate(start.getDate()+Number(button.dataset.deployRangeDays));
    ensureDeploymentCalendar();
    if(deployDatePicker)deployDatePicker.setDate([start,end],false);
    setDeploymentRange(start,end);
  });
}
el("tl-deploy-form").elements.submissionSource.addEventListener("change",()=>{
  if(deployAttempted)return;
  toggleManualOpening();
  const form=el("tl-deploy-form");
  if(form.elements.submissionSource.value==="studio"&&
     /\b(?:practical\s+)?exam(?:ination)?\b/i.test(String(deploying?.assessmentType||"")))
    form.elements.manualOpenRequired.checked=true;
  deployRequestKeys.clear();
});
for(const name of ["manualOpenRequired","allowLateSubmissions"]){
  el("tl-deploy-form").elements[name].addEventListener("change",()=>{
    if(!deployAttempted)deployRequestKeys.clear();
  });
}
for(const name of ["opensAt","dueAt"]){
  el("tl-deploy-form").elements[name].addEventListener("change",()=>{
    if(deployAttempted)return;
    deployTimesEdited=true;deployRangePending=false;deployRequestKeys.clear();
    renderDeploymentOfferings();
    const form=el("tl-deploy-form");
    const opens=new Date(form.elements.opensAt.value),due=new Date(form.elements.dueAt.value);
    if(deployDatePicker&&Number.isFinite(opens.getTime())&&Number.isFinite(due.getTime())&&due>=opens)
      deployDatePicker.setDate([opens,due],false);
  });
}
el("tl-deploy-form").addEventListener("submit",event=>{
  event.preventDefault();if(!deploying||pendingWrite||!deployReady)return;
  if(deploying.defaultSubmissionSource==="multiple_answer"&&!multipleAnswerPreparationReady){el("tl-deploy-feedback").textContent="Multiple-answer classroom preparation is not enabled. Refresh before retrying.";return;}
  if(deploying.defaultSubmissionSource==="matching"&&!matchingDeploymentReady){el("tl-deploy-feedback").textContent="Matching deployment is not enabled. Refresh before retrying.";return;}
  if(deploying.defaultSubmissionSource==="identification"&&!identificationDeploymentReady){el("tl-deploy-feedback").textContent="Identification deployment is not enabled. Refresh before retrying.";return;}
  const form=event.currentTarget;
  if(!form.reportValidity())return;
  if(deployRangePending){el("tl-deploy-feedback").textContent="Choose the second calendar date before deploying.";return;}
  const ids=[...deploySelectedOfferings];
  if(!ids.length){el("tl-deploy-feedback").textContent="Select at least one assigned class.";return;}
  if(ids.length>MAX_BULK_DEPLOYMENTS){
    el("tl-deploy-feedback").textContent="Choose no more than "+MAX_BULK_DEPLOYMENTS+" classes.";return;
  }
  const opensAt=new Date(form.elements.opensAt.value),dueAt=new Date(form.elements.dueAt.value);
  if(!Number.isFinite(opensAt.getTime())||!Number.isFinite(dueAt.getTime())||dueAt<=opensAt){
    el("tl-deploy-feedback").textContent="Choose a valid opening time and a later deadline.";return;
  }
  if(personalized(deploying)&&!deployAttempted){
    const key=deploySelectionKey();
    if(!deployVariantReview||deployVariantReview.key!==key){
      void reviewDeploymentPersonalization(deploying,ids);
      return;
    }
    if(!deployVariantReview.ready){
      void loadPersonalization(deploying,ids,deployVariantReview.status);
      return;
    }
  }
  const resource=deploying,settings={
    blueprintId:resource.id,expectedBlueprintRevision:resource.contentRevision,
    submissionSource:personalized(resource)?"studio":form.elements.submissionSource.value,
    opensAt:opensAt.toISOString(),dueAt:dueAt.toISOString(),
    allowLateSubmissions:form.elements.allowLateSubmissions.checked===true,
    manualOpenRequired:form.elements.manualOpenRequired.checked===true
  };
  if((resource.defaultSubmissionSource==="multiple_answer"||settings.submissionSource==="multiple_answer")&&(!multipleAnswerPreparationReady||resource.defaultSubmissionSource!=="multiple_answer"||settings.submissionSource!=="multiple_answer")){el("tl-deploy-feedback").textContent="Multiple-answer preparation requires the verified format and school capability.";return;}
  // Pin the original actor/school and immutable settings across partial retries.
  if(!deployRun){
    const lease=picker.scope.lease();
    if(auth.currentUser?.uid!==lease.uid){el("tl-deploy-feedback").textContent="Your signed-in account changed. Reload before deploying.";return;}
    if(!Number.isInteger(settings.expectedBlueprintRevision)||settings.expectedBlueprintRevision<1){el("tl-deploy-feedback").textContent="Reload to verify the assessment revision before deploying.";return;}
    deployRun={lease,settings:Object.freeze({...settings}),ids:Object.freeze([...ids])};
    for(const offeringId of ids)deployRequestKeys.set(offeringId,crypto.randomUUID());
    try{persistDeploymentRecovery(deployRun);}
    catch(error){deployRun=null;deployRequestKeys.clear();el("tl-deploy-feedback").textContent="No deployment started. Recovery storage must be available: "+error.message;return;}
  }
  const run=deployRun;
  if((resource.defaultSubmissionSource==="multiple_answer"||run.settings.submissionSource==="multiple_answer")&&(!multipleAnswerPreparationReady||resource.defaultSubmissionSource!=="multiple_answer"||run.settings.submissionSource!=="multiple_answer")){el("tl-deploy-feedback").textContent="Multiple-answer retry does not match the verified format or capability.";return;}
  if((resource.defaultSubmissionSource==="matching"||run.settings.submissionSource==="matching")&&(!matchingDeploymentReady||resource.defaultSubmissionSource!=="matching"||run.settings.submissionSource!=="matching")){el("tl-deploy-feedback").textContent="Matching deployment recovery does not match the verified format or capability. Review the saved deployment before retrying.";return;}
  try{
    const checkpoint=persistDeploymentRecovery(run);
    for(const entry of checkpoint.entries)if(entry.confirmed){deploySucceededOfferings.add(entry.offeringId);deploySelectedOfferings.delete(entry.offeringId);}
  }catch(error){el("tl-deploy-feedback").textContent="Retry paused: "+error.message;return;}
  void (async()=>{
    pendingWrite=true;deployAttempted=true;
    const controls=[...form.elements].filter(control=>!control.disabled);
    controls.forEach(control=>control.disabled=true);
    const failures=[];let completed=0;
    try{
      for(const offeringId of run.ids){
        if(deploySucceededOfferings.has(offeringId))continue;
        const offering=deployOfferings.find(entry=>entry.offeringId===offeringId);
        const name=offering?deploymentOfferingLabel(offering):offeringId;
        const requestKey=deployRequestKeys.get(offeringId);
        const status="Preparing "+(deploySucceededOfferings.size+failures.length+1)+" of "+run.ids.length+" classes: "+name+"…";
        say(status);el("tl-deploy-feedback").textContent=status;
        try{
          picker.scope.assertLease(run.lease);
          if(auth.currentUser?.uid!==run.lease.uid||!requestKey)throw Error("Your verified account or deployment request changed. Reload before retrying.");
          const receipt=(await scopedAssessmentApi({action:"deploy",schoolId:run.lease.schoolId,...run.settings,offeringId,requestKey})).data;
          picker.scope.assertLease(run.lease);
          if(auth.currentUser?.uid!==run.lease.uid||!receipt?.taskId)throw Error("Deployment acknowledgement is uncertain. Verify the original account and retry the same request.");
          deploySucceededOfferings.add(offeringId);
          deploySelectedOfferings.delete(offeringId);
          completed++;
          try{persistDeploymentRecovery(run);}catch{/* original request identity remains durable; retry is safe */}
        }catch(error){
          failures.push(name+": "+(error?.message||"Request failed"));
        }
      }
      if(!failures.length){
        try{clearDeploymentRecovery(localStorage,deploymentRecoveryScope(run.lease,run.settings.blueprintId),deploymentRecoveryRecord(run));}catch{/* retained receipt can be reconciled on reopening */}
        el("tl-deploy-dialog").close();
        await refreshAfterWrite("Prepared "+run.ids.length+" independent class deployment"+(run.ids.length===1?"":"s")+
          ". Each remains private until published individually.");
      }else{
        const summary="Confirmed "+deploySucceededOfferings.size+" of "+run.ids.length+" selected class"+(run.ids.length===1?"":"es")+
          ". "+failures.length+" request(s) failed or have uncertain acknowledgement. Retry uses the original class, revision, settings and request ID. "+
          failures.join(" | ");
        el("tl-deploy-feedback").textContent=summary;say(summary);
        try{picker.scope.assertLease(run.lease);if(auth.currentUser?.uid===run.lease.uid)await refresh();}catch{/* preserve exact retry state */}
      }
    }finally{
      pendingWrite=false;controls.forEach(control=>control.disabled=false);
      if(failures.length){freezeBulkDeploymentSettings();el("tl-deploy-forget").hidden=false;}
      if(el("tl-deploy-dialog").open)renderDeploymentOfferings();
    }
  })();
});
form.elements.personalizationMode.addEventListener("change",togglePersonalizationFields);
form.elements.defaultSubmissionSource.addEventListener("change",()=>{
 const control=form.elements.defaultSubmissionSource,next=control.value;
 if(editing&&editing.defaultSubmissionSource!==next&&(next==="multiple_answer"||editing.defaultSubmissionSource==="multiple_answer")){
  control.value=editing.defaultSubmissionSource;editorStatus("Create a separate blueprint to change the objective response format.");return;
 }
 if(next==="multiple_answer")clearAuthoringAI();
 if(["multiple_choice","multiple_answer"].includes(next)){
  const rows=[...el("tl-choice-questions").children],multiple=next==="multiple_answer";
  if(rows.some(row=>(row.dataset.selectionMode==="multiple")!==multiple)){
   const drafts=rows.map(row=>row.snapshotRecovery());
   let converted;
   try{converted=convertChoiceDraftMode(drafts,multiple);}
   catch(error){control.value="multiple_answer";editorStatus(error.message);toggleStudioProjectProfile();return;}
   clearAuthoringAI();loadChoiceQuestions(converted);
  }
 }
 toggleStudioProjectProfile();
});
el("tl-identification-add").addEventListener("click",()=>{if(!pendingWrite)appendIdentificationQuestion().querySelector("textarea")?.focus();});
el("tl-choice-add").addEventListener("click",()=>{if(!pendingWrite){appendChoiceQuestion();el("tl-choice-questions").lastElementChild?.querySelector("textarea")?.focus();}});
el("tl-true-false-add")?.addEventListener("click",()=>{if(pendingWrite||form.elements.defaultSubmissionSource.value==="multiple_answer")return;const row=appendChoiceQuestion({options:[{id:choiceId(),text:"True"},{id:choiceId(),text:"False"}]});row.querySelector("[data-choice-prompt]")?.focus();});
el("tl-choice-jump").addEventListener("change",event=>jumpToDraftQuestion(el("tl-choice-questions"),event.target));
el("tl-identification-jump").addEventListener("change",event=>jumpToDraftQuestion(el("tl-identification-questions"),event.target));
el("tl-personalization-close").addEventListener("click",()=>{if(!pendingWrite)personalizationDialog.close();});
personalizationDialog.addEventListener("cancel",event=>{if(pendingWrite)event.preventDefault();});
personalizationDialog.addEventListener("close",()=>{
  personalizing=null;personalizationState=null;personalizingOfferings=[];
  if(el("tl-deploy-dialog").open)renderDeploymentOfferings();
});
el("tl-personalization-copy").addEventListener("click",()=>void (async()=>{
  if(!personalizing||!personalizationState||!personalizingOfferings.length)return;
  const count=Number(personalizationState.count||0),target=Number(personalizationState.variantTarget||0),
    missing=Math.max(0,target-count);
  if(!missing){say("The private pool already meets its target.");return;}
  const batchCount=Math.min(15,missing),batchIndex=Math.floor(count/15)+1,totalBatches=Math.ceil(target/15);
  try{
    const packageText=buildExternalPersonalizationPackage({
      assessment:{
        title:personalizing.title,assessmentFormat:"studio_code",assessmentMode:"personalized",
        maxScore:(personalizing.rubric||[]).reduce((sum,row)=>sum+Number(row.points||0),0),
        taskContext:personalizing.instructions||personalizing.description||"",
        evalCriteria:(personalizing.rubric||[]).map(row=>row.name+" | "+row.points).join("\n")
      },
      guidance:personalizing.personalization?.variationGuidance||"",
      count:batchCount,batchIndex,totalBatches,
      existingScenarios:personalizationState.scenarioRegistry||[]
    });
    await navigator.clipboard.writeText(packageText);
    el("tl-personalization-status").textContent=
      "External AI package copied · batch "+batchIndex+" of "+totalBatches+" · "+batchCount+" variants.";
  }catch(error){el("tl-personalization-status").textContent="Package not copied: "+(error?.message||"unknown error");}
})());
el("tl-personalization-import").addEventListener("click",()=>void (async()=>{
  if(!personalizing||!personalizationState||pendingWrite||!personalizingOfferings.length)return;
  const missing=Math.max(0,Number(personalizationState.variantTarget||0)-Number(personalizationState.count||0)),
    expectedCount=Math.min(15,missing);
  if(!expectedCount){el("tl-personalization-status").textContent="The pool already meets its target.";return;}
  const item=personalizing;
  let saved=false;
  pendingWrite=true;el("tl-personalization-import").disabled=true;el("tl-personalization-close").disabled=true;
  try{
    const variants=await parseExternalPersonalizationResponse(el("tl-personalization-response").value,{
      expectedCount,hashPrompt:sha256Text,existingScenarios:personalizationState.scenarioRegistry||[]
    });
    if(personalizing!==item)throw Error("The assessment selection changed.");
    const result=await perform("personalization_import",{
      resourceId:item.id,expectedRevision:item.contentRevision,variants,
      offeringIds:personalizingOfferings
    });
    saved=true;
    personalizationState=await perform("personalization_status",{
      resourceId:item.id,offeringIds:personalizingOfferings
    });
    el("tl-personalization-response").value="";renderPersonalizationState();
    syncDeploymentPersonalizationReview();
    say("Imported "+variants.length+" private personalized variants. "+result.count+" saved for this blueprint revision.");
  }catch(error){
    if(saved){personalizationState=null;el("tl-personalization-response").value="";for(const id of ["tl-personalization-copy","tl-personalization-import","tl-personalization-activate"])el(id).disabled=true;}
    else renderPersonalizationState();
    el("tl-personalization-status").textContent=saved?"Variants saved. Close and reopen the pool to refresh its status.":"Import failed: "+(error?.message||"unknown error");
  }finally{pendingWrite=false;el("tl-personalization-close").disabled=false;}
})());
el("tl-personalization-activate").addEventListener("click",()=>void (async()=>{
  if(!personalizing||!personalizationState||pendingWrite||!personalizingOfferings.length)return;
  let saved=false;
  try{
    pendingWrite=true;el("tl-personalization-activate").disabled=true;el("tl-personalization-close").disabled=true;
    await perform("personalization_activate",{
      resourceId:personalizing.id,expectedRevision:personalizing.contentRevision,
      offeringIds:personalizingOfferings
    });
    saved=true;
    personalizationState=await perform("personalization_status",{
      resourceId:personalizing.id,offeringIds:personalizingOfferings
    });
    renderPersonalizationState();syncDeploymentPersonalizationReview();
    say("Private personalization pool activated for the selected class roster. Return to deployment settings and confirm.");
  }catch(error){
    if(saved){personalizationState=null;for(const id of ["tl-personalization-copy","tl-personalization-import","tl-personalization-activate"])el(id).disabled=true;}
    else renderPersonalizationState();
    el("tl-personalization-status").textContent=saved?"Pool activated. Close and reopen to refresh its status.":"Activation failed: "+(error?.message||"unknown error");
  }
  finally{pendingWrite=false;el("tl-personalization-close").disabled=false;}
})());
el("tl-preview-key-toggle").addEventListener("click",event=>setPreviewAnswerKeyVisible(event.currentTarget.getAttribute("aria-expanded")!=="true"));
el("tl-preview-close").addEventListener("click",()=>previewDialog.close());
try{
  await picker.load();
  if(!auth.currentUser)say("Sign in before accessing teacher-owned school assessments.");
}catch(error){say(error?.message||"Cannot verify teacher access to your school.");}
