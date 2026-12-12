"use strict";
const {createHmac,createCipheriv,createDecipheriv,randomBytes,randomInt}=require("node:crypto");
const CODE=/^[0-9]{12}$/;
const KEY=/^[A-Za-z0-9_-]{43}$/;
function derive(secret,purpose){
  if(typeof secret!=="string"||!KEY.test(secret))return null;
  const key=Buffer.from(secret,"base64url");
  if(key.length!==32||key.toString("base64url")!==secret)return null;
  return createHmac("sha256",key).update("adminerva-tv-access-code-v1:"+purpose).digest();
}
function codeKey(secret,code){
  const key=derive(secret,"lookup");
  return key&&typeof code==="string"&&CODE.test(code)?createHmac("sha256",key).update(code).digest("base64url"):null;
}
function codeRef(db,key){return db.doc("system_private/class_tv_codes/entries/"+key);}
function binding(scope,epoch,key){return Buffer.from(JSON.stringify([scope.schoolId,scope.sectionId,scope.yearId,epoch,key]));}
async function allocateCode({db,tx,scope,epoch,secret}){
  const key=derive(secret,"encryption");
  if(!key)return null;
  for(let i=0;i<8;i++){
    const code=String(randomInt(1_000_000_000_000)).padStart(12,"0");
    const lookup=codeKey(secret,code),ref=codeRef(db,lookup);
    if((await tx.get(ref)).data())continue;
    const nonce=randomBytes(12),cipher=createCipheriv("aes-256-gcm",key,nonce);
    cipher.setAAD(binding(scope,epoch,lookup));
    const encrypted=Buffer.concat([nonce,cipher.update(code,"ascii"),cipher.final(),cipher.getAuthTag()]).toString("base64url");
    return {code,ref,fields:{accessCodeKey:lookup,accessCodeCipher:encrypted}};
  }
  return null;
}
function recoverCode({scope,config,secret}){
  const key=derive(secret,"encryption");
  if(!key||!KEY.test(config?.accessCodeKey||"")||typeof config.accessCodeCipher!=="string")return null;
  try{
    const bytes=Buffer.from(config.accessCodeCipher,"base64url");
    if(bytes.length!==40)return null;
    const cipher=createDecipheriv("aes-256-gcm",key,bytes.subarray(0,12));
    cipher.setAAD(binding(scope,config.pinEpoch,config.accessCodeKey));
    cipher.setAuthTag(bytes.subarray(24));
    const code=Buffer.concat([cipher.update(bytes.subarray(12,24)),cipher.final()]).toString("ascii");
    return codeKey(secret,code)===config.accessCodeKey?code:null;
  }catch{return null;}
}
module.exports={codeKey,codeRef,allocateCode,recoverCode};
