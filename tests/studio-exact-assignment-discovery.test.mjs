import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";
import {createHash} from "node:crypto";

const schoolId="school-one",uid="current-user",previousUid="previous-user",personId="person-one",
 taskId="assessment-one",offeringId="class-one",prefix="schools/"+schoolId+"/";
const projectPath=(owner,id)=>prefix+"student_code_projects/"+owner+"/projects/"+id;
function harness({enrolled=true,examClosed=false,inactive=false,duplicate=false,foreign=false}={}){
 const records=new Map(),queries=[];
 const set=(path,data)=>records.set(path,data);
 const stamp=ms=>({toMillis:()=>ms});
 set("platform_schools/"+schoolId,{state:"active"});
 set(prefix+"memberships/"+uid,{schoolId,status:"active",roles:["student"],personId});
 set(prefix+"people/"+personId,{schoolId,kind:"student",status:inactive?"inactive":"active",authUid:uid,previousAuthUids:[previousUid]});
 set(prefix+"assessments/"+taskId,{schoolId:foreign?"foreign":schoolId,offeringId,submissionSource:"studio",
   status:"deployed",published:true,title:"Assigned task",description:"Task details",instructions:"Work",
   opensAt:stamp(1),dueAt:stamp(Date.now()+60000),manualOpenRequired:examClosed,manualAccessState:examClosed?"closed":"open"});
 if(enrolled)set(prefix+"enrollments/"+personId+"_"+offeringId,{schoolId,personId,offeringId,status:"active"});
 const binding={assessmentId:taskId,offeringId,provisionedBy:"assessment-launch"};
 const project=(owner,assessment=binding)=>({schoolId,ownerUid:owner,status:"active",revision:3,title:"My project",language:"java",
   files:[{path:"Main.java",content:"private source"}],artifacts:{assessment,secret:"private"},updatedAt:stamp(10)});
 for(let i=0;i<110;i++)set(projectPath(uid,"unrelated-"+i),project(uid,{...binding,assessmentId:"other"}));
 set(projectPath(previousUid,"old-project"),project(previousUid));
 set(projectPath(uid,"new-project"),project(uid,{...binding,taskId}));
 set(projectPath(uid,"wrong-class"),project(uid,{...binding,offeringId:"other-class"}));
 set(projectPath(uid,"wrong-owner"),project("another-user"));
 set(projectPath("another-user","not-mine"),project("another-user"));
 set(projectPath(uid,"wrong-school"),{...project(uid),schoolId:"foreign"});
 if(duplicate)set(projectPath(uid,"old-project"),project(uid));
 const doc=path=>({path,id:path.split("/").at(-1),async get(){return {id:path.split("/").at(-1),exists:records.has(path),data:()=>records.get(path)};}});
 const db={doc,collection:path=>({
   doc:id=>doc(path+"/"+id),
   where(field,op,value){
    queries.push({path,field,op,value});
    let cap=Infinity;
    const query={select(){return query;},limit(n){cap=n;return query;},async get(){
      const rows=[...records].filter(([key,data])=>key.startsWith(path+"/")&&key.slice(path.length+1).indexOf("/")<0&&
        field.split(".").reduce((v,k)=>v?.[k],data)===value).slice(0,cap);
      return {size:rows.length,docs:rows.map(([key,data])=>({id:key.split("/").at(-1),data:()=>data}))};
    }};
    return query;
   }
 })};
 class AccessError extends Error{constructor(code,message){super(message);this.code=code;}}
 const mockedRequire=name=>{
   if(name==="node:crypto")return {createHash};
   if(name==="firebase-admin/firestore")return {};
   if(name==="./tenant-access.js")return {TenantAccessError:AccessError,getSchoolContext:async()=>({schoolId,uid,roles:["student"]})};
   if(name==="./school-academics.js")return {checkId:value=>{if(typeof value!=="string"||!value)throw Error("Invalid ID");return value;},rowKey:(a,b)=>a+"_"+b};
   if(name==="./student-account-history.js")return {studentAccountUids:(p,u)=>[u,...p.previousAuthUids],
     studentRecordUidAllowed:(p,u,owner)=>[u,...p.previousAuthUids].includes(owner)};
   return {};
 };
 const load=file=>{const module={exports:{}};vm.runInNewContext(readFileSync(new URL("../functions/"+file,import.meta.url),"utf8"),
   {module,require:mockedRequire,Date,Buffer,console},{filename:file});return module.exports;};
 return {projects:load("school-studio-projects.js").createSchoolStudioProjectService({db}),
   assessments:load("school-assessments.js").createSchoolAssessmentService({db}),queries};
}
const projectRequest={data:{action:"find_assessment",schoolId,taskId,offeringId}};
const taskRequest={data:{action:"student_task",schoolId,taskId}};

test("assessment discovery finds exact current and recovered-account projects without scanning unrelated library",async()=>{
 const h=harness(),r=await h.projects(projectRequest);
 assert.equal(r.taskId,taskId);
 assert.deepEqual(Array.from(r.projects,p=>p.projectId).sort(),["new-project","old-project"]);
 assert.equal(r.projects.some(p=>p.ownerUid||p.files||p.artifacts),false);
 assert.equal(h.queries.length,4);
 assert.ok(h.queries.every(q=>q.value===taskId&&q.field.startsWith("artifacts.assessment.")));
});
test("assessment project discovery denies foreign class, inactive identity, closed exam and duplicate recovered ID",async()=>{
 for(const opts of [{enrolled:false},{examClosed:true},{inactive:true},{duplicate:true},{foreign:true}]){
  await assert.rejects(harness(opts).projects(projectRequest));
 }
 await assert.rejects(harness().projects({data:{...projectRequest.data,offeringId:"other"}}));
});
test("exact assigned task lookup bypasses full catalog and exposes no closed-exam instructions",async()=>{
 const h=harness(),r=await h.assessments(taskRequest);
 assert.equal(r.assignment.taskId,taskId);
 assert.equal(h.queries.length,0);
 assert.equal((await harness({enrolled:false}).assessments(taskRequest)).assignment,null);
 assert.equal((await harness({foreign:true}).assessments(taskRequest)).assignment,null);
 await assert.rejects(harness({inactive:true}).assessments(taskRequest));
 const closed=(await harness({examClosed:true}).assessments(taskRequest)).assignment;
 assert.equal(closed.instructions,"");assert.equal(closed.description,"");assert.equal(closed.windowStatus,"waiting_for_teacher");
});
