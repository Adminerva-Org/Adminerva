/** Single-adviser invariant against actual Firestore transactions. Never run against production. */
import test,{before,after} from "node:test";
import assert from "node:assert/strict";
import {initializeApp,deleteApp} from "firebase-admin/app";
import {getFirestore} from "firebase-admin/firestore";
import {initializeTestEnvironment} from "@firebase/rules-unit-testing";
import {readFileSync} from "node:fs";
import academics from "../functions/school-academics.js";
let app,db,env,service;
const schoolId="adviser-school",prefix="schools/"+schoolId+"/";
const auth=uid=>({uid,token:{email_verified:true,email:uid+"@example.test"}});
const call=(uid,data)=>service({auth:auth(uid),data:{schoolId,...data}});
const assign=(uid,sectionId,yearId="year-a",teacherUid="teacher-a",expectedRevision=0)=>call(uid,{action:"set_section_adviser",sectionId,yearId,teacherUid,expectedRevision});
before(async()=>{
 assert.match(process.env.FIRESTORE_EMULATOR_HOST||"",/^(?:127\.0\.0\.1|localhost):\d+$/);
 const projectId="demo-adminerva-security";
 env=await initializeTestEnvironment({projectId,firestore:{rules:readFileSync("firestore.rules","utf8")}});
 await env.clearFirestore();
 app=initializeApp({projectId},"adviser-invariant-test");db=getFirestore(app);
 service=academics.createSchoolAcademicsService({db});
 const records={"platform_schools/adviser-school":{state:"pilot"}};
 for(const uid of ["admin-a","admin-b","teacher-a","teacher-b","student-a"]){
  records[prefix+"memberships/"+uid]={schoolId,status:"active",roles:[uid.startsWith("admin")?"school_admin":uid.startsWith("teacher")?"teacher":"student"]};
 }
 for(const id of ["section-a","section-b","section-c"])records[prefix+"sections/"+id]={schoolId,status:"active"};
 for(const id of ["year-a","year-b"])records[prefix+"academic_years/"+id]={schoolId,status:"active"};
 await Promise.all(Object.entries(records).map(([path,data])=>db.doc(path).set(data)));
});
after(async()=>{await env?.cleanup();if(app)await deleteApp(app);});
test("simultaneous assignments permit only one active section, retain history, and isolate roles and years",async()=>{
 const race=await Promise.allSettled([assign("admin-a","section-a"),assign("admin-b","section-b")]);
 assert.equal(race.filter(x=>x.status==="fulfilled").length,1,JSON.stringify(race));
 const rejected=race.find(x=>x.status==="rejected");
 assert.equal(rejected.reason.code,"failed-precondition");
 const winner=race.find(x=>x.status==="fulfilled").value.sectionId;
 const other=winner==="section-a"?"section-b":"section-a";
 const snapshot=()=>db.collection(prefix+"section_advisers").where("teacherUid","==","teacher-a").get();
 let docs=(await snapshot()).docs.map(doc=>doc.data());
 assert.equal(docs.filter(row=>row.status==="active"&&row.yearId==="year-a").length,1);
 assert.deepEqual(await call("teacher-a",{action:"my_advisory_navigation"}),{schoolId,hasAdvisory:true});
 assert.deepEqual(await call("teacher-b",{action:"my_advisory_navigation"}),{schoolId,hasAdvisory:false});
 await assert.rejects(call("student-a",{action:"my_advisory_navigation"}),{code:"permission-denied"});
 await assert.rejects(assign("teacher-a",other),{code:"permission-denied"});
 await assert.rejects(assign("admin-a",other),{code:"failed-precondition"});
 await call("admin-a",{action:"end_section_adviser",sectionId:winner,yearId:"year-a",expectedRevision:1,reason:"Approved advisory reassignment"});
 assert.deepEqual(await call("teacher-a",{action:"my_advisory_navigation"}),{schoolId,hasAdvisory:false});
 await assign("admin-b",other);
 await assign("admin-a","section-c","year-b");
 docs=(await snapshot()).docs.map(doc=>doc.data());
 assert.equal(docs.filter(row=>row.yearId==="year-a"&&row.status==="active").length,1);
 assert.equal(docs.filter(row=>row.yearId==="year-a"&&row.status==="ended").length,1);
 assert.equal(docs.filter(row=>row.yearId==="year-b"&&row.status==="active").length,1);
 assert.equal(docs.find(row=>row.yearId==="year-a"&&row.status==="ended").sectionId,winner);
});
