/** Build evidence for restricted signed installers. Not an OS signature verifier,
 * not an official release index and not a publication or access grant.
 * Only run after platform-native signature and identity checks succeed.
 */
import {createHash} from "node:crypto";
import {createReadStream} from "node:fs";
import {lstat,writeFile} from "node:fs/promises";
import {basename,dirname,join,resolve} from "node:path";
import {pathToFileURL} from "node:url";
const identities=Object.freeze({windows:{appId:"io.adminerva.desktop.schoolpilot",arch:"x64",suffix:"win-x64.exe"},android:{appId:"io.adminerva.mobile.schoolpilot",arch:"universal",suffix:"android.apk"}});
const versionPattern=/^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/;
export async function candidateReceipt({platform,version,file,publisherSha256,sourceCommit,runId,runAttempt,updates}){
 if(!Object.hasOwn(identities,platform)||typeof version!=="string"||!versionPattern.test(version)||
    typeof publisherSha256!=="string"||!/^[a-f0-9]{64}$/.test(publisherSha256)||
    typeof sourceCommit!=="string"||!/^[a-f0-9]{40}$/.test(sourceCommit)||
    typeof runId!=="string"||!/^[1-9]\d{0,19}$/.test(runId)||
    typeof runAttempt!=="string"||!/^[1-9]\d{0,5}$/.test(runAttempt)||
    typeof updates!=="boolean"||typeof file!=="string")throw Error("Invalid restricted candidate evidence");
 const identity=identities[platform],name="Adminerva-School-Pilot-"+version+"-"+identity.suffix;
 if(basename(file)!==name)throw Error("Unexpected restricted candidate filename");
 const info=await lstat(file);
 if(!info.isFile()||info.isSymbolicLink()||info.size<=0||!Number.isSafeInteger(info.size))throw Error("Invalid candidate installer");
 const hash=createHash("sha256");let bytes=0;
 for await(const chunk of createReadStream(file)){hash.update(chunk);bytes+=chunk.length;}
 if(bytes!==info.size)throw Error("Candidate changed while hashing");
 return {schema:1,channel:"restricted-pilot",publication:"not-approved",platform,appId:identity.appId,architecture:identity.arch,
  version,sourceCommit,runId,runAttempt,updates,publisherSha256,asset:{name,bytes,sha256:hash.digest("hex")}};
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
 try{
  const [platform,version,file,publisherSha256,updates,...extra]=process.argv.slice(2);
  if(extra.length||!["true","false"].includes(updates))throw Error("Expected platform version installer publisher-sha256 updates");
  const row=await candidateReceipt({platform,version,file,publisherSha256,updates:updates==="true",
   sourceCommit:process.env.GITHUB_SHA,runId:process.env.GITHUB_RUN_ID,runAttempt:process.env.GITHUB_RUN_ATTEMPT});
  await writeFile(join(dirname(file),"CANDIDATE-RECEIPT.json"),JSON.stringify(row,null,2)+"\n",{flag:"wx"});
 }catch(error){console.error(error.message);process.exitCode=1;}
}
