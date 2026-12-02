import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
export function installSchoolJavaRollout({app,auth}){
 const $=id=>document.getElementById("rtl-rollout-"+id),api=httpsCallable(getFunctions(app,"asia-southeast1"),"studioBrowserJavaRollout");
 let rows=[],epoch=0,busy=false;
 const state=()=>rows.find(s=>s.schoolId===$("school").value);
 const buttons=()=>{$("enable").disabled=busy||!state()||!$("confirm").checked||!$("reference").value.trim();$("disable").disabled=busy||!state()?.enabled;};
 function render(){const row=state();$("reference").value=row?.confirmationReference||"";$("confirm").checked=false;$("assessment").checked=row?.allowGeneralAssessments===true;$("status").textContent=row?(row.enabled?"Enabled for this school":"Disabled for this school"):"No eligible school";buttons();}
 function reset(){epoch++;rows=[];busy=false;$("school").replaceChildren();render();}
 async function load(){const turn=++epoch,uid=auth.currentUser?.uid,selected=$("school").value;busy=true;buttons();try{const data=(await api({action:"list"})).data;if(turn!==epoch||auth.currentUser?.uid!==uid)return;rows=data.schools||[];$("school").replaceChildren();for(const row of rows){const opt=document.createElement("option");opt.value=row.schoolId;opt.textContent=row.name;$("school").append(opt);}if(rows.some(r=>r.schoolId===selected))$("school").value=selected;render();}catch{if(turn===epoch)$("status").textContent="School rollout settings unavailable.";}finally{if(turn===epoch){busy=false;buttons();}}}
 async function save(enabled){if(busy||!state())return;const turn=epoch,schoolId=state().schoolId;busy=true;buttons();try{await api({action:"set",schoolId,enabled,confirmed:$("confirm").checked,confirmationReference:$("reference").value.trim(),allowGeneralAssessments:$("assessment").checked});if(turn===epoch)await load();}catch(error){if(turn===epoch)$("status").textContent=String(error?.message||"Settings not saved");}finally{if(turn===epoch){busy=false;buttons();}}}
 $("school").addEventListener("change",render);$("reference").addEventListener("input",buttons);$("confirm").addEventListener("change",buttons);$("form").addEventListener("submit",e=>{e.preventDefault();void save(true);});$("disable").addEventListener("click",()=>void save(false));return {load,reset};
}
