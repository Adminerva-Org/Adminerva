import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";
import {createHash} from "node:crypto";

const schoolId="school-one",uid="current-user",previousUid="previous-user",personId="person-one",
 taskId="assessment-one",offeringId="class-one",prefix="schools/"+schoolId+"/";
const projectPath=(owner,id)=>prefix+"student_code_projects/"+owner+"/projects/"+id;
function harness({enrolled=true,examClosed=false,inactive=false,duplicate=false,foreign=false,compatibilityMode="legacy_allowed"}={}){
 const records=new Map(),queries=[];
 const set=(path,data)=>records.set(path,data);
 const stamp=ms=>({toMillis:()=>ms});
 set("platform_schools/"+schoolId,{state:"active",compatibilityMode});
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
 function collection(path){
   const makeQuery=(field=null,op=null,value=null)=>{
    let cap=Infinity,cursor=null,ordered=false,fields=null;
    const query={
      select(...names){fields=names;return query;},
      orderBy(){ordered=true;return query;},
      limit(n){cap=n;return query;},
      startAfter(doc){cursor=doc.id;return query;},
      async get(){
       let rows=[...records].filter(([key,data])=>{
        if(!key.startsWith(path+"/")||key.slice(path.length+1).includes("/"))return false;
        if(!field)return true;
        const actual=field.split(".").reduce((v,k)=>v?.[k],data);
        return op==="in"?value.includes(actual):actual===value;
       });
       const id=key=>key.split("/").at(-1);
       if(ordered)rows.sort(([a],[b])=>id(a)<id(b)?-1:id(a)>id(b)?1:0);
       if(cursor!==null)rows=rows.filter(([key])=>id(key)>cursor);
       rows=rows.slice(0,cap);
       return {size:rows.length,docs:rows.map(([key,data])=>({id:id(key),data:()=>fields?Object.fromEntries([...new Set(fields.map(k=>k.split(".")[0]))].filter(k=>k in data).map(k=>[k,data[k]])):data}))};
      }
    };
    return query;
   };
   return {doc:id=>doc(path+"/"+id),select:(...fields)=>makeQuery().select(...fields),where(field,op,value){
    queries.push({path,field,op,value});
    return makeQuery(field,op,value);
   }};
 }
 const db={doc,collection,runTransaction:async fn=>fn({get:ref=>ref.get(),update:(ref,patch)=>set(ref.path,{...records.get(ref.path),...patch}),create:(ref,data)=>set(ref.path,data)})};
 class AccessError extends Error{constructor(code,message){super(message);this.code=code;}}
 const mockedRequire=name=>{
   if(name==="node:crypto")return {createHash};
   if(name==="firebase-admin/firestore")return {FieldPath:{documentId:()=> "__name__"},FieldValue:{serverTimestamp:()=>stamp(20)}};
   if(name==="./tenant-access.js")return {TenantAccessError:AccessError,getSchoolContext:async()=>({schoolId,uid,roles:["student"],compatibilityMode})};
   if(name==="./school-academics.js")return {checkId:value=>{if(typeof value!=="string"||!value)throw Error("Invalid ID");return value;},rowKey:(a,b)=>a+"_"+b};
   if(name==="./legacy-student-identity.js")return {SCHOOL_ID:schoolId,activeLegacyStudent:p=>Boolean(p&&p.active!==false&&p.status!=="inactive"),validLegacyStudentId:id=>typeof id==="string"&&id.length>0&&!id.includes("/")};
   if(name==="./student-account-history.js")return {studentAccountUids:(p,u)=>[u,...p.previousAuthUids],
     studentRecordUidAllowed:(p,u,owner)=>[u,...p.previousAuthUids].includes(owner)};
   return {};
 };
 const load=file=>{const module={exports:{}};vm.runInNewContext(readFileSync(new URL("../functions/"+file,import.meta.url),"utf8"),
   {module,require:mockedRequire,Date,Buffer,console},{filename:file});return module.exports;};
 return {projects:load("school-studio-projects.js").createSchoolStudioProjectService({db}),
   assessments:load("school-assessments.js").createSchoolAssessmentService({db}),queries,records};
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
test("exact assigned task lookup exposes shared instructions without closed-exam private details",async()=>{
 const h=harness(),r=await h.assessments(taskRequest);
 assert.equal(r.assignment.taskId,taskId);
 assert.equal(h.queries.length,0);
 assert.equal((await harness({enrolled:false}).assessments(taskRequest)).assignment,null);
 assert.equal((await harness({foreign:true}).assessments(taskRequest)).assignment,null);
 await assert.rejects(harness({inactive:true}).assessments(taskRequest));
 const closed=(await harness({examClosed:true}).assessments(taskRequest)).assignment;
 assert.equal(closed.instructions,"Work");assert.equal(closed.description,"");assert.equal(closed.rubric.length,0);assert.equal(closed.rubricMax,0);assert.equal(closed.windowStatus,"waiting_for_teacher");
});


test("project library pages metadata across accounts and keeps archived projects separate",async()=>{
 const h=harness();
 const path=projectPath(previousUid,"old-project"),old=h.records.get(path);
 h.records.set(path,{...old,status:"archived"});
 const active=await h.projects({data:{action:"list",schoolId}});
 assert.equal(active.projects.length,112);
 assert.ok(active.projects.some(p=>p.projectId==="unrelated-109"));
 assert.ok(active.projects.some(p=>p.projectId==="new-project"));
 assert.equal(active.projects.some(p=>p.ownerUid||p.files||p.artifacts||p.projectId==="wrong-owner"||p.projectId==="wrong-school"),false);
 const archived=await h.projects({data:{action:"list_archived",schoolId}});
 assert.deepEqual(Array.from(archived.projects,p=>p.projectId),["old-project"]);
 await assert.rejects(harness({duplicate:true}).projects({data:{action:"list",schoolId}}),/Multiple cloud projects/);
});

test("general assignment discovery pages enrollment history and assessments without disclosing unauthorized tasks",async()=>{
 const h=harness(),original=h.records.get(prefix+"assessments/"+taskId);
 for(let i=0;i<110;i++){
  h.records.set(prefix+"enrollments/archive-"+i,{schoolId,personId,offeringId:"old-"+i,status:"inactive"});
  h.records.set(prefix+"assessments/task-"+i,{...original,title:"Task "+i});
 }
 h.records.set(prefix+"assessments/foreign-task",{...original,schoolId:"foreign"});
 h.records.set(prefix+"assessments/archived-task",{...original,lifecycle:"archived"});
 h.records.set(prefix+"assessments/unpublished-task",{...original,published:false});
 h.records.set(prefix+"enrollments/forged-link",{schoolId,personId,offeringId:"unassigned",status:"active"});
 h.records.set(prefix+"assessments/unassigned-task",{...original,offeringId:"unassigned"});
 const result=await h.assessments({data:{action:"list_student",schoolId}});
 assert.equal(result.assignments.length,111);
 assert.ok(result.assignments.some(a=>a.taskId==="task-109"));
 assert.equal(result.assignments.some(a=>["foreign-task","archived-task","unpublished-task","unassigned-task"].includes(a.taskId)),false);
});

function historicalProject(h,{exam=false,manual=false,origin="legacy",offering="",epoch=0,foreignSchool=false,active=true,assigned=true,canonicalCollision=false}={}){
 const id="old-project",path=projectPath(previousUid,id),original=h.records.get(path);
 if(!canonicalCollision)h.records.delete(prefix+"assessments/"+taskId);
 const assessment={assessmentId:taskId,taskId,provisionedBy:"assessment-launch",assessmentOrigin:origin,offeringId:offering,sessionEpoch:epoch};
 h.records.set(path,{...original,artifacts:{...original.artifacts,assessment}});
 h.records.set("assessments/"+taskId,{schemaVersion:3,submissionSource:"studio",published:true,schoolId:foreignSchool?"foreign":schoolId,
  practicalExam:exam,manualOpenRequired:manual,sectionIds:["Section A"],deployments:[{section:"Section A"}]});
 h.records.set("student_access/"+uid,{ownerUid:uid,studentIds:["legacy-student"]});
 h.records.set("students/legacy-student",{schoolId,section:assigned?"Section A":"Section B",status:active?"active":"inactive"});
 return {id,path,assessment,request:{data:{action:"get",schoolId,projectId:id}}};
}
test("historical coursework school-cloud get and revision-safe sync preserve exact project and assessment",async()=>{
 const h=harness(),p=historicalProject(h),before=h.records.get(p.path);
 const result=await h.projects(p.request);
 assert.equal(result.historicalAssessmentVerified,true);
 assert.equal(result.projectId,p.id);
 assert.equal(result.files[0].content,"private source");
 assert.equal(result.revision,3);
 const sync={data:{action:"sync",schoolId,projectId:p.id,title:before.title,language:"java",files:[{path:"Main.java",content:"new source"}],artifacts:before.artifacts,expectedRevision:3}};
 assert.equal((await h.projects(sync)).revision,4);
 assert.equal(h.records.get(p.path).files[0].content,"new source");
 assert.equal(h.records.get(p.path).artifacts.assessment.taskId,taskId);
 await assert.rejects(h.projects({...sync,data:{...sync.data,expectedRevision:3,files:[{path:"Main.java",content:"stale source"}]}}),/changed in school storage/);
 await assert.rejects(h.projects({...sync,data:{...sync.data,projectId:"new-legacy-id"}}),/no longer available/);
});
test("historical compatibility never bypasses exams, class assignment, ownership or cutover",async()=>{
 for(const options of [{exam:true},{manual:true},{origin:"school"},{offering:"class-one"},{epoch:1},{foreignSchool:true},{active:false},{assigned:false}]){
  const h=harness(),p=historicalProject(h,options);
  await assert.rejects(h.projects(p.request),/unavailable/);
 }
 const cutover=harness({compatibilityMode:"v4_only"}),p=historicalProject(cutover);
 await assert.rejects(cutover.projects(p.request),/unavailable/);
 const h=harness(),q=historicalProject(h);
 h.records.delete("student_access/"+uid);
 await assert.rejects(h.projects(q.request),/unavailable/);
 await assert.rejects(h.projects({data:{...q.request.data,projectId:"not-mine"}}),/unavailable/);
});

test("exam close status preserves recovered student receipt metadata without exposing source",async()=>{
 const h=harness({enrolled:false,examClosed:true});
 h.records.get(prefix+"assessments/"+taskId).manualSessionEpoch=2;
 const base=prefix+"studio_exam_close_receipts/"+taskId+"/sessions/2/studio_exam_final_checkpoints/";
 const row={schoolId,taskId,studentUid:previousUid,personId,closingEpoch:2,projectRevision:3,savedAt:{toMillis:()=>1000},files:[{content:"private source"}]};
 h.records.set(base+previousUid,row);
 const request={data:{action:"exam_close_status",schoolId,taskId,sessionEpoch:2}};
 const result=await h.assessments(request);
 assert.equal(result.confirmed,true);
 assert.equal(result.projectRevision,3);
 assert.equal(result.files,undefined);
 h.records.set(base+uid,{...row,studentUid:uid});
 const ambiguous=await h.assessments(request);
 assert.equal(ambiguous.confirmed,false);
 assert.equal(ambiguous.projectRevision,null);
 h.records.delete(base+uid);
 h.records.set(base+previousUid,{...row,personId:"another-person"});
 const foreign=await h.assessments(request);
 assert.equal(foreign.confirmed,false);
 assert.equal(foreign.savedAt,null);
});
