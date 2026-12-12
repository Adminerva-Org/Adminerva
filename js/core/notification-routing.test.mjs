/** Regression coverage: Shared navigation, account access, reporting and release infrastructure: notification routing. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {notificationTarget, previewDestination} from './notification-routing.mjs';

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
