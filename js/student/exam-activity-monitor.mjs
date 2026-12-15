/** Dormant browser observer prototype. A caller must supply a verified current
 * session guard; this does not establish server authority or permission. */
export function createExamActivityObserver({
 documentTarget=globalThis.document,windowTarget=globalThis.window,
 emit,now=()=>Date.now(),scopeCurrent=()=>false
}={}){
 if(!documentTarget||!windowTarget||typeof emit!=="function"||typeof scopeCurrent!=="function")
  throw TypeError("A browser context, current-session guard and event recipient are required.");
 let session=null;
 const removers=[];
 function current(binding){
  try{return scopeCurrent({...binding})===true;}catch{return false;}
 }
 function detach(){
  while(removers.length){try{removers.pop()();}catch{/* Continue cleanup. */}}
 }
 function deliver(binding,kind){
  try{
   const result=emit({taskId:binding.taskId,sessionEpoch:binding.sessionEpoch,source:"browser",kind,clientAt:now()});
   if(result&&typeof result.catch==="function")result.catch(()=>{});
  }catch{/* Activity reporting must not interrupt exam code or saving. */}
 }
 function report(kind){
  if(!session)return;
  if(!current(session)){stop(false);return;}
  deliver(session,kind);
 }
 function listen(target,name,fn){
  target.addEventListener(name,fn);
  removers.push(()=>target.removeEventListener(name,fn));
 }
 function stop(reportStop=true){
  const binding=session;session=null;
  detach();
  if(binding&&reportStop===true&&current(binding))deliver(binding,"exam_stopped");
 }
 function refreshScope(){
  if(session&&!current(session))stop(false);
  return Boolean(session);
 }
 function start({taskId,sessionEpoch,monitoringEnabled=false,noticeAcknowledged=false}={}){
  if(session)throw Error("Exam observation is already active.");
  if(monitoringEnabled!==true||noticeAcknowledged!==true)
   throw Error("A school monitoring policy and visible notice acknowledgement are required.");
  if(typeof taskId!=="string"||!/^[A-Za-z0-9_-]{1,128}$/.test(taskId)||
   !Number.isSafeInteger(sessionEpoch)||sessionEpoch<1)throw TypeError("Invalid exam binding.");
  const binding={taskId,sessionEpoch};
  if(!current(binding))throw Error("The current examination session could not be verified.");
  session=binding;
  try{
   listen(documentTarget,"visibilitychange",()=>report(documentTarget.hidden?"page_hidden":"page_visible"));
   listen(windowTarget,"focus",()=>report("window_focused"));
   listen(windowTarget,"blur",()=>report("window_blurred"));
   listen(windowTarget,"online",()=>report("network_online"));
   listen(windowTarget,"offline",()=>report("network_offline"));
   listen(windowTarget,"pagehide",()=>stop());
  }catch(error){stop(false);throw error;}
  report("exam_started");
  // An earlier start's cleanup must never stop a later session.
  return ()=>{if(session===binding)stop();};
 }
 return {start,stop:()=>stop(),refreshScope,get active(){return Boolean(session);}};
}
