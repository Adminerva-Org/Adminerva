import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

const source=readFileSync(new URL("../functions/people-directory.js",import.meta.url),"utf8");

test("staff person archival protects both teaching and adviser authority",()=>{
  assert.match(source,/section_advisers/);
  assert.match(source,/End this teacher's active Section Adviser \/ Homeroom assignment before archiving/);
  assert.match(source,/inactive_person_active_adviser_assignment/);
});

test("directory reconciliation includes adviser assignments in integrity review",()=>{
  assert.match(source,/\["people","memberships","enrollments","student_registrations","staff_assignments","section_advisers","course_offerings","invitations"\]/);
  assert.match(source,/advisersByTeacher/);
});

test("person lifecycle changes require the reviewed revision",()=>{
  assert.match(source,/expectedRevision=Number\(input\.expectedRevision\)/);
  assert.match(source,/currentRevision!==expectedRevision/);
});


test("school membership suspend and restore require the reviewed revision",()=>{
  assert.match(source,/list_memberships[\s\S]*revision:Number\(member\.data\(\)\.revision\)\|\|1/);
  assert.match(source,/suspend_access[\s\S]*expectedRevision=Number\(input\.expectedRevision\)/);
  assert.match(source,/school access record changed after you reviewed it[\s\S]*suspending access/);
  assert.match(source,/restore_access[\s\S]*expectedRevision=Number\(input\.expectedRevision\)/);
  assert.match(source,/school access record changed after you reviewed it[\s\S]*restoring access/);
});


test("linked staff activation is pinned to the reviewed person revision",()=>{
  assert.match(source,/search_people[\s\S]*revision:Number\(person\.data\(\)\.revision\)\|\|1/);
  assert.match(source,/activate_linked_staff[\s\S]*expectedPersonRevision=Number\(input\.expectedPersonRevision\)/);
  assert.match(source,/staff identity changed after you selected it/);
});


test("both people list paths expose lifecycle revisions",()=>{
  const listBlock=source.slice(source.indexOf('if(input.action==="list_people")'),
    source.indexOf('if(input.action==="preview_import_people")'));
  const searchBlock=source.slice(source.indexOf('if(input.action==="search_people")'),
    source.indexOf('if(input.action==="activate_linked_staff")'));
  assert.match(listBlock,/revision:Number\(person\.data\(\)\.revision\)\|\|1/);
  assert.match(searchBlock,/revision:Number\(person\.data\(\)\.revision\)\|\|1/);
});


test("contextual membership actions bind the exact reviewed person and account",()=>{
  const person=source.slice(source.indexOf('if(input.action==="get_person")'),source.indexOf('if(input.action==="search_people")'));
  assert.match(person,/membership\.data\(\)\.personId===personId/);
  assert.match(person,/uid:membership\.id/);
  for(const [action,next] of [["suspend_access","restore_access"],["restore_access","preview_student_account_recovery"]]){
    const block=source.slice(source.indexOf('if(input.action==="'+action+'"'),source.indexOf('if(input.action==="'+next+'"'));
    assert.match(block,/await requireCurrentAdmin\(tx\)/);
    assert.match(block,/expectedPersonId=input\.expectedPersonId==null\?null:id\(input\.expectedPersonId\)/);
    assert.match(block,/current\.data\(\)\.personId!==expectedPersonId/);
    assert.match(block,/boundPerson\.data\(\)\.schoolId!==ctx\.schoolId/);
    assert.match(block,/boundPerson\.data\(\)\.authUid!==targetUid/);
    assert.ok(block.indexOf('const boundPerson=await tx.get')<block.indexOf('tx.update(targetRef'));
    assert.match(block,/currentRevision!==expectedRevision/);
    assert.match(block,/includes\("school_admin"\)/);
  }
  const ui=readFileSync(new URL("../js/school-admin/people-access.mjs",import.meta.url),"utf8");
  const html=readFileSync(new URL("../people-access.html",import.meta.url),"utf8");
  assert.match(ui,/openMembershipChange\(\{\.\.\.member,displayName:p\.displayName\},p\.personId\)/);
  assert.match(ui,/expectedPersonId:change\.expectedPersonId/);
  assert.match(ui,/body\.hidden=true/);
  assert.match(ui,/currentDetailPerson=null;legacyPlacementReview=null/);
  assert.match(ui,/currentDetailPerson\?\.personId===change\.expectedPersonId/);
  assert.match(html,/<details id="pa-account-recovery-card"/);
  assert.match(html,/<details id="pa-legacy-identity-card"/);
});
