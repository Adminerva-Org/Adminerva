/** Internal pages inherit the existing role Home device preference.
 * This is presentation-only; never use it for authorization or role detection.
 */
const role=document.body?.dataset.workspaceExperienceRole;
const allowed=new Set(['student','teacher','admin','platform']);
if(allowed.has(role)){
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
