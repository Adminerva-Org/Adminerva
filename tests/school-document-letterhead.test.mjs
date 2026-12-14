import test from "node:test";
import assert from "node:assert/strict";
import branding from "../functions/school-branding.js";
// Minimal synthetic JPEG marker stream for structural validation (not a rendered image).
function jpeg(width,height,metadata=false){
 const bytes=Buffer.from([255,216,...(metadata?[255,225,0,2]:[]),255,192,0,8,8,height>>8,height&255,width>>8,width&255,1,255,218,0,2,255,217]);
 return {mime:"image/jpeg",base64:bytes.toString("base64")};
}
test("letterhead supports bounded banner, not public-logo limits",()=>{
 const image=jpeg(1200,300);
 assert.deepEqual(branding.schoolLetterhead(image),image);
 assert.equal(branding.schoolLogo(image),null);
 assert.equal(branding.schoolLetterhead(jpeg(200,200)),null);
 assert.equal(branding.schoolLetterhead(jpeg(1601,300)),null);
 assert.equal(branding.schoolLetterhead(jpeg(1200,300,true)),null);
 assert.equal(branding.schoolLetterhead({mime:"image/svg+xml",base64:"AAAA"}),null);
});
test("letterhead ownership and removal projection",()=>{
 assert.deepEqual(branding.letterheadProjection(null,"a"),{schoolId:"a",revision:0,image:null});
 assert.equal(branding.letterheadProjection({schoolId:"b",revision:1,image:jpeg(1200,300)},"a"),null);
 assert.deepEqual(branding.letterheadProjection({schoolId:"a",revision:2,image:null},"a"),{schoolId:"a",revision:2,image:null});
});
