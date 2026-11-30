/** Called after npm install and cap add in the isolated pilot directory. */
import {readFileSync,writeFileSync,copyFileSync} from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
const here=path.dirname(fileURLToPath(import.meta.url));
const root=path.resolve(process.argv[2]||"."),kind=process.argv[3];
const cfg=JSON.parse(readFileSync(path.join(root,"capacitor.config.json"),"utf8"));
if(cfg.appId!=="io.adminerva.mobilepilot"||cfg.server?.url)throw Error("Not an isolated local pilot project");
function replaceOne(source,pattern,replacement){
 if((source.match(new RegExp(pattern.source,pattern.flags.includes("g")?pattern.flags:pattern.flags+"g"))||[]).length!==1)throw Error("Unexpected native template");
 return source.replace(pattern,replacement);
}
// Capacitor's ESM core bundle is staged locally; no CDN/native bridge fallback.
copyFileSync(path.join(root,"node_modules/@capacitor/core/dist/index.js"),path.join(root,"www/capacitor-core.js"));
if(kind==="android"){
 const dir=path.join(root,"android/app/src/main/java/io/adminerva/mobilepilot");
 const activity=path.join(dir,"MainActivity.java");
 const source=readFileSync(activity,"utf8");
 if(!source.includes("extends BridgeActivity"))throw Error("Unexpected Android activity");
 writeFileSync(activity,"package io.adminerva.mobilepilot;\nimport android.os.Bundle;\nimport com.getcapacitor.BridgeActivity;\npublic class MainActivity extends BridgeActivity {\n @Override public void onCreate(Bundle state) { registerPlugin(PilotHostPlugin.class); super.onCreate(state); }\n}\n");
 copyFileSync(path.join(here,"PilotHostPlugin.java"),path.join(dir,"PilotHostPlugin.java"));
 copyFileSync(path.join(here,"MobileGrantBridge.java"),path.join(dir,"MobileGrantBridge.java"));
 const gradle=path.join(root,"android/app/build.gradle");
 writeFileSync(gradle,replaceOne(readFileSync(gradle,"utf8"),/^dependencies\s*\{/m,'dependencies {\n    implementation "androidx.webkit:webkit:1.14.0"'));
}else if(kind==="ios"){
 const dir=path.join(root,"ios/App/App");
 const delegate=path.join(dir,"AppDelegate.swift"),storyboard=path.join(dir,"Base.lproj/Main.storyboard");
 const source=readFileSync(delegate,"utf8");
 if(!source.includes("import Capacitor")||source.includes("class PilotHostPlugin"))throw Error("Unexpected iOS delegate");
 writeFileSync(delegate,source+readFileSync(path.join(here,"PilotHostPlugin.swift"),"utf8")+readFileSync(path.join(here,"MobileGrantBridge.swift"),"utf8"));
 const xml=readFileSync(storyboard,"utf8");
 writeFileSync(storyboard,replaceOne(xml,/customClass="CAPBridgeViewController" customModule="Capacitor"/,'customClass="PilotViewController" customModule="App" customModuleProvider="target"'));
}else throw Error("Unsupported platform");
