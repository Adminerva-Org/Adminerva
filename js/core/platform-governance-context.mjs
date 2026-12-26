// Presentation-only, in-memory draft context. No authority or review evidence.
export function governanceRoute(href,currentHref,views){
 try{
  const base=new URL(currentHref),url=new URL(href,base);
  if(url.origin!==base.origin||url.pathname!==base.pathname||url.username||url.password||url.hash)return null;
  const keys=[...url.searchParams.keys()];
  if(keys.some(k=>!["view","workspace"].includes(k))||new Set(keys).size!==keys.length)return null;
  // Changing an outer workspace requires the existing navigation/guard.
  if(url.searchParams.get("workspace")!==base.searchParams.get("workspace"))return null;
  const view=url.searchParams.get("view")||"audit";
  if(!Array.isArray(views)||!views.includes(view))return null;
  return {view,href:url.pathname+url.search};
 }catch{return null;}
}
export function governanceContext(previous,next){
 const school=typeof previous?.school==="string"?previous.school.trim():"";
 const target=typeof previous?.target==="string"?previous.target.trim():"";
 return {
  school:previous?.needsSchool===true&&next?.needsSchool===true&&/^[a-z][a-z0-9-]{1,63}$/.test(school)?school:"",
  target:previous?.exact===true&&next?.exact===true&&/^[A-Za-z0-9_-]{1,128}$/.test(target)?target:""
 };
}


// Contextual confirmation labels; never grants permission or executes a plan.
export function maintenanceDecision(action,fields={}){
 if(action==="maintenance_plan")return {title:"Review maintenance plan",button:"Load plan",mutation:false,requiresReason:false,context:"Read the current recorded planning evidence."};
 if(action!=="change_maintenance_plan"||!Number.isSafeInteger(fields.revision)||fields.revision<0)return null;
 const titles={draft:"Record draft window",submit:"Submit for independent planning review",approve:"Approve plan only",cancel:"Cancel plan",record_notice:"Record communication evidence",record_readiness:"Record readiness observations",record_closeout:"Record post-window review"};
 if(!Object.hasOwn(titles,fields.planAction))return null;
 const title=titles[fields.planAction];
 const detail=fields.planAction==="approve"?"Independent planning approval only; no execution or service interruption is authorized.":fields.planAction==="cancel"?"Cancel the recorded plan; this does not change actual service availability.":fields.planAction==="record_notice"?"Record reported communication only, not verified delivery.":fields.planAction==="record_readiness"?"Record observations; active school work remains unverified.":fields.planAction==="record_closeout"?"Record reported outcome; recovery is not independently verified.":"Record a planning decision only; no deployment or service interruption.";
 return {title,button:title,mutation:true,requiresReason:fields.planAction==="cancel",context:"Reviewed revision "+fields.revision+". "+detail};
}
export function validMaintenanceReason(value){
 return typeof value==="string"&&value.trim().length>=12&&value.trim().length<=300;
}

// Search the existing visible review catalog without requesting new evidence.
export function governanceToolMatches(query,label,group){
 const normalize=value=>String(value??"").toLocaleLowerCase().normalize("NFKC").trim();
 const terms=normalize(query).split(/\s+/).filter(Boolean),text=normalize(label+" "+group);
 return terms.every(term=>text.includes(term));
}
