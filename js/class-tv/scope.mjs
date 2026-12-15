const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;
export function scopedTvSections(result, schoolId, {schoolAdmin=false}={}) {
  if (!Array.isArray(result?.sections) || result.sections.length > (schoolAdmin?200:2)) return [];
  const unique = new Map();
  for (const row of result.sections) {
    if (row?.schoolId !== schoolId || !ID.test(row.schoolId) ||
        typeof row.sectionId !== "string" || !ID.test(row.sectionId) ||
        typeof row.yearId !== "string" || !ID.test(row.yearId) ||
        typeof row.name !== "string" || !row.name.trim()) continue;
    unique.set(row.yearId + "/" + row.sectionId, {
      schoolId, sectionId: row.sectionId, yearId: row.yearId, name: row.name.trim().slice(0, 100)
    });
  }
  return [...unique.values()];
}

// Compare exact release digests recorded during a previous authorized feed.
// A browser claim is not cryptographic proof of the running or installed app.
export function tvReleaseObservation(device){
  const valid=v=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v);
  const gateway=valid(device?.lastGatewayRelease)?device.lastGatewayRelease:null;
  const shell=valid(device?.lastReportedShellRelease)?device.lastReportedShellRelease:null;
  if(!gateway)return {state:"unknown",label:"Release not recorded"};
  if(!shell)return {state:"unknown",label:"Gateway "+gateway.slice(0,12)+" · shell not reported"};
  const match=gateway===shell;
  return {state:match?"matching":"different",label:"Gateway "+gateway.slice(0,12)+" · reported shell "+shell.slice(0,12)+(match?" · matched":" · differed")};
}
