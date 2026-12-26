const MAX_SOURCE=5*1024*1024,MAX_SOURCE_PIXELS=12000000,MAX_OUTPUT=128*1024;
const DIGEST=/^[a-f0-9]{64}$/;
const buttonClass="sp-btn min-h-[44px]";

// Bound dimensions before allocating a decoded bitmap. Only JPEG/PNG inputs
// are accepted in this first authoring slice; the server checks output bytes.
export function sourceImageDimensions(bytes,mime){
 if(!(bytes instanceof Uint8Array)||bytes.length<24||bytes.length>MAX_SOURCE)return null;
 const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
 let width=0,height=0;
 if(mime==="image/png"){
   if(![137,80,78,71,13,10,26,10].every((n,i)=>bytes[i]===n)||v.getUint32(8)!==13||
      String.fromCharCode(...bytes.subarray(12,16))!=="IHDR")return null;
   width=v.getUint32(16);height=v.getUint32(20);
 }else if(mime==="image/jpeg"){
   if(bytes[0]!==255||bytes[1]!==216)return null;
   let i=2;
   while(i+4<=bytes.length){
     if(bytes[i++]!==255)return null;
     while(bytes[i]===255)i++;
     const marker=bytes[i++];
     if(i+2>bytes.length||marker===218||marker===217)return null;
     const len=v.getUint16(i);
     if(len<2||i+len>bytes.length)return null;
     if([192,193,194].includes(marker)){
       if(len<8||bytes[i+2]!==8)return null;
       height=v.getUint16(i+3);width=v.getUint16(i+5);break;
     }
     i+=len;
   }
 }else return null;
 return width>0&&height>0&&width<=8192&&height<=8192&&width*height<=MAX_SOURCE_PIXELS?{width,height}:null;
}
export async function prepareDisplayPoster(file){
 if(!file||!["image/jpeg","image/png"].includes(file.type)||file.size>MAX_SOURCE)throw Error("Choose a JPEG or PNG up to 5 MiB.");
 const dims=sourceImageDimensions(new Uint8Array(await file.arrayBuffer()),file.type);
 if(!dims)throw Error("Unsupported image or source exceeds 12 megapixels.");
 const bitmap=await createImageBitmap(file);
 try{
   if(!bitmap.width||!bitmap.height||bitmap.width*bitmap.height>MAX_SOURCE_PIXELS||
      !((bitmap.width===dims.width&&bitmap.height===dims.height)||(bitmap.width===dims.height&&bitmap.height===dims.width)))
      throw Error("Image dimensions could not be verified.");
   const canvas=document.createElement("canvas"),ctx=canvas.getContext("2d",{alpha:false});
   if(!ctx)throw Error("Image processing is unavailable.");
   for(const edge of [1920,1600,1280,960,720]){
     const scale=Math.min(1,edge/Math.max(bitmap.width,bitmap.height),Math.sqrt(2073600/(bitmap.width*bitmap.height)));
     canvas.width=Math.max(1,Math.floor(bitmap.width*scale));canvas.height=Math.max(1,Math.floor(bitmap.height*scale));
     ctx.fillStyle="#fff";ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
     for(const quality of [.9,.8,.65,.5]){
       const data=canvas.toDataURL("image/jpeg",quality);
       if(!data.startsWith("data:image/jpeg;base64,"))continue;
       const base64=data.slice(23),size=atob(base64).length;
       if(size<=MAX_OUTPUT)return {mime:"image/jpeg",base64};
     }
   }
   throw Error("Image could not be compressed to 128 KiB.");
 }finally{bitmap.close();}
}
function node(tag,text="",cls=""){const el=document.createElement(tag);el.textContent=text;if(cls)el.className=cls;return el;}
function btn(text,fn){const b=node("button",text,buttonClass);b.type="button";b.onclick=fn;return b;}
function validAsset(a){return a&&typeof a.assetId==="string"&&DIGEST.test(a.assetId)&&typeof a.title==="string"&&a.title.length<=100&&["draft","reviewed","retired"].includes(a.status)&&Number.isSafeInteger(a.byteLength)&&a.byteLength>0&&a.byteLength<=MAX_OUTPUT&&Number.isSafeInteger(a.width)&&a.width>0&&a.width<=1920&&Number.isSafeInteger(a.height)&&a.height>0&&a.height<=1920&&a.width*a.height<=2073600;}
export function createDisplayMediaManager({panel,host,call,lease,assertLease}){
 let generation=0,schoolId=null,busy=false,model=null,previewed=null;
 const status=node("p","","sp-muted");status.setAttribute("role","status");
 const title=node("input","","sp-input");title.maxLength=100;title.placeholder="Poster title";title.setAttribute("aria-label","Poster title");
 const file=node("input","","sp-input");file.type="file";file.accept="image/jpeg,image/png";file.setAttribute("aria-label","Poster image");
 const preview=node("div","","space-y-2"),list=node("div","","grid gap-2");
 const refresh=btn("Refresh media",()=>void run(load));
 const upload=btn("Save private draft",()=>void run(async check=>{
   const revision=model.revision,name=title.value.trim(),source=file.files?.[0];
   if(!name||!source)throw Error("Enter a title and choose an image.");
   status.textContent="Decoding and compressing image…";
   const image=await prepareDisplayPoster(source);check();
   await call("display_media_create",{expectedRevision:revision,title:name,image});check();
   title.value="";file.value="";await load(check,"Private media draft saved.");
 }));
 const fields=node("div","","grid gap-2");fields.append(title,file,upload,node("p","JPEG or PNG up to 5 MiB; converted locally to bounded JPEG. No external URLs. Reviewed media is not published.","sp-muted"));
 host.replaceChildren(refresh,status,fields,preview,list);
 function sync(){refresh.disabled=busy||!schoolId;fields.hidden=!model;title.disabled=file.disabled=upload.disabled=busy||!model;for(const b of list.querySelectorAll("button"))b.disabled=busy;for(const b of preview.querySelectorAll("button,input"))b.disabled=busy;}
 function clearPreview(){previewed=null;preview.replaceChildren();}
 function reset(){generation++;schoolId=null;busy=false;model=null;title.value=file.value="";clearPreview();list.replaceChildren();status.textContent="";panel.open=false;panel.hidden=true;sync();}
 function show(id){reset();schoolId=id;panel.hidden=false;sync();}
 function render(){
   list.replaceChildren();if(!model)return;
   list.append(node("p",model.assets.length+" of "+model.limit+" retained assets · including retired images","sp-muted"));
   for(const asset of model.assets){
     const row=node("div","","rounded border p-3 space-y-2");row.append(node("p",asset.title,"font-bold break-words"),node("p",asset.status+" · "+asset.width+" × "+asset.height+" · "+Math.ceil(asset.byteLength/1024)+" KiB","sp-muted"));
     row.append(btn("View image",()=>void run(check=>inspect(asset,check))));list.append(row);
   }
 }
 async function load(check,message=""){
   clearPreview();const result=await call("display_media_list");check();
   if(result?.schoolId!==schoolId||!Number.isSafeInteger(result.revision)||result.revision<0||result.limit!==30||!Array.isArray(result.assets)||result.assets.length>30||!result.assets.every(validAsset))throw Error("Media registry could not be verified.");
   model=result;render();status.textContent=message||"School media library loaded.";
 }
 async function inspect(asset,check){
   clearPreview();const result=await call("display_media_get",{assetId:asset.assetId});check();
   if(result?.schoolId!==schoolId||result.revision!==model.revision||!validAsset(result.asset)||result.asset.assetId!==asset.assetId||result.asset.status!==asset.status)throw Error("Media changed. Refresh the library.");
   const image=result.image;
   if(image?.mime!=="image/jpeg"||typeof image.base64!=="string"||image.base64.length>Math.ceil(MAX_OUTPUT/3)*4||!/^[A-Za-z0-9+/]+={0,2}$/.test(image.base64))throw Error("Image could not be verified.");
   const img=node("img");img.alt="Reviewed image candidate";img.className="max-w-full max-h-80 object-contain rounded border";img.src="data:image/jpeg;base64,"+image.base64;
   await img.decode();check();
   if(img.naturalWidth!==asset.width||img.naturalHeight!==asset.height)throw Error("Decoded image dimensions differ. Refresh or retire the asset.");
   previewed={assetId:asset.assetId,revision:model.revision};
   preview.append(node("h3",asset.title,"font-bold break-words"),img);
   if(asset.status==="draft"){
     const label=node("label","","flex gap-2 items-start"),confirm=node("input");confirm.type="checkbox";label.append(confirm,document.createTextNode("I reviewed this exact image and confirm it is suitable for shared school screens."));
     const approve=btn("Mark reviewed (not published)",()=>void run(async check=>{
       if(!confirm.checked||previewed?.assetId!==asset.assetId||previewed.revision!==model.revision)throw Error("Review and confirm the exact image first.");
       await call("display_media_review",{assetId:asset.assetId,expectedRevision:model.revision,screenSafe:true});check();await load(check,"Image marked reviewed. It is not published.");
     }));
     preview.append(label,approve);
   }
   if(asset.status!=="retired")preview.append(btn("Retire image",()=>{if(window.confirm("Retire this image? Its historical bytes are retained."))void run(async check=>{await call("display_media_retire",{assetId:asset.assetId,expectedRevision:model.revision});check();await load(check,"Image retired.");});}));
   status.textContent="Image decoded for administrative review.";
 }
 async function run(task){
   if(busy||!schoolId)return;const turn=generation;let held;
   try{held=lease();}catch{status.textContent="School context unavailable.";return;}
   const check=()=>{if(turn!==generation)throw Error("School changed.");assertLease(held);};
   busy=true;sync();
   try{await task(check);check();}
   catch(error){if(turn===generation){model=null;clearPreview();list.replaceChildren();status.textContent=error?.code==="functions/permission-denied"?"Media library is not enabled or available for this account.":(error?.message||"Media operation could not be confirmed.")+" Refresh before retrying.";}}
   finally{if(turn===generation){busy=false;sync();}}
 }
 panel.addEventListener("toggle",()=>{if(panel.open&&schoolId&&!model&&!busy)void run(load);if(!panel.open&&!busy)clearPreview();});
 reset();return {show,reset,get busy(){return busy;}};
}
