/** Official release listing, separate from previews and PWA installation.
 * This is distribution metadata, not proof of a binary signature.
 * Publication requires independently verified signed artifacts.
 */
export const RELEASE_INDEX_URL="https://adminerva-org.github.io/Adminerva/native-release-index.json";
const REPO="https://github.com/Adminerva-Org/Adminerva/releases/download/";
const MAX_INDEX_BYTES=16384;
const isRecord=value=>value!==null&&typeof value==="object"&&!Array.isArray(value);
const VERSION=/^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/;
const targets=Object.freeze({windows:["x64"],macos:["x64","arm64"],android:["universal"]});
const suffix={windows:"exe",macos:"dmg",android:"apk"};
export function parseNativeReleaseIndex(data){
 if(!isRecord(data)||data.schema!==1||data.channel!=="official-release"||!isRecord(data.platforms))throw Error("Invalid release index");
 const result={};
 for(const [platform,row] of Object.entries(data.platforms)){
  if(!Object.hasOwn(targets,platform)||!isRecord(row)||typeof row.version!=="string"||!VERSION.test(row.version)||
    row.status!=="published"||row.signatureVerified!==true||!Array.isArray(row.assets)||
    row.assets.length!==targets[platform].length)throw Error("Invalid release entry");
  const seen=new Set();
  const assets=row.assets.map(asset=>{
   if(!isRecord(asset)||!targets[platform].includes(asset.arch)||seen.has(asset.arch)||
    typeof asset.sha256!=="string"||!/^[a-f0-9]{64}$/.test(asset.sha256))throw Error("Invalid release asset");
   seen.add(asset.arch);
   const name="Adminerva-"+row.version+"-"+platform+"-"+asset.arch+"."+suffix[platform];
   const expected=REPO+"native-v"+row.version+"/"+name;
   if(asset.url!==expected)throw Error("Unapproved release asset URL");
   return {arch:asset.arch,url:expected,sha256:asset.sha256};
  });
  result[platform]={version:row.version,assets};
 }
 return result;
}
// Limit actual decoded response bytes, including chunked or compressed responses.
 // Never buffer an unbounded response with response.text().
async function readBoundedIndex(response){
 const reader=response.body?.getReader?.();
 if(!reader)throw Error("Release listing stream unavailable");
 const decoder=new TextDecoder("utf-8",{fatal:true});
 let bytes=0,raw="",complete=false;
 try{
  const declared=Number(response.headers?.get?.("content-length"));
  if(declared>MAX_INDEX_BYTES)throw Error("Release listing too large");
  for(;;){
   const {done,value}=await reader.read();
   if(done)break;
   if(!(value instanceof Uint8Array))throw Error("Invalid release listing stream");
   bytes+=value.byteLength;
   if(bytes>MAX_INDEX_BYTES)throw Error("Release listing too large");
   raw+=decoder.decode(value,{stream:true});
  }
  raw+=decoder.decode();
  complete=true;
  return raw;
 }finally{
  if(!complete)void reader.cancel().catch(()=>{});
  reader.releaseLock();
 }
}
export async function fetchNativeReleaseIndex({fetchImpl=globalThis.fetch,signal=AbortSignal.timeout(8000)}={}){
 const response=await fetchImpl(RELEASE_INDEX_URL,{method:"GET",credentials:"omit",cache:"no-store",redirect:"error",signal});
 if(!response.ok){
  if(response.body)void response.body.cancel().catch(()=>{});
  throw Error("Official release listing unavailable");
 }
 return parseNativeReleaseIndex(JSON.parse(await readBoundedIndex(response)));
}
