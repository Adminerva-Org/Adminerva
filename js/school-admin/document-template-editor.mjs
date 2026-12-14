import {buildBlankSchoolForm,renderBlankSchoolForm} from "../core/school-form-preview.mjs";
const types={"remediation-log":"Remediation Log","assessment-reflection":"Post-Assessment Reflective Report","activity-consent":"Student Activity Consent Form"};
const defaults=id=>({title:types[id],department:"",paperSize:"a4",orientation:"portrait",widthMm:210,heightMm:297,margins:{top:12,right:12,bottom:12,left:12},labels:{},signatureLabels:{},useSchoolLogo:false});
const printCSS="@media screen{.av-school-draft-print-root{display:none!important}} @media print{body.av-school-draft-printing > :not(.av-school-draft-print-root){display:none!important}body.av-school-draft-printing{display:block!important;background:white!important;margin:0!important;padding:0!important;height:auto!important;overflow:visible!important}.av-school-draft-print-root{display:block!important;color:#000!important;background:#fff!important;font:11pt Arial,sans-serif!important;width:100%!important}.av-school-draft-print-root h2,.av-school-draft-print-root h3{font-size:14pt!important;font-weight:bold;text-align:center}.av-school-draft-print-root p{margin:3pt 0;overflow-wrap:anywhere}.av-school-draft-print-root section{margin-top:8pt;break-inside:avoid}.av-school-draft-print-root img{display:block;max-width:24mm;max-height:24mm;margin:auto}.av-school-draft-print-root .av-draft-marker{text-align:center;font-weight:bold}}";
export function mountDocumentTemplateEditor({anchor,getScope,getUid,canOpen,read,getSchoolName,getBranding}){
 const el=(tag,text="",cls="")=>{const n=document.createElement(tag);n.textContent=text;if(cls)n.className=cls;return n;};
 const button=(label)=>{const b=el("button",label,"sp-btn");b.type="button";return b;};
 const panel=el("details","","sp-card");panel.hidden=true;
 panel.append(el("summary","Document templates · draft settings","text-lg font-extrabold cursor-pointer"),el("p","Configure and print blank drafts. These are not approved school forms or official credentials.","sp-muted mt-2"));
 const form=el("div","","grid gap-3 mt-3"),status=el("p","","sp-muted");status.setAttribute("role","status");status.setAttribute("aria-live","polite");
 const select=el("select","","sp-input");for(const [id,label] of Object.entries(types))select.add(new Option(label,id));
 const label=(caption,control)=>{const n=el("label",caption,"block text-sm font-bold");control.classList.add("mt-1");n.append(control);return n;};
 const title=el("input","","sp-input"),department=el("input","","sp-input"),reason=el("input","","sp-input");
 title.maxLength=120;department.maxLength=120;reason.maxLength=500;
 const paper=el("select","","sp-input");for(const [value,name] of [["a4","A4"],["letter","Letter"],["legal","Legal"],["custom","Custom"]])paper.add(new Option(name,value));
 const orientation=el("select","","sp-input");for(const v of ["portrait","landscape"])orientation.add(new Option(v,v));
 const numeric=(min,max)=>{const n=el("input","","sp-input");n.type="number";n.min=min;n.max=max;n.step="0.1";return n;};
 const width=numeric(80,600),height=numeric(80,600),margins=Object.fromEntries(["top","right","bottom","left"].map(k=>[k,numeric(5,40)]));
 const grid=el("div","","grid grid-cols-2 gap-2");grid.append(label("Paper",paper),label("Orientation",orientation),label("Custom width (mm)",width),label("Custom height (mm)",height),...Object.entries(margins).map(([k,n])=>label(k+" margin (mm)",n)));
 const logo=el("input");logo.type="checkbox";const logoLabel=el("label"," Use current published school logo in preview","text-sm");logoLabel.prepend(logo);
 const fields=el("div","","grid gap-2"),signatures=el("div","","grid gap-2"),preview=el("div","","border rounded p-3 bg-white space-y-2 overflow-hidden");
 const reload=button("Reload"),show=button("Preview blank draft"),save=button("Save draft settings"),print=button("Print blank draft");
 const actions=el("div","","flex gap-2 flex-wrap");actions.append(reload,show,save,print);
 form.append(label("Form",select),label("Title",title),label("Department",department),grid,logoLabel,el("h3","Field labels","font-bold"),fields,el("h3","Signature placeholders","font-bold"),signatures,label("Reason for saving (at least 8 characters)",reason),actions,status,preview);panel.append(form);anchor.after(panel);
 let revision=null,lease=null,run=0,busy=false,dirty=false,fieldInputs=new Map(),signatureInputs=new Map(),printing=null,loadedType="";
 const permitted=()=>{const s=getScope()?.current;return Boolean(s&&s.uid===getUid()&&s.platformOverride!==true&&s.roles.includes("school_admin")&&canOpen());};
 const current=(l,g)=>{try{return g===run&&permitted()&&getScope().assertLease(l)===true&&l.uid===getUid();}catch{return false;}};
 function cleanupPrint(){if(!printing)return;printing.root.remove();printing.style.remove();document.body.classList.remove("av-school-draft-printing");printing=null;}
 function sync(){for(const n of form.querySelectorAll("input,select,button"))n.disabled=busy||!permitted();
  for(const n of [width,height])n.disabled=busy||paper.value!=="custom"||!permitted();
  for(const n of [show,save,print])n.disabled=busy||revision===null||!permitted();
 }
 function reset(){++run;lease=null;revision=null;loadedType="";dirty=false;busy=false;fieldInputs.clear();signatureInputs.clear();fields.replaceChildren();signatures.replaceChildren();preview.replaceChildren();title.value="";department.value="";reason.value="";status.textContent="";panel.open=false;cleanupPrint();sync();}
 function refresh(){panel.hidden=!permitted();if(panel.hidden)reset();else sync();}
 const makeModel=(settings,rev)=>buildBlankSchoolForm({...settings,schoolId:lease.schoolId,templateId:select.value,revision:Math.max(1,rev)},{schoolId:lease.schoolId,templateId:select.value,revision:Math.max(1,rev),schoolName:getSchoolName()||getScope().current.name});
 function controls(settings){title.value=settings.title;department.value=settings.department;paper.value=settings.paperSize;orientation.value=settings.orientation;width.value=settings.widthMm??210;height.value=settings.heightMm??297;logo.checked=settings.useSchoolLogo===true;
  for(const [k,n] of Object.entries(margins))n.value=settings.margins[k];
  const model=makeModel(settings,revision);fields.replaceChildren();signatures.replaceChildren();fieldInputs=new Map();signatureInputs=new Map();
  for(const [list,host,map] of [[model.fields,fields,fieldInputs],[model.signatures,signatures,signatureInputs]])for(const item of list){const n=el("input","","sp-input");n.maxLength=120;n.value=item.label;map.set(item.id,n);host.append(label(item.id,n));}
  sync();
 }
 function settings(){return {title:title.value.trim(),department:department.value.trim(),paperSize:paper.value,orientation:orientation.value,...(paper.value==="custom"?{widthMm:Number(width.value),heightMm:Number(height.value)}:{}),margins:Object.fromEntries(Object.entries(margins).map(([k,n])=>[k,Number(n.value)])),labels:Object.fromEntries([...fieldInputs].map(([k,n])=>[k,n.value.trim()])),signatureLabels:Object.fromEntries([...signatureInputs].map(([k,n])=>[k,n.value.trim()])),useSchoolLogo:logo.checked};}
 function rendered(model,settings){const n=renderBlankSchoolForm(document,model);n.firstChild.classList.add("av-draft-marker");
  const brand=getBranding();if(settings.useSchoolLogo&&brand?.schoolId===lease.schoolId&&brand.logo?.mime==="image/jpeg"&&typeof brand.logo.base64==="string"&&brand.logo.base64.length<=21848&&/^[A-Za-z0-9+/]+={0,2}$/.test(brand.logo.base64)){const image=el("img");image.alt="Published school logo";image.src="data:image/jpeg;base64,"+brand.logo.base64;image.width=80;image.height=80;n.prepend(image);}
  return n;
 }
 async function load(){if(!permitted()||busy)return;const l=getScope().lease(),g=++run,type=select.value;lease=l;revision=null;busy=true;preview.replaceChildren();status.textContent="Loading draft settings…";sync();
  try{const v=await read("get_document_template_draft",{templateId:type});if(!current(l,g))return;
   if(v?.schoolId!==l.schoolId||v.templateId!==type||v.state!=="draft"||!Number.isSafeInteger(v.revision)||v.revision<0||Boolean(v.settings)!==(v.revision>0))throw Error("Draft response changed.");
   revision=v.revision;loadedType=type;controls(v.settings||defaults(type));reason.value="";dirty=false;status.textContent=revision?"Saved draft revision "+revision:"Unsaved default draft. Review before saving.";
  }catch{if(current(l,g)){revision=null;status.textContent="Draft unavailable. Reload to retry.";}}
  finally{if(current(l,g)){busy=false;sync();}}
 }
 panel.addEventListener("toggle",()=>{if(panel.open&&!busy&&revision===null)void load();});
 form.addEventListener("input",e=>{if(e.target===select)return;dirty=true;preview.replaceChildren();sync();});
 select.addEventListener("change",()=>{if(dirty&&!confirm("Discard unsaved template settings?")){select.value=loadedType;return;}dirty=false;void load();});
 reload.addEventListener("click",()=>{if(!dirty||confirm("Discard unsaved template settings?"))void load();});
 show.addEventListener("click",()=>{if(!lease||!permitted()||revision===null)return;try{const s=settings();preview.replaceChildren(rendered(makeModel(s,revision),s));status.textContent="Blank draft preview. Not an issued document.";}catch(e){preview.replaceChildren();status.textContent=e.message;}});
 save.addEventListener("click",async()=>{if(busy||revision===null||!permitted())return;const l=lease,g=++run,type=select.value;let s;
  try{s=settings();makeModel(s,revision);if(reason.value.trim().length<8)throw Error("Enter a change reason.");}catch(e){status.textContent=e.message;return;}
  busy=true;sync();status.textContent="Saving draft settings…";
  try{const v=await read("save_document_template_draft",{templateId:type,settings:s,expectedRevision:revision,reason:reason.value.trim()});
   if(!current(l,g))return;if(v?.schoolId!==l.schoolId||v.templateId!==type||v.state!=="draft"||v.revision!==revision+1||!v.settings)throw Error("Save receipt not verified.");
   revision=v.revision;controls(v.settings);dirty=false;reason.value="";status.textContent="Draft saved at revision "+revision+". No document issued.";
  }catch{if(current(l,g))status.textContent="Save not confirmed. Reload to check the current revision before retrying.";}
  finally{if(current(l,g)){busy=false;sync();}}
 });
 print.addEventListener("click",async()=>{if(!lease||busy||revision===null||!permitted())return;const l=lease,g=run;
  try{const s=settings(),model=makeModel(s,revision);cleanupPrint();const root=el("div","","av-school-draft-print-root"),style=el("style",printCSS+" "+model.pageRule);root.append(rendered(model,s));document.head.append(style);document.body.append(root);printing={root,style};
   await document.fonts?.ready;const img=root.querySelector("img");if(img&&!img.complete)await Promise.race([img.decode().catch(()=>{}),new Promise(resolve=>setTimeout(resolve,1200))]);
   if(!current(l,g)){cleanupPrint();return;}document.body.classList.add("av-school-draft-printing");window.print();status.textContent="Print dialog requested. Check page size and margins; this remains a blank draft.";
  }catch{cleanupPrint();status.textContent="Printing unavailable. Try the browser preview again.";}
 });
 window.addEventListener("afterprint",cleanupPrint);window.addEventListener("pagehide",reset);
 return {refresh,reset,get busy(){return busy;},canDiscard:()=>!dirty||confirm("Discard unsaved document template settings?")};
}
