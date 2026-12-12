"use strict";
function isTestDesignation(data){return data?.kind==="student"&&["active","retired"].includes(data.status);}
function validUid(value){return typeof value==="string"&&value.length>0&&value.length<=128&&!/[\\/]/.test(value);}
async function isSchoolTestStudent({db,person,read=ref=>ref.get()}){
  if(person?.testAccount===true||person?.source==="platform_test_student")return true;
  if(!validUid(person?.authUid))return false;
  const designation=await read(db.doc("platform_test_accounts/"+person.authUid));
  return designation.exists&&isTestDesignation(designation.data());
}
// Current flat access only, not historical identity resolution.
async function legacyStudentAccountAllowed({db,uid,schools=null}){
  if(!validUid(uid))return false;
  const [test,member]=await Promise.all([
    db.doc("platform_test_accounts/"+uid).get(),
    db.doc("schools/mcs-manila/memberships/"+uid).get()
  ]);
  if(test.exists&&isTestDesignation(test.data()))return false;
  if(member.exists){
    const m=member.data();
    return m.schoolId==="mcs-manila"&&m.status==="active"&&Array.isArray(m.roles)&&m.roles.includes("student")&&m.testStudentAccess!==true;
  }
  if(Array.isArray(schools))return !schools.some(s=>s.platformOverride!==true);
  const index=await db.collection("platform_users/"+uid+"/memberships").limit(51).get();
  if(index.size>=51)return false;
  return !index.docs.some(d=>d.data()?.status==="active");
}
function controlledTestPlacement({schoolId,personId,person,member,designation}){
  return person?.schoolId===schoolId&&person.kind==="student"&&person.status==="active"&&person.testAccount===true&&validUid(person.authUid)&&
    member?.schoolId===schoolId&&member.personId===personId&&member.status==="active"&&member.testStudentAccess===true&&
    Array.isArray(member.roles)&&member.roles.length===1&&member.roles[0]==="student"&&designation?.kind==="student"&&designation.status==="active";
}
function testEnrollmentRow(row){return row?.testEnrollment===true&&row?.registrationId==null;}
module.exports={isTestDesignation,isSchoolTestStudent,legacyStudentAccountAllowed,controlledTestPlacement,testEnrollmentRow};
