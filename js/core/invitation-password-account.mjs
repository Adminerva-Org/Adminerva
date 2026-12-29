import {createUserWithEmailAndPassword} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-auth.js";
import {invitationEntryDestination} from "./session-destination-v4-pilot.mjs?v=20261229-invite-entry";
// Explicit recipient action. Invitation URL is a UX gate, not authorization;
// verified-email invitation acceptance is the separate school access boundary.
export async function createInvitedPasswordAccount({auth,entry,email,password}){
  const exact=invitationEntryDestination(entry?.destination);
  if(!exact?.invitationId||exact.invitationId!==entry.invitationId||exact.schoolId!==entry.schoolId||auth.currentUser)
    throw Error("Open the original invitation and sign out of the existing account first.");
  if(typeof email!=="string"||!email.trim()||typeof password!=="string"||password.length<8)throw Error("Enter your invited email and a new password.");
  return createUserWithEmailAndPassword(auth,email.trim(),password);
}
