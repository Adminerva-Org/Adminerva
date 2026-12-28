"use strict";
// On-demand, bounded aggregate reads of the authoritative platform registries.
// No login identities, institution IDs or private school records leave this reader.
const SCHOOL_LIMIT=1000,ACCOUNT_LIMIT=10000;
async function readDirectoryMetrics({db,auth,now=Date.now}){
 const fail=()=>({state:"unavailable",total:null,groups:[]});
 const [schools,accounts]=await Promise.allSettled([
  (async()=>{
   const snap=await db.collection("platform_schools").limit(SCHOOL_LIMIT+1).get();
   if(!Array.isArray(snap.docs))throw Error("Registry unavailable");
   const counts={active:0,pilot:0,draft:0,suspended:0,archived:0,unknown:0,demo:0};
   for(const doc of snap.docs.slice(0,SCHOOL_LIMIT)){
    const school=doc.data();
    // Registry totals include every tenant, but demo tenants never inflate normal lifecycle buckets.
    if(school?.tenantPurpose==="demo"){counts.demo++;continue;}
    const state=school?.state;counts[Object.hasOwn(counts,state)?state:"unknown"]++;
   }
   const capped=snap.docs.length>SCHOOL_LIMIT;
   return {state:capped?"partial":"available",total:Math.min(snap.docs.length,SCHOOL_LIMIT),capped,groups:Object.entries(counts).map(([label,value])=>({label,value}))};
  })(),
  (async()=>{
   let token,total=0,capped=false;
   const counts={"Enabled · verified":0,"Enabled · unverified":0,"Disabled":0},seen=new Set();
   for(let i=0;i<10;i++){
    const page=await auth.listUsers(1000,token);
    if(!Array.isArray(page.users)||page.users.length>1000)throw Error("Directory unavailable");
    for(const user of page.users){
     if(typeof user.uid!=="string"||seen.has(user.uid))throw Error("Inconsistent directory snapshot");
     seen.add(user.uid);total++;
     counts[user.disabled?"Disabled":user.emailVerified?"Enabled · verified":"Enabled · unverified"]++;
    }
    const next=page.pageToken||undefined;
    if(!next){capped=false;break;}
    if(next===token||!page.users.length)throw Error("Invalid directory cursor");
    token=next;capped=true;
   }
   return {state:capped?"partial":"available",total,capped,groups:Object.entries(counts).map(([label,value])=>({label,value}))};
  })()
 ]);
 return {schools:schools.status==="fulfilled"?schools.value:fail(),accounts:accounts.status==="fulfilled"?accounts.value:fail(),generatedAt:now()};
}
module.exports={readDirectoryMetrics,SCHOOL_LIMIT,ACCOUNT_LIMIT};
