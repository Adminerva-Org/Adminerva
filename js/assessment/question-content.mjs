// Versioned, opt-in assessment text. No HTML parsing, external links or remote
// image requests. Unknown math commands remain literal. Keep old plain text exact.
const MATH="http://www.w3.org/1998/Math/MathML";
const symbols={alpha:"α",beta:"β",gamma:"γ",theta:"θ",pi:"π",mu:"μ",sigma:"σ",Delta:"Δ",times:"×",div:"÷",pm:"±",le:"≤",ge:"≥",neq:"≠",infty:"∞",rightarrow:"→",cdot:"·",sum:"∑",int:"∫"};
const mathNode=(doc,name,text)=>{const n=doc.createElementNS(MATH,name);if(text!==undefined)n.textContent=text;return n;};
export function parseEquation(source){
 const text=String(source||"").trim();
 if(!text||text.length>500)return null;
 let at=0,nodes=0;
 const fail=()=>{throw Error("Unsupported equation syntax");};
 function atom(depth){
  if(depth>12||++nodes>300||at>=text.length)fail();
  const ch=text[at++];
  if(ch==="{"){const children=group(depth+1,true);return {kind:"mrow",children};}
  if(ch==="}"||ch==="^"||ch==="_")fail();
  if(ch==="\\"){
   const name=(text.slice(at).match(/^[A-Za-z]+/)||[])[0];if(!name)fail();at+=name.length;
   if(name==="frac"||name==="sqrt"){
    if(text[at]!=="{")fail();const first=atom(depth+1);
    if(name==="sqrt")return {kind:"msqrt",children:[first]};
    if(text[at]!=="{")fail();return {kind:"mfrac",children:[first,atom(depth+1)]};
   }
   if(!Object.hasOwn(symbols,name))fail();
   return {kind:/^[α-ωΔ]$/.test(symbols[name])?"mi":"mo",text:symbols[name]};
  }
  if(/[0-9.]/.test(ch)){const rest=(text.slice(at).match(/^[0-9.]*/)||[""])[0];at+=rest.length;return {kind:"mn",text:ch+rest};}
  return {kind:/[A-Za-zα-ωΑ-Ω]/.test(ch)?"mi":"mo",text:ch};
 }
 function group(depth,closing=false){
  const list=[];
  while(at<text.length){
   if(/\s/.test(text[at])){at++;continue;}
   if(text[at]==="}"){if(!closing)fail();at++;return list;}
   let base=atom(depth),sub=null,sup=null;
   while(text[at]==="_"||text[at]==="^"){
    const kind=text[at++];if(kind==="_"){if(sub)fail();sub=atom(depth+1);}else{if(sup)fail();sup=atom(depth+1);}
   }
   if(sub&&sup)base={kind:"msubsup",children:[base,sub,sup]};
   else if(sub||sup)base={kind:sub?"msub":"msup",children:[base,sub||sup]};
   list.push(base);
  }
  if(closing)fail();return list;
 }
 try{return {kind:"mrow",children:group(0)};}catch{return null;}
}
function renderMath(doc,tree){const node=mathNode(doc,tree.kind,tree.text);for(const child of tree.children||[])node.append(renderMath(doc,child));return node;}
const MARKUP=/\[\[(b|i|u|sup|sub|code|math):([\s\S]*?)\]\]/g;
export function formattedTokens(value,format){
 const text=String(value??"");
 if(format!=="formatted_v1")return [{kind:"text",text}];
 const tokens=[];let end=0;
 for(const match of text.matchAll(MARKUP)){
  if(match.index>end)tokens.push({kind:"text",text:text.slice(end,match.index)});
  tokens.push({kind:match[1],text:match[2]});end=match.index+match[0].length;
 }
 if(end<text.length)tokens.push({kind:"text",text:text.slice(end)});
 return tokens;
}
export function renderAssessmentContent(host,value,content={}){
 const doc=host.ownerDocument;
 host.style.whiteSpace="pre-wrap";host.style.overflowWrap="anywhere";
 for(const token of formattedTokens(value,content.contentFormat)){
  if(token.kind==="text"){host.append(doc.createTextNode(token.text));continue;}
  if(token.kind==="math"){
   const tree=parseEquation(token.text);
   if(tree){const math=mathNode(doc,"math");math.setAttribute("aria-label",token.text);math.append(renderMath(doc,tree));host.append(math);}
   else{const code=doc.createElement("code");code.textContent=token.text;host.append(code);}
  }else{
   const tag={b:"strong",i:"em",u:"u",sup:"sup",sub:"sub",code:"code"}[token.kind];
   const n=doc.createElement(tag);n.textContent=token.text;if(tag==="code")n.style.fontFamily="monospace";host.append(n);
  }
 }
 if(content.image?.mime==="image/jpeg"&&typeof content.image.base64==="string"&&content.image.base64.length<=65536&&/^[A-Za-z0-9+/]+={0,2}$/.test(content.image.base64)){
  const image=doc.createElement("img");image.alt=String(content.image.alt||"Assessment reference image");
  image.src="data:image/jpeg;base64,"+content.image.base64;image.loading="lazy";image.decoding="async";
  image.style.cssText="display:block;max-width:100%;max-height:420px;width:auto;height:auto;margin:.5rem 0;border-radius:8px;object-fit:contain";
  host.append(image);
 }
 return host;
}
export async function compressAssessmentImage(file){
 if(!file||!["image/jpeg","image/png","image/webp"].includes(file.type)||file.size>8*1024*1024)
  throw Error("Choose a JPEG, PNG or WebP image up to 8 MB.");
 const bitmap=await createImageBitmap(file);
 try{
  if(bitmap.width*bitmap.height>32000000)throw Error("Image dimensions are too large. Resize it first.");
  let scale=Math.min(1,1200/Math.max(bitmap.width,bitmap.height));
  const canvas=document.createElement("canvas"),ctx=canvas.getContext("2d");
  if(!ctx)throw Error("Image compression is not available in this browser.");
  for(let attempt=0;attempt<12;attempt++){
   canvas.width=Math.max(1,Math.round(bitmap.width*scale));canvas.height=Math.max(1,Math.round(bitmap.height*scale));
   ctx.fillStyle="#fff";ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
   const data=canvas.toDataURL("image/jpeg",attempt%3===0?.85:attempt%3===1?.7:.55);
   const base64=data.slice("data:image/jpeg;base64,".length);
   if(data.startsWith("data:image/jpeg;base64,")&&base64.length<=65536)return {mime:"image/jpeg",base64,alt:""};
   if(attempt%3===2)scale*=.75;
  }
  throw Error("Image cannot fit the current assessment image budget. Crop or resize it first.");
 }finally{bitmap.close();}
}
// Compact, disclosure-based toolbar; ordinary text stays plain until the
// teacher explicitly inserts formatting. Markup can also be pasted.
export function createAssessmentContentEditor(input,initial={},enabled=()=>true){
 const doc=input.ownerDocument,container=doc.createElement("div");container.className="tl-content-tools";
 let format=initial.contentFormat,image=initial.image?{...initial.image}:null,loading=false,epoch=0;
 // Mutually exclusive, collapsible tool panels. Native buttons retain normal
 // keyboard navigation; aria-expanded describes the disclosure state.
 const strip=doc.createElement("div");strip.className="tl-content-tabs";strip.setAttribute("role","group");strip.setAttribute("aria-label","Question content tools");
 const panels=new Map(),tabs=new Map();let active=null;
 const panelPrefix="tl-content-"+globalThis.crypto.randomUUID();
 function icon(name){
  const svg=doc.createElementNS("http://www.w3.org/2000/svg","svg");
  svg.setAttribute("viewBox","0 0 24 24");svg.setAttribute("fill","none");svg.setAttribute("stroke","currentColor");svg.setAttribute("stroke-width","1.8");svg.setAttribute("stroke-linecap","round");svg.setAttribute("stroke-linejoin","round");svg.setAttribute("aria-hidden","true");svg.setAttribute("focusable","false");
  const paths={format:"M4 19 10 5l6 14M6 14h8M16 8h5M18.5 8v11",equation:"M19 4H5l7 8-7 8h14",image:"M3 5h18v14H3z M3 16l5-5 4 4 3-3 6 6 M16 9h.01",upload:"M12 16V4m-5 5 5-5 5 5M4 16v4h16v-4",trash:"M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 10v7m4-7v7",plain:"M4 5h16M12 5v14M8 19h8M4 21 20 3",insert:"M12 5v14M5 12h14"};
  const path=doc.createElementNS("http://www.w3.org/2000/svg","path");path.setAttribute("d",paths[name]);svg.append(path);return svg;
 }
 function showPanel(name){
  active=name;
  for(const [key,panel] of panels){const open=key===active;panel.hidden=!open;tabs.get(key).setAttribute("aria-expanded",String(open));}
  redraw();
 }
 function addPanel(key,label){
  const panel=doc.createElement("div");panel.id=panelPrefix+"-"+key;panel.className="tl-content-panel";panel.hidden=true;
  const tab=doc.createElement("button");tab.type="button";tab.className="tl-content-tab";tab.title=label;tab.setAttribute("aria-label",label);tab.setAttribute("aria-controls",panel.id);tab.setAttribute("aria-expanded","false");tab.append(icon(key));
  tab.addEventListener("click",()=>showPanel(active===key?null:key));
  panels.set(key,panel);tabs.set(key,tab);strip.append(tab);return panel;
 }
 const formatPanel=addPanel("format","Format"),equationPanel=addPanel("equation","Equation"),imagePanel=addPanel("image","Image");
 const toolbar=doc.createElement("div");toolbar.className="tl-content-toolbar";
 const preview=doc.createElement("div");preview.className="tl-content-preview";preview.setAttribute("aria-label","Formatted preview");
 const status=doc.createElement("p");status.className="tl-content-message";status.setAttribute("role","status");
 const alt=doc.createElement("input");alt.type="text";alt.maxLength=300;alt.className="tl-input";alt.placeholder="Describe the reference image";alt.setAttribute("aria-label","Reference image description");alt.value=image?.alt||"";
 const file=doc.createElement("input");file.type="file";file.accept="image/jpeg,image/png,image/webp";file.hidden=true;
 function button(text,action,title=text,iconName=null){const b=doc.createElement("button");b.type="button";b.className="tl-content-button";if(iconName)b.append(icon(iconName));else b.textContent=text;b.title=title;b.setAttribute("aria-label",title);b.addEventListener("click",()=>{if(!enabled()){status.textContent="Refresh after the formatting service is released.";return;}action();});return b;}
 function redraw(){
  preview.replaceChildren();renderAssessmentContent(preview,input.value,{contentFormat:format,image:image?{...image,alt:alt.value}:null});
  preview.hidden=!active||(!format&&!image);alt.hidden=!image;remove.hidden=!image;remove.disabled=loading;attach.disabled=loading;
  tabs.get("format").classList.toggle("tl-content-used",format==="formatted_v1"&&formattedTokens(input.value,format).some(t=>t.kind!=="text"&&t.kind!=="math"));
  tabs.get("equation").classList.toggle("tl-content-used",format==="formatted_v1"&&formattedTokens(input.value,format).some(t=>t.kind==="math"));
  tabs.get("image").classList.toggle("tl-content-used",!!image||loading);
 }
 function insert(kind,sample){
  const start=input.selectionStart??input.value.length,end=input.selectionEnd??start;
  const value=input.value.slice(start,end)||sample,token="[["+kind+":"+value+"]]";
  if(input.value.length-(end-start)+token.length>input.maxLength){status.textContent="This text would exceed the field length.";return;}
  format="formatted_v1";status.textContent="";input.setRangeText(token,start,end,"end");input.focus();input.dispatchEvent(new Event("input",{bubbles:true}));redraw();
 }
 for(const [label,kind,sample,title] of [["B","b","bold","Bold"],["I","i","italic","Italic"],["U","u","underlined","Underline"],["x²","sup","2","Superscript"],["x₂","sub","2","Subscript"],["</>","code","code","Code"]])toolbar.append(button(label,()=>insert(kind,sample),title));
 const equation=doc.createElement("input");equation.type="text";equation.maxLength=500;equation.className="tl-input";equation.placeholder="Equation or LaTeX subset";equation.setAttribute("aria-label","Equation notation");
 const equationTools=doc.createElement("div");equationTools.className="tl-content-toolbar";
 for(const [label,template,title] of [["a⁄b","\\frac{a}{b}","Fraction"],["√","\\sqrt{x}","Square root"],["x²","x^{2}","Power"],["x₁","x_{1}","Subscript"],["π","\\pi","Pi"],["±","\\pm","Plus or minus"],["×","\\times","Multiplication"]])equationTools.append(button(label,()=>{equation.setRangeText(template,equation.selectionStart??equation.value.length,equation.selectionEnd??equation.value.length,"end");equation.focus();},title));
 equationTools.append(button("Insert equation",()=>{
  const value=equation.value.trim();if(!parseEquation(value)){status.textContent="Unsupported equation. Use the templates above.";return;}
  const start=input.selectionStart??input.value.length,end=input.selectionEnd??start,token="[[math:"+value+"]]";
  if(input.value.length-(end-start)+token.length>input.maxLength){status.textContent="Equation exceeds the field length.";return;}
  format="formatted_v1";status.textContent="";input.setRangeText(token,start,end,"end");equation.value="";input.focus();input.dispatchEvent(new Event("input",{bubbles:true}));redraw();
 },"Insert equation","insert"));
 const attach=button("Add image",()=>file.click(),"Upload reference image","upload");
 const remove=button("Remove image",()=>{epoch++;image=null;alt.value="";status.textContent="";redraw();},"Remove image","trash");
 async function load(selected){
  if(!enabled()){status.textContent="Refresh after the formatting service is released.";return;}if(loading)return;showPanel("image");const turn=++epoch;loading=true;status.textContent="Compressing reference image…";redraw();
  try{const value=await compressAssessmentImage(selected);if(turn!==epoch||!container.isConnected)return;image=value;alt.value="";status.textContent="Image ready. Add a short accessible description.";alt.hidden=false;if(active==="image")alt.focus();}
  catch(error){if(turn===epoch)status.textContent=error.message;}
  finally{if(turn===epoch){loading=false;file.value="";redraw();}}
 }
 file.addEventListener("change",()=>{if(file.files?.[0])void load(file.files[0]);});
 container.addEventListener("dragover",event=>{if(event.dataTransfer?.types.includes("Files"))event.preventDefault();});
 container.addEventListener("drop",event=>{if(event.dataTransfer?.files?.[0]){event.preventDefault();void load(event.dataTransfer.files[0]);}});
 input.addEventListener("paste",event=>{const item=[...(event.clipboardData?.items||[])].find(item=>item.kind==="file"&&item.type.startsWith("image/"));if(item){event.preventDefault();void load(item.getAsFile());}});
 input.addEventListener("input",redraw);alt.addEventListener("input",redraw);
 const plain=button("Plain text",()=>{format=undefined;redraw();},"Show text literally without formatting","plain");
 toolbar.append(plain);
 const imageTools=doc.createElement("div");imageTools.className="tl-content-toolbar";imageTools.append(attach,remove);
 const hint=doc.createElement("p");hint.className="tl-content-message";hint.textContent="Upload, paste or drop a reference image. Images share the assessment content budget.";
 formatPanel.append(toolbar);equationPanel.append(equation,equationTools);imagePanel.append(imageTools,hint,file,alt);
 container.append(strip,formatPanel,equationPanel,imagePanel,status,preview);
 redraw();
 return {element:container,snapshot(){
  if(loading)throw Error("Reference image is still being prepared; the previous recovery copy is retained.");
  return {...(format?{contentFormat:format}:{}),...(image?{image:{...image,alt:alt.value}}:{})};
 },read(){
  if(loading)throw Error("Wait for image compression to finish.");
  if(image&&!alt.value.trim()){showPanel("image");alt.setAttribute("aria-invalid","true");alt.focus();throw Error("Enter a description for the reference image.");}
  alt.removeAttribute("aria-invalid");
  if(format==="formatted_v1")for(const t of formattedTokens(input.value,format))if(t.kind==="math"&&!parseEquation(t.text)){showPanel("equation");input.focus();throw Error("Correct the unsupported equation notation.");}
  return {...(format?{contentFormat:format}:{}),...(image?{image:{...image,alt:alt.value.trim()}}:{})};
 }};
}
