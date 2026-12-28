import {resolveAccountAccess} from "./staff-session-v4-pilot.mjs?v=20261225-demo-entry1";
import {ensureGuestRequest} from "./admission-service.mjs?v=1.3.0";
import {activateConnectionOwner,writeConnectionPreferences,clearConnectionPreferences} from "./connection-cache.mjs?v=1.3.0";
import {sessionDestination,rememberedWorkspace,invitationEntryDestination,rosterEntryDestination} from "./session-destination-v4-pilot.mjs?v=20261229-roster";
/** Approved-account sign-in and access feedback. */
import { db, auth } from "../core/firebase-core.js?v=1.3.0";
import {
  doc,
  updateDoc,
  setDoc,
} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-firestore.js";
import {
  signOut,
  GithubAuthProvider,
  GoogleAuthProvider,
  signInWithPopup,signInWithEmailAndPassword,sendPasswordResetEmail,sendEmailVerification,reload,getIdToken,setPersistence,browserSessionPersistence,browserLocalPersistence,
} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-auth.js";

import {createInvitedPasswordAccount} from "./invitation-password-account.mjs?v=20261229";
const errBox = document.getElementById("loginErrorBox");
let signingIn = false;
let continuing=false,authReady=false;
const requestedEntry=new URLSearchParams(location.search).get("returnTo");
const invitationEntry=invitationEntryDestination(requestedEntry),rosterEntry=rosterEntryDestination(requestedEntry);
const publicSchoolEntry=invitationEntry||rosterEntry;
function openInvitationEntry(user){
  if(!publicSchoolEntry||!user?.emailVerified||!user.email||auth.currentUser?.uid!==user.uid)return false;
  // The destination is public. Its callable still requires the exact verified
  // email, pending invitation and eligible school; no cached role is granted.
  clearConnectionPreferences();
  for(const key of ["Adminerva_Role","Adminerva_Mock_Role","Adminerva_Impersonate"])localStorage.removeItem(key);
  location.replace(publicSchoolEntry.destination);return true;
}
function setLoginControls(disabled){
 for(const node of document.querySelectorAll('#loginForm input,#loginForm button,#loginContinueBtn,#loginSwitchBtn,#loginVerificationPanel button'))node.disabled=disabled;
}

function hasVerifiedSchoolAccess(access){
  return Boolean(access?.platformAdmin||access?.schoolAdmin||access?.schoolTeacher||access?.schoolStudent);
}
function cachedRoleForAccess(access){
  if(access?.demoReserved===true)return "guest"; // Never cache an ordinary role for a demo identity.
  if(access?.platformAdmin&&!access?.schoolAdmin&&!access?.schoolTeacher&&!access?.schoolStudent)return "platformowner";
  if(access?.schoolAdmin)return "schooladmin";
  if(access?.role==="admin")return "superadmin";
  if(access?.role==="teacher"||access?.schoolTeacher)return "teacher";
  if(access?.schoolStudent||access?.students?.length)return "student";
  return "guest";
}
async function signOutWithPushCleanup(){
  try{const push=await import("./push-notifications.mjs?v=1.3.6");await push.departPushAccount();}
  catch(error){console.warn("Push registration cleanup skipped during sign-out:",error?.message||error);}
  return signOut(auth);
}
function showExistingSession(){
  const user=auth.currentUser,panel=document.getElementById("loginResumePanel");
  if(!panel)return;
  panel.hidden=!user;
  document.getElementById("loginForm").hidden=Boolean(user);
  setLoginControls(!authReady||signingIn||continuing);
  const verification=document.getElementById("loginVerificationPanel"),needsVerification=Boolean(user?.email&&!user.emailVerified);
  verification.hidden=!needsVerification;
  document.getElementById("loginContinueBtn").hidden=Boolean(user&&!user.emailVerified);
  document.getElementById("loginSessionIdentity").textContent=user?(needsVerification?"Verify your email: ":"Signed in as ")+(user.email||"your account"):"";
}
// Retain only the Firebase-authenticated identity while its mailbox is
// unverified. School access resolution and navigation stay blocked.
async function verifyLoginEmail(action){
  const user=auth.currentUser,uid=user?.uid,email=user?.email;
  if(!authReady||signingIn||continuing||!uid||!email||user.emailVerified)return;
  const status=document.getElementById("loginVerificationStatus");
  const assertCurrent=()=>{
    if(auth.currentUser?.uid!==uid||auth.currentUser?.email!==email)throw Error("Account changed");
  };
  signingIn=true;setLoginControls(true);
  try{
    assertCurrent();await reload(user);assertCurrent();
    if(action==="send"&&!user.emailVerified){
      await sendEmailVerification(user);assertCurrent();
      status.textContent="Verification email requested. Open the link in your inbox or spam folder, then choose Check verification.";
    }else if(user.emailVerified){
      await getIdToken(user,true);assertCurrent();
      status.textContent=publicSchoolEntry?"Email verified. Opening school account activation…":"Email verified. Continue to your workspace.";
      if(publicSchoolEntry&&openInvitationEntry(user))return;
      errBox?.classList.add("hidden");
    }else{
      status.textContent="Email verification is still pending. Open the emailed link and check again.";
    }
  }catch(error){
    if(auth.currentUser?.uid===uid&&auth.currentUser?.email===email){
      status.textContent=error.code==="auth/too-many-requests"?"Too many verification requests. Use the email already sent or try again later.":"Verification could not finish. Check your connection and retry.";
      // Do not present a newly verified user as ready until its token is refreshed.
      if(user.emailVerified)try{await signOutWithPushCleanup();}catch{}
    }
  }finally{signingIn=false;showExistingSession();}
}
async function continueWorkspace(){
  const user=auth.currentUser;if(!authReady||signingIn||continuing||!user)return;
  continuing=true;setLoginControls(true);const button=document.getElementById("loginContinueBtn");button.disabled=true;button.textContent="Opening your workspace…";
  try{
    if(!user.emailVerified||!user.email){
      clearConnectionPreferences();
      for(const key of ["Adminerva_Role","Adminerva_Mock_Role","Adminerva_Impersonate"])localStorage.removeItem(key);
      throw Error("Verify your account email below before continuing. No school access was granted.");
    }
    await getIdToken(user,true);
    if(auth.currentUser?.uid!==user.uid||!user.emailVerified)throw Error("Account verification changed. Sign in again.");
    if(openInvitationEntry(user))return;
    const access=await resolveAccountAccess(user);
    if(access.staffLookupUnavailable&&!hasVerifiedSchoolAccess(access))
      throw Error("Your school access could not be checked. Check your connection, then select Continue to retry.");
    if(auth.currentUser?.uid!==user.uid)throw Error("Your account changed. Continue with the account currently shown.");
    activateConnectionOwner(user.uid);
    if(access.legacyRole||access.role==="admin")
      writeConnectionPreferences(user.uid,access.teachers?.[0]?.data?.()||{});
    else clearConnectionPreferences();
    localStorage.setItem("Adminerva_Role",cachedRoleForAccess(access));
    const parameters=new URLSearchParams(location.search);
    let candidate=parameters.get("returnTo");
    if(!candidate)candidate=rememberedWorkspace(user.uid,access);
    location.replace(sessionDestination(candidate,access,{uid:user.uid}));
  }catch(error){showError("Your account is still signed in",error.message||"We couldn’t check school access. Check your connection, then select Continue to retry.");showExistingSession();}
  finally{continuing=false;button.textContent="Continue to my workspace →";showExistingSession();}
}

// ==========================================
// UI STATE MANAGERS
// ==========================================
const showError = (title, message) => {
  if (typeof window.hideSubtleLoader === "function") window.hideSubtleLoader();
  if (!errBox) return;
  const heading = document.createElement("h3"), detail = document.createElement("p");
  heading.textContent = title; detail.textContent = message;
  errBox.replaceChildren(heading, detail);
  errBox.classList.remove("hidden");
  errBox.focus();
};

// ==========================================
// THE LOGIN ENGINE
// ==========================================
const handleOAuthLogin = async (provider, providerType, passwordLogin=null) => {
  if (!authReady||signingIn||continuing) return;
  if(auth.currentUser){showExistingSession();showError("Account already signed in","Use a different account before signing in again.");return;}
  signingIn = true;
  setLoginControls(true);
  document.getElementById("loginForm")?.setAttribute("aria-busy", "true");
  if (errBox) errBox.classList.add("hidden");

  // Utilize the global loader from adminerva-loader.js
  if (typeof window.showSubtleLoader === "function") {
    window.showSubtleLoader(passwordLogin?"Signing in…":"Connecting to Provider...");
  }

  try {
    if (providerType === "github") {
      provider.addScope("read:user");
      provider.addScope("user:email");
    }

    // The same verified account resolver handles every provider.
    if(passwordLogin){
      await setPersistence(auth,passwordLogin.remember?browserLocalPersistence:browserSessionPersistence);
      if(auth.currentUser)throw Error("Account changed. Use the existing session or sign out first.");
    }
    if(passwordLogin?.create&&!invitationEntry?.invitationId)throw Error("Open your original school invitation to create an account.");
    const result = passwordLogin?(passwordLogin.create?await createInvitedPasswordAccount({auth,entry:invitationEntry,email:passwordLogin.email,password:passwordLogin.password}):await signInWithEmailAndPassword(auth,passwordLogin.email,passwordLogin.password)):await signInWithPopup(auth, provider);
    if(passwordLogin)passwordLogin.password="";
    const email = result.user.email?.toLowerCase().trim();

    if (!email) {
      clearConnectionPreferences();
      await signOutWithPushCleanup();
      throw new Error("no-email");
    }
    if(!result.user.emailVerified){
      clearConnectionPreferences();
      for(const key of ["Adminerva_Role","Adminerva_Mock_Role","Adminerva_Impersonate"])localStorage.removeItem(key);
      if(passwordLogin?.create){
        let requested=false;
        try{if(auth.currentUser?.uid===result.user.uid){await sendEmailVerification(result.user);requested=true;}}catch{}
        showError("Account created — verify your email",requested?"A verification email was requested. Open the link, then choose Check verification below. No school access has been granted.":"Your account was created. Request verification below; do not create another account.");
      }else showError("Email verification required","You signed in to your existing account. Verify its email below to continue; no school access was granted.");
      return;
    }
    if(publicSchoolEntry){
      await getIdToken(result.user,true);
      if(auth.currentUser?.uid!==result.user.uid||!result.user.emailVerified)throw Error("Account verification changed. Sign in again.");
      if(openInvitationEntry(result.user))return;
    }
    activateConnectionOwner(result.user.uid);

    if (typeof window.showSubtleLoader === "function") {
      window.showSubtleLoader("Verifying Identity...");
    }

    // 2. VERIFY IDENTITY against Firestore Directory
    const access=await resolveAccountAccess(result.user),role=access.role;
    if(access.staffLookupUnavailable&&!hasVerifiedSchoolAccess(access))
      throw Error("Your account is signed in, but school access could not be checked. Check your connection and use Continue to retry.");
    const verifiedSchoolAccess=hasVerifiedSchoolAccess(access);
    const legacyEducator=Boolean(access.legacyRole||role==="admin");
    const isEducator=legacyEducator||access.schoolTeacher||access.schoolAdmin||access.platformAdmin;
    const requestedReturn=new URLSearchParams(location.search).get("returnTo")||"";
    const joiningSchool=/^join-school\.html(?:[?#]|$)/.test(requestedReturn);
    if(auth.currentUser?.uid!==result.user.uid)throw Error("account-changed");
    if(!legacyEducator)clearConnectionPreferences();
    if(access.demoReserved===true){
      // Do not create guest requests or legacy teacher/student profiles.
      localStorage.removeItem("Adminerva_Role");localStorage.removeItem("Adminerva_Mock_Role");
      location.replace(sessionDestination("",access,{uid:result.user.uid}));return;
    }
    let targetCollection = legacyEducator ? "teachers" : "students";

    if(!verifiedSchoolAccess&&!legacyEducator&&!joiningSchool&&
       (access.needsTeacherApproval||!access.students.length)){
      await ensureGuestRequest(result.user,access.needsTeacherApproval?"teacher":"guest");
      localStorage.setItem("Adminerva_Role","guest");localStorage.removeItem("Adminerva_Mock_Role");
      window.location.href="guest-home.html";return;
    }
    let profileDocs=legacyEducator?access.teachers:access.students;
    if(legacyEducator && !profileDocs.length){
      await setDoc(doc(db,"teachers",result.user.uid),{email,name:String(result.user.displayName||email).slice(0,120),uid:result.user.uid});
      profileDocs=[{id:result.user.uid}];
    }
    if(legacyEducator){
      if(!result.user.emailVerified||auth.currentUser?.uid!==result.user.uid)throw Error("account-changed");
      const ownProfile=profileDocs.find(profile=>String(profile.data?.()?.email||"").toLowerCase()===email);
      writeConnectionPreferences(result.user.uid,ownProfile?.data?.()||{});
    }

    if (!profileDocs.length && !verifiedSchoolAccess && !joiningSchool) {
      await signOutWithPushCleanup();
      throw new Error("unrecognized-email:" + email);
    }

    // 3. 🚀 THE FIX: DISTRIBUTE TOKEN TO ALL PROFILES
    // If they logged directly into GitHub, broadcast the fresh token to EVERY section they are enrolled in.
    if (providerType === "github") {
      const credential = GithubAuthProvider.credentialFromResult(result);
      if (credential?.accessToken) {
        if (typeof window.showSubtleLoader === "function") {
          window.showSubtleLoader("Syncing GitHub Credentials...");
        }

        const ghUsername =
          result._tokenResponse?.screenName ||
          result.user.reloadUserInfo?.screenName ||
          "";

        const updatePromises = profileDocs.map((docSnap) =>
          updateDoc(doc(db, targetCollection, docSnap.id), {
            githubToken: credential.accessToken,
            githubUsername: ghUsername,
          }),
        );

        await Promise.all(updatePromises);
        if(auth.currentUser?.uid!==result.user.uid)throw Error("account-changed");
        if(legacyEducator){
          const own=activateConnectionOwner(result.user.uid);
          writeConnectionPreferences(result.user.uid,{...own,githubToken:credential.accessToken});
        }
      }
    }

    // 4. ROUTE TO DASHBOARD
    if (typeof window.showSubtleLoader === "function") {
      window.showSubtleLoader("Preparing Workspace...");
    }

    localStorage.setItem("Adminerva_Role",cachedRoleForAccess(access));
    window.location.href = sessionDestination(new URLSearchParams(location.search).get("returnTo"),access,{uid:result.user.uid});
  } catch (error) {
    let errorTitle = "Login Failed";
    let errorMessage = String(error.message || "Please try signing in again.").replace("Firebase:", "").trim();

    if(passwordLogin?.create&&String(error.code||"").startsWith("auth/")){
      errorTitle="Could not create account";
      errorMessage=error.code==="auth/email-already-in-use"?"An account may already exist for this email. Sign in or use password recovery instead.":error.code==="auth/weak-password"?"Choose a stronger password.":error.code==="auth/operation-not-allowed"?"Password account creation is not available. Use your existing sign-in provider or contact your school.":error.code==="auth/too-many-requests"?"Too many attempts. Try again later.":"Account creation could not be confirmed. Check your connection and sign in with the account if it was created.";
    } else if(providerType==="password"&&String(error.code||"").startsWith("auth/")){
      errorMessage=error.code==="auth/network-request-failed"?"Check your connection and retry.":error.code==="auth/operation-not-allowed"?"Password sign-in is not enabled yet. Use your existing provider.":error.code==="auth/too-many-requests"?"Too many attempts. Try again later.":"Could not sign in. Check your email and password, or use password recovery.";
    } else if (error.message === "teacher-approval-required") {
      errorTitle="Teacher approval required";
      errorMessage="Your teacher profile exists, but staff access is not active. Ask an administrator to authorize your verified email in Teacher Accounts. A directory entry alone does not grant staff permissions.";
    } else if (error.message === "no-email") {
      errorMessage =
        "Your GitHub account does not expose a public email. Please sign in with Google.";
    } else if (String(error.message||"").startsWith("unrecognized-email:")) {
      errorTitle = "Access Denied";
      const failedEmail = error.message.split(":")[1];
      errorMessage = `Your email (${failedEmail}) is not recognized. Your GitHub email might differ from your school record. Try Continue with Google using your school email.`;
    } else if (error.code === "auth/popup-blocked") {
      errorMessage =
        "The sign-in window was blocked. Allow popups for Adminerva using the browser address bar, then try again.";
    } else if (error.code === "auth/popup-closed-by-user") {
      errorMessage =
        "The login window was closed before finishing. Please try again.";
    } else if (error.code === "auth/account-exists-with-different-credential") {
      errorMessage =
        "You already registered this account using Google. Please click 'Continue with Google'.";
    } else if (error.code === "auth/network-request-failed") {
      errorMessage =
        "Network error. Please check your internet connection and try again.";
    }

    showError(errorTitle, errorMessage);
    showExistingSession();
  } finally {
    signingIn = false;
    if(passwordLogin)passwordLogin.password="";
    showExistingSession();
    document.getElementById("loginForm")?.removeAttribute("aria-busy");
  }
};

// ==========================================
// EVENT LISTENERS
// ==========================================
document.addEventListener("DOMContentLoaded", async () => {
  document.getElementById("loginContinueBtn").addEventListener("click",()=>void continueWorkspace());
  document.getElementById("loginSendVerification").addEventListener("click",()=>void verifyLoginEmail("send"));
  document.getElementById("loginCheckVerification").addEventListener("click",()=>void verifyLoginEmail("check"));
  setLoginControls(true);
  document.getElementById("loginSwitchBtn").addEventListener("click",async()=>{
    if(!authReady||signingIn||continuing)return;
    signingIn=true;setLoginControls(true);
    try{clearConnectionPreferences();await signOutWithPushCleanup();for(const key of ["Adminerva_Role","Adminerva_Mock_Role","Adminerva_Impersonate"])localStorage.removeItem(key);const params=new URLSearchParams(location.search),next=new URLSearchParams({switch:"1"});if(params.has("returnTo"))next.set("returnTo",params.get("returnTo"));location.replace("login.html?"+next);}
    catch{showError("Couldn’t switch accounts","Please retry signing out before choosing another account.");}
    finally{signingIn=false;showExistingSession();}
  });
  const urlParams = new URLSearchParams(window.location.search);
  if(urlParams.get("error")==="verified-email-required")showError("Verified email required","Sign in to your existing account to verify its email before accessing school records.");
  if(urlParams.get("error")==="teacher-approval-required")showError("Teacher approval required","Ask an administrator to activate your verified email in Teacher Accounts. Your teacher directory profile is preserved.");
  if(urlParams.get("error")==="account-changed")showError("Account changed","Sign in with the account you want to use. Your saved work stays with its original account.");
  if(urlParams.get("error")==="server")showError("Could not check your access","Check your connection and try signing in again. If it keeps happening, contact your school administrator.");
  if (urlParams.get("error") === "unauthorized") {
    showError("Session Expired", "Please sign in again to continue.");
    window.history.replaceState({}, document.title, window.location.pathname);
  }

  const passwordForm=document.getElementById("passwordLoginForm"),emailField=document.getElementById("passwordLoginEmail"),passwordField=document.getElementById("passwordLoginPassword"),resetStatus=document.getElementById("passwordResetStatus");
  passwordForm.addEventListener("submit",event=>{
    event.preventDefault();if(!authReady||signingIn||continuing||auth.currentUser)return;
    const credentials={email:emailField.value.trim(),password:passwordField.value,remember:document.getElementById("passwordRemember").checked};
    passwordField.value="";resetStatus.textContent="";
    void handleOAuthLogin(null,"password",credentials);
  });
  const createButton=document.getElementById("invitationCreateAccountBtn");
  createButton.hidden=!invitationEntry?.invitationId;
  if(invitationEntry?.invitationId){
    document.getElementById("loginInvitationHint").hidden=false;
    createButton.addEventListener("click",()=>{
      if(!authReady||signingIn||continuing||auth.currentUser)return;
      if(!passwordForm.reportValidity())return;
      if(passwordField.value.length<8){resetStatus.textContent="Choose a new password with at least 8 characters.";passwordField.focus();return;}
      const credentials={email:emailField.value.trim(),password:passwordField.value,remember:document.getElementById("passwordRemember").checked,create:true};
      passwordField.value="";resetStatus.textContent="";
      void handleOAuthLogin(null,"password",credentials);
    });
  }
  document.getElementById("passwordResetBtn").addEventListener("click",async()=>{
    if(!authReady||signingIn||continuing||auth.currentUser)return;
    if(!emailField.value.trim()||!emailField.checkValidity()){emailField.focus();resetStatus.textContent="Enter your account email first.";return;}
    signingIn=true;setLoginControls(true);resetStatus.textContent="Requesting password recovery…";
    const generic="If password recovery is available for this address, check your inbox and spam folder.";
    try{await sendPasswordResetEmail(auth,emailField.value.trim());resetStatus.textContent=generic;}
    catch(error){resetStatus.textContent=error.code==="auth/network-request-failed"?"Check your connection and retry.":error.code==="auth/operation-not-allowed"?"Password recovery is not available yet. Use your existing provider.":error.code==="auth/too-many-requests"?"Too many requests. Try again later.":generic;}
    finally{signingIn=false;showExistingSession();}
  });
  const googleBtn = document.getElementById("googleLoginBtn");
  if (googleBtn) {
    googleBtn.addEventListener("click", () =>
      handleOAuthLogin(new GoogleAuthProvider(), "google"),
    );
  }

  const githubBtn = document.getElementById("githubLoginBtn");
  if (githubBtn) {
    githubBtn.addEventListener("click", () =>
      handleOAuthLogin(new GithubAuthProvider(), "github"),
    );
  }
  try{await auth.authStateReady();authReady=true;showExistingSession();if(auth.currentUser&&!urlParams.has("switch"))await continueWorkspace();}
  catch{showError("Couldn’t restore your session","Check your connection and reload this page before signing in.");}
});
