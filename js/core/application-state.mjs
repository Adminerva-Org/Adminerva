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

const activeContentLoads=new WeakMap();

/** Decorative placeholders for a caller-owned region. Overlapping requests
 * share one bounded group until the last finishes. Status belongs outside.
 */
export function beginContentLoading(region,{count=3}={}){
  if(!region)return ()=>{};
  let job=activeContentLoads.get(region);
  if(!job){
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
    job={previousBusy,placeholders,pending:0};
    activeContentLoads.set(region,job);
    region.setAttribute('aria-busy','true');
    region.append(...placeholders);
  }
  job.pending++;
  let ended=false;
  return ()=>{
    if(ended)return;
    ended=true;
    if(--job.pending>0)return;
    activeContentLoads.delete(region);
    for(const card of job.placeholders)card.remove();
    if(job.previousBusy===null)region.removeAttribute('aria-busy');
    else region.setAttribute('aria-busy',job.previousBusy);
  };
}
