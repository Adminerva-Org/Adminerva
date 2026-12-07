/** Historical reports are not a second mandatory class-results load. */
const panel=document.getElementById("earlierClassResults");
const nav=document.getElementById("adminerva-nav");
let requested=false,initialized=false;
function update(){
  const role=nav?.dataset.verifiedRole;
  // These reports use legacy staff authorization; the existing Firestore rules
  // remain authoritative. A V4-only account must not start legacy queries.
  const eligible=Boolean(role&&["teacher","schooladmin","superadmin","platformowner"].includes(role)&&nav.dataset.v4OnlyTeacher!=="true");
  panel.hidden=!eligible;
  if(eligible&&!initialized){
    initialized=true;
    if(nav.dataset.schoolTeacher!=="true"){panel.open=true;document.getElementById("verifiedTeacherAnalytics").hidden=true;}
  }
  if(eligible&&panel.open&&!requested){
    requested=true;
    import("./teacher-analytics.mjs?v=20261205-monitoring").catch(()=>{
      requested=false;
      document.getElementById("academic-status").textContent="Earlier results could not load. Close and reopen this section to retry.";
    });
  }
}
if(panel&&nav){
  panel.addEventListener("toggle",update);
  document.addEventListener("adminerva:role-ready",update);
  update();
}
