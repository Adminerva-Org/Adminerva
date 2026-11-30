/** Presentation only. Callers supply state from their own authoritative workflow.
 * Never infer a successful save, submission, connection, or completion here.
 */
const supportedStates=new Set(['loading','empty','ready','attention','error','saving','saved','offline','maintenance']);
export function setApplicationState(element,state,message){
  if(!supportedStates.has(state))throw new RangeError('Unknown application state');
  if(!element)return;
  element.dataset.avState=state;
  element.textContent=message;
}
export function editorialAvailability(results,hasEntries){
  const failed=results.filter(result=>result.status==='rejected').length;
  if(failed===results.length)return 'error';
  if(failed)return 'attention';
  return hasEntries?'ready':'empty';
}
