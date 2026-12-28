/** Read-only agenda projection. The existing school schedule and assessment
 * services remain authoritative. Scheduled deadlines are not submission status. */
export const WEEKDAYS=["mon","tue","wed","thu","fri","sat"];
const validTime=value=>typeof value==="string"&&/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(value);
export function projectAgenda(classes,schedules,tasks,now=Date.now()){
 const byId=new Map((classes||[]).filter(row=>row?.offeringId).map(row=>[row.offeringId,row]));
 const meetings=[],seen=new Set();
 for(const schedule of schedules||[]){
  const row=byId.get(schedule?.offeringId);if(!row)continue;
  for(const slot of Array.isArray(schedule.meetings)?schedule.meetings:[]){
   if(!slot||!WEEKDAYS.includes(slot.day)||!validTime(slot.startTime)||!validTime(slot.endTime)||slot.startTime>=slot.endTime)continue;
   const key=JSON.stringify([row.offeringId,slot.day,slot.startTime,slot.endTime,slot.room||""]);if(seen.has(key))continue;seen.add(key);
   meetings.push({row,day:slot.day,startTime:slot.startTime,endTime:slot.endTime,room:typeof slot.room==="string"?slot.room:""});
  }
 }
 meetings.sort((a,b)=>WEEKDAYS.indexOf(a.day)-WEEKDAYS.indexOf(b.day)||a.startTime.localeCompare(b.startTime)||String(a.row.subject||"").localeCompare(String(b.row.subject||"")));
 const deadlines=[],taskIds=new Set();
 for(const task of tasks||[]){
  const row=byId.get(task?.offeringId),due=Number(task?.dueAt);
  if(!row||!task.taskId||taskIds.has(task.taskId)||!Number.isFinite(due)||due<now||["archived","cancelled","closed"].includes(task.lifecycle))continue;
  taskIds.add(task.taskId);deadlines.push({row,taskId:task.taskId,title:task.title||"Assessment",dueAt:due});
 }
 deadlines.sort((a,b)=>a.dueAt-b.dueAt||a.title.localeCompare(b.title));
 return {meetings,deadlines};
}
