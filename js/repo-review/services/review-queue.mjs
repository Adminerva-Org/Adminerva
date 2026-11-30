// Small pure helpers shared by the canonical review queue and its regression tests.
export function queueMatches(item,query,mode){
  const needle=String(query||"").trim().toLocaleLowerCase();
  return (!needle||item.search.includes(needle))&&
    (mode==="all"||mode===item.gradeStatus||(mode==="attention"&&item.attention));
}
export function nextUngradedRow(reviewRows,queueRows,studentUid){
  const index=reviewRows.findIndex(row=>row.studentUid===studentUid);
  const statuses=new Map(queueRows.map(item=>[item.row.studentUid,item.gradeStatus]));
  const after=reviewRows.slice(index+1),before=reviewRows.slice(0,Math.max(0,index));
  return [...after,...before].find(row=>statuses.get(row.studentUid)==="ungraded");
}
export function gradeFormFingerprint(values){
  return JSON.stringify(Array.from(values,value=>String(value??"")));
}

// A repository is a review grouping only, not a group membership or score.
export function repositoryQueueGroups(items){
 const groups=new Map();
 for(const item of items){
   const raw=String(item.row?.repository||"").trim().replace(/^https:\/\/github\.com\//i,"").replace(/\/$/,"").replace(/\.git$/i,"");
   const valid=/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(raw)&&raw.split("/").every(part=>part!=="."&&part!=="..");
   const section=String(item.row?.section||"").trim().toLowerCase();
   const key=valid?section+"\u0000"+raw.toLowerCase():"unassigned";
   if(!groups.has(key))groups.set(key,{label:valid?raw:"No verified repository",section:item.row?.section||"",items:[]});
   groups.get(key).items.push(item);
 }
 return [...groups.values()];
}
