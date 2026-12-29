// A local retry journal, never an authorization grant or assessment store.
// Contains no questions, answer keys, student records or grades.
const sources=new Set(["text","link","studio","github","multiple_choice","identification","matching","multiple_answer"]);
const validId=(v,max=330)=>typeof v==="string"&&v.length>0&&v.length<=max&&!/[\/\u0000-\u001f]/.test(v);
function journalKey({uid,schoolId,blueprintId}){
 if(!validId(uid,128)||!validId(schoolId,64)||!validId(blueprintId,128))throw Error("A verified deployment scope is required.");
 return "adminerva:assessment-deployment:v1:"+JSON.stringify([uid,schoolId,blueprintId]);
}
function validate(row,scope){
 const s=row?.settings;
 if(row?.version!==1||row.uid!==scope.uid||row.schoolId!==scope.schoolId||s?.blueprintId!==scope.blueprintId||
    !Number.isInteger(s.expectedBlueprintRevision)||s.expectedBlueprintRevision<1||!sources.has(s.submissionSource)||
    typeof s.opensAt!=="string"||typeof s.dueAt!=="string"||!Number.isFinite(Date.parse(s.opensAt))||
    !Number.isFinite(Date.parse(s.dueAt))||Date.parse(s.dueAt)<=Date.parse(s.opensAt)||
    typeof s.allowLateSubmissions!=="boolean"||typeof s.manualOpenRequired!=="boolean"||
    (s.manualOpenRequired&&s.submissionSource!=="studio")||
    !Array.isArray(row.entries)||row.entries.length<1||row.entries.length>20||
    row.entries.some(e=>!validId(e.offeringId)||!validId(e.requestKey,100)||typeof e.confirmed!=="boolean")||
    new Set(row.entries.map(e=>e.offeringId)).size!==row.entries.length||
    new Set(row.entries.map(e=>e.requestKey)).size!==row.entries.length)throw Error("The stored deployment recovery record is invalid. Do not repeat uncertain deployments before reviewing the class list.");
 return {version:1,uid:row.uid,schoolId:row.schoolId,settings:{blueprintId:s.blueprintId,expectedBlueprintRevision:s.expectedBlueprintRevision,submissionSource:s.submissionSource,opensAt:s.opensAt,dueAt:s.dueAt,allowLateSubmissions:s.allowLateSubmissions,manualOpenRequired:s.manualOpenRequired},entries:row.entries.map(e=>({offeringId:e.offeringId,requestKey:e.requestKey,confirmed:e.confirmed}))};
}
const identity=row=>JSON.stringify([row.settings,row.entries.map(e=>[e.offeringId,e.requestKey])]);
export function readDeploymentRecovery(storage,scope){
 const raw=storage.getItem(journalKey(scope));if(raw===null)return null;
 if(raw.length>32000)throw Error("The deployment recovery record exceeds its limit.");
 return validate(JSON.parse(raw),scope);
}
export function writeDeploymentRecovery(storage,scope,record){
 const next=validate(record,scope),prior=readDeploymentRecovery(storage,scope);
 if(prior&&identity(prior)!==identity(next))throw Error("Another unfinished deployment exists for this assessment. Reopen it before starting another.");
 if(prior)next.entries.forEach((entry,i)=>{entry.confirmed=entry.confirmed||prior.entries[i].confirmed;});
 storage.setItem(journalKey(scope),JSON.stringify(next));
 return next;
}
export function clearDeploymentRecovery(storage,scope,record){
 const prior=readDeploymentRecovery(storage,scope);
 if(prior&&identity(prior)!==identity(validate(record,scope)))throw Error("A different deployment recovery record exists.");
 storage.removeItem(journalKey(scope));
}
