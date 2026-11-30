/** Read the existing Student Home preference. No separate preference,
 * control, auth decision or navigation handler is introduced. */
const key='adminerva:experience-mode:student';
function syncStudentExperience(){
  let mode='full';
  try{if(localStorage.getItem(key)==='quick')mode='quick';}catch{}
  document.documentElement.dataset.adminervaExperience=mode;
}
syncStudentExperience();
window.addEventListener('pageshow',syncStudentExperience);
window.addEventListener('storage',event=>{if(event.key===key||event.key===null)syncStudentExperience();});
