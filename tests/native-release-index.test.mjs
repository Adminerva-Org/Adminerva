import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {parseNativeReleaseIndex,fetchNativeReleaseIndex,RELEASE_INDEX_URL} from "../js/core/native-release-index.mjs";
const empty=JSON.parse(readFileSync(new URL("../native-release-index.json",import.meta.url),"utf8"));
const asset={arch:"x64",url:"https://github.com/Adminerva-Org/Adminerva/releases/download/native-v1.0.0/Adminerva-1.0.0-windows-x64.exe",sha256:"a".repeat(64)};
const row={version:"1.0.0",status:"published",signatureVerified:true,assets:[asset]};
const listing=row=>({schema:1,channel:"official-release",platforms:{windows:row}});
test("empty canonical release listing never exposes preview or fictional downloads",()=>{
 assert.deepEqual(parseNativeReleaseIndex(empty),{});
 assert.throws(()=>parseNativeReleaseIndex({...empty,channel:"public-preview"}));
});
test("official release listing requires permanent exact versioned repository URLs and verified metadata",()=>{
 assert.deepEqual(parseNativeReleaseIndex(listing(row)),{windows:{version:"1.0.0",assets:[asset]}});
 for(const bad of [
 {...row,version:["1.0.0"]},{...row,signatureVerified:false},{...row,status:"pilot"},{...row,version:"0.2.0"},
 {...row,assets:[{...asset,url:"https://evil.example/installer.exe"}]},
 {...row,assets:[{...asset,url:asset.url+"?redirect=1"}]},
 {...row,assets:[{...asset,url:"https://github.com/Adminerva-Org/Adminerva/actions/artifacts/123"}]},
 {...row,assets:[{...asset,sha256:"bad"}]},
 {...row,assets:[]}
 ])assert.throws(()=>parseNativeReleaseIndex(listing(bad)));
 assert.throws(()=>parseNativeReleaseIndex({...empty,platforms:{ios:row}}));
});
test("fetches first party metadata without credentials or redirects",async()=>{
 const fetchImpl=async(url,options)=>{
  assert.equal(url,RELEASE_INDEX_URL);
  assert.equal(options.redirect,"error");
  assert.equal(options.credentials,"omit");
  return new Response(JSON.stringify(empty));
 };
 assert.deepEqual(await fetchNativeReleaseIndex({fetchImpl}),{});
 await assert.rejects(fetchNativeReleaseIndex({fetchImpl:async()=>({ok:false})}));
});

test("release index accepts a bounded chunked response including split UTF-8",async()=>{
 const bytes=new TextEncoder().encode(JSON.stringify({...empty,description:"校"}));
 const stream=new ReadableStream({start(controller){
  for(const byte of bytes)controller.enqueue(Uint8Array.of(byte));
  controller.close();
 }});
 assert.deepEqual(await fetchNativeReleaseIndex({fetchImpl:async()=>new Response(stream)}),{});
});
test("release index rejects oversized streamed bytes and cancels the body",async()=>{
 let canceled=false;
 const stream=new ReadableStream({
  start(controller){controller.enqueue(new Uint8Array(16385));},
  cancel(){canceled=true;}
 });
 await assert.rejects(fetchNativeReleaseIndex({fetchImpl:async()=>new Response(stream)}),/too large/);
 assert.equal(canceled,true);
 const unicode=JSON.stringify({...empty,description:"校".repeat(6000)});
 assert.ok(unicode.length<16384);
 await assert.rejects(fetchNativeReleaseIndex({fetchImpl:async()=>new Response(unicode)}),/too large/);
});
test("release index rejects oversized declared length and malformed UTF-8",async()=>{
 await assert.rejects(fetchNativeReleaseIndex({fetchImpl:async()=>new Response(JSON.stringify(empty),{headers:{"content-length":"16385"}})}),/too large/);
 const prefix=new TextEncoder().encode(JSON.stringify(empty).slice(0,-1)+',"description":"');
 const suffix=new TextEncoder().encode('"}');
 const bytes=new Uint8Array(prefix.length+1+suffix.length);
 bytes.set(prefix);bytes[prefix.length]=255;bytes.set(suffix,prefix.length+1);
 await assert.rejects(fetchNativeReleaseIndex({fetchImpl:async()=>new Response(bytes)}));
 await assert.rejects(fetchNativeReleaseIndex({fetchImpl:async()=>new Response(null)}),/stream unavailable/);
});
