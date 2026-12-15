import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
const {activateScheduledNotice}=require("../functions/scheduled-announcements.js");
const {createSchoolAnnouncementsService,createPlatformAnnouncementsService,content,canRead}=require("../functions/school-announcements.js");
const school="test-school",root="schools/"+school+"/",id="a1234567-1234-4123-8123-123456789abc",path=root+"school_announcements/"+id;
const req=(uid,action,extra={})=>({auth:{uid,token:{email_verified:true,email:uid+"@example.test"}},data:{schoolId:school,action,...extra}});
const fields={announcementId:id,title:"School bulletin",body:"No classes tomorrow.",audience:"student"};
function fixture({infoMediaEnabled=()=>false}={}){
 const rows=new Map([["platform_schools/"+school,{state:"active"}],...["admin","student","teacher"].map(uid=>[root+"memberships/"+uid,{schoolId:school,status:"active",roles:[uid==="admin"?"school_admin":uid]}])]);
 const doc=p=>({path:p,id:p.split("/").at(-1),get:async()=>snap(p),collection:n=>collection(p+"/"+n)});
 const snap=p=>({...doc(p),exists:rows.has(p),data:()=>rows.get(p)});
 const valueOf=value=>typeof value?.toMillis==="function"?value.toMillis():value;
 const query=(p,filters=[],order=null,count=Infinity,cursor=null)=>({
   path:p,query:true,doc:id=>doc(p+"/"+id),
   where:(key,op,value)=>query(p,[...filters,[key,op,value]],order,count,cursor),
   orderBy:(key,direction)=>query(p,filters,[...(order||[]),[key,direction]],count,cursor),
   limit:n=>query(p,filters,order,n,cursor),
   startAfter:after=>query(p,filters,order,count,after),
   read:()=>{
     let docs=[...rows.keys()].filter(key=>key.startsWith(p+"/")&&key.slice(p.length+1).indexOf("/")===-1).map(snap);
     docs=docs.filter(d=>filters.every(([key,op,v])=>{
       const a=d.data()[key];if(op==="==")return a===v;
       if(op===">")return a>v;
       if(op==="array-contains-any")return Array.isArray(a)&&a.some(item=>v.includes(item));
       throw Error("Unsupported filter "+op);
     }));
     if(order)docs.sort((a,b)=>{
       for(const [key,direction] of order){const av=valueOf(a.data()[key]),bv=valueOf(b.data()[key]);const result=(av>bv?1:av<bv?-1:0)*(direction==="desc"?-1:1);if(result)return result;}
       return a.id.localeCompare(b.id);
     });
     if(cursor){const i=docs.findIndex(d=>d.id===cursor.id);if(i>=0)docs=docs.slice(i+1);}
     docs=docs.slice(0,count);return {docs,size:docs.length};
   }
 });
 const collection=p=>query(p);
 const db={doc,collection,runTransaction:async cb=>{
   const writes=[];const result=await cb({get:async ref=>ref.query?ref.read():snap(ref.path),create:(ref,value)=>{assert(!rows.has(ref.path));writes.push([ref.path,value]);},set:(ref,value)=>writes.push([ref.path,value])});
   for(const [p,v] of writes)rows.set(p,v);return result;
 }};
 return {rows,db,api:createSchoolAnnouncementsService({db,stamp:()=>({toMillis:()=>123}),infoMediaEnabled}),platform:createPlatformAnnouncementsService({db,stamp:()=>({toMillis:()=>123})})};
}
test("draft, publication, immutable published content, archive and revision history",async()=>{
 const {api,rows}=fixture();
 await api(req("admin","create",{...fields,publish:false}));
 await assert.rejects(api(req("student","get",{announcementId:id})),/not found/);
 await assert.rejects(api(req("teacher","publish",{...fields,expectedRevision:1})),/Only a School Administrator/);
 await api(req("admin","publish",{...fields,expectedRevision:1}));
 const visible=await api(req("student","get",{announcementId:id}));
 assert.equal(visible.item.body,fields.body);assert.equal("createdBy" in visible.item,false);
 await assert.rejects(api(req("teacher","get",{announcementId:id})),/not found/);
 await assert.rejects(api(req("admin","update",{...fields,expectedRevision:2})),/immutable/);
 await assert.rejects(api(req("admin","archive",{announcementId:id,expectedRevision:1})),/changed/);
 await api(req("admin","archive",{announcementId:id,expectedRevision:2}));
 await assert.rejects(api(req("student","get",{announcementId:id})),/not found/);
 assert.equal(rows.get(path).status,"archived");assert.equal(rows.get(path+"/revisions/2").status,"published");
});
test("creation retry, malformed audience, cross-school and revoked membership denial",async()=>{
 const {api,rows}=fixture();
 await api(req("admin","create",{...fields,publish:true}));
 assert.equal((await api(req("admin","create",{...fields,publish:true}))).replayed,true);
 await assert.rejects(api(req("admin","create",{...fields,body:"Different",publish:true})),/already in use/);
 await assert.rejects(api(req("admin","create",{...fields,audience:"guardian",publish:true})),/supported audience/);
 await assert.rejects(api(req("student","get",{schoolId:"other-school",announcementId:id})),/not active/);
 rows.get(root+"memberships/student").status="revoked";
 await assert.rejects(api(req("student","get",{announcementId:id})),/not active/);
 rows.set("platform_admins/platform",{status:"active",role:"platform_admin"});
 await assert.rejects(api(req("platform","get",{announcementId:id})),/actual school membership/);
});
test("audience and content validation",()=>{
 assert.equal(canRead({status:"published",audience:"all"},["teacher"]),true);
 assert.equal(canRead({status:"published",audience:"student"},["teacher"]),false);
 assert.equal(canRead({status:"draft",audience:"all"},["teacher"]),false);
 assert.throws(()=>content({...fields,body:" "}),/Message/);
 assert.throws(()=>content({...fields,title:"x".repeat(161)}),/Title/);
});

test("deadline visibility is enforced by server; persistent notices and ticker end are independent",async()=>{
 const now=123456;
 assert.equal(canRead({status:"published",audience:"all",expiresAt:now},["student"],now),false);
 assert.equal(canRead({status:"published",audience:"all",expiresAt:null,tickerUntil:now},["student"],now),true);
 assert.throws(()=>content({...fields,expiresAt:now,tickerUntil:now+1}),/cannot be after/);
 const {api,rows}=fixture();
 await assert.rejects(api(req("admin","create",{...fields,publish:true,expiresAt:1})),/future/);
 await api(req("admin","create",{...fields,publish:true,expiresAt:Date.now()+3600000}));
 rows.get(path).expiresAt=1;
 await assert.rejects(api(req("student","get",{announcementId:id})),/not found/);
 assert.equal(rows.get(path+"/revisions/1").status,"published");
});

test("platform publication requires explicit System Administrator authority and is separate from school and public scopes",async()=>{
 const {rows,api,platform}=fixture();
 const p=(uid,action,extra={})=>({auth:{uid,token:{email_verified:true,email:uid+"@example.test"}},data:{action,...extra}});
 const record="platform_announcements/broadcasts/school_announcements/"+id;
 const broadcast={...fields,audience:"all",publish:true};
 await assert.rejects(platform(p("admin","create",broadcast)),/System Administrator/);
 rows.set("platform_admins/system",{status:"active",role:"platform_admin"});
 await assert.rejects(platform(p("system","create",{...broadcast,schoolId:school})),/do not use a school/);
 await assert.rejects(platform(p("system","create",{...broadcast,audience:"student"})),/all verified/);
 await platform(p("system","create",broadcast));
 assert.equal(rows.get(record).scope,"platform");
 assert.equal((await platform(p("student","get",{announcementId:id}))).item.title,fields.title);
 await assert.rejects(platform({data:{action:"get",announcementId:id}}),/verified account/);
 await assert.rejects(api(req("student","get",{announcementId:id})),/not found/);
 rows.get("platform_admins/system").status="retired";
 await assert.rejects(platform(p("system","archive",{announcementId:id,expectedRevision:1})),/System Administrator/);
});

test("multiple verified audiences receive a single canonical announcement, not separate copies",async()=>{
 const {api,rows}=fixture();
 const payload={...fields,audiences:["teacher","student","teacher"],publish:true};
 await api(req("admin","create",payload));
 assert.deepEqual(rows.get(path).audiences,["student","teacher"]);
 assert.deepEqual(rows.get(path+"/revisions/1").audiences,["student","teacher"]);
 for(const uid of ["student","teacher"])assert.equal((await api(req(uid,"get",{announcementId:id}))).item.announcementId,id);
 await assert.rejects(api(req("admin","get",{announcementId:id})),/not found/);
 assert.equal((await api(req("admin","create",{...payload,audiences:["student","teacher"]}))).replayed,true);
 assert.throws(()=>content({...fields,audiences:["teacher","unknown"]}),/supported audience/);
 assert.throws(()=>content({...fields,audiences:[]}),/supported audience/);
 assert.deepEqual(content({...fields,audiences:["all","teacher"]}).audiences,["all"]);
});

test("personnel audiences derive from linked active staff appointments, never a Registrar title or role",async()=>{
 const {api,rows}=fixture();
 const p="staff-person",membership=root+"memberships/teacher",person=root+"people/"+p,appointment=root+"staff_appointments/"+p;
 rows.get(membership).personId=p;
 rows.set(person,{schoolId:school,kind:"staff",status:"active",authUid:"teacher"});
 const target={...fields,audiences:["non_teaching","middle_management"],publish:true};
 await api(req("admin","create",target));
 await assert.rejects(api(req("teacher","get",{announcementId:id})),/not found/);
 rows.set(appointment,{schoolId:school,personId:p,status:"active",classification:"non_teaching",managementLevel:"middle",revision:1});
 assert.equal((await api(req("teacher","get",{announcementId:id}))).item.title,fields.title);
 rows.get(appointment).status="ended";
 await assert.rejects(api(req("teacher","get",{announcementId:id})),/not found/);
 rows.get(appointment).status="active";rows.get(person).authUid="different-user";
 await assert.rejects(api(req("teacher","get",{announcementId:id})),/not found/);
 rows.get(person).authUid="teacher";rows.get(appointment).schoolId="other-school";
 await assert.rejects(api(req("teacher","get",{announcementId:id})),/not found/);
});

test("reader list and ticker deduplicate overlapping audiences and exclude expired or inaccessible notices",async()=>{
 const {api,rows}=fixture(),next="b1234567-1234-4123-8123-123456789abc",third="c1234567-1234-4123-8123-123456789abc";
 rows.get(root+"memberships/teacher").roles=["teacher","registrar"];
 const future=Date.now()+3600000;
 await api(req("admin","create",{...fields,audiences:["teacher","registrar"],publish:true,tickerUntil:future}));
 await api(req("admin","create",{...fields,announcementId:next,audiences:["student"],publish:true,tickerUntil:future}));
 await api(req("admin","create",{...fields,announcementId:third,audiences:["teacher"],publish:true,expiresAt:future,tickerUntil:future}));
 rows.get(root+"school_announcements/"+third).expiresAt=1;
 const list=await api(req("teacher","list")),ticker=await api(req("teacher","ticker"));
 assert.deepEqual(list.items.map(item=>item.announcementId),[id]);
 assert.deepEqual(ticker.items.map(item=>item.announcementId),[id]);
 assert.equal("body" in ticker.items[0],false);
 assert.equal("actorUid" in list.items[0],false);
 assert.equal((await api(req("admin","manage"))).items.length,3);
});

test("pins sort above ordinary notices; urgent ticker items take priority and changes preserve revisions",async()=>{
 const {api,rows}=fixture(),next="b1234567-1234-4123-8123-123456789abc",future=Date.now()+3600000;
 await api(req("admin","create",{...fields,publish:true,tickerUntil:future,priority:"normal",pinned:true}));
 await api(req("admin","create",{...fields,announcementId:next,publish:true,tickerUntil:future,priority:"urgent"}));
 assert.deepEqual((await api(req("student","list"))).items.map(x=>x.announcementId),[id,next]);
 assert.deepEqual((await api(req("student","ticker"))).items.map(x=>x.announcementId),[next,id]);
 await assert.rejects(api(req("student","set_pin",{announcementId:next,expectedRevision:1,pinned:true})),/Only a School Administrator/);
 await api(req("admin","set_pin",{announcementId:id,expectedRevision:1,pinned:false}));
 assert.equal(rows.get(path+"/revisions/1").pinned,true);
 assert.equal(rows.get(path+"/revisions/2").pinned,false);
 assert.equal(rows.get(path).body,fields.body);
 await assert.rejects(api(req("admin","set_pin",{announcementId:id,expectedRevision:1,pinned:true})),/changed/);
 assert.throws(()=>content({...fields,priority:"emergency"}),/valid priority/);
});

test("notification projection is opt-in, scoped, title-only and removed on expiry or archive",async()=>{
 const {api,rows}=fixture(),other="b1234567-1234-4123-8123-123456789abc";
 await api(req("admin","create",{...fields,publish:true,notify:true}));
 await api(req("admin","create",{...fields,announcementId:other,publish:true,notify:false}));
 const result=await api(req("student","notifications"));
 assert.deepEqual(result.items.map(x=>x.announcementId),[id]);
 assert.equal("body" in result.items[0],false);
 assert.equal((await api(req("teacher","notifications"))).items.length,0);
 await api(req("admin","archive",{announcementId:id,expectedRevision:1}));
 assert.equal((await api(req("student","notifications"))).items.length,0);
 assert.equal(rows.get(path+"/revisions/1").notify,true);
});

test("expired, revoked and platform opt-in notification projections fail closed",async()=>{
 const {api,platform,rows}=fixture();
 await api(req("admin","create",{...fields,publish:true,notify:true,expiresAt:Date.now()+3600000}));
 rows.get(path).expiresAt=1;
 assert.equal((await api(req("student","notifications"))).items.length,0);
 rows.get(root+"memberships/student").status="revoked";
 await assert.rejects(api(req("student","notifications")),/not active/);
 rows.set("platform_admins/system",{status:"active",role:"platform_admin"});
 const p=(uid,action,extra={})=>({auth:{uid,token:{email_verified:true,email:uid+"@example.test"}},data:{action,...extra}});
 await platform(p("system","create",{...fields,audience:"all",publish:true,notify:true}));
 const result=await platform(p("teacher","notifications"));
 assert.equal(result.scope,"platform");assert.equal(result.schoolId,null);
 assert.deepEqual(result.items.map(x=>x.announcementId),[id]);
 assert.equal("body" in result.items[0],false);
 await assert.rejects(platform({data:{action:"notifications"}}),/verified account/);
});

test("scheduled notice is invisible until authorized activation; retry does not republish",async()=>{
 const {api,rows,db}=fixture(),at=Date.now()+60000;
 await api(req("admin","create",{...fields,publish:true,scheduledAt:at,notify:true,tickerUntil:at+60000}));
 assert.equal(rows.get(path).status,"scheduled");
 await assert.rejects(api(req("student","get",{announcementId:id})),/not found/);
 assert.equal((await api(req("student","notifications"))).items.length,0);
 assert.equal(await activateScheduledNotice({db,ref:db.doc(path),now:at-1}),"skipped");
 assert.equal(await activateScheduledNotice({db,ref:db.doc(path),now:at,stamp:()=>({toMillis:()=>at})}),"published");
 assert.equal((await api(req("student","get",{announcementId:id}))).item.title,fields.title);
 assert.equal(await activateScheduledNotice({db,ref:db.doc(path),now:at+1}),"skipped");
 assert.equal(rows.get(path+"/revisions/2").action,"scheduled_publication");
});
test("revoked publisher blocks scheduled notice and administrator can return it to draft",async()=>{
 const {api,rows,db}=fixture(),at=Date.now()+60000;
 await api(req("admin","create",{...fields,publish:true,scheduledAt:at}));
 rows.get(root+"memberships/admin").status="revoked";
 assert.equal(await activateScheduledNotice({db,ref:db.doc(path),now:at,stamp:()=>123}),"blocked");
 await assert.rejects(api(req("student","get",{announcementId:id})),/not found/);
 rows.get(root+"memberships/admin").status="active";
 await api(req("admin","return_to_draft",{announcementId:id,expectedRevision:2}));
 assert.equal(rows.get(path).status,"draft");
 assert.equal(rows.get(path).scheduledAt,null);
 assert.throws(()=>content({...fields,scheduledAt:at,expiresAt:at}),/follow scheduled/);
});

test("management lifecycle filter is server-side and remains restricted to publishers",async()=>{
 const {api}=fixture(),other="b1234567-1234-4123-8123-123456789abc";
 await api(req("admin","create",{...fields,publish:false}));
 await api(req("admin","create",{...fields,announcementId:other,publish:true,scheduledAt:Date.now()+60000}));
 assert.deepEqual((await api(req("admin","manage",{statusFilter:"scheduled"}))).items.map(x=>x.announcementId),[other]);
 await assert.rejects(api(req("student","manage",{statusFilter:"scheduled"})),/Only a School Administrator/);
 await assert.rejects(api(req("admin","manage",{statusFilter:"secret"})),/supported lifecycle/);
});


test("public-display notices are explicit, school-admin-only, bounded and never internal announcements",async()=>{
 const {api,rows,platform}=fixture(),expiresAt=Date.now()+3600000;
 const payload={...fields,audiences:["public_display"],expiresAt,publish:true};
 await assert.rejects(api(req("teacher","create",payload)),/Only a School Administrator/);
 for(const bad of [{audiences:["all","public_display"]},{expiresAt:null},{notify:true},{pinned:true},{tickerUntil:expiresAt},{body:"x".repeat(301)},{title:"x".repeat(101)}])await assert.rejects(api(req("admin","create",{...payload,...bad})));
 await assert.rejects(platform({auth:{uid:"system",token:{email_verified:true}},data:{action:"create",...payload}}));
 await api(req("admin","create",payload));
 assert.deepEqual(rows.get(path).audiences,["public_display"]);
 assert.deepEqual(rows.get(path+"/revisions/1").audiences,["public_display"]);
 for(const uid of ["admin","student","teacher"]){
   await assert.rejects(api(req(uid,"get",{announcementId:id})),/not found/);
   assert.equal((await api(req(uid,"list"))).items.length,0);
   assert.equal((await api(req(uid,"notifications"))).items.length,0);
   assert.equal((await api(req(uid,"ticker"))).items.length,0);
 }
 assert.equal(canRead(rows.get(path),["public_display"]),false);
 await assert.rejects(api(req("admin","set_pin",{announcementId:id,expectedRevision:1,pinned:true})),/cannot be pinned/);
 await api(req("admin","archive",{announcementId:id,expectedRevision:1}));
 assert.equal(rows.get(path).status,"archived");
});

test("scheduled public display notices retain audience, expiry and publisher revalidation",async()=>{
 const {api,rows,db}=fixture(),at=Date.now()+60000;
 await api(req("admin","create",{...fields,audiences:["public_display"],publish:true,scheduledAt:at,expiresAt:at+60000}));
 assert.equal(rows.get(path).status,"scheduled");
 assert.equal(await activateScheduledNotice({db,ref:db.doc(path),now:at,stamp:()=>({toMillis:()=>at})}),"published");
 assert.deepEqual(rows.get(path+"/revisions/2").audiences,["public_display"]);
 assert.equal((await api(req("student","list"))).items.length,0);
});


test("public event dates use the canonical notice lifecycle and immutable revisions",async()=>{
 const {api,rows,db}=fixture(),now=Date.now(),startsAt=now+120000,endsAt=now+3600000;
 const payload={...fields,audiences:["public_display"],publish:true,scheduledAt:now+60000,expiresAt:endsAt,publicEvent:{startsAt,endsAt}};
 for(const bad of [{audiences:["all"]},{publicEvent:{startsAt:endsAt,endsAt}},{publicEvent:{startsAt,endsAt,studentName:"private"}},{expiresAt:endsAt+1},{publicEvent:{startsAt,endsAt:startsAt+32*86400000}}])assert.throws(()=>content({...payload,...bad}));
 await assert.rejects(api(req("teacher","create",payload)),/Only a School Administrator/);
 await api(req("admin","create",payload));
 assert.deepEqual(rows.get(path).publicEvent,{startsAt,endsAt});
 assert.deepEqual(rows.get(path+"/revisions/1").publicEvent,{startsAt,endsAt});
 assert.equal((await api(req("admin","create",payload))).replayed,true);
 assert.equal(await activateScheduledNotice({db,ref:db.doc(path),now:now+60000,stamp:()=>({toMillis:()=>now+60000})}),"published");
 assert.deepEqual(rows.get(path+"/revisions/2").publicEvent,{startsAt,endsAt});
 assert.equal((await api(req("student","list"))).items.length,0);
 const managed=await api(req("admin","manage"));assert.deepEqual(managed.items[0].publicEvent,{startsAt,endsAt});
 await api(req("admin","archive",{announcementId:id,expectedRevision:2}));
 assert.deepEqual(rows.get(path+"/revisions/3").publicEvent,{startsAt,endsAt});
});


test("department-targeted public notices retain canonical audience and revision restrictions",async()=>{
 const {api,rows,db}=fixture(),at=Date.now()+60000;
 const payload={...fields,audiences:["public_display"],publish:true,scheduledAt:at,expiresAt:at+60000,publicDisplayTargets:["registrar","finance"]};
 for(const bad of [{audiences:["all"]},{publicDisplayTargets:[]},{publicDisplayTargets:["clinic"]},{publicDisplayTargets:["all","finance"]},{publicDisplayTargets:["finance","finance"]}])assert.throws(()=>content({...payload,...bad}));
 await assert.rejects(api(req("teacher","create",payload)),/Only a School Administrator/);
 await api(req("admin","create",payload));
 assert.deepEqual(rows.get(path).publicDisplayTargets,["finance","registrar"]);
 assert.deepEqual(rows.get(path+"/revisions/1").publicDisplayTargets,["finance","registrar"]);
 assert.equal((await api(req("admin","create",payload))).replayed,true);
 assert.equal(await activateScheduledNotice({db,ref:db.doc(path),now:at,stamp:()=>({toMillis:()=>at})}),"published");
 assert.deepEqual(rows.get(path+"/revisions/2").publicDisplayTargets,["finance","registrar"]);
 assert.equal((await api(req("student","list"))).items.length,0);
});

test("department notice proposals remain private until exact administrator approval and recheck assignment",async()=>{
 const {api,rows,platform}=fixture(),personId="staff-person",member=root+"memberships/teacher",appointment=root+"staff_appointments/"+personId;
 rows.get(member).personId=personId;
 rows.set(root+"people/"+personId,{schoolId:school,kind:"staff",status:"active",authUid:"teacher"});
 rows.set(appointment,{schoolId:school,personId,status:"active",classification:"non_teaching",managementLevel:"none",revision:1,displayDepartments:["finance"]});
 const proposal={announcementId:id,title:"Cashier hours",body:"Use the public queue.",expiresAt:Date.now()+3600000,publicDisplayTargets:["finance"]};
 const submit=(extra={})=>api(req("teacher","proposal_submit",{...proposal,...extra}));
 await assert.rejects(api(req("student","proposal_submit",proposal)),/active departmental/);
 for(const targets of [["all"],["lobby"],["library"],["finance","library"],[],null])await assert.rejects(submit({publicDisplayTargets:targets}));
 for(const injected of [{publish:true},{audiences:["all"]},{notify:true},{scheduledAt:Date.now()+1000},{publicEvent:{}},{pinned:true}])await assert.rejects(submit(injected),/Unsupported proposal property/);
 await assert.rejects(submit({expiresAt:1}),/future/);
 assert.equal((await submit()).status,"pending_review");
 assert.equal((await submit()).replayed,true);
 assert.equal(rows.get(path).status,"pending_review");
 assert.equal(rows.get(path).publishedAt,undefined);
 assert.deepEqual(rows.get(path).audiences,["public_display"]);
 assert.equal((await api(req("teacher","proposal_list"))).items[0].status,"pending_review");
 assert.equal((await api(req("admin","manage",{statusFilter:"pending_review"}))).items[0].departmentProposal,true);
 assert.equal((await api(req("teacher","list"))).items.length,0);
 assert.equal((await api(req("teacher","notifications"))).items.length,0);
 assert.equal((await api(req("teacher","ticker"))).items.length,0);
 await assert.rejects(api(req("teacher","get",{announcementId:id})),/not found/);
 await assert.rejects(api(req("teacher","publish",{...proposal,expectedRevision:1})),/Only a School Administrator/);
 await assert.rejects(api(req("teacher","proposal_approve",{announcementId:id,expectedRevision:1})),/Only a School Administrator/);
 await assert.rejects(api(req("admin","archive",{announcementId:id,expectedRevision:1})),/explicit proposal/);
 await assert.rejects(api(req("admin","proposal_approve",{announcementId:id,expectedRevision:2})),/changed/);
 await assert.rejects(api(req("admin","proposal_approve",{announcementId:id,expectedRevision:1,body:"Changed"})),/Unsupported proposal property/);
 await assert.rejects(api(req("teacher","proposal_list",{schoolId:"other-school"})),/not active/);
 await assert.rejects(platform({auth:{uid:"teacher",token:{email_verified:true}},data:{action:"proposal_list"}}),/school membership/);
 rows.get(appointment).displayDepartments=["library"];
 await assert.rejects(api(req("admin","proposal_approve",{announcementId:id,expectedRevision:1})),/assignment changed/);
 assert.equal((await api(req("teacher","proposal_list"))).items.length,0);
 rows.get(appointment).displayDepartments=["finance"];
 rows.get(appointment).status="ended";
 await assert.rejects(api(req("teacher","proposal_list")),/active departmental/);
 await assert.rejects(api(req("admin","proposal_approve",{announcementId:id,expectedRevision:1})),/assignment changed/);
 rows.get(appointment).status="active";
 rows.get(member).roles=["school_admin"];
 await assert.rejects(api(req("teacher","proposal_approve",{announcementId:id,expectedRevision:1})),/different School Administrator/);
 rows.get(member).roles=["teacher"];
 const approved=await api(req("admin","proposal_approve",{announcementId:id,expectedRevision:1}));
 assert.equal(approved.status,"published");assert.equal(rows.get(path).publishedBy,"admin");assert.equal(rows.get(path).proposalAuthorUid,"teacher");
 assert.deepEqual(rows.get(path).publicDisplayTargets,["finance"]);assert.equal(rows.get(path).body,proposal.body);
 assert.equal(rows.get(path+"/revisions/1").status,"pending_review");
 assert.equal(rows.get(path+"/revisions/2").action,"proposal_approve");
 assert.equal((await api(req("teacher","proposal_list"))).items[0].reviewOutcome,"approved");
 assert.equal((await api(req("student","list"))).items.length,0);
 await assert.rejects(api(req("teacher","proposal_withdraw",{announcementId:id,expectedRevision:2})),/not pending review/);
});

test("proposal rejection and author withdrawal are immutable, scoped and audit recorded",async()=>{
 const {api,rows}=fixture(),other="b1234567-1234-4123-8123-123456789abc";
 for(const uid of ["teacher","other"]){
  const personId="staff-"+uid;
  rows.set(root+"memberships/"+uid,{schoolId:school,status:"active",roles:["teacher"],personId});
  rows.set(root+"people/"+personId,{schoolId:school,kind:"staff",status:"active",authUid:uid});
  rows.set(root+"staff_appointments/"+personId,{schoolId:school,personId,status:"active",classification:"faculty",managementLevel:"none",revision:1,displayDepartments:["faculty"]});
 }
 const fields={title:"Faculty room",body:"Public service notice",expiresAt:Date.now()+3600000,publicDisplayTargets:["faculty"]};
 await api(req("teacher","proposal_submit",{...fields,announcementId:id}));
 await api(req("other","proposal_submit",{...fields,announcementId:other}));
 assert.deepEqual((await api(req("teacher","proposal_list"))).items.map(x=>x.announcementId),[id]);
 await assert.rejects(api(req("teacher","proposal_list",{cursor:other})),/Refresh your proposals/);
 await assert.rejects(api(req("teacher","proposal_withdraw",{announcementId:other,expectedRevision:1})),/Only the assigned proposal author/);
 await assert.rejects(api(req("admin","proposal_reject",{announcementId:id,expectedRevision:1,reason:""})),/Review reason/);
 await api(req("admin","proposal_reject",{announcementId:id,expectedRevision:1,reason:"Please revise the public wording."}));
 assert.equal(rows.get(path).status,"archived");assert.equal(rows.get(path+"/revisions/2").reviewOutcome,"rejected");
 assert.equal((await api(req("teacher","proposal_list"))).items[0].reviewReason,"Please revise the public wording.");
 await api(req("other","proposal_withdraw",{announcementId:other,expectedRevision:1}));
 assert.equal(rows.get(root+"school_announcements/"+other).reviewOutcome,"withdrawn");
 await assert.rejects(api(req("admin","proposal_approve",{announcementId:other,expectedRevision:2})),/not pending review/);
});

test("explicit classroom public-display targeting is valid but cannot be combined with legacy all",()=>{
 const payload={...fields,audiences:["public_display"],expiresAt:Date.now()+60000,publicDisplayTargets:["classroom"]};
 assert.deepEqual(content(payload).publicDisplayTargets,["classroom"]);
 assert.throws(()=>content({...payload,publicDisplayTargets:["all","classroom"]}));
 assert.throws(()=>content({...payload,audiences:["teacher"]}));
});


test("Info TV poster attachment is admin-only, gate-bound and revalidated at publication",async()=>{
 const {sanitizePoster}=require("../functions/school-display-media.js"),jpeg=createRequire(new URL("../functions/package.json",import.meta.url))("jpeg-js");
 const image=await sanitizePoster({mime:"image/jpeg",base64:jpeg.encode({width:32,height:32,data:Buffer.alloc(32*32*4,128)},85).data.toString("base64")});
 assert.ok(image);const {assetId,width,height,byteLength}=image;let enabled=false;
 const {api,rows}=fixture({infoMediaEnabled:()=>enabled});
 const registryPath=root+"configuration/display_media",blobPath=root+"display_media_bytes/"+assetId;
 const asset={assetId,title:"School poster",status:"reviewed",byteLength,width,height};
 rows.set(registryPath,{schoolId:school,revision:1,assets:[asset]});
 rows.set(blobPath,{schoolId:school,assetId,sanitizer:"jpeg-js-0.4.4-v1",image:{mime:image.mime,base64:image.base64}});
 const payload={...fields,audiences:["public_display"],publicDisplayTargets:["finance"],expiresAt:Date.now()+3600000,mediaAssetId:assetId,publish:false};
 await assert.rejects(api(req("admin","create",payload)),/not enabled/);
 enabled=true;
 await assert.rejects(api(req("teacher","create",payload)),/School Administrator/);
 for(const extra of [{audiences:["student"]},{publicDisplayTargets:["classroom"]},{scheduledAt:Date.now()+60000},{publicDisplayTargets:null}])await assert.rejects(api(req("admin","create",{...payload,...extra})),/information-display destinations/);
 await assert.rejects(api(req("admin","create",{...payload,mediaAssetId:"a".repeat(64)})),/no longer reviewed/);
 await api(req("admin","create",payload));assert.equal(rows.get(path).mediaAssetId,assetId);
 assert.equal((await api(req("admin","manage"))).mediaCatalog[0].assetId,assetId);
 assert.equal((await api(req("teacher","list"))).mediaCatalog,undefined);
 const {mediaAssetId:_omit,...legacy}=payload;
 await assert.rejects(api(req("admin","publish",{...legacy,expectedRevision:1})),/Review or remove/);
 rows.set(registryPath,{schoolId:school,revision:2,assets:[{...asset,status:"retired"}]});
 await assert.rejects(api(req("admin","publish",{...payload,expectedRevision:1})),/no longer reviewed/);
 enabled=false;await api(req("admin","update",{...payload,mediaAssetId:null,expectedRevision:1}));
 assert.equal(rows.get(path).mediaAssetId,null);assert.equal(rows.get(path+"/revisions/1").mediaAssetId,assetId);
 await api(req("admin","publish",{...legacy,expectedRevision:2}));assert.equal(rows.get(path).status,"published");
});
