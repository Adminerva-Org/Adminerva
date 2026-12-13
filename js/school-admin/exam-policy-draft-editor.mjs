/** Lazy, school-scoped draft editor. No activation, consent or monitoring operations. */
export function createExamPolicyDraftEditor({panel,form,status,reload,approve,withdraw,call,confirmDiscard=()=>globalThis.confirm("Discard the unsaved examination policy draft?")}){
 const notice=form.elements.notice,retention=form.elements.retentionDays,profile=form.elements.observationProfile,save=form.querySelector('[type="submit"]');
 const referenceFields={source:form.elements.policySource,edition:form.elements.policyEdition,section:form.elements.policySection,reason:form.elements.policyReason,proposedEffectiveDate:form.elements.policyDate};
 const hasReferenceFields=Object.values(referenceFields).every(Boolean);
 function showReference(value){if(hasReferenceFields)for(const [key,field] of Object.entries(referenceFields))field.value=value?.[key]||"";}
 let schoolId=null,revision=null,generation=0,busy=false,dirty=false,approvedRevision=0,lastApprovedRevision=0;
 const say=message=>{status.textContent=message;};
 function controls(){
  notice.disabled=retention.disabled=save.disabled=busy||revision===null;
  if(profile)profile.disabled=busy||revision===null;
  if(hasReferenceFields)for(const field of Object.values(referenceFields))field.disabled=busy||revision===null;
  reload.disabled=busy;
  if(approve)approve.disabled=busy||dirty||!revision||revision<=lastApprovedRevision;
  if(withdraw)withdraw.disabled=busy||dirty||!approvedRevision;
 }
 function reset(){
  generation++;schoolId=null;revision=null;busy=false;dirty=false;approvedRevision=lastApprovedRevision=0;panel.open=false;panel.hidden=true;
  form.reset();say("Open to load the draft.");controls();
 }
 function show(id){
  if(schoolId===id)return;
  reset();schoolId=id;panel.hidden=false;
 }
 function canDiscard(){return !dirty||confirmDiscard();}
 function applyApproval(data){approvedRevision=data.approvedRevision||0;lastApprovedRevision=data.lastApprovedRevision||0;}
 function approvalLabel(){return approvedRevision?" · approved informational notice revision "+approvedRevision:" · no approved notice";}
 async function load(){
  if(!schoolId||busy||!canDiscard())return;
  const turn=++generation,scope=schoolId;busy=true;controls();say("Loading draft…");
  try{
   const data=await call("exam_policy_draft_get");
   if(turn!==generation||scope!==schoolId)return;
   if(data?.schoolId!==scope||data.enabled!==false||data.status!=="draft"||!Number.isSafeInteger(data.revision)||data.revision<0)
    throw Error("The school policy draft could not be verified.");
   revision=data.revision;notice.value=data.notice||"";retention.value=String(data.retentionDays||7);if(profile)profile.value=data.observationProfile==="in_app_status"?"in_app_status":"none";showReference(data.provenance);dirty=false;applyApproval(data);
   say((revision?"Draft revision "+revision:"No draft saved")+approvalLabel()+" · monitoring off");
  }catch(error){
   if(turn===generation){revision=null;say(error?.message||"Draft unavailable. Reload to retry.");}
  }finally{if(turn===generation){busy=false;controls();}}
 }
 panel.addEventListener("toggle",()=>{if(panel.open&&schoolId&&revision===null&&!busy)void load();});
 reload.addEventListener("click",()=>void load());
 form.addEventListener("input",()=>{dirty=true;controls();});
 async function review(action){
  if(busy||dirty||revision===null||!schoolId)return;
  if(action==="exam_policy_notice_approve"&&(!revision||revision<=lastApprovedRevision))return;
  if(action==="exam_policy_notice_withdraw"&&!approvedRevision)return;
  const turn=++generation,scope=schoolId;busy=true;controls();say("Saving informational notice decision…");
  try{
   const data=await call(action,{expectedRevision:revision,expectedApprovedRevision:lastApprovedRevision,confirmInformationalOnly:true});
   if(turn!==generation||scope!==schoolId)return;
   if(data?.schoolId!==scope||data.enabled!==false||data.revision!==revision||data.status!=="draft")throw Error("Notice decision could not be verified. Reload.");
   applyApproval(data);say("Notice decision saved"+approvalLabel()+" · monitoring off");
  }catch(error){if(turn===generation)say(error?.message||"Decision not saved. Reload to retry.");}
  finally{if(turn===generation){busy=false;controls();}}
 }
 approve?.addEventListener("click",()=>void review("exam_policy_notice_approve"));
 withdraw?.addEventListener("click",()=>void review("exam_policy_notice_withdraw"));
 form.addEventListener("submit",event=>{
  event.preventDefault();
  if(busy||revision===null||!schoolId||!form.reportValidity())return;
  const turn=++generation,scope=schoolId,payload={notice:notice.value,retentionDays:Number(retention.value),observationProfile:profile?.value||"none",expectedRevision:revision};
  if(hasReferenceFields){const reference=Object.fromEntries(Object.entries(referenceFields).map(([key,field])=>[key,field.value.trim()]));payload.provenance=Object.values(reference).some(Boolean)?reference:null;}
  busy=true;controls();say("Saving draft…");
  void (async()=>{
   try{
    const data=await call("exam_policy_draft_save",payload);
    if(turn!==generation||scope!==schoolId)return;
    if(data?.schoolId!==scope||data.enabled!==false||data.status!=="draft"||data.revision!==payload.expectedRevision+1)
     throw Error("Save could not be confirmed. Reload before editing again.");
    revision=data.revision;notice.value=data.notice;retention.value=String(data.retentionDays);if(profile)profile.value=data.observationProfile==="in_app_status"?"in_app_status":"none";showReference(data.provenance);dirty=false;applyApproval(data);
    say("Draft saved · revision "+revision+approvalLabel()+" · monitoring off");
   }catch(error){if(turn===generation)say((error?.message||"Draft not saved.")+" Your edits are retained.");}
   finally{if(turn===generation){busy=false;controls();}}
  })();
 });
 controls();
 return {show,reset,canDiscard,get busy(){return busy;}};
}
