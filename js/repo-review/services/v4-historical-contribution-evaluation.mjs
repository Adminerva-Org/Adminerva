/** Bridge the existing adaptive verified-evidence engine to canonical V4 suggestions.
 * No retrieval, grade writes or publication. Approved patches only, pinned files as context.
 */
import {parseSuggestedRubric} from "./v2-grading-assistant.mjs?v=20261207-ui-stability";
import {GENERAL_EXTERNAL_RESPONSE_FORMAT} from "../../assessment/general-external-evaluation.mjs?v=20261207-ui-stability";

export function historicalApprovedEvaluationInput({task,snapshot,checkingInstructions=""}={}){
  if(!task?.legacyCompatibility||task.submissionSource!=="github"||task.historicalRubricMode==="scalar_manual"||
     snapshot?.contributionBasis!=="historical_approved_contributions")return null;
  const criteria=(task.rubric||[]).map(row=>({name:String(row.name||""),maxScore:Number(row.points)}));
  if(!criteria.length||criteria.some(row=>!row.name||!Number.isFinite(row.maxScore)||row.maxScore<=0)||
     Math.abs(criteria.reduce((sum,row)=>sum+row.maxScore,0)-Number(task.maxScore))>0.000001)
    throw Error("Original rubric does not reconcile with the maximum.");
  const selected=new Set(snapshot.selectedCommitShas||[]),checkpoint=snapshot.checkpointSha;
  if(!/^[a-f0-9]{40}$/i.test(checkpoint||"")||!selected.size||
     (snapshot.commits||[]).some(commit=>!selected.has(commit.sha)))
    throw Error("The approved contribution set does not match the frozen source.");
  const patches=(snapshot.commits||[]).flatMap(commit=>(commit.files||[]).map(file=>({
    sha:commit.sha,path:file.path,patch:String(file.patch||""),primary:true,
    mergeContext:file.mergeContext===true,diffIncomplete:file.diffIncomplete===true,
    substantive:file.substantive===true&&!file.mergeContext&&!file.diffIncomplete&&Boolean(file.patch)
  })));
  if(!patches.some(patch=>patch.substantive))throw Error("No complete verified substantive patch is available. Inspect this learner individually.");
  const files=[...(snapshot.pinnedSource||[]),...(snapshot.dependencyContext||[])].map(file=>{
    if(file.checkpointSha!==checkpoint)throw Error("Project source is outside the approved checkpoint.");
    return {path:file.path,text:String(file.content||""),primary:false,studentChanged:false,binary:false};
  });
  const limitations=[...(snapshot.limitations||[]),...(snapshot.androidStaticInspection?.limitations||[])].map(String);
  const observations=(snapshot.androidStaticInspection?.findings||[]).map(item=>item.path+": "+item.detail);
  return {
    assessment:{evaluationProfile:"historical_v4",maxScore:Number(task.maxScore),
      taskContext:[task.instructions||task.description||"",checkingInstructions?"Original teacher checking guidance:\n"+checkingInstructions:""].filter(Boolean).join("\n\n"),
      evalCriteria:String(task.rubricText||criteria.map(row=>row.name+" | "+row.maxScore).join("\n"))},
    criteria,evidence:{checkpointSha:checkpoint,patches,files,analysis:{summary:[...observations,...limitations].join("\n")}},
    contributionScope:(snapshot.teacherRecovered?"Teacher-recovered original approved evidence; no student submission receipt. ":"")+"Only supplied verified non-merge changes can earn individual contribution credit; project files are context.",
    limitations
  };
}

export function historicalApprovedEvaluationResponse(parsed,input){
  if(!input||!Array.isArray(parsed?.criteria)||parsed.criteria.some(item=>
     typeof item?.pendingPoints!=="number"||!Number.isFinite(item.pendingPoints)||
     (item.score!==null&&(typeof item.score!=="number"||!Number.isFinite(item.score)))))
    throw Error("Every verified contribution criterion requires explicit numerical or unresolved points.");
  const reviewed=parseSuggestedRubric(parsed,input.criteria,input.assessment.maxScore,input.evidence);
  return {format:GENERAL_EXTERNAL_RESPONSE_FORMAT,
    criteria:reviewed.criteria.map(row=>({name:row.name,maximumPoints:row.maxScore,
      awardedPoints:row.score===null?0:row.score,pendingPoints:row.pendingPoints,
      comment:(row.reviewAction||row.rationale).slice(0,1000),
      rationale:(row.rationale+(row.evidence.length?" | Verified references: "+row.evidence.map(ref=>ref.sha+" "+ref.path).join("; "):"")).slice(0,1500),
      confidence:row.confidence})),
    feedback:reviewed.feedback.slice(0,5000),
    limitations:[reviewed.limitations,...input.limitations].filter(Boolean).join(" ").slice(0,3000)};
}
