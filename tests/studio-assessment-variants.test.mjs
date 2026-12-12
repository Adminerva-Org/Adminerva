import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import vm from "node:vm";

const require=createRequire(import.meta.url);
const {
  validPool,
  validVariant,
  PERSONALIZATION_MODE,
  MAX_POOL_SIZE,
  legacyStudioResubmissionEligible
}=require("../functions/studio-assessment-variants.js");

const ids=[
  "0123456789abcdef01234567",
  "89abcdef0123456701234567"
];
function assessment(fingerprint="abc123",poolSize=ids.length){
  return {
    personalizedTask:{
      enabled:true,
      mode:PERSONALIZATION_MODE,
      poolFingerprint:fingerprint,
      poolSize
    }
  };
}
function privatePool(fingerprint="abc123",variantIds=ids){
  return {
    personalization:{
      mode:PERSONALIZATION_MODE,
      fingerprint,
      variantIds
    }
  };
}
function variant(variantId=ids[0],fingerprint="abc123"){
  return {
    variantId,
    fingerprint,
    prompt:"Create a programming solution using the exact individualized requirements supplied in this variant.",
    evaluationNotes:"Check the exact variant-specific requirements against the common published rubric."
  };
}

test("generic personalized pool accepts scalable topic-agnostic variant ids",()=>{
  const pool=validPool(privatePool(),assessment());
  assert.deepEqual(pool.variantIds,ids);
  assert.equal(pool.fingerprint,"abc123");
  assert.equal(PERSONALIZATION_MODE,"ai_blueprint_pool_v1");
  assert.equal(MAX_POOL_SIZE,600);
});

test("generic personalized pool rejects a stale blueprint fingerprint",()=>{
  assert.throws(
    ()=>validPool(privatePool("old-fingerprint"),assessment("new-fingerprint")),
    /stale/
  );
});

test("generic personalized pool rejects duplicate variant identities",()=>{
  assert.throws(
    ()=>validPool(privatePool("abc123",[ids[0],ids[0]]),assessment("abc123",2)),
    /duplicate variant IDs/
  );
});

test("generic personalized pool metadata must match the public active pool size",()=>{
  assert.throws(
    ()=>validPool(privatePool(),assessment("abc123",1)),
    /metadata is incomplete/
  );
});

test("private variant document validates prompt and fingerprint independently",()=>{
  assert.equal(validVariant(variant(),{variantId:ids[0],fingerprint:"abc123"}).variantId,ids[0]);
  assert.throws(
    ()=>validVariant({...variant(),prompt:"short"},{variantId:ids[0],fingerprint:"abc123"}),
    /record is invalid/
  );
  assert.throws(
    ()=>validVariant(variant(ids[0],"old"),{variantId:ids[0],fingerprint:"abc123"}),
    /record is invalid/
  );
});


test("legacy personalized ordinary work may be resubmitted only before any saved grade",()=>{
  const head={status:"submitted"};
  assert.equal(legacyStudioResubmissionEligible({},head,false),true);
  assert.equal(legacyStudioResubmissionEligible({},head,true),false);
  assert.equal(legacyStudioResubmissionEligible({practicalExam:true},head,false),false);
  assert.equal(legacyStudioResubmissionEligible({manualOpenRequired:true},head,false),false);
  assert.equal(legacyStudioResubmissionEligible({},{status:"reviewed"},false),false);
  assert.equal(legacyStudioResubmissionEligible({},null,false),false);
});


// Use the actual callable with only Firebase persistence/identity resolution mocked.
function resubmitHarness({graded=false,exam=false,closed=false,foreign=false,locked=false,conflict=false,cutover=false}={}){
  const uid="learner",studentId="student-record",assessmentId="task",variantId=ids[0],
    key=studentId+"_"+assessmentId,headPath="studio_submissions/"+key,
    variantRoot="studio_assessment_variants/"+key+"/attempts/",
    now=Date.now(),stamp=ms=>({toMillis:()=>ms});
  const task={schemaVersion:3,submissionSource:"studio",assessmentFormat:"studio_code",
    assessmentMode:"personalized",...assessment(),published:true,sectionIds:["A"],
    practicalExam:exam,studioWindows:{A:{opensAt:stamp(now-10000),closesAt:stamp(now+(closed?-1:60000))}}};
  const student={email:"learner@example.com",section:"A",status:"active",schoolId:"mcs-manila"};
  const prior={ownerUid:foreign?"other":uid,studentId,assessmentId,section:"A",revision:1,
    status:locked?"reviewed":"submitted",variantId,projectId:"project",snapshotHash:"a".repeat(64)};
  const assigned={...variant(variantId),ownerUid:uid,studentId,assessmentId,section:"A",attempt:1,
    poolFingerprint:"abc123",createdAt:stamp(now)};
  const records=new Map([
    ["assessments/"+assessmentId,task],
    ["assessment_private/"+assessmentId,privatePool()],
    ["students/"+studentId,student],
    [headPath,prior],[variantRoot+"1",assigned],
    [headPath+"/versions/1",{...prior,snapshotJson:"original frozen source"}],
    ["platform_schools/mcs-manila",{state:"pilot",compatibilityMode:cutover?"v4_only":"legacy_allowed"}]
  ]);
  if(graded)records.set("student_grades/"+key,{published:false,score:10});
  if(conflict)records.set(variantRoot+"2",{...assigned,attempt:2,variantId:ids[1]});
  const writes=[];
  const doc=path=>({path,async get(){return {exists:records.has(path),data:()=>records.get(path)};}});
  const db={doc,async runTransaction(fn){
    const pending=[];
    await fn({get:ref=>ref.get(),create(ref,data){
      if(records.has(ref.path))throw Error("Existing immutable record");
      pending.push([ref.path,data]);
    },set(ref,data){pending.push([ref.path,data]);}});
    for(const [path,data] of pending){records.set(path,data);writes.push(path);}
  }};
  const module={exports:{}};
  vm.runInNewContext(readFileSync(new URL("../functions/studio-assessment-variants.js",import.meta.url),"utf8"),{
    module,Buffer,Date,require:name=>name==="node:crypto"?{createHash,randomBytes:()=>Buffer.alloc(4)}:
      {legacyStudentRecordsForAccount:async()=>({records:[{id:studentId,data:student}]}),legacyStudentAccountAllowed:async()=>true}
  });
  const service=module.exports.createStudioAssessmentVariantService({db,Timestamp:{now:()=>stamp(now)}});
  const snapshotJson=JSON.stringify({schemaVersion:1,lang:"java",files:{"Main.java":"class Main { int x=2; }"},fileOrder:["Main.java"]});
  const request={auth:{uid,token:{email:student.email,email_verified:true}},data:{action:"resubmit",
    assessmentId,studentId,variantId,expectedRevision:1,projectId:"project",projectTitle:"Project",
    snapshotJson,snapshotHash:createHash("sha256").update(snapshotJson).digest("hex")}};
  return {service,request,records,writes,headPath,variantRoot,prior,assigned};
}

test("legacy personalized resubmit commits exact same scenario and new immutable source atomically; retry does not duplicate",async()=>{
  const h=resubmitHarness();
  const receipt=await h.service(h.request);
  assert.equal(receipt.version,2);
  assert.equal(h.writes.length,3);
  assert.equal(h.records.get(h.variantRoot+"2").variantId,h.assigned.variantId);
  assert.equal(h.records.get(h.variantRoot+"2").prompt,h.assigned.prompt);
  assert.equal(h.records.get(h.headPath+"/versions/1").snapshotJson,"original frozen source");
  assert.equal(h.records.get(h.headPath+"/versions/2").snapshotJson,h.request.data.snapshotJson);
  assert.equal(h.records.get(h.headPath).revision,2);
  assert.equal((await h.service(h.request)).alreadyExisted,true);
  assert.equal(h.writes.length,3);
});

test("legacy resubmit rejects saved grades, closed windows, exam, other owner, conflicts, cutover and corrupt snapshot without writes",async()=>{
  for(const option of [{graded:true},{exam:true},{closed:true},{foreign:true},{locked:true},{conflict:true},{cutover:true}]){
    const h=resubmitHarness(option);
    await assert.rejects(h.service(h.request));
    assert.equal(h.writes.length,0);
    assert.equal(h.records.get(h.headPath).revision,1);
    assert.equal(h.records.has(h.headPath+"/versions/2"),false);
  }
  const h=resubmitHarness();
  h.request.data.snapshotHash="b".repeat(64);
  await assert.rejects(h.service(h.request),/checksum/);
  assert.equal(h.writes.length,0);
});
