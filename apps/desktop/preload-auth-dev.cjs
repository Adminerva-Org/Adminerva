"use strict";
/** Scoped IPC methods; no Node, file-system, network, camera or capture API. */
const {contextBridge,ipcRenderer}=require("electron");
// Sandboxed preload receives display-only version metadata from the native owner.
const versions=process.argv.filter(arg=>arg.startsWith("--adminerva-shell-version="));
const version=versions.length===1?versions[0].slice("--adminerva-shell-version=".length):"";
const descriptor=Object.freeze({
 kind:"desktop",
 startupBranding:!process.argv.includes("--adminerva-suppress-startup-brand"),
 channel:"restricted-pilot",
 protocol:1,
 shellVersion:/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)?version:null,
 capabilities:Object.freeze([]),
 getCompanionStatus:()=>ipcRenderer.invoke("adminerva:companion-status"),
 setNotificationBadge:(uid,count)=>ipcRenderer.invoke("adminerva:notification-badge",uid,count),
 getSessionAccount:()=>ipcRenderer.invoke("adminerva:session-account"),
 consumeSignInToken:()=>ipcRenderer.invoke("adminerva:consume-signin-token"),
 confirmSignIn:uid=>ipcRenderer.invoke("adminerva:confirm-signin",uid),
 reportSignedOut:intent=>ipcRenderer.invoke("adminerva:session-ended",intent==="switch-account"?"switch-account":undefined)
});
contextBridge.exposeInMainWorld("adminervaClient",descriptor);
