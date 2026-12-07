/** Single-adviser invariant against actual Firestore transactions. Never run against production. */
import test,{before,after} from "node:test";
import assert from "node:assert/strict";
import {initializeApp,deleteApp} from "firebase-admin/app";
import {getFirestore} from "firebase-admin/firestore";
import {initializeTestEnvironment} from "@firebase/rules-unit-testing";
import {readFileSync} from "node:fs";
import academics from "../functions/school-academics.js";
import attendance from "../functions/school-attendance.js";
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

test("attendance officers are limited to an authorized current-day draft; adviser confirmation locks it",async()=>{
 const tenant="attendance-officer-school",root="schools/"+tenant+"/",yearId="current-year",sectionId="section-a",today=attendance.schoolToday("Asia/Manila");
 const service=attendance.createSchoolAttendanceService({db});
 const invoke=(uid,action,data={})=>service({auth:auth(uid),data:{schoolId:tenant,action,...data}});
 const section={yearId,sectionId};
 const records={
  ["platform_schools/"+tenant]:{state:"pilot",compatibilityMode:"v4_only",provisioningMode:"standard"},
  [root+"configuration/profile"]:{timezone:"Asia/Manila"},
  [root+"academic_years/"+yearId]:{schoolId:tenant,status:"active",startDate:today,endDate:today,name:"Current year"},
  [root+"sections/"+sectionId]:{schoolId:tenant,status:"active",name:"Advisory",programId:"program-a"},
  [root+"section_advisers/"+academics.rowKey(yearId,sectionId,"adviser")]:{schoolId:tenant,yearId,sectionId,teacherUid:"adviser",status:"active"}
 };
 for(const [uid,role] of [["adviser","teacher"],["other-teacher","teacher"],["officer","student"],["ordinary","student"],["other-officer","student"]]){
  records[root+"memberships/"+uid]={schoolId:tenant,status:"active",roles:[role]};
  if(role==="student"){
   records[root+"people/"+uid]={schoolId:tenant,kind:"student",status:"active",authUid:uid,displayName:uid,studentNumber:"000"+uid};
   records[root+"student_registrations/"+uid]={schoolId:tenant,yearId,sectionId,termId:"term-a",programId:"program-a",personId:uid,status:"active"};
  }
 }
 await Promise.all(Object.entries(records).map(([path,data])=>db.doc(path).set(data)));
 const grant=(uid,personId,enabled,expectedRevision)=>invoke(uid,"officer_set",{...section,personId,enabled,expectedRevision});
 const mark=(revision,status="present")=>({date:today,expectedRevision:revision,entries:["officer","ordinary","other-officer"].map(personId=>({personId,status:personId==="ordinary"?status:"present"}))});
 assert.deepEqual(await invoke("ordinary","officer_access"),{schoolId:tenant,available:false});
 await assert.rejects(invoke("ordinary","officer_today"),{code:"permission-denied"});
 await assert.rejects(grant("other-teacher","officer",true,0),{code:"permission-denied"});
 await assert.rejects(grant("officer","officer",true,0),{code:"permission-denied"});
 const grantResult=await grant("adviser","officer",true,0);assert.equal(grantResult.revision,1);
 await grant("adviser","other-officer",true,0);
 await assert.rejects(grant("adviser","officer",false,0),{code:"failed-precondition"});
 assert.deepEqual(await invoke("officer","officer_access"),{schoolId:tenant,available:true});
 const first=await invoke("officer","officer_today",{date:"1999-01-01",sectionId:"wrong"});
 assert.equal(first.date,today);assert.equal(first.sectionId,sectionId);assert.equal(first.students.length,3);
 assert.ok(first.students.every(row=>Object.keys(row).sort().join(",")==="name,personId,status"));
 await assert.rejects(invoke("officer","section_day",{...section,date:today}),{code:"permission-denied"});
 await assert.rejects(invoke("officer","save_section_day",{...section,...mark(0)}),{code:"permission-denied"});
 await assert.rejects(invoke("officer","officer_submit",{...mark(0),date:"1999-01-01"}),{code:"failed-precondition"});
 await assert.rejects(invoke("officer","officer_submit",{...mark(0),entries:[{personId:"outsider",status:"absent"}]}),{code:"permission-denied"});
 await assert.rejects(invoke("officer","officer_submit",{...mark(0),entries:mark(0).entries.map(row=>({...row,note:"private"}))}),{code:"invalid-argument"});
 const submitted=await invoke("officer","officer_submit",mark(0,"absent"));assert.equal(submitted.revision,1);
 assert.equal((await db.collection(root+"attendance_days").get()).size,0);
 const loaded=await invoke("adviser","section_day",{...section,date:today});
 assert.equal(loaded.studentDraftPending,true);assert.equal(loaded.draftPendingRevision,1);
 assert.equal(loaded.studentDraft.marks.ordinary,"absent");
 assert.equal(loaded.students.find(row=>row.personId==="ordinary").status,"unmarked");
 await assert.rejects(invoke("adviser","save_section_day",{...section,...mark(0),dayType:"instruction"}),{code:"failed-precondition"});
 const review=await invoke("adviser","officer_review",{...section,date:today});
 assert.equal(review.draft.marks.ordinary,"absent");assert.equal(review.draft.revision,1);
 await invoke("other-officer","officer_submit",mark(1,"late"));
 await assert.rejects(invoke("adviser","save_section_day",{...section,...mark(0),acknowledgedDraftRevision:1,dayType:"instruction"}),{code:"failed-precondition"});
 await assert.rejects(invoke("officer","officer_submit",mark(1,"excused")),{code:"failed-precondition"});
 await assert.rejects(invoke("adviser","save_section_day",{...section,...mark(0),expectedDraftRevision:1,dayType:"instruction"}),{code:"failed-precondition"});
 await grant("adviser","officer",false,1);
 assert.deepEqual(await invoke("officer","officer_access"),{schoolId:tenant,available:false});
 await assert.rejects(invoke("officer","officer_submit",mark(2)),{code:"permission-denied"});
 // A transferred officer loses access even if the grant document remains.
 await db.doc(root+"student_registrations/other-officer").update({sectionId:"section-b"});
 assert.deepEqual(await invoke("other-officer","officer_access"),{schoolId:tenant,available:false});
 await db.doc(root+"student_registrations/other-officer").update({sectionId});
 const final=await invoke("adviser","save_section_day",{...section,...mark(0,"late"),expectedDraftRevision:2,dayType:"instruction"});
 assert.equal(final.revision,1);
 const after=await invoke("other-officer","officer_today");assert.equal(after.locked,true);assert.deepEqual(after.students,[]);
 await assert.rejects(invoke("other-officer","officer_submit",mark(2)),{code:"failed-precondition"});
 assert.equal((await db.collection(root+"attendance_days").get()).size,1);
});
