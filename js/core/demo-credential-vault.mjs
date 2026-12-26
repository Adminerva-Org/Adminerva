// Transient UI only: no passwords in storage, URLs, attributes or diagnostics.
export function createDemoVaultControls({el,call,isCurrent,isBusy}){
  const section=el("pu-vault"),status=el("pu-vault-status"),field=el("pu-vault-password"),
    output=el("pu-vault-revealed"),check=el("pu-vault-check"),save=el("pu-vault-save"),
    reveal=el("pu-vault-reveal"),forget=el("pu-vault-forget"),hide=el("pu-vault-hide"),copy=el("pu-vault-copy");
  let epoch=0,account=null,scope=null,receipt=null,pending=false,hideTimer=null,operatorGrantStatus="unknown",legacyOnly=false;
  const inFlight=new Set();
  function clearSecret(){
    clearTimeout(hideTimer);hideTimer=null;field.value="";output.value="";output.hidden=true;
    hide.hidden=true;copy.hidden=true;
  }
  function render(){
    const active=Boolean(account&&isCurrent()),eligible=receipt?.eligible===true&&Boolean(scope);
    const blocked=!active||pending||isBusy()||inFlight.has(account?.uid);
    check.disabled=blocked;
    save.textContent=receipt?.resetPending?"Retry pending password":receipt?.saved&&receipt?.currentCopy!==false?"Change password":"Set & save password";
    save.hidden=legacyOnly&&receipt?.resetPending!==true;
    save.disabled=blocked||!eligible||(receipt?.resetPending?receipt?.canResume!==true:legacyOnly||receipt?.canSet!==true);
    field.disabled=save.disabled||receipt?.resetPending===true;
    if(field.parentElement)field.parentElement.hidden=legacyOnly;
    reveal.disabled=blocked||!eligible||receipt?.saved!==true||receipt?.currentCopy===false||receipt?.resetPending===true;
    forget.disabled=blocked||receipt?.saved!==true||receipt?.resetPending===true;
  }
  function reset(){
    epoch++;account=null;scope=null;receipt=null;pending=false;operatorGrantStatus="unknown";legacyOnly=false;clearSecret();
    section.hidden=true;status.textContent="";render();
  }
  function configure({target,memberships,testAccount,visible,operatorGrant,legacy=false}){
    reset();
    if(!visible||!target?.uid||!isCurrent())return;
    account=target;legacyOnly=legacy===true;
    operatorGrantStatus=["active","none","archived"].includes(operatorGrant)?operatorGrant:"unknown";
    const drafts=(memberships||[]).filter(row=>row.status==="active"&&row.schoolState==="draft"&&row.productionAuthorized===false&&
      row.roles?.length===1&&row.roles[0]==="school_admin");
    if(testAccount?.status==="demo_reserved"&&testAccount.demoStaged===true&&testAccount.demoSchoolId)
      scope={schoolId:testAccount.demoSchoolId,role:"staged"};
    else if(drafts.length===1)scope={schoolId:drafts[0].schoolId,role:"school_admin"};
    section.hidden=false;
    const grantHint=operatorGrantStatus==="active"?"Your directory record shows an explicit active Platform Administrator grant.":
      operatorGrantStatus==="none"?"Your platform access is recognized, but your directory record has no explicit Platform Administrator grant. The vault requires one.":
      operatorGrantStatus==="archived"?"Your directory record shows retired Platform Administrator authority. Vault access requires an active grant.":
      "Your explicit Platform Administrator grant has not been confirmed in the loaded directory.";
    status.textContent=grantHint+" Check saved status and demo-only eligibility. Sign in again if your session is older than five minutes.";
    render();
  }
  function invalidate(){
    epoch++;receipt=null;pending=false;clearSecret();
    if(account)status.textContent="Recheck saved status before continuing.";
    render();
  }
  const message=(error,phase)=>{
    switch(error?.code){
      case "functions/unauthenticated":return "Sign in again with your verified System Administrator account.";
      case "functions/permission-denied":
        return phase==="status"?(operatorGrantStatus==="active"?"Your directory record shows an explicit active grant, but the vault denied this session. Sign in again and retry; if denial persists, review server authority evidence.":operatorGrantStatus==="none"||operatorGrantStatus==="archived"?"Your platform access is recognized, but the vault requires an explicit active Platform Administrator grant. Review your own grant through the existing authority workflow; do not grant platform authority to the demo login.":"The vault could not confirm your explicit active Platform Administrator grant or current session. Verify your own account and sign in again.") :
          phase==="check"?"This login could not be verified as exclusive to a designated, never-activated demo school. Review its School memberships and demo preparation; do not change production roles to bypass this check.":
          "Vault authorization or demo eligibility changed. Recheck saved status before continuing.";
      case "functions/failed-precondition":return ["set_password","resume_password"].includes(phase)?"Password update not confirmed. Check vault status. If a pending reset is reported, retry only the same encrypted candidate when the vault permits it.":phase==="status"?"Sign in again as System Administrator and check within five minutes. If the issue persists, saved vault metadata requires review.":"Sign in again or check the saved status. If the demo binding changed, remove the stale saved copy before saving again.";
      case "functions/not-found":return "No saved credential or vault service is available. Check status again.";
      case "functions/invalid-argument":return "The operation was not accepted. Check the selected account and password length.";
      default:return "Vault unavailable or outcome unconfirmed. Check saved status before retrying.";
    }
  };
  async function request(action,extra={}){
    if(!account||!isCurrent()||pending||isBusy()||inFlight.has(account.uid))return;
    const turn=epoch,targetUid=account.uid;
    const still=()=>turn===epoch&&account?.uid===targetUid&&isCurrent();
    inFlight.add(targetUid);pending=true;render();status.textContent="Checking the private demo credential vault…";
    try{
      const result=(await call({action,targetUid,...scope,...extra})).data;
      if(!still())return;
      if(result?.targetUid!==targetUid||!Number.isSafeInteger(result.revision)||result.revision<0||
        typeof result.saved!=="boolean")throw Error("Invalid receipt");
      if(action==="status"){
        receipt={revision:result.revision,saved:result.saved,currentCopy:result.currentCopy,resetPending:result.resetPending===true,eligible:false,canSet:false,canResume:false};
        if(scope){
          try{
            const checked=(await call({action:"check",targetUid,...scope})).data;
            if(!still())return;
            if(checked?.targetUid!==targetUid||checked.schoolId!==scope.schoolId||checked.eligible!==true||
              checked.revision!==receipt.revision||checked.saved!==receipt.saved)throw Error("Invalid eligibility");
            receipt.eligible=true;receipt.canSet=checked.canSet===true;receipt.canResume=checked.canResume===true;receipt.retryAfterMs=checked.retryAfterMs;receipt.currentCopy=checked.currentCopy;receipt.resetPending=checked.resetPending===true;
          }catch(error){if(still())status.textContent=message(error,"check")+(receipt.saved&&!receipt.resetPending?" You may remove the saved copy.":"");return;}
        }
      }else if(["set_password","resume_password","reveal"].includes(action)){
        if(!scope||result.schoolId!==scope.schoolId||result.saved!==true||
          result.revision!==receipt.revision+(action==="reveal"?0:1)||
          (action!=="reveal"&&result.passwordSet!==true))throw Error("Invalid receipt");
        receipt={revision:result.revision,saved:true,eligible:true,currentCopy:true,canSet:action==="resume_password"||receipt.canSet,canResume:false,resetPending:false};
        if(action==="reveal"){
          if(typeof result.password!=="string"||!result.password)throw Error("Invalid receipt");
          output.value=result.password;output.hidden=false;hide.hidden=false;copy.hidden=false;
          hideTimer=setTimeout(clearSecret,30000);
        }
      }else if(action==="forget"){
        if(result.saved!==false||result.revision!==receipt.revision+1)throw Error("Invalid receipt");
        receipt={revision:result.revision,saved:false,eligible:false};
      }
      status.textContent=receipt.resetPending?(receipt.canResume?"The previous update was unconfirmed. Retry the same encrypted password here; no new entry is needed.":Number.isSafeInteger(receipt.retryAfterMs)?"The previous update is unconfirmed. Recheck status after "+new Date(receipt.retryAfterMs).toLocaleTimeString()+". Only the same pending password may be retried.":"A pending update requires the initiating administrator. Other changes and reveals are blocked."):
        ["set_password","resume_password"].includes(action)?"New login password set and encrypted copy saved. Reveal or copy it here.":
        action==="reveal"?"Saved password revealed for 30 seconds. A later external password change may invalidate it.":
        receipt.eligible&&legacyOnly?(receipt.saved&&receipt.currentCopy!==false?"Previously saved copy available. It may be outdated after a reset link is used.":"No current saved copy. Use Password recovery above to set a new password."):
        receipt.eligible?(receipt.canSet?(receipt.saved&&receipt.currentCopy!==false?"Saved copy available. Reveal or change it here.":"Enter a new password (at least 12 characters) and select Set & save password. No old password or email link is required."):
          "Direct password setting is not available for this login or backend version. Refresh after the backend release; no manual copy will be saved by this button."):
        receipt.saved?"A saved copy exists. Demo eligibility is not confirmed; removal only.":scope?"No saved copy. Check eligibility before saving.":"No eligible demo school membership is shown for this login. Review its school memberships before saving.";
    }catch(error){if(still()){receipt=null;clearSecret();status.textContent=message(error,action);}}
    finally{
      inFlight.delete(targetUid);
      if(still())pending=false;
      // A reset/invalidation can discard the receipt, but must not unblock a
      // second request for the same account until the first actually settles.
      render();
    }
  }
  check.addEventListener("click",()=>{clearSecret();void request("status");});
  save.addEventListener("click",()=>{
    if(save.disabled||isBusy()||!isCurrent()||!receipt?.eligible)return;
    if(receipt.resetPending){
      const turn=epoch,revision=receipt.revision;clearSecret();
      if(receipt.canResume&&confirm("Retry the same pending demo password update? No different password will be set.")&&turn===epoch&&isCurrent()&&receipt?.revision===revision)
        void request("resume_password",{confirm:true,expectedRevision:revision});
      return;
    }
    if(!field.value||field.value.length<12){status.textContent="Enter a new password of at least 12 characters.";return;}
    const password=field.value,turn=epoch,revision=receipt.revision;clearSecret();
    if(confirm("Set the actual login password for this exact synthetic demo account and save an encrypted copy? Existing sessions may need to sign in again.")&&
      turn===epoch&&isCurrent()&&receipt?.revision===revision)
      void request("set_password",{password,confirm:true,expectedRevision:revision});
  });
  reveal.addEventListener("click",()=>{
    clearSecret();const turn=epoch,revision=receipt?.revision;
    if(!reveal.disabled&&!isBusy()&&isCurrent()&&receipt?.eligible&&confirm("Reveal the saved demo password on this private device?")&&turn===epoch&&receipt?.revision===revision)
      void request("reveal",{confirm:true,expectedRevision:revision});
  });
  forget.addEventListener("click",()=>{
    clearSecret();const turn=epoch,revision=receipt?.revision;
    if(!forget.disabled&&!isBusy()&&isCurrent()&&receipt?.saved&&confirm("Remove this encrypted saved copy? The actual Firebase password will not change.")&&turn===epoch&&receipt?.revision===revision)
      void request("forget",{confirm:true,expectedRevision:revision});
  });
  hide.addEventListener("click",()=>{clearSecret();if(account)status.textContent="Password concealed. Reveal again only on a private device.";});
  copy.addEventListener("click",async()=>{
    if(!isCurrent()||output.hidden||!output.value)return;
    const turn=epoch;
    try{await navigator.clipboard.writeText(output.value);if(turn===epoch&&isCurrent())status.textContent="Password copied. Clear your clipboard after use.";}
    catch{if(turn===epoch&&isCurrent())status.textContent="Clipboard unavailable. Select the revealed password and copy manually.";}
  });
  document.addEventListener("visibilitychange",()=>{if(document.hidden)invalidate();});
  window.addEventListener("pagehide",invalidate);
  reset();
  return {configure,reset,invalidate,render};
}
