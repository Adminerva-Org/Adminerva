/** Presentation-only matching of destinations supplied by the current view.
 * Never discovers routes or decides authorization.
 */
export function workspaceQueryTerms(query){
  return String(query??'').normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().trim().split(/\s+/).filter(Boolean);
}
export function matchesWorkspaceQuery(text,terms){
  const haystack=String(text??'').normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase();
  return terms.every(term=>haystack.includes(term));
}
export function workspaceResultMessage(count,{total=count,query=false}={}){
  if(!count)return query?'No matching tools. Try another search or clear it.':'No tools are currently available.';
  const label=count===1?'tool':'tools';
  return total>count?('Showing '+count+' of '+total+' matching tools. Refine your search to see more.'):(count+(query?' matching ':' available ')+label+'.');
}
