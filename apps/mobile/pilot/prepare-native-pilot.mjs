/** Stages a disposable native host without modifying the public preview.
 * Usage: node prepare-native-pilot.mjs /absolute/new/build-directory [channel]
 * A school build channel is a distribution identity, not a verified institution.
 * Only the explicit shell asset list below is bundled. Do not stage school
 * policies, institutional templates, source documents, school/person records,
 * private pages, Firebase modules or pairing credentials. School policies
 * are resolved by the canonical admitted workspace, never by the APK channel.
 */
import {readFileSync,writeFileSync,mkdirSync,copyFileSync,existsSync} from "node:fs";
import path from "node:path";
import {createHash} from "node:crypto";
import {fileURLToPath} from "node:url";
const here=path.dirname(fileURLToPath(import.meta.url)),repo=path.resolve(here,"../../..");
const requested=process.argv[2];
const channel=process.argv[3]||"engineering";
if(!["engineering","school-android","school-ios","production-android"].includes(channel))throw Error("Unknown native build channel");
const school=channel!=="engineering",production=channel==="production-android";
if(!requested||!path.isAbsolute(requested)||existsSync(requested))throw Error("Specify an unused absolute pilot build directory");
const root=path.resolve(requested);
if(root===repo||root.startsWith(repo+path.sep))throw Error("Build the disposable pilot outside the repository");
// A school package must contain the exact reviewed animation, not a placeholder.
const startupPath=path.join(repo,"assets/adminerva-startup.mp4");
if(school){
 const bytes=readFileSync(startupPath);
 if(bytes.length!==3033956||createHash("sha256").update(bytes).digest("hex")!=="acc06106a8545cc2e1bd102ddb5c2f1abc24e14b44669727491e588339477d46")throw Error("Invalid reviewed startup animation");
}
const base=JSON.parse(readFileSync(path.join(here,"../package.json"),"utf8"));
mkdirSync(path.join(root,"www"),{recursive:true});
const pkg={name:production?"adminerva-mobile-production":school?"adminerva-mobile-school-pilot":"adminerva-mobile-engineering-pilot",version:channel==="school-android"?"0.2.3":production?"0.2.2":"0.2.0",private:true,type:"module",dependencies:{...base.dependencies,"@capacitor/app":"8.1.0"},devDependencies:base.devDependencies,engines:base.engines};
writeFileSync(path.join(root,"package.json"),JSON.stringify(pkg,null,2)+"\n");
writeFileSync(path.join(root,"adminerva-pilot-build.json"),JSON.stringify({channel},null,2)+"\n");
writeFileSync(path.join(root,"capacitor.config.json"),JSON.stringify({appId:production?"io.adminerva.mobile":school?"io.adminerva.mobile.schoolpilot":"io.adminerva.mobilepilot",appName:production||channel==="school-android"?"Adminerva":school?"Adminerva School Pilot":"Adminerva Mobile Engineering Pilot",webDir:"www"},null,2)+"\n");
if(school){
 const shell=readFileSync(path.join(here,"school-index.html"),"utf8");
 writeFileSync(path.join(root,"www/index.html"),production||channel==="school-android"?shell.replace("<title>Adminerva School Pilot</title>","<title>Adminerva</title>"):shell);
 copyFileSync(path.join(here,"school-entry.mjs"),path.join(root,"www/school-entry.mjs"));
 copyFileSync(path.join(here,"school-shell.css"),path.join(root,"www/school-shell.css"));
 // The single reviewed public branding asset is bundled locally; no remote video dependency.
 mkdirSync(path.join(root,"www/js/core"),{recursive:true});
 mkdirSync(path.join(root,"www/assets"),{recursive:true});
 copyFileSync(path.join(repo,"js/core/startup-brand.mjs"),path.join(root,"www/js/core/startup-brand.mjs"));
 copyFileSync(startupPath,path.join(root,"www/assets/adminerva-startup.mp4"));
 for(const file of ["mobile-pairing.mjs","mobile-signin-controller.mjs","mobile-signin-view.mjs"])copyFileSync(path.join(here,"..",file),path.join(root,"www",file));
}else for(const file of ["index.html","pilot-entry.mjs","mobile-host.mjs"])copyFileSync(path.join(here,file),path.join(root,"www",file));
copyFileSync(path.join(repo,"assets/adminerva-brand-badge-192.png"),path.join(root,"www/adminerva-emblem.png"));
