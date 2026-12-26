/** Regression coverage: Shared navigation, account access, reporting and release infrastructure: notification routing. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {notificationTarget, previewDestination, savedNotificationTarget} from './notification-routing.mjs';

test('allows only local Adminerva notification destinations',()=>{
  assert.equal(notificationTarget('issues.html?issue=report_123'), 'issues.html?issue=report_123');
  assert.equal(notificationTarget('submissions.html'),'submissions.html');
  assert.equal(notificationTarget('repofetch.html'),'repofetch.html');
  assert.equal(notificationTarget('assessment-evidence-review.html?student=s1&assessment=a1'),
    'assessment-evidence-review.html?student=s1&assessment=a1');
  for(const bad of ['https://evil.example/','//evil.example','javascript:alert(1)',
    '../settings.html','login.html','issues.html#evil','issues.html?next=//evil.example']){
    assert.equal(notificationTarget(bad),'issues.html');
  }
});
test('routes grading and student submissions to different pages',()=>{
  assert.equal(previewDestination('grading'),'repofetch.html');
  assert.equal(previewDestination('submission'),'submissions.html');
  assert.equal(previewDestination('grade'),'student-assessments.html');
  assert.equal(previewDestination('issue'),'issues.html');
});

test('preserves canonical school notification deep links rather than sending every alert to Reports',()=>{
 for(const page of ["teacher-assessment-library.html","reclaim-inbox.html","people-access.html","student-playground.html","school-gradebook.html","student-subject.html","teacher-classroom.html"]){
  const target=page+"?schoolId=school_a&classId=class_b";
  assert.equal(notificationTarget(target),target);
 }
});


test("institutional notice links are same-origin and use an allowed bulletin page",()=>{
  const id="a1234567-1234-4123-8123-123456789abc";
  const school="school-announcements.html?schoolId=test-school&notice="+id;
  const platform="platform-announcements.html?notice="+id;
  assert.equal(notificationTarget(school),school);
  assert.equal(notificationTarget(platform),platform);
  assert.equal(notificationTarget("https://evil.example/"+school),"issues.html");
});

test('school notifications preserve exact assessment and classroom destinations',()=>{
  for(const type of ['assessment','grade','submission']){
    const target=savedNotificationTarget({target:'student-assessments.html',type,schoolId:'school-a',sourceId:'task_123'});
    assert.equal(target,'student-assessments.html?schoolId=school-a#task_123');
    assert.equal(notificationTarget(target),target);
  }
  assert.equal(savedNotificationTarget({target:'student-subject.html?offeringId=class_a',schoolId:'school-a'}),'student-subject.html?offeringId=class_a&schoolId=school-a#class-stream');
  assert.equal(savedNotificationTarget({target:'teacher-classroom.html?offeringId=class_a#class-stream',schoolId:'school-a'}),'teacher-classroom.html?offeringId=class_a&schoolId=school-a#class-stream');
  assert.equal(savedNotificationTarget({target:'student-assessments.html',type:'grade',schoolId:'school-a',sourceId:'../bad'}),'student-assessments.html');
  assert.equal(savedNotificationTarget({target:'student-assessments.html',type:'grade',schoolId:'school/a',sourceId:'task'}),'student-assessments.html');
  for(const bad of ['student-assessments.html#%2F%2Fevil','student-subject.html#unknown','teacher-classroom.html#unknown','https://evil.example/student-assessments.html#task','student-assessments.html?next=//evil.example#task'])
    assert.equal(notificationTarget(bad),'issues.html');
  assert.equal(notificationTarget('school-gradebook.html'),'school-gradebook.html');
  assert.equal(notificationTarget('teacher-assessment-library.html'),'teacher-assessment-library.html');
});


test("platform reminder route is generic and rejects incident or school identifiers",()=>{
 assert.equal(notificationTarget("platform-operations.html"),"platform-operations.html");
 assert.equal(notificationTarget("platform-operations.html?incident=private"),"issues.html");
 assert.equal(notificationTarget("platform-operations.html?schoolId=school-a"),"issues.html");
 assert.equal(notificationTarget("platform-operations.html#private"),"issues.html");
});
