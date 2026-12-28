import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeSchoolDocumentLayout as normalize,schoolDocumentPageRule as pageRule} from './school-document-layout.mjs';
const scope={schoolId:'school-a',templateId:'remediation-log',revision:2};
const input={...scope,paperSize:'a4',orientation:'portrait',margins:{top:12,right:10,bottom:12,left:10}};
test('school layout supports explicit paper sizes and orientation',()=>{
 assert.equal(pageRule(input,scope),'@page { size: 210mm 297mm; margin: 12mm 10mm 12mm 10mm; }');
 assert.equal(normalize({...input,paperSize:'legal',orientation:'landscape'},scope).widthMm,355.6);
 assert.equal(normalize({...input,paperSize:'letter'},scope).heightMm,279.4);
 assert.equal(normalize({...input,paperSize:'custom',widthMm:200,heightMm:330,orientation:'landscape'},scope).widthMm,330);
});
test('foreign school or stale template revision is rejected',()=>{
 assert.throws(()=>normalize(input,{...scope,schoolId:'school-b'}),/scope/);
 assert.throws(()=>normalize(input,{...scope,revision:3}),/scope/);
 assert.throws(()=>normalize(input,{...scope,templateId:'another-form'}),/scope/);
});
test('unsafe or unusable layout cannot generate CSS',()=>{
 assert.throws(()=>pageRule({...input,paperSize:'a4; color:red'},scope));
 assert.throws(()=>pageRule({...input,margins:{...input.margins,left:'10; color:red'}},scope));
 assert.throws(()=>pageRule({...input,paperSize:'custom',widthMm:80,heightMm:80,margins:{top:40,right:40,bottom:40,left:40}},scope));
 assert.throws(()=>pageRule({...input,paperSize:'custom',widthMm:Infinity,heightMm:300},scope));
});
