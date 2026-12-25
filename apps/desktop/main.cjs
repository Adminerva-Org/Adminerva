"use strict";
/**
 * Adminerva Desktop development preview.
 * The existing public-only renderer remains the default.
 * Sign-in requires a dedicated pilot package or an unpackaged development flag,
 * plus an independently enabled backend. No Companion permissions are included.
 */
const {app,BrowserWindow,shell,Menu,dialog,ipcMain,nativeImage}=require("electron");
const path=require("node:path");
const {setTimeout:scheduleBootstrapTimeout,clearTimeout:cancelBootstrapTimeout}=require("node:timers");
const {APP_ORIGIN,APP_PREFIX,START_URL,classifyNavigation}=require("./navigation-policy.cjs");
// Only the dedicated pilot package has this build-time metadata. Environment
// variables cannot turn a packaged public preview into an authenticated client.
const DEV_SIGNIN=!app.isPackaged&&process.env.ADMINERVA_ENABLE_DESKTOP_SIGNIN_UI==="true";
const PILOT_SIGNIN=app.isPackaged&&require("./package.json").adminervaBuildChannel==="restricted-pilot";
const AUTH_SIGNIN=DEV_SIGNIN||PILOT_SIGNIN;
const STORE_UPDATES=PILOT_SIGNIN&&process.platform==="win32"&&require("./package.json").adminervaStoreManagedUpdates===true;
const WINDOWS_PILOT_UPDATES=PILOT_SIGNIN&&!STORE_UPDATES&&process.platform==="win32"&&require("./package.json").adminervaWindowsUpdateEnabled===true;
const MAC_PILOT_UPDATES=PILOT_SIGNIN&&process.platform==="darwin"&&require("./package.json").adminervaMacUpdateEnabled===true;
const PILOT_UPDATES=WINDOWS_PILOT_UPDATES||MAC_PILOT_UPDATES;
const APP_TITLE=PILOT_SIGNIN?"Adminerva — Desktop School Pilot":"Adminerva — Desktop Public Preview";
// Separate the pilot cache from unsigned public previews on this OS account.
if(PILOT_SIGNIN){
 const userData=path.join(app.getPath("appData"),"Adminerva Desktop School Pilot");
 require("node:fs").mkdirSync(userData,{recursive:true});
 app.setPath("userData",userData);
}
// Acquire the lock after selecting the pilot user-data directory; another
// school session must not run in a second process during an update.
const singleInstance=!PILOT_SIGNIN||app.requestSingleInstanceLock();
if(!singleInstance)app.quit();
const generatePairing=AUTH_SIGNIN?require("./native-auth-protocol.cjs").generatePairing:null;
const sendHandoff=AUTH_SIGNIN?require("./native-handoff-client.cjs").sendHandoff:null;
const {PUBLIC_PARTITION,schoolUserPartition}=AUTH_SIGNIN?
 require("./session-partition.cjs"):
 {PUBLIC_PARTITION:"persist:adminerva-public-preview",schoolUserPartition:null};
const LOGIN_BOOTSTRAP=APP_ORIGIN+APP_PREFIX+"desktop-session.html";
const badge=PILOT_SIGNIN?require("./desktop-badge.cjs").createDesktopBadge({app,nativeImage,platform:process.platform}):null;
app.enableSandbox();
const {checkUpdateStatus,DOWNLOAD_CENTER_URL}=require("./update-check.cjs");
let checking=false,installRequested=false;
function desktopUpdateReadiness(){
 if(allowPrivate||pendingToken||pendingUid||pairingBusy||pendingPairing||tokenConsumedForBootstrap)return "school-session";
 if(BrowserWindow.getAllWindows().some(win=>win!==activeWindow&&!win.isDestroyed()))return "recovery-window";
 return "ready";
}
async function showUpdateStatus(){
 if(checking)return;
 const win=BrowserWindow.getFocusedWindow()||BrowserWindow.getAllWindows()[0];
 if(!win||win.isDestroyed())return;
 checking=true;
 try{
  if(PILOT_SIGNIN){
   const readiness=desktopUpdateReadiness();
   if(STORE_UPDATES){
    await dialog.showMessageBox(win,{type:"info",title:"Adminerva — Microsoft Store updates",message:"Installed version "+app.getVersion(),detail:readiness==="ready"?"Open Microsoft Store, then Library or Downloads, to check for Adminerva updates.":"Finish saving schoolwork and sign out before updating through Microsoft Store.",buttons:["Close"]});
    return;
   }
   if(MAC_PILOT_UPDATES&&readiness==="ready"&&!installRequested){
    const {parseMacTrust,runMacPilotUpdate}=require("./macos-pilot-update.cjs");
    const trust=parseMacTrust(require("./pilot-update-trust.json"));
    const {MacUpdater}=require("electron-updater");
    const result=await runMacPilotUpdate({currentVersion:app.getVersion(),trust,
     createUpdater:url=>new MacUpdater({provider:"generic",url}),readiness:desktopUpdateReadiness,
     markStaging:()=>{installRequested=true;},
     approveRestart:async version=>!win.isDestroyed()&&(await dialog.showMessageBox(win,{type:"info",title:"Adminerva update",message:"Version "+version+" is available.",detail:"Download and restart Adminerva? School sign-in will remain paused until restart once download begins.",buttons:["Cancel","Update and restart"],defaultId:0,cancelId:0})).response===1
    });
    if(result.state==="install-requested")return;
    if(!win.isDestroyed()&&["current","blocked","restart-required"].includes(result.state))await dialog.showMessageBox(win,{type:"info",title:"Adminerva update",message:result.state==="current"?"You are up to date.":result.state==="restart-required"?"Restart Adminerva before signing in again.":"Update deferred until the application is idle.",buttons:["Close"]});
    return;
   }
   if(WINDOWS_PILOT_UPDATES&&readiness==="ready"&&!installRequested){
    const {parseTrust,runWindowsPilotUpdate}=require("./windows-pilot-update.cjs");
    const trust=parseTrust(require("./pilot-update-trust.json"));
    const {NsisUpdater}=require("electron-updater");
    const result=await runWindowsPilotUpdate({currentVersion:app.getVersion(),trust,
     createUpdater:url=>new NsisUpdater({provider:"generic",url}),readiness:desktopUpdateReadiness,
     confirmDownload:async version=>!win.isDestroyed()&&(await dialog.showMessageBox(win,{type:"info",title:"Adminerva update",message:"Version "+version+" is available.",detail:"Download the verified school-pilot update. School sign-in is paused during this check.",buttons:["Cancel","Download"],defaultId:0,cancelId:0})).response===1,
     confirmInstall:async version=>!win.isDestroyed()&&(await dialog.showMessageBox(win,{type:"info",title:"Adminerva update",message:"Verified update "+version+" is ready.",detail:"Install and restart Adminerva now? Your existing account recovery partitions will be retained.",buttons:["Later","Install and restart"],defaultId:0,cancelId:0})).response===1
    });
    if(result.state==="install-requested"){installRequested=true;return;}
    if(!win.isDestroyed()&&["current","blocked"].includes(result.state))await dialog.showMessageBox(win,{type:"info",title:"Adminerva update",message:result.state==="current"?"You are up to date.":"Update deferred until the application is idle.",buttons:["Close"]});
    return;
   }
   if(installRequested){await dialog.showMessageBox(win,{type:"info",title:"Adminerva update",message:"Restart Adminerva before signing in again.",buttons:["Close"]});return;}
   await dialog.showMessageBox(win,{type:"info",title:"Adminerva — Check for updates",
    message:readiness==="ready"?"School pilot v"+app.getVersion():"Finish the current session before updating",
    detail:readiness==="recovery-window"?"An earlier workspace has not finished closing. Preserve its local work before restarting or replacing this application.":
     readiness==="school-session"?"Finish all Studio saves and examinations, cancel any pending authorization, and sign out before installing an update.":
     "The pilot has no automatic update channel yet. Only install the next signed package provided by your pilot administrator.",buttons:["Close"]});
   return;
  }
  const platform=process.platform==="win32"?"windows":
   process.platform==="darwin"?"macos":"unsupported";
  const currentVersion=app.getVersion();
  const result=await checkUpdateStatus({platform,currentVersion,signal:AbortSignal.timeout(8000)});
  const message=result.state==="newer-preview-listed"?
   "A newer public preview is listed: v"+result.latestVersion:
   result.state==="no-newer-version-listed"?
   "No newer preview version is listed. Installed: v"+currentVersion:
   result.state==="ahead-of-listing"?
   "This preview is newer than the published listing.":"No preview update listing exists for this device.";
  const choice=await dialog.showMessageBox(win,{
   type:"info",title:"Adminerva — Check for updates",message,
   detail:"Unsigned developer previews cannot update themselves. No school data was changed and no installer was downloaded. Official applications will use verified, signed updates.",
   buttons:["Close","Open test builds"],defaultId:0,cancelId:0
  });
  if(choice.response===1)void shell.openExternal(DOWNLOAD_CENTER_URL).catch(()=>{});
 }catch{
  if(!win.isDestroyed())await dialog.showMessageBox(win,{
   type:"warning",title:"Adminerva — Check for updates",
   message:PILOT_UPDATES?"Unable to verify the school-pilot update.":"Unable to check the official preview listing.",
   detail:installRequested?"Restart Adminerva before signing in again. The update did not finish normally.":"Try again with an internet connection. No unverified installer will be launched.",
   buttons:["Close"]
  }).catch(()=>{});
 }finally{checking=false;}
}
function installAppMenu(){
 Menu.setApplicationMenu(Menu.buildFromTemplate([
  {label:"Adminerva",submenu:[
   {label:"Check for updates…",click:()=>void showUpdateStatus()},
   {type:"separator"},{role:"quit"}
  ]},
  {role:"editMenu"},{role:"viewMenu"},{role:"windowMenu"}
 ]));
}
let activeWindow=null;
// Native owner pins identity to the actual window, never to renderer state.
const privateWindowAccounts=new WeakMap();
let pendingPairing=null;
let pendingToken=null;
let pendingUid=null;
let allowPrivate=false;
let pairingSequence=0;
let pairingBusy=false;
let tokenConsumedForBootstrap=false;
function currentWindow(sender){
 return activeWindow&&!activeWindow.isDestroyed()&&sender===activeWindow.webContents;
}
function officialRenderer(event){
 if(!AUTH_SIGNIN||!currentWindow(event.sender)||
    event.senderFrame!==event.sender.mainFrame)return false;
 try{
  const address=new URL(event.sender.getURL());
  return address.origin===APP_ORIGIN&&address.pathname.startsWith(APP_PREFIX);
 }catch{return false;}
}
function isSchoolLogin(raw){
 try{const url=new URL(raw);return url.origin===APP_ORIGIN&&url.pathname===APP_PREFIX+"login.html"&&!url.username&&!url.password;}catch{return false;}
}
function returnToGuest({switchAccount=false}={}){
 if(!activeWindow||activeWindow.isDestroyed())return;
 const old=activeWindow;
 createWindow({switchOnReady:switchAccount,startupBranding:false});
 old.hide();
 old.close();
}
function currentBootstrap(sender){
 return currentWindow(sender)&&activeWindow.webContents.getURL()===LOGIN_BOOTSTRAP;
}
ipcMain.handle("adminerva:session-account",event=>{
 if(!officialRenderer(event))return null;
 const uid=privateWindowAccounts.get(activeWindow);
 if(!uid||uid!==pendingUid)return null;
 if(!currentBootstrap(event.sender)&&(!allowPrivate||navigation(event.sender.getURL()).action!=="internal"))return null;
 return uid;
});
ipcMain.handle("adminerva:consume-signin-token",event=>{
 if(!AUTH_SIGNIN||!currentBootstrap(event.sender)||
    event.senderFrame!==event.sender.mainFrame||tokenConsumedForBootstrap||!pendingUid)return null;
 const token=pendingToken;
 pendingToken=null;
 if(typeof token==="string")tokenConsumedForBootstrap=true;
 return typeof token==="string"?token:null;
});
ipcMain.handle("adminerva:confirm-signin",(event,uid)=>{
 if(!AUTH_SIGNIN||!currentBootstrap(event.sender)||
    event.senderFrame!==event.sender.mainFrame||!tokenConsumedForBootstrap||!pendingUid||uid!==pendingUid)return false;
 tokenConsumedForBootstrap=false;
 allowPrivate=true;
 return true;
});
// Status only: native sign-in never grants a Companion connection or capture.
ipcMain.handle("adminerva:companion-status",event=>{
 if(!officialRenderer(event)||!allowPrivate||!pendingUid||currentBootstrap(event.sender))return null;
 try{
  const url=new URL(event.sender.getURL());
  if(url.pathname!==APP_PREFIX+"student-playground.html"||url.username||url.password)return null;
 }catch{return null;}
 return {protocol:1,connection:"unavailable",reason:"monitoring-not-released",monitoringActive:false,
  captureActive:false,permissionsRequested:false};
});
ipcMain.handle("adminerva:notification-badge",(event,uid,count)=>{
 // Only the confirmed current account's top-level workspace may project a count.
 if(!badge||!allowPrivate||!pendingUid||uid!==pendingUid||!officialRenderer(event)||currentBootstrap(event.sender))return false;
 return badge.set(activeWindow,count);
});
ipcMain.handle("adminerva:session-ended",(event,intent)=>{
 // A deliberate switch may start a fresh browser authorization only after
 // the old workspace is closed. No renderer can grant or select a native UID.
 if(!officialRenderer(event))return false;
 badge?.clear();
 const hadSession=allowPrivate;
 const hadUnfinishedBootstrap=currentBootstrap(event.sender);
 const switchAccount=intent==="switch-account"&&hadSession&&!hadUnfinishedBootstrap&&
  Boolean(pendingUid)&&privateWindowAccounts.get(activeWindow)===pendingUid;
 allowPrivate=false;
 tokenConsumedForBootstrap=false;
 pendingToken=null;pendingUid=null;
 ++pairingSequence;
 pairingBusy=false;
 const pairing=pendingPairing;
 pendingPairing=null;
 if(pairing)void sendHandoff("cancel",pairing).catch(()=>{});
 if((hadSession||hadUnfinishedBootstrap)&&activeWindow&&!activeWindow.isDestroyed()){
  // Public home opens in an entirely different partition. Keep UID-keyed
  // recovery drafts in the student's own partition for their next sign-in.
  returnToGuest({switchAccount}); // conceal old UI and honor its beforeunload guard
 }
 return hadSession;
});
function launchExternalIfAllowed(target){
 const decision=classifyNavigation(target,{allowPrivate});
 if(decision.action==="external")void shell.openExternal(decision.url).catch(()=>{});
 return decision;
}
function navigation(target){
 return classifyNavigation(target,{allowPrivate,allowBootstrap:AUTH_SIGNIN&&pendingToken!==null});
}
async function startDesktopSignIn(){
 if(!AUTH_SIGNIN||!activeWindow||activeWindow.isDestroyed()||pairingBusy)return;
 if(PILOT_UPDATES&&(checking||installRequested)){
  void dialog.showMessageBox(activeWindow,{type:"info",title:"Adminerva update",message:"Finish the update check before signing in.",detail:installRequested?"Restart the application if the installer did not open.":"Cancel or finish the update dialog.",buttons:["OK"]}).catch(()=>{});
  return;
 }
 if(currentBootstrap(activeWindow.webContents))return;
 if(desktopUpdateReadiness()==="recovery-window"){
  void dialog.showMessageBox(activeWindow,{type:"warning",title:"Previous workspace is still closing",message:"Finish recovering the previous workspace before signing in again.",buttons:["OK"]}).catch(()=>{});
  return;
 }
 if(allowPrivate){
  // Do not switch school accounts while Studio might contain unsynced code
  // or an active teacher-controlled assessment; use the canonical safe
  // save/sign-out workflow before opening a new device authorization.
  void dialog.showMessageBox(activeWindow,{
   type:"info",title:"Finish your current Adminerva session",
   message:"You already have a connected school session.",
   detail:"Finish saving your Studio work, close any active examination appropriately, and sign out in Adminerva before connecting another school account.",
   buttons:["OK"]
  }).catch(()=>{});
  return;
 }
 const sequence=++pairingSequence;
 pairingBusy=true;
 pendingPairing=null;
 pendingToken=null;pendingUid=null;
 tokenConsumedForBootstrap=false;
 const pairing=generatePairing();
 const localDeadline=Date.now()+5*60*1000;
 try{
  const begin=await sendHandoff("begin",pairing);
  if(sequence!==pairingSequence){void sendHandoff("cancel",pairing).catch(()=>{});return;}
  pendingPairing=pairing;
  if(begin.state!=="waiting"||!Number.isSafeInteger(begin.expiresAtMs))throw Error("Invalid authorization deadline");
  const deadline=Math.min(localDeadline,begin.expiresAtMs);
  if(Date.now()>=deadline)throw Error("Device authorization expired");
  await shell.openExternal(pairing.browserUrl);
  if(sequence!==pairingSequence||!activeWindow||activeWindow.isDestroyed())return;
  if(Date.now()>=deadline)throw Error("Device authorization expired");
  void dialog.showMessageBox(activeWindow,{
   type:"info",title:"Adminerva Desktop sign-in",
   message:"Enter this code in the system browser: "+pairing.confirmationCode,
   detail:"Only authorize this desktop if you initiated this sign-in. The code is valid for up to five minutes from creation. Never share it with another person.",
   buttons:["Close"],noLink:true
  }).catch(()=>{});
  while(sequence===pairingSequence&&Date.now()<deadline&&
    activeWindow&&!activeWindow.isDestroyed()){
   await new Promise(resolve=>setTimeout(resolve,3500));
   if(sequence!==pairingSequence||Date.now()>=deadline)break;
   let response;
   try{response=await sendHandoff("redeem",pairing);}
   catch{continue;} // transient offline/server errors do not destroy the pairing
   if(response.state==="authorized"){
    // Only native main process ever holds this token until the one-shot IPC
    // handoff into a single trusted desktop-session.html main frame.
    if(sequence!==pairingSequence)return;
    if(Date.now()>=deadline)break; // discard late credentials; never open an expired flow
    pendingToken=response.customToken;
    pendingUid=response.uid;
    pendingPairing=null;
    // The authenticated account receives its own persistent draft namespace.
    // No other student can inherit that namespace through the guest preview.
    const previousWindow=activeWindow;
    createWindow({accountUid:response.uid,initialUrl:LOGIN_BOOTSTRAP});
    if(previousWindow&&!previousWindow.isDestroyed()){
     previousWindow.hide();
     previousWindow.close();
    }
    return;
   }
   if(response.state==="expired"||response.state==="unavailable")break;
  }
  if(sequence===pairingSequence){
   pendingPairing=null;
   void sendHandoff("cancel",pairing).catch(()=>{});
   if(activeWindow&&!activeWindow.isDestroyed())void dialog.showMessageBox(activeWindow,{type:"info",title:"Adminerva sign-in",message:"Device authorization ended without a school session.",detail:"Select Sign in again to request a new code.",buttons:["OK"]}).catch(()=>{});
  }
 }catch{
  if(sequence===pairingSequence){
   if(pendingPairing===pairing)void sendHandoff("cancel",pairing).catch(()=>{});
   pendingPairing=null;
  }
  if(sequence===pairingSequence&&activeWindow&&!activeWindow.isDestroyed())
   void dialog.showMessageBox(activeWindow,{
   type:"warning",title:"Adminerva sign-in unavailable",
   message:"Desktop school sign-in is unavailable.",
   detail:"Check your connection or use Adminerva in your regular browser. The school pilot requires an enabled backend and verified account.",
   buttons:["OK"]
  }).catch(()=>{});
 }finally{if(sequence===pairingSequence)pairingBusy=false;}
}
function setupMenu(){
 if(!AUTH_SIGNIN)return;
 Menu.setApplicationMenu(Menu.buildFromTemplate([
  {label:"Adminerva",submenu:[
   {label:"Connect school account…",click:()=>void startDesktopSignIn()},
   {label:"Cancel pending sign-in",click:()=>{
    if(allowPrivate)return; // never invalidate an admitted account from a cancel-pairing action
    badge?.clear();
    ++pairingSequence;
    pairingBusy=false;
    if(pendingPairing)void sendHandoff("cancel",pendingPairing).catch(()=>{});
    pendingPairing=null;pendingToken=null;pendingUid=null;tokenConsumedForBootstrap=false;
    if(activeWindow&&currentBootstrap(activeWindow.webContents))returnToGuest();
   }},
   {label:"Check for updates…",click:()=>void showUpdateStatus()},
   {type:"separator"},{role:"quit"}
  ]},
  {label:"View",submenu:DEV_SIGNIN?[{role:"reload"},{role:"toggleDevTools"}]:[{role:"reload"}]}
 ]));
}
function createWindow({accountUid=null,initialUrl=START_URL,switchOnReady=false,startupBranding=!accountUid}={}){
 const partition=AUTH_SIGNIN&&accountUid?
  schoolUserPartition(accountUid):PUBLIC_PARTITION;
 const win=new BrowserWindow({
  title:APP_TITLE,width:1160,height:790,minWidth:320,minHeight:480,
  show:false,webPreferences:{
   preload:path.join(__dirname,AUTH_SIGNIN?"preload-auth-dev.cjs":"preload.cjs"),
   devTools:!PILOT_SIGNIN,
   // Read-only display metadata from the installed package, never a permission grant.
   additionalArguments:[...(AUTH_SIGNIN?["--adminerva-shell-version="+app.getVersion()]:[]),
    ...(startupBranding?[]:["--adminerva-suppress-startup-brand"])],
   partition,
   sandbox:true,contextIsolation:true,nodeIntegration:false,
   webSecurity:true,allowRunningInsecureContent:false,webviewTag:false
  }
 });
 activeWindow=win;
 if(accountUid&&AUTH_SIGNIN)privateWindowAccounts.set(win,accountUid);
 const contents=win.webContents;
 const ses=contents.session;
 // Match mobile's bounded admission lifecycle. A failed private renderer
 // must not leave a learner stuck in a partially admitted account window.
 let bootstrapDeadline=null,workspaceLoaded=false,shown=false;
 function stopBootstrapDeadline(){
  if(bootstrapDeadline!==null){cancelBootstrapTimeout(bootstrapDeadline);bootstrapDeadline=null;}
 }
 function recoverPrivateWindow(message){
  if(!accountUid||!currentWindow(contents))return;
  stopBootstrapDeadline();
  badge?.clear();
  allowPrivate=false;tokenConsumedForBootstrap=false;pendingToken=null;pendingUid=null;
  ++pairingSequence;pairingBusy=false;
  const abandoned=pendingPairing;pendingPairing=null;
  if(abandoned)void sendHandoff("cancel",abandoned).catch(()=>{});
  returnToGuest();
  if(activeWindow&&!activeWindow.isDestroyed())void dialog.showMessageBox(activeWindow,{
   type:"warning",title:"Adminerva workspace recovery",message,
   detail:"Sign in again to reopen your account-specific recovery data. Confirm any pending Studio save before continuing. No recovery data was deleted.",buttons:["OK"]
  }).catch(()=>{});
 }
 if(accountUid){
  bootstrapDeadline=scheduleBootstrapTimeout(()=>{
   if(currentWindow(contents)&&!workspaceLoaded)recoverPrivateWindow("School sign-in did not finish.");
  },60000);
  bootstrapDeadline.unref?.();
 }
 contents.on("render-process-gone",()=>recoverPrivateWindow("The school workspace stopped unexpectedly."));
 contents.on("did-fail-load",(_event,code,_description,_url,isMainFrame)=>{
  if(accountUid&&isMainFrame&&code!==-3&&!workspaceLoaded)recoverPrivateWindow("Unable to open the school workspace.");
 });
 // Clear unconfirmed pairing state whenever the main frame reloads or
 // leaves the protected one-shot Firebase bootstrap. A canceled flow cannot
 // later grant private navigation through a stale IPC confirmation.
 contents.on("did-start-navigation",details=>{
  if(!currentWindow(contents))return;
  if(details.isMainFrame&&!details.isSameDocument){
   badge?.clear();
   // A reload after the token was consumed must not restore an abandoned grant.
   if(tokenConsumedForBootstrap){pendingUid=null;pendingToken=null;}
   tokenConsumedForBootstrap=false;
  }
 });
 // No camera, microphone, desktop capture, notifications or other OS access.
 ses.setPermissionRequestHandler((_contents,_permission,callback)=>callback(false));
 ses.setPermissionCheckHandler(()=>false);
 // Electron display-media requests have a separate handler from ordinary permissions.
 // Never invoke a source picker or enumerate a display in this unreleased build.
 ses.setDisplayMediaRequestHandler((_request,callback)=>callback({}));
 contents.setWindowOpenHandler(({url})=>{
  if(!currentWindow(contents))return {action:"deny"};
  if(AUTH_SIGNIN&&isSchoolLogin(url)){if(!allowPrivate)void startDesktopSignIn();return {action:"deny"};}
  const decision=navigation(url);
  if(decision.action!=="internal")launchExternalIfAllowed(url);
  return {action:"deny"};
 });
 const guardNavigation=details=>{
  const url=details.url;
  if(!currentWindow(contents)){details.preventDefault();return;}
  if(AUTH_SIGNIN&&isSchoolLogin(url)){
   details.preventDefault();
   if(allowPrivate||accountUid){
    // An auth guard can send a revoked session to login. Do not leave the
    // previous account visible or pair from its persistent recovery partition.
    badge?.clear();
    allowPrivate=false;tokenConsumedForBootstrap=false;pendingToken=null;pendingUid=null;
    ++pairingSequence;pairingBusy=false;
    returnToGuest();
   }else void startDesktopSignIn();
   return;
  }
  const decision=navigation(url);
  if(decision.action==="internal")return;
  details.preventDefault();
  launchExternalIfAllowed(url);
 };
 contents.on("will-navigate",details=>guardNavigation(details));
 contents.on("will-redirect",details=>{if(details.isMainFrame!==false)guardNavigation(details);});
 win.on("page-title-updated",event=>event.preventDefault());
 contents.on("did-finish-load",()=>{
  if(win.isDestroyed()||!currentWindow(contents))return;
  // Confirmation alone is not completed admission. Keep the deadline until
  // the first allowed school workspace actually loads.
  if(accountUid&&allowPrivate&&pendingUid===accountUid&&!currentBootstrap(contents)&&
     navigation(contents.getURL()).action==="internal"){
   workspaceLoaded=true;stopBootstrapDeadline();
  }
  if(!shown){shown=true;win.show();}
  if(switchOnReady&&!accountUid){
   switchOnReady=false; // one shot; never on reload or after a canceled switch
   // An old view retained by beforeunload must block the new authorization.
   // startDesktopSignIn also checks updates, recovery windows and pending work.
   void startDesktopSignIn();
  }
 });
 win.on("closed",()=>{
  stopBootstrapDeadline();
  if(activeWindow!==win)return;
  badge?.clear();
  ++pairingSequence;pairingBusy=false;
  const abandoned=pendingPairing;
  pendingPairing=null;pendingToken=null;pendingUid=null;tokenConsumedForBootstrap=false;allowPrivate=false;activeWindow=null;
  if(abandoned)void sendHandoff("cancel",abandoned).catch(()=>{});
 });
 void win.loadURL(initialUrl).catch(()=>{
  if(accountUid){if(!workspaceLoaded)recoverPrivateWindow("Unable to open the school workspace.");return;}
  if(!win.isDestroyed()&&currentWindow(contents))win.show();
 });
 return win;
}
app.on("web-contents-created",(_event,contents)=>{
 contents.on("will-attach-webview",event=>event.preventDefault());
});
app.whenReady().then(()=>{
 if(!singleInstance)return;
 badge?.clear();
 if(PILOT_SIGNIN)app.on("before-quit",()=>badge?.clear());
 createWindow();
 if(AUTH_SIGNIN)setupMenu();else installAppMenu();
 app.on("activate",()=>{if(!installRequested&&(!activeWindow||activeWindow.isDestroyed()))createWindow();});
 if(PILOT_SIGNIN)app.on("second-instance",()=>{if(activeWindow&&!activeWindow.isDestroyed()){if(activeWindow.isMinimized())activeWindow.restore();activeWindow.focus();}});
});
app.on("window-all-closed",()=>{if(process.platform!=="darwin")app.quit();});
