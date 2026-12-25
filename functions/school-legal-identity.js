"use strict";
// Canonical structured legal identity validation shared by Student Records and
// document preparation. Never split a display name to manufacture legal fields.
const {createHash}=require("node:crypto");
const {TenantAccessError}=require("./tenant-access.js");
function deny(code,message){throw new TenantAccessError(code,message)}
function optional(value,max=500){
  const clean=String(value||"").trim();
  if(clean.length>max)deny("invalid-argument","One of the optional values is too long.");
  return clean||null;
}
function key(...parts){return createHash("sha256").update(JSON.stringify(parts)).digest("hex");}
function normalizeLegalNameReview(input){
  if(!input||typeof input!=="object"||Array.isArray(input))deny("invalid-argument","Enter the structured legal-name review.");
  const state=String(input.state||"unrecorded");
  if(!["unrecorded","recorded","verified"].includes(state))deny("invalid-argument","Choose a legal-name review status.");
  const part=(value,max)=>{
    if(value!==undefined&&value!==null&&typeof value!=="string")deny("invalid-argument","Enter name parts exactly as written on the supporting record.");
    const out=optional(value,max);
    if(out&&/[\x00-\x1f\x7f]/.test(out))deny("invalid-argument","Name parts cannot contain control characters.");
    return out;
  };
  const givenName=part(input.givenName,100),familyName=part(input.familyName,100),middleName=part(input.middleName,100),suffix=part(input.suffix,24);
  const middleNameState=String(input.middleNameState||"unknown"),suffixState=String(input.suffixState||"unknown");
  for(const [choice,value] of [[middleNameState,middleName],[suffixState,suffix]]){
    if(!["unknown","recorded","none"].includes(choice)||Boolean(value)!==(choice==="recorded"))
      deny("invalid-argument","Specify whether a middle name or suffix is recorded, absent, or not yet reviewed.");
  }
  const evidenceReference=part(input.evidenceReference,160);
  if(state==="verified"&&(!givenName||!familyName||middleNameState==="unknown"||suffixState==="unknown"||!evidenceReference||evidenceReference.length<3))
    deny("invalid-argument","Verify given and family names, middle-name/suffix applicability and an official evidence reference.");
  if(state==="unrecorded"&&(givenName||familyName||middleName||suffix||middleNameState!=="unknown"||suffixState!=="unknown"||evidenceReference))
    deny("invalid-argument","Choose Recorded or Verified when supplying legal-name information.");
  return {state,givenName,familyName,middleName,middleNameState,suffix,suffixState,evidenceReference};
}
// Name components are supplementary official identity evidence, not a second login
// identity or a replacement for the existing People display name.
function legalNameIdentityBasis(person){
  return key("legal_name_identity",String(person?.displayName||""),String(person?.birthDate||""));
}
function legalNameReviewCurrent(review,person){
  if(review?.state!=="verified"||!review.verifiedByUid||!review.verifiedAt||review.identityBasis!==legalNameIdentityBasis(person))return false;
  try{return normalizeLegalNameReview(review).state==="verified";}catch{return false;}
}
function academicIdentityProjection({person,profile,lrnVerified}){
 const current=legalNameReviewCurrent(profile?.legalNameReview,person);
 const birth=person?.birthDate,validBirth=typeof birth==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(birth)&&Number.isFinite(Date.parse(birth+"T00:00:00Z"))&&new Date(birth+"T00:00:00Z").toISOString().slice(0,10)===birth;
 const lrn=lrnVerified&&typeof profile?.lrn==="string"&&/^\d{12}$/.test(profile.lrn)?profile.lrn:null;
 const sex=["male","female"].includes(profile?.sex)?profile.sex:null;
 const name=current?normalizeLegalNameReview(profile.legalNameReview):null;
 const blockers=[];
 if(!name)blockers.push("Structured legal name requires current Registrar verification.");
 if(!lrn)blockers.push("Learner reference number requires current verification.");
 if(!validBirth)blockers.push("Birth date requires official identity review.");
 if(!sex)blockers.push("Recorded sex requires official identity review.");
 return {state:blockers.length?"review_required":"fields_available",legalName:name?{givenName:name.givenName,familyName:name.familyName,middleName:name.middleName,middleNameState:name.middleNameState,suffix:name.suffix,suffixState:name.suffixState}:null,
   legalNameIdentityBasis:current?profile.legalNameReview.identityBasis:null,legalNameEvidenceDigest:current?key("legal_name_review",name,profile.legalNameReview.verifiedByUid):null,
   lrn,birthDate:validBirth?birth:null,sex,blockers};
}
module.exports={normalizeLegalNameReview,legalNameIdentityBasis,legalNameReviewCurrent,academicIdentityProjection};
