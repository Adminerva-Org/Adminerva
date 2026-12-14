import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import branding from "../functions/school-branding.js";
const require=createRequire(new URL("../functions/package.json",import.meta.url));
const jpeg=require("jpeg-js");
function banner(width,height){
 const data=Buffer.alloc(width*height*4,255);
 return {mime:"image/jpeg",base64:Buffer.from(jpeg.encode({width,height,data},80).data).toString("base64")};
}
test("letterhead supports bounded real JPEG banner, not public-logo limits",()=>{
 const image=banner(600,150);
 assert.deepEqual(branding.schoolLetterhead(image),image);
 assert.equal(branding.schoolLogo(image),null);
 assert.equal(branding.schoolLetterhead(banner(200,200)),null);
 assert.equal(branding.schoolLetterhead(banner(1601,300)),null);
 assert.equal(branding.schoolLetterhead({mime:"image/svg+xml",base64:"AAAA"}),null);
 const bytes=Buffer.from(image.base64,"base64");
 const metadata=Buffer.concat([bytes.subarray(0,2),Buffer.from([255,225,0,2]),bytes.subarray(2)]);
 assert.equal(branding.schoolLetterhead({mime:"image/jpeg",base64:metadata.toString("base64")}),null);
});
test("trusted re-encoding and ownership projection",async()=>{
 const image=await branding.sanitizeSchoolLetterhead(banner(600,150));
 assert.ok(image);assert.ok(branding.schoolLetterhead(image));
 assert.deepEqual(branding.letterheadProjection(null,"a"),{schoolId:"a",revision:0,image:null});
 assert.equal(branding.letterheadProjection({schoolId:"b",revision:1,image},"a"),null);
 assert.deepEqual(branding.letterheadProjection({schoolId:"a",revision:2,image:null},"a"),{schoolId:"a",revision:2,image:null});
 assert.equal(await branding.sanitizeSchoolLetterhead({mime:"image/jpeg",base64:"AAAA"}),null);
});
