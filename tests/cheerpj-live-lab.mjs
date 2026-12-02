// Synthetic compatibility probe only. No production accounts or student source.
import {chromium} from "playwright";
import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
import {FIXTURES} from "../js/core/platform-runtime-lab-fixtures.mjs";
const browser=await chromium.launch({headless:true});
try{
 const page=await browser.newPage();
 await page.route("http://localhost:8080/**",async route=>{
  if(route.request().url().endsWith("/client.mjs"))return route.fulfill({contentType:"text/javascript",body:readFileSync(new URL("../js/student/cheerpj-studio-client.mjs",import.meta.url),"utf8")});
  return route.fulfill({contentType:"text/html",body:"<!doctype html><title>Isolated synthetic runner smoke</title>"});
 });
 await page.goto("http://localhost:8080/");
 for(const id of ["hello","scanner"]){
  const result=await page.evaluate(async ({id,files})=>{
   const {CheerpjStudioClient}=await import("/client.mjs");
   return new Promise(resolve=>{
    let output="",sent=false,client;
    const timer=setTimeout(()=>{client?.dispose();resolve({error:"Synthetic run exceeded 120 seconds",output});},120000);
    const finish=result=>{clearTimeout(timer);resolve({...result,output});};
    client=new CheerpjStudioClient({onEvent:event=>{
     if(event.type==="output")output+=event.text;
     if(event.type==="status"&&event.state==="running"&&id==="scanner"&&!sent)sent=client.sendLine("21");
     if(event.type==="finished")finish({code:event.code,compileFailed:event.compileFailed,sent});
     if(event.type==="error")finish({error:event.message});
    }});
    client.start({files,entry:"Main.java"});
   });
  },{id,files:FIXTURES[id].files});
  console.log(id,JSON.stringify(result));assert.equal(result.error,undefined);assert.equal(result.code,0);assert.equal(result.compileFailed,false);assert.equal(result.output.trim(),"42");if(id==="scanner")assert.equal(result.sent,true);
 }
}finally{await browser.close();}
