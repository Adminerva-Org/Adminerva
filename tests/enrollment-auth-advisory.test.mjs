import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {readFileSync} from "node:fs";
const require=createRequire(import.meta.url);
const {assertRosterForSave,savedAttendanceRows,savedRosterChanged}=require("../functions/school-attendance.js");
const {hasEligibleRegistration}=require("../functions/school-roster-activation.js");
const read=path=>readFileSync(new URL("../"+path,import.meta.url),"utf8");

test("attendance accepts a complete unchanged roster and rejects changed or partial rosters",()=>{
 const ids=new Set(["a","b"]);
 assert.doesNotThrow(()=>assertRosterForSave(ids,new Set(["a","b"]),{a:{status:"present"},b:{status:"late"}},null));
 assert.throws(()=>assertRosterForSave(ids,new Set(["a","c"]),{a:{},b:{}},null),/roster changed/);
 assert.throws(()=>assertRosterForSave(ids,ids,{a:{}},null),/incomplete/);
 assert.throws(()=>assertRosterForSave(ids,ids,{a:{},b:{}},{entries:{a:{},c:{}}}),/Historical attendance is preserved/);
});
test("the date loader releases the initial busy guard and saves only the loaded day and roster",()=>{
 const src=read("js/teacher/advisory.mjs");
 assert.match(src,/setBusy\(false\);await loadAttendance\(\{discard:true\}\)/);
 assert.match(src,/loadedAttendance\.date!==el\("advisoryAttendanceDate"\)\.value/);
 assert.match(src,/const date=loadedAttendance\.date,entries=loadedAttendance\.students\.map/);
 assert.match(src,/advisoryAttendanceDate"\)\.addEventListener\("change"/);
 assert.match(src,/if\(attendanceDirty&&!confirm\("Discard unsaved attendance changes and refresh/);
 assert.match(read("functions/school-attendance.js"),/const latest=await roster\(tx\)/);
});
test("password sign-in uses the existing access resolver, session persistence and no signup",()=>{
 const login=read("js/core/login.js"),settings=read("js/student/school-student-settings.mjs");
 assert.match(login,/signInWithEmailAndPassword\(auth,passwordLogin\.email,passwordLogin\.password\)/);
 assert.match(login,/resolveAccountAccess\(result\.user\)/);
 assert.match(login,/passwordLogin\.remember\?browserLocalPersistence:browserSessionPersistence/);
 assert.match(login,/if\(!result\.user\.emailVerified\)/);
 assert.match(settings,/await reauthenticateWithPopup\(user,provider\)/);
 assert.match(settings,/linkWithCredential\(user,EmailAuthProvider\.credential\(email,password\)\)/);
 assert.doesNotMatch(login+settings,/createUserWithEmailAndPassword\(/);
 assert.doesNotMatch(login+settings,/unlink\(/);
});

test("saved attendance returns only saved learners after transfers, with frozen identities",()=>{
 const day={entries:{old:{status:"absent"},same:{status:"present"}},rosterSnapshot:{old:{name:"Former student",studentNumber:"1"}}};
 const current=[{personId:"same",name:"Same"},{personId:"new",name:"New"}];
 assert.equal(savedRosterChanged(day.entries,current),true);
 assert.deepEqual(savedAttendanceRows(day,current).map(row=>[row.personId,row.name,row.status]),[["old","Former student","absent"],["same","Same","present"]]);
 assert.throws(()=>assertRosterForSave(new Set(["old","same","new"]),new Set(["old","same","new"]),{old:{},same:{},new:{}},day),/Historical attendance is preserved/);
});
test("first student activation requires eligible official registration in the same school",()=>{
 const row={schoolId:"school",personId:"person",status:"active",accountResponsibility:"student",studentEmailRequired:true};
 assert.equal(hasEligibleRegistration([row],"school","person"),true);
 for(const changes of [{status:"ended"},{accountResponsibility:"guardian"},{schoolId:"other"},{personId:"other"},{studentEmailRequired:false}])
  assert.equal(hasEligibleRegistration([{...row,...changes}],"school","person"),false);
 assert.equal(hasEligibleRegistration([],"school","person"),false);
});
