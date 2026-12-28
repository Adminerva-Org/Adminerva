/** Real emulator acceptance for scoped classroom history; never use production. */
import test,{before,after} from "node:test";
import assert from "node:assert/strict";
import {initializeApp,deleteApp} from "firebase-admin/app";
import {getFirestore,Timestamp} from "firebase-admin/firestore";
import {initializeTestEnvironment} from "@firebase/rules-unit-testing";
import {readFileSync} from "node:fs";
import classroom from "../functions/school-classroom-stream.js";
import academics from "../functions/school-academics.js";
import schedules from "../functions/school-schedules.js";
import alignment from "../functions/school-curriculum-alignment.js";
let app,db,env,service;
const schoolId="classroom-page-school",prefix="schools/"+schoolId+"/",offeringId="work-immersion";
const auth=uid=>({uid,token:{email_verified:true,email:uid+"@example.test"}});
const call=(uid,data)=>service({auth:auth(uid),data:{schoolId,offeringId,...data}});
const time=i=>new Timestamp(1700000000+Math.floor(i/4),Math.floor((i%4)/2)*1000);
const p=(i)=>"p"+String(i).padStart(3,"0");
const c=(i)=>"c"+String(i).padStart(3,"0");
before(async()=>{
 assert.match(process.env.FIRESTORE_EMULATOR_HOST||"",/^(?:127\.0\.0\.1|localhost):\d+$/);
 const projectId="demo-adminerva-security";
 env=await initializeTestEnvironment({projectId,firestore:{rules:readFileSync("firestore.rules","utf8")}});
 await env.clearFirestore();
 app=initializeApp({projectId},"classroom-page-test");db=getFirestore(app);
 service=classroom.createSchoolClassroomStreamService({db});
 const records={
  ["platform_schools/"+schoolId]:{state:"pilot",compatibilityMode:"v4_only"},
  ["platform_schools/other-school"]:{state:"pilot",compatibilityMode:"v4_only"},
  [prefix+"course_offerings/"+offeringId]:{schoolId,status:"active",subjectId:"immersion"},
  [prefix+"course_offerings/programming"]:{schoolId,status:"active",subjectId:"programming"},
  [prefix+"memberships/student"]:{schoolId,status:"active",roles:["student"],personId:"person"},
  [prefix+"people/person"]:{schoolId,kind:"student",status:"active",authUid:"student",displayName:"Student"},
  [prefix+"enrollments/"+academics.rowKey("person",offeringId)]:{schoolId,personId:"person",offeringId,status:"active"},
  [prefix+"memberships/teacher"]:{schoolId,status:"active",roles:["teacher"],displayName:"Teacher"},
  [prefix+"memberships/outsider"]:{schoolId,status:"active",roles:["teacher"]},
  [prefix+"staff_assignments/"+academics.rowKey("teacher",offeringId)]:{schoolId,teacherUid:"teacher",offeringId,status:"active"},
  [prefix+"classroom_settings/"+offeringId]:{schoolId,offeringId,participationMode:"posts_comments",revision:1},
  [prefix+"classroom_posts/other-offering"]:{schoolId,offeringId:"programming",status:"active",pinned:true,createdAt:time(500),body:"Other class"},
  [prefix+"classroom_posts/wrong-school"]:{schoolId:"other-school",offeringId,status:"active",pinned:true,createdAt:time(500),body:"Wrong school"},
  [prefix+"classroom_posts/archived"]:{schoolId,offeringId,status:"archived",pinned:true,createdAt:time(500),body:"Archived"},
  [prefix+"classroom_comments/other-post"]:{schoolId,offeringId,postId:"p001",status:"active",createdAt:time(500),body:"Other post"},
  [prefix+"classroom_comments/wrong-school"]:{schoolId:"other-school",offeringId,postId:"p000",status:"active",createdAt:time(500),body:"Wrong school"},
  [prefix+"classroom_comments/archived"]:{schoolId,offeringId,postId:"p000",status:"archived",createdAt:time(500),body:"Archived"}
 };
 for(let i=0;i<105;i++)records[prefix+"classroom_posts/"+p(i)]={schoolId,offeringId,status:"active",pinned:i===0,createdAt:time(i),body:p(i),authorUid:"student",authorRole:"student",revision:1};
 for(let i=0;i<305;i++)records[prefix+"classroom_comments/"+c(i)]={schoolId,offeringId,postId:"p000",status:"active",createdAt:time(i),body:c(i),authorUid:"student",authorRole:"student",revision:1};
 const batch=db.batch();for(const [path,data] of Object.entries(records))batch.set(db.doc(path),data);await batch.commit();
});
after(async()=>{await env?.cleanup();if(app)await deleteApp(app);});
test("paged stream passes the old caps, pins first, preserves order and excludes archived and foreign rows",async()=>{
 const first=await call("student",{action:"list",pageVersion:1});
 assert.equal(first.pageVersion,1);assert.equal(first.offeringId,offeringId);
 assert.equal(first.canPost,true);assert.equal(first.posts.length,20);assert.equal(first.posts[0].postId,"p000");
 assert.equal(first.posts[0].canEdit,true);assert.equal(first.posts[0].comments.length,10);
 assert.deepEqual(first.posts[0].comments.map(row=>row.commentId),Array.from({length:10},(_,i)=>c(i+295)));
 assert.ok(first.posts[0].nextCommentCursor);
 const seen=first.posts.map(row=>row.postId);let cursor=first.nextPostCursor,turn=0;
 while(cursor){assert.ok(++turn<8);const page=await call("student",{action:"list",pageVersion:1,postCursor:cursor});seen.push(...page.posts.map(row=>row.postId));cursor=page.nextPostCursor;}
 assert.deepEqual(seen,["p000",...Array.from({length:104},(_,i)=>p(104-i))]);
 const allComments=first.posts[0].comments.map(row=>row.commentId);let commentCursor=first.posts[0].nextCommentCursor;turn=0;
 while(commentCursor){assert.ok(++turn<20);const result=await call("student",{action:"list_comments",postId:"p000",commentCursor});assert.ok(result.comments.length<=20);allComments.unshift(...result.comments.map(row=>row.commentId));commentCursor=result.nextCommentCursor;}
 assert.deepEqual(allComments,Array.from({length:305},(_,i)=>c(i)));
 await assert.rejects(call("student",{action:"list"}),{code:"resource-exhausted"});
});
test("page cursors never grant school, offering, post or revoked enrollment access",async()=>{
 const first=await call("student",{action:"list",pageVersion:1}),cursor=first.nextPostCursor,commentCursor=first.posts[0].nextCommentCursor;
 await assert.rejects(call("student",{action:"list",pageVersion:1,postCursor:{...cursor,schoolId:"other-school"}}),{code:"invalid-argument"});
 await assert.rejects(call("student",{action:"list",pageVersion:1,postCursor:{...cursor,nanoseconds:1000000000}}),{code:"invalid-argument"});
 await assert.rejects(call("student",{action:"list",pageVersion:1,offeringId:"programming",postCursor:cursor}),{code:"permission-denied"});
 await assert.rejects(call("outsider",{action:"list",pageVersion:1,postCursor:cursor}),{code:"permission-denied"});
 await assert.rejects(call("student",{action:"list_comments",postId:"p001",commentCursor}),{code:"invalid-argument"});
 await assert.rejects(call("student",{action:"list_comments",postId:"other-offering"}),{code:"not-found"});
 await assert.rejects(call("student",{action:"list_comments",postId:"archived"}),{code:"not-found"});
 const teacher=await call("teacher",{action:"list",pageVersion:1});assert.equal(teacher.canManage,true);
 const ref=db.doc(prefix+"enrollments/"+academics.rowKey("person",offeringId));await ref.update({status:"ended"});
 try{await assert.rejects(call("student",{action:"list",pageVersion:1,postCursor:cursor}),{code:"permission-denied"});await assert.rejects(call("student",{action:"list_comments",postId:"p000",commentCursor}),{code:"permission-denied"});}
 finally{await ref.update({status:"active"});}
});

test("material topic is scoped, explicit, editable and preserved by older clients",async()=>{
 const created=await call("teacher",{action:"create",kind:"material",title:"Loops",body:"Learning resource",topicLabel:" Week 3   Loops "});
 assert.equal(created.topicLabel,"Week 3 Loops");
 const first=await call("student",{action:"list",pageVersion:1});assert.equal(first.materialTopicsVersion,1);
 assert.equal(first.posts.find(row=>row.postId===created.postId)?.topicLabel,"Week 3 Loops");
 const changed=await call("teacher",{action:"update",postId:created.postId,expectedRevision:1,title:"Loops",body:"Updated"});
 assert.equal(changed.topicLabel,"Week 3 Loops");
 const cleared=await call("teacher",{action:"update",postId:created.postId,expectedRevision:2,title:"Loops",body:"Updated",topicLabel:""});
 assert.equal(cleared.topicLabel,"");
 await assert.rejects(call("teacher",{action:"create",kind:"material",title:"Invalid",topicLabel:"x".repeat(101)}),{code:"invalid-argument"});
 const student=await call("student",{action:"create",body:"Student post",topicLabel:"Not a teacher topic"});assert.equal(student.topicLabel,"");
 await assert.rejects(call("outsider",{action:"update",postId:created.postId,expectedRevision:3,title:"Unauthorized",topicLabel:"Other"}),{code:"permission-denied"});
});

test("material can reference only a published assessment in the same class",async()=>{
 const valid=db.doc(prefix+"assessments/material-link-task"),foreign=db.doc(prefix+"assessments/material-link-other");
 const row={schoolId,offeringId,status:"deployed",published:true,lifecycle:"active"};
 await Promise.all([valid.set(row),foreign.set({...row,offeringId:"programming"})]);
 await assert.rejects(call("teacher",{action:"create",kind:"material",title:"Wrong",relatedTaskId:foreign.id}),{code:"failed-precondition"});
 await valid.update({published:false});await assert.rejects(call("teacher",{action:"create",kind:"material",title:"Unpublished",relatedTaskId:valid.id}),{code:"failed-precondition"});
 await valid.update({published:true});const created=await call("teacher",{action:"create",kind:"material",title:"Related resource",relatedTaskId:valid.id});assert.equal(created.relatedTaskId,valid.id);
 const updated=await call("teacher",{action:"update",postId:created.postId,expectedRevision:1,title:"Retain reference"});assert.equal(updated.relatedTaskId,valid.id);
 const cleared=await call("teacher",{action:"update",postId:created.postId,expectedRevision:2,title:"Clear reference",relatedTaskId:""});assert.equal(cleared.relatedTaskId,"");
 const student=await call("student",{action:"create",body:"Student post",relatedTaskId:valid.id});assert.equal(student.relatedTaskId,"");
});

test("student weekly schedule exposes only currently enrolled active offerings and no teacher-private data",async()=>{
 const invoke=(uid,data={})=>schedules.createSchoolScheduleService({db})({auth:auth(uid),data:{schoolId,action:"my_student_schedule",...data}});
 const meeting={day:"mon",startTime:"08:00",endTime:"09:00",room:"Room 1",privateNote:"not projected"};
 const scheduleRef=db.doc(prefix+"class_schedules/"+offeringId),enrollment=db.doc(prefix+"enrollments/"+academics.rowKey("person",offeringId));
 await Promise.all([
  db.doc(prefix+"configuration/profile").set({timezone:"Asia/Manila"}),
  scheduleRef.set({schoolId,offeringId,status:"active",meetings:[meeting],privateNote:"teacher only"}),
  db.doc(prefix+"class_schedules/programming").set({schoolId,offeringId:"programming",status:"active",meetings:[meeting]})
 ]);
 const expected={schoolId,timezone:"Asia/Manila",schedules:[{offeringId,meetings:[{day:"mon",startTime:"08:00",endTime:"09:00",room:"Room 1"}]}]};
 assert.deepEqual(await invoke("student"),expected);
 assert.deepEqual(await invoke("student",{offeringId:"programming",personId:"someone-else"}),expected);
 await assert.rejects(invoke("teacher"),{code:"permission-denied"});
 await assert.rejects(invoke("student",{schoolId:"other-school"}),{code:"permission-denied"});
 await assert.rejects(invoke("student",{action:"my_official_schedule"}),{code:"permission-denied"});
 await scheduleRef.update({status:"draft"});
 assert.deepEqual((await invoke("student")).schedules,[{offeringId,meetings:[]}]);
 await scheduleRef.update({status:"archived"});
 assert.deepEqual((await invoke("student")).schedules,[{offeringId,meetings:[]}]);
 await scheduleRef.update({status:"active",schoolId:"other-school"});
 assert.deepEqual((await invoke("student")).schedules,[{offeringId,meetings:[]}]);
 await scheduleRef.update({schoolId});
 await enrollment.update({status:"ended"});
 try{assert.deepEqual((await invoke("student")).schedules,[]);}finally{await enrollment.update({status:"active"});}
 const member=db.doc(prefix+"memberships/student");await member.update({status:"inactive"});
 try{await assert.rejects(invoke("student"),{code:"permission-denied"});}finally{await member.update({status:"active"});}
 const person=db.doc(prefix+"people/person");await person.update({authUid:"other"});
 try{await assert.rejects(invoke("student"),{code:"permission-denied"});}finally{await person.update({authUid:"student"});}
});

test("material curriculum link is school/class scoped, server canonical and version-pinned",async()=>{
 const scope={programId:"program",gradeLevel:"Grade 12",subjectId:"immersion",yearId:"year",termId:"term"},mapId=alignment.mapKey(scope);
 const mapRef=db.doc(prefix+"curriculum_maps/"+mapId),offering=db.doc(prefix+"course_offerings/"+offeringId);
 const unit={unitId:"unit-one",week:2,title:"Official unit",competencies:[]};
 await Promise.all([
  offering.update({...scope,sectionId:"section"}),
  db.doc(prefix+"sections/section").set({schoolId,status:"active",programId:scope.programId,gradeLevel:scope.gradeLevel}),
  mapRef.set({schoolId,mapId,scope,publishedVersion:1}),
  mapRef.collection("versions").doc("1").set({schoolId,mapId,scope,version:1,content:{units:[unit]}})
 ]);
 const request={mapId,version:1,unitId:unit.unitId},create={action:"create",kind:"material",title:"Curriculum-linked material"};
 await assert.rejects(call("teacher",{...create,curriculumUnit:{...request,mapId:"wrong-map"}}),{code:"failed-precondition"});
 await assert.rejects(call("teacher",{...create,curriculumUnit:{...request,unitId:"wrong-unit"}}),{code:"invalid-argument"});
 await assert.rejects(call("outsider",{...create,curriculumUnit:request}),{code:"permission-denied"});
 await assert.rejects(call("teacher",{...create,curriculumUnit:{...request,version:2}}),{code:"failed-precondition"});
 const student=await call("student",{action:"create",body:"Student cannot link",curriculumUnit:request});
 assert.equal(student.curriculumUnit,null);
 const created=await call("teacher",{...create,curriculumUnit:{...request,unitTitle:"Forged title",week:60}});
 const expected={...request,week:2,unitTitle:"Official unit"};
 assert.deepEqual(created.curriculumUnit,expected);
 const stream=await call("student",{action:"list",pageVersion:1});
 assert.equal(stream.materialCurriculumVersion,1);
 assert.deepEqual(stream.posts.find(p=>p.postId===created.postId)?.curriculumUnit,expected);
 await mapRef.collection("versions").doc("2").set({schoolId,mapId,scope,version:2,content:{units:[{...unit,title:"New official title"}]}});
 await mapRef.update({publishedVersion:2});
 await assert.rejects(call("teacher",{...create,curriculumUnit:request}),{code:"failed-precondition"});
 const edit={action:"update",postId:created.postId,expectedRevision:1,title:"Updated body"};
 await assert.rejects(call("teacher",{...edit,curriculumUnit:null}),{code:"failed-precondition"});
 await assert.rejects(call("teacher",{...edit,curriculumUnit:{...request,version:2}}),{code:"failed-precondition"});
 const updated=await call("teacher",edit);
 assert.deepEqual(updated.curriculumUnit,expected);
 const explicit=await call("teacher",{...edit,expectedRevision:2,curriculumUnit:request});
 assert.deepEqual(explicit.curriculumUnit,expected);
 const unlinked=await call("teacher",create);
 const linked=await call("teacher",{action:"update",postId:unlinked.postId,expectedRevision:1,title:"Add official unit",curriculumUnit:{...request,version:2}});
 assert.equal(linked.curriculumUnit.unitTitle,"New official title");
});
