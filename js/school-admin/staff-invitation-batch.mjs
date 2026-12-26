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
export async function prepareStaffBatch(rows,{checkScope,invite,createLogin,sendSetup,provision=false,onChange=()=>{}}){
  const results=rows.map(row=>({row,state:"not_started",invitationConfirmed:false,loginConfirmed:false,emailRequestConfirmed:false}));
  const update=(item,state)=>{item.state=state;onChange(results.map(entry=>({...entry})));};
  for(const item of results){
    try{
      checkScope();
      update(item,"invitation_unconfirmed");
      const result=await invite(item.row);
      if(result?.status!=="pending"||!result.invitationId)throw Error("Invitation not confirmed.");
      item.invitationConfirmed=true;
      checkScope();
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
    }catch{
      onChange(results.map(entry=>({...entry})));
      break;
    }
  }
  return results;
}
