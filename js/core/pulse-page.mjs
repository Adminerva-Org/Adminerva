import {loadPublicChannel} from './public-content.mjs?v=20261122-1';
import {loadPublicReleases} from './patch-history.mjs?v=1.4.19';
import {bindDepth,mountExperienceMode} from './experience-world.mjs?v=20261122-2';
const root=document.getElementById('pulse-main'),story=document.getElementById('signal-story'),queue=document.getElementById('signal-queue'),empty=document.getElementById('signal-queue-empty'),tabs=[...document.querySelectorAll('[data-signal-channel]')],name=document.getElementById('signal-channel-name'),indexDisplay=document.getElementById('signal-index'),total=document.getElementById('signal-total'),currentStatus=document.getElementById('signal-current-status'),prev=document.getElementById('signal-prev'),next=document.getElementById('signal-next');
mountExperienceMode({key:'pulse',defaultMode:'full'});bindDepth(root);
const labels={releases:'SHIPPED & VERIFIED','weekly-pulse':'THE FRIDAY PULSE',experiences:'OPEN EXPERIENCES',announcements:'ANNOUNCEMENTS'};
const fallbacks={releases:['No release history available yet.','Open the canonical What’s New page for verified releases.'],'weekly-pulse':['The next weekly story has not been published.','Approved recaps appear here when they are ready.'],experiences:['The next public experience is being prepared.','Use the open Adminerva tools while this channel is quiet.'],announcements:['This channel is quiet.','No reviewed public announcement is currently published.']};
const make=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=String(text);return n;};
const safeHref=value=>/^(?:https:\/\/[^\s]+|[a-z0-9-]+\.html(?:[?#][a-z0-9_=&%#.-]+)?)$/i.test(value||'')?value:'patch-notes.html';
function action(href,text){const a=make('a','avx-story-link',text);a.href=safeHref(href);if(a.href.startsWith('https://')){a.target='_blank';a.rel='noopener noreferrer';}return a;}
function date(value){const time=Date.parse(value);return Number.isFinite(time)?new Date(time).toLocaleDateString('en-PH',{timeZone:'Asia/Manila',month:'short',day:'numeric',year:'numeric'}):'';}
const data={releases:[],experiences:[],'weekly-pulse':[],announcements:[]};let channel='releases',position=0;const errors=new Set();
const pending=new Set(Object.keys(data));
function showStory(){
  const items=data[channel],item=items[position];indexDisplay.textContent=items.length?String(position+1).padStart(2,'0')+' / '+String(items.length).padStart(2,'0'):'00 / 00';total.textContent=String(items.length).padStart(2,'0')+' '+(items.length===1?'ENTRY':'ENTRIES');name.textContent=labels[channel];queue.replaceChildren();
  if(pending.has(channel)){
    indexDisplay.textContent='—';total.textContent='LOADING';empty.hidden=true;
    story.replaceChildren(make('p','avx-kicker','LOADING STREAM'),make('h3',null,'Loading this stream…'));
    currentStatus.textContent='Loading published stories';prev.disabled=next.disabled=true;return;
  }
  if(!item){const fallback=fallbacks[channel];story.replaceChildren(make('p','avx-kicker',errors.has(channel)?'SOURCE TEMPORARILY UNAVAILABLE':'QUIET CHANNEL'),make('h3',null,errors.has(channel)?'This current is unavailable for now.':fallback[0]),make('p','avx-story-summary',errors.has(channel)?'Try again later. Adminerva does not invent replacement activity.':fallback[1]),action(channel==='experiences'?'guest-home.html':'patch-notes.html',channel==='experiences'?'Explore public tools ↗':'Open release history ↗'));empty.hidden=false;empty.textContent=errors.has(channel)?'This source could not be loaded.':'Nothing approved has been published in this channel yet.';currentStatus.textContent='No entries to navigate';prev.disabled=next.disabled=true;return;}
  empty.hidden=true;story.replaceChildren(make('p','avx-kicker',item.kicker),make('h3',null,item.title),make('p','avx-story-summary',item.summary),make('time','avx-story-date',item.date||''),action(item.url,item.action));currentStatus.textContent=(position+1)+' of '+items.length+' selected';prev.disabled=next.disabled=items.length<=1;
  items.forEach((entry,index)=>{const button=make('button','avx-time-entry');button.type='button';button.setAttribute('aria-pressed',String(index===position));button.setAttribute('aria-label','Show '+entry.title);button.append(make('span',null,String(index+1).padStart(2,'0')),make('strong',null,entry.title),make('small',null,entry.date||''));button.addEventListener('click',()=>{position=index;showStory();});queue.append(button);});
}
function setChannel(value){if(!Object.hasOwn(data,value))return;channel=value;position=0;tabs.forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.signalChannel===value)));showStory();}
function step(amount){const n=data[channel].length;if(n<2)return;position=(position+amount+n)%n;showStory();}
tabs.forEach(button=>button.addEventListener('click',()=>setChannel(button.dataset.signalChannel)));prev.addEventListener('click',()=>step(-1));next.addEventListener('click',()=>step(1));
document.querySelector('.avx-time-stage')?.addEventListener('keydown',event=>{if(event.target.closest('input,textarea,select')||!['ArrowLeft','ArrowRight'].includes(event.key))return;event.preventDefault();step(event.key==='ArrowRight'?1:-1);});
async function loadStream(key,load,format){
  try{data[key]=(await load()).slice(0,16).map(format);}
  catch{errors.add(key);}
  finally{
    pending.delete(key);
    if(channel===key)showStory();
  }
}
showStory();
await Promise.all([
  loadStream('releases',()=>loadPublicReleases(),item=>({
    id:item.version,kicker:'PUBLISHED RELEASE / '+item.version,title:item.title,summary:item.summary,
    date:date(item.releasedAt),url:'patch-notes.html?version='+encodeURIComponent(item.version),action:'Open verified release notes ↗'
  })),
  ...[
    ['weekly-pulse',()=>loadPublicChannel('weekly-pulse',{role:'all'})],
    ['experiences',()=>loadPublicChannel('experiences',{role:'all'})],
    ['announcements',()=>loadPublicChannel('announcements',{role:'all'})]
  ].map(([key,load])=>loadStream(key,load,
    item=>({id:item.id,kicker:key==='weekly-pulse'?'APPROVED WEEKLY PULSE':key==='experiences'?'PUBLIC EXPERIENCE':'APPROVED ANNOUNCEMENT',
      title:item.title,summary:item.summary,date:date(item.publishedAt),url:item.url,action:key==='experiences'?'Enter experience ↗':'Open update ↗'})))
]);
