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
