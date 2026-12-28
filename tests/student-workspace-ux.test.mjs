import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";
import {schoolAssignmentState,schoolAssignmentToneClass} from "../js/student/school-assignment-state.mjs";
import {assessmentStatus,assessmentTargetDetails,asDate} from "../js/student/assessment-state.mjs";

test("Playground installs the global ZIP constructor before the editor's AMD loader",()=>{
  const html=readFileSync(new URL("../student-playground.html",import.meta.url),"utf8");
  const zip=html.indexOf("/jszip/3.10.1/jszip.min.js"),loader=html.indexOf("/monaco-editor/0.44.0/min/vs/loader.min.js");
  assert.ok(zip>=0&&loader>zip,"JSZip must load before define.amd can capture its constructor");
});

function fixture(filename){
  const fields=new Map(),reads=[],writes=[];let response={empty:true,forEach(){}};
  const field=id=>{if(!fields.has(id)){
    const classes=new Set();fields.set(id,{value:"",textContent:"",innerHTML:"",inserted:"",disabled:false,dataset:{},listeners:{},
      classList:{add:(...values)=>values.forEach(value=>classes.add(value)),remove:(...values)=>values.forEach(value=>classes.delete(value)),contains:value=>classes.has(value),toggle(value,enabled){if(enabled)classes.add(value);else classes.delete(value);}},
      setAttribute(){},replaceChildren(){this.innerHTML="";},insertAdjacentHTML(position,html){this.inserted+=html;},addEventListener(type,callback){this.listeners[type]=callback;}});
  }return fields.get(id);};
  const context=vm.createContext({document:{getElementById:field,addEventListener(){}},window:{addEventListener(){},beginLoading:()=>()=>{}},
    auth:{currentUser:{uid:"alice",email:"alice@example.edu"}},db:{},onAuthStateChanged(){},
    collection:(db,name)=>name,where:(...values)=>values,query:(...values)=>values,doc:(db,...values)=>values,
    getDocs:async query=>{reads.push(query);if(response instanceof Error)throw response;return response;},setDoc:async(...values)=>writes.push(values),
    localStorage:{getItem:()=>null},location:{search:""},assessmentStatus,assessmentTargetDetails,asDate,console,URL,URLSearchParams,cleanGradeFeedback:value=>value});
  const source=readFileSync(filename,"utf8").replace(/^import[\s\S]*?from\s+["'][^"']+["'];?\r?$/gm,"");
  vm.runInContext(source,context);
  return {field,context,reads,writes,respond(value){response=value;}};
}

test("Pending includes overdue and revision work, excluding submitted, reviewed and published tasks",()=>{
  const state=fixture("js/student/assessments.js");state.field("filterStatus").value="pending";state.field("sortDate").value="newest";
  vm.runInContext(`
    currentSection="A";submissionLookupSucceeded=true;
    allAssessments=["unstarted","overdue","published","submitted","approved","discovered","reopened","withdrawn"].map(id=>({id,title:id,postedDate:new Date(),dueDate:id==="overdue"?new Date("2020-01-01"):new Date("2030-01-01"),isUrgent:id==="overdue"}));
    myGrades={published:{published:true,score:10}};mySubmitted={submitted:{}};
    myEvidence={approved:{status:"approved"},discovered:{status:"needs_review"},reopened:{status:"reopened"},withdrawn:{status:"withdrawn"}};
    renderAssessments();`,state.context);
  const html=state.field("assignmentsFeed").inserted;
  // Cards are data-driven buttons: delegated activation avoids inline handlers
  // and supports identifiers without embedding them inside executable HTML.
  for(const id of ["unstarted","overdue","reopened","withdrawn"])
    assert.match(html,new RegExp('data-assessment-id="'+id+'"'));
  for(const id of ["published","submitted","approved","discovered"])
    assert.doesNotMatch(html,new RegExp('data-assessment-id="'+id+'"'));
  let openedId=null;
  state.context.window.viewAssessmentDetails=id=>{openedId=id;};
  state.field("assignmentsFeed").listeners.click({
    target:{closest:()=>({dataset:{assessmentId:"overdue"}})}
  });
  assert.equal(openedId,"overdue","Delegated assignment button activates the matching assessment");
  vm.runInContext('submissionLookupSucceeded=false;allAssessments=[{id:"unknown",title:"unknown",postedDate:new Date()}];',state.context);
  state.field("assignmentsFeed").inserted="";vm.runInContext("renderAssessments()",state.context);
  assert.equal(state.field("assignmentsFeed").inserted,"");assert.match(state.field("assignmentsFeed").innerHTML,/No assignments match/);
});

test("assignment class failures and missing membership end loading and expose a retry",async()=>{
  const state=fixture("js/student/assessments.js");state.respond(new Error("offline"));await vm.runInContext("loadStudentAssignments()",state.context);
  assert.match(state.field("assignmentsNoticeText").textContent,/connection and retry/);
  assert.match(state.field("assignmentsFeed").innerHTML,/Unable to load your class/);
  assert.equal(state.field("assignmentsRetry").disabled,false);assert.equal(state.field("assignmentsRetry").classList.contains("hidden"),false);
  state.respond({empty:true,forEach(){}});await vm.runInContext("loadStudentAssignments()",state.context);
  assert.match(state.field("assignmentsFeed").innerHTML,/No student class linked/);
  assert.deepEqual(state.reads[0],["students",["email","==","alice@example.edu"]]);
});

test("student settings cannot save a missing profile and recover from a failed roster load",async()=>{
  const state=fixture("js/student/settings.js");state.respond(new Error("offline"));await vm.runInContext("loadStudentProfiles()",state.context);
  assert.match(state.field("studentSettingsNotice").textContent,/connection and retry/);
  assert.equal(state.field("saveRepoBtn").disabled,true);assert.equal(state.field("saveStudentProfile").disabled,true);
  await state.field("repoForm").listeners.submit({preventDefault(){}});assert.equal(state.writes.length,0);
  state.respond({empty:false,forEach(callback){callback({id:"alice-A",data:()=>({name:"Alice",email:"alice@example.edu",section:"A"})});}});
  await vm.runInContext("loadStudentProfiles()",state.context);
  assert.equal(state.field("saveRepoBtn").disabled,false);assert.equal(state.field("saveStudentProfile").disabled,false);
  assert.match(state.field("studentIdentitySummary").textContent,/Alice.*A/);
  state.context.auth.currentUser={uid:"bob",email:"bob@example.edu"};
  assert.equal(vm.runInContext("readyProfile(userProfiles[0])",state.context),false);assert.equal(state.writes.length,0);
});

test("compact grades keep released results discoverable and preserve unfiltered expansion",()=>{
  function element(tag){
    return {tag,children:[],dataset:{},textContent:"",value:"",open:false,hidden:false,isConnected:true,
      append(...nodes){this.children.push(...nodes);},replaceChildren(){for(const child of this.children)child.isConnected=false;this.children=[];},
      setAttribute(){},addEventListener(){},querySelectorAll(){return this.children.filter(child=>child.tag==="details");},querySelector(){return this.querySelectorAll()[0]||null;}};
  }
  const fields=new Map(),field=id=>{if(!fields.has(id))fields.set(id,element(id));return fields.get(id);};
  const context=vm.createContext({document:{getElementById:field,createElement:element},location:{search:""},URLSearchParams,
    app:{},getFunctions:()=>({}),httpsCallable:()=>async()=>({data:{}})});
  const source=readFileSync(new URL("../js/student/class-record-grades.mjs",import.meta.url),"utf8")
    .replace(/^import .*;\r?$/gm,"").split("await auth.authStateReady();")[0];
  vm.runInContext(source,context);
  field("student-grades-filter").value="all";
  vm.runInContext('loaded=true;classes=[{offeringId:"a",subjectName:"Programming",scores:[{label:"Zero score",score:0,maxPoints:10,status:"normal",kind:"manual"},{label:"Pending",score:null,status:"normal"},{label:"Incomplete",score:null,status:"incomplete"}]},{offeringId:"b",subjectName:"Immersion",scores:[],finalGrade:{finalGrade:92,revision:2}}];renderFiltered();',context);
  const list=field("student-grades-list"),flatten=node=>[node.textContent,...node.children.flatMap(flatten)].join(" ");
  assert.equal(list.children.length,2);
  assert.equal(list.children[0].open,true);
  assert.equal(list.children[1].open,false);
  assert.match(flatten(list.children[0]),/0 \/ 10/);
  assert.match(flatten(list.children[0]),/Not yet graded/);
  assert.match(flatten(list.children[0]),/INC · For completion/);
  assert.match(flatten(list.children[1]),/Final grade: 92/);
  vm.runInContext("setAllExpanded(false)",context);
  field("student-grades-search").value="Immersion";vm.runInContext("renderFiltered()",context);
  assert.equal(list.children.length,1);
  assert.equal(list.children[0].open,true);
  assert.match(flatten(list.children[0]),/Final grade: 92/);
  field("student-grades-search").value="";vm.runInContext("renderFiltered()",context);
  assert.equal(list.children[0].open,false);
  field("student-grades-filter").value="graded";vm.runInContext("renderFiltered()",context);
  assert.equal(list.children.length,1);assert.equal(list.children[0].open,true);
  assert.match(flatten(list.children[0]),/0 \/ 10/);assert.doesNotMatch(flatten(list.children[0]),/Not yet graded|Incomplete/);
});
test("student assignment views prioritize actionable work and retain historical records",()=>{
  const source=readFileSync(new URL("../js/student/v4-assessments.mjs",import.meta.url),"utf8");
  const start=source.indexOf("  function assignmentState("),end=source.indexOf("  function appendDetails(",start);
  assert.ok(start>=0&&end>start);
  const context=vm.createContext({Date,schoolAssignmentState,schoolAssignmentToneClass});
  vm.runInContext(source.slice(start,end),context);
  const now=1700000000000;
  const group=(task,submission={},grade=null)=>{Object.assign(context,{task,submission,grade,now});return vm.runInContext("filterGroups(task,submission,grade,now)",context);};
  const closedExam={submissionSource:"studio",manualOpenRequired:true,manualAccessState:"closed",windowStatus:"waiting_for_teacher",submissionDeadlinePassed:true};
  assert.equal(group(closedExam),"history");
  assert.equal(group({...closedExam,submissionDeadlinePassed:false}),"action");
  assert.equal(group(closedExam,{canSubmitClosedExam:true,closedExamCheckpoint:{projectRevision:2}}),"action");
  assert.equal(group(closedExam,{error:"offline"}),"action unknown");
  assert.equal(group(closedExam,null),"action unknown");
  assert.equal(group(closedExam,{submitted:true}),"completed");
  assert.equal(group({}, {},{awarded:0}),"completed");
  assert.equal(group({lifecycle:"closed"}),"history");
  assert.equal(group({windowStatus:"closed"}),"overdue");
  assert.equal(group({windowStatus:"upcoming"}),"waiting");
  assert.equal(group({windowStatus:"waiting_for_teacher"}),"waiting");
  assert.equal(group({windowStatus:"waiting_for_teacher",submissionDeadlinePassed:true}),"overdue");
  assert.equal(group({windowStatus:"open",late:true}),"action overdue");
  assert.equal(group({windowStatus:"open"}),"action");
  assert.equal(group(closedExam,{status:"reopened",revisionDueAt:now+60000,submitted:true}),"action");
  assert.equal(group(closedExam,{status:"reopened",revisionDueAt:now-1,submitted:true}),"overdue");
  assert.equal(group(closedExam,{status:"reopened",submitted:true}),"action unknown");
  assert.equal(group({submissionSource:"studio"},{submitted:true,canResubmit:true}),"completed");
  assert.equal(group({}, {submitted:true,status:"reviewed"}),"completed");
  const filters=source.slice(source.indexOf("  function applyTaskFilters("),source.indexOf('  taskSearch?.addEventListener("input"'));
  assert.ok(filters.includes("row.hidden"));
  const rows=[{dataset:{filterGroups:"action",searchText:"programming java"}},{dataset:{filterGroups:"completed",searchText:"immersion"}},{dataset:{filterGroups:"history",searchText:"java exam"}},{dataset:{filterGroups:"action overdue",searchText:"java quiz"}}];
  const search={value:""},count={},empty={};
  const taskViews=["action","waiting","completed","overdue","history","all"].map(key=>({dataset:{taskView:key,label:key},setAttribute(name,value){this[name]=value;}}));
  const fixture=vm.createContext({list:{querySelectorAll:()=>rows},taskSearch:search,taskView:"action",taskViews,filterCount:count,noMatches:empty,clearTaskSearch:{},showAllTasks:{}});
  vm.runInContext(filters+"\napplyTaskFilters();",fixture);
  assert.deepEqual(rows.map(row=>row.hidden),[false,true,true,false]);assert.equal(count.textContent,"2 of 4 tasks");
  assert.equal(taskViews[0]["aria-pressed"],"true");assert.equal(taskViews[4].textContent,"history (1)");
  fixture.taskView="history";vm.runInContext("applyTaskFilters()",fixture);assert.deepEqual(rows.map(row=>row.hidden),[true,true,false,true]);
  search.value="missing";vm.runInContext("applyTaskFilters()",fixture);assert.equal(empty.hidden,false);
  search.value="";fixture.taskView="all";vm.runInContext("applyTaskFilters()",fixture);assert.deepEqual(rows.map(row=>row.hidden),[false,false,false,false]);
  assert.match(source,/let taskView="action"/);
  assert.ok(source.includes('taskView=String(target.dataset.filterGroups'));
});
test("compact student workspaces retain official links and controls",()=>{
  const html=name=>readFileSync(new URL("../"+name,import.meta.url),"utf8");
  for(const id of ["v4AssignmentSearch","v4AssignmentViews","v4AssignmentNoMatches","v4AssignmentsList"])
    assert.ok(html("student-assessments.html").includes('id="'+id+'"'));
  assert.ok(html("school-student-projects.html").indexOf('id="projectHubStudio"')<html("school-student-projects.html").indexOf('id="projectHubCommits"'));
  assert.ok(html("student-support.html").includes("school-student-settings.html#connected-services"));
  assert.doesNotMatch(html("student-support.html"),/OLD Repository Settings/);
  assert.match(html("student-playground.html"),/id="studioSubmitAssessment"/);
});
test("classroom and assignment cards share the same task state and preserve uncertain status",()=>{
  const source=readFileSync(new URL("../js/student/classroom-subject.mjs",import.meta.url),"utf8");
  const start=source.indexOf("function legacyStateFor("),end=source.indexOf("function badge(",start);
  assert.ok(start>=0&&end>start);
  const context=vm.createContext({Date,schoolAssignmentState});
  vm.runInContext(source.slice(start,end),context);
  const now=1700000000000;
  const cases=[
    [{windowStatus:"waiting_for_teacher"},{},null],
    [{manualOpenRequired:true,manualAccessState:"closed",submissionDeadlinePassed:false},{},null],
    [{manualOpenRequired:true,manualAccessState:"closed",submissionDeadlinePassed:true},{},null],
    [{manualOpenRequired:true,manualAccessState:"closed"},{canSubmitClosedExam:true,closedExamCheckpoint:{projectRevision:2}},null],
    [{submissionDeadlinePassed:true},{},null],
    [{windowStatus:"upcoming"},{},null],
    [{windowStatus:"open",late:true},{},null],
    [{windowStatus:"open"},{},null],
    [{windowStatus:"open"},null,null],
    [{},{error:"offline"},null],
    [{},{},{awarded:0}],
    [{},{status:"reopened",revisionDueAt:now+60000,submitted:true},{awarded:0}],
    [{},{status:"reopened",revisionDueAt:now-1,submitted:true},null],
    [{},{status:"reopened",submitted:true},null],
    [{submissionSource:"studio"},{submitted:true,canResubmit:true},null]
  ];
  for(const [task,submission,grade] of cases){
    Object.assign(context,{task,submission,grade,now});
    const classroom=vm.runInContext("stateFor(task,submission,grade,now)",context),expected=schoolAssignmentState(task,submission,grade,now);
    assert.equal(classroom.label,expected.label);assert.equal(classroom.groups,expected.groups);assert.equal(classroom.action,expected.action);assert.equal(classroom.unknown,expected.unknown);
  }
  assert.equal(schoolAssignmentState({windowStatus:"open"},null,null,now).action,false);
  assert.equal(schoolAssignmentState({windowStatus:"open"},null,null,now).unknown,true);
  assert.equal(schoolAssignmentState({},{},{awarded:0},now).label,"Graded");
  assert.equal(schoolAssignmentState({},{status:"reopened",revisionDueAt:now+60000},{awarded:0},now).label,"Revision requested");
  assert.equal(schoolAssignmentState({windowStatus:"open",late:true},{},null,now).groups,"action overdue");
  assert.ok(source.includes('el("subjectStreamFilter").value="material"'));
  assert.ok(source.includes('Boolean(item.offeringId)'));
  assert.ok(source.includes('profile=null;current=null;streamData=null'));
  assert.ok(source.includes('queue=tasks; // A released grade'));
  assert.ok(source.includes('revision?submission?.revisionDueAt:task.dueAt'));
  const html=readFileSync(new URL("../student-subject.html",import.meta.url),"utf8");
  assert.ok(html.includes('id="subjectStreamLink"'));
  assert.ok(html.includes('order-1 lg:order-2'));
  assert.ok(html.includes("Optional learning tools"));
});
test("student classroom discussion fails closed outside the exact verified context",()=>{
  const source=readFileSync(new URL("../js/student/classroom-subject.mjs",import.meta.url),"utf8");
  const start=source.indexOf("function discussionPermitted("),end=source.indexOf("function discussionControls(",start);
  assert.ok(start>=0&&end>start);
  const context=vm.createContext({legacyMode:false,busy:false,discussionBusy:false,current:{offeringId:"class-A"},picker:{scope:{current:{schoolId:"school-A"}}},auth:{currentUser:{uid:"student-A"}},discussion:{offeringId:"class-A",schoolId:"school-A",uid:"student-A",canPost:true,canComment:false}});
  vm.runInContext(source.slice(start,end),context);
  const allows=kind=>vm.runInContext("discussionAllowed("+JSON.stringify(kind)+")",context);
  assert.equal(allows("canPost"),true);assert.equal(allows("canComment"),false);
  context.discussion.canComment=true;assert.equal(allows("canComment"),true);
  context.busy=true;assert.equal(allows("canPost"),false);context.busy=false;
  context.discussionBusy=true;assert.equal(allows("canComment"),false);context.discussionBusy=false;
  context.picker.scope.current.schoolId="school-B";assert.equal(allows("canPost"),false);
  context.picker.scope.current.schoolId="school-A";context.current.offeringId="class-B";assert.equal(allows("canPost"),false);
  context.current.offeringId="class-A";context.auth.currentUser.uid="student-B";assert.equal(allows("canPost"),false);
  context.auth.currentUser.uid="student-A";context.legacyMode=true;assert.equal(allows("canPost"),false);
  context.legacyMode=false;context.discussion=null;assert.equal(allows("canComment"),false);
});
test("classroom publishing uses canonical callable and never automatically retries a write",async()=>{
  const source=readFileSync(new URL("../js/student/classroom-subject.mjs",import.meta.url),"utf8");
  const start=source.indexOf("async function publishDiscussion("),end=source.indexOf("function make(",start);
  assert.ok(start>=0&&end>start);
  const fields=new Map(),el=id=>{if(!fields.has(id))fields.set(id,{value:"Draft text",textContent:"",disabled:false});return fields.get(id);};
  let writes=[],refreshes=0,fail=false;
  const context=vm.createContext({el,discussionAllowed:()=>true,discussion:{offeringId:"class-A",uid:"student-A"},epoch:3,discussionBusy:false,auth:{currentUser:{uid:"student-A"}},discussionControls(){},streamApi:{},commentDrafts:new Map([["post-A","Draft text"]]),openDiscussions:new Set(),refresh:async()=>{refreshes++;},clearDiscussion(){},scoped:async(api,action,payload)=>{writes.push({action,payload});if(fail)throw Error("offline");return {status:"active",postId:"post-B",commentId:"comment-A"};}});
  vm.runInContext(source.slice(start,end),context);
  await vm.runInContext('publishDiscussion("create_comment"," Draft text ","post-A")',context);
  assert.equal(writes.length,1);assert.equal(writes[0].action,"create_comment");assert.equal(writes[0].payload.offeringId,"class-A");assert.equal(writes[0].payload.postId,"post-A");assert.equal(refreshes,1);
  assert.equal(context.commentDrafts.has("post-A"),false);
  fail=true;context.commentDrafts.set("post-A","Retained draft");
  await vm.runInContext('publishDiscussion("create_comment","Retained draft","post-A")',context);
  assert.equal(writes.length,2);assert.equal(refreshes,2);assert.equal(context.commentDrafts.get("post-A"),"Retained draft");assert.match(el("subjectDiscussionStatus").textContent,/could not be confirmed/);
});
test("classroom ownership controls require exact scope, author and server capability",()=>{
  const source=readFileSync(new URL("../js/student/classroom-subject.mjs",import.meta.url),"utf8");
  const start=source.indexOf("function ownedDiscussionItem("),end=source.indexOf("function discussionControls(",start);
  assert.ok(start>=0&&end>start);
  const own={postId:"p",authorUid:"student",authorRole:"student",revision:2,canEdit:true,canModerate:true,comments:[{commentId:"c",authorUid:"student",canDelete:true},{commentId:"other",authorUid:"other",canDelete:true}]};
  const context=vm.createContext({legacyMode:false,busy:false,discussionBusy:false,current:{offeringId:"class"},picker:{scope:{current:{schoolId:"school"}}},auth:{currentUser:{uid:"student"}},discussion:{offeringId:"class",schoolId:"school",uid:"student",canPost:true,canComment:true},streamData:{posts:[own,{...own,postId:"other",authorUid:"other"}],availability:{posts:true}}});
  vm.runInContext(source.slice(start,end),context);
  const can=(action,post="p",comment="")=>vm.runInContext("ownedDiscussionAllowed("+[action,post,comment].map(JSON.stringify).join(",")+")",context);
  assert.equal(can("update"),true);assert.equal(can("archive"),true);assert.equal(can("archive_comment","p","c"),true);
  assert.equal(can("archive","other"),false);assert.equal(can("archive_comment","p","other"),false);
  context.discussion.canPost=false;assert.equal(can("update"),false);assert.equal(can("archive"),true);
  own.canModerate=false;assert.equal(can("archive"),false);own.canModerate=true;
  own.comments[0].canDelete=false;assert.equal(can("archive_comment","p","c"),false);own.comments[0].canDelete=true;
  context.picker.scope.current.schoolId="other";assert.equal(can("archive"),false);
  context.picker.scope.current.schoolId="school";context.current.offeringId="other";assert.equal(can("archive"),false);
  context.current.offeringId="class";context.auth.currentUser.uid="other";assert.equal(can("archive"),false);
  context.auth.currentUser.uid="student";context.discussionBusy=true;assert.equal(can("archive"),false);
  context.discussionBusy=false;context.streamData.availability.posts=false;assert.equal(can("archive"),false);
});
test("student post edit checks revision, archive uses explicit confirmation, and failures retain draft",async()=>{
  const source=readFileSync(new URL("../js/student/classroom-subject.mjs",import.meta.url),"utf8");
  const start=source.indexOf("async function changeOwnedDiscussion("),end=source.indexOf("function ownershipControl(",start);
  const item={revision:2,title:"Original title",postId:"p"};
  const fields=new Map(),el=id=>{if(!fields.has(id))fields.set(id,{textContent:"",disabled:false});return fields.get(id);};
  let writes=[],refreshes=0,confirm=false,fail=false;
  const drafts=new Map([["p",{revision:2,body:"Updated"}]]);
  const context=vm.createContext({el,ownedDiscussionAllowed:()=>true,ownedDiscussionItem:()=>item,discussion:{offeringId:"class",schoolId:"school",uid:"student"},epoch:1,discussionBusy:false,auth:{currentUser:{uid:"student"}},picker:{scope:{current:{schoolId:"school"}}},discussionControls(){},streamApi:{},window:{confirm:()=>confirm},postEditDrafts:drafts,commentDrafts:new Map(),openDiscussions:new Set(),refresh:async()=>{refreshes++;},clearDiscussion(){},scoped:async(api,action,payload)=>{writes.push({action,payload});if(fail)throw Error("offline");return {postId:"p",status:action==="archive"?"archived":"active",revision:3};}});
  vm.runInContext(source.slice(start,end),context);
  const run=expr=>vm.runInContext(expr,context);
  await run('changeOwnedDiscussion("update","p","",{revision:1,body:"Stale"})');assert.equal(writes.length,0);
  await run('changeOwnedDiscussion("archive","p")');assert.equal(writes.length,0);
  fail=true;await run('changeOwnedDiscussion("update","p","",{revision:2,body:"Updated"})');
  assert.equal(writes.length,1);assert.equal(refreshes,1);assert.equal(drafts.has("p"),true);assert.equal(writes[0].payload.expectedRevision,2);assert.equal(writes[0].payload.title,"Original title");
  fail=false;await run('changeOwnedDiscussion("update","p","",{revision:2,body:"Updated"})');assert.equal(drafts.has("p"),false);
  confirm=true;await run('changeOwnedDiscussion("archive","p")');assert.equal(writes.length,3);assert.equal(writes[2].action,"archive");
});

test("student classroom lists each enrolled offering without subject-name priority or merged counts",()=>{
  const source=readFileSync(new URL("../js/student/classroom.mjs",import.meta.url),"utf8");
  const start=source.indexOf("function groupSubjects("),end=source.indexOf("function clearAgenda(",start);
  assert.ok(start>=0&&end>start);
  const context=vm.createContext({
    profile:{classes:[
      {offeringId:"programming-a",subjectId:"programming",subject:"Computer Programming 4",section:"A",term:"2"},
      {offeringId:"immersion-a",subjectId:"immersion",subject:"Work Immersion",section:"A",term:"2"},
      {offeringId:"immersion-b",subjectId:"immersion",subject:"Work Immersion",section:"B",term:"2"},
      {offeringId:"math-a",subjectId:"math",subject:"Applied Mathematics",section:"A",term:"2"},
      {subjectId:"missing",subject:"No offering"},
      {offeringId:"immersion-a",subjectId:"immersion",subject:"Work Immersion"}
    ]},
    tasks:[{taskId:"p1",offeringId:"programming-a"},{taskId:"w1",offeringId:"immersion-a"},{taskId:"w2",offeringId:"immersion-a"},{taskId:"w3",offeringId:"immersion-b"},{taskId:"w3",offeringId:"immersion-b"},{taskId:"x",offeringId:"not-enrolled"}]
  });
  vm.runInContext(source.slice(start,end),context);
  const rows=vm.runInContext("groupSubjects(profile,tasks)",context);
  assert.deepEqual(Array.from(rows,x=>x.offeringIds[0]),["math-a","programming-a","immersion-a","immersion-b"]);
  assert.deepEqual(Array.from(rows,x=>x.assignmentCount),[0,1,2,1]);
  assert.deepEqual(Array.from(vm.runInContext("groupSubjects(profile,null)",context),x=>x.assignmentCount),[null,null,null,null]);
  assert.match(source,/params\.set\("schoolId",picker\.scope\.current\.schoolId\)/);
  assert.doesNotMatch(source,/Computer Programming stays the default|programmingSubject\(/);
});
test("subject stream resolves exact enrolled offering and rejects foreign or conflicting offering IDs",()=>{
  const source=readFileSync(new URL("../js/student/classroom-subject.mjs",import.meta.url),"utf8");
  const start=source.indexOf("function resolveClass("),end=source.indexOf("function courseLabel(",start);
  assert.ok(start>=0&&end>start);
  const context=vm.createContext({legacyMode:false,requestedOfferingId:"immersion-a",requestedSubjectId:"immersion",requestedSubjectName:"Old title",classes:[
    {offeringId:"programming-a",subjectId:"programming",subject:"Computer Programming 4"},
    {offeringId:"immersion-a",subjectId:"immersion",subject:"Work Immersion"},
    {offeringId:"math-a",subjectId:"math",subject:"Applied Mathematics"}
  ]});
  vm.runInContext(source.slice(start,end),context);
  const resolve=()=>vm.runInContext("resolveClass(classes)",context);
  assert.equal(resolve().offeringId,"immersion-a");
  context.requestedOfferingId="foreign";assert.equal(resolve(),null);
  context.requestedOfferingId="programming-a";assert.equal(resolve(),null);
  context.requestedOfferingId="";context.requestedSubjectId="";context.requestedSubjectName="";assert.equal(resolve().offeringId,"math-a");
  context.requestedSubjectName="Work Immersion";assert.equal(resolve().offeringId,"immersion-a");
  assert.match(source,/\.filter\(task=>task\.offeringId===current\.offeringId\)/);
  assert.match(source,/scoped\(streamApi,"list",\{offeringId:current\.offeringId,pageVersion:1\}\)/);
});
test("exact school offering assignment views exclude historical flat programming records",()=>{
  const source=readFileSync(new URL("../js/student/assessments.js",import.meta.url),"utf8");
  const start=source.indexOf("const selectedSubjectName="),end=source.indexOf("const subjectLabel=",start);
  const enabled=query=>vm.runInNewContext(source.slice(start,end)+"\nlegacySubjectEnabled;",{assignmentParams:new URLSearchParams(query)});
  assert.equal(enabled("?offeringId=immersion-a&subject=Work+Immersion"),false);
  assert.equal(enabled("?offeringId=programming-a&subject=Computer+Programming"),false);
  assert.equal(enabled("?subject=Work+Immersion"),false);
  assert.equal(enabled("?subjectId=computer-programming&legacy=1"),true);
  assert.equal(enabled(""),true);
});


import {appendClassroomPosts,prependClassroomComments,classroomPageCursor,classroomReadRevoked} from "../js/core/classroom-pagination.mjs";
test("classroom pages retain loaded records, deduplicate and reject nonadvancing or unrelated cursors",()=>{
  const a={postId:"a",body:"First observed"},b={postId:"b"},c={postId:"c"};
  assert.deepEqual(appendClassroomPosts([a,b],[{...a,body:"Later duplicate"},c,c]),[a,b,c]);
  assert.deepEqual(prependClassroomComments([{commentId:"new"}],[{commentId:"old"},{commentId:"new"},{commentId:"old"}]),[{commentId:"old"},{commentId:"new"}]);
  const next={version:1,schoolId:"school-a",offeringId:"class-a",postId:"",id:"a",seconds:10,nanoseconds:1};
  assert.equal(classroomPageCursor({pageVersion:1,offeringId:"class-a",nextPostCursor:next},"class-a"),next);
  assert.equal(classroomPageCursor({offeringId:"class-a"},"class-a"),null);
  assert.throws(()=>classroomPageCursor({offeringId:"class-b",pageVersion:1},"class-a"),/context changed/);
  assert.throws(()=>classroomPageCursor({offeringId:"class-a",pageVersion:1,nextPostCursor:next},"class-a",next),/did not advance/);
  assert.throws(()=>classroomPageCursor({offeringId:"class-a",postId:"p2"},"class-a",null,"p1"),/context changed/);
  assert.equal(classroomReadRevoked({code:"functions/permission-denied"}),true);
  assert.equal(classroomReadRevoked({code:"functions/unavailable"}),false);
});
test("student and teacher classroom expose explicit older post and comment loading",()=>{
  for(const [controller,page,id] of [["../js/student/classroom-subject.mjs","../student-subject.html","subjectStreamOlder"],["../js/assessment/classroom-stream.mjs","../teacher-classroom.html","teacherClassroomOlder"]]){
    const source=readFileSync(new URL(controller,import.meta.url),"utf8"),html=readFileSync(new URL(page,import.meta.url),"utf8");
    assert.ok(html.includes('id="'+id+'"'));
    assert.ok(source.includes("pageVersion:1"));
    assert.ok(source.includes('postId?"list_comments":"list"'));
    assert.ok(source.includes("prependClassroomComments("));
    assert.ok(source.includes("appendClassroomPosts("));
    assert.ok(source.includes("classroomReadRevoked(error)"));
  }
});

test("subject title switcher uses compact names without losing verified offering identity",()=>{
  const source=readFileSync(new URL("../js/student/classroom-subject.mjs",import.meta.url),"utf8");
  const start=source.indexOf("function classroomChoiceLabels("),end=source.indexOf("function closeSubjectSwitch(",start);
  const rows=[{subject:"Work Immersion",offeringId:"a"},{subject:"Computer Programming 4",offeringId:"b"},
    {subject:"English",offeringId:"c",section:"A"},{subject:"English",offeringId:"d",section:"B"}];
  const ctx=vm.createContext({rows,courseLabel:row=>row.section||""});
  vm.runInContext(source.slice(start,end),ctx);
  const choices=vm.runInContext("classroomChoiceLabels(rows)",ctx);
  assert.deepEqual(Array.from(choices,x=>x.label),["Work Immersion","Computer Programming 4","English — A","English — B"]);
  assert.deepEqual(Array.from(choices,x=>x.row.offeringId),["a","b","c","d"]);
  const html=readFileSync(new URL("../student-subject.html",import.meta.url),"utf8");
  assert.ok(html.includes('id="subjectSwitchButton"'));
  assert.ok(html.includes('aria-label="Switch subject"'));
  assert.ok(html.includes('<dialog id="subjectSwitchDialog"'));
  assert.doesNotMatch(html,/id="subjectOfferingSelect"/);
  assert.ok(source.includes('dialog.showModal()'));
  assert.ok(source.includes('q.set("schoolId",picker.scope.current.schoolId)'));
  assert.ok(source.includes('if(busy||discussionBusy||!auth.currentUser)return;'));
  assert.ok(source.includes('button.setAttribute("aria-current","true")'));
});

test("teacher Classroom prioritizes the existing action queue and keeps local filters scoped",()=>{
 const html=readFileSync(new URL("../teacher-classroom.html",import.meta.url),"utf8");
 const source=readFileSync(new URL("../js/assessment/classroom-stream.mjs",import.meta.url),"utf8");
 assert.ok(html.indexOf('id="teacherClassroomActionQueuePanel"')<html.indexOf('id="teacherClassroomPreparationCount"'));
 assert.ok(html.includes('id="teacherClassroomRosterSearch"'));
 assert.ok(html.includes('id="teacherClassroomFilterClear"'));
 assert.ok(source.includes('const visible=students.filter(row=>!term||String(row.name||"").toLowerCase().includes(term))'));
 assert.ok(source.includes('const students=rosterStudents.filter(row=>row.status==="active")'));
 assert.ok(source.includes('keepDraft();resetClassroomFilters();pendingMaterialHandoff=null;requestedOfferingId=select.value'));
 assert.ok(source.includes('finally{endStream();endRoster();}'));
 assert.ok(source.includes('loadedOffering!==current()?.offeringId||!student?.personId'));
});

test("teacher Classroom filters loaded assessments without treating publication as exam access",()=>{
 const source=readFileSync(new URL("../js/assessment/classroom-stream.mjs",import.meta.url),"utf8");
 const start=source.indexOf("function classroomWorkMatches("),end=source.indexOf("function renderClasswork(",start);
 const ctx=vm.createContext({});vm.runInContext(source.slice(start,end),ctx);
 const match=vm.runInContext("classroomWorkMatches",ctx);
 const item={title:"Quarterly Assessment",assessmentType:"Quiz",published:true,lifecycle:"active",canReview:true,dueAt:2000};
 assert.equal(match(item,{},"upcoming","quarterly quiz",1000),true);
 assert.equal(match({...item,lifecycle:"closed"},{},"upcoming","",1000),false);
 assert.equal(match({...item,published:false},{},"draft","",1000),true);
 assert.equal(match(item,undefined,"review","",1000),false);
 assert.equal(match(item,{draftGrades:2},"review","",1000),true);
 assert.equal(match({...item,canReview:false},{awaitingGrade:2},"review","",1000),false);
 assert.ok(source.includes("Review status is incomplete."));
});
test("teacher composer scopes browser draft identity and checks publication receipts",()=>{
 const source=readFileSync(new URL("../js/assessment/classroom-stream.mjs",import.meta.url),"utf8");
 assert.ok(source.includes("composerDraftKey!==draftKey(composerOffering)"));
 assert.ok(source.includes("Browser storage unavailable. Draft retained on this page only"));
 assert.ok(source.includes("if(confirmReceipt&&!confirmReceipt(receipt))"));
 assert.ok(source.indexOf("if(confirmReceipt&&!confirmReceipt(receipt))")<source.indexOf("if(after)after();"));
 assert.ok(source.includes('receipt.postId===details.postId&&receipt.revision===details.expectedRevision+1'));
});

test("teacher Classroom does not report complete review or material coverage from incomplete data",()=>{
 const source=readFileSync(new URL("../js/assessment/classroom-stream.mjs",import.meta.url),"utf8");
 assert.ok(source.includes("Review counts are incomplete."));
 assert.ok(source.includes("Linked preparation could not load."));
 assert.ok(source.includes("No materials in the loaded posts."));
 assert.ok(source.includes('el("teacherClassroomLink").addEventListener("invalid"'));
});

test("Classroom handoffs preserve verified school and offering and do not silently select another class",()=>{
 const source=readFileSync(new URL("../js/assessment/classroom-stream.mjs",import.meta.url),"utf8");
 const start=source.indexOf("function classroomDestination("),end=source.indexOf("function verifiedClassroom(",start);
 const ctx=vm.createContext({URLSearchParams});vm.runInContext(source.slice(start,end),ctx);
 const choose=vm.runInContext("initialClassroomChoice",ctx),href=vm.runInContext("classroomDestination",ctx);
 const items=[{offeringId:"a"},{offeringId:"b"}];
 assert.equal(choose(items,"","b","school-a","school-a"),"b");
 assert.equal(choose(items,"","retired","school-a","school-a"),"");
 assert.equal(choose(items,"","b","school-b","school-a"),"");
 assert.equal(choose(items,"retired","","","school-a"),"");
 assert.equal(choose(items,"","","","school-a"),"");
 assert.equal(choose([items[0]],"","","","school-a"),"a");
 assert.equal(href("school-gradebook.html","school-a",{view:"review",offeringId:"a",task:"t"}),"school-gradebook.html?schoolId=school-a&view=review&offeringId=a&task=t");
 assert.equal(href("class-record.html","",{offering:"a"}),"");
 assert.ok(source.includes('loadedOffering===item.offeringId'));
});

test("teacher materials use explicit public topic metadata and preserve publication capability",()=>{
 const source=readFileSync(new URL("../js/assessment/classroom-stream.mjs",import.meta.url),"utf8");
 assert.ok(source.includes("materialTopicsAvailable=stream.materialTopicsVersion===1"));
 assert.ok(source.includes("details.topicLabel===undefined||receipt.topicLabel===details.topicLabel"));
 assert.ok(source.includes("topic:post.topicLabel"));
 assert.ok(source.includes("Finish or clear your current unpublished draft"));
 const server=readFileSync(new URL("../functions/school-classroom-stream.js",import.meta.url),"utf8");
 const start=server.indexOf("function materialTopicLabel("),end=server.indexOf("function millis(",start);
 const label=vm.runInNewContext(server.slice(start,end)+"\nmaterialTopicLabel;",{deny:(code,message)=>{throw Error(message)}});
 assert.equal(label("material","teacher"," Week 3   Loops "),"Week 3 Loops");
 assert.equal(label("material","teacher",undefined,"Existing"),"Existing");
 assert.equal(label("material","teacher","","Existing"),"");
 assert.equal(label("material","student","Private"),"");
 assert.equal(label("announcement","teacher","Private"),"");
 assert.throws(()=>label("material","teacher","x".repeat(101)),/100 characters/);
});

test("material assessment references require published same-offering tasks",()=>{
 const server=readFileSync(new URL("../functions/school-classroom-stream.js",import.meta.url),"utf8");
 const start=server.indexOf("function isPublishedMaterialAssessment("),end=server.indexOf("function millis(",start);
 const eligible=vm.runInNewContext(server.slice(start,end)+"\nisPublishedMaterialAssessment;");
 const row={schoolId:"a",offeringId:"x",status:"deployed",published:true,lifecycle:"active"};
 assert.equal(eligible(row,"a","x"),true);assert.equal(eligible(row,"b","x"),false);assert.equal(eligible(row,"a","y"),false);
 assert.equal(eligible({...row,published:false},"a","x"),false);assert.equal(eligible({...row,lifecycle:"archived"},"a","x"),false);
 const source=readFileSync(new URL("../js/assessment/classroom-stream.mjs",import.meta.url),"utf8");assert.ok(source.includes("receipt.relatedTaskId===details.relatedTaskId"));
});

test("planner handoff prepares only a verified empty classroom draft",()=>{
 const source=readFileSync(new URL("../js/assessment/classroom-stream.mjs",import.meta.url),"utf8");
 const start=source.indexOf("function materialHandoffSeed("),end=source.indexOf("async function consumeMaterialHandoff(",start);
 const seed=vm.runInNewContext(source.slice(start,end)+"\nmaterialHandoffSeed;",{draftHasContent:row=>Boolean(row.title||row.body||row.topic)});
 const req={schoolId:"a",offeringId:"x",week:"Week 3"},ctx={schoolId:"a",offeringId:"x"};
 assert.equal(seed(req,ctx,{},true).topic,"Week 3");assert.equal(seed(req,ctx,{title:"Keep"},true).preserve,true);
 assert.equal(seed(req,{...ctx,schoolId:"b"},{},true),null);assert.equal(seed(req,{...ctx,offeringId:"y"},{},true),null);
 assert.equal(seed({...req,week:"private content"},ctx,{},true).topic,"");assert.equal(seed(req,ctx,{},false).topic,"");
 const mapId="a".repeat(64),unit={mapId,version:2,unitId:"unit-1"};
 assert.equal(seed({...req,...unit},ctx,{},true).curriculumunit,JSON.stringify([mapId,2,"unit-1"]));
 assert.equal(seed({...req,...unit,version:0},ctx,{},true).curriculumunit,"");
 assert.equal(seed({...req,...unit,unitId:"private text"},ctx,{},true).curriculumunit,"");
 assert.equal(seed({...req,...unit},ctx,{title:"Existing draft"},true).preserve,true);
 assert.equal(seed({...req,...unit}, {...ctx,schoolId:"other"},{},true),null);
 assert.ok(source.includes("await loadCurriculumOptions({duringHandoff:true})"));
 assert.ok(source.includes("!curriculumOptionValues.has(data.curriculumunit)"));
 assert.ok(source.includes('["draftMaterial","materialWeek","materialMap","materialVersion","materialUnit"]'));
 const planner=readFileSync(new URL("../js/lesson-review/planner-school-options.mjs",import.meta.url),"utf8");
 assert.ok(planner.includes('context.platformOverride'));assert.ok(planner.includes('context?.uid!==workspaceUid()'));
});

test("subject stream action filters reuse authoritative assignment states and exclude uncertainty",()=>{
 const source=readFileSync(new URL("../js/student/classroom-subject.mjs",import.meta.url),"utf8");
 const start=source.indexOf("function subjectTaskMatches("),end=source.indexOf("function renderUpcoming(",start);
 const match=vm.runInNewContext(source.slice(start,end)+"\nsubjectTaskMatches;");
 const now=1700000000000;
 assert.equal(match("action",schoolAssignmentState({windowStatus:"open"},null,null,now)),false);
 assert.equal(match("action",schoolAssignmentState({windowStatus:"open"},{},null,now)),true);
 assert.equal(match("action",schoolAssignmentState({},{status:"reopened",revisionDueAt:now+10000},{awarded:0},now)),true);
 assert.equal(match("waiting",schoolAssignmentState({windowStatus:"upcoming"},{},null,now)),true);
 assert.equal(match("action",schoolAssignmentState({},{submitted:true},{awarded:0},now)),false);
 const searchStart=source.indexOf("function subjectSearchMatches("),searchEnd=source.indexOf("function filterSubjectChoices(",searchStart);
 const search=vm.runInNewContext(source.slice(searchStart,searchEnd)+"\nsubjectSearchMatches;");
 assert.equal(search(["English","Section B"],"english b"),true);assert.equal(search(["English","Section B"],"math"),false);
 assert.ok(source.includes("link.href=taskHref(task)"));
 assert.ok(source.includes("availability.statusLoading"));
 assert.ok(source.includes("picker.scope.assertLease(lease)"));
 const html=readFileSync(new URL("../student-subject.html",import.meta.url),"utf8");assert.ok(html.includes('id="subjectNextActions"'));assert.ok(html.includes('id="subjectStreamClear"'));
});

test("subject workspace progressive status read is fenced to its original school and account",()=>{
 const source=readFileSync(new URL("../js/student/classroom-subject.mjs",import.meta.url),"utf8");
 assert.ok(source.includes("while(next<queue.length&&stillCurrent())"));
 assert.ok(source.includes("turn===epoch&&auth.currentUser?.uid===lease.uid&&picker.scope.current?.schoolId===lease.schoolId"));
 assert.ok(source.includes('availability.statusLoading?"Checking status…"'));
 assert.ok(source.includes('if(!preserveLimit)streamLimit=20'));
 assert.ok(source.includes('subjectUid!==user?.uid'));
});

test("student material topics filter existing published resource posts without new data sources",()=>{
 const source=readFileSync(new URL("../js/student/classroom-subject.mjs",import.meta.url),"utf8");
 const start=source.indexOf("function materialTopicName("),end=source.indexOf("function paintStream(",start);
 const ctx=vm.createContext({});vm.runInContext(source.slice(start,end),ctx);
 const choices=vm.runInContext("materialTopicChoices",ctx),match=vm.runInContext("materialTopicMatches",ctx);
 const posts=[{kind:"material",topicLabel:"Week 2"},{kind:"material",topicLabel:"Week 2"},{kind:"material",topicLabel:"Week 1"},{kind:"material"},{kind:"post",topicLabel:"Private"}];
 assert.deepEqual(Array.from(choices(posts)),["Week 1","Week 2"]);
 assert.equal(match(posts[0],"topic:Week 2"),true);assert.equal(match(posts[2],"topic:Week 2"),false);
 assert.equal(match(posts[3],"__none__"),true);assert.equal(match(posts[4],"topic:Private"),false);
 assert.ok(source.includes("known+\" of \"+tasks.length+\" listed assignments have confirmed status."));
});

test("material assessment navigation joins only the current authorized assignment list",()=>{
 const source=readFileSync(new URL("../js/student/classroom-subject.mjs",import.meta.url),"utf8");
 const start=source.indexOf("function linkedMaterialTask("),end=source.indexOf("function materialTopicChoices(",start);
 const ctx=vm.createContext({});vm.runInContext(source.slice(start,end),ctx);
 const resolve=vm.runInContext("linkedMaterialTask",ctx),topics=vm.runInContext("linkedAssignmentTopics",ctx);
 const task={taskId:"a",offeringId:"x",title:"Quiz"},foreign={taskId:"a",offeringId:"other",title:"Foreign"};
 const post={kind:"material",relatedTaskId:"a",topicLabel:"Week 2"};
 assert.equal(resolve(post,[foreign,task],"x"),task);assert.equal(resolve(post,[foreign],"x"),null);assert.equal(resolve(post,[],"x"),null);assert.equal(resolve({...post,kind:"post"},[task],"x"),null);
 assert.deepEqual(Array.from(topics(task,[post,post,{...post,topicLabel:"Week 1"}],"x")),["Week 1","Week 2"]);
 assert.deepEqual(Array.from(topics(foreign,[post],"x")),[]);
 assert.ok(source.includes("link.href=taskHref(related)"));
});

test("material sequence orders explicit week labels numerically without inventing missing weeks",()=>{
 const source=readFileSync(new URL("../js/student/classroom-subject.mjs",import.meta.url),"utf8");
 const start=source.indexOf("function materialTopicName("),end=source.indexOf("function materialTopicMatches(",start);
 const order=vm.runInNewContext(source.slice(start,end)+"\nmaterialSequence;");
 const rows=[{post:{topicLabel:"Week 10",postId:"a"},time:1},{post:{topicLabel:"Week 2",postId:"b"},time:1},{post:{topicLabel:"",postId:"c"},time:5},{post:{topicLabel:"Review",postId:"d"},time:2},{post:{topicLabel:"Week 2",postId:"e"},time:3}];
 assert.deepEqual(Array.from(order(rows),x=>x.post.postId),["e","b","a","d","c"]);
 assert.equal(rows[0].post.postId,"a");
});

import {projectAgenda} from "../js/student/classroom-agenda.mjs";
test("weekly student agenda uses exact offering identity and separates scheduled deadlines from pending work",()=>{
  const now=1700000000000,classes=[{offeringId:"a",subject:"Work Immersion"},{offeringId:"b",subject:"Computer Programming 4"}];
  const slot={day:"mon",startTime:"08:00",endTime:"09:00",room:"Room A"};
  const schedules=[{offeringId:"b",meetings:[{...slot,day:"tue"},slot,slot,{...slot,startTime:"99:00"}]},
    {offeringId:"a",meetings:[{...slot,startTime:"07:00"}]},{offeringId:"foreign",meetings:[slot]}];
  const tasks=[{taskId:"x",offeringId:"a",title:"Journal",dueAt:now+5000},{taskId:"y",offeringId:"b",title:"Quiz",dueAt:now+2000},
    {taskId:"x",offeringId:"a",dueAt:now+5000},{taskId:"past",offeringId:"a",dueAt:now-1},{taskId:"closed",offeringId:"b",dueAt:now+1,lifecycle:"closed"},
    {taskId:"foreign",offeringId:"foreign",dueAt:now+1}];
  const result=projectAgenda(classes,schedules,tasks,now);
  assert.deepEqual(result.meetings.map(x=>[x.row.offeringId,x.day,x.startTime]),[["a","mon","07:00"],["b","mon","08:00"],["b","tue","08:00"]]);
  assert.deepEqual(result.deadlines.map(x=>x.taskId),["y","x"]);
  assert.equal(result.deadlines[0].row.subject,"Computer Programming 4");
  const html=readFileSync(new URL("../student-classroom.html",import.meta.url),"utf8");
  assert.ok(html.includes("Includes scheduled work, even if already submitted."));
  assert.ok(html.includes('id="classroomAgenda"'));
});

test("student subject search matches only existing offering labels and distinguishes loading",()=>{
 const source=readFileSync(new URL("../js/student/classroom.mjs",import.meta.url),"utf8");
 const start=source.indexOf("function subjectMatches("),end=source.indexOf("function resetSubjectSearch(",start);
 const match=vm.runInNewContext(source.slice(start,end)+"\nsubjectMatches;");
 const item={subject:"Work Immersion",classes:[{section:"St. Carlo",term:"Semester 2"}]};
 assert.equal(match(item,"immersion carlo"),true);assert.equal(match(item,"programming"),false);
 assert.ok(source.includes('subjectsState==="ready"'));
 assert.ok(source.includes('context.uid!==auth.currentUser?.uid'));
 assert.ok(source.includes('scheduleLoading:true'));
 const html=readFileSync(new URL("../student-classroom.html",import.meta.url),"utf8");
 assert.ok(html.includes('id="classroomSubjectSearch"'));
 assert.ok(html.indexOf("Upcoming scheduled deadlines")<html.indexOf("Weekly class schedule"));
});


test("combined curriculum planner preserves verified private classroom material handoff",()=>{
 const source=readFileSync(new URL("../js/lesson-review/planner-school-options.mjs",import.meta.url),"utf8");
 const start=source.indexOf("function plannerMaterialRoute("),end=source.indexOf("let materialContextLease=",start);
 const route=vm.runInNewContext(source.slice(start,end)+"\nplannerMaterialRoute;",{URLSearchParams});
 const teacher={schoolId:"school-a",roles:["teacher"]},offering={offeringId:"class-a"};
 assert.equal(route(teacher,offering,"Week 2"),"teacher-classroom.html?schoolId=school-a&offeringId=class-a&draftMaterial=1&materialWeek=Week+2#class-stream");
 assert.equal(route(teacher,offering,"private plan text"),"teacher-classroom.html?schoolId=school-a&offeringId=class-a&draftMaterial=1#class-stream");
 assert.equal(route({...teacher,roles:["school_admin"]},offering,"Week 2"),"");assert.equal(route({...teacher,platformOverride:true},offering,"Week 2"),"");
 const alignment={schoolId:teacher.schoolId,offeringId:offering.offeringId,mapId:"a".repeat(64),version:3,selections:[{unitId:"unit-1",code:"private-competency",description:"private lesson"},{unitId:"unit-1",code:"second"}]};
 const url=new URL(route(teacher,offering,"Week 2",alignment),"https://example.test/");
 assert.equal(url.searchParams.get("materialMap"),alignment.mapId);assert.equal(url.searchParams.get("materialVersion"),"3");assert.equal(url.searchParams.get("materialUnit"),"unit-1");
 assert.ok(!url.href.includes("private")&&!url.href.includes("competency"));
 for(const invalid of [{...alignment,schoolId:"other"},{...alignment,offeringId:"other"},{...alignment,version:0},{...alignment,selections:[...alignment.selections,{unitId:"unit-2"}]}]){
  assert.equal(new URL(route(teacher,offering,"Week 2",invalid),"https://example.test/").searchParams.has("materialUnit"),false);
 }
 assert.ok(source.includes("picker.scope.assertLease(materialContextLease)"));assert.ok(source.includes("materialContextLease=null;updateClassroomMaterial()"));
 assert.ok(source.includes("mountInstructionWorkspace"));assert.ok(source.includes("coordinatorCurriculumUnsaved()"));
});

test("instructional handoffs open only the exact verified class and allowed view",()=>{
 const planner=readFileSync(new URL("../js/lesson-review/planner-school-options.mjs",import.meta.url),"utf8");
 const start=planner.indexOf("function instructionHandoffView("),end=planner.indexOf("function consumeInstructionRoute(",start);
 const view=vm.runInNewContext(planner.slice(start,end)+"\ninstructionHandoffView;");
 const scope={schoolId:"school-a",roles:["teacher"]},req={schoolId:"school-a",offeringId:"class-a",view:"delivery"};
 assert.equal(view(req,scope,"class-a"),"delivery");
 assert.equal(view({...req,view:"competency"},scope,"class-a"),"competency");
 assert.equal(view(req,{...scope,schoolId:"school-b"},"class-a"),"");
 assert.equal(view(req,scope,"class-b"),"");
 assert.equal(view(req,{...scope,roles:["school_admin"]},"class-a"),"");
 assert.equal(view(req,{...scope,platformOverride:true},"class-a"),"");
 assert.equal(view({...req,view:"unknown"},scope,"class-a"),"");
 assert.equal(view({...req,schoolId:""},scope,"class-a"),"");
 assert.ok(planner.includes("offerings.some(item=>item.offeringId===handoff.offeringId)"));
 assert.ok(planner.includes("deliveryPanel.open=true;showOfficialMap();instructionWorkspace?.open(requestedView)"));
 const classroom=readFileSync(new URL("../js/assessment/classroom-stream.mjs",import.meta.url),"utf8");
 assert.ok(classroom.includes('setHandoff("teacherClassroomDeliveryLink",target("lesson-planner.html",{offeringId,instructionView:"delivery"}))'));
 const html=readFileSync(new URL("../teacher-classroom.html",import.meta.url),"utf8");
 assert.ok(html.includes('id="teacherClassroomDeliveryLink"'));
});
