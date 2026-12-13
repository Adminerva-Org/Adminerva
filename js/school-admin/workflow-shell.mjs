const items=[
  {key:"overview",label:"Overview",href:"school-admin.html",group:"setup"},
  {key:"profile",label:"Profile",href:"school-profile.html",group:"setup"},
  {key:"academics",label:"Academics",href:"school-academic-configuration.html",group:"setup"},
  {key:"people",label:"People",href:"people-access.html",group:"setup"},
  {key:"classes",label:"Classes",href:"school-classes.html",group:"operate"},
  {key:"enrollment",label:"Enrollment",href:"school-enrollment.html",group:"operate"},
  {key:"student-records",label:"Student Records",href:"school-student-records.html",group:"operate"},
  {key:"grading",label:"Grading",href:"school-grading-schemes.html",group:"operate"},
  {key:"attendance",label:"Attendance",href:"school-attendance.html",group:"monitor"},
  {key:"records",label:"Records",href:"school-class-records.html",group:"monitor"}
];
const aliases={
  "school-admin.html":"overview",
  "school-profile.html":"profile",
  "school-academic-configuration.html":"academics",
  "school-academic-structure.html":"academics",
  "people-access.html":"people",
  "school-classes.html":"classes",
  "school-enrollment.html":"enrollment",
  "school-student-records.html":"student-records",
  "school-grading-schemes.html":"grading",
  "school-attendance.html":"attendance",
  "school-class-records.html":"records"
};
// The picker supplies verified display context; links never grant server access.
let context=null;
export function workflowItemsFor(verified){
  const roles=Array.isArray(verified?.roles)?verified.roles:[];
  if(typeof verified?.schoolId!=="string"||!/^[a-z][a-z0-9-]{1,63}$/.test(verified.schoolId))return [];
  const registrarOnly=roles.includes("registrar")&&!roles.includes("school_admin");
  if(!roles.includes("school_admin")&&!registrarOnly)return [];
  const visible=registrarOnly?items.filter(item=>["enrollment","student-records"].includes(item.key)):items;
  return visible.map(item=>({
    ...item,
    href:contextualHref(!registrarOnly&&verified.enrollmentMode==="compatibility"&&item.key==="enrollment"
      ?"people-access.html#classes":item.href,verified.schoolId)
  }));
}
function contextualHref(href,schoolId){
  const target=new URL(href,"https://adminerva.invalid/");
  target.searchParams.set("schoolId",schoolId);
  return target.pathname.split("/").pop()+target.search+target.hash;
}
function render(){
  document.querySelector("[data-school-admin-workflow]")?.remove();
  const anchor=document.getElementById("adminerva-nav");if(!anchor)return;
  const visible=workflowItemsFor(context);if(!visible.length)return;
  const roles=context.roles,registrarOnly=roles.includes("registrar")&&!roles.includes("school_admin");
  const file=location.pathname.split("/").pop()||"school-admin.html";
  const active=!registrarOnly&&context.enrollmentMode==="compatibility"&&file==="people-access.html"&&location.hash==="#classes"
    ?"enrollment":aliases[file]||"overview";
  const shell=document.createElement("div");shell.className="saw-shell";shell.dataset.schoolAdminWorkflow="";
  const nav=document.createElement("nav");nav.className="saw-nav";
  nav.setAttribute("aria-label",registrarOnly?"Registrar workflow":"School administration workflow");
  const head=document.createElement("div");head.className="saw-head";
  const title=document.createElement("strong");title.textContent=registrarOnly?"Registrar workflow":"School administration workflow";
  const hint=document.createElement("span");hint.textContent=registrarOnly?"Enrollment → Student Records":"Set up → operate → monitor";
  head.append(title,hint);
  const list=document.createElement("div");list.className="saw-list";
  let lastGroup="";
  visible.forEach((item,index)=>{
    if(lastGroup&&lastGroup!==item.group){const divider=document.createElement("span");divider.className="saw-divider";divider.setAttribute("aria-hidden","true");list.append(divider);}
    lastGroup=item.group;
    const link=document.createElement("a");link.className="saw-step";link.href=item.href;
    if(item.key===active)link.setAttribute("aria-current","page");
    const num=document.createElement("span");num.className="saw-number";num.textContent=String(index+1);
    const label=document.createElement("span");label.textContent=item.label;
    link.append(num,label);list.append(link);
  });
  nav.append(head,list);shell.append(nav);anchor.insertAdjacentElement("afterend",shell);
  // Reveal the active route horizontally without scrolling the document on mount.
  const selected=list.querySelector('[aria-current="page"]');
  if(selected&&list.clientWidth>0&&list.scrollWidth>list.clientWidth){
    const viewport=list.getBoundingClientRect(),item=selected.getBoundingClientRect();
    list.scrollLeft+=item.left-viewport.left-(viewport.width-item.width)/2;
  }
}
function mount(){
  // Recover a picker result emitted before this deferred module loaded.
  try{context=JSON.parse(document.documentElement.dataset.adminervaSchoolContext||"null");}catch{context=null;}
  if(!document.documentElement.dataset.adminervaSchoolRoles)context=null;
  render();
}
if(typeof document!=="undefined"){
  document.addEventListener("adminerva:school-ready",event=>{context=event.detail||null;render();});
  // The existing picker removes verified roles immediately when a lease is invalidated.
  new MutationObserver(()=>{
    if(!document.documentElement.dataset.adminervaSchoolRoles){context=null;render();}
  }).observe(document.documentElement,{attributes:true,attributeFilter:["data-adminerva-school-roles"]});
  window.addEventListener("hashchange",render);
  window.addEventListener("adminerva:directory-tab-changed",render);
  if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",()=>{if(context)render();else mount();},{once:true});else mount();
}
