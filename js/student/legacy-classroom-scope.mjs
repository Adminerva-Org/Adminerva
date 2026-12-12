/** The existing flat classroom adapter belongs to the MCS compatibility tenant only.
 * URL flags, email matches and failed tenant discovery cannot grant a workspace.
 * This is a client routing policy, not a substitute for server authorization.
 */
export function legacyClassroomAllowed(state,{explicitSchool=""}={}){
  if(state?.state==="ready"){
    const c=state.context;
    return c?.schoolId==="mcs-manila"&&c.compatibilityMode==="legacy_allowed"&&c.legacyStudentCompatibilityAllowed!==false&&
      c.platformOverride!==true&&Array.isArray(c.roles)&&c.roles.includes("student");
  }
  return state?.state==="no_school"&&state.legacyCompatibilityAllowed===true&&state.legacyStudentCompatibilityAllowed!==false&&!explicitSchool;
}
