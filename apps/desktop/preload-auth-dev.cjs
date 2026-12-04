"use strict";
/** Scoped IPC methods; no Node, file-system, network, camera or capture API. */
const {contextBridge,ipcRenderer}=require("electron");
const descriptor=Object.freeze({
 kind:"desktop",
 channel:"restricted-pilot",
 protocol:1,
 shellVersion:"0.1.1",
 capabilities:Object.freeze([]),
 getCompanionStatus:()=>ipcRenderer.invoke("adminerva:companion-status"),
 setNotificationBadge:(uid,count)=>ipcRenderer.invoke("adminerva:notification-badge",uid,count),
 consumeSignInToken:()=>ipcRenderer.invoke("adminerva:consume-signin-token"),
 confirmSignIn:uid=>ipcRenderer.invoke("adminerva:confirm-signin",uid),
 reportSignedOut:()=>ipcRenderer.invoke("adminerva:session-ended")
});
contextBridge.exposeInMainWorld("adminervaClient",descriptor);
