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
function scoreTicks(value){
  // Convert the stored decimal representation, not a floating-point sum.
  if(typeof value!=="number"||!Number.isFinite(value)||value<0||value>10000)throw new RangeError("Unsupported score value.");
  const match=/^(\d+)(?:\.(\d{1,6}))?$/.exec(String(value));
  if(!match)throw new RangeError("Scores require at most six decimal places for exact calculation.");
  return BigInt(match[1])*1000000n+BigInt((match[2]||"").padEnd(6,"0"));
}
function exactWeightedPercentage(categories){
  const gcd=(a,b)=>{while(b!==0n){const t=a%b;a=b;b=t;}return a;};
  if(!Array.isArray(categories)||!categories.length||categories.length>20)throw new RangeError("Invalid weighted categories.");
  let numerator=0n,denominator=1n,total=0;
  for(const c of categories){
    if(!Number.isSafeInteger(c.weightTicks)||c.weightTicks<0||c.weightTicks>100000||!Array.isArray(c.scores)||!c.scores.length||c.scores.length>80)throw new RangeError("Invalid category evidence.");
    let earned=0n,max=0n;
    for(const row of c.scores){
      const e=scoreTicks(row.score),m=scoreTicks(row.max);
      if(m===0n||e>m)throw new RangeError("Invalid score maximum.");
      earned+=e;max+=m;
    }
    total+=c.weightTicks;
    const n=earned*BigInt(c.weightTicks),d=max*1000n;
    numerator=numerator*d+n*denominator;denominator*=d;
    const g=gcd(numerator,denominator);numerator/=g;denominator/=g;
  }
  if(total!==100000)throw new RangeError("Weights must total exactly 100 percent.");
  return {numerator,denominator};
}
// Persist exact rational evidence as bounded canonical decimal strings, never BigInt fields.
function exactGradeEvidence(table,numerator,denominator){
  const result=lookupAcademicTable(table,numerator,denominator);
  const gcd=(a,b)=>{while(b!==0n){const r=a%b;a=b;b=r;}return a;};
  const divisor=gcd(numerator,denominator),n=(numerator/divisor).toString(),d=(denominator/divisor).toString();
  if(n.length>320||d.length>320)throw new RangeError("Exact grade evidence exceeds supported bounds.");
  const scaled=numerator*100n;
  const initialGrade=Number(scaled/denominator+(2n*(scaled%denominator)>=denominator?1n:0n))/100;
  return {initialGrade,periodGrade:result.finalGrade,finalGrade:result.finalGrade,exactTransmutation:result,exactInitial:{version:1,numerator:n,denominator:d}};
}
function exactGradeEvidenceMatches(table,grade){
  try{
    const p=grade?.exactInitial;
    if(!p||p.version!==1||Object.keys(p).length!==3||typeof p.numerator!=="string"||typeof p.denominator!=="string"||!/^(0|[1-9][0-9]{0,319})$/.test(p.numerator)||!/^[1-9][0-9]{0,319}$/.test(p.denominator))return false;
    const expected=exactGradeEvidence(table,BigInt(p.numerator),BigInt(p.denominator));
    return ["initialGrade","periodGrade","finalGrade"].every(k=>grade[k]===expected[k])&&
      Object.keys(p).every(k=>p[k]===expected.exactInitial[k])&&
      grade.exactTransmutation&&Object.keys(grade.exactTransmutation).length===Object.keys(expected.exactTransmutation).length&&Object.keys(expected.exactTransmutation).every(k=>grade.exactTransmutation[k]===expected.exactTransmutation[k]);
  }catch{return false;}
}
module.exports={normalizeAcademicTable,lookupAcademicTable,exactWeightedPercentage,exactGradeEvidence,exactGradeEvidenceMatches};
