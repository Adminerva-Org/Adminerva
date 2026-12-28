import {normalizeSchoolDocumentLayout,schoolDocumentPageRule} from "./school-document-layout.mjs";
/** Blank preview only. Domain owners retain validation, permissions and approval. */
const forms=Object.freeze({
 "remediation-log":{title:"Remediation Log",fields:[["student","Student name"],["section","Grade and section"],["subject","Subject"],["topic","Topic"],["period","Week / date"],["competency","Competency"],["activities","Remediation activities"],["timeframe","Frequency / timeframe"],["narrative","Brief narrative report"]],signatures:[["teacher","Prepared by: Teacher"],["coordinator","Reviewed by: Subject Area Coordinator"]]},
 "assessment-reflection":{title:"Post-Assessment Reflective Report",fields:[["subject","Subject"],["period","Assessment period"],["overall","Overall analysis"],["competency","Competency-based analysis"],["action","Reflective action"]],signatures:[["teacher","Prepared by: Teacher"]]},
 "activity-consent":{title:"Student Activity Consent Form",fields:[["student","Student name"],["section","Grade and section"],["student-number","Student number"],["department","Sponsoring department"],["activity","Activity"],["venue","Venue"],["schedule","Date and time"],["supervisor","Staff-in-charge"],["terms","Approved activity information and consent terms"],["contact","Parent / guardian contact"]],signatures:[["guardian","Parent / guardian"],["student","Student"],["staff","Staff-in-charge"]]}
});
const clean=(value,max,label)=>{
 if(typeof value!=="string"||!value.trim()||value.length>max||/[\u0000-\u001f\u007f]/.test(value))throw Error("Invalid "+label+".");
 return value.trim();
};
const plain=v=>v&&typeof v==="object"&&!Array.isArray(v);
export function buildBlankSchoolForm(input,{schoolId,templateId,revision,schoolName}={}){
 const layout=normalizeSchoolDocumentLayout(input,{schoolId,templateId,revision});
 const def=Object.hasOwn(forms,templateId)?forms[templateId]:null;
 if(!def)throw Error("Unsupported domain form.");
 if(!plain(input.labels??{})||!plain(input.signatureLabels??{}))throw Error("Invalid field labels.");
 const fields=new Map(def.fields),sigs=new Map(def.signatures);
 for(const k of Object.keys(input.labels??{}))if(!fields.has(k))throw Error("Unsupported field.");
 for(const k of Object.keys(input.signatureLabels??{}))if(!sigs.has(k))throw Error("Unsupported signatory slot.");
 return Object.freeze({schoolId,templateId,revision,schoolName:clean(schoolName,160,"school name"),
  department:input.department===undefined||input.department===""?"":clean(input.department,120,"department"),
  title:input.title===undefined?def.title:clean(input.title,120,"document title"),
  fields:Object.freeze(def.fields.map(([id,label])=>Object.freeze({id,label:clean(input.labels?.[id]??label,120,"field label")}))),
  signatures:Object.freeze(def.signatures.map(([id,label])=>Object.freeze({id,label:clean(input.signatureLabels?.[id]??label,120,"signature label")}))),
  layout,pageRule:schoolDocumentPageRule(input,{schoolId,templateId,revision}),state:"blank_draft",issuanceAuthorized:false});
}
/** DOM-only draft projection. No HTML injection, copied signatures or learner data. */
export function renderBlankSchoolForm(doc,model){
 if(!doc||typeof doc.createElement!=="function"||model?.state!=="blank_draft"||model.issuanceAuthorized!==false)throw Error("Blank form preview required.");
 const el=(tag,text="")=>{const n=doc.createElement(tag);n.textContent=text;return n;};
 const article=el("article");article.className="av-school-form-preview";
 article.append(el("p","DRAFT — NOT ISSUED"),el("h2",model.schoolName));
 if(model.department)article.append(el("p",model.department));
 article.append(el("h3",model.title));
 for(const field of model.fields){
  const section=el("section");section.append(el("strong",field.label),el("p","________________________________________"));
  article.append(section);
 }
 for(const signature of model.signatures){
  const section=el("section");section.append(el("p","________________________________________"),el("p",signature.label+" / Date"));
  article.append(section);
 }
 return article;
}
