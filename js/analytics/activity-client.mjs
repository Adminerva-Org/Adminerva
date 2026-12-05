import {resolveStaffRole} from "../core/staff-session.mjs?v=1.3.0";
/** Opt-in activity client; never records text, URLs, selectors, code, credentials or anonymous visitors. */
import {auth, db} from "../core/firebase-core.js?v=1.3.0";
import {onAuthStateChanged} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-auth.js";
import {doc, getDocFromServer, setDoc, addDoc, collection, getDocs, query, where, serverTimestamp, Timestamp} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-firestore.js";
import {pageForPath, safeStep, activeInterval, diagnosticPayload} from "./activity-model.mjs?v=1.3.0";

const page = pageForPath(location.pathname);
let owner = null, profile = null, steps = [], diagnostics = false, generation = 0;
let previous = performance.now(), lastInput = previous, seconds = 0, writes = 0;
let wasVisible = !document.hidden, wasFocused = document.hasFocus();
let sessionId = crypto.randomUUID();
let collectionPaused=false, preferenceTurn=0, preferenceTimer=null, preferenceAttempts=0, preferenceSaving=false, pageOpenAttempted=false;
const listeners = new Set();
let preferencesState = {uid:null, ready:false};
function broadcast(ready, error = false) {
  preferencesState = {uid:owner?.uid || null, ready, error, enabled:profile?.enabled === true, collectionPaused, diagnostics, promptDismissed:profile?.promptDismissed === true};
  for (const listener of listeners) listener(preferencesState);
}
export function watchPreferences(listener) {
  listeners.add(listener);
  listener(preferencesState);
  return () => listeners.delete(listener);
}
const status = () => document.getElementById("activity-status");
function notify(message) { if (status()) status().textContent = message; }
function preferenceKey(uid) { return "Adminerva_Diagnostics_" + uid; }
function tick() {
  const now = performance.now();
  if(profile?.enabled===true&&!collectionPaused&&!preferenceSaving&&navigator.onLine!==false)seconds += activeInterval({previous, now, lastInput, visible:wasVisible && !document.hidden, focused:wasFocused && document.hasFocus()});else seconds=0;
  previous = now;
  wasVisible = !document.hidden; wasFocused = document.hasFocus();
}
async function send(action, activeSeconds = 0) {
  if (!owner || auth.currentUser?.uid!==owner.uid || !profile?.enabled || collectionPaused || preferenceSaving || navigator.onLine===false || writes >= 120) return;
  const user = owner, epoch = generation, turn=preferenceTurn;
  writes++;
  try {
    await addDoc(collection(db, "activity_events"), {ownerUid:user.uid, studentId:profile.studentId, sessionId, page, action, activeSeconds, createdAt:serverTimestamp(), expiresAt:Timestamp.fromMillis(Date.now() + 30 * 86400000)});
  } catch(error) {
    if(generation!==epoch||turn!==preferenceTurn||auth.currentUser?.uid!==user.uid)return;
    collectionPaused=true;seconds=0;
    // Keep the saved preference intact. Do not retry an ambiguous event write.
    broadcast(true);
    notify("Activity collection paused; your saved choice is unchanged. Your work is unaffected.");
    if(transientPreferenceError(error))schedulePreferenceRead(user,epoch,turn);
  }
}
function transientPreferenceError(error){return /^(unavailable|deadline-exceeded|aborted|internal|resource-exhausted|unknown)$/.test(String(error?.code||"").replace(/^firestore\//,""));}
function clearPreferenceTimer(){clearTimeout(preferenceTimer);preferenceTimer=null;}
function schedulePreferenceRead(user,epoch,turn){
  if(preferenceTimer!==null||preferenceAttempts>=3||preferenceSaving)return;
  const delay=60000*2**preferenceAttempts++;
  preferenceTimer=setTimeout(()=>{preferenceTimer=null;void readPreference(user,epoch,turn);},delay);
}
function observePageOpen(){
  if(pageOpenAttempted||!profile?.enabled||collectionPaused||preferenceSaving||navigator.onLine===false)return;
  pageOpenAttempted=true;recordAction("page-open");
}
async function readPreference(user,epoch,turn){
  const current=()=>generation===epoch&&preferenceTurn===turn&&auth.currentUser?.uid===user.uid&&!preferenceSaving;
  if(!current())return;
  if(navigator.onLine===false){schedulePreferenceRead(user,epoch,turn);return;}
  try{
    const snapshot=await getDocFromServer(doc(db,"activity_preferences",user.uid));
    if(!current())return;
    profile=snapshot.exists()?snapshot.data():null;
    collectionPaused=false;preferenceAttempts=0;
    seconds=0;previous=lastInput=performance.now();
    broadcast(true);
    document.dispatchEvent(new CustomEvent("adminerva-activity-preferences",{detail:{enabled:profile?.enabled===true,diagnostics}}));
    observePageOpen();
  }catch(error){
    if(!current())return;
    collectionPaused=true;seconds=0;broadcast(Boolean(profile),!profile);
    if(transientPreferenceError(error))schedulePreferenceRead(user,epoch,turn);
  }
}
export function recordAction(action) {
  const step = safeStep(page, action);
  if (!step || !owner) return;
  if (diagnostics) steps = [...steps, step].slice(-20);
  if (action !== "active-time") void send(action);
}
export function getDiagnosticSteps() { return diagnostics ? diagnosticPayload(steps) : {pages:[], actions:[]}; }
export async function savePreferences(enabled, keepDiagnostics, promptDismissed = profile?.promptDismissed === true) {
  if (!owner || !preferencesState.ready || preferenceSaving || navigator.onLine===false) throw Error("Load your signed-in preferences while connected before changing them.");
  const user = owner, epoch = generation, turn=++preferenceTurn;
  clearPreferenceTimer();preferenceSaving=true;seconds=0;
  try {
  let studentId = "";
  const email = (user.email || "").toLowerCase();
  if (!await resolveStaffRole(user)) {
    const access=await getDocFromServer(doc(db,"student_access",user.uid)).catch(()=>null);
    const projected=access?.exists()?access.data()?.studentIds:[];
    studentId=Array.isArray(projected)&&projected.length?String(projected[0]||""):"";
    if(!studentId){
      const matches = await getDocs(query(collection(db, "students"), where("email", "==", email)));
      if (matches.empty) throw Error("A linked student profile is required.");
      studentId = matches.docs[0].id;
    }
  }
  if (generation !== epoch) throw Error("Account changed. Try again.");
  await setDoc(doc(db, "activity_preferences", user.uid), {ownerUid:user.uid, studentId, enabled:enabled === true, promptDismissed:promptDismissed === true, updatedAt:serverTimestamp()});
  if (generation !== epoch || turn!==preferenceTurn) return;
  profile = {studentId, enabled:enabled === true, promptDismissed:promptDismissed === true}; diagnostics = keepDiagnostics === true;
  collectionPaused=false;preferenceAttempts=0;
  try { localStorage.setItem(preferenceKey(user.uid), String(diagnostics)); } catch {}
  if (!diagnostics) steps = [];
  seconds = 0; previous = lastInput = performance.now();
  notify("Preferences saved. Sharing is optional; stopping does not delete previously shared records. Contact your administrator for deletion.");
  broadcast(true);
  } catch(error) {
    // An unconfirmed preference write must not resume activity collection.
    if(generation===epoch&&turn===preferenceTurn){collectionPaused=true;seconds=0;broadcast(true);}
    throw error;
  } finally {
    if(generation===epoch&&turn===preferenceTurn){preferenceSaving=false;observePageOpen();}
  }
}
onAuthStateChanged(auth,user=>{
  generation++;const epoch=generation,turn=++preferenceTurn;
  clearPreferenceTimer();preferenceAttempts=0;preferenceSaving=false;collectionPaused=false;pageOpenAttempted=false;sessionId=crypto.randomUUID();
  owner=user;profile=null;steps=[];seconds=0;writes=0;diagnostics=false;
  previous=lastInput=performance.now();
  broadcast(false);
  if(!user)return;
  try{diagnostics=localStorage.getItem(preferenceKey(user.uid))==="true";}catch{}
  void readPreference(user,epoch,turn);
});
window.addEventListener("online",()=>{
  if(!owner||preferenceSaving||preferenceTimer!==null)return;
  if(preferencesState.ready){observePageOpen();return;}
  preferenceAttempts=0;void readPreference(owner,generation,++preferenceTurn);
});
for (const type of ["pointerdown", "keydown", "touchstart"]) document.addEventListener(type, event => { if (event.isTrusted) { tick(); lastInput = performance.now(); } }, {passive:true});
window.addEventListener("offline",()=>{seconds=0;previous=lastInput=performance.now();});
for (const type of ["focus", "blur"]) window.addEventListener(type, tick);
document.addEventListener("visibilitychange", tick);
setInterval(() => {
  tick(); const activeSeconds = Math.min(60, Math.floor(seconds)); seconds -= activeSeconds;
  if (activeSeconds > 0) void send("active-time", activeSeconds);
}, 30000);
window.addEventListener("pagehide", () => { tick(); seconds = 0; steps = []; });
window.adminervaActivity = {record:recordAction, diagnostics:getDiagnosticSteps};
const actionButtons = {runBtn:"run", xmlRender:"run", manualReviewAnalyze:"evaluate", manualReviewSave:"save", evidenceSubmit:"submit", evidenceWithdraw:"withdraw", xmlSave:"save"};
document.addEventListener("click", event => {
  const button = event.target.closest?.("button");
  if (!event.isTrusted || !button || button.disabled || !actionButtons[button.id]) return;
  recordAction(actionButtons[button.id]);
}, true);
