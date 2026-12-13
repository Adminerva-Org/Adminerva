/** Strictly validate the public random pairing reference. No token belongs in a URL. */
export function validFlowId(flowId){
 return typeof flowId==="string"&&/^[A-Za-z0-9_-]{43}$/.test(flowId);
}

/** Fresh provider verification must still belong to the exact displayed account. */
export function recentProviderAuth(authTime,now=Date.now()){
 const at=Date.parse(authTime);
 return Number.isFinite(now)&&Number.isFinite(at)&&at<=now+30000&&now-at<4*60*1000;
}
export function currentApprovalProof({user,currentUser,proof,now=Date.now()}={}){
 return Boolean(user?.uid&&user.emailVerified===true&&typeof user.email==="string"&&user.email&&
  currentUser?.uid===user.uid&&currentUser.emailVerified===true&&currentUser.email===user.email&&
  proof?.uid===user.uid&&proof.email===user.email&&Number.isFinite(proof.verifiedAt)&&
  now>=proof.verifiedAt&&now-proof.verifiedAt<4*60*1000);
}
