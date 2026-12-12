"use strict";
const {createHmac,createCipheriv,createDecipheriv,randomBytes,randomInt,createHash}=require("node:crypto");
const {departmentalScope}=require("./school-display-channel-types.js");
// Crockford base32 without I, L, O or U. 32^8 = 2^40.
const ALPHABET="0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const FORMATS=Object.freeze({numeric:"numeric12_v1",alphanumeric:"base32_8_v2"});
function accessCodeFormat(code){
  if(typeof code!=="string")return null;
  if(/^[0-9]{12}$/.test(code))return FORMATS.numeric;
  if(/^[0-9A-HJKMNP-TV-Z]{8}$/.test(code))return FORMATS.alphanumeric;
  return null;
}
function randomCode(){
  return Array.from({length:8},()=>ALPHABET[randomInt(ALPHABET.length)]).join("");
}
const KEY=/^[A-Za-z0-9_-]{43}$/;
function derive(secret,purpose){
  if(typeof secret!=="string"||!KEY.test(secret))return null;
  const key=Buffer.from(secret,"base64url");
  if(key.length!==32||key.toString("base64url")!==secret)return null;
  return createHmac("sha256",key).update("adminerva-tv-access-code-v1:"+purpose).digest();
}
function codeKey(secret,code){
  const key=derive(secret,"lookup");
  return key&&accessCodeFormat(code)?createHmac("sha256",key).update(code).digest("base64url"):null;
}
function codeRef(db,key){return db.doc("system_private/class_tv_codes/entries/"+key);}
const ID=/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;
function classroomScope(scope){
 if(!scope||![scope.schoolId,scope.sectionId,scope.yearId].every(value=>typeof value==="string"&&ID.test(value)))return null;
 const channelId=createHash("sha256").update(JSON.stringify([scope.yearId,scope.sectionId])).digest("hex");
 if(scope.channelId!==undefined&&scope.channelId!==channelId)return null;
 if((scope.channelType!==undefined||scope.displayMode!==undefined)&&
   !(scope.channelType==="classroom"&&scope.displayMode==="operational_tv"))return null;
 return {schoolId:scope.schoolId,sectionId:scope.sectionId,yearId:scope.yearId,channelId,channelType:"classroom",displayMode:"operational_tv"};
}
function codeIndexRecord({scope,epoch,format,now}){
 const classroom=classroomScope(scope),department=departmentalScope(scope);
 if(!Number.isSafeInteger(epoch)||epoch<1||!Number.isSafeInteger(now)||now<0||!Object.values(FORMATS).includes(format)||
   (!classroom&&(!department||format!==FORMATS.alphanumeric)))return null;
 return {...(classroom||department),schemaVersion:2,codeFormat:format,pinEpoch:epoch,issuedAtMs:now};
}
// Retired entries reserve the same global HMAC key forever. Omit active
// generation and classroom routing fields so older readers cannot pair them.
function retiredCodeIndexRecord({scope,epoch,format,now}){
 const active=codeIndexRecord({scope,epoch,format,now});
 if(!active)return null;
 const {schoolId,channelId,channelType,displayMode,codeFormat}=active;
 return {schemaVersion:2,state:"retired",schoolId,channelId,channelType,displayMode,codeFormat,
   retiredEpoch:epoch,retiredAtMs:now};
}
function binding(scope,epoch,key){
 if(!Number.isSafeInteger(epoch)||epoch<1)return null;
 const classroom=classroomScope(scope);
 // Preserve every issued classroom ciphertext, including legacy numeric codes.
 if(classroom)return Buffer.from(JSON.stringify([classroom.schoolId,classroom.sectionId,classroom.yearId,epoch,key]));
 const department=departmentalScope(scope);
 return department?Buffer.from(JSON.stringify(["adminerva-display-channel-v1",department.schoolId,department.channelId,
   department.channelType,department.displayMode,epoch,key])):null;
}
async function allocateCode({db,tx,scope,epoch,secret,format=FORMATS.numeric}){
  const key=derive(secret,"encryption");
  if(!key||!codeIndexRecord({scope,epoch,format,now:0}))return null;
  for(let i=0;i<8;i++){
    const code=format===FORMATS.alphanumeric?randomCode():String(randomInt(1_000_000_000_000)).padStart(12,"0");
    const lookup=codeKey(secret,code),ref=codeRef(db,lookup);
    // Active entries and permanent retired reservations block allocation.
    const snapshot=await tx.get(ref);
    if(snapshot.exists===true||snapshot.data()!==undefined)continue;
    const nonce=randomBytes(12),cipher=createCipheriv("aes-256-gcm",key,nonce);
    const aad=binding(scope,epoch,lookup);
    if(!aad)return null;
    cipher.setAAD(aad);
    const encrypted=Buffer.concat([nonce,cipher.update(code,"ascii"),cipher.final(),cipher.getAuthTag()]).toString("base64url");
    return {code,ref,fields:{accessCodeKey:lookup,accessCodeCipher:encrypted,accessCodeFormat:format}};
  }
  return null;
}
function recoverCode({scope,config,secret}){
  const key=derive(secret,"encryption");
  if(!key||!KEY.test(config?.accessCodeKey||"")||typeof config.accessCodeCipher!=="string")return null;
  try{
    const bytes=Buffer.from(config.accessCodeCipher,"base64url");
    const format=config.accessCodeFormat??FORMATS.numeric;
    const length=format===FORMATS.numeric?12:format===FORMATS.alphanumeric?8:0;
    if(!length||bytes.length!==28+length)return null;
    const cipher=createDecipheriv("aes-256-gcm",key,bytes.subarray(0,12));
    if(!classroomScope(scope)&&format!==FORMATS.alphanumeric)return null;
    const aad=binding(scope,config.pinEpoch,config.accessCodeKey);
    if(!aad)return null;
    cipher.setAAD(aad);
    cipher.setAuthTag(bytes.subarray(12+length));
    const code=Buffer.concat([cipher.update(bytes.subarray(12,12+length)),cipher.final()]).toString("ascii");
    return accessCodeFormat(code)===format&&codeKey(secret,code)===config.accessCodeKey?code:null;
  }catch{return null;}
}
module.exports={codeKey,codeRef,allocateCode,recoverCode,accessCodeFormat,codeIndexRecord,retiredCodeIndexRecord,FORMATS};
