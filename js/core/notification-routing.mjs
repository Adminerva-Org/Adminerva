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
// Classroom anchors and exact assessment IDs are the only new hash routes.
const identifier=/^[A-Za-z0-9_-]{1,160}$/;
const schoolIdentifier=/^[a-z][a-z0-9-]{1,63}$/;
export function notificationTarget(value) {
  const raw=String(value||'');
  // Exact generic platform route only; never carry an incident or school ID in the inbox.
  if(raw==='platform-operations.html')return raw;
  const match=raw.match(/^([a-z-]+\.html)(?:\?([A-Za-z0-9%_.=&-]+))?(?:#([A-Za-z0-9_-]{1,160}))?$/);
  if(!match || !PAGES.has(match[1]))return 'issues.html';
  const [,page,query,hash]=match;
  // Ambiguous identity selectors must not travel to a private destination.
  // Preserve the exact valid route; the target page still verifies admission.
  const params=new URLSearchParams(query||"");
  for(const key of ["schoolId","offeringId","assessmentId","personId","studentId"]){
    if(params.getAll(key).length>1)return 'issues.html';
  }
  if(hash&&!(page==='student-assessments.html'||(['student-subject.html','teacher-classroom.html'].includes(page)&&hash==='class-stream')))return 'issues.html';
  return raw;
}
/** Project existing school notice metadata into a local destination. Never
 * treat a school ID or task ID as authorization; target pages reverify access. */
export function savedNotificationTarget(item={}) {
  const target=notificationTarget(item.target);
  if(!schoolIdentifier.test(String(item.schoolId||'')))return target;
  const schoolId=String(item.schoolId);
  if(target==='student-assessments.html'&&['assessment','grade','submission'].includes(item.type)&&identifier.test(String(item.sourceId||'')))
    return 'student-assessments.html?schoolId='+encodeURIComponent(schoolId)+'#'+encodeURIComponent(item.sourceId);
  if(/^student-subject\.html\?offeringId=[A-Za-z0-9_-]{1,160}(?:#class-stream)?$/.test(target)){
    const [base]=target.split('#');
    return base+'&schoolId='+encodeURIComponent(schoolId)+'#class-stream';
  }
  if(/^teacher-classroom\.html\?offeringId=[A-Za-z0-9_-]{1,160}(?:#class-stream)?$/.test(target)){
    const [base]=target.split('#');
    return base+'&schoolId='+encodeURIComponent(schoolId)+'#class-stream';
  }
  return target;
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
