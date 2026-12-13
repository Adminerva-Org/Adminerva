/** Live institutional notices are never copied into persistent notification history. */
const ID=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const SCHOOL=/^[a-z][a-z0-9-]{1,63}$/;
export function announcementNotificationRows(feed,{scope,schoolId,receivedAt,now=Date.now(),maxAge=300000}){
  if(!feed||feed.scope!==scope||!["school","platform"].includes(scope)||!Number.isFinite(feed.serverNow)||
    !Number.isFinite(receivedAt)||now<receivedAt||now-receivedAt>=maxAge)return [];
  if(scope==="school"&&(!SCHOOL.test(schoolId||"")||feed.schoolId!==schoolId))return [];
  if(scope==="platform"&&feed.schoolId!==null)return [];
  const serverNow=feed.serverNow+(now-receivedAt),seen=new Set();
  return (Array.isArray(feed.items)?feed.items:[]).slice(0,30).flatMap(item=>{
    if(!ID.test(item?.announcementId||"")||typeof item.title!=="string"||!item.title.trim()||
      !Number.isFinite(item.publishedAt)||item.publishedAt>serverNow||
      (item.expiresAt!=null&&(!Number.isFinite(item.expiresAt)||item.expiresAt<=serverNow)))return [];
    const key="institutional-announcement:"+scope+":"+(scope==="school"?schoolId+":":"")+item.announcementId;
    if(seen.has(key))return [];seen.add(key);
    const target=scope==="school"?"school-announcements.html?schoolId="+encodeURIComponent(schoolId)+"&notice="+encodeURIComponent(item.announcementId):
      "platform-announcements.html?notice="+encodeURIComponent(item.announcementId);
    return [{key,type:"announcement",title:item.title.slice(0,160),body:scope==="school"?"School announcement":"Platform announcement",
      at:item.publishedAt,target,liveAnnouncement:true,saved:false}];
  });
}
export const isInstitutionalKey=key=>typeof key==="string"&&key.startsWith("institutional-announcement:");
