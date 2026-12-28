import test from "node:test";
import assert from "node:assert/strict";
import {buildBlankSchoolForm as build,renderBlankSchoolForm as render} from "./school-form-preview.mjs";
const scope={schoolId:"school-a",templateId:"remediation-log",revision:1,schoolName:"Example School"};
const input={schoolId:scope.schoolId,templateId:scope.templateId,revision:1,paperSize:"a4",orientation:"portrait",margins:{top:12,right:10,bottom:12,left:10}};
test("required fields and signature slots remain present",()=>{
 const m=build({...input,labels:{competency:"Learning competency"},signatureLabels:{teacher:"Instructor"}},scope);
 assert.equal(m.fields.length,9);assert.equal(m.signatures.length,2);
 assert.equal(m.fields.find(f=>f.id==="competency").label,"Learning competency");
 assert.equal(m.issuanceAuthorized,false);assert.match(m.pageRule,/210mm 297mm/);
});
test("foreign scope and unknown fields cannot generate preview",()=>{
 assert.throws(()=>build(input,{...scope,schoolId:"school-b"}));
 assert.throws(()=>build({...input,labels:{newField:"x"}},scope));
 assert.throws(()=>build({...input,labels:{competency:""}},scope));
});
test("renderer uses text nodes and explicit draft status",()=>{
 const doc={createElement:tag=>({tag,textContent:"",children:[],append(...nodes){this.children.push(...nodes);}})};
 const model=build({...input,title:"<script>Example</script>"},scope);
 const article=render(doc,model);
 assert.equal(article.children[0].textContent,"DRAFT — NOT ISSUED");
 assert.ok(article.children.some(n=>n.textContent==="<script>Example</script>"));
 assert.throws(()=>render(doc,{...model,state:"issued"}));
});
