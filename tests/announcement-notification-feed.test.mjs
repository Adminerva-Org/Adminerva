import test from "node:test";
import assert from "node:assert/strict";
import {announcementNotificationRows,isInstitutionalKey} from "../js/core/announcement-notification-feed.mjs";
const id="a1234567-1234-4123-8123-123456789abc",item={announcementId:id,title:"Internal notice",publishedAt:90,expiresAt:200,body:"never retain"};
const feed={scope:"school",schoolId:"test-school",serverNow:100,items:[item,item]};
const options={scope:"school",schoolId:"test-school",receivedAt:1000,now:1000};
test("live feed is scoped, deduplicated, time bounded and strips body",()=>{
 const rows=announcementNotificationRows(feed,options);
 assert.equal(rows.length,1);assert.equal(rows[0].body,"School announcement");assert.equal(rows[0].liveAnnouncement,true);
 assert.equal(isInstitutionalKey(rows[0].key),true);
 assert.equal(rows[0].target,"school-announcements.html?schoolId=test-school&notice="+id);
 assert.deepEqual(announcementNotificationRows(feed,{...options,schoolId:"other-school"}),[]);
 assert.deepEqual(announcementNotificationRows(feed,{...options,now:1100}),[]);
 assert.deepEqual(announcementNotificationRows(feed,{...options,now:301000}),[]);
});
test("platform notices have distinct keys and cannot claim a school context",()=>{
 const platform={...feed,scope:"platform",schoolId:null};
 const rows=announcementNotificationRows(platform,{...options,scope:"platform"});
 assert.equal(rows[0].target,"platform-announcements.html?notice="+id);
 assert.notEqual(rows[0].key,announcementNotificationRows(feed,options)[0].key);
 assert.deepEqual(announcementNotificationRows({...platform,schoolId:"test-school"},{...options,scope:"platform"}),[]);
});
