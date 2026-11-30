/** Official release listing, separate from previews and PWA installation.
 * This is distribution metadata, not proof of a binary signature.
 * Publication requires independently verified signed artifacts.
 */
export const RELEASE_INDEX_URL="https://adminerva-org.github.io/Adminerva/native-release-index.json";
const REPO="https://github.com/Adminerva-Org/Adminerva/releases/download/";
const VERSION=/^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/;
const targets=Object.freeze({windows:["x64"],macos:["x64","arm64"],android:["universal"]});
const suffix={windows:"exe",macos:"dmg",android:"apk"};
export function parseNativeReleaseIndex(data){
 if(!data||data.schema!==1||data.channel!=="official-release"||!data.platforms||
  typeof data.platforms!=="object"||Array.isArray(data.platforms))throw Error("Invalid release index");
 const result={};
 for(const [platform,row] of Object.entries(data.platforms)){
  if(!Object.hasOwn(targets,platform)||!row||!VERSION.test(row.version||"")||
    row.status!=="published"||row.signatureVerified!==true||!Array.isArray(row.assets)||
    row.assets.length!==targets[platform].length)throw Error("Invalid release entry");
  const seen=new Set();
  const assets=row.assets.map(asset=>{
   if(!asset||!targets[platform].includes(asset.arch)||seen.has(asset.arch)||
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
export async function fetchNativeReleaseIndex({fetchImpl=globalThis.fetch,signal=AbortSignal.timeout(8000)}={}){
 const response=await fetchImpl(RELEASE_INDEX_URL,{method:"GET",credentials:"omit",cache:"no-store",redirect:"error",signal});
 if(!response.ok)throw Error("Official release listing unavailable");
 const declared=Number(response.headers?.get?.("content-length"));
 if(declared>16384)throw Error("Release listing too large");
 const raw=await response.text();
 if(raw.length>16384)throw Error("Release listing too large");
 return parseNativeReleaseIndex(JSON.parse(raw));
}
