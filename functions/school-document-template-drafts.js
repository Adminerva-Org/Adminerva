"use strict";
// Draft presentation settings only; existing domain records and credential templates are unchanged.
const forms=Object.freeze({
 "remediation-log":{fields:["student","section","subject","topic","period","competency","activities","timeframe","narrative"],signatures:["teacher","coordinator"]},
 "assessment-reflection":{fields:["subject","period","overall","competency","action"],signatures:["teacher"]},
 "activity-consent":{fields:["student","section","student-number","department","activity","venue","schedule","supervisor","terms","contact"],signatures:["guardian","student","staff"]}
});
const sizes={a4:[210,297],letter:[215.9,279.4],legal:[215.9,355.6]};
const plain=v=>v&&typeof v==="object"&&!Array.isArray(v);
function text(v,max,empty=false){
 if(typeof v!=="string"||v.length>max||/[\x00-\x1f\x7f]/.test(v)||(!empty&&!v.trim()))throw Error("Invalid template text.");
 return v.trim();
}
function mm(v,min,max){return typeof v==="number"&&Number.isFinite(v)&&v>=min&&v<=max&&Math.abs(Math.round(v*10)-v*10)<1e-8;}
function labels(v,keys){
 if(!plain(v))throw Error("Invalid labels.");
 const out={};
 for(const k of Object.keys(v)){if(!keys.includes(k))throw Error("Unknown template slot.");out[k]=text(v[k],120);}
 return out;
}
function templateId(v){if(!Object.hasOwn(forms,v))throw Error("Unsupported form.");return v;}
function normalizePaperLayout(input){
 if(!plain(input)||!["portrait","landscape"].includes(input.orientation)||!plain(input.margins))throw Error("Invalid layout.");
 const paperSize=input.paperSize;
 let dimensions;
 if(Object.hasOwn(sizes,paperSize))dimensions=sizes[paperSize];
 else if(paperSize==="custom"&&mm(input.widthMm,80,600)&&mm(input.heightMm,80,600))dimensions=[input.widthMm,input.heightMm].sort((a,b)=>a-b);
 else throw Error("Invalid paper size.");
 const [w,h]=input.orientation==="landscape"?[dimensions[1],dimensions[0]]:dimensions;
 const margins={};
 for(const side of ["top","right","bottom","left"]){if(!mm(input.margins[side],5,40))throw Error("Invalid margin.");margins[side]=input.margins[side];}
 if(w-margins.left-margins.right<50||h-margins.top-margins.bottom<50)throw Error("Insufficient printable area.");
 return {paperSize,orientation:input.orientation,margins,...(paperSize==="custom"?{widthMm:dimensions[0],heightMm:dimensions[1]}:{})};
}
function normalizeDraft(id,input){
 const form=forms[templateId(id)],layout=normalizePaperLayout(input);
 if(typeof input.useSchoolLogo!=="boolean"||(input.useSchoolLetterhead!==undefined&&typeof input.useSchoolLetterhead!=="boolean")||(input.useSchoolLogo&&input.useSchoolLetterhead))throw Error("Choose one header preference.");
 return {title:text(input.title,120),department:text(input.department??"",120,true),...layout,
  labels:labels(input.labels??{},form.fields),signatureLabels:labels(input.signatureLabels??{},form.signatures),useSchoolLogo:input.useSchoolLogo,useSchoolLetterhead:input.useSchoolLetterhead===true};
}
function projectDraft(row,schoolId,id){
 templateId(id);
 if(!row)return {schoolId,templateId:id,revision:0,state:"draft",settings:null};
 if(row.schoolId!==schoolId||row.templateId!==id||row.state!=="draft"||!Number.isSafeInteger(row.revision)||row.revision<1)throw Error("Template scope or revision mismatch.");
 return {schoolId,templateId:id,revision:row.revision,state:"draft",settings:normalizeDraft(id,row.settings)};
}
module.exports={templateId,normalizePaperLayout,normalizeDraft,projectDraft};
