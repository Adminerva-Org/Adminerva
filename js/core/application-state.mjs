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

/** Decorative, bounded placeholders for a single caller-owned content region.
 * The caller owns the actual request and outcome. Keep its live status outside
 * this region; cleanup removes only the placeholders created by this call.
 */
export function beginContentLoading(region,{count=3}={}){
  if(!region)return ()=>{};
  const amount=Number.isInteger(count)?Math.min(6,Math.max(1,count)):3;
  const previousBusy=region.getAttribute('aria-busy');
  const placeholders=Array.from({length:amount},()=>{
    const card=region.ownerDocument.createElement('div');
    card.className='av-content-skeleton';
    card.setAttribute('aria-hidden','true');
    for(let i=0;i<3;i++){
      const line=region.ownerDocument.createElement('span');
      line.className='av-content-skeleton-line';
      card.append(line);
    }
    return card;
  });
  region.setAttribute('aria-busy','true');
  region.append(...placeholders);
  let ended=false;
  return ()=>{
    if(ended)return;
    ended=true;
    for(const card of placeholders)card.remove();
    if(previousBusy===null)region.removeAttribute('aria-busy');
    else region.setAttribute('aria-busy',previousBusy);
  };
}
