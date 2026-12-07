/** Presentation and page-admission context only. Every school data operation still checks its own server lease. */
export function actualSchoolChoices(schools){
 return (Array.isArray(schools)?schools:[]).filter(s=>s&&s.platformOverride!==true&&typeof s.schoolId==="string"&&Array.isArray(s.roles)&&s.roles.some(r=>["teacher","student","school_admin","registrar","finance"].includes(r)));
}
export function chooseSchool(schools,{requested="",remembered=""}={}){
 const choices=actualSchoolChoices(schools);
 return choices.find(s=>s.schoolId===requested)||choices.find(s=>s.schoolId===remembered)||choices[0]||null;
}
export function schoolHome(school){
 const roles=school?.roles||[];
 return roles.includes("school_admin")?"school-admin.html":roles.includes("registrar")?"school-enrollment.html":roles.includes("teacher")?"teacher-home.html":roles.includes("finance")?"school-finance.html":"student-home.html";
}
export function scopeMultiSchoolAccess(access,school){
 if(!school||access.platformAdmin||access.legacyRole==="admin"||actualSchoolChoices(access.v4Schools).length<2)return access;
 const roles=school.roles,schoolAdmin=roles.includes("school_admin"),schoolRegistrar=roles.includes("registrar"),schoolTeacher=roles.includes("teacher"),schoolStudent=roles.includes("student"),schoolFinance=roles.includes("finance");
 const legacyCompatible=school.compatibilityMode!=="v4_only";
 return {...access,schoolAdmin,schoolRegistrar,schoolTeacher,schoolStudent,schoolFinance,
  role:schoolTeacher?"teacher":null,legacyRole:schoolTeacher&&legacyCompatible&&access.legacyRole==="teacher"?"teacher":null,
  teachers:schoolTeacher&&legacyCompatible?access.teachers:[],students:schoolStudent&&legacyCompatible?access.students:[],
  v4Cutover:!legacyCompatible};
}
