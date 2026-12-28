"use strict";

// Bounded raster-only institutional logo. Public display assets are separate
// from the private profile; the server never fetches user-supplied URLs.
const MAX_LOGO_BYTES=16*1024;
function boundedSchoolJpeg(value,{maxBytes,maxWidth,maxHeight,minAspect=0}){
 if(!value||typeof value!=="object"||Array.isArray(value)||Object.keys(value).sort().join(",")!=="base64,mime"||value.mime!=="image/jpeg"||
    typeof value.base64!=="string"||value.base64.length>Math.ceil(maxBytes/3)*4||! /^[A-Za-z0-9+/]+={0,2}$/.test(value.base64))return null;
 const bytes=Buffer.from(value.base64,"base64");
 if(bytes.length<16||bytes.length>maxBytes||bytes.toString("base64")!==value.base64||bytes[0]!==255||bytes[1]!==216||bytes.at(-2)!==255||bytes.at(-1)!==217)return null;
 let offset=2,width=0,height=0,scan=false;
 while(offset+4<=bytes.length){
   if(bytes[offset++]!==255)return null;
   while(bytes[offset]===255)offset++;
   const marker=bytes[offset++];
   if(offset+2>bytes.length)return null;
   const length=bytes.readUInt16BE(offset);
   if(length<2||offset+length>bytes.length)return null;
   // Reject metadata/comment segments other than a standard JFIF header.
   if((marker>=225&&marker<=239)||marker===254)return null;
   if(marker===224&&(length!==16||bytes.toString("ascii",offset+2,offset+7)!=="JFIF\0"))return null;
   if([192,193,194].includes(marker)){
     if(length<8||width||height)return null;
     height=bytes.readUInt16BE(offset+3);width=bytes.readUInt16BE(offset+5);
   }
   if(marker===218){scan=true;break;}
   offset+=length;
 }
 if(!scan||width<1||height<1||width>maxWidth||height>maxHeight||width/height<minAspect)return null;
 return {mime:"image/jpeg",base64:value.base64};
}
function schoolLogo(value){return boundedSchoolJpeg(value,{maxBytes:MAX_LOGO_BYTES,maxWidth:256,maxHeight:256});}
const MAX_LETTERHEAD_BYTES=128*1024;
function schoolLetterhead(value){
 const parsed=require("./school-display-media.js").posterImage(value);
 return parsed&&parsed.width<=1600&&parsed.height<=600&&parsed.width/parsed.height>=2?{mime:parsed.mime,base64:parsed.base64}:null;
}
async function sanitizeSchoolLetterhead(value){
 if(!schoolLetterhead(value))return null;
 const sanitized=await require("./school-display-media.js").sanitizePoster(value);
 return sanitized?schoolLetterhead({mime:sanitized.mime,base64:sanitized.base64}):null;
}
function letterheadProjection(row,schoolId){
 if(!row)return {schoolId,revision:0,image:null};
 if(row.schoolId!==schoolId||!Number.isSafeInteger(row.revision)||row.revision<1)return null;
 if(row.image===null)return {schoolId,revision:row.revision,image:null};
 const image=schoolLetterhead(row.image);return image?{schoolId,revision:row.revision,image}:null;
}
function brandingProjection(row,schoolId){
 if(!row)return {revision:0,logo:null};
 if(row.schoolId!==schoolId||!Number.isSafeInteger(row.revision)||row.revision<1)return null;
 if(row.logo===null)return {revision:row.revision,logo:null};
 const logo=schoolLogo(row.logo);
 return logo?{revision:row.revision,logo}:null;
}
module.exports={schoolLogo,brandingProjection,MAX_LOGO_BYTES,schoolLetterhead,sanitizeSchoolLetterhead,letterheadProjection,MAX_LETTERHEAD_BYTES};
