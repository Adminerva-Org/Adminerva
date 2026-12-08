/** Bounded, read-only Android dependency inspection for frozen repository evidence.
 * No build, execution, grade calculation or inference of individual ownership.
 */
const moduleRoot=path=>String(path).match(/^(.*?)(?:src\/main\/)(?:java\/|kotlin\/|res\/|AndroidManifest\.xml)/i)?.[1]??null;
const safePath=path=>typeof path==="string"&&path.length<=500&&!path.startsWith("/")&&!path.split("/").some(part=>!part||part==="."||part==="..");
const layoutName=path=>path.match(/\/res\/layout(?:-[^/]+)?\/([a-z0-9_]+)\.xml$/i)?.[1];
const javaPath=path=>/\/(?:java|kotlin)\/.*\.(?:java|kt)$/i.test(path);
const androidPath=path=>moduleRoot(path)!==null&&safePath(path);
const refs=(source,pattern)=>[...String(source||"").matchAll(pattern)].map(match=>match[1]);
const basename=path=>path.split("/").pop().replace(/\.(java|kt)$/i,"");
const uniq=values=>[...new Set(values)];
export function androidChangedPaths(paths){
 return paths.some(path=>androidPath(path)&&(javaPath(path)||layoutName(path)));
}
export async function inspectFrozenAndroidContext({client,repository,checkpointSha,pinnedSource=[],changedPaths=[]}={}){
 if(!androidChangedPaths(changedPaths))return null;
 const sources=pinnedSource.filter(file=>androidPath(file.path));
 const roots=new Set(changedPaths.filter(androidPath).map(moduleRoot));
 const findings=[],limitations=["Static source inspection only; compilation, rendering and crash-free execution were not tested. Context files do not establish individual contribution."];
 if(!client?.listPinnedTree){return {files:[],inspection:{kind:"android_static",findings,limitations:[...limitations,"Pinned dependency tree unavailable."],coverage:"partial"}};}
 let tree;
 try{tree=await client.listPinnedTree(repository,checkpointSha);}catch{return {files:[],inspection:{kind:"android_static",findings,limitations:[...limitations,"Pinned dependency tree unavailable."],coverage:"partial"}};}
 const paths=uniq((tree.entries||[]).filter(entry=>entry.type==="blob"&&["100644","100755"].includes(entry.mode)&&safePath(entry.path)).map(entry=>entry.path)).sort();
 const already=new Set(pinnedSource.map(file=>file.path)),wanted=new Set();
 const scopePaths=root=>paths.filter(path=>moduleRoot(path)===root);
 const add=path=>{if(path&&!already.has(path))wanted.add(path);};
 // Prefer manifests, the layouts actually referenced by assessed code, then
 // named destination Activities. Resource variants are retained when bounded.
 for(const root of roots)add(scopePaths(root).find(path=>path===root+"src/main/AndroidManifest.xml"));
 for(const file of sources.filter(file=>javaPath(file.path))){
   const root=moduleRoot(file.path),within=scopePaths(root);
   for(const name of uniq(refs(file.content,/\bR\.layout\.([A-Za-z_][A-Za-z0-9_]*)/g))){
     const matches=within.filter(path=>layoutName(path)===name);
     if(!matches.length)limitations.push(file.path+": referenced layout "+name+" was not located in the supplied module tree; check resource sources/flavors.");
     for(const path of matches)add(path);
   }
   for(const name of uniq(refs(file.content,/\b([A-Za-z_][A-Za-z0-9_]*)\s*\.\s*class\b/g))){
     const matches=within.filter(path=>javaPath(path)&&basename(path)===name);
     if(matches.length===1)add(matches[0]);
   }
 }
 // For changed XML, retain referenced resource definitions as shared context.
 for(const file of sources.filter(file=>layoutName(file.path))){
   const within=scopePaths(moduleRoot(file.path));
   for(const name of uniq(refs(file.content,/@(?:drawable|mipmap)\/([a-z0-9_]+)/g)))
     for(const path of within.filter(path=>new RegExp("/res/(?:drawable|mipmap)(?:-[^/]+)?/"+name+"\\.xml$").test(path)))add(path);
   if(/@(?:string|color|dimen|style)\//.test(file.content))
     for(const path of within.filter(path=>/\/res\/values(?:-[^/]+)?\/[^/]+\.xml$/.test(path)).slice(0,4))add(path);
 }
 const requested=[...wanted].slice(0,12);
 if(wanted.size>requested.length)limitations.push("Dependency context bounded: "+(wanted.size-requested.length)+" additional path(s) not fetched.");
 let loaded={files:[],omitted:[]};
 if(requested.length){try{loaded=await client.loadPinnedSource(repository,checkpointSha,requested);}catch{limitations.push("Referenced dependency content unavailable.");}}
 const files=(loaded.files||[]).filter(file=>requested.includes(file.path)&&typeof file.content==="string").map(file=>({...file,checkpointSha}));
 if(files.length!==requested.length)limitations.push("Some requested dependencies were not readable within inspection bounds.");
 if(tree.complete!==true)limitations.push("Repository tree incomplete; absence cannot establish a defect.");
 const context=[...sources,...files];
 for(const file of sources.filter(file=>javaPath(file.path))){
   const root=moduleRoot(file.path),content=file.content;
   const names=uniq(refs(content,/\bR\.layout\.([A-Za-z_][A-Za-z0-9_]*)/g));
   const ids=uniq(refs(content,/\bR\.id\.([A-Za-z_][A-Za-z0-9_]*)/g));
   const layouts=context.filter(other=>moduleRoot(other.path)===root&&names.includes(layoutName(other.path)));
   const declared=new Set(layouts.flatMap(other=>refs(other.content,/@\+?id\/([A-Za-z_][A-Za-z0-9_]*)/g)));
   const matched=ids.filter(id=>declared.has(id));
   if(layouts.length)findings.push({path:file.path,kind:"layout_reference_observed",detail:"Referenced layout source inspected: "+layouts.map(other=>other.path).join(", ")});
   if(matched.length)findings.push({path:file.path,kind:"view_id_reference_observed",detail:"Referenced IDs also occur in inspected layout source: "+matched.join(", ")});
   if(ids.length>matched.length)limitations.push(file.path+": "+(ids.length-matched.length)+" ID reference(s) not corroborated in the inspected layouts; includes, fragments and other resources may define them.");
   const manifest=context.find(other=>other.path===root+"src/main/AndroidManifest.xml");
   if(manifest){
     const classNames=refs(content,/\bclass\s+([A-Za-z_][A-Za-z0-9_]*)/g);
     const registrations=refs(manifest.content,/<activity\b[^>]*\bandroid:name\s*=\s*["']([^"']+)["']/g);
     const observed=classNames.filter(name=>registrations.some(value=>value.split(".").at(-1)===name));
     if(observed.length)findings.push({path:file.path,kind:"manifest_reference_observed",detail:"Activity name observed in inspected Manifest: "+observed.join(", ")});
   }
   if(/\bsetOn(?:Click|LongClick|ItemClick)Listener\s*\(/.test(content))findings.push({path:file.path,kind:"listener_pattern_observed",detail:"Listener registration pattern present; inspect handler behavior."});
   if(/\b(?:isEmpty|isBlank|setError|requireNonNull)\s*\(|[!=]=\s*null\b/.test(content))findings.push({path:file.path,kind:"defensive_pattern_observed",detail:"Validation or null-check pattern present; inspect its correctness and coverage."});
 }
 return {files,inspection:{kind:"android_static",findings:findings.slice(0,50),limitations:uniq(limitations).slice(0,30),coverage:"bounded"}};
}
