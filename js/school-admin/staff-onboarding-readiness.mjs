// Read-only projection of existing directory, membership and invitation evidence.
// An invitation or school membership is not proof of a Firebase login or mailbox setup.
export function staffOnboardingReadiness({person,membership,invitations,schoolState,now=Date.now()}={}){
  const draft=schoolState==="draft"?" This is a draft school: invitation acceptance and staff appointments are not available yet.":"";
  const result=(state,message)=>({state,message:message+draft});
  if(!person||person.kind!=="staff")return result("unavailable","Staff account readiness is unavailable.");
  if(person.status!=="active")return result("inactive","Staff directory record is inactive.");
  if(person.accountLinked){
    if(!membership)return result("review","An account reference is linked, but no matching school membership was returned. Review identity and access before creating another login.");
    if(membership.status==="active")return result("member_active","Active school membership. Firebase login, password setup and mailbox verification have not been checked here.");
    return result("member_inactive","Linked account has inactive or unresolved school access. Review existing access rather than creating another login.");
  }
  if(membership)return result("review","School membership and the directory account reference disagree. Review the identity before inviting.");
  if(!Array.isArray(invitations))return result("unavailable","Invitation status could not be checked.");
  if(invitations.some(row=>row?.status==="accepted"))return result("review","An accepted invitation exists but the account reference is missing. Review existing identity and access.");
  if(invitations.some(row=>row?.status==="pending"&&Number.isFinite(row.expiresAt)&&row.expiresAt>now))
    return result("pending","Pending invitation recorded. Login creation, password setup and email verification are not confirmed.");
  if(invitations.some(row=>row?.status==="pending"&&!Number.isFinite(row.expiresAt)))
    return result("review","Pending invitation expiry is unavailable. Review the existing invitation before issuing another.");
  if(invitations.length>=50)return result("review","Invitation history reached the review limit. Check existing records before issuing another.");
  if(invitations.some(row=>row?.status==="pending"))
    return result("expired","Invitation expired. Review and renew the existing invitation if still appropriate.");
  if(invitations.length)return result("review","Previous invitation records exist. Review their status before inviting again.");
  return result("not_linked","No account reference or invitation was found for this staff profile. Prepare an invitation; a login may still exist independently.");
}
