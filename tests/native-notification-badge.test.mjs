import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {readFileSync} from "node:fs";
import {publishNativeUnreadBadge} from "../js/core/native-notification-badge.mjs";
const require=createRequire(import.meta.url);
const {createDesktopBadge}=require("../apps/desktop/desktop-badge.cjs");
test("only the current account's bounded unread count is projected",()=>{
 const calls=[],native={kind:"desktop",protocol:1,channel:"restricted-pilot",setNotificationBadge:(...args)=>calls.push(args)};
 assert.equal(publishNativeUnreadBadge({native,uid:"a",currentUid:"b",count:7}),false);
 assert.equal(publishNativeUnreadBadge({native:{...native,channel:"public-preview"},uid:"a",currentUid:"a",count:7}),false);
 assert.equal(publishNativeUnreadBadge({native:{...native,accountUid:"b"},uid:"a",currentUid:"a",count:7}),false);
 assert.equal(publishNativeUnreadBadge({native,uid:"a",currentUid:"a",count:-1}),false);
 assert.equal(publishNativeUnreadBadge({native,uid:"a",currentUid:"a",count:400}),true);
 assert.deepEqual(calls,[["a",99]]);
});
test("macOS dock badge clears, invalid counts are ignored, repeated values are deduplicated",()=>{
 const calls=[],app={setBadgeCount:n=>calls.push(n)},win={};
 const badge=createDesktopBadge({app,platform:"darwin"});
 assert.equal(badge.set(win,4),true);
 assert.equal(badge.set(win,4),true);
 assert.equal(badge.set(win,100),false);
 badge.clear();
 assert.deepEqual(calls,[4,0]);
});
test("Windows displays only a generic overlay and clears it when leaving a workspace",()=>{
 const calls=[],win={isDestroyed:()=>false,setOverlayIcon:(icon,description)=>calls.push([icon,description])};
 const nativeImage={createFromBitmap:(pixels,options)=>{assert.equal(pixels.length,1024);assert.equal(options.width,16);return "dot";}};
 const badge=createDesktopBadge({platform:"win32",nativeImage});
 badge.set(win,3);badge.clear();
 assert.deepEqual(calls,[["dot","Unread Adminerva notifications"],[null,""]]);
});
test("native shell never registers browser web push, but browser path remains",()=>{
 const source=readFileSync("js/core/push-notifications.mjs","utf8");
 assert.match(source,/\["desktop","android","ios"\].includes\(window.adminervaClient\?\.kind\)\)return false/);
 assert.match(source,/native-push-not-configured/);
 assert.match(source,/navigator.serviceWorker.register/);
});
