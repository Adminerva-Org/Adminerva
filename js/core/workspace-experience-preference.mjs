/** Internal workspaces inherit their existing role Home device preference.
 * Presentation only; never used for authorization or role detection.
 */
const allowed=new Set(['student','teacher','admin','platform','guest']);
export function mountWorkspaceExperiencePreference(role){
  if(!allowed.has(role))return;
  const key='adminerva:experience-mode:'+role;
  const sync=()=>{
    let mode='full';
    try{if(localStorage.getItem(key)==='quick')mode='quick';}catch{}
    document.documentElement.dataset.adminervaExperience=mode;
  };
  sync();
  window.addEventListener('pageshow',sync);
  window.addEventListener('storage',event=>{if(event.key===key||event.key===null)sync();});
}
mountWorkspaceExperiencePreference(document.body?.dataset.workspaceExperienceRole);
