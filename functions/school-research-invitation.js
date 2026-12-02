"use strict";
// School-scoped optional external research invitations. No grades or survey answers are stored here.
const {randomBytes,createHash}=require("node:crypto");
const BRIDGE_TIMEOUT_MS=25000;
// This receipt is a Home-display preference only, never proof of research consent for analysis.
function receiptScope(c){return createHash("sha256").update(JSON.stringify([c.studyId,c.waveId,c.bridgeUrl,c.receiptRevision||c.startsAt])).digest("hex");}
const {getSchoolContext,TenantAccessError}=require("./tenant-access.js");
const {rowKey}=require("./school-academics.js");
const ID=/^[A-Za-z0-9_-]{1,128}$/;
const CODE=/^ADM-[A-F0-9]{8}$/;
const deny=(code,message)=>{throw new TenantAccessError(code,message);};
function validatedConfig(c,now){
  if(!c||c.enabled!==true||c.authorizationConfirmed!==true||
     !Number.isFinite(c.startsAt)||!Number.isFinite(c.endsAt)||now<c.startsAt||now>=c.endsAt||
     typeof c.studyId!=="string"||!ID.test(c.studyId)||c.studyId==="home_invitation"||typeof c.waveId!=="string"||!ID.test(c.waveId)||
     !Array.isArray(c.offeringIds)||!c.offeringIds.length||c.offeringIds.length>40||
     c.offeringIds.some(id=>typeof id!=="string"||!ID.test(id))||
     typeof c.bridgeSecret!=="string"||! /^[a-f0-9]{64}$/i.test(c.bridgeSecret))return null;
  try{const u=new URL(c.bridgeUrl);
    if(u.origin!=="https://script.google.com"||!/^\/(?:a\/macros\/(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}\/|macros\/)s\/[A-Za-z0-9_-]+\/exec$/.test(u.pathname)||u.search||u.hash||u.username||u.password)return null;
  }catch{return null;}
  return c;
}
function validPrefill(value,code){
  try{const u=new URL(value);
    return u.origin==="https://docs.google.com"&&!u.username&&!u.password&&
      /^\/forms\/d\/(?:e\/)?[A-Za-z0-9_-]+\/viewform$/.test(u.pathname)&&
      [...u.searchParams].some(([key,v])=>/^entry\.\d+$/.test(key)&&v===code);
  }catch{return false;}
}
class BridgeVerificationError extends Error {
  constructor(reason){super("Research bridge verification: "+reason);this.reason=reason;}
}
function bridgeFailureMessage(error){
  const messages={
    login:"Google requires a sign-in for this web app. Deploy as Me, with access Anyone (not only your school or Google accounts).",
    redirect:"Google returned an unexpected redirect. Use the deployed web app /exec URL.",
    http:"Google rejected the web app request. Check that the deployment is active and accessible to Anyone.",
    nonjson:"Google did not return a bridge response. Check the deployed script version and web app access settings.",
    rejected:"The script rejected the verification request. Check that the key comes from the same project as the /exec URL, the latest script version is deployed, and the form is published and accepting responses.",
    invalid:"The script returned an invalid completion response or prefilled survey link. Check that the latest research bridge script is deployed.",
    timeout:"Google took too long to respond. Try verifying again.",
  };
  return messages[error?.reason]||(error?.name==="TimeoutError"||error?.name==="AbortError"?messages.timeout:"Could not connect to the private Google Forms bridge. Check the deployment and retry.");
}
async function queryBridge(config,code,fetcher,timeoutMs=BRIDGE_TIMEOUT_MS){
  const signal=AbortSignal.timeout(timeoutMs);
  let response=await fetcher(config.bridgeUrl,{method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({secret:config.bridgeSecret,code}),signal,redirect:"manual"});
  // ContentService redirects its result to a Google-hosted one-time URL. Never
  // forward the secret/body to a redirect target or follow an arbitrary host.
  if(response.status===302||response.status===303){
    const target=new URL(response.headers.get("location"));
    if(target.origin==="https://accounts.google.com")throw new BridgeVerificationError("login");
    if(target.origin!=="https://script.googleusercontent.com"||target.username||target.password)throw new BridgeVerificationError("redirect");
    response=await fetcher(target.href,{method:"GET",signal,redirect:"error"});
  }
  if(!response.ok)throw new BridgeVerificationError([401,403].includes(response.status)?"login":"http");
  let result;try{result=await response.json();}catch{throw new BridgeVerificationError("nonjson");}
  if(result?.ok!==true)throw new BridgeVerificationError("rejected");
  if(typeof result.completed!=="boolean"||!validPrefill(result.url,code))throw new BridgeVerificationError("invalid");
  return {completed:result.completed,url:result.url};
}
function publicConfig(c){
  return c?{enabled:c.enabled===true,authorizationConfirmed:c.authorizationConfirmed===true,
    studyId:c.studyId,waveId:c.waveId,offeringIds:c.offeringIds||[],startsAt:c.startsAt,endsAt:c.endsAt,
    bridgeConfigured:Boolean(c.bridgeUrl&&c.bridgeSecret)}:null;
}
function createSchoolResearchInvitationService({db,now=Date.now,fetcher=globalThis.fetch,makeCode=()=> "ADM-"+randomBytes(4).toString("hex").toUpperCase()}){
  async function configure(request,input,action){
    const ctx=await getSchoolContext({db,request,schoolId:input.schoolId,roles:["school_admin"]});
    if(ctx.platformOverride&&input.platformMode!=="assist")deny("permission-denied","Use real school administration or explicit System Admin school assistance.");
    const root="schools/"+ctx.schoolId+"/",ref=db.doc(root+"research_studies/home_invitation");
    const previous=(await ref.get()).data();
    if(action==="get_config")return {config:publicConfig(previous)};
    if(input.enabled===false){
      await ref.set({enabled:false,updatedAt:new Date(now()),updatedBy:ctx.uid},{merge:true});
      return {config:previous?publicConfig({...previous,enabled:false}):null};
    }
    const candidate={enabled:true,authorizationConfirmed:input.authorizationConfirmed===true,
      studyId:input.studyId,waveId:input.waveId,offeringIds:[...new Set(Array.isArray(input.offeringIds)?input.offeringIds:[])],
      startsAt:input.startsAt,endsAt:input.endsAt,
      bridgeUrl:input.bridgeUrl||previous?.bridgeUrl,bridgeSecret:input.bridgeSecret||previous?.bridgeSecret};
    if(!Number.isFinite(candidate.startsAt)||!Number.isFinite(candidate.endsAt)||candidate.endsAt<=now()||
      candidate.endsAt<=candidate.startsAt||!validatedConfig(candidate,Math.max(candidate.startsAt,now())))
      deny("invalid-argument","Select active classes, a valid study and wave, a time window, confirmed authorization and a configured Forms bridge.");
    const offerings=await Promise.all(candidate.offeringIds.map(id=>db.doc(root+"course_offerings/"+id).get()));
    if(offerings.some(s=>!s.exists||s.data().schoolId!==ctx.schoolId||s.data().status!=="active"))
      deny("failed-precondition","Every selected class must be active in this school.");
    try{await queryBridge(candidate,makeCode(),fetcher);}catch(error){
      deny("failed-precondition",bridgeFailureMessage(error));
    }
    // A write goes only to the server-only configuration, not grades or student records.
    // Re-verifying or changing the deployment invalidates prior Home-only receipts.
    await ref.set({...candidate,receiptRevision:randomBytes(16).toString("hex"),updatedAt:new Date(now()),updatedBy:ctx.uid});
    return {config:publicConfig(candidate)};
  }
  return async request=>{
    const input=request.data||{},action=input.action||"status";
    if(action==="get_config"||action==="set_config")return configure(request,input,action);
    if(!["status","open","check","dismiss","reopen"].includes(action)||Object.keys(input).some(k=>!["action","schoolId"].includes(k)))
      deny("invalid-argument","Invalid research invitation request.");
    const ctx=await getSchoolContext({db,request,schoolId:input.schoolId,roles:["student"]});
    if(ctx.platformOverride||!ctx.roles.includes("student"))return {state:"inactive"};
    const root="schools/"+ctx.schoolId+"/";
    const config=validatedConfig((await db.doc(root+"research_studies/home_invitation").get()).data(),now());
    if(!config)return {state:"inactive"};
    const member=(await db.doc(root+"memberships/"+ctx.uid).get()).data();
    const personId=member?.personId;
    if(member?.schoolId!==ctx.schoolId||member.status!=="active"||!member.roles?.includes("student")||typeof personId!=="string"||!ID.test(personId))
      return {state:"unavailable",reason:"student_record"};
    const person=(await db.doc(root+"people/"+personId).get()).data();
    if(person?.schoolId!==ctx.schoolId||person.kind!=="student"||person.status!=="active"||person.authUid!==ctx.uid)
      return {state:"unavailable",reason:"student_record"};
    // Normal enrollments use the canonical person/offering key. Read only the
    // selected classes first, so a long history cannot hide a current enrollment.
    const selected=new Set(config.offeringIds);
    const activeMatch=e=>e?.schoolId===ctx.schoolId&&e.personId===personId&&e.status==="active"&&selected.has(e.offeringId);
    const direct=await Promise.all([...selected].map(id=>db.doc(root+"enrollments/"+rowKey(personId,id)).get()));
    let candidates=[...new Set(direct.map(d=>d.data()).filter(activeMatch).map(e=>e.offeringId))];
    if(!candidates.length){
      // Preserve existing noncanonical enrollment document IDs during migration.
      const enrollments=await db.collection(root+"enrollments").where("personId","==",personId).limit(101).get();
      candidates=[...new Set(enrollments.docs.map(d=>d.data()).filter(activeMatch).map(e=>e.offeringId))];
      if(!candidates.length&&enrollments.size>=101)return {state:"unavailable",reason:"enrollment_lookup"};
    }
    const offerings=await Promise.all(candidates.map(id=>db.doc(root+"course_offerings/"+id).get()));
    if(!offerings.some(s=>s.exists&&s.data().schoolId===ctx.schoolId&&s.data().status==="active"))return {state:"inactive"};
    const study=root+"research_studies/"+config.studyId+"/";
    const participant=db.doc(study+"participants/"+personId);
    let record=(await participant.get()).data();
    const dismissed=record?.dismissedWave===config.waveId;
    const scope=receiptScope(config);
    if(action==="dismiss"||action==="reopen"){
      // This is only a homepage preference, never research consent or survey completion.
      await participant.set({dismissedWave:action==="dismiss"?config.waveId:null},{merge:true});
      return {state:action==="dismiss"?"dismissed":"invited"};
    }
    if(dismissed&&action==="status")return {state:"dismissed"};
    if(CODE.test(record?.code||"")&&record.homeReceiptScope===scope)return {state:"completed"};
    // Initial Home admission never waits for a Google Forms network request.
    if(action==="status")return {state:"invited",...(CODE.test(record?.code||"")?{checkRequired:true}:{})};
    if(action==="open"&&!record?.code){
      for(let attempt=0;attempt<5;attempt++){
        const code=makeCode();
        if(!CODE.test(code))throw Error("Invalid generated research code");
        const claim=db.doc(study+"codes/"+code);
        const assigned=await db.runTransaction(async tx=>{
          const existing=(await tx.get(participant)).data();
          if(existing?.code)return existing.code;
          if((await tx.get(claim)).exists)return null;
          tx.create(claim,{personId});
          tx.set(participant,{code,assignedAt:new Date(now())},{merge:true});
          return code;
        });
        if(assigned){record={code:assigned};break;}
      }
      if(!record?.code)deny("unavailable","Could not assign a research code. You can continue to Home.");
    }
    if(!record?.code)return {state:"invited"};
    if(!CODE.test(record.code))return {state:"unavailable"};
    // Only a matching, consenting Google Forms receipt can report completion.
    // No raw answer, email, school identity or student name crosses this bridge.
    try{
      const receipt=await queryBridge(config,record.code,fetcher);
      if(receipt.completed){
        // A positive server-verified receipt suppresses repeated slow checks on Home.
        // The Forms response remains authoritative for research consent/withdrawal.
        await participant.set({homeReceiptScope:scope,homeReceiptVerifiedAt:new Date(now())},{merge:true});
        return {state:"completed"};
      }
      return {state:"invited",...(action==="open"?{url:receipt.url,code:record.code}:{})};
    }catch{return {state:"unavailable"};}
  };
}
module.exports={createSchoolResearchInvitationService,validatedConfig,validPrefill,queryBridge,bridgeFailureMessage};
