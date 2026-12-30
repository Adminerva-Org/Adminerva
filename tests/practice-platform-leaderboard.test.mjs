import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";

const require=createRequire(import.meta.url);
const {createSchoolPracticeSeasonService}=require("../functions/school-practice-season-service.js");

const doc=(id,data)=>({id,exists:true,data:()=>data});
const snap=docs=>({docs,size:docs.length,empty:docs.length===0});

test("Global Games leaderboard includes every active student membership, including zero-XP and non-opted-in players",async()=>{
  const collections=new Map([
    ["platform_schools",snap([
      doc("school-a",{state:"active"}),
      doc("school-b",{state:"pilot"}),
      doc("mcs-manila",{state:"draft"}),
      doc("school-c",{state:"suspended"})
    ])],
    ["schools/school-a/memberships",snap([
      doc("u1",{schoolId:"school-a",status:"active",roles:["student"]}),
      doc("u2",{schoolId:"school-a",status:"active",roles:["student"]}),
      doc("u3",{schoolId:"school-a",status:"active",roles:["teacher"]}),
      doc("u4",{schoolId:"school-a",status:"inactive",roles:["student"]})
    ])],
    ["schools/school-a/practice_season_scores",snap([
      doc("u1",{schoolId:"school-a",ownerUid:"u1",season:"season-1",alias:"Player One",optIn:false,points:100,completedCount:4})
    ])],
    ["schools/school-a/legacy_roots/practice_season_scores/documents",snap([])],
    ["schools/school-b/memberships",snap([
      doc("u5",{schoolId:"school-b",status:"active",roles:["student"]})
    ])],
    ["schools/school-b/practice_season_scores",snap([])],
    ["schools/school-b/legacy_roots/practice_season_scores/documents",snap([
      doc("u5",{season:"season-1",alias:"Pilot Five",optIn:true,points:200,completedCount:8})
    ])],
    ["schools/mcs-manila/memberships",snap([
      doc("u7",{schoolId:"mcs-manila",status:"active",roles:["student"]})
    ])],
    ["schools/mcs-manila/practice_season_scores",snap([
      doc("u7",{schoolId:"mcs-manila",ownerUid:"u7",season:"season-1",alias:"Draft Learner",optIn:true,points:75,completedCount:3})
    ])],
    ["schools/mcs-manila/legacy_roots/practice_season_scores/documents",snap([])],
    ["schools/school-c/memberships",snap([
      doc("u6",{schoolId:"school-c",status:"active",roles:["student"]})
    ])],
    ["schools/school-c/practice_season_scores",snap([
      doc("u6",{schoolId:"school-c",ownerUid:"u6",season:"season-1",alias:"Suspended Six",points:300,completedCount:9})
    ])],
    ["schools/school-c/legacy_roots/practice_season_scores/documents",snap([])]
  ]);
  const db={collection(path){return {get:async()=>collections.get(path)||snap([])};}};
  const service=createSchoolPracticeSeasonService({
    db,
    Timestamp:{fromMillis:value=>value},
    resolveUser:async()=>({}),
    seasonRules:async()=>({PRACTICE_SEASON:"season-1"})
  });

  const result=await service.publicLeaderboard();

  assert.equal(result.season,"season-1");
  assert.equal(result.rows.length,4);
  assert.equal(result.rows[0].alias,"Pilot Five");
  assert.equal(result.rows[0].points,200);
  assert.match(result.rows[1].alias,/^Learner-[A-F0-9]{7}$/);
  assert.equal(result.rows[1].points,100);
  assert.equal(result.rows[2].alias,"Draft Learner");
  assert.equal(result.rows[2].points,75);
  assert.match(result.rows[3].alias,/^Learner-[A-F0-9]{7}$/);
  assert.equal(result.rows[3].points,0);
  assert.equal(result.rows[3].completedCount,0);
  assert.equal("ownerUid" in result.rows[0],false);
  assert.equal(result.rows.some(row=>row.alias==="Suspended Six"),false);
});


test("demo designation excludes synthetic scores even while a prior board is cached",async()=>{
 const schools=[{state:"active"},{state:"draft"}],readPaths=[];
 const collections=new Map([
 ["schools/real-school/memberships",snap([doc("real",{schoolId:"real-school",status:"active",roles:["student"]})])],
 ["schools/demo-school/memberships",snap([doc("demo",{schoolId:"demo-school",status:"active",roles:["student"]})])],
 ["schools/demo-school/practice_season_scores",snap([doc("demo",{schoolId:"demo-school",ownerUid:"demo",season:"s",alias:"Synthetic",optIn:true,points:999,completedCount:10})])]
 ]);
 const db={collection:path=>({get:async()=>{readPaths.push(path);return path==="platform_schools"?snap([doc("real-school",schools[0]),doc("demo-school",schools[1])]):collections.get(path)||snap([]);}})};
 const service=createSchoolPracticeSeasonService({db,Timestamp:{fromMillis:value=>value},resolveUser:async()=>({}),seasonRules:async()=>({PRACTICE_SEASON:"s"}),now:()=>1000});
 assert.equal((await service.publicLeaderboard()).rows.length,2);
 schools[1].tenantPurpose="demo";readPaths.length=0;
 const result=await service.publicLeaderboard();
 assert.equal(result.rows.length,1);
 assert.equal(result.rows.some(row=>row.alias==="Synthetic"),false);
 assert.ok(!readPaths.some(path=>path.startsWith("schools/demo-school/")));
});
