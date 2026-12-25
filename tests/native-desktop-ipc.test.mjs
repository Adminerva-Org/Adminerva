import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createRequire} from "node:module";
import {fileURLToPath} from "node:url";
import vm from "node:vm";
const path=fileURLToPath(new URL("../apps/desktop/main.cjs",import.meta.url));
const source=readFileSync(path,"utf8");
const require=createRequire(path);
const BOOT="https://adminerva-org.github.io/Adminerva/desktop-session.html";
const LOGIN="https://adminerva-org.github.io/Adminerva/login.html?switch=1";
async function bootDesktop({successfulUid=null,packaged=false,channel=null,browserFails=false,redeemGate=null,storeManaged=false,beginReply=null}={}){
 const ipc=new Map(),events=new Map(),dialogs=[],browserUrls=[],windows=[],handoffActions=[];
 let openCount=0,menu=null;
 const admissionTimers=new Set();
 class FakeWebContents {
  constructor(){
   this.handlers=new Map();
   this.mainFrame={};
   this.url="https://adminerva-org.github.io/Adminerva/guest-home.html";
   this.session={
    setPermissionRequestHandler:handler=>{this.requestPermission=handler;},
    setPermissionCheckHandler:handler=>{this.checkPermission=handler;},
    setDisplayMediaRequestHandler:handler=>{this.requestDisplayMedia=handler;}
   };
  }
  getURL(){return this.url;}
  setWindowOpenHandler(handler){this.windowOpen=handler;}
  on(name,handler){events.set(name,handler);this.handlers.set(name,handler);}
  once(name,handler){events.set(name,handler);this.handlers.set(name,handler);}
 }
 class FakeWindow{
  constructor(options){this.options=options;this.webContents=new FakeWebContents();this._closed=false;this._hidden=false;this.handlers=new Map();windows.push(this);}
  on(name,handler){this.handlers.set(name,handler);events.set("window:"+name,handler);}
  async loadURL(url){this.webContents.url=url;}
  setOverlayIcon(icon,description){this.overlay=icon;this.overlayDescription=description;}
  show(){this._hidden=false;}
  hide(){this._hidden=true;}
  close(){this._closed=true;this.handlers.get("closed")?.();}
  isDestroyed(){return this._closed;}
  static getAllWindows(){return windows.filter(win=>!win.isDestroyed());}
  static getFocusedWindow(){return windows.filter(win=>!win.isDestroyed()).at(-1);}
 }
 const mock={
  app:{isPackaged:packaged,getPath:()=>"/test-app-data",getVersion:()=>"0.2.0",setPath(){},requestSingleInstanceLock(){return true;},enableSandbox(){},whenReady(){return Promise.resolve()},on(){}},
  BrowserWindow:FakeWindow,
  nativeImage:{createFromBitmap:()=>({synthetic:true})},
  shell:{async openExternal(url){browserUrls.push(url);if(browserFails)throw Error("Browser unavailable");}},
  Menu:{buildFromTemplate:items=>items,setApplicationMenu:items=>{menu=items;}},
  dialog:{async showMessageBox(_window,options){dialogs.push(options);return {response:0};}},
  ipcMain:{handle:(name,callback)=>ipc.set(name,callback)}
 };
 const localRequire=id=>id==="node:timers"?{setTimeout:(callback,ms)=>{const timer={callback,ms,unref(){}};admissionTimers.add(timer);return timer;},clearTimeout:timer=>admissionTimers.delete(timer)}:id==="node:fs"?{mkdirSync(){}}:id==="electron"?mock:id==="./package.json"?{adminervaBuildChannel:channel,adminervaStoreManagedUpdates:storeManaged}:id==="./update-check.cjs"?{checkUpdateStatus:async()=>({state:"no-newer-version-listed"}),DOWNLOAD_CENTER_URL:"https://adminerva-org.github.io/Adminerva/downloads.html"}:
  id==="./native-handoff-client.cjs"?{sendHandoff:async(action)=>{
   openCount++;handoffActions.push(action);
   if(!successfulUid)throw Error("not enabled");
   if(action==="begin")return beginReply??{state:"waiting",expiresAtMs:Date.now()+300000};
   if(action==="redeem"){if(redeemGate)await redeemGate;return {state:"authorized",uid:successfulUid,customToken:"valid-fake-token-for-"+successfulUid+"-only"};}
   return {state:"canceled"};
  }}:require(id);
 const ctx=vm.createContext({
  require:localRequire,__dirname:fileURLToPath(new URL("../apps/desktop/",import.meta.url)),
  process:{env:{ADMINERVA_ENABLE_DESKTOP_SIGNIN_UI:"true"},platform:"win32"},
  setTimeout:successfulUid?(callback=>queueMicrotask(callback)):setTimeout,URL,console
 });
 vm.runInContext(source,ctx,{filename:path,timeout:5000});
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(windows.length,1);
 const win=windows[0],sender=win.webContents;
 const top={sender,senderFrame:sender.mainFrame};
 const frame={sender,senderFrame:{}};
 return {
  ipc,events,dialogs,browserUrls,windows,win,top,frame,ctx,handoffActions,admissionTimers,
  get menu(){return menu;},
  get openCount(){return openCount;},
  setToken(value){vm.runInContext("pendingToken="+JSON.stringify(value)+";pendingUid=\"fixture-uid\";tokenConsumedForBootstrap=false",ctx);},
  read(expr){return vm.runInContext(expr,ctx)}
 };
}
test("native Electron sign-in IPC only returns one token to its trusted bootstrap frame",async()=>{
 const h=await bootDesktop();
 const consume=h.ipc.get("adminerva:consume-signin-token");
 const confirm=h.ipc.get("adminerva:confirm-signin");
 assert.equal(typeof consume,"function");
 assert.equal(confirm(h.top,"fixture-uid"),false);
 assert.equal(consume(h.top),null);
 h.setToken("test-only-custom-token");
 assert.equal(consume(h.top),null,"cannot consume credentials on a guest page");
 h.win.webContents.url=BOOT;
 assert.equal(consume(h.frame),null,"subframes cannot receive native tokens");
 assert.equal(confirm(h.frame,"fixture-uid"),false);
 assert.equal(consume(h.top),"test-only-custom-token");
 assert.equal(consume(h.top),null,"token cannot be redeemed twice");
 assert.equal(confirm(h.top,"other-uid"),false);
 assert.equal(confirm(h.top,"fixture-uid"),true);
 assert.equal(confirm(h.top,"fixture-uid"),false,"cannot replay approval");
 assert.equal(h.read("allowPrivate"),true);
 assert.equal(h.read("pendingToken"),null);
 assert.equal(h.read("tokenConsumedForBootstrap"),false);
});
test("canceled or reloaded pairing cannot grant private navigation",async()=>{
 const h=await bootDesktop(),consume=h.ipc.get("adminerva:consume-signin-token");
 const confirm=h.ipc.get("adminerva:confirm-signin");
 h.setToken("test-only-custom-token");
 h.win.webContents.url=BOOT;
 assert.equal(consume(h.top),"test-only-custom-token");
 h.menu[0].submenu[1].click();
 assert.equal(confirm(h.top,"fixture-uid"),false);
 assert.equal(h.read("allowPrivate"),false);
 const guest=h.windows.at(-1);
 assert.notEqual(guest,h.win);
 assert.equal(h.win._hidden,true);
 const frame={sender:guest.webContents,senderFrame:guest.webContents.mainFrame};
 guest.webContents.url=BOOT;
 h.setToken("another-test-token");
 assert.equal(consume(frame),"another-test-token");
 h.events.get("did-start-navigation")({url:BOOT,isMainFrame:true,isSameDocument:false});
 assert.equal(confirm(frame,"fixture-uid"),false);
});
test("authenticated Studio workspace blocks native account switching until safe sign-out",async()=>{
 const h=await bootDesktop();
 vm.runInContext("allowPrivate=true",h.ctx);
 h.menu[0].submenu[0].click();
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(h.openCount,0,"no new pairing should be created");
 assert.equal(h.dialogs.length,1);
 assert.match(h.dialogs[0].detail,/Finish saving your Studio work/);
 const details={url:LOGIN,preventDefault(){this.blocked=true;}};
 h.events.get("will-navigate")(details);
 assert.equal(h.read("allowPrivate"),false,"navigating to sign-in must revoke private routing");
 assert.equal(details.blocked,true,"sign-in remains in the system browser");
 assert.equal(h.win.webContents.checkPermission(),false);
 assert.equal(h.win.webContents.windowOpen({url:"file:///etc/passwd"}).action,"deny");
});

test("sign-out revokes private desktop navigation and clears the prior learner's workspace",async()=>{
 const h=await bootDesktop();
 const ended=h.ipc.get("adminerva:session-ended");
 assert.equal(typeof ended,"function");
 assert.equal(await ended(h.frame),false,"subframe may not change authentication state");
 h.win.webContents.url="https://evil.example/forged.html";
 assert.equal(await ended(h.top),false,"unapproved origin cannot report sign-out");
 h.win.webContents.url="https://adminerva-org.github.io/Adminerva/student-playground.html";
 vm.runInContext("allowPrivate=true",h.ctx);
 assert.equal(await ended(h.top),true);
 assert.equal(h.read("allowPrivate"),false);
 const guest=h.windows.at(-1);
 assert.notEqual(guest,h.win);
 assert.equal(guest.webContents.url,"https://adminerva-org.github.io/Adminerva/guest-home.html");
 assert.ok(guest.options.webPreferences.additionalArguments.includes("--adminerva-suppress-startup-brand"));
 assert.equal(guest.options.webPreferences.partition,"persist:adminerva-public-preview");
 assert.equal(h.win.isDestroyed(),true);
 assert.equal(h.win._hidden,true);
 assert.equal(await ended(h.top),false,"replayed sign-out is harmless");
});

test("native desktop auth stays window-session scoped while browser login remains persistent",()=>{
 const firebase=readFileSync(new URL("../js/core/firebase-core.js",import.meta.url),"utf8");
 const preload=readFileSync(new URL("../apps/desktop/preload-auth-dev.cjs",import.meta.url),"utf8");
 assert.match(firebase,/desktopSession\?\[browserSessionPersistence\]/);
 assert.match(firebase,/\[indexedDBLocalPersistence, browserLocalPersistence, browserSessionPersistence\]/);
 assert.match(firebase,/await installDesktopAccountGuard/);
 assert.match(preload,/getSessionAccount:\(\)=>ipcRenderer\.invoke\("adminerva:session-account"\)/);
 assert.match(preload,/reportSignedOut:intent=>ipcRenderer\.invoke\("adminerva:session-ended",intent==="switch-account"\?"switch-account":undefined\)/);
 assert.match(source,/ipcMain\.handle\("adminerva:session-ended"/);
 assert.match(source,/createWindow\(\);/);
});

test("Studio logout and leave guards refuse to abandon unconfirmed code",()=>{
 const project=readFileSync(new URL("../js/student/project-studio.mjs",import.meta.url),"utf8");
 const nav=readFileSync(new URL("../js/core/adminerva-nav.js",import.meta.url),"utf8");
 assert.match(project,/window\.addEventListener\("adminerva:before-signout",event=>/);
 assert.match(project,/window\.addEventListener\("beforeunload",event=>/);
 assert.match(project,/saveState\(captureState\(\)\)/);
 assert.match(project,/cloudPending\.size>0\|\|cloudWrites\.size>0\|\|unbackedProjectIds\.size>0/);
 assert.match(project,/setCloudStatus\("Cloud save pending/);
 assert.match(nav,/dispatchEvent\(new CustomEvent\("adminerva:before-signout",\{cancelable:true\}\)\)/);
 assert.match(nav,/event\.stopPropagation\(\)/);
 assert.match(nav,/button\.disabled=false/);
 assert.match(nav,/await signOut\(getAuth\(\)\)/);
 // Do not continue to login via finally after a Firebase sign-out failure.
 assert.doesNotMatch(nav,/finally\s*\{[\s\S]{0,200}window\.location\.href\s*=\s*"login.html"/);
});

test("unsigned packaged application cannot enable the developer credential bridge",async()=>{
 const s=readFileSync(new URL("../apps/desktop/main.cjs",import.meta.url),"utf8");
 const bundle=JSON.parse(readFileSync(new URL("../apps/desktop/package.json",import.meta.url),"utf8"));
 assert.match(s,/const DEV_SIGNIN=!app\.isPackaged/);
 assert.match(s,/AUTH_SIGNIN\?"preload-auth-dev\.cjs":"preload\.cjs"/);
 assert.match(s,/schoolUserPartition\(accountUid\)/);
 assert.equal(bundle.build.files.includes("preload-auth-dev.cjs"),false);
 assert.equal(bundle.build.files.includes("native-handoff-client.cjs"),false);
 assert.equal(bundle.build.files.includes("native-auth-protocol.cjs"),false);
});

test("a failed school-role bootstrap also leaves its isolated account partition",async()=>{
 const h=await bootDesktop();
 h.win.webContents.url=BOOT;
 const report=h.ipc.get("adminerva:session-ended");
 assert.equal(await report(h.top),false);
 const guest=h.windows.at(-1);
 assert.notEqual(guest,h.win);
 assert.equal(guest.webContents.url,"https://adminerva-org.github.io/Adminerva/guest-home.html");
 assert.equal(guest.options.webPreferences.partition,"persist:adminerva-public-preview");
 assert.equal(h.win.isDestroyed(),true);
});

test("verified native pairing switches to the correct UID partition, then securely signs out",async()=>{
 const h=await bootDesktop({successfulUid:"verified-student-uid"});
 assert.equal(h.windows.length,1);
 assert.equal(h.windows[0].options.webPreferences.partition,"persist:adminerva-public-preview");
 await vm.runInContext("startDesktopSignIn()",h.ctx);
 assert.equal(h.windows.length,2);
 assert.equal(h.win.isDestroyed(),true);
 assert.equal(h.win._hidden,true);
 const authed=h.windows[1];
 assert.equal(authed.webContents.url,BOOT);
 assert.ok(authed.options.webPreferences.additionalArguments.includes("--adminerva-suppress-startup-brand"));
 const schoolPartition=authed.options.webPreferences.partition;
 assert.match(schoolPartition,/^persist:adminerva-school-[0-9a-f]{48}$/);
 assert.notEqual(schoolPartition,h.win.options.webPreferences.partition);
 const frame={sender:authed.webContents,senderFrame:authed.webContents.mainFrame};
 const consume=h.ipc.get("adminerva:consume-signin-token"),confirm=h.ipc.get("adminerva:confirm-signin");
 assert.equal(consume(frame),"valid-fake-token-for-verified-student-uid-only");
 assert.equal(consume(frame),null);
 assert.equal(confirm(frame,"verified-student-uid"),true);
 assert.equal(confirm(frame),false);
 const end=h.ipc.get("adminerva:session-ended");
 assert.equal(await end(frame),true);
 assert.equal(h.windows.length,3);
 const guest=h.windows[2];
 assert.equal(guest.options.webPreferences.partition,"persist:adminerva-public-preview");
 assert.equal(authed._hidden,true);
 assert.equal(authed.isDestroyed(),true);
 assert.equal(guest.webContents.url,"https://adminerva-org.github.io/Adminerva/guest-home.html");
});

test("public preview cannot activate authentication via developer environment flag",async()=>{
 const h=await bootDesktop({packaged:true});
 assert.equal(h.read("AUTH_SIGNIN"),false);
 assert.equal(h.win.options.webPreferences.preload.endsWith("preload.cjs"),true);
 assert.equal(h.ipc.get("adminerva:consume-signin-token")(h.top),null);
 await vm.runInContext("startDesktopSignIn()",h.ctx);
 assert.equal(h.openCount,0);
});
test("dedicated packaged pilot can pair, but never bypasses the server or grants native permissions",async()=>{
 const denied=await bootDesktop({packaged:true,channel:"restricted-pilot"});
 assert.equal(denied.read("AUTH_SIGNIN"),true);
 assert.equal(denied.read("DEV_SIGNIN"),false);
 await vm.runInContext("startDesktopSignIn()",denied.ctx);
 assert.equal(denied.read("allowPrivate"),false);
 assert.equal(denied.windows.length,1);
 assert.equal(denied.win.webContents.checkPermission(),false);
 const h=await bootDesktop({packaged:true,channel:"restricted-pilot",successfulUid:"pilot-teacher"});
 await vm.runInContext("startDesktopSignIn()",h.ctx);
 const win=h.windows.at(-1);
 const frame={sender:win.webContents,senderFrame:win.webContents.mainFrame};
 assert.match(win.options.webPreferences.partition,/^persist:adminerva-school-/);
 assert.equal(h.read("allowPrivate"),false);
 assert.equal(h.ipc.get("adminerva:consume-signin-token")(frame),"valid-fake-token-for-pilot-teacher-only");
 assert.equal(h.ipc.get("adminerva:confirm-signin")(frame,"pilot-teacher"),true);
 assert.equal(await h.ipc.get("adminerva:session-ended")(frame),true);
 assert.equal(h.read("allowPrivate"),false);
});

test("ordinary sign-in link starts the restricted pilot pairing once",async()=>{
 const h=await bootDesktop({packaged:true,channel:"restricted-pilot",successfulUid:"pilot-student"});
 const navigate=h.events.get("will-navigate");
 const event=()=>({url:LOGIN,preventDefault(){this.blocked=true;}});
 const first=event(),second=event();
 navigate(first);navigate(second);
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(first.blocked,true);
 assert.equal(second.blocked,true);
 assert.equal(h.browserUrls.length,1);
 assert.match(h.browserUrls[0],/native-connect\.html\?flow=/);
 assert.equal(h.windows.length,2);
 assert.equal(h.windows.at(-1).webContents.url,BOOT);
 assert.equal(h.windows.at(-1).options.webPreferences.devTools,false);
});
test("redirects and retired account windows cannot escape native navigation policy",async()=>{
 const h=await bootDesktop({packaged:true,channel:"restricted-pilot",successfulUid:"pilot-student"});
 await vm.runInContext("startDesktopSignIn()",h.ctx);
 const active=h.windows.at(-1);
 const stale={url:LOGIN,preventDefault(){this.blocked=true;}};
 h.win.webContents.handlers.get("will-navigate")(stale);
 assert.equal(stale.blocked,true);
 assert.equal(h.browserUrls.length,1);
 const redirect={url:"https://untrusted.example/",isMainFrame:true,preventDefault(){this.blocked=true;}};
 active.webContents.handlers.get("will-redirect")(redirect);
 assert.equal(redirect.blocked,true);
 assert.equal(h.browserUrls.length,1);
});
test("public preview still sends ordinary sign-in to the browser without pairing",async()=>{
 const h=await bootDesktop({packaged:true});
 const event={url:LOGIN,preventDefault(){this.blocked=true;}};
 h.events.get("will-navigate")(event);
 assert.equal(event.blocked,true);
 assert.deepEqual(h.browserUrls,[LOGIN]);
 assert.equal(h.openCount,0);
});

test("pilot update readiness blocks active authentication and retained recovery windows",async()=>{
 const h=await bootDesktop({packaged:true,channel:"restricted-pilot",successfulUid:"pilot-teacher"});
 assert.equal(h.read("desktopUpdateReadiness()"),"ready");
 await vm.runInContext("startDesktopSignIn()",h.ctx);
 assert.equal(h.read("desktopUpdateReadiness()"),"school-session");
 const win=h.windows.at(-1),frame={sender:win.webContents,senderFrame:win.webContents.mainFrame};
 assert.ok(h.ipc.get("adminerva:consume-signin-token")(frame));
 assert.equal(h.ipc.get("adminerva:confirm-signin")(frame,"another-user"),false);
 assert.equal(h.ipc.get("adminerva:confirm-signin")(frame,"pilot-teacher"),true);
 await vm.runInContext("showUpdateStatus()",h.ctx);
 assert.match(h.dialogs.at(-1).message,/Finish the current session/);
 await h.ipc.get("adminerva:session-ended")(frame);
 assert.equal(h.read("desktopUpdateReadiness()"),"ready");
 // Simulate a native beforeunload guard retaining an earlier hidden view.
 win._closed=false;
 assert.equal(h.read("desktopUpdateReadiness()"),"recovery-window");
});

test("a retired renderer cannot invalidate a current account bootstrap",async()=>{
 const h=await bootDesktop({successfulUid:"current-student"});
 await h.read("startDesktopSignIn()");
 const win=h.windows.at(-1),frame={sender:win.webContents,senderFrame:win.webContents.mainFrame};
 assert.ok(h.ipc.get("adminerva:consume-signin-token")(frame));
 h.win.webContents.handlers.get("did-start-navigation")({url:BOOT,isMainFrame:true,isSameDocument:false});
 assert.equal(h.ipc.get("adminerva:confirm-signin")(frame,"current-student"),true);
});
test("a failed external browser launch revokes the abandoned server pairing",async()=>{
 const h=await bootDesktop({successfulUid:"fixture",browserFails:true});
 await h.read("startDesktopSignIn()");
 assert.deepEqual(h.handoffActions,["begin","cancel"]);
 assert.equal(h.read("pendingPairing"),null);
 assert.equal(h.read("allowPrivate"),false);
});
test("closing a guest during redemption cancels the flow and ignores late credentials",async()=>{
 let release;
 const gate=new Promise(resolve=>{release=resolve;});
 const h=await bootDesktop({successfulUid:"fixture",redeemGate:gate});
 const pairing=h.read("startDesktopSignIn()");
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(h.handoffActions,["begin","redeem"]);
 h.win.close();release();
 await pairing;
 assert.deepEqual(h.handoffActions,["begin","redeem","cancel"]);
 assert.equal(h.windows.length,1);
 assert.equal(h.read("pendingToken"),null);
 assert.equal(h.read("allowPrivate"),false);
});

test("desktop notification badge is restricted to the confirmed current UID and cleared on sign-out",async()=>{
 const h=await bootDesktop({packaged:true,channel:"restricted-pilot",successfulUid:"badge-student"});
 const set=h.ipc.get("adminerva:notification-badge");
 assert.equal(set(h.top,"badge-student",3),false);
 await h.read("startDesktopSignIn()");
 const win=h.windows.at(-1),event={sender:win.webContents,senderFrame:win.webContents.mainFrame};
 assert.ok(h.ipc.get("adminerva:consume-signin-token")(event));
 assert.equal(h.ipc.get("adminerva:confirm-signin")(event,"badge-student"),true);
 assert.equal(set(event,"badge-student",3),false);
 win.webContents.url="https://adminerva-org.github.io/Adminerva/student-home.html";
 assert.equal(set({...event,senderFrame:{}},"badge-student",3),false);
 assert.equal(set(event,"other-student",3),false);
 assert.equal(set(event,"badge-student",100),false);
 assert.equal(set(event,"badge-student",3),true);
 assert.ok(win.overlay);
 assert.equal(win.overlayDescription,"Unread Adminerva notifications");
 assert.equal(set(event,"badge-student",0),true);assert.equal(win.overlay,null);
 assert.equal(set(event,"badge-student",5),true);
 await h.ipc.get("adminerva:session-ended")(event);
 assert.equal(win.overlay,null);
 assert.equal(set(event,"badge-student",5),false);
 const preview=await bootDesktop({packaged:true});
 assert.equal(preview.ipc.get("adminerva:notification-badge")(preview.top,"badge-student",1),false);
});

test("Companion status is read-only, limited to the current authenticated Studio frame, and revoked with the native session",async()=>{
 const h=await bootDesktop({packaged:true,channel:"restricted-pilot",successfulUid:"fixture-student"});
 const status=h.ipc.get("adminerva:companion-status");
 assert.equal(status(h.top),null);
 await h.read("startDesktopSignIn()");
 const win=h.windows.at(-1),event={sender:win.webContents,senderFrame:win.webContents.mainFrame};
 assert.ok(h.ipc.get("adminerva:consume-signin-token")(event));
 assert.equal(h.ipc.get("adminerva:confirm-signin")(event,"fixture-student"),true);
 assert.equal(status(event),null,"bootstrap cannot read Companion status");
 win.webContents.url="https://adminerva-org.github.io/Adminerva/student-home.html";
 assert.equal(status(event),null,"ordinary school pages are not the Studio exam surface");
 win.webContents.url="https://adminerva-org.github.io/Adminerva/student-playground.html?assessment=fixture";
 assert.equal(status({...event,senderFrame:{}}),null);
 assert.equal(status(h.top),null);
 assert.deepEqual(JSON.parse(JSON.stringify(status(event))),{protocol:1,connection:"unavailable",reason:"monitoring-not-released",monitoringActive:false,captureActive:false,permissionsRequested:false});
 assert.equal(h.openCount,2,"status does not call the handoff backend");
 win.webContents.url="https://untrusted.example/Adminerva/student-playground.html";
 assert.equal(status(event),null);
 win.webContents.url="https://adminerva-org.github.io/Adminerva/student-playground.html";
 await h.ipc.get("adminerva:session-ended")(event);
 assert.equal(status(event),null);
 const preview=await bootDesktop({packaged:true});
 assert.equal(preview.ipc.get("adminerva:companion-status")(preview.top),null);
 const preload=readFileSync(new URL("../apps/desktop/preload.cjs",import.meta.url),"utf8");
 assert.doesNotMatch(preload,/getCompanionStatus|companion-status/);
});
test("public and school-pilot desktop shells explicitly deny display-media requests",async()=>{
 for(const options of [{packaged:true},{packaged:true,channel:"restricted-pilot"}]){
  const h=await bootDesktop(options);
  let result=null;
  h.win.webContents.requestDisplayMedia({},value=>{result=value;});
  assert.deepEqual(JSON.parse(JSON.stringify(result)),{});
  assert.equal(h.win.webContents.checkPermission(),false);
 }
});


test("bundled Companion reports the actual installed desktop pilot version without granting capabilities",async()=>{
 const h=await bootDesktop({packaged:true,channel:"restricted-pilot"});
 const args=h.win.options.webPreferences.additionalArguments;
 assert.equal(args.length,1);assert.equal(args[0],"--adminerva-shell-version=0.2.0");
 const preload=readFileSync(new URL("../apps/desktop/preload-auth-dev.cjs",import.meta.url),"utf8");
 const load=argv=>{let api;vm.runInNewContext(preload,{process:{argv},require:()=>({contextBridge:{exposeInMainWorld:(_name,value)=>{api=value;}},ipcRenderer:{invoke:()=>null}})});return api;};
 const api=load(args);assert.equal(api.shellVersion,"0.2.0");assert.equal(api.channel,"restricted-pilot");assert.equal(api.capabilities.length,0);
 assert.equal(typeof api.getCompanionStatus,"function");
 for(const invalid of [[],["--adminerva-shell-version=invalid"],[...args,...args]])assert.equal(load(invalid).shellVersion,null);
 const publicPreview=await bootDesktop({packaged:true});
 assert.equal(publicPreview.win.options.webPreferences.additionalArguments.length,0);
 assert.equal(api.startupBranding,true);
 assert.equal(load([...args,"--adminerva-suppress-startup-brand"]).startupBranding,false);
 const publicSource=readFileSync(new URL("../apps/desktop/preload.cjs",import.meta.url),"utf8");
 const loadPublic=argv=>{let descriptor;vm.runInNewContext(publicSource,{process:{argv},require:()=>({contextBridge:{exposeInMainWorld:(_name,value)=>{descriptor=value;}}})});return descriptor;};
 assert.equal(loadPublic([]).startupBranding,true);
 assert.equal(loadPublic(["--adminerva-suppress-startup-brand"]).startupBranding,false);
});


test("failed private bootstrap and crashed school workspace return to a clean guest without reusing credentials",async()=>{
 for(const failure of ["bootstrap","crash"]){
  const h=await bootDesktop({packaged:true,channel:"restricted-pilot",successfulUid:"fixture-student"});
  await h.read("startDesktopSignIn()");
  const win=h.windows.at(-1),frame={sender:win.webContents,senderFrame:win.webContents.mainFrame};
  const consume=h.ipc.get("adminerva:consume-signin-token"),confirm=h.ipc.get("adminerva:confirm-signin");
  if(failure==="crash"){
   assert.ok(consume(frame));assert.equal(confirm(frame,"fixture-student"),true);
   win.webContents.url="https://adminerva-org.github.io/Adminerva/student-playground.html";
   win.webContents.handlers.get("render-process-gone")();
  }else{
   win.webContents.handlers.get("did-fail-load")({},-3,"aborted",BOOT,true);
   assert.equal(h.windows.at(-1),win);
   win.webContents.handlers.get("did-fail-load")({},-105,"offline",BOOT,true);
  }
  const guest=h.windows.at(-1);assert.notEqual(guest,win);assert.equal(win._hidden,true);
  assert.equal(guest.options.webPreferences.partition,"persist:adminerva-public-preview");
  assert.equal(h.read("allowPrivate"),false);assert.equal(h.read("pendingUid"),null);
  assert.equal(consume(frame),null);assert.equal(confirm(frame,"fixture-student"),false);
  assert.match(h.dialogs.at(-1).detail,/No recovery data was deleted/);
  win.webContents.handlers.get("render-process-gone")();assert.equal(h.windows.at(-1),guest);
 }
});


test("desktop admission remains bounded after confirmation until the first private workspace loads",async()=>{
 for(const outcome of ["deadline","failed-load","loaded"]){
  const h=await bootDesktop({packaged:true,channel:"restricted-pilot",successfulUid:"fixture-student"});
  await h.read("startDesktopSignIn()");
  const win=h.windows.at(-1),frame={sender:win.webContents,senderFrame:win.webContents.mainFrame};
  assert.ok(h.ipc.get("adminerva:consume-signin-token")(frame));
  assert.equal(h.ipc.get("adminerva:confirm-signin")(frame,"fixture-student"),true);
  assert.equal(h.admissionTimers.size,1);
  win.webContents.url="https://adminerva-org.github.io/Adminerva/student-home.html";
  win.webContents.handlers.get("did-start-navigation")({isMainFrame:true,isSameDocument:false,url:win.webContents.url});
  assert.equal(h.admissionTimers.size,1,"navigation start is not completed admission");
  if(outcome==="loaded"){
   win.webContents.handlers.get("did-finish-load")();
   assert.equal(h.admissionTimers.size,0);
   win.webContents.handlers.get("did-fail-load")({},-105,"offline",win.webContents.url,true);
   assert.equal(h.windows.at(-1),win,"an established account is not discarded on a later ordinary load failure");
   assert.equal(h.read("allowPrivate"),true);
  }else{
   if(outcome==="deadline"){const [timer]=h.admissionTimers;assert.equal(timer.ms,60000);timer.callback();}
   else win.webContents.handlers.get("did-fail-load")({},-105,"offline",win.webContents.url,true);
   assert.notEqual(h.windows.at(-1),win);assert.equal(h.read("allowPrivate"),false);
   assert.equal(h.read("pendingUid"),null);assert.equal(h.admissionTimers.size,0);
  }
 }
});


test("Store managed updates never launch the direct pilot installer or update feed",async()=>{
 const h=await bootDesktop({packaged:true,channel:"restricted-pilot",storeManaged:true});
 await h.read("showUpdateStatus()");
 assert.match(h.dialogs.at(-1).detail,/Microsoft Store/);
 assert.equal(h.browserUrls.length,0);
 assert.equal(h.read("WINDOWS_PILOT_UPDATES"),false);
 h.read("allowPrivate=true");
 await h.read("showUpdateStatus()");
 assert.match(h.dialogs.at(-1).detail,/Finish saving schoolwork and sign out/);
 assert.equal(h.browserUrls.length,0);
});


test("desktop rejects expired or invalid begin deadlines before launching a browser",async()=>{
 for(const beginReply of [{state:"waiting",expiresAtMs:0},{state:"waiting"},{state:"unavailable",expiresAtMs:Date.now()+300000}]){
  const h=await bootDesktop({successfulUid:"fixture",beginReply});
  await h.read("startDesktopSignIn()");
  assert.deepEqual(h.handoffActions,["begin","cancel"]);
  assert.equal(h.browserUrls.length,0);assert.equal(h.windows.length,1);
  assert.equal(h.read("pendingPairing"),null);assert.equal(h.read("pendingToken"),null);
 }
});
test("desktop discards credentials arriving after the original authorization deadline",async()=>{
 let release;const gate=new Promise(resolve=>{release=resolve;});
 const h=await bootDesktop({successfulUid:"fixture",redeemGate:gate});
 const signing=h.read("startDesktopSignIn()");await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(h.handoffActions,["begin","redeem"]);
 h.read("Date.now=()=>Number.MAX_SAFE_INTEGER");release();await signing;
 assert.deepEqual(h.handoffActions,["begin","redeem","cancel"]);
 assert.equal(h.windows.length,1);assert.equal(h.read("pendingToken"),null);assert.equal(h.read("allowPrivate"),false);
});


test("desktop owner returns only the current private window's pinned identity",async()=>{
 const h=await bootDesktop({successfulUid:"pinned-student"}),get=h.ipc.get("adminerva:session-account");
 assert.equal(get(h.top),null);assert.equal(get(h.frame),null);
 await h.read("startDesktopSignIn()");
 const win=h.windows.at(-1),frame={sender:win.webContents,senderFrame:win.webContents.mainFrame};
 assert.equal(get(frame),"pinned-student");assert.equal(get({...frame,senderFrame:{}}),null);assert.equal(get(h.top),null);
 assert.ok(h.ipc.get("adminerva:consume-signin-token")(frame));assert.equal(h.ipc.get("adminerva:confirm-signin")(frame,"pinned-student"),true);
 win.webContents.url="https://adminerva-org.github.io/Adminerva/student-home.html";assert.equal(get(frame),"pinned-student");
 win.webContents.url="https://evil.example/Adminerva/student-home.html";assert.equal(get(frame),null);
 win.webContents.url="https://adminerva-org.github.io/Adminerva/student-home.html";await h.ipc.get("adminerva:session-ended")(frame);
 assert.equal(get(frame),null);const guest=h.windows.at(-1);assert.equal(get({sender:guest.webContents,senderFrame:guest.webContents.mainFrame}),null);
});


test("direct desktop switch waits for old view closure and opens one fresh pairing from the clean guest",async()=>{
 const h=await bootDesktop({successfulUid:"first-user"});
 await h.read("startDesktopSignIn()");
 const old=h.windows.at(-1),event={sender:old.webContents,senderFrame:old.webContents.mainFrame};
 assert.ok(h.ipc.get("adminerva:consume-signin-token")(event));
 assert.equal(h.ipc.get("adminerva:confirm-signin")(event,"first-user"),true);
 old.webContents.url="https://adminerva-org.github.io/Adminerva/student-home.html";
 const end=h.ipc.get("adminerva:session-ended");
 assert.equal(end(event,"switch-account"),true);
 assert.equal(old.isDestroyed(),true);assert.equal(h.browserUrls.length,1);
 const guest=h.windows.at(-1);assert.equal(guest.options.webPreferences.partition,"persist:adminerva-public-preview");
 assert.equal(end(event,"switch-account"),false);
 guest.webContents.handlers.get("did-finish-load")();
 guest.webContents.handlers.get("did-finish-load")();
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(h.browserUrls.length,2);assert.notEqual(h.browserUrls[0],h.browserUrls[1]);
 assert.deepEqual(h.handoffActions,["begin","redeem","begin","redeem"]);
});
test("direct switch cannot start pairing while an old view is retained by a save guard",async()=>{
 const h=await bootDesktop({successfulUid:"first-user"});await h.read("startDesktopSignIn()");
 const old=h.windows.at(-1),event={sender:old.webContents,senderFrame:old.webContents.mainFrame};
 h.ipc.get("adminerva:consume-signin-token")(event);h.ipc.get("adminerva:confirm-signin")(event,"first-user");
 old.webContents.url="https://adminerva-org.github.io/Adminerva/student-home.html";
 old.close=()=>{}; // simulate a beforeunload veto
 assert.equal(h.ipc.get("adminerva:session-ended")(event,"switch-account"),true);
 const guest=h.windows.at(-1);guest.webContents.handlers.get("did-finish-load")();
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(old._hidden,true);assert.equal(old.isDestroyed(),false);assert.equal(h.browserUrls.length,1);
 assert.match(h.dialogs.at(-1).message,/Finish recovering/);
});
