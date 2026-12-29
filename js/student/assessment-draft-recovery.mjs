/**
 * Device recovery for verified-school written and link assessment drafts.
 * This is NOT a submission or a grade. The server is authoritative; local
 * copies are isolated by login UID, school, assessment and response type.
 */
export function assessmentDraftKey({uid,schoolId,taskId,source}){
  if(!uid||!schoolId||!taskId||!["text","link","multiple_choice","identification","matching","multiple_answer"].includes(source))
    throw Error("A verified school, learner and supported task are required.");
  return "Adminerva_School_Assessment_Draft_v1_"+[uid,schoolId,taskId,source]
    .map(value=>encodeURIComponent(String(value))).join("_");
}
export function draftPayload(source,payload={}){
  if(source==="text")return {response:String(payload.response??"")};
  if(source==="link")return {
    url:String(payload.url??""),note:String(payload.note??"")
  };
  if(source==="multiple_choice"||source==="matching"){
    const answers=payload.answers??[];
    if(!Array.isArray(answers)||
       answers.some(row=>!row||typeof row.questionId!=="string"||typeof row.optionId!=="string"||
       !/^[A-Za-z0-9_-]{1,64}$/.test(row.questionId)||!/^[A-Za-z0-9_-]{1,64}$/.test(row.optionId))||
       new Set(answers.map(row=>row.questionId)).size!==answers.length)
      throw Error("Invalid selected-answer draft.");
    return {answers:answers.map(({questionId,optionId})=>({questionId,optionId}))
      .sort((a,b)=>a.questionId.localeCompare(b.questionId))};
  }
  if(source==="multiple_answer"){
    const answers=payload.answers??[],validId=v=>typeof v==="string"&&/^[A-Za-z0-9_-]{1,64}$/.test(v);
    if(!Array.isArray(answers)||answers.length>2000||
       answers.some(row=>!row||!validId(row.questionId)||!Array.isArray(row.optionIds)||row.optionIds.length>6||
        row.optionIds.some(id=>!validId(id))||new Set(row.optionIds).size!==row.optionIds.length||
        Object.keys(row).some(k=>!["questionId","optionIds"].includes(k)))||
       new Set(answers.map(row=>row.questionId)).size!==answers.length)
      throw Error("Invalid multiple-answer draft.");
    const normalized=answers.filter(row=>row.optionIds.length).map(({questionId,optionIds})=>({questionId,optionIds:[...optionIds].sort()}))
      .sort((a,b)=>a.questionId<b.questionId?-1:a.questionId>b.questionId?1:0);
    if(JSON.stringify(normalized).length>96*1024)throw Error("Multiple-answer draft exceeds the storage budget.");
    return {answers:normalized};
  }
  if(source==="identification"){
    const answers=payload.answers??[];
    if(!Array.isArray(answers)||answers.some(row=>!row||typeof row.questionId!=="string"||
       !/^[A-Za-z0-9_-]{1,64}$/.test(row.questionId)||typeof row.text!=="string"||row.text.length>500)||
       new Set(answers.map(row=>row.questionId)).size!==answers.length)
      throw Error("Invalid identification draft.");
    // Preserve the exact typed text, including significant whitespace.
    return {answers:answers.map(({questionId,text})=>({questionId,text})).sort((a,b)=>a.questionId.localeCompare(b.questionId))};
  }
  throw Error("Unsupported response draft type.");
}
export function sameDraftPayload(source,first,second){
  const a=draftPayload(source,first),b=draftPayload(source,second);
  return JSON.stringify(a)===JSON.stringify(b);
}
export function readDeviceAssessmentDraft(storage,context){
  try{
    const raw=storage.getItem(assessmentDraftKey(context));
    const row=raw?JSON.parse(raw):null;
    if(!row||row.schemaVersion!==1||row.uid!==context.uid||
       row.schoolId!==context.schoolId||row.taskId!==context.taskId||
       row.source!==context.source||!row.payload)return null;
    const payload=draftPayload(context.source,row.payload);
    if(payload.response?.length>50000||payload.url?.length>4096||
       payload.note?.length>10000)return null;
    return {...row,payload};
  }catch{return null;}
}
export function writeDeviceAssessmentDraft(storage,context,{payload,pending,revision=0,submissionVersion=0}={}){
  const value={schemaVersion:1,...context,payload:draftPayload(context.source,payload),
    pending:pending===true,revision,submissionVersion,updatedAt:Date.now()};
  try{storage.setItem(assessmentDraftKey(context),JSON.stringify(value));return true;}
  catch{return false;}
}
export function preserveRecoveryAssessmentDraft(storage,context,row){
  // Keep the losing side of an explicit device/cloud conflict as an archive,
  // never silently remove a learner's only copy of unfinished work.
  try{
    storage.setItem(assessmentDraftKey(context)+"_recovery",
      JSON.stringify({...row,archivedAt:Date.now()}));
    return true;
  }catch{return false;}
}
export function readRecoveryAssessmentDraft(storage,context){
  try{
    const raw=storage.getItem(assessmentDraftKey(context)+"_recovery");
    const row=raw?JSON.parse(raw):null;
    if(!row||row.uid!==context.uid||row.schoolId!==context.schoolId||
       row.taskId!==context.taskId||row.source!==context.source||
       !row.payload)return null;
    const payload=draftPayload(context.source,row.payload);
    if(payload.response?.length>50000||payload.url?.length>4096||
       payload.note?.length>10000)return null;
    return {...row,payload};
  }catch{return null;}
}
export function clearDeviceAssessmentDraft(storage,context){
  try{storage.removeItem(assessmentDraftKey(context));}catch{}
}
