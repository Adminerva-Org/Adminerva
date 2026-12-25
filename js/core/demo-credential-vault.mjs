// Transient UI only: no passwords in storage, URLs, attributes or diagnostics.
export function createDemoVaultControls({el,call,isCurrent,isBusy}){
  const section=el("pu-vault"),status=el("pu-vault-status"),field=el("pu-vault-password"),
    output=el("pu-vault-revealed"),check=el("pu-vault-check"),save=el("pu-vault-save"),
    reveal=el("pu-vault-reveal"),forget=el("pu-vault-forget"),hide=el("pu-vault-hide"),copy=el("pu-vault-copy");
  let epoch=0,account=null,scope=null,receipt=null,pending=false,hideTimer=null,operatorGrantStatus="unknown";
  const inFlight=new Set();
  function clearSecret(){
    clearTimeout(hideTimer);hideTimer=null;field.value="";output.value="";output.hidden=true;
    hide.hidden=true;copy.hidden=true;
  }
  function render(){
    const active=Boolean(account&&isCurrent()),eligible=receipt?.eligible===true&&Boolean(scope);
    const blocked=!active||pending||isBusy()||inFlight.has(account?.uid);
    check.disabled=blocked;
    save.disabled=blocked||!eligible;field.disabled=save.disabled;
    reveal.disabled=blocked||!eligible||receipt?.saved!==true;
    forget.disabled=blocked||receipt?.saved!==true;
  }
  function reset(){
    epoch++;account=null;scope=null;receipt=null;pending=false;operatorGrantStatus="unknown";clearSecret();
    section.hidden=true;status.textContent="";render();
  }
  function configure({target,memberships,testAccount,visible,operatorGrant}){
    reset();
    if(!visible||!target?.uid||!isCurrent())return;
    account=target;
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
      case "functions/failed-precondition":return phase==="status"?"Sign in again as System Administrator and check within five minutes. If the issue persists, saved vault metadata requires review.":"Sign in again or check the saved status. If the demo binding changed, remove the stale saved copy before saving again.";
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
        receipt={revision:result.revision,saved:result.saved,eligible:false};
        if(scope){
          try{
            const checked=(await call({action:"check",targetUid,...scope})).data;
            if(!still())return;
            if(checked?.targetUid!==targetUid||checked.schoolId!==scope.schoolId||checked.eligible!==true||
              checked.revision!==receipt.revision||checked.saved!==receipt.saved)throw Error("Invalid eligibility");
            receipt.eligible=true;
          }catch(error){if(still())status.textContent=message(error,"check")+(receipt.saved?" You may remove the saved copy.":"");return;}
        }
      }else if(action==="save"||action==="reveal"){
        if(!scope||result.schoolId!==scope.schoolId||result.saved!==true||
          result.revision!==receipt.revision+(action==="save"?1:0))throw Error("Invalid receipt");
        receipt={revision:result.revision,saved:true,eligible:true};
        if(action==="reveal"){
          if(typeof result.password!=="string"||!result.password)throw Error("Invalid receipt");
          output.value=result.password;output.hidden=false;hide.hidden=false;copy.hidden=false;
          hideTimer=setTimeout(clearSecret,30000);
        }
      }else if(action==="forget"){
        if(result.saved!==false||result.revision!==receipt.revision+1)throw Error("Invalid receipt");
        receipt={revision:result.revision,saved:false,eligible:false};
      }
      status.textContent=action==="reveal"?"Saved password revealed for 30 seconds. It is a manual copy, not verified against Firebase.":
        receipt.eligible?(receipt.saved?"Saved copy available. Reveal only on a private device.":"No saved password. Set or recover the login password first, then save a copy here."):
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
    if(save.disabled||isBusy()||!isCurrent()||!receipt?.eligible||!field.value)return;
    const password=field.value;clearSecret();
    if(confirm("Save a copy of the current password for this exact synthetic demo login? This does not change or verify its Firebase password."))
      void request("save",{password,confirm:true,expectedRevision:receipt.revision});
  });
  reveal.addEventListener("click",()=>{
    clearSecret();if(!reveal.disabled&&!isBusy()&&isCurrent()&&receipt?.eligible&&confirm("Reveal the saved demo password on this private device?"))
      void request("reveal",{confirm:true,expectedRevision:receipt.revision});
  });
  forget.addEventListener("click",()=>{
    clearSecret();if(!forget.disabled&&!isBusy()&&isCurrent()&&receipt?.saved&&confirm("Remove this encrypted saved copy? The actual Firebase password will not change."))
      void request("forget",{confirm:true,expectedRevision:receipt.revision});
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
