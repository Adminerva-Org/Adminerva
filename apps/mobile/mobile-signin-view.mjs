/** Accessible pilot sign-in component, mounted only by the future native host.
 * The public preview never loads this component. No token or verifier is rendered.
 */
import {createMobileSignInController,attachMobilePairingLifecycle} from "./mobile-signin-controller.mjs";
export function mobileSignInPresentation(status){
 const {state,reason}=status;
 const startErrors={
  "service-not-ready":"Native sign-in is not enabled or configured for this service yet. Use Adminerva in your browser or contact your administrator. Reinstalling will not fix this.",
  "rate-limited":"Too many sign-in requests. Try again later; repeatedly pressing Sign in will not help.",
  "service-unavailable":"The sign-in service is temporarily unavailable. Use Adminerva in your browser or try again later.",
  "request-timeout":"The sign-in service did not respond in time. Check your connection and try again.",
  "network-error":"Could not reach the sign-in service. Check your connection or use Adminerva in your browser."
 };
 const messages={
  idle:"Sign in with your existing Adminerva account. If the app closed unexpectedly, use the same account and school to recover saved device drafts; confirm cloud saving before continuing.",
  starting:"Preparing secure sign-in…",
  waiting:reason==="browser-unavailable"?"Could not open your browser. Try again.":reason==="connection-unavailable"?"Connection unavailable. Check again when online.":"Enter this code in your browser, then return to Adminerva.",
  opening:"Opening your browser…",
  checking:"Checking authorization…",
  admitting:"Opening your school workspace…",
  connected:"Account connected.",
  canceling:"Canceling sign-in…",
  canceled:"Sign-in canceled. You can start again.",
  expired:"This code has expired. Start again.",
  unavailable:"Authorization is unavailable. Start again.",
  error:reason==="workspace-recovery"?"The school workspace stopped unexpectedly. Sign in again with the same account and school to recover any saved device drafts. Confirm cloud saving before continuing.":reason==="connection-unavailable"?"You are offline. Reconnect to the internet, then sign in again.":(Object.hasOwn(startErrors,reason)?startErrors[reason]:"Sign-in could not finish. Start again."),
  locked:"The previous session could not be cleared. Contact your administrator before signing in again."
 };
 return {message:messages[state]||messages.error,
  code:["waiting","opening","checking"].includes(state)&&/^\d{8}$/.test(status.code||"")?status.code:null,
  canStart:["idle","canceled","expired","unavailable","error"].includes(state),
  canOpen:state==="waiting",canCheck:state==="waiting",
  canCancel:["starting","waiting","opening","checking","admitting"].includes(state)};
}
export async function mountMobileSignIn(root,{app,observeSessionEnded,...adapters}){
 if(!root||typeof root.querySelector!=="function")throw Error("Missing sign-in container");
 root.innerHTML='<section aria-labelledby="mobile-signin-heading"><h1 id="mobile-signin-heading">School sign-in</h1><p data-status role="status" aria-live="polite"></p><div data-code-region hidden><p>Authorization code</p><output data-code aria-label="Eight-digit authorization code" style="font-size:1.75rem;letter-spacing:.16em;font-variant-numeric:tabular-nums;overflow-wrap:anywhere"></output></div><div style="display:grid;gap:.6rem"><button type="button" data-start style="min-height:44px">Sign in</button><button type="button" data-open style="min-height:44px" hidden>Open browser</button><button type="button" data-check style="min-height:44px" hidden>Check authorization</button><button type="button" data-cancel style="min-height:44px" hidden>Cancel</button></div></section>';
 const find=name=>root.querySelector("[data-"+name+"]");
 function render(status){
  const view=mobileSignInPresentation(status);
  find("status").textContent=view.message;
  find("code").textContent=view.code||"";
  find("code-region").hidden=!view.code;
  for(const [name,show] of [["start",view.canStart],["open",view.canOpen],["check",view.canCheck],["cancel",view.canCancel]])find(name).hidden=!show;
 }
 const controller=createMobileSignInController({...adapters,onChange:render});
 const detach=await attachMobilePairingLifecycle(controller,app);
 const detachEnded=typeof observeSessionEnded==="function"?await observeSessionEnded(event=>controller.nativeSessionEnded(event)):null;
 const handlers=[["start",controller.start],["open",controller.openAuthorization],["check",controller.check],["cancel",controller.cancel]].map(([name,action])=>{
  const element=find(name),handler=()=>{void action().catch(()=>{});};
  element.addEventListener("click",handler);
  return ()=>element.removeEventListener("click",handler);
 });
 render(controller.getStatus());
 return {controller,async dispose(){for(const remove of handlers)remove();await detach();await detachEnded?.();await controller.cancel();root.replaceChildren();}};
}
