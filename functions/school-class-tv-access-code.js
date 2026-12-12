"use strict";
const {createHmac,createCipheriv,createDecipheriv,randomBytes,randomInt}=require("node:crypto");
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
function binding(scope,epoch,key){return Buffer.from(JSON.stringify([scope.schoolId,scope.sectionId,scope.yearId,epoch,key]));}
async function allocateCode({db,tx,scope,epoch,secret,format=FORMATS.numeric}){
  const key=derive(secret,"encryption");
  if(!key||!Object.values(FORMATS).includes(format))return null;
  for(let i=0;i<8;i++){
    const code=format===FORMATS.alphanumeric?randomCode():String(randomInt(1_000_000_000_000)).padStart(12,"0");
    const lookup=codeKey(secret,code),ref=codeRef(db,lookup);
    if((await tx.get(ref)).data())continue;
    const nonce=randomBytes(12),cipher=createCipheriv("aes-256-gcm",key,nonce);
    cipher.setAAD(binding(scope,epoch,lookup));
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
    cipher.setAAD(binding(scope,config.pinEpoch,config.accessCodeKey));
    cipher.setAuthTag(bytes.subarray(12+length));
    const code=Buffer.concat([cipher.update(bytes.subarray(12,12+length)),cipher.final()]).toString("ascii");
    return accessCodeFormat(code)===format&&codeKey(secret,code)===config.accessCodeKey?code:null;
  }catch{return null;}
}
module.exports={codeKey,codeRef,allocateCode,recoverCode,accessCodeFormat,FORMATS};
