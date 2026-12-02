// Synthetic compatibility probe only. No production accounts or student source.
import {chromium} from "playwright";
import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
import {FIXTURES} from "../js/core/platform-runtime-lab-fixtures.mjs";
const browser=await chromium.launch({headless:true,channel:"chromium"});
try{
 const page=await browser.newPage();
 const safeUrl=value=>{try{const u=new URL(value);return u.origin+u.pathname;}catch{return "unknown";}};
 page.on("console",m=>{if(["error","warning"].includes(m.type())||m.text().startsWith("runtime-stage"))console.log("browser",m.type(),m.text().slice(0,500));});
 page.on("pageerror",e=>console.log("pageerror",String(e.message).slice(0,500)));
 page.on("requestfailed",r=>console.log("request failed",safeUrl(r.url()),r.failure()?.errorText));
 page.on("response",r=>{if(r.status()>=400)console.log("HTTP",r.status(),safeUrl(r.url()));});
 await page.route("https://adminerva-org.github.io/Adminerva/__runtime_smoke__/**",async route=>{
  if(route.request().url().endsWith("/client.mjs"))return route.fulfill({contentType:"text/javascript",body:readFileSync(new URL("../js/student/cheerpj-studio-client.mjs",import.meta.url),"utf8")});
  return route.fulfill({contentType:"text/html",body:"<!doctype html><title>Isolated synthetic runner smoke</title>"});
 });
 await page.goto("https://adminerva-org.github.io/Adminerva/__runtime_smoke__/");
 for(const id of ["hello","scanner","multifile","compile_error","prepared_hello"]){
  const result=await page.evaluate(async ({id,files})=>{
   const {CheerpjStudioClient}=await import("./client.mjs");
   return new Promise(resolve=>{
    let output="",sent=false,client;const stages=[],started=performance.now();
    const timer=setTimeout(()=>{client?.dispose();resolve({error:"Synthetic run exceeded 120 seconds",output,stages,state:client?.state});},120000);
    const finish=result=>{clearTimeout(timer);resolve({...result,output,stages});};
    client=new CheerpjStudioClient({onEvent:event=>{
     if(event.type==="status"){const stage={state:event.state,message:event.message,ms:Math.round(performance.now()-started)};stages.push(stage);console.log("runtime-stage",JSON.stringify(stage));}
     if(event.type==="prepared"){stages.push({state:"prepared",ms:Math.round(performance.now()-started)});client.start({files,entry:"Main.java"});}
     if(event.type==="output")output=(output+event.text).slice(0,131072);
     if(event.type==="status"&&event.state==="running"&&id==="scanner"&&!sent)sent=client.sendLine("21");
     if(event.type==="finished")finish({code:event.code,compileFailed:event.compileFailed,sent});
     if(event.type==="error")finish({error:event.message});
    }});
    if(id==="prepared_hello")client.prepare();else client.start({files,entry:"Main.java"});
   });
  },{id,files:FIXTURES[id==="prepared_hello"?"hello":id].files});
  console.log(id,JSON.stringify(result));assert.equal(result.error,undefined);if(id==="compile_error"){assert.equal(result.compileFailed,true);assert.notEqual(result.code,0);}else{assert.equal(result.code,0);assert.equal(result.compileFailed,false);assert.equal(result.output.trim(),"42");if(id==="scanner")assert.equal(result.sent,true);if(id==="prepared_hello")assert.ok(result.stages.some(s=>s.state==="prepared"));}
 }
}finally{await browser.close();}
