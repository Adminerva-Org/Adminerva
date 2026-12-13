"use strict";
// Exact-table arithmetic building block for Class Record. No school policy, persistence,
// authorization or activation is provided here. Bounds are inclusive integer percentage
// ticks; input is a rational percentage, not a rounded floating-point display grade.
function normalizeAcademicTable(raw) {
  const fail=()=>{throw new RangeError("Invalid exact academic transmutation policy.");};
  if(!raw||typeof raw!=="object"||raw.version!==1||!Number.isInteger(raw.precision)||raw.precision<0||raw.precision>4||!["floor","half_up","ceil"].includes(raw.inputRounding)||!(raw.gradeFloor===null||Number.isInteger(raw.gradeFloor)&&raw.gradeFloor>=0&&raw.gradeFloor<=100)||!Array.isArray(raw.bands)||raw.bands.length<1||raw.bands.length>101)fail();
  const scale=10**raw.precision, maximum=100*scale;
  let next=0,previous=-1;
  const bands=raw.bands.map(row=>{
    if(!row||!Number.isSafeInteger(row.from)||!Number.isSafeInteger(row.to)||!Number.isInteger(row.grade)||row.from!==next||row.to<row.from||row.to>maximum||row.grade<0||row.grade>100||row.grade<previous)fail();
    next=row.to+1;previous=row.grade;
    return {from:row.from,to:row.to,grade:row.grade};
  });
  if(next!==maximum+1)fail();
  return {version:1,precision:raw.precision,inputRounding:raw.inputRounding,gradeFloor:raw.gradeFloor,bands};
}
function lookupAcademicTable(policy,numerator,denominator) {
  const table=normalizeAcademicTable(policy);
  if(typeof numerator!=="bigint"||typeof denominator!=="bigint"||denominator<=0n||numerator<0n||numerator>100n*denominator)throw new RangeError("Initial grade must be an exact rational percentage between 0 and 100.");
  const scaled=numerator*BigInt(10**table.precision),q=scaled/denominator,rem=scaled%denominator;
  const up=table.inputRounding==="ceil"?rem>0n:table.inputRounding==="half_up"?2n*rem>=denominator:false;
  const initialTicks=Number(q+(up?1n:0n)),band=table.bands.find(row=>row.from<=initialTicks&&row.to>=initialTicks);
  if(!band)throw new RangeError("Academic transmutation table does not cover the initial grade.");
  return {initialTicks,precision:table.precision,tableGrade:band.grade,finalGrade:table.gradeFloor===null?band.grade:Math.max(table.gradeFloor,band.grade)};
}
module.exports={normalizeAcademicTable,lookupAcademicTable};
