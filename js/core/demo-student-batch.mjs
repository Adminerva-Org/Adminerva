// Bulk login preparation only: never grant membership, accept an invitation or reset an existing login.
export const DEMO_STUDENT_BATCH_LIMIT=12;
export function normalizeDemoStudentBatch(rows,people){
  if(!Array.isArray(rows)||rows.length<1||rows.length>DEMO_STUDENT_BATCH_LIMIT||!Array.isArray(people))throw Error("Select 1–12 registered student profiles.");
  const byId=new Map(people.map(person=>[person.personId,person])),usedPeople=new Set(),usedEmails=new Set();
  return rows.map((row,index)=>{
    const person=byId.get(row?.personId),email=String(row?.email||"").trim().toLowerCase();
    if(!person||person.state!=="review_email"||typeof person.displayName!=="string"||!person.displayName.trim()||
      !Number.isSafeInteger(person.personRevision)||person.personRevision<1||row.confirmSyntheticOnly!==true)
      throw Error("Row "+(index+1)+": select a current eligible synthetic student and confirm its identity.");
    if(email.length>254||!/^[^\s@/]+@[^\s@/]+\.[^\s@/]+$/.test(email))throw Error("Row "+(index+1)+": enter the exact registered email.");
    if(usedPeople.has(person.personId)||usedEmails.has(email))throw Error("Each student and exact email must be unique.");
    usedPeople.add(person.personId);usedEmails.add(email);
    return {personId:person.personId,expectedPersonRevision:person.personRevision,displayName:person.displayName,email,confirmSyntheticOnly:true};
  });
}
export async function prepareDemoStudentBatch(rows,{checkScope,review,confirmCreate,createLogin,sendSetup,onChange=()=>{}}){
  const results=rows.map(row=>({row,state:"not_started",loginConfirmed:false,emailRequestConfirmed:false}));
  const publish=()=>onChange(results.map(item=>({...item})));
  const update=(item,state)=>{item.state=state;publish();};
  const known=new Set(["missing_login","verified_login","email_unverified","disabled","identity_review","unavailable"]);
  // Review ALL selected rows before any writes, then recheck immediately before each create.
  for(const item of results){
    try{
      checkScope();update(item,"reviewing");
      const state=await review(item.row);checkScope();
      if(!known.has(state))throw Error("Unknown review result.");
      update(item,state);
    }catch{update(item,"review_unconfirmed");return {results,stopped:true};}
  }
  if(results.some(item=>["disabled","identity_review","unavailable"].includes(item.state)))return {results,stopped:true};
  const missing=results.filter(item=>item.state==="missing_login");
  if(!missing.length)return {results,stopped:false};
  checkScope();
  if(!await confirmCreate(missing.map(item=>item.row)))return {results,stopped:false,cancelled:true};
  for(const item of missing){
    try{
      checkScope();update(item,"rechecking");
      const state=await review(item.row);checkScope();
      if(state!=="missing_login"){update(item,known.has(state)?state:"review_unconfirmed");return {results,stopped:true};}
      update(item,"login_unconfirmed");
      const account=await createLogin(item.row);
      if(!account?.uid||account.email?.toLowerCase()!==item.row.email||account.disabled===true)throw Error("Login result not confirmed.");
      item.loginConfirmed=true;checkScope();
      update(item,"email_unconfirmed");await sendSetup(item.row);
      item.emailRequestConfirmed=true;checkScope();update(item,"prepared");
    }catch{publish();return {results,stopped:true};}
  }
  return {results,stopped:false};
}

 // Separate explicit staging operation; the canonical server owns identity and registration mutations.
export async function stageDemoStudentBatch(rows,{checkScope,review,confirmStage,stage,onChange=()=>{}}){
  if(!Array.isArray(rows)||rows.length<1||rows.length>DEMO_STUDENT_BATCH_LIMIT||new Set(rows.map(row=>row.personId)).size!==rows.length||new Set(rows.map(row=>row.email)).size!==rows.length||rows.some(row=>row.confirmSyntheticOnly!==true))
    throw Error("Select distinct confirmed synthetic students.");
  const results=rows.map(row=>({row,state:"not_started"}));
  const update=(item,state)=>{item.state=state;onChange(results.map(entry=>({...entry})));};
  const known=new Set(["missing_login","verified_login","email_unverified","disabled","identity_review","unavailable"]);
  for(const item of results){
    try{
      checkScope();update(item,"reviewing");
      const state=await review(item.row);checkScope();
      if(!known.has(state)||state==="unavailable")throw Error("Student review unavailable.");
      update(item,state);
    }catch{update(item,"review_unconfirmed");return {results,stopped:true};}
  }
  const eligible=results.filter(item=>item.state==="verified_login");
  if(!eligible.length)return {results,stopped:false};
  checkScope();
  if(!await confirmStage(eligible.map(item=>item.row)))return {results,stopped:false,cancelled:true};
  for(const item of eligible){
    try{
      checkScope();update(item,"rechecking");
      const current=await review(item.row);checkScope();
      if(current!=="verified_login"){update(item,known.has(current)?current:"review_unconfirmed");return {results,stopped:true};}
      update(item,"stage_unconfirmed");
      const receipt=await stage(item.row);checkScope();
      if(receipt?.state!=="staged"||receipt.personId!==item.row.personId||receipt.personRevision!==item.row.expectedPersonRevision+1||receipt.accessEnabled!==false)throw Error("Staging receipt unconfirmed.");
      update(item,"staged");
    }catch{if(item.state!=="stage_unconfirmed")update(item,"review_unconfirmed");return {results,stopped:true};}
  }
  return {results,stopped:false};
}
