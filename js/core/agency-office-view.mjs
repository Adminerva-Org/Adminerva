// Presentation state derives only from saved task/lease/receipt observations.
const terminal=new Set(["approved","rejected","cancelled"]);
export function leaseState(w,time){
 if(!w)return "none";
 if(w.state==="paired"&&time>=w.expiresAt||w.state==="claimed"&&time>=w.runDeadline)return "expired";
 return w.state;
}
export function taskActivity(task,rows,time,paused=false,scheduled=[]){
 const w=task.worker,lease=leaseState(w,time);
 const state=(key,label,detail,at=null)=>({key,label,detail,at});
 if(task.status==="review")return state("review","Needs decision","Deliverable ready for executive review",w?.completedAt);
 if(task.status==="approved")return state("done","Approved","Executive accepted the deliverable",w?.completedAt);
 if(task.status==="rejected"||task.status==="cancelled")return state("closed",task.status,"Assignment closed");
 if(task.status==="blocked")return state("blocked","Blocked",String(task.blocker?.reason||"Needs attention").replaceAll("_"," "));
 if(task.status==="deferred")return state("waiting","Deferred","Waiting for executive action");
 if(task.status==="handed_off"){
   if(lease==="expired")return state("blocked","Lease expired","Check external session before retrying",w?.runDeadline||w?.expiresAt);
   if(w?.receipt&&w.receipt.outcome!=="completed"&&w.kind==="plan_review")return state("blocked","Review stopped",String(w.receipt.outcome).replaceAll("_"," "),w.completedAt);
   if(lease==="revoked")return state("blocked","Credential revoked","No new work can start",w.revokedAt);
   if(lease==="claimed"){
     if(w.kind!=="plan_review")return state("preflight","Local check","Repository preflight or workspace preparation",w.claimedAt);
     if(!w.reviewStartedAt)return state("claimed","Worker claimed","Waiting for start authorization",w.claimedAt);
     const phases={request_initiated:["Request initiated","Worker initiated the provider request"],response_open:["Response open","Worker received the provider stream"],output_received:["Receiving output","Worker received response text"]};
     const phase=phases[w.phase];
     return state(phase?"active":"claimed",phase?.[0]||"Start authorized",phase?.[1]||"Provider response not yet observed",w.phaseAt||w.reviewStartedAt);
   }
   if(lease==="paired")return state("prepared","Waiting for worker",w.delivery==="runner_waiting"?"Queued on connected worker":"Credential prepared",w.pairedAt);
   return state("prepared","Handoff prepared","Awaiting execution or imported result",w?.completedAt);
 }
 const deps=(task.dependencies||[]).map(id=>rows.find(t=>t.id===id));
 if(deps.some(t=>t?.status!=="approved"))return state("waiting","Waiting for prerequisite","An earlier assignment needs approval");
 if(paused)return state("waiting","Paused","New handoffs are paused");
 if(scheduled.includes(task.id))return state("scheduled","Scheduled","Authorized in the current wave; waiting for the worker");
 return state("queued","Ready","Available to start");
}
export function roleActivity(role,rows,time,paused,scheduled=[]){
 const assigned=rows.filter(t=>t.role===role),open=assigned.filter(t=>!terminal.has(t.status));
 const order=["active","claimed","preflight","blocked","review","prepared","scheduled","queued","waiting","done","closed"];
 const choices=(open.length?open:assigned).map(task=>({task,...taskActivity(task,rows,time,paused,scheduled)})).sort((a,b)=>order.indexOf(a.key)-order.indexOf(b.key));
 return {...(choices[0]||{key:"idle",label:"Idle",detail:"No recorded assignments",task:null,at:null}),open:open.length,done:assigned.filter(t=>t.status==="approved").length};
}
// Safe Markdown subset: never parse HTML, links, images or scripts.
function inline(parent,source){
 const pattern=/(\*\*[^*\n]+\*\*|\x60[^\x60]+\x60|\*[^*\n]+\*)/g;let from=0;
 for(const m of source.matchAll(pattern)){
   parent.append(document.createTextNode(source.slice(from,m.index)));
   const token=m[0],node=document.createElement(token.startsWith("**")?"strong":token.charCodeAt(0)===96?"code":"em");
   node.textContent=token.slice(token.startsWith("**")?2:1,token.startsWith("**")?-2:-1);parent.append(node);from=m.index+token.length;
 }
 parent.append(document.createTextNode(source.slice(from)));
}
export function renderDeliverable(raw){
 const root=document.createElement("div");root.className="ah-deliverable";
 const lines=String(raw||"").replace(/\\([#*|])/g,"$1").split(/\r?\n/);let i=0;
 const add=(tag,text,target=root)=>{const n=document.createElement(tag);inline(n,text);target.append(n);return n;};
 const cells=line=>line.trim().replace(/^\||\|$/g,"").split("|").map(x=>x.trim());
 while(i<lines.length){
   const line=lines[i].trim();if(!line){i++;continue;}
   if(/^(?:\x60{3}|~~~)/.test(line)){const marker=line.slice(0,3),code=[];i++;while(i<lines.length&&!lines[i].trim().startsWith(marker))code.push(lines[i++]);if(i<lines.length)i++;const pre=document.createElement("pre");pre.textContent=code.join("\n");root.append(pre);continue;}
   const heading=line.match(/^#{1,6}\s+(.+)/);if(heading){add("h4",heading[1]);i++;continue;}
   if(line.includes("|")&&i+1<lines.length&&cells(lines[i+1]).every(x=>/^:?-{3,}:?$/.test(x))){
     const wrap=document.createElement("div"),table=document.createElement("table"),head=document.createElement("thead"),tr=document.createElement("tr"),columns=cells(line);wrap.className="ah-report-table";wrap.tabIndex=0;wrap.setAttribute("role","region");wrap.setAttribute("aria-label","Deliverable table");
     columns.forEach(x=>add("th",x,tr).scope="col");head.append(tr);table.append(head);i+=2;const body=document.createElement("tbody");
     while(i<lines.length&&lines[i].trim().includes("|")){const row=document.createElement("tr");cells(lines[i++]).slice(0,columns.length).forEach(x=>add("td",x,row));body.append(row);}
     table.append(body);wrap.append(table);root.append(wrap);continue;
   }
   const bullet=line.match(/^([-*]|\d+\.)\s+(.+)/);if(bullet){const ordered=/^\d/.test(bullet[1]),list=document.createElement(ordered?"ol":"ul");while(i<lines.length){const m=lines[i].trim().match(/^([-*]|\d+\.)\s+(.+)/);if(!m||/^\d/.test(m[1])!==ordered)break;add("li",m[2],list);i++;}root.append(list);continue;}
   add("p",line);i++;
 }
 return root;
}
