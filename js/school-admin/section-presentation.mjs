// Section presentation and new-record suggestions only. Never re-key a saved section.
const token=value=>String(value||"").normalize("NFKD").replace(/[^A-Za-z0-9]+/g," ").trim().split(/\s+/).filter(Boolean).map(word=>word[0].toUpperCase()+word.slice(1)).join("");
function shortHash(value){
  let hash=2166136261;
  for(const char of String(value)){hash^=char.codePointAt(0);hash=Math.imul(hash,16777619);}
  return (hash>>>0).toString(36);
}
export function suggestedSectionId({programId,programCode,levelCode,name},existing=[]){
  if(!programId||!levelCode||!String(name||"").trim())return "";
  const prefix=token(programCode).toLowerCase().slice(0,8)+"_"+token(levelCode).toLowerCase().slice(0,8)+"_";
  const label=token(name),base=prefix+label.slice(0,24);
  const occupied=new Set(existing.map(item=>item.id));
  if(label&&label.length<=24&&!occupied.has(base))return base;
  const suffix=shortHash(JSON.stringify([programId,levelCode,String(name).trim()]));
  const stem=prefix+(label.slice(0,16)||"section")+"_"+suffix;
  if(!occupied.has(stem))return stem;
  // Existing backend transaction still refuses concurrent collisions.
  for(let i=2;i<=201;i++){const candidate=stem+"_"+i;if(!occupied.has(candidate))return candidate;}
  return "";
}
export function filterSections(records,{division="",query="",programName=id=>id,levelName=(_id,grade)=>grade}={}){
  const needle=query.trim().toLocaleLowerCase();
  return records.filter(item=>(!division||item.programId===division)&&
    (!needle||[item.name,item.id,item.pathway,programName(item.programId),levelName(item.programId,item.gradeLevel)].join(" ").toLocaleLowerCase().includes(needle)))
    .sort((a,b)=>String(programName(a.programId)).localeCompare(String(programName(b.programId)))||
      String(a.gradeLevel||"").localeCompare(String(b.gradeLevel||""),undefined,{numeric:true})||
      String(a.name||a.id).localeCompare(String(b.name||b.id)));
}
// Optional labels, not curriculum assignments, eligibility rules, or institutional defaults.
export const SHS_LABEL_GROUPS=[
  ["Legacy SHS",["STEM","ABM","HUMSS","GAS","TVL-ICT","TVL-Home Economics","TVL-Industrial Arts","TVL-Agri-Fishery Arts","Arts and Design","Sports"]],
  ["Strengthened SHS — Academic",["Academic - STEM","Academic - Business and Entrepreneurship","Academic - Arts, Social Sciences, and Humanities","Academic - Sports, Health, and Wellness","Academic - Field Experience"]],
  ["Strengthened SHS — TechPro",["TechPro - ICT Support and Computer Programming Technologies","TechPro - Industrial Technologies","TechPro - Hospitality and Tourism","TechPro - Automotive and Small Engine Technologies","TechPro - Construction and Building Technologies","TechPro - Creative Arts and Design Technologies","TechPro - Aesthetic, Wellness, and Human Care","TechPro - Agri-Fishery Business and Food Innovation","TechPro - Artisany and Creative Enterprise","TechPro - Maritime Transport"]]
];
export function mountPathwaySuggestions(select,input){
  select.replaceChildren(new Option("Choose a suggested label (optional)",""));
  for(const [title,labels] of SHS_LABEL_GROUPS){
    const group=document.createElement("optgroup");group.label=title;
    for(const label of labels)group.append(new Option(label,label));
    select.append(group);
  }
  select.addEventListener("change",()=>{
    if(select.value){input.value=select.value;input.dispatchEvent(new Event("input",{bubbles:true}));}
    select.value="";
  });
}
export function appendSectionDetails(parent,id){
  const details=document.createElement("details"),summary=document.createElement("summary"),code=document.createElement("code");
  details.className="academic-section-details";summary.textContent="System ID";code.textContent=id;
  details.append(summary,code);parent.append(details);
}
