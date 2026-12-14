/** Re-encode locally, stripping source metadata; never transmit original artwork. */
export async function compressDocumentLetterhead(file){
 if(!file||!["image/png","image/jpeg","image/webp"].includes(file.type)||file.size>5*1024*1024)throw Error("Choose a PNG, JPEG or WebP image up to 5 MB.");
 const image=await createImageBitmap(file);
 try{
  if(!image.width||!image.height||image.width>8192||image.height>8192||image.width/image.height<2)throw Error("Choose a horizontal banner at least twice as wide as it is tall.");
  for(const maxWidth of [1600,1200,900]){
   const scale=Math.min(1,maxWidth/image.width,600/image.height);
   const canvas=document.createElement("canvas");canvas.width=Math.floor(image.width*scale);canvas.height=Math.floor(image.height*scale);
   if(canvas.height<1||canvas.width/canvas.height<2)continue;
   const ctx=canvas.getContext("2d");if(!ctx)throw Error("Image processing unavailable.");
   ctx.fillStyle="white";ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(image,0,0,canvas.width,canvas.height);
   for(const quality of [.9,.8,.65,.5]){
    const uri=canvas.toDataURL("image/jpeg",quality),base64=uri.slice(23);
    if(uri.startsWith("data:image/jpeg;base64,")&&base64.length<=174760)return {mime:"image/jpeg",base64};
   }
  }
  throw Error("Banner is too detailed to compress. Choose simpler artwork.");
 }finally{image.close();}
}
export function letterheadDataUri(value,schoolId){
 if(value?.schoolId!==schoolId||!Number.isSafeInteger(value.revision)||value.revision<1||value.image?.mime!=="image/jpeg"||
   typeof value.image.base64!=="string"||value.image.base64.length>174764||! /^[A-Za-z0-9+/]+={0,2}$/.test(value.image.base64))return null;
 return "data:image/jpeg;base64,"+value.image.base64;
}
