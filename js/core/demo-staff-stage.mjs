// Orchestrate existing revision-bound actions, never grant ordinary school access.
export const DEMO_STAFF_STAGE_LIMIT=12;
export async function stageDemoStaffSelection(items,{schoolId,schoolRevision,reason,checkScope,readCandidates,execute,onChange=()=>{}}){
  if(!Array.isArray(items)||items.length<1||items.length>DEMO_STAFF_STAGE_LIMIT||new Set(items.map(row=>row.personId)).size!==items.length||new Set(items.map(row=>row.invitationId)).size!==items.length||new Set(items.map(row=>row.email)).size!==items.length||typeof reason!=="string"||reason.trim().length<12||reason.length>500)
    throw Error("Select 1–12 distinct candidates and enter a synthetic-only review reason.");
  const results=items.map(item=>({item,state:"not_started"}));
  const update=(entry,state)=>{entry.state=state;onChange(results.map(row=>({...row})));};
  const read=async()=>{
    checkScope();
    const result=await readCandidates();checkScope();
    if(result?.schoolId!==schoolId||result.schoolRevision!==schoolRevision||result.accessEnabled!==false||result.stagingAuthority!=="explicit_active"||!Array.isArray(result.candidates))throw Error("Candidate review scope changed.");
    return result.candidates;
  };
  const match=(rows,item)=>rows.find(row=>row.personId===item.personId&&row.invitationId===item.invitationId&&row.email===item.email&&row.role===item.role&&row.personRevision===item.personRevision);
  for(const entry of results){
    try{
      let row=match(await read(),entry.item);
      if(!row||row.invitationRevision!==entry.item.invitationRevision||row.reviewed!==entry.item.reviewed||row.reservationState!==entry.item.reservationState||row.reservationState==="review_required"||row.loginState!=="verified"){
        update(entry,"review_required");continue;
      }
      for(let step=0;step<3;step++){
        checkScope();
        const staging=row.reservationState==="reserved"&&row.reviewed===true,reserving=row.reservationState==="none"&&row.reviewed===true,reviewing=row.reservationState==="none"&&row.reviewed===false;
        if(!staging&&!reserving&&!reviewing)throw Error("Candidate transition requires review.");
        const action=staging?"stage_demo_staff_candidate":reserving?"reserve_demo_staff_identity":"record_demo_staff_candidate";
        update(entry,staging?"staging":reserving?"reserving":"reviewing");
        const receipt=await execute(action,{schoolId,personId:row.personId,invitationId:row.invitationId,expectedSchoolRevision:schoolRevision,expectedPersonRevision:row.personRevision,expectedInvitationRevision:row.invitationRevision,confirmEmail:row.email,confirmSyntheticOnly:true,reason:reason.trim()});
        checkScope();
        const nextRevision=row.invitationRevision+(reserving?0:1);
        if(receipt?.schoolId!==schoolId||receipt.invitationId!==row.invitationId||receipt.revision!==nextRevision||receipt.status!==(staging?"staged":reserving?"reserved_only":"prepared_only")||receipt.accessEnabled!==false)throw Error("Candidate action receipt not confirmed.");
        if(staging){update(entry,"staged");break;}
        const next=match(await read(),row);
        if(!next||next.invitationRevision!==nextRevision||next.reviewed!==true||next.loginState!=="verified"||next.reservationState!==(reserving?"reserved":"none"))throw Error("Candidate state changed before next action.");
        row=next;
      }
      if(entry.state!=="staged")throw Error("Staging not confirmed.");
    }catch(error){
      // No retry after an uncertain mutation or changed scope, even for other rows.
      const code=String(error?.code||"").replace(/^functions\//,"");
      entry.errorCode=["permission-denied","unauthenticated","failed-precondition","invalid-argument","already-exists","not-found","resource-exhausted","unavailable","deadline-exceeded","internal","aborted"].includes(code)?code:"";
      update(entry,"unconfirmed");return {results,stopped:true};
    }
  }
  return {results,stopped:false};
}
