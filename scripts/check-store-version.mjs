/** Store upload preflight. Compare the staged native version with the operator's
 * independently checked highest version already used in that store.
 * This is not a store API lookup or permission to publish.
 */
import {readFileSync} from "node:fs";
import {pathToFileURL} from "node:url";
import {resolve} from "node:path";

export function checkStoreVersion(platform, previous, stagedSource) {
  if(typeof previous !== "string" || typeof stagedSource !== "string") throw Error("Store version inputs required");
  if(platform === "play") {
    if(!/^(0|[1-9]\d{0,9})$/.test(previous) || Number(previous)>2100000000) throw Error("Invalid previous Play versionCode");
    const matches=[...stagedSource.matchAll(/^\s*versionCode\s+(\d+)\s*$/gm)];
    if(matches.length!==1) throw Error("Expected exactly one staged Android versionCode");
    const candidate=Number(matches[0][1]);
    if(!Number.isSafeInteger(candidate)||candidate<=0||candidate>2100000000) throw Error("Invalid staged Android versionCode");
    if(candidate<=Number(previous)) throw Error("Play versionCode must exceed the highest previously used code");
    return String(candidate);
  }
  if(platform === "windows") {
    const parts=(value,count)=>{
      if(typeof value!=="string"||!new RegExp("^(0|[1-9]\\d{0,4})(\\.(0|[1-9]\\d{0,4})){"+(count-1)+"}$").test(value)) throw Error("Invalid Windows Store version");
      const nums=value.split(".").map(Number);
      if(nums.some(n=>n>65535)) throw Error("Windows Store version component exceeds 65535");
      return nums;
    };
    const floor=parts(previous,4);
    const staged=JSON.parse(stagedSource).version;
    const next=[...parts(staged,3),0];
    const first=next.findIndex((n,i)=>n!==floor[i]);
    if(first===-1||next[first]<floor[first]) throw Error("Windows Store version must exceed previous version");
    return next.join(".");
  }
  throw Error("Unknown Store platform");
}
if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  const [, , platform, previous, file]=process.argv;
  if(!file||process.argv.length!==5) throw Error("Usage: check-store-version.mjs play|windows previous-version staged-file");
  console.log("Store upload version verified against operator-supplied floor: "+checkStoreVersion(platform,previous,readFileSync(file,"utf8")));
}
