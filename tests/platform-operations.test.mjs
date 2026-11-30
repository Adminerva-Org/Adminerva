import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
const {createPlatformOperationsService,vendorProbe}=require("../functions/platform-operations.js");
const PATTERN="a".repeat(20),REASON="Investigate operational failure sample";
const request=(action,extra={},uid="owner")=>({auth:{uid,token:{email:uid+"@example.test",email_verified:true}},data:{action,reason:REASON,...extra}});
function fixture(){
 const docs=new Map([["platform_admins/owner",{role:"platform_admin",status:"active"}]]);let seq=0,clock=1000000;
 const ref=path=>({path,id:path.split("/").at(-1),get:async()=>snap(path)});
 const snap=path=>({id:path.split("/").at(-1),exists:docs.has(path),data:()=>docs.get(path)});
 const children=path=>[...docs.keys()].filter(key=>key.startsWith(path+"/")&&!key.slice(path.length+1).includes("/")).map(snap);
 const db={doc:ref,collection:path=>({doc:()=>ref(path+"/auto_"+(++seq)),add:async value=>docs.set(path+"/auto_"+(++seq),value),orderBy:()=>({limit:n=>({get:async()=>({docs:children(path).slice(0,n),size:Math.min(n,children(path).length)})})})}),
 runTransaction:async cb=>cb({get:async r=>snap(r.path),create:(r,v)=>{assert.equal(docs.has(r.path),false);docs.set(r.path,v);},update:(r,v)=>docs.set(r.path,{...docs.get(r.path),...v}),set:(r,v)=>docs.set(r.path,v)})};
 const reads=[];
 const diagnostics={service:async req=>{reads.push(req);if(req.data.action==="global_impact")return {windowHours:24,eventsSampled:7,truncated:true,clusters:[{key:PATTERN,module:"studio",action:"api_failed",errorCode:"unavailable",severity:"failure",observedAccounts:3,observedEvents:5,firstAt:100,lastAt:200}]};return {eventsSampled:7};}};
 const auth={listUsers:async()=>({users:[]})};
 const fetcher=async url=>({ok:true,json:async()=>url.includes("google")?[]:{status:{indicator:"none"}}});
 const api=createPlatformOperationsService({db,auth,diagnostics,FieldValue:{serverTimestamp:()=>clock},fetcher,now:()=>clock});
 return {api,docs,reads,advance:ms=>clock+=ms};
}
test("operations reads use the canonical reason-audited queries and reject non-platform accounts",async()=>{
 const {api,reads}=fixture();
 await assert.rejects(api(request("overview",{},"teacher")),/System Administrator/);
 await assert.rejects(api(request("overview",{reason:"short"})),/Investigation reason/);
 assert.equal(reads.length,0);
 const result=await api(request("overview"));
 assert.equal(result.incidents.length,0);
 assert.deepEqual(reads.map(r=>r.data.action),["global_impact","global_trends"]);
 assert.ok(reads.every(r=>r.data.reason===REASON&&r.auth.uid==="owner"));
});
test("pattern incidents use server evidence, deduplicate, revision-check and retain history",async()=>{
 const {api,docs}=fixture();
 const fields={title:"Studio cloud failure",description:"Investigate repeated failures.",severity:"high",fingerprint:PATTERN,observedAccounts:999};
 const created=(await api(request("create_incident",fields))).incident;
 assert.equal(created.diagnosticEvidence.observedAccounts,3);
 assert.equal(created.diagnosticEvidence.truncated,true);
 await assert.rejects(api(request("create_incident",fields)),/already exists/);
 await assert.rejects(api(request("create_incident",{...fields,fingerprint:"b".repeat(20)})),/no longer in/);
 const change={incidentId:created.id,transition:"resolve",note:"Confirmed issue no longer observed.",revision:1};
 await assert.rejects(api(request("change_incident",change,"teacher")),/System Administrator/);
 assert.equal((await api(request("change_incident",change))).incident.status,"resolved");
 await assert.rejects(api(request("change_incident",{...change,transition:"reopen"})),/changed/);
 assert.equal((await api(request("change_incident",{...change,transition:"reopen",revision:2}))).incident.status,"open");
 assert.equal((await api(request("incident_history",{incidentId:created.id}))).history.length,3);
 assert.equal([...docs.keys()].filter(x=>x.startsWith("platform_operations_incidents/")&&!x.includes("/history/")).length,1);
});
test("service probes are rate limited, malformed public status is not healthy, and no provider response payload is returned",async()=>{
 const {api,advance}=fixture();
 const result=await api(request("run_probes"));
 assert.equal(result.services.length,7);
 assert.equal(result.services.find(x=>x.id==="cloud_billing").state,"not_monitored");
 await assert.rejects(api(request("run_probes")),/one minute/);
 advance(60000);assert.equal((await api(request("run_probes"))).services.length,7);
 const bad=await vendorProbe("google_cloud_status",async()=>({ok:true,json:async()=>({secret:"private"})}),()=>1);
 assert.equal(bad.state,"unavailable");assert.doesNotMatch(JSON.stringify(bad),/private/);
});
