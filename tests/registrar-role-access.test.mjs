import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {readFileSync} from "node:fs";

const require=createRequire(import.meta.url);
const {activeRoles}=require("../functions/tenant-access.js");
const {roleHome,workspaceHome,sessionDestination}=await import("../js/core/session-destination-v4-pilot.mjs");
const {buildNavigationIA}=await import("../js/core/navigation-ia.mjs");

const tenant=readFileSync(new URL("../functions/tenant-access.js",import.meta.url),"utf8");
const people=readFileSync(new URL("../functions/people-directory.js",import.meta.url),"utf8");
const enrollment=readFileSync(new URL("../functions/school-enrollment.js",import.meta.url),"utf8");
const records=readFileSync(new URL("../functions/school-student-records.js",import.meta.url),"utf8");
const guard=readFileSync(new URL("../js/core/auth-guard-v4-pilot.js",import.meta.url),"utf8");
const peopleUi=readFileSync(new URL("../js/school-admin/people-access.mjs",import.meta.url),"utf8");
const workflow=readFileSync(new URL("../js/school-admin/workflow-shell.mjs",import.meta.url),"utf8");

test("Registrar is a verified school membership role",()=>{
  assert.deepEqual(activeRoles({status:"active",roles:["registrar","teacher","unknown"]}).sort(),["registrar","teacher"]);
  assert.deepEqual(activeRoles({status:"active",roles:["student","teacher","registrar","school_admin","finance","unknown"]}).sort(),["finance","registrar","school_admin","student","teacher"]);
});

test("Registrar is granted only through canonical staff-bound access workflows",()=>{
  assert.match(people,/\["student","teacher","registrar","finance"\]\.includes\(role\)/);
  assert.match(people,/\["teacher","registrar","finance"\]\.includes\(role\)/);
  assert.match(people,/registrar_role_person_kind_mismatch/);
  assert.match(people,/role=String\(input\.role\|\|"teacher"\)/);
  assert.match(people,/requestedRole\)\)/);
});

test("Enrollment and Student Records accept School Admin or Registrar with live membership recheck",()=>{
  assert.match(enrollment,/roles:\["school_admin","registrar"\]/);
  assert.match(enrollment,/roles\.some\(role=>\["school_admin","registrar"\]\.includes\(role\)\)/);
  assert.match(records,/roles:\["school_admin","registrar"\]/);
  assert.match(records,/roles\.some\(role=>\["school_admin","registrar"\]\.includes\(role\)\)/);
});

test("People & Access remains School Admin-only",()=>{
  assert.match(peopleUi,/if\(!scope\.current\?\.roles\.includes\("school_admin"\)\)/);
  assert.doesNotMatch(peopleUi,/roles\.some\(role=>\["school_admin","registrar"\]/);
});

test("Registrar session home is Enrollment and cached routing stays within SIS",()=>{
  assert.equal(roleHome("registrar"),"school-enrollment.html");
  assert.equal(workspaceHome({
    platformAdmin:false,role:null,schoolAdmin:false,schoolRegistrar:true,
    schoolTeacher:false,schoolStudent:false,students:[]
  }),"school-enrollment.html");
});

test("auth guard admits Registrar but blocks wider School Admin pages",()=>{
  assert.match(guard,/hasVerifiedV4Role=Boolean\(access\.platformAdmin\|\|access\.schoolAdmin\|\|access\.schoolRegistrar/);
  assert.match(guard,/else if\(access\.schoolRegistrar\)actualRole="registrar"/);
  assert.match(guard,/\(school-enrollment\|school-student-records\)/);
  assert.match(guard,/access\.schoolAdmin\|\|access\.schoolRegistrar\|\|admittedRole==="admin"/);
  assert.match(guard,/actualRole==="registrar"[\s\S]*school-enrollment\|school-student-records\|settings\|issues\|join-school\|wiki/);
  const registrarBlock=guard.slice(guard.indexOf('if(actualRole==="registrar"'),
    guard.indexOf('if(actualRole==="platformowner"'));
  assert.doesNotMatch(registrarBlock,/people-access|school-grading-schemes|school-class-records|school-academic-configuration/);
});

test("Registrar global navigation contains only the Registrar SIS workspace when not also a teacher/admin",()=>{
  const previousLocation=globalThis.location,previousStorage=globalThis.sessionStorage;
  globalThis.location={pathname:"/school-enrollment.html",search:""};
  globalThis.sessionStorage={getItem:()=>""};
  try{
    const ia=buildNavigationIA({
      isStudent:false,isSuperAdmin:false,isSchoolAdmin:false,isRegistrar:true,isPlatformOwner:false,
      hasSchoolTeacher:false,hasSchoolStudent:false,v4OnlyTeacher:false,v4OnlyStudent:false,platformTestMode:false
    });
    assert.equal(ia.registrarView,true);
    assert.equal(ia.roleLabel,"Registrar");
    assert.equal(ia.homeRoute,"school-enrollment.html");
    assert.deepEqual(ia.workspaces.map(item=>item.id),["registrar"]);
    const routes=ia.workspaces[0].groups.flatMap(group=>group.items.map(item=>item[2]).filter(Boolean));
    assert.ok(routes.includes("school-enrollment.html"));
    assert.ok(routes.includes("school-student-records.html"));
    assert.ok(!routes.includes("people-access.html"));
    assert.ok(!routes.includes("school-grading-schemes.html"));
  }finally{
    globalThis.location=previousLocation;globalThis.sessionStorage=previousStorage;
  }
});

test("shared workflow shell collapses Registrar navigation to Enrollment and Student Records",()=>{
  assert.match(workflow,/registrarOnly=roles\.includes\("registrar"\)&&!roles\.includes\("school_admin"\)/);
  assert.match(workflow,/items\.filter\(item=>\["enrollment","student-records"\]\.includes\(item\.key\)\|\|\(item\.key==="finance"&&roles\.includes\("finance"\)\)\)/);
  assert.match(workflow,/Registrar workflow/);
});

test("school-admin-only and dual-role admins can enter the three administrative pages without granting registrar or teacher access",()=>{
  const guardBlock=guard.slice(guard.indexOf('if(actualRole==="schooladmin"'),guard.indexOf('if(actualRole==="registrar"'));
  const denyBlock=guard.slice(guard.indexOf('if(/\\/(school-admin|'),guard.indexOf('if(/\\/(teacher-assessment-library)'));
  for(const route of ["school-classes","school-profile","school-attendance"]){
    assert.ok(guardBlock.includes(route));
    assert.ok(denyBlock.includes(route));
    assert.ok(guard.includes('...(access.schoolAdmin?["school-classes.html","school-profile.html","school-attendance.html","school-student-records.html"]:[])'));
  }
  const previous=globalThis.location;
  globalThis.location={href:"https://adminerva.example/school-admin.html"};
  try{
    for(const route of ["school-classes.html","school-profile.html","school-attendance.html"]){
      assert.equal(sessionDestination(route,{schoolAdmin:true}),route);
      assert.equal(sessionDestination(route,{schoolRegistrar:true}),"school-enrollment.html");
      assert.equal(sessionDestination(route,{schoolTeacher:true}),"teacher-home.html");
    }
  }finally{globalThis.location=previous;}
});
test("school-admin routes share the five canonical groups and directories use explicit filters",()=>{
  const previousLocation=globalThis.location,previousStorage=globalThis.sessionStorage;
  globalThis.sessionStorage={getItem:()=>""};
  const ctx={isSchoolAdmin:true,hasSchoolTeacher:false};
  try{
    for(const [pathname,search,label] of [["/school-admin.html","","Operations Dashboard"],["/school-enrollment.html","","Admissions & Enrollment"],["/people-access.html","?kind=student","Student Directory"],["/people-access.html","?kind=staff","Teachers & Staff"],["/school-classes.html","?view=sections","Sections & Advisers"],["/school-classes.html","","Classes & Subject Teachers"]]){
      globalThis.location={pathname,search};
      const ia=buildNavigationIA(ctx);
      assert.equal(ia.activeWorkspaceId,"school-admin");
      assert.equal(ia.currentPage,label);
      assert.equal(ia.roleLabel,"School administrator");
      assert.deepEqual(ia.groups.map(g=>g.name),["Students","Teachers & Access","Classes & Curriculum","Academic Oversight","School Settings"]);
      assert.ok(!ia.workspaces.some(w=>w.id==="registrar"));
    }
    assert.match(peopleUi,/get\("pa-person-search"\)\.elements\.kind\.value=requestedKind/);
    assert.match(peopleUi,/requestedPersonSchoolId===null/);
  }finally{globalThis.location=previousLocation;globalThis.sessionStorage=previousStorage;}
});


test("canonical identity correction enforces school membership, duplicate numbers and stale revisions",async()=>{
  const {createPeopleDirectoryService}=require("../functions/people-directory.js");
  function fixture({role="school_admin",memberSchool="school-a",platform=false,duplicate=false,linkedAdmission=false}={}){
    const schoolId="school-a",root="schools/"+schoolId+"/",writes=[];
    const rows=new Map([
      ["platform_schools/"+schoolId,{state:"pilot",compatibilityMode:"v4_only"}],
      [root+"memberships/admin",{schoolId:memberSchool,status:"active",roles:[role]}],
      [root+"people/student-a",{schoolId,kind:"student",status:"active",displayName:"Original",studentNumber:"001",birthDate:"2012-01-01",activationEmailHash:"hash",revision:3}]
    ]);
    if(platform)rows.set("platform_admins/admin",{status:"active",role:"platform_admin"});
    if(duplicate)rows.set(root+"people/student-b",{schoolId,kind:"student",status:"active",studentNumber:"002"});
    if(linkedAdmission)rows.set(root+"enrollment_applications/app-a",{schoolId,personId:"student-a",status:"accepted"});
    const ref=path=>({path,id:path.split("/").at(-1),get:async()=>snap(path)});
    const snap=path=>({id:path.split("/").at(-1),exists:rows.has(path),data:()=>rows.get(path),ref:ref(path)});
    let counter=0;
    const query=(path,filters=[],cap=Infinity)=>({
      doc:id=>ref(path+"/"+(id||"audit-"+(++counter))),
      where:(field,op,value)=>{assert.equal(op,"==");return query(path,[...filters,[field,value]],cap);},
      limit:n=>query(path,filters,n),
      get:async()=>{const docs=[...rows.keys()].filter(key=>key.startsWith(path+"/")&&key.split("/").length===path.split("/").length+1&&filters.every(([field,value])=>rows.get(key)[field]===value)).slice(0,cap).map(snap);return {docs,size:docs.length};}
    });
    const db={doc:ref,collection:query,runTransaction:async callback=>callback({get:target=>target.get(),update:(target,value)=>writes.push({path:target.path,value}),create:(target,value)=>writes.push({path:target.path,value})})};
    const invoke=details=>createPeopleDirectoryService({db})({auth:{uid:"admin",token:{email_verified:true,email:"admin@example.test"}},data:{schoolId,action:"update_person",personId:"student-a",expectedRevision:3,displayName:"Corrected",studentNumber:"002",birthDate:"2012-01-02",reason:"Reviewed original identity document",...details}});
    return {invoke,writes};
  }
  for(const options of [{role:"registrar"},{memberSchool:"school-b"},{role:"teacher",platform:true},{duplicate:true},{linkedAdmission:true}]){
    const f=fixture(options);await assert.rejects(f.invoke({}),error=>["permission-denied","already-exists","failed-precondition"].includes(error.code));assert.equal(f.writes.length,0);
  }
  const stale=fixture();await assert.rejects(stale.invoke({expectedRevision:2}),error=>error.code==="failed-precondition");assert.equal(stale.writes.length,0);
  const valid=fixture();await valid.invoke({});
  assert.equal(valid.writes.find(row=>row.path.endsWith("/people/student-a")).value.birthDate,"2012-01-02");
  const audit=valid.writes.find(row=>row.value.action==="student_identity_corrected");
  assert.equal(audit.value.before.studentNumber,"001");assert.equal(audit.value.after.studentNumber,"002");
  assert.ok(!valid.writes.some(row=>/student_registrations|class_record_period_grades|enrollments\//.test(row.path)));
});


test("Finance-only navigation does not expose teaching or Registrar workspaces",()=>{
 const prev=globalThis.location,storage=globalThis.sessionStorage;globalThis.location={pathname:"/school-finance.html",search:"",href:"https://adminerva.example/school-finance.html"};globalThis.sessionStorage={getItem:()=>""};
 try{const ia=buildNavigationIA({isFinance:true});assert.equal(roleHome("finance"),"school-finance.html");assert.equal(workspaceHome({schoolFinance:true}),"school-finance.html");assert.deepEqual(ia.workspaces.map(w=>w.id),["finance"]);const access={schoolFinance:true,v4Schools:[{schoolId:"school-a",roles:["finance"]}]};assert.equal(sessionDestination("school-enrollment.html",access),"school-finance.html");assert.equal(sessionDestination("school-finance.html",access),"school-finance.html");assert.equal(sessionDestination("teacher-home.html",access),"school-finance.html");}finally{globalThis.location=prev;globalThis.sessionStorage=storage;}
});


test("student financial statement navigation is restricted to verified school students",()=>{
 const prev=globalThis.location,storage=globalThis.sessionStorage;globalThis.location={pathname:"/school-student-finance.html",search:"",href:"https://adminerva.example/school-student-finance.html"};globalThis.sessionStorage={getItem:()=>""};
 try{const target="school-student-finance.html",access={schoolStudent:true,v4Schools:[{schoolId:"school-a",roles:["student"]}]};assert.equal(sessionDestination(target,access),target);assert.notEqual(sessionDestination(target,{schoolFinance:true}),target);assert.notEqual(sessionDestination(target,{platformAdmin:true,schoolStudent:true}),target);const ia=buildNavigationIA({isStudent:true,hasSchoolStudent:true});assert.ok(ia.workspaces.flatMap(w=>w.groups).flatMap(g=>g.items).some(i=>i[2]===target));}finally{globalThis.location=prev;globalThis.sessionStorage=storage;}
});
