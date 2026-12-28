// Orchestrate existing revision-bound actions, never grant ordinary school access.
export const DEMO_STAFF_STAGE_LIMIT=12;
const blockers=new Set(["legacy_identity","membership_conflict","platform_identity","test_designation","legacy_request","invitation_conflict","roster_conflict","login_unverified","candidate_changed","reservation_changed","review_changed","privileged_login"]);
export const demoStaffBlockerLabels=Object.freeze({
 legacy_identity:"Existing legacy staff/student identity needs reconciliation.",
 membership_conflict:"Existing school membership or person link needs reconciliation.",
 platform_identity:"Existing platform authority record needs reconciliation.",
 test_designation:"Existing test-account designation needs reconciliation.",
 legacy_request:"Existing legacy access request needs reconciliation.",
 invitation_conflict:"Competing or historical invitation needs reconciliation.",
 roster_conflict:"Existing registered roster identity needs reconciliation.",
 login_unverified:"Exact login is missing, disabled or not email-verified.",
 candidate_changed:"Staff profile or pending invitation changed; review again.",
 reservation_changed:"Exact identity reservation changed; review again.",
 review_changed:"Exact verified-login review changed; review again.",
 privileged_login:"Privileged login cannot be staged as demo staff."
});
export async function stageDemoStaffSelection(items,{schoolId,schoolRevision,reason,checkScope,readCandidates,execute,atomic=false,onChange=()=>{}}){
  if(!Array.isArray(items)||items.length<1||items.length>DEMO_STAFF_STAGE_LIMIT||new Set(items.map(row=>row.personId)).size!==items.length||new Set(items.map(row=>row.invitationId)).size!==items.length||new Set(items.map(row=>row.email)).size!==items.length||typeof reason!=="string"||reason.trim().length<12||reason.length>500)
    throw Error("Select 1–12 distinct candidates and enter a synthetic-only review reason.");
  const results=items.map(item=>({item,state:"not_started"}));
  const update=(entry,state)=>{entry.state=state;onChange(results.map(row=>({...row})));};
  const read=async()=>{
    checkScope();
    const result=await readCandidates();checkScope();
    if(result?.schoolId!==schoolId||result.schoolRevision!==schoolRevision||result.accessEnabled!==false||result.stagingAuthority!=="explicit_active"||(atomic&&result.completionMode!=="atomic_v1")||!Array.isArray(result.candidates))throw Error("Candidate review scope changed.");
    return result.candidates;
  };
  const match=(rows,item)=>rows.find(row=>row.personId===item.personId&&row.invitationId===item.invitationId&&row.email===item.email&&row.role===item.role&&row.personRevision===item.personRevision);
  for(const entry of results){
    try{
      entry.phase="candidate refresh";
      let row=match(await read(),entry.item);
      if(!row||row.invitationRevision!==entry.item.invitationRevision||row.reviewed!==entry.item.reviewed||row.reservationState!==entry.item.reservationState||row.reservationState==="review_required"||row.loginState!=="verified"){
        update(entry,"review_required");continue;
      }
      if(atomic){
        checkScope();entry.phase="prepare demo account";update(entry,"staging");
        const action="complete_demo_staff_candidate";
        const receipt=await execute(action,{schoolId,personId:row.personId,invitationId:row.invitationId,expectedSchoolRevision:schoolRevision,expectedPersonRevision:row.personRevision,expectedInvitationRevision:row.invitationRevision,confirmEmail:row.email,confirmSyntheticOnly:true,reason:reason.trim(),reportBlocked:true});
        checkScope();
        if(receipt?.status==="blocked"&&receipt.schoolId===schoolId&&receipt.invitationId===row.invitationId&&receipt.revision===row.invitationRevision&&receipt.action===action&&receipt.accessEnabled===false&&blockers.has(receipt.blocker)){
          entry.blocker=receipt.blocker;update(entry,"blocked");continue;
        }
        if(receipt?.schoolId!==schoolId||receipt.invitationId!==row.invitationId||receipt.revision!==row.invitationRevision+1||receipt.status!=="staged"||receipt.accessEnabled!==false)throw Error("Candidate action receipt not confirmed.");
        update(entry,"staged");continue;
      }
      // Compatibility only for already published clients and older regression fixtures.
      for(let step=0;step<3;step++){
        checkScope();
        const staging=row.reservationState==="reserved"&&row.reviewed===true,reserving=row.reservationState==="none"&&row.reviewed===true,reviewing=row.reservationState==="none"&&row.reviewed===false;
        if(!staging&&!reserving&&!reviewing)throw Error("Candidate transition requires review.");
        const action=staging?"stage_demo_staff_candidate":reserving?"reserve_demo_staff_identity":"record_demo_staff_candidate";
        entry.phase=staging?"link suspended membership":reserving?"reserve identity":"review verified login";
        update(entry,staging?"staging":reserving?"reserving":"reviewing");
        const receipt=await execute(action,{schoolId,personId:row.personId,invitationId:row.invitationId,expectedSchoolRevision:schoolRevision,expectedPersonRevision:row.personRevision,expectedInvitationRevision:row.invitationRevision,confirmEmail:row.email,confirmSyntheticOnly:true,reason:reason.trim(),reportBlocked:true});
        checkScope();
        if(receipt?.status==="blocked"&&receipt.schoolId===schoolId&&receipt.invitationId===row.invitationId&&receipt.revision===row.invitationRevision&&receipt.action===action&&receipt.accessEnabled===false&&blockers.has(receipt.blocker)){
          entry.blocker=receipt.blocker;update(entry,"blocked");break;
        }
        const nextRevision=row.invitationRevision+(reserving?0:1);
        if(receipt?.schoolId!==schoolId||receipt.invitationId!==row.invitationId||receipt.revision!==nextRevision||receipt.status!==(staging?"staged":reserving?"reserved_only":"prepared_only")||receipt.accessEnabled!==false)throw Error("Candidate action receipt not confirmed.");
        if(staging){update(entry,"staged");break;}
        entry.phase=reserving?"confirm reservation":"confirm invitation review";
        const next=match(await read(),row);
        if(!next||next.invitationRevision!==nextRevision||next.reviewed!==true||next.loginState!=="verified"||next.reservationState!==(reserving?"reserved":"none"))throw Error("Candidate state changed before next action.");
        row=next;
      }
      if(!["staged","blocked"].includes(entry.state))throw Error("Staging not confirmed.");
    }catch(error){
      // No retry after an uncertain mutation or changed scope, even for other rows.
      const code=String(error?.code||"").replace(/^functions\//,"");
      entry.errorCode=["permission-denied","unauthenticated","failed-precondition","invalid-argument","already-exists","not-found","resource-exhausted","unavailable","deadline-exceeded","internal","aborted"].includes(code)?code:"receipt_or_scope_unconfirmed";
      update(entry,"unconfirmed");return {results,stopped:true};
    }
  }
  return {results,stopped:false};
}
