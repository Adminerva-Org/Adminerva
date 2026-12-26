import {auth} from "./firebase-core.js?v=1.3.0";
import {onAuthStateChanged} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-auth.js";
import {sessionDestination,homeResumeCandidate} from "./session-destination-v4-pilot.mjs?v=20261212-home-resume";
import {workspaceQueryTerms,matchesWorkspaceQuery,workspaceResultMessage} from "./workspace-search.mjs?v=20261227-ux3";
const main=document.querySelector("main"),navigation=document.getElementById("adminerva-nav");
let mounted=false;
function mount(){
  const role=navigation?.dataset.verifiedRole,user=auth.currentUser;
  if(!main||!role||!user||mounted)return;mounted=true;
  if(role==="superadmin"){const title=document.getElementById("staffTitle");if(title)title.textContent="Your school workspace, organized.";}
  // Verified school students enter canonical Project Hub and Settings directly.
  // Legacy-only accounts retain the existing compatibility destinations.
  if(role==="student"&&navigation.dataset.schoolStudent==="true"){
    for(const link of main.querySelectorAll('a[href="student-dashboard.html"],a[href="student-settings.html"]')){
      link.setAttribute("href",link.getAttribute("href")==="student-dashboard.html"?"school-student-projects.html":"school-student-settings.html");
    }
  }
  const hero=main.querySelector(".av-home-hero"); // Auth first paint already transitions to the verified workspace.
  // Students have a filterable tool gallery; teachers use the shared Ctrl/Cmd+K
  // finder rather than a search form that has no matching cards.
  const cards=[...main.querySelectorAll("a.av-home-task")];
  let controls=null;
  if(cards.length){
    controls=main.querySelector(".av-home-controls");
    if(!controls){
    controls=document.createElement("section");controls.className="av-home-controls";controls.setAttribute("aria-label","Find a workspace tool");
    controls.innerHTML='<label for="home-tool-search">Filter your learning tools</label><input id="home-tool-search" type="search" placeholder="Search projects, assignments, practice…" autocomplete="off"><p class="av-home-search-status" role="status" aria-live="polite">Search your learning workspace cards or use Ctrl + K to jump to any linked tool.</p>';
    const destinationGrid=main.querySelector(".avx-world-destination-grid");
    if(destinationGrid){
      controls.classList.add("avx-world-search");
      destinationGrid.before(controls);
      controls.querySelector("label").textContent="Find a learning tool";
      controls.querySelector("input").placeholder="Search tools";
      controls.querySelector("[role=status]").textContent="";
    }else hero?.after(controls);
    }
    const destinationGrid=main.querySelector(".avx-world-destination-grid");
    const search=controls.querySelector("input"),status=controls.querySelector("[role=status]");
    const clear=document.createElement("button");
    clear.type="button";clear.className="av-home-search-clear";clear.textContent="Clear";
    clear.hidden=true;search.after(clear);
    const render=()=>{
      const terms=workspaceQueryTerms(search.value);
      let shown=0;
      for(const card of cards){
        const matches=matchesWorkspaceQuery(card.textContent,terms);
        // A filter owns only its attribute, never the role/visibility flags.
        card.toggleAttribute("data-av-home-filtered",!matches);
        if(matches&&!card.closest('[hidden],.hidden,[aria-hidden="true"]'))shown++;
      }
      clear.hidden=!search.value;
      status.textContent=terms.length?workspaceResultMessage(shown,{query:true}):"";
    };
    search.addEventListener("input",render);
    clear.addEventListener("click",()=>{search.value="";render();search.focus();});
    search.addEventListener("keydown",event=>{
      if(event.key==="Escape"&&search.value){event.preventDefault();search.value="";render();}
    });
    render();
  }
  const candidate=navigation.dataset.platformViewSchool?"":homeResumeCandidate(user.uid,{storageSchoolId:navigation.dataset.workspaceStorageSchoolId||"",verifiedSchoolId:navigation.dataset.verifiedSchoolId||""});
  if(candidate){
    const destination=sessionDestination(candidate,{
      role:role==="superadmin"?"admin":role==="teacher"?"teacher":null,
      platformAdmin:navigation?.dataset.platformAdmin==="true",
      schoolAdmin:navigation?.dataset.schoolAdmin==="true",
      schoolRegistrar:navigation?.dataset.schoolRegistrar==="true",
      schoolTeacher:navigation?.dataset.schoolTeacher==="true",
      schoolStudent:navigation?.dataset.schoolStudent==="true",
      students:role==="student"?[{}]:[],
      v4OnlyTeacher:navigation?.dataset.v4OnlyTeacher==="true",
      v4OnlyStudent:navigation?.dataset.v4OnlyStudent==="true"
    });
    if(!/(?:^|\/)(?:student-home|teacher-home|guest-home)\.html$/.test(destination.split(/[?#]/)[0])){
      const resume=document.createElement("section");resume.className="av-home-resume";
      const text=document.createElement("div"),title=document.createElement("strong"),detail=document.createElement("p"),link=document.createElement("a");
      const page=destination.split(/[?#]/)[0];
      const names={
        "student-playground.html":"Adminerva Studio","student-assessments.html":"Assignments","student-dashboard.html":"Project Hub","school-student-projects.html":"Project Hub","school-student-settings.html":"Settings",
        "student-practice.html":"Practice Lab","student-xml-lab.html":"XML Layout Lab",
        "school-student-grades.html":"My Grades",
        "lesson-planner.html":"Lesson Planner","repofetch.html":"Review & Grade",
        "gradebook.html":"Gradebook","assessment-studio.html":"Assessment Studio",
        "teacher-assessment-library.html":"Assessment Library","school-gradebook.html":"School Gradebook",
        "class-record.html":"Class Record","school-class-records.html":"Class Record Oversight",
        "school-grading-schemes.html":"Grading Schemes","submissions.html":"Review Inbox","teacher-analytics.html":"Teaching Analytics",
        "presentation.html":"Presentation Workspace","schedule.html":"Schedule"
      };
      const name=names[page]||"your last workspace";
      title.textContent="Continue: "+name;
      detail.textContent="Pick up where you left off in this browser tab.";detail.className="text-sm";text.append(title,detail);
      link.href=destination;link.className="av-primary-button";link.textContent="Resume →";resume.append(text,link);
      const resumeSlot=main.querySelector('[data-student-home-slot="resume"], [data-home-slot="resume"]');
      if(resumeSlot)resumeSlot.append(resume);
      else if(controls&&!controls.classList.contains("avx-world-search"))controls.before(resume);else hero?.after(resume);
    }
  }
}
onAuthStateChanged(auth,user=>{try{document.documentElement.dataset.motion=user?localStorage.getItem("Adminerva_motion_"+user.uid)||"system":"system";}catch{}mount();});
document.addEventListener("adminerva:role-ready",mount);
mount();
