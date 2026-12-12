/** Optional verified Home insights, using the existing schoolAssessments callable. */
import {app,auth,db} from './firebase-core.js?v=1.3.0';
import {onAuthStateChanged} from 'https://www.gstatic.com/firebasejs/10.13.0/firebase-auth.js';
import {getFunctions,httpsCallable} from 'https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js';
import {collection,getDocs,orderBy,query,limit} from 'https://www.gstatic.com/firebasejs/10.13.0/firebase-firestore.js';

import {setApplicationState} from './application-state.mjs?v=20261130-1';

const home=document.querySelector('main[data-home-experience="student"],main[data-home-experience="teacher"]');
const nav=document.querySelector('#adminerva-nav');
if(home&&nav){
  const role=home.dataset.homeExperience;
  const hero=home.querySelector('.av-home-hero');
  const summary=document.createElement('section');
  summary.className='av-home-pulse';
  summary.dataset.homeActionSource='';
  summary.setAttribute('aria-label',role==='student'?'Verified learning progress':'Review inbox snapshot');
  summary.hidden=true;
  summary.innerHTML=`<div class="av-pulse-head"><div><h2></h2><p></p></div>
    <button type="button">Refresh summary</button></div>
    <div class="av-pulse-grid">
      <article class="av-pulse-metric"><span></span><strong>—</strong><p></p><div class="av-pulse-track" hidden><span></span></div></article>
      <article class="av-pulse-metric"><span></span><strong>—</strong><p></p></article>
    </div><p class="av-pulse-status" role="status" aria-live="polite">Checking your account…</p>`;
  const progressSlot=home.querySelector('[data-student-home-slot="progress"], [data-home-slot="progress"]');
  if(progressSlot)progressSlot.append(summary);else hero?.after(summary);
  const status=summary.querySelector('.av-pulse-status');
  const setStatus=(state,message)=>setApplicationState(status,state,message);
  setStatus('loading','Checking your account…');
  const metrics=[...summary.querySelectorAll('.av-pulse-metric')];
  const head=summary.querySelector('.av-pulse-head');
  const grid=summary.querySelector('.av-pulse-grid');
  const extraMetrics=[];
  function clearExtraMetrics(){for(const node of extraMetrics.splice(0))node.remove();}
  function addExtraMetric(label,value,description){
    const article=document.createElement('article');article.className='av-pulse-metric';
    for(const [tag,text] of [['span',label],['strong',String(value)],['p',description]]){
      const node=document.createElement(tag);node.textContent=text;article.append(node);
    }
    grid.append(article);extraMetrics.push(article);
  }
  function showWorkload(result,schoolId){
    if(result?.schoolId!==schoolId||result.kind!==role)throw new Error('Workload school context mismatch.');
    const student=role==='student';
    const primary=student?['Open without submission','Past due without submission']:['Submissions without a saved grade','Saved draft grades'];
    if(result.status!=='ready'){
      update(0,primary[0],'Unavailable','Open the source workspace to verify.');
      update(1,primary[1],'Unavailable','Counts are not assumed to be zero.');
      setStatus('attention',result.status==='limit'?'The assessment workload exceeds the current summary capacity. Use Assignments or Review & Grade for the full records.':'The verified workload is unavailable. Use the source workspace and retry.');
      return;
    }
    const counts=result.counts;
    const keys=student?['openUnsubmitted','pastDue','revisionRequested','completed','upcoming','waiting','unknown']:['ungraded','draftGrades','published','revisionRequested','unknown'];
    if(!counts||keys.some(key=>!Number.isSafeInteger(counts[key])||counts[key]<0)||
      !Number.isSafeInteger(result.taskCount)||result.taskCount<0)throw new Error('Invalid workload response.');
    if(student){
      update(0,primary[0],String(counts.openUnsubmitted),'Open assignments with no recorded submission or released result.');
      update(1,primary[1],String(counts.pastDue),'Past the listed deadline without a recorded submission; late policies may still allow work.');
      addExtraMetric('Revision requested',counts.revisionRequested,'Teacher requested another submission version.');
      addExtraMetric('Submitted or released',counts.completed,'A submission or released result is recorded.');
      addExtraMetric('Upcoming',counts.upcoming,'Not open yet.');
      addExtraMetric('Waiting or closed',counts.waiting,'Check the teacher-controlled assignment window.');
    }else{
      update(0,primary[0],String(counts.ungraded),'Current verified submitted evidence without a saved grade.');
      update(1,primary[1],String(counts.draftGrades),'Saved drafts require review or release; not necessarily eligible to publish.');
      addExtraMetric('Published results',counts.published,'Published grades matching the current submission version.');
      addExtraMetric('Revision requested',counts.revisionRequested,'Returned work awaiting a new version.');
    }
    if(counts.unknown)addExtraMetric('Needs verification',counts.unknown,'Conflicting or incomplete record bindings. Check the source workspace.');
    const deadline=student&&Number.isFinite(result.nextDeadline)&&result.nextDeadline>Date.now()?
      ' Next listed deadline: '+new Date(result.nextDeadline).toLocaleString()+'.':'';
    const checked=Number.isFinite(result.asOf)&&result.asOf>0?' Checked '+new Date(result.asOf).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'})+'.':'';
    setStatus(counts.unknown?'attention':'ready',
      'Based on '+result.taskCount+' '+(student?'published assignments':'currently assigned deployments')+'.'+
      (counts.unknown?' Some records need verification; counts exclude those records.':'')+deadline+checked);
  }
  const update=(index,label,value,description)=>{
    const element=metrics[index];
    element.querySelector('span').textContent=label;
    element.querySelector('strong').textContent=value;
    element.querySelector('p').textContent=description;
  };
  const functions=getFunctions(app,'asia-southeast1'),schoolsApi=httpsCallable(functions,'tenantSchools'),assessmentApi=httpsCallable(functions,'schoolAssessments');
  const links=document.createElement('div');links.className='flex flex-wrap gap-3 mt-3';summary.append(links);
  function shortcuts(entries){links.replaceChildren();for(const [label,href] of entries){const a=document.createElement('a');a.className='av-primary-button text-sm';a.textContent=label;const schoolId=verifiedContext()?.schoolId;if(schoolId){const url=new URL(href,location.href);url.searchParams.set('schoolId',schoolId);a.href=url.href;}else a.href=href;links.append(a);}}
  let loading=false,readyUid='',readyContext='',generation=0,lastLoaded=0;
  const verifiedContext=()=>{
    const uid=auth.currentUser?.uid||'',actualRole=nav.dataset.verifiedRole||'',schoolId=nav.dataset.verifiedSchoolId||'';
    const correct=role==='student'?actualRole==='student':actualRole==='teacher'||actualRole==='superadmin';
    if(!uid||nav.dataset.verifiedAccountUid!==uid||!correct||nav.dataset.platformViewSchool)return null;
    return {uid,role:actualRole,schoolId,key:JSON.stringify([uid,actualRole,schoolId])};
  };
  const bindSource=context=>{
    if(context){summary.dataset.homeActionSourceUid=context.uid;summary.dataset.homeActionSourceSchool=context.schoolId;summary.dataset.homeActionSourceRole=context.role;}
    else{delete summary.dataset.homeActionSourceUid;delete summary.dataset.homeActionSourceSchool;delete summary.dataset.homeActionSourceRole;}
    document.dispatchEvent(new Event('adminerva:action-source-changed'));
  };
  const invalidate=()=>{generation++;loading=false;readyUid='';readyContext='';lastLoaded=0;summary.hidden=true;links.replaceChildren();bindSource(null);};
  const load=async(force=false)=>{
    const user=auth.currentUser,context=verifiedContext();
    if(!context){if(readyContext)invalidate();return;}
    if(readyContext&&readyContext!==context.key)invalidate();
    if(loading||(!force&&readyContext===context.key&&Date.now()-lastLoaded<120000))return;
    readyUid=user.uid;readyContext=context.key;loading=true;
    const token=++generation;
    links.replaceChildren();clearExtraMetrics();
    const current=()=>verifiedContext()?.key===context.key&&token===generation;
    summary.hidden=false;
    head.querySelector('h2').textContent=role==='student'?'Your verified practice progress':'Recent evidence snapshot';
    head.querySelector('p').textContent=role==='student'?
      'Based on missions saved to your student account.':'A quick view of recent inbox records, not a replacement for Review & Grade.';
    setStatus('loading','Loading verified information…');
    summary.querySelector('button').disabled=true;
    summary.setAttribute('aria-busy','true');
    const track=metrics[0].querySelector('.av-pulse-track');
    // A previous account/refresh value is not the current verified result.
    track.hidden=true;
    update(0,role==='student'?'Missions completed':'Awaiting inspection','—','Reading verified records…');
    update(1,role==='student'?'Completed courses':'Approved evidence','—','Reading verified records…');
    bindSource(context);
    try{
      const preferred=context.schoolId||null;
      const schoolPayload=(await schoolsApi({preferredSchoolId:preferred})).data;
      if(!current())return;
      const schools=schoolPayload.schools||[],choices=schools.filter(s=>Array.isArray(s.roles)&&s.roles.includes(role));
      const school=preferred?choices.find(s=>s.schoolId===preferred):null;
      if((preferred||schools.length||nav.dataset.v4OnlyTeacher==='true'||nav.dataset.v4OnlyStudent==='true')&&!school){
        head.querySelector('h2').textContent='Your school workspace';
        head.querySelector('p').textContent='Select an active school using your account menu.';
        update(0,'Assignments','—','School selection required.');update(1,'Learning and teaching','—','Choose your verified school first.');
        track.hidden=true;setStatus('attention','No school results have been combined.');return;
      }
      if(school){
        let result,workloadSupported=true;
        try{
          result=(await assessmentApi({schoolId:school.schoolId,action:role==='student'?'home_student_workload':'home_teacher_workload'})).data;
        }catch(error){
          if(!current())return;
          // Frontend may be released before the callable update. Keep the
          // older window/inventory summary rather than invent pending counts.
          if(String(error?.code||'').replace(/^functions\//,'')!=='invalid-argument')throw error;
          workloadSupported=false;
          result=(await assessmentApi({schoolId:school.schoolId,action:role==='student'?'list_student':'list_teacher',...(role==='student'?{includeChoiceQuestions:false}:{})})).data;
        }
        if(!current())return;
        head.querySelector('h2').textContent=role==='student'?'Your learning workspace':'Your teaching workspace';
        head.querySelector('p').textContent=school.name||school.schoolId;
        track.hidden=true;
        if(workloadSupported){
          showWorkload(result,school.schoolId);
          shortcuts(role==='student'?[['Assignments','student-assessments.html'],['Classroom','student-classroom.html'],['My Grades','school-student-grades.html']]:[['Review & Grade','school-gradebook.html?view=review'],['Class Record','class-record.html']]);
          return;
        }
        if(role==='student'){
          if(!Array.isArray(result.assignments))throw new Error('Assignment summary unavailable.');
          const tasks=result.assignments,open=tasks.filter(t=>t.windowStatus==='open'),upcoming=tasks.filter(t=>t.windowStatus==='upcoming');
          update(0,'Open assignments',String(open.length),'Currently open, including any already submitted.');
          update(1,'Upcoming assignments',String(upcoming.length),'Scheduled to open later.');
          shortcuts([['Assignments','student-assessments.html'],['Classroom','student-classroom.html'],['My Grades','school-student-grades.html']]);
          setStatus('ready','School assignment windows loaded. Check Assignments for individual submission status and deadlines.');
        }else{
          if(!Array.isArray(result.assessments))throw new Error('Teaching summary unavailable.');
          const tasks=result.assessments,deployed=tasks.filter(t=>t.status==='deployed'&&!['archived','cancelled'].includes(t.lifecycle));
          update(0,'Deployed assessments',String(deployed.length),'Your school assessments available for review.');
          update(1,'Other assessments',String(tasks.length-deployed.length),'Not currently deployed.');
          shortcuts([['Assessment Studio','assessment-studio.html'],['Review & Grade','school-gradebook.html'],['Class Record','class-record.html']]);
          setStatus('ready','Verified school assessment inventory loaded. Open Review & Grade for submission and publication status.');
        }
        return;
      }
      head.querySelector('p').textContent=role==='student'?'Existing account practice records (legacy storage).':'Recent legacy evidence records; not school-wide totals.';
      if(role==='student'){
        const [{COURSES},snapshot]=await Promise.all([
          import('../student/practice-courses.mjs?v=1.3.0'),
          getDocs(collection(db,'practice_verified_progress',user.uid,'courses'))
        ]);
        if(!current())return;
        const courses=new Map(COURSES.map(course=>[course.id,course]));
        let done=0,finished=0;
        const total=COURSES.reduce((sum,course)=>sum+course.missions.length,0);
        snapshot.docs.forEach(record=>{
          const course=courses.get(record.id);
          if(!course)return;
          const valid=new Set(course.missions.map(mission=>mission.id));
          const completed=new Set((Array.isArray(record.data().completed)?record.data().completed:[])
            .filter(id=>valid.has(id)));
          done+=completed.size;
          if(course.missions.length>0&&completed.size===course.missions.length)finished++;
        });
        update(0,'Missions completed',done+' / '+total,'Saved practice progress across available missions.');
        update(1,'Completed courses',finished+' / '+COURSES.length,'Open Practice Lab to continue a course.');
        track.hidden=false;
        track.style.setProperty('--av-progress',(total?Math.min(100,Math.round(done*100/total)):0)+'%');
        setStatus('ready','Verified account progress loaded. Continue in Practice Lab.');
      }else{
        // Same bounded and authorized inbox sources used by submissions.mjs.
        const [v2,legacy]=await Promise.all([
          getDocs(query(collection(db,'assessment_evidence'),orderBy('updatedAt','desc'),limit(100))),
          getDocs(query(collection(db,'student_submissions'),orderBy('submittedAt','desc'),limit(100)))
        ]);
        if(!current())return;
        const records=new Map();
        const key=(data,id)=>String(data.studentId||id)+'::'+String(data.assessmentId||data.taskId||id);
        // Prefer newer V2 evidence state if a legacy receipt also exists.
        for(const document of legacy.docs)records.set(key(document.data(),document.id),document.data());
        for(const document of v2.docs)records.set(key(document.data(),document.id),document.data());
        const values=[...records.values()];
        const pending=values.filter(data=>['submitted','needs_review'].includes(String(data.status||'submitted').toLowerCase())).length;
        const approved=values.filter(data=>String(data.status||'').toLowerCase()==='approved').length;
        const reopened=values.filter(data=>String(data.status||'').toLowerCase()==='reopened').length;
        update(0,'Awaiting inspection',String(pending),'Recent submitted or flagged evidence to inspect.');
        update(1,'Approved evidence',String(approved),'Recent approved items may be ready for grading.');
        setStatus('ready','Recent records only (up to 100 per source). '+reopened+' returned for revision. Open Review & Grade for authoritative status.');
      }
    }catch{
      if(!current())return;
      clearExtraMetrics();
      update(0,role==='student'?'Missions completed':'Awaiting inspection','Unavailable','Could not access the saved records.');
      update(1,role==='student'?'Completed courses':'Approved evidence','Unavailable','Use the full workspace to retry.');
      setStatus('error','Summary is unavailable. Your projects, assessments and existing data are unchanged.');
    }finally{
      if(token===generation){
        loading=false;lastLoaded=Date.now();summary.removeAttribute('aria-busy');summary.querySelector('button').disabled=false;
        if(!current())invalidate();
      }
    }
  };
  // A home snapshot is optional. Let the dashboard/navigation become usable
  // before requesting up to two large evidence windows on teacher accounts.
  let idleSummaryTimer=null;
  function scheduleLoad(force=false){
    if(idleSummaryTimer){clearTimeout(idleSummaryTimer);idleSummaryTimer=null;}
    if(readyContext&&verifiedContext()?.key!==readyContext)invalidate();
    if(force){void load(true);return;}
    if(document.hidden||home.hidden)return;
    idleSummaryTimer=setTimeout(()=>{
      idleSummaryTimer=null;
      if(document.hidden||home.hidden)return;
      void load();
    },role==='teacher'?650:120);
  }
  summary.querySelector('button').addEventListener('click',()=>scheduleLoad(true));
  document.addEventListener('adminerva:role-ready',()=>scheduleLoad());
  document.addEventListener("adminerva:student-home-visible",()=>scheduleLoad());
  onAuthStateChanged(auth,user=>{
    if(!user||readyUid&&readyUid!==user.uid)invalidate();
    scheduleLoad();
  });
  document.addEventListener('adminerva:context-changed',()=>{invalidate();scheduleLoad();});
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)scheduleLoad();});
  scheduleLoad();
}
