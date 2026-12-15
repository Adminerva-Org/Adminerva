// Read-only interpretation of the existing school/year/division period catalog.
export const PERIOD_SUGGESTED_COUNTS=Object.freeze({semester:2,term:3,quarter:4,trimester:3});
export function periodContext(terms,yearId,programId){
 const rows=terms.filter(row=>row.status!=="archived"&&row.yearId===yearId&&row.programId===programId);
 const types=[...new Set(rows.map(row=>row.periodType||"term"))];
 return {rows,types,preferredType:types.length===1?types[0]:null};
}
export function periodReview(terms,yearId,programId){
 const {rows,types}=periodContext(terms,yearId,programId);
 if(!rows.length)return {count:0,types,notes:["No active periods configured."]};
 const notes=[];
 if(types.length>1)notes.push("Multiple period types coexist; review the intended calendar. They may be intentional.");
 for(const type of types){
   const matching=rows.filter(row=>(row.periodType||"term")===type);
   const sequences=matching.map(row=>Number(row.sequence));
   if(sequences.some(n=>!Number.isInteger(n)||n<1||n>12))notes.push(type+": invalid period sequence.");
   const unique=new Set(sequences);
   if(unique.size!==sequences.length)notes.push(type+": duplicate period numbers.");
   const max=Math.max(0,...sequences.filter(n=>Number.isInteger(n)&&n>=1&&n<=12));
   const missing=Array.from({length:max},(_,i)=>i+1).filter(n=>!unique.has(n));
   if(missing.length)notes.push(type+": missing sequence "+missing.join(", ")+".");
   const typical=PERIOD_SUGGESTED_COUNTS[type];
   if(typical&&matching.length!==typical)notes.push(type+": "+matching.length+" configured; "+typical+" is the wizard's usual suggestion, not a requirement.");
 }
 if(rows.some(row=>!row.startDate||!row.endDate))notes.push("One or more periods have incomplete dates.");
 return {count:rows.length,types,notes};
}
export function periodReviewText(terms,yearId,programId){
 const review=periodReview(terms,yearId,programId);
 return review.count+" active period"+(review.count===1?"":"s")+(review.types.length?" · "+review.types.join(", "):"")+(review.notes.length?" · "+review.notes.join(" "):" · No sequence issues detected.");
}
