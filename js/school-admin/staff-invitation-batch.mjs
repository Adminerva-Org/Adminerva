// Bounded sequential preparation; no automatic replay after an uncertain side effect.
export const STAFF_BATCH_LIMIT=12;
export function normalizeStaffBatch(rows,people){
  if(!Array.isArray(rows)||rows.length<1||rows.length>STAFF_BATCH_LIMIT||!Array.isArray(people))
    throw Error("Choose 1–12 staff profiles.");
  const byId=new Map(people.map(row=>[row.personId,row])),usedPeople=new Set(),usedEmails=new Set();
  return rows.map((row,index)=>{
    const person=byId.get(row?.personId),email=String(row?.email||"").trim().toLowerCase(),role=row?.role;
    if(!person||typeof person.displayName!=="string"||!person.displayName.trim()||!Number.isSafeInteger(person.revision)||person.revision<1||!["teacher","registrar"].includes(role))
      throw Error("Row "+(index+1)+": select a current staff profile and role.");
    if(email.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
      throw Error("Row "+(index+1)+": enter a valid exact email address.");
    if(usedPeople.has(person.personId)||usedEmails.has(email))
      throw Error("Row "+(index+1)+": each staff profile and email must be unique.");
    usedPeople.add(person.personId);usedEmails.add(email);
    return {personId:person.personId,expectedPersonRevision:person.revision,displayName:person.displayName,email,role};
  });
}
// A missing HTTP route can also produce functions/not-found. Only the callable's
// explicit account-absence message is evidence of an absent login.
export function isMissingStaffLogin(error){
  return String(error?.code||"").replace(/^functions\//,"")==="not-found"&&error?.message==="No account matches that exact email or account ID.";
}
export function staffBatchError(error){
  const code=String(error?.code||"").replace(/^functions\//,"");
  const guidance={
    "permission-denied":"Permission denied. Review school administration or System Admin Assist authority.",
    "unauthenticated":"Sign in again before continuing.",
    "failed-precondition":"A record or invitation prerequisite changed. Review the staff profile and invitation history.",
    "already-exists":"A matching login or processed invitation already exists. Review the existing record.",
    "not-found":"The requested record or service was not found. Verify service availability and refresh before continuing.",
    "invalid-argument":"The request was rejected. Review the exact email, role and current profile.",
    "resource-exhausted":"The service limit was reached. Review the existing records before retrying.",
    "unavailable":"The service is unavailable. Check the recorded outcome before retrying.",
    "deadline-exceeded":"The request timed out. Check the recorded outcome before retrying."
  };
  // Only known, fixed application messages may be displayed; never expose arbitrary provider details.
  const known=[
    "Conflicting invitation history. Review this staff record and email individually before preparing another account.",
    "The selected staff profile changed. Reload staff before preparing another invitation.",
    "This person already has a linked account. Use role or access recovery instead of another invitation.",
    "This invitation has already been processed. Use the recovery workflow.",
    "Batch staff preparation requires explicit System Admin Assist.",
    "Invitation history is too large for batch preparation. Review the staff record individually before preparing another account."
  ];
  return known.includes(error?.message)?error.message:guidance[code]||"Outcome could not be verified. Review the existing record before retrying.";
}
export function staffAliases(base,prefix,start,count){
  const match=/^([a-z0-9.]+)@gmail\.com$/i.exec(String(base||"").trim());
  if(!match||!/^[a-z0-9]{1,20}$/i.test(prefix)||!Number.isSafeInteger(start)||start<1||start>9999||!Number.isSafeInteger(count)||count<1||count>STAFF_BATCH_LIMIT||start+count-1>9999)
    throw Error("Enter a base Gmail address (without +), an alphanumeric prefix and a valid starting number.");
  return Array.from({length:count},(_,i)=>(match[1]+"+"+prefix+(start+i)+"@gmail.com").toLowerCase());
}
export function staffInvitationReview(row,record,invitationId){
  const person=record?.person;
  if(!person||person.personId!==row.personId||person.kind!=="staff"||person.status!=="active"||person.accountLinked||person.revision!==row.expectedPersonRevision)
    return {blocked:"Staff profile changed, is inactive or already linked. Review the person record."};
  if(!Array.isArray(record.invitations)||record.invitations.length>=50)
    return {blocked:"Invitation history is unavailable or incomplete. Review the person record."};
  const revoked=record.invitations.filter(item=>item.invitationId===invitationId&&item.status==="revoked"&&item.recoverableDemoRevocation===true&&item.requestedRole===row.role&&Number.isSafeInteger(item.revision)&&item.revision>0);
  const others=record.invitations.filter(item=>!revoked.includes(item));
  if(others.some(item=>item.invitationId!==invitationId||item.requestedRole!==row.role||item.status!=="pending"))
    return {blocked:"Conflicting invitation history. Review the existing invitation on this staff profile."};
  return {invitation:revoked.length?"Reviewed revoked history — explicit demo recovery required":others.length?"Matching pending invitation (reuse or renew)":"No existing invitation on this profile",...(revoked.length?{reviewedRevocations:revoked.map(item=>({invitationId:item.invitationId,revision:item.revision}))}:{})};
}
export async function prepareStaffBatch(rows,{checkScope,review,confirmReview,invite,createLogin,sendSetup,provision=false,reviewOnly=false,onChange=()=>{}}){
  const results=rows.map(row=>({row,state:"not_started",invitationConfirmed:false,loginConfirmed:false,emailRequestConfirmed:false}));
  const update=(item,state)=>{item.state=state;onChange(results.map(entry=>({...entry})));};
  if(reviewOnly&&typeof review!=="function")throw Error("A read-only review is required.");
  if(review){
    // Review the entire selected set before any mutation. Read failures abort the batch.
    try{
      for(const item of results){
        checkScope();
        item.review=await review(item.row);
        checkScope();
        if(!item.review||typeof item.review!=="object")throw Error("Review not confirmed.");
        update(item,item.review.blocked?"review_blocked":"reviewed");
      }
      checkScope();
      if(reviewOnly){
        for(const item of results)if(item.state==="reviewed")update(item,"review_complete");
        return results;
      }
      if(confirmReview&&!await confirmReview(results)){
        for(const item of results)if(item.state==="reviewed")update(item,"review_cancelled");
        return results;
      }
      checkScope();
    }catch(error){
      const item=results.find(entry=>entry.state==="not_started")||results.find(entry=>entry.state==="reviewed");
      if(item){item.error=staffBatchError(error);update(item,"review_unavailable");}
      return results;
    }
  }
  for(const item of results){
    if(item.state==="review_blocked")continue;
    try{
      checkScope();
      update(item,"invitation_unconfirmed");
      const result=await invite(item.row,item.review);
      if(result?.status!=="pending"||!result.invitationId)throw Error("Invitation not confirmed.");
      item.invitationConfirmed=true;
      checkScope();
      if(provision&&item.review?.existingLogin){
        // An existing account is discovery only; never reset or claim it as a demo identity.
        update(item,"existing_login");
        continue;
      }
      if(provision){
        update(item,"login_unconfirmed");
        const account=await createLogin(item.row);
        if(!account?.uid||account.email?.toLowerCase()!==item.row.email||account.disabled===true)throw Error("Login not confirmed.");
        item.loginConfirmed=true;
        checkScope();
        update(item,"email_unconfirmed");
        await sendSetup(item.row);
        item.emailRequestConfirmed=true;
        checkScope();
      }
      update(item,"prepared");
    }catch(error){
      item.error=staffBatchError(error);
      if(item.state==="reviewed"||item.state==="not_started")update(item,"review_unavailable");
      else onChange(results.map(entry=>({...entry})));
      break;
    }
  }
  return results;
}

export const UNIFIED_STAFF_INVITE_LIMIT=100;
export function normalizeUnifiedStaffInvites(matrix,defaultRole="teacher"){
  if(!Array.isArray(matrix)||matrix.length<1||matrix.length>UNIFIED_STAFF_INVITE_LIMIT)
    throw Error("Enter 1–100 staff rows.");
  const used=new Set();
  return matrix.map((values,index)=>{
    if(!Array.isArray(values)||values.length<2||values.length>3)throw Error("Row "+(index+1)+": enter name, email and optional role.");
    const displayName=String(values[0]||"").trim(),email=String(values[1]||"").trim().toLowerCase(),role=String(values[2]||defaultRole).trim().toLowerCase();
    if(!displayName||displayName.length>140||email.length>254||!/^[^\s@/]+@[^\s@/]+\.[^\s@/]+$/.test(email)||!["teacher","registrar"].includes(role))
      throw Error("Row "+(index+1)+": enter a name, valid email and teacher or registrar role.");
    if(used.has(email))throw Error("Row "+(index+1)+": duplicate email; use one invitation per staff member.");
    used.add(email);return {displayName,email,role};
  });
}
export async function prepareUnifiedStaffInvites(rows,{schoolId,checkScope,invite,onChange=()=>{}}){
  if(!Array.isArray(rows)||rows.length<1||rows.length>UNIFIED_STAFF_INVITE_LIMIT)throw Error("Enter 1–100 staff rows.");
  const results=rows.map(row=>({row,state:"not_started"}));
  const publish=()=>onChange(results.map(item=>({...item})));
  for(const item of results){
    try{
      checkScope();item.state="saving";publish();
      const receipt=await invite(item.row);checkScope();
      if(receipt?.schoolId!==schoolId||receipt.email!==item.row.email||receipt.role!==item.row.role||receipt.status!=="pending"||
        !/^[a-f0-9]{48}$/.test(receipt.invitationId||"")||!/^[A-Za-z0-9_-]{1,128}$/.test(receipt.personId||""))throw Error("Invitation receipt not confirmed.");
      item.state="invited";item.invitationId=receipt.invitationId;item.personId=receipt.personId;item.delivery=receipt.delivery||"not_sent";publish();
    }catch(error){
      item.state="attention";item.error=staffBatchError(error);publish();return {results,stopped:true};
    }
  }
  return {results,stopped:false};
}
