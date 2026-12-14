import test from "node:test";
import assert from "node:assert/strict";
import drafts from "../functions/school-document-template-drafts.js";
const settings={title:"Example",department:"",paperSize:"custom",widthMm:215.9,heightMm:330.2,orientation:"portrait",margins:{top:10,right:10,bottom:10,left:10},labels:{competency:"Competency"},signatureLabels:{teacher:"Instructor"},useSchoolLogo:true};
test("valid draft configuration and revision projection",()=>{
 const v=drafts.normalizeDraft("remediation-log",settings);assert.equal(v.heightMm,330.2);
 assert.equal(drafts.projectDraft(null,"school-a","remediation-log").revision,0);
 assert.equal(drafts.projectDraft({schoolId:"school-a",templateId:"remediation-log",revision:1,state:"draft",settings:v},"school-a","remediation-log").revision,1);
});
test("reject foreign scope, unknown fields and unsupported issuance",()=>{
 assert.throws(()=>drafts.normalizeDraft("certificate_of_enrollment",settings));
 assert.throws(()=>drafts.normalizeDraft("remediation-log",{...settings,labels:{unknown:"x"}}));
 assert.throws(()=>drafts.projectDraft({schoolId:"school-b",templateId:"remediation-log",revision:1,state:"draft",settings},"school-a","remediation-log"));
 assert.throws(()=>drafts.projectDraft({schoolId:"school-a",templateId:"remediation-log",revision:1,state:"issued",settings},"school-a","remediation-log"));
});
test("reject unsafe page values and empty required labels",()=>{
 assert.throws(()=>drafts.normalizeDraft("remediation-log",{...settings,paperSize:"a4; color:red"}));
 assert.throws(()=>drafts.normalizeDraft("remediation-log",{...settings,signatureLabels:{teacher:""}}));
 assert.throws(()=>drafts.normalizeDraft("remediation-log",{...settings,margins:{...settings.margins,left:100}}));
});
