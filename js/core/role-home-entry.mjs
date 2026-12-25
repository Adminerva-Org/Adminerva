// Preserve the existing standard Home script references. Demo mode loads
// only its restricted Home renderer; no ordinary workspace initialization.
const template=document.getElementById("role-home-standard-scripts");
if(new URLSearchParams(location.search).get("mode")==="demo"){
  try{await import("./demo-role-home.mjs?v=20261225-demo-assessment-catalog1");}
  catch{document.body.replaceChildren();const p=document.createElement("p");p.textContent="Demo home could not load. Reload or return to sign in.";p.style.cssText="margin:2rem;font:16px system-ui";document.body.append(p);document.body.classList.remove("hidden");}
}else if(template){
  const scripts=[...template.content.querySelectorAll("script[src]")];
  const load=source=>new Promise((resolve,reject)=>{
    const script=document.createElement("script");
    for(const attr of source.attributes)if(attr.name!=="defer"&&attr.name!=="async")script.setAttribute(attr.name,attr.value);
    script.async=false;script.onload=resolve;script.onerror=()=>reject(Error("Home script unavailable."));
    document.body.append(script);
  });
  try{
    // Mount the existing footer before the loader so its recovery check sees
    // the canonical footer script (template scripts are inert). Then load
    // the ready-state-aware loader and ordinary navigation in source order.
    for(const source of scripts.filter(node=>node.type!=="module"))await load(source);
    await Promise.all(scripts.filter(node=>node.type==="module").map(load));
  }catch{
    if(document.body.classList.contains("hidden")){
      document.body.replaceChildren();const p=document.createElement("p");p.textContent="Workspace could not load. Reload to retry.";document.body.append(p);document.body.classList.remove("hidden");
    }
  }
}
