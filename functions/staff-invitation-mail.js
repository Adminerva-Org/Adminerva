"use strict";
const {applicationDefault}=require("firebase-admin/app");
const {createHash}=require("node:crypto");
const {TenantAccessError,isDraftDemoSchool,assertOrdinarySchoolIdentity}=require("./tenant-access.js");
const {FieldValue}=require("firebase-admin/firestore");
const LIMIT=100,MAX_ATTEMPTS=3;
const emailOK=value=>typeof value==="string"&&value.length<=254&&value===value.trim().toLowerCase()&&/^[^\s@/,;<>]+@[^\s@/,;<>]+\.[^\s@/,;<>]+$/.test(value);
const fail=(code,message)=>{throw new TenantAccessError(code,message);};
function mailDeliveryState(row){
 const delivery=row?.mailDelivery;
 if(!delivery)return "not_sent";
 const revision=Number(row?.revision)||1;
 if(Number.isSafeInteger(delivery.revision)&&delivery.revision>=1&&delivery.revision<revision)return "not_sent";
 if(delivery.revision!==revision||!Number.isSafeInteger(delivery.attempt)||delivery.attempt<1||delivery.attempt>MAX_ATTEMPTS||!Number.isFinite(delivery.startedAt))return "uncertain";
 return ["sending","accepted","rejected","uncertain","cancelled"].includes(delivery.state)?delivery.state:"uncertain";
}
function mailRetryAllowed(row,now=Date.now()){
 const state=mailDeliveryState(row),d=row?.mailDelivery;
 if(state==="not_sent")return true;
 return ["accepted","rejected"].includes(state)&&Number.isSafeInteger(d.attempt)&&d.attempt<MAX_ATTEMPTS&&Number.isFinite(d.startedAt)&&now-d.startedAt>=300000;
}
function createInvitationMailTransport({env=process.env,fetcher=globalThis.fetch,credential=()=>applicationDefault()}={}){
 const enabled=()=>env.ADMINERVA_INVITATION_MAIL_ENABLED==="true";
 return {enabled,prepare:async()=>{
  if(!enabled())return null;
  const project=env.GCLOUD_PROJECT||env.GCP_PROJECT||"";
  if(!/^[a-z][a-z0-9-]{4,62}$/.test(project))throw Error("Mail configuration unavailable");
  const token=await credential().getAccessToken();
  const response=await fetcher("https://secretmanager.googleapis.com/v1/projects/"+project+"/secrets/ADMINERVA_INVITATION_MAIL_CONFIG/versions/latest:access",{headers:{Authorization:"Bearer "+token.access_token},signal:AbortSignal.timeout(8000),redirect:"error"});
  if(!response.ok)throw Error("Mail configuration unavailable");
  const config=JSON.parse(Buffer.from((await response.json()).payload.data,"base64").toString("utf8"));
  if(typeof config.apiKey!=="string"||!config.apiKey.startsWith("re_")||!emailOK(config.from))throw Error("Mail configuration unavailable");
  return async ({email,schoolName,schoolId,invitationId,role,draft,key})=>{
   const url="https://adminerva-org.github.io/Adminerva/join-school.html?schoolId="+encodeURIComponent(schoolId)+"&invitationId="+encodeURIComponent(invitationId);
   const text="You have been invited to "+schoolName+" as "+role+".\n\n"+(draft?"Your school is preparing access. Sign in or create your account with your invited email, then follow your school's instructions.":"Sign in with your invited email, verify it if needed, and accept your invitation.")+"\n\n"+url+"\n\nIf you did not expect this invitation, contact your school. The link alone does not grant school access.";
   const response=await fetcher("https://api.resend.com/emails",{method:"POST",headers:{Authorization:"Bearer "+config.apiKey,"Content-Type":"application/json","Idempotency-Key":key},body:JSON.stringify({from:config.from,to:[email],subject:"Your Adminerva invitation — "+schoolName,text}),signal:AbortSignal.timeout(10000),redirect:"error"});
   if([400,401,403,422,429].includes(response.status))return {state:"rejected"};
   if(!response.ok)return {state:"uncertain"};
   const result=await response.json();
   return typeof result?.id==="string"&&result.id.length>0&&result.id.length<=128?{state:"accepted"}:{state:"uncertain"};
  };
 }};
}
async function sendStaffInvitationEmail({db,ctx,request,requireCurrentAdmin,transport,invitationId,expectedRevision,manual=false,clock=Date.now}){
 if(!/^[a-f0-9]{48}$/.test(invitationId||"")||!Number.isSafeInteger(expectedRevision)||expectedRevision<1)fail("invalid-argument","Refresh the invitation before sending.");
 if(ctx.platformOverride&&request.data?.platformMode!=="assist")fail("permission-denied","Use System Admin Assist to send school invitations.");
 const schoolId=ctx.schoolId,prefix="schools/"+schoolId+"/",ref=db.doc(prefix+"invitations/"+invitationId),now=clock();
 const initial=await ref.get(),initialRow=initial.data();
 if(!initial.exists||initialRow.schoolId!==schoolId||(Number(initialRow.revision)||1)!==expectedRevision||initialRow.status!=="pending")fail("failed-precondition","Refresh the pending invitation before sending.");
 const previous=mailDeliveryState(initialRow);
 if(previous!=="not_sent"&&(!manual||!mailRetryAllowed(initialRow,now)))return previous;
 if(!transport.enabled())return previous==="not_sent"?"not_configured":previous;
 let send;
 try{send=await transport.prepare();}catch{return "configuration_unavailable";}
 if(typeof send!=="function")return "configuration_unavailable";
 const rate=db.doc(prefix+"mail_delivery_limits/"+new Date(now).toISOString().slice(0,10)),audit=db.collection(prefix+"directory_audit").doc();
 let job=null,state="not_sent";
 await db.runTransaction(async tx=>{
  job=null;state="not_sent";
  await requireCurrentAdmin(tx);
  await assertOrdinarySchoolIdentity({db,uid:ctx.uid,read:r=>tx.get(r)});
  if(ctx.platformOverride){
   const grant=await tx.get(db.doc("platform_admins/"+ctx.uid));
   if(!grant.exists||grant.data()?.status!=="active"||grant.data()?.role!=="platform_admin")fail("permission-denied","An active Platform Administrator grant is required to send on behalf of a school.");
  }
  const school=await tx.get(db.doc("platform_schools/"+schoolId)),invite=await tx.get(ref);
  const data=school.data(),row=invite.data();
  if(!school.exists||!["draft","active","pilot"].includes(data.state)||(data.tenantPurpose==="demo"&&(!isDraftDemoSchool(data)||!ctx.platformOverride)))fail("failed-precondition","School invitation delivery is unavailable.");
  if(!invite.exists||row.schoolId!==schoolId||row.status!=="pending"||(Number(row.revision)||1)!==expectedRevision||!["teacher","registrar"].includes(row.requestedRole)||!emailOK(row.email)||!Number.isFinite(row.expiresAt?.toMillis?.())||row.expiresAt.toMillis()<=now||
   !/^[A-Za-z0-9_-]{1,128}$/.test(row.personId||"")||createHash("sha256").update(row.requestedRole+"\0"+row.email).digest("hex").slice(0,48)!==invitationId)fail("failed-precondition","The exact pending staff invitation changed. Refresh before sending.");
  const person=await tx.get(db.doc(prefix+"people/"+row.personId));
  if(!person.exists||person.data().schoolId!==schoolId||person.data().kind!=="staff"||person.data().status!=="active"||person.data().authUid)fail("failed-precondition","The staff profile requires review before sending.");
  state=mailDeliveryState(row);
  if(state!=="not_sent"&&(!manual||!mailRetryAllowed(row,now)))return;
  const budget=await tx.get(rate),count=budget.exists?budget.data().count:0;
  if(!Number.isSafeInteger(count)||count<0||count>=LIMIT){state="daily_limit";return;}
  const attempt=state==="not_sent"?1:row.mailDelivery.attempt+1;
  const key="staff-invite/"+schoolId+"/"+invitationId+"/"+expectedRevision+"/"+attempt;
  const delivery={revision:expectedRevision,attempt,state:"sending",startedAt:now,updatedAt:now};
  tx.set(rate,{count:count+1,updatedAt:FieldValue.serverTimestamp()});
  tx.update(ref,{mailDelivery:delivery});
  tx.create(audit,{schoolId,actorUid:ctx.uid,personId:row.personId,invitationId,action:"invitation_email_requested",invitationRevision:expectedRevision,attempt,createdAt:FieldValue.serverTimestamp()});
  job={email:row.email,schoolId,schoolName:String(data.displayName||schoolId).replace(/[\r\n\x00-\x1f\x7f]/g," ").slice(0,120),invitationId,role:row.requestedRole,draft:data.state==="draft",key,delivery,personId:row.personId};
 });
 if(!job)return state;
 let outcome="uncertain";
 try{
  const latest=await ref.get(),row=latest.data();
  if(!latest.exists||row.status!=="pending"||(Number(row.revision)||1)!==expectedRevision||row.mailDelivery?.attempt!==job.delivery.attempt||row.mailDelivery?.state!=="sending"||row.email!==job.email||row.expiresAt?.toMillis?.()<=clock())outcome="cancelled";
  else{
   const result=await send(job);
   if(["accepted","rejected","uncertain"].includes(result?.state))outcome=result.state;
  }
 }catch{/* Unknown network/provider outcome is not retried automatically. */}
 try{
  await db.runTransaction(async tx=>{
   const latest=await tx.get(ref),delivery=latest.data()?.mailDelivery;
   if(latest.exists&&delivery?.revision===expectedRevision&&delivery.attempt===job.delivery.attempt&&delivery.state==="sending")
    tx.update(ref,{mailDelivery:{...delivery,state:outcome,updatedAt:clock()}});
   tx.create(db.collection(prefix+"directory_audit").doc(),{schoolId,actorUid:ctx.uid,personId:job.personId,invitationId,action:"invitation_email_result",invitationRevision:expectedRevision,attempt:job.delivery.attempt,outcome,createdAt:FieldValue.serverTimestamp()});
  });
 }catch{return "uncertain";}
 return outcome;
}
module.exports={createInvitationMailTransport,sendStaffInvitationEmail,mailDeliveryState,mailRetryAllowed};
