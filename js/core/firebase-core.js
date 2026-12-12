/** Shared Firebase application, authentication and Firestore initialization. */
// js/core/firebase-core.js
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.13.0/firebase-app.js";
import { initializeAuth, indexedDBLocalPersistence, browserLocalPersistence, browserSessionPersistence, browserPopupRedirectResolver, onAuthStateChanged, beforeAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/10.13.0/firebase-auth.js";
import { mobilePrivateBridge } from "./mobile-session-admission.mjs";
import { installDesktopAccountGuard } from "./native-session-admission.mjs";
import { getFirestore } from "https://www.gstatic.com/firebasejs/10.13.0/firebase-firestore.js";

import { firebaseConfig } from "./firebase-config.mjs";

// The future Electron client runs on shared school computers. Its signed-in
// Firebase account belongs to this *window* only, while local Studio recovery
// drafts remain in the existing persistent storage until cloud-confirmed.
// Browser/PWA sessions retain the existing persistence behavior unchanged.
const desktopBridge=window.adminervaClient;
const desktopSession=desktopBridge?.kind==="desktop"&&
  desktopBridge?.protocol===1&&typeof desktopBridge?.reportSignedOut==="function";
const mobileBridge=mobilePrivateBridge(window.adminervaClient);
const mobileSession=Boolean(mobileBridge);
// Initialize Firebase exactly once
const app = initializeApp(firebaseConfig);
const auth = initializeAuth(app, {
  persistence: desktopSession?[browserSessionPersistence]:mobileSession?[browserSessionPersistence]:
    [indexedDBLocalPersistence, browserLocalPersistence, browserSessionPersistence],
  popupRedirectResolver: browserPopupRedirectResolver,
});
const db = getFirestore(app);
// A lost or explicitly signed-out Firebase session revokes native access
// immediately. The IPC is revoke-only; it cannot grant a school role or
// navigate to a protected route.
if(desktopSession){
  await installDesktopAccountGuard({auth,bridge:desktopBridge,beforeAuthStateChanged,onAuthStateChanged,signOut,
    bootstrap:location.pathname.endsWith("/desktop-session.html")});
}

// Private mobile views are created for one exact account and never reuse
// a browser-persistent auth session. Bootstrap owns its own rollback.
if(mobileSession&&!location.pathname.endsWith("/mobile-session.html")){
  let revoked=false;
  onAuthStateChanged(auth,user=>{
    if(revoked||user?.uid===mobileBridge.accountUid)return;
    revoked=true;
    void (async()=>{
      if(user)try{await signOut(auth);}catch{}
      try{await mobileBridge.reportSignedOut();}catch{}
    })();
  });
}

// Export for module imports
export { app, auth, db };

// Attach to global window object for legacy script compatibility
window.db = db;
window.auth = auth;
