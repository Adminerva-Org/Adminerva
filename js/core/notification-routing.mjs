/**
 * Only open an Adminerva-owned page when following a notification.
 * Event bodies, URLs and report titles are untrusted strings.
 */
const PAGES = new Set([
  'issues.html', 'student-assessments.html', 'gradebook.html',
  'repofetch.html', 'submissions.html', 'student-dashboard.html', 'patch-notes.html',
  'assessment-evidence-review.html', 'teacher-assessment-library.html',
  'reclaim-inbox.html', 'people-access.html', 'student-playground.html',
  'school-gradebook.html', 'student-subject.html', 'teacher-classroom.html', 'school-announcements.html', 'platform-announcements.html'
]);
export function notificationTarget(value) {
  const raw=String(value||'');
  const match=raw.match(/^([a-z-]+\.html)(?:\?([A-Za-z0-9%_.=&-]+))?$/);
  if(!match || !PAGES.has(match[1]))return 'issues.html';
  return raw;
}
export function previewDestination(type) {
  switch(type) {
    case 'grading': return 'repofetch.html';
    case 'submission': return 'submissions.html';
    case 'grade': return 'student-assessments.html';
    default: return 'issues.html';
  }
}

/** In-app routing receipt, not a school authorization grant. Native push and
 * external app links must not call this with an unverified notification. */
function routeContext({uid,authUid,epoch,contextEpoch,href,roleReady,native}={}){
  if(typeof uid!=="string"||!uid||uid!==authUid||roleReady!==true||typeof href!=="string")return null;
  let client="browser";
  if(native!=null){
    if(!["desktop","android","ios"].includes(native.kind)||native.protocol!==1||
       !["restricted-pilot","release"].includes(native.channel))return null;
    if(native.kind!=="desktop"&&native.accountUid!==uid)return null;
    if(native.accountUid!=null&&native.accountUid!==uid)return null;
    client=native.kind+":"+native.channel;
  }
  return {uid,epoch,contextEpoch,href,client};
}
export function captureNotificationRoute(value,context){
  const scope=routeContext(context);
  return scope?Object.freeze({...scope,target:notificationTarget(value)}):null;
}
export function notificationRouteCurrent(receipt,context){
  const scope=routeContext(context);
  return Boolean(receipt&&scope&&Object.keys(scope).every(key=>scope[key]===receipt[key]));
}
