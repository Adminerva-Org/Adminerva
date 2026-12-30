import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

const read=path=>readFileSync(new URL("../"+path,import.meta.url),"utf8");
const html=read("student-playground.html");
const css=read("css/playground-workspace.css");
const ui=read("js/student/playground.js");
const projects=read("js/student/project-studio.mjs");
const rules=read("firestore.rules");

test("one Task entry follows Projects, not an overlapping mobile/ribbon duplicate",()=>{
  const nav=html.slice(html.indexOf('class="studio-project-bar"'),html.indexOf('id="studioMobileActions"'));
  assert.ok(nav.indexOf('id="backToProjectsBtn"')>=0);
  assert.ok(nav.indexOf('id="studioMobileTask"')>nav.indexOf('id="backToProjectsBtn"'));
  assert.ok(nav.indexOf('id="studioMobileTask"')<nav.indexOf('id="activeProjectTitle"'));
  assert.doesNotMatch(ui,/studioRibbonTask|ribbonTaskButton/);
  assert.match(css,/#studioMobileTask:not\(\.hidden\)\{\s*display:inline-flex!important/);
  assert.match(css,/#studioMobileTask:focus-visible/);
  assert.match(ui,/const taskAvailable=\(\)=>\{[\s\S]*?projectStudio\?\.getActiveProject/);
  assert.match(ui,/taskButton\?\.addEventListener\('click',\(\)=>showDrawer\('task'\)\)/);
});

test("archived school projects have a real entry and retain the existing restore route",()=>{
  assert.match(html,/id="archivedCodeProjectsBtn"/);
  assert.match(projects,/listArchivedV4StudioProjects\(\)/);
  assert.match(projects,/restoreV4StudioProject\(summary\.projectId,summary\.revision\)/);
});

test("V4-only project home discovers older same-account device and cloud copies",()=>{
  for(const id of ["studioEarlierProjects","studioEarlierProjectList","refreshEarlierProjectsBtn"])
    assert.ok(html.includes('id="'+id+'"'),"missing "+id);
  assert.match(projects,/if\(!scopeToken\|\|guest\|\|!cloudEnabled\)/);
  assert.match(projects,/readCodeProjects\(localStorage,uid\)/);
  assert.match(projects,/getDocsFromServer\(collection\(db,"student_code_projects",uid,"projects"\)\)/);
  assert.match(projects,/data\?\.ownerUid!==uid\|\|data\?\.id!==record\.id/);
  assert.match(projects,/auth\.currentUser\?\.uid===uid/);
  assert.match(rules,/match \/student_code_projects\/\{uid\}\/projects\/\{projectId\} \{\s*allow read: if signedIn\(\) && request\.auth\.uid == uid/);
});

test("recovery never changes the original assessment or promotes a personal copy into a submission",()=>{
  assert.match(projects,/state:clone\(project\.state\),database:clone\(project\.database\)/);
  assert.match(projects,/design:clone\(project\.design\),evidence:\{events:\[\],runs:\[\]\},assessment:null/);
  assert.match(projects,/createCodeProject\(projectStorage,uid,\{/);
  assert.match(projects,/if\(project\.assessment\?\.provisionedBy==="assessment-launch"\)\{/);
  assert.match(projects,/if\(isExam\)\{\s*location\.assign\("student-assessments\.html#"/);
  assert.doesNotMatch(projects.slice(projects.indexOf("async function loadEarlierProjects"),projects.indexOf("function renderProjectHome")),/deleteDoc\(|updateDoc\(/);
});

test("cache keys preserve the released task UI while advancing Studio runtime behavior",()=>{
  // Shared UI releases may refresh the stylesheet cache key; runtime receipt keys remain pinned below.
  const shared=html.match(/css\/adminerva-ui\.css\?v=([^"]+)"/)?.[1];
  const workspace=html.match(/css\/playground-workspace\.css\?v=([^"]+)"/)?.[1];
  assert.ok(workspace&&(workspace==="20261204-library-controls-1"||workspace===shared),"workspace CSS must use the released library revision or current shared release key");
  assert.match(html,/js\/student\/playground\.js\?v=20261215-companion-readiness1/);
  assert.match(ui,/exam-notice-view\.mjs\?v=20261215-companion-readiness1/);
  assert.match(ui,/No Exam Integrity observation or Companion monitoring is active/);
  assert.match(ui,/project-studio\.mjs\?v=20261208-offline-recovery1/);
  assert.match(ui,/studio-runtime-integration\.mjs\?v=20261123-java-diagnostics-1/);
});


test("task visibility follows active assignment and never the stale URL alone",()=>{
  const start=ui.indexOf("  const taskAvailable=()=>{"),end=ui.indexOf("  const refreshTaskButton=",start);
  assert.ok(start>=0&&end>start);
  const run=new Function(`
    let current=null,guestMode=false,practiceMode=false,briefProjectId=null;
    const taskAssessmentId="assignment-a",projectStudio={getActiveProject:()=>current};
    const taskAssigned={classList:{contains:()=>false}};
    ${ui.slice(start,end)}
    return {visible:taskAvailable,open:p=>current=p,guest:()=>guestMode=true,brief:id=>briefProjectId=id};
  `)();
  assert.equal(run.visible(),false);
  run.open({id:"a",assessment:{assessmentId:"assignment-a"}});assert.equal(run.visible(),true);
  run.open({id:"b",assessment:{assessmentId:"assignment-b"}});assert.equal(run.visible(),false);
  run.open({id:"personal"});assert.equal(run.visible(),false);
  run.brief("personal");assert.equal(run.visible(),true);
  run.open({id:"other"});assert.equal(run.visible(),false);
  run.guest();run.open({id:"a",assessment:{assessmentId:"assignment-a"}});assert.equal(run.visible(),false);
});

test("optional Design view respects explicit settings and preserves access to existing diagrams",()=>{
  const start=projects.indexOf("  function projectDesignEnabled("),end=projects.indexOf("  function syncAssessmentCapabilities(",start);
  assert.ok(start>=0&&end>start);
  const enabled=new Function(projects.slice(start,end)+";return projectDesignEnabled;")();
  assert.equal(enabled({template:"java-console",config:{}}),false);
  assert.equal(enabled({template:"java-console",config:{design:true}}),true);
  assert.equal(enabled({template:"java-console",design:{useCase:"flowchart TD"}}),true);
  assert.equal(enabled({template:"java-information",config:{}}),true);
  assert.equal(enabled({template:"java-information",config:{design:false},design:{useCase:"kept"}}),false);
  assert.match(projects,/if\(chosen==="database"&&activeProject.config\?\.database!==true\)chosen="code"/);
  assert.match(projects,/if\(chosen==="design"&&!projectDesignEnabled\(activeProject\)\)chosen="code"/);
});

test("primary command nodes move between desktop and mobile without cloning handlers",()=>{
  const start=ui.indexOf("  const syncPrimaryPlacement=()=>{"),end=ui.indexOf("  const resize=()=>{",start);
  assert.ok(start>=0&&end>start);
  const run=new Function(`
    let narrow=false,navHidden=false;
    const primaryActions={parentElement:null},compact=()=>narrow;
    const toolbar={dataset:{},appendChild:n=>n.parentElement=toolbar};
    const toolsBar={classList:{contains:()=>navHidden},appendChild:n=>n.parentElement=toolsBar};
    ${ui.slice(start,end)}
    return {sync:syncPrimaryPlacement,narrow:v=>narrow=v,hide:v=>navHidden=v,
      where:()=>primaryActions.parentElement===toolbar?"toolbar":"views",fallback:()=>toolbar.dataset.primaryFallback};
  `)();
  run.sync();assert.equal(run.where(),"views");
  run.narrow(true);run.sync();assert.equal(run.where(),"toolbar");
  run.narrow(false);run.hide(true);run.sync();assert.equal(run.fallback(),"true");
  run.hide(false);run.sync();assert.equal(run.where(),"views");
  for(const page of [html,read("guest-playground.html")]){
    for(const id of ["saveProjectBtn","runBtn","autoSaveIndicator","studioPrimaryStop"])
      assert.equal((page.match(new RegExp('id="'+id+'"','g'))||[]).length,1);
  }
});

test("persistent Stop resolves the existing execution-specific cancellation action",()=>{
  const start=ui.indexOf("  const stopTarget=()=>{"),end=ui.indexOf("  const refreshStop=()=>{",start);
  assert.ok(start>=0&&end>start);
  const run=new Function(`
    let executionController=null;
    const nodes=new Map();
    const document={getElementById:id=>nodes.get(id)};
    for(const id of ["cancelRunBtn","stopCheerpjBtn","stopDesktopBtn","studioQueueBanner","studioCancelQueueBtn"])
      nodes.set(id,{id,hidden:true,classList:{contains:()=>nodes.get(id).hidden}});
    ${ui.slice(start,end)}
    return {target:()=>stopTarget()?.id||null,show:(id,show)=>nodes.get(id).hidden=!show,
      batch:v=>executionController=v?{}:null};
  `)();
  assert.equal(run.target(),null);
  run.show("studioQueueBanner",true);assert.equal(run.target(),"studioCancelQueueBtn");
  run.show("stopDesktopBtn",true);assert.equal(run.target(),"stopDesktopBtn");
  run.show("stopCheerpjBtn",true);assert.equal(run.target(),"stopCheerpjBtn");
  run.batch(true);assert.equal(run.target(),"cancelRunBtn");
  run.batch(false);run.show("stopCheerpjBtn",false);run.show("stopDesktopBtn",false);
  run.show("studioQueueBanner",false);assert.equal(run.target(),null);
});

test("closed manual exam cannot submit through a reopened ordinary revision",()=>{
  const source=read("js/student/studio-assessment-submit.mjs");
  const start=source.indexOf("  function v4Allowed("),end=source.indexOf("  async function loadV4(",start);
  const allowed=new Function(source.slice(start,end)+";return v4Allowed;")();
  const choice={task:{manualOpenRequired:true,manualAccessState:"closed",windowStatus:"closed"},
    status:{status:"reopened",revisionDueAt:Date.now()+60000}};
  assert.equal(allowed(choice),false);
  assert.equal(allowed({...choice,task:{...choice.task,manualAccessState:"open"}}),true);
  assert.match(source,/activeBinding\(\)\?\.projectId!==dialogProjectId/);
  assert.doesNotMatch(source,/adminervaSetStudioExamPolicy\?\./);
  assert.match(ui,/if\(examRestrictionsActive\(\)\)return alert\('Import is unavailable/);
  assert.match(projects,/if\(!canTransferCode\(\)\)return alert\("Submitted source restoration is unavailable/);
});


test("Studio project, variant and submission share the same school service and verified legacy identity",()=>{
  const submit=read("js/student/studio-assessment-submit.mjs"),variant=read("js/student/studio-assessment-variant.mjs");
  const version=source=>source.match(/v4-studio-service\.mjs\?v=([^"]+)/)?.[1];
  assert.ok(version(ui));for(const source of [projects,submit,variant])assert.equal(version(source),version(ui));
  assert.match(projects,/const access=await ensureStudentAccessProjection\(\)/);
  assert.match(projects,/uid:head\.ownerUid,studentId,assessmentId/);
  assert.match(submit,/const ids=new Set\(access\.studentIds\|\|\[\]\)/);
  assert.match(submit,/adminerva:studio-variant-ready/);
  assert.match(projects,/template:preserveWorkspace\?project\.template:template\.id/);
  assert.match(projects,/lang:preserveWorkspace\?project\.lang:template\.lang/);
});


test("school submission recovery selects exact original, protects edits and restores only untouched starters",async()=>{
  const start=projects.indexOf("  async function recoverSchoolSubmittedProject("),
    end=projects.indexOf("  async function ensureAssessmentProject(",start);
  assert.ok(start>=0&&end>start);
  const factory=new Function("options","const uid=\"learner\",school={schoolId:\"school\"},auth={currentUser:{uid}};\nconst currentV4StudioSchool=async()=>school;\nconst cloudWrites=new Map(),cloudPending=new Map(),projectStorage={};\nconst markers=new Map(),backups=[],writes=[];\nconst readMarker=id=>markers.get(id)||{};\nconst writeMarker=(id,value)=>{markers.set(id,value);writes.push([id,value]);};\nconst findCodeProject=(storage,uid,id)=>options.local?.id===id?options.local:null;\nconst isUntouchedAssessmentStarter=project=>project?.starter===true;\nconst validateProject=project=>{if(!project?.id)throw Error(\"invalid\");};\nconst recoverCopy=project=>backups.push(project);\nif(options.stale)markers.set(\"original\",{requiresCloudReload:true});\nconst loadV4StudioProject=async id=>{\n  if(options.error)throw Object.assign(Error(\"lookup failed\"),{code:options.error});\n  return options.remote===undefined?{projectId:id,revision:5}:options.remote;\n};\nconst resolveCloudProject=async(id,opts)=>{\n  if(!opts.schoolOnly||opts.expectedSchoolId!==school.schoolId)throw Error(\"wrong school\");\n  writeMarker(id,{kind:\"school\",schoolId:school.schoolId,revision:5});\n  return options.selected||{id,starter:true,title:\"Original\"};\n};\nconst v4ProjectToLocal=(uid,remote)=>({id:remote.projectId,files:remote.files,starter:false});\n"+projects.slice(start,end)+"\nconst frozen={found:true,projectId:\"original\",version:3,files:[{path:\"Main.java\",content:\"student work\"}],language:\"java\"};\nreturn {run:()=>recoverSchoolSubmittedProject({offeringId:\"course\"},\"task\",school,\n {...frozen,...options.frozen},{id:\"different-starter\",starter:true}),markers,backups,writes};");
  const edited={id:"original",starter:false,state:{files:{"Main.java":"newer edits"}}};
  let h=factory({selected:edited}),r=await h.run();
  assert.equal(r.project,edited);assert.equal(r.recoveredVersion,0);
  h=factory({});r=await h.run();
  assert.equal(r.project.id,"original");assert.equal(r.project.files[0].content,"student work");
  assert.equal(r.recoveredVersion,3);assert.equal(h.markers.get("original").revision,5);
  assert.equal(h.markers.get("original").pending,true);
  h=factory({error:"functions/not-found",local:edited});r=await h.run();
  assert.equal(r.project,edited);assert.equal(r.recoveredVersion,0);
  h=factory({error:"functions/not-found",local:edited,stale:true});r=await h.run();
  assert.equal(h.backups[0],edited);assert.equal(r.recoveredVersion,3);
  h=factory({error:"functions/not-found"});r=await h.run();
  assert.equal(r.project.id,"original");assert.equal(r.recoveredVersion,3);
  for(const option of [{remote:null},{error:"functions/permission-denied"},
    {frozen:{artifacts:{assessment:{provisionedBy:"assessment-launch",taskId:"other"}}}}]){
    h=factory(option);await assert.rejects(h.run());assert.equal(h.writes.length,0);
  }
  assert.ok(projects.includes('typeof submitted?.submitted!=="boolean"'));
  assert.ok(projects.includes('let project=(activeMatches?activeProject:null)||'));
});


test("assessment-specific discovery finds saved non-deterministic projects, preserves explicit selection and rejects mismatches",async()=>{
  const start=projects.indexOf("  function exactSchoolAssessmentProject("),
    end=projects.indexOf("  async function ensureAssessmentProject(",start);
  assert.ok(start>=0&&end>start);
  const factory=new Function("options","const uid=\"learner\",school={schoolId:\"school\"},auth={currentUser:{uid}};\nconst currentV4StudioSchool=async()=>school;\nconst cloudWrites=new Map(),cloudPending=new Map(),projectStorage={},restored=[],lookups=[];\nconst findCodeProject=()=>null;\nconst isUntouchedAssessmentStarter=project=>project?.starter===true;\nconst findV4StudioAssessmentProjects=async()=>options.rows;\nconst restoreV4StudioProject=async(id,revision)=>restored.push([id,revision]);\nconst resolveCloudProject=async(id,opts)=>{\n if(!opts.schoolOnly||opts.expectedSchoolId!==\"school\")throw Error(\"wrong scope\");\n lookups.push(id);\n return options.projects[id];\n};\n"+projects.slice(start,end)+"\nreturn {run:()=>discoverSchoolAssessmentProject({offeringId:\"course\",requestedProjectId:options.requested||\"\",manualSessionEpoch:options.epoch||0},\"task\",school,options.local||null),restored,lookups};");
  const binding={provisionedBy:"assessment-launch",taskId:"task",offeringId:"course"};
  const starter={id:"starter",starter:true,assessment:binding};
  const old={id:"older-saved-project",assessment:binding};
  const rows=[{projectId:starter.id,status:"active"},{projectId:old.id,status:"active"}];
  let h=factory({rows,projects:{starter,[old.id]:old}});
  assert.equal(await h.run(),old);assert.deepEqual(h.lookups,[starter.id,old.id]);
  h=factory({rows,projects:{starter,[old.id]:old},requested:starter.id});
  assert.equal(await h.run(),starter);assert.deepEqual(h.lookups,[starter.id]);
  h=factory({rows,projects:{starter,[old.id]:old},requested:"missing"});
  await assert.rejects(h.run(),/does not belong/);
  h=factory({rows:[{projectId:old.id,status:"archived",revision:7}],projects:{[old.id]:old}});
  assert.equal(await h.run(),old);assert.deepEqual(h.restored,[[old.id,7]]);
  h=factory({rows:[{projectId:old.id,status:"archived",revision:7}],projects:{[old.id]:old},epoch:1});
  await assert.rejects(h.run(),/exam project is archived/);assert.equal(h.restored.length,0);
  h=factory({rows:[{projectId:old.id,status:"active"}],projects:{[old.id]:{...old,assessment:{...binding,offeringId:"other"}}}});
  await assert.rejects(h.run(),/could not be verified/);
});
test("bound Studio flows resolve the exact assignment before loading variants or submitting",()=>{
 const bridge=read("js/student/v4-studio-service.mjs"),submit=read("js/student/studio-assessment-submit.mjs"),
 variant=read("js/student/studio-assessment-variant.mjs");
 assert.ok(bridge.includes('scopedCall(assessmentsApi,"student_task",{taskId})'));
 assert.ok(bridge.includes('scopedCall(projectsApi,"find_assessment",{taskId,offeringId})'));
 assert.ok(ui.includes("listV4StudioAssignments(assessmentId)"));
 assert.ok(ui.includes("listV4StudioAssignments(taskId)"));
 assert.ok(submit.includes("listV4StudioAssignments(linked)"));
 assert.ok(variant.includes("listV4StudioAssignments(assessmentId)"));
 assert.ok(projects.includes('"&project="+encodeURIComponent(project.id)'));
});


test("submission sheet uses one confirmation and exposes retry, locked and receipt states",()=>{
 const submit=read("js/student/studio-assessment-submit.mjs"),variant=read("js/student/studio-assessment-variant.mjs");
 assert.doesNotMatch(submit,/\bconfirm\(/);
 for(const id of ["studioSubmitChoiceField","studioSubmitProjectName","studioRetrySubmit","studioRetryTask"])assert.ok(html.includes('id="'+id+'"'));
 assert.match(submit,/matching.length===1/);assert.match(submit,/setRetry\(true\)/);
 assert.match(submit,/receipt\.alreadyExisted/);assert.match(submit,/submissionComplete=true/);
 assert.match(submit,/legacyStatus\(student,assessment\)/);
 assert.match(variant,/retryTask\?\.addEventListener/);
 assert.match(css,/#studioSubmitDialog \[hidden\]/);
});
test("legacy submission eligibility protects reviewed, recovered-account and practical-exam evidence",()=>{
 const source=read("js/student/studio-assessment-submit.mjs");
 const start=source.indexOf("  function legacyAllowed("),end=source.indexOf("  async function legacyStatus(",start);
 const allow=new Function("studioSubmissionAllowed", "const openedUser='learner',window={};"+source.slice(start,end)+";return legacyAllowed;")(()=>({allowed:true}));
 const choice={assessment:{},student:{id:"student"},status:{submitted:true,version:1,status:"submitted",ownerUid:"learner"}};
 assert.equal(allow(choice).allowed,true);
 for(const patch of [{status:"reviewed"},{ownerUid:"old-login"},{version:30}])assert.equal(allow({...choice,status:{...choice.status,...patch}}).allowed,false);
 assert.equal(allow({...choice,assessment:{practicalExam:true}}).allowed,false);
 assert.equal(allow({...choice,assessment:{personalizedTask:{enabled:true}}},{readOnly:true}).allowed,false);
 assert.equal(allow({...choice,assessment:{personalizedTask:{enabled:true}}},{studentId:"other"}).allowed,false);
 assert.equal(allow({...choice,status:{...choice.status,status:"revision_requested"}}).allowed,true);
 assert.equal(allow({...choice,status:{error:"offline"}}).allowed,false);
});


test("teacher reopen before original due date requires no extension",()=>{
 const source=read("js/student/studio-assessment-submit.mjs");
 const start=source.indexOf("  function v4Allowed("),end=source.indexOf("  async function loadV4(",start);
 const allowed=new Function(source.slice(start,end)+";return v4Allowed;")();
 const choice={task:{dueAt:Date.now()+60000,lifecycle:"closed",windowStatus:"closed"},status:{status:"reopened",revisionDueAt:null,submitted:true}};
 assert.equal(allowed(choice),true);
 assert.equal(allowed({...choice,task:{...choice.task,dueAt:Date.now()-1,submissionDeadlinePassed:true}}),false);
 assert.equal(allowed({...choice,task:{...choice.task,manualOpenRequired:true,manualAccessState:"closed"}}),false);
});


test("cloud-only school project summaries stay separate from editable local drafts",()=>{
 const merge=projects.slice(projects.indexOf("async function mergeCloudProjects"),projects.indexOf("async function showArchivedSchoolProjects"));
 assert.match(merge,/schoolLibrary=new Map\(remote\.map/);
 assert.match(merge,/summary\?\.kind==="school"&&!local&&!marker\.pending&&!cloudPending\.has\(id\)\)continue/);
 assert.match(merge,/await resolveCloudProject\(id,\{local,shouldApply/);
 const home=projects.slice(projects.indexOf("function renderProjectHome"),projects.indexOf("function showHome"));
 assert.match(home,/!localIds\.has\(row\.projectId\)/);
 assert.match(home,/openProjectById\(row\.projectId\)/);
 assert.match(home,/School cloud · Not downloaded/);
 const open=projects.slice(projects.indexOf("async function openProjectById"),projects.indexOf("function importLegacyState"));
 assert.match(open,/schoolOnly:true,expectedSchoolId:summary\.schoolId/);
 assert.match(open,/if\(!isCurrent\(\)\)return;\s*if\(redirectAssigned\(project\)\)return/);
});


test("student library filters metadata before rendering bounded cards and distinguishes cloud failure",()=>{
 for(const id of ["studioLibrarySearch","studioLibraryCount","studioLibraryMore","studioLibraryRetry","studioLibraryStatus"])assert.ok(html.includes('id="'+id+'"'));
 assert.match(projects,/libraryPageSize=24/);
 assert.match(projects,/matchedLocal\.slice\(0,limit\)/);
 assert.match(projects,/matchedRemote\.slice\(0,Math\.max\(0,limit-visibleLocal\.length\)\)/);
 assert.match(projects,/libraryVisible\+=libraryPageSize/);
 assert.match(projects,/No matching projects/);
 assert.match(projects,/Cloud projects could not be checked/);
 assert.match(projects,/setLibraryState\(incomplete\?"error":"ready"\)/);
 assert.match(css,/#studioLibraryMore\[hidden\]/);
});


test("submission uses one confirmed save and an exact scoped receipt rather than repeating a write",()=>{
 const bridge=read("js/student/v4-studio-service.mjs"),submit=read("js/student/studio-assessment-submit.mjs");
 const start=bridge.indexOf("export async function submitV4StudioProject("),end=bridge.indexOf("export function v4StudioBridgeState",start);
 const body=bridge.slice(start,end);
 assert.doesNotMatch(body,/syncV4StudioProject\(|listV4StudioAssignments\(/);
 assert.match(body,/projectRevision:saved.revision/);
 assert.match(body,/expectedVersion/);
 assert.match(projects,/confirmedSchoolRevision:projectId=>/);
 assert.match(submit,/pendingKey\(uid,projectId,dialogScope\)/);
 assert.match(submit,/sessionStorage\.setItem\(key,JSON\.stringify\(value\)\)/);
 assert.match(submit,/getV4StudioSubmissionReceipt\(\{\.\.\.attempt,version\}\)/);
 assert.match(submit,/row\.snapshotHash===attempt\.snapshotHash/);
 assert.match(submit,/if\(receipt\)\{finishReceipt\(receipt,attempt\);return;\}/);
 assert.equal((submit.match(/new CustomEvent\("adminerva:studio-submitted"/g)||[]).length,1);
});


test("historical personalized hand-in accepts an unbound existing project only from the exact task with verified variant",()=>{
 const source=read("js/student/studio-assessment-submit.mjs");
 const start=source.indexOf("  function legacyPersonalizedRouteAllowed("),end=source.indexOf("  const legacyRouteAllowed=",start);
 assert.ok(start>=0&&end>start);
 const {route,variant}=new Function(source.slice(start,end)+";return {route:legacyPersonalizedRouteAllowed,variant:legacyPersonalizedVariantMatches};")();
 const task={id:"oop"},student={id:"student"},assigned={assessmentId:"oop",studentId:"student",variantId:"original",attempt:1};
 assert.equal(route(task,null,"oop"),true);
 assert.equal(route(task,null,"other"),false);
 assert.equal(route(task,{assessmentId:"other"},"oop"),false);
 assert.equal(route(task,{assessmentId:"oop",assessmentOrigin:"legacy"},""),true);
 assert.equal(route(task,{assessmentOrigin:"school"},"oop"),false);
 assert.equal(route(task,{assessmentId:"oop",assessmentOrigin:"school"},"oop"),false);
 for(const exam of [{practicalExam:true},{manualOpenRequired:true}]){
   assert.equal(route({...task,...exam},null,"oop"),false);
   assert.equal(route({...task,...exam},{assessmentId:"oop",assessmentOrigin:"legacy"},"oop"),true);
 }
 assert.equal(variant(task,student,assigned),true);
 for(const wrong of [null,{...assigned,studentId:"other"},{...assigned,assessmentId:"other"},
   {...assigned,canonicalV4:true},{...assigned,variantId:""},{...assigned,attempt:0}])
   assert.equal(variant(task,student,wrong),false);
 assert.match(source,/!legacyRouteAllowed\(task\)/);
 assert.match(source,/!legacyRouteAllowed\(assessment\)/);
 assert.match(source,/!legacyPersonalizedVariantMatches\(task,chosen\.student,/);
 assert.match(source,/!legacyPersonalizedVariantMatches\(assessment,student,/);
});

test("ZIP import captures its exact destination before file selection and denies stale identity, policy or context",()=>{
 const start=ui.indexOf("  function captureZipImportScope(){"),end=ui.indexOf("  document.getElementById('importZipBtn')?.addEventListener",start);
 assert.ok(start>=0&&end>start);
 const fixture=new Function(
 'let uid="student",school={uid:"student",schoolId:"s1"},project={id:"p1"},assessment="a1",zipImportEpoch=0,guestMode=false,practiceMode=false,restricted=false; const auth={currentUser:{uid}};let projectStudio={getActiveProject:()=>project};const ownerUid=()=>uid,v4StudioBridgeState=()=>({school}),activeAssessmentId=()=>assessment,examRestrictionsActive=()=>restricted;\n'+ui.slice(start,end)+
 '\nreturn {capture:captureZipImportScope,current:zipScopeCurrent,change(p){if("auth" in p)auth.currentUser={uid:p.auth};if("school" in p)school=p.school;if("project" in p)project=p.project;if("assessment" in p)assessment=p.assessment;if("epoch" in p)zipImportEpoch=p.epoch;if("restricted" in p)restricted=p.restricted;if("practice" in p)practiceMode=p.practice;}};');
 for(const patch of [{auth:"other"},{school:{uid:"student",schoolId:"s2"}},{project:{id:"p2"}},{assessment:"a2"},{epoch:1},{restricted:true},{practice:true}]){
  const f=fixture(),scope=f.capture();assert.equal(f.current(scope),true);
  f.change(patch);assert.equal(f.current(scope),false);
 }
 assert.match(ui,/zipSelection=scope;zipInput.value=''/);
 assert.match(ui,/if\(!zipScopeCurrent\(scope\)\|\|!confirm\(message\)\|\|!zipScopeCurrent\(scope\)\)return/);
 assert.match(ui,/native.accountUid!==scope.uid/);
 assert.match(ui,/manifestBytes>limits.maxProjectBytes/);
 assert.match(projects,/if\(!canTransferCode\(\)\)throw Error\("Import is unavailable/);
});

test("ZIP export captures its source and rechecks after packaging and destination selection",()=>{
 const start=ui.indexOf("function captureZipExportScope(){"),end=ui.indexOf("let zipExportBusy=false;",start);
 assert.ok(start>=0&&end>start);
 const fixture=new Function(
 'let uid="student",school={uid:"student",schoolId:"s1"},project={id:"p1"},assessment="a1",zipExportEpoch=0,zipExportPolicyKey="practical",guestMode=false,practiceMode=false; const auth={currentUser:{uid}},projectStudio={getActiveProject:()=>project};const ownerUid=()=>uid,v4StudioBridgeState=()=>({school}),activeAssessmentId=()=>assessment;\n'+ui.slice(start,end)+
 '\nreturn {capture:captureZipExportScope,current:zipExportScopeCurrent,change(p){if("auth" in p)auth.currentUser={uid:p.auth};if("school" in p)school=p.school;if("project" in p)project=p.project;if("assessment" in p)assessment=p.assessment;if("epoch" in p)zipExportEpoch=p.epoch;if("policy" in p)zipExportPolicyKey=p.policy;}};');
 for(const patch of [{auth:"other"},{school:{uid:"student",schoolId:"s2"}},{project:{id:"p2"}},{assessment:"a2"},{epoch:1},{policy:"pending"}]){
  const f=fixture(),scope=f.capture();assert.equal(f.current(scope),true);
  f.change(patch);assert.equal(f.current(scope),false);
 }
 assert.match(ui,/native.saveStudioZip\(name,data,\(\)=>zipExportScopeCurrent\(scope\)\)/);
 assert.match(ui,/native.accountUid!==scope.uid/);
 assert.match(ui,/data.length>4000000/);
 assert.match(ui,/result\?\.state!=="saved"/);
 assert.match(ui,/check the selected location for an incomplete file/i);
});
