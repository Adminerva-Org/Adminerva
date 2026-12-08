const items=[
  {key:"overview",label:"Overview",href:"school-admin.html",group:"setup"},
  {key:"profile",label:"Profile",href:"school-profile.html",group:"setup"},
  {key:"academics",label:"Academics",href:"school-academic-configuration.html",group:"setup"},
  {key:"people",label:"People",href:"people-access.html",group:"setup"},
  {key:"classes",label:"Classes",href:"school-classes.html",group:"operate"},
  {key:"enrollment",label:"Enrollment",href:"school-enrollment.html",group:"operate"},
  {key:"student-records",label:"Student Records",href:"school-student-records.html",group:"operate"},
  {key:"finance",label:"Finance",href:"school-finance.html",group:"operate"},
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
  "school-finance.html":"finance",
  "school-grading-schemes.html":"grading",
  "school-attendance.html":"attendance",
  "school-class-records.html":"records"
};
function contextualHref(href){
  const current=new URL(location.href),target=new URL(href,location.href),schoolId=current.searchParams.get("schoolId");
  if(schoolId&&!target.searchParams.has("schoolId"))target.searchParams.set("schoolId",schoolId);
  return target.pathname.split("/").pop()+target.search+target.hash;
}
function verifiedRoles(explicit){
  if(Array.isArray(explicit)&&explicit.length)return explicit;
  return String(document.documentElement.dataset.adminervaSchoolRoles||"").split(",").filter(Boolean);
}
function render(explicitRoles){
  document.querySelector("[data-school-admin-workflow]")?.remove();
  const anchor=document.getElementById("adminerva-nav");if(!anchor)return;
  const file=location.pathname.split("/").pop()||"school-admin.html",active=aliases[file]||"overview",
    roles=verifiedRoles(explicitRoles),registrarOnly=roles.includes("registrar")&&!roles.includes("school_admin"),
    sisPage=["school-enrollment.html","school-student-records.html"].includes(file),
    visible=file==="school-finance.html"&&!roles.includes("school_admin")?items.filter(item=>item.key==="finance"):registrarOnly||(!roles.length&&sisPage)
      ?items.filter(item=>["enrollment","student-records"].includes(item.key)||(item.key==="finance"&&roles.includes("finance"))):items.filter(item=>item.key!=="finance"||(roles.includes("school_admin")&&document.getElementById("adminerva-nav")?.dataset.platformAdmin!=="true"));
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
    const link=document.createElement("a");link.className="saw-step";link.href=contextualHref(item.href);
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
document.addEventListener("adminerva:school-ready",event=>render(event.detail?.roles||[]));
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",()=>render(),{once:true});else render();