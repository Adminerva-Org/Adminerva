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
