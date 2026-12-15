export function buildNavigationIA(ctx){
  const live=(id,label,route,tip="",status="stable")=>[id,label,route,{future:false,tip,status}];
  const needs=(id,label,route,tip="Usable now, but this area needs further development or UX enhancement.")=>
    [id,label,route,{future:false,tip,status:"needs_work"}];
  const old=(id,label,route,tip="Older Adminerva workflow retained because it is still in use.")=>
    [id,label,route,{future:false,tip,status:"needs_work",old:true}];
  const future=(id,label,tip="Future development")=>[id,label,null,{future:true,tip,status:"future"}];
  const planned=(id,label,tip,actions=[])=>[id,label,null,{future:true,catalogOnly:true,tip,status:"future",actions}];
  const group=(name,items)=>({name,items});
  const ws=(id,label,route,description,groups)=>({id,label,route,description,groups});

  const student=scope=>{
    const currentParams=new URLSearchParams(location.search);
    const subjectParams=new URLSearchParams();
    for(const key of ["subjectId","subject","offeringId","legacy"]){
      const value=currentParams.get(key);if(value)subjectParams.set(key,value);
    }
    const withSubject=route=>{
      const query=subjectParams.toString();if(!query)return route;
      return route+(route.includes("?")?"&":"?")+query;
    };
    const hasSubjectContext=subjectParams.has("subjectId")||subjectParams.has("subject")||subjectParams.has("offeringId");
    const streamRoute=hasSubjectContext||currentParams.get("legacy")==="1"
      ?withSubject("student-subject.html")
      :"student-classroom.html";
    const assignments=withSubject("student-assessments.html");
    const grades=scope.hasSchoolStudent?withSubject("school-student-grades.html"):null;
    const projectHub=scope.hasSchoolStudent?withSubject("school-student-projects.html"):"student-dashboard.html";
    const settings=scope.hasSchoolStudent?"school-student-settings.html":"student-settings.html";
    return [
      ws("classroom","Classes",streamRoute,"Choose a subject, follow its stream and complete classwork",[
        group("My Classes",[
          live("all-classes","My Classes","student-classroom.html","Choose from your enrolled subjects."),
          ...(hasSubjectContext||currentParams.get("legacy")==="1"?[needs("subject-stream","Class Stream",streamRoute,"Subject announcements, newly deployed work, feedback and classroom activity.")]:[]),
          future("calendar","Calendar","Subject and school deadlines · Future development"),
          planned("student-timetable","My Timetable","View your official class schedule.",["View today","View week"])
        ]),
        group("Classwork",[
          needs("assignments","Assignments",assignments,"Unified student assignment workspace for current school tasks and existing programming assignments."),
          future("materials","Materials","Class materials, presentations and e-books · Future development"),
          planned("student-feedback","Feedback & Revisions","Find teacher feedback and work requiring revision.",["View feedback","Open assignment"])
        ])
      ]),
      ...(grades?[ws("student-progress","My Progress",grades,"Review released assessment results and final grades",[
        group("Academic Results",[live("my-grades","My Grades",grades,"Teacher-released school grades and final grades."),planned("student-progress-summary","Learning Progress","Review your own academic progress without exposing other learners.",["Choose period","View progress"])] )
      ])]:[]),
      ws("games","Practice & Games","student-practice.html","Practice challenges and subject learning games",[
        group("Practice",[
          needs("programming","Programming Practice","student-practice.html","Active programming arcade with themed games, mission progress, rankings and skill-path filters."),
          future("other-subject-games","Other Subject Games","Science, English, AP, Mathematics, Values and Filipino · Future development"),
          future("quiz-bee","Quiz Bee","General subject quiz competition · Future development")
        ])
      ]),
      ws("laboratory","Studio & Labs","student-playground.html","Create programs and experiment in interactive laboratories",[
        group("Create & Experiment",[
          needs("class-projects","My Projects",projectHub,"Open your personal projects and class project work."),
          needs("studio","Adminerva Studio","student-playground.html","Browser-based programming IDE and assignment workspace."),
          old("xml-lab","XML Layout Lab","student-xml-lab.html","Older specialized layout laboratory retained for existing activities."),
          future("future-labs","Other Laboratories","Science, AP and language laboratories · Future development")
        ])
      ]),
      ws("student-services","Student Services",settings,"Student information, requests, documents, finance and welfare services",[
        group("My Record",[
          live("student-profile","Settings & Profile",settings,"School identity, sign-in account, connected services, notifications, display and privacy controls."),
          ...(scope.hasSchoolStudent?[live("project-settings","Project & GitHub Settings",settings+"#connected-services","Manage linked repository services in your student settings.")]:[]),
          future("attendance","Attendance Record"),future("conduct","Conduct Record"),
          future("student-documents","Documents & Certificates","Student records, certificates and credentials · Future development"),
          future("student-clearance","Clearance","School clearance workflow · Future development")
        ]),
        group("Requests & Services",[
          future("document-requests","Document Requests","Certificates, records and registrar requests · Future development"),
          future("student-forms","Forms & Requests","School forms and student service requests · Future development"),
          future("guidance","Guidance & Counseling","Guidance appointments and records · Future development"),
          planned("student-appointments","Appointments & Referrals","Request authorized services and view your own appointment status.",["Request appointment","View status"])
        ]),
        group("Accounts & Campus Services",[
          planned("student-fees","My Fees & Balance","View your own school charges and outstanding balances.",["View statement","Review charges"]),
          planned("student-payments","Payments & Receipts","View verified payments and initiate school-approved payment workflows.",["View receipts","Choose payment method"]),
          planned("student-library","My Library Loans","View loans, due dates and renewals.",["Browse catalog","View loans"]),
          planned("student-store","School Store","Browse approved school supplies and uniforms.",["Browse items","View orders"]),
          planned("student-transport","My Transportation","View your authorized route and pickup information.",["View route","Request change"])
        ])
      ]),
      ws("student-other","Help & Support","student-support.html","Support, documentation and policies",[
        group("Support & Information",[
          live("bug","Bug Report","issues.html"),live("help","Help / Wiki","wiki.html"),
          live("policy","Terms, Conditions & Policy","wiki.html#privacy")
        ])
      ])
    ];
  };

  const repository=()=>ws("repository","Repository Management","repository-assessment-studio.html","Existing repository assessment and GitHub workflows",[
    group("Assessment",[
      old("repo-studio","Repository Assessment Studio","repository-assessment-studio.html","OLD repository assessment authoring workflow; retained for current repository-based classes."),
      old("repo-submissions","Submission Inbox","submissions.html","OLD repository submission inbox retained for active repository assignments."),
      old("repo-reclaims","Commit Attribution Requests","reclaim-inbox.html","OLD repository attribution workflow retained for active classes.")
    ]),
    group("Review & Grade",[
      old("repo-review","Review & Grade","repofetch.html","OLD repository review workflow; still operational and in active use."),
      old("repo-gradebook","Gradebook","gradebook.html","OLD repository gradebook retained for active repository assessments."),
      old("repo-investigation","Repository Investigation","repobank.html","OLD repository investigation workflow retained for repository troubleshooting.")
    ]),
    group("OLD Advanced Tools",[
      old("activity-grader","Activity Grader","activity-grader.html","OLD repository activity grader; retained for current grading workflows."),
      old("auto-grader","AutoGrader","grading.html","OLD automated grading interface retained for compatibility."),
      old("learning-follow-up","Learning Follow-up","learning-follow-up.html","OLD repository learning follow-up workflow retained for current records.")
    ])
  ]);

  const personnelWorkspace=scope=>ws("personnel-self-service","My Personnel","settings.html","Personal employment information, documents and staff self-service",[
    group("My Personnel Record",[
      live("staff-profile","Profile & Account","settings.html"),
      future("employment-record","Employment Record"),future("personnel-documents","My Documents"),
      future("staff-clearance","Clearance"),future("dtr","Attendance / DTR"),
      future("leave","Leave & Requests"),future("workload","Faculty Workload"),
      planned("my-requests","My Requests","Track personnel service requests and their status.",["New request","Track requests"])
    ]),
    group("Compensation & Development",[
      future("payslips","Payslips / Payroll"),future("benefits","Benefits"),
      future("performance","Performance Appraisal"),future("training","Training & Professional Development")
    ])
  ]);

  const registrarWorkspace=()=>ws("registrar","Registrar & SIS","school-enrollment.html","Student information, enrollment, records and credentials",[
    group("Student Information",[
      live("enrollment","Enrollment & Registration","school-enrollment.html","Admissions review, official registration, section placement, withdrawal/transfer handling and verified account preparation."),
      live("student-records","Student Records / 201 Files","school-student-records.html","Canonical student-file aggregation across identity, placement, guardian relationships, released academic results and registrar requests."),
      needs("guardians","Parents / Guardians","school-student-records.html","Canonical guardian contacts and student relationships are active; guardian account/portal authority and consent workflows remain future development."),
      needs("admissions","Admissions","school-enrollment.html","Reviewed application queue and enrollment handoff are active; broader admissions workflow and applicant services remain incomplete."),
      future("student-tags","Student Tags / Statuses","Enrollment status, learner classifications and registrar-managed student tags · Future development"),
      planned("registrar-transfers","Transfers & Withdrawals","Review registration changes without duplicating student files.",["Find registration","Review transfer"]),
      planned("registrar-intake","Application Requirements","Manage admission requirements and checklist templates.",["Review requirements","Manage templates"])
    ]),
    group("Academic Records",[
      needs("promotion","Promotion / Retention / Graduation","school-enrollment.html","Individual and bounded cohort progression uses released Final Grades, final-period gating and audited registration transitions."),
      needs("released-results","Released Academic Results","school-student-records.html","Student Records shows formally released Class Record revisions without creating a duplicate grade store."),
      future("curriculum","Curriculum Assignment"),future("transcripts","Report Cards / Transcripts"),
      future("credentials","Certificates & Credentials"),future("registrar-clearance","Student Clearance"),
      future("alumni","Alumni Records")
    ]),
    group("Requests",[
      needs("registrar-requests","Document Requests","school-student-records.html","Audited request, review, ready, release and cancellation lifecycle is active; generated document production/delivery remains future work."),
      needs("records-release","Records Release","school-student-records.html","Registrar release status and release/reference number are recorded; controlled file generation and delivery remain future work."),
      future("verification","Student Verification / Enrollment Certification"),
      planned("registrar-reports","Registrar Reports","Prepare enrollment, progression and records-service summaries.",["Choose period","Preview report"])
    ])
  ]);

  const schoolAdminWorkspaces=()=>[
    ws("school-admin","School Administration","school-admin.html","School operations and records",[
      group("Students",[
        live("students","Student Directory","people-access.html?kind=student#people","Find student identities, access and records."),
        live("enrollment","Admissions & Enrollment","school-enrollment.html","Registration, official placement and progression."),
        live("student-records","Student Records / 201 Files","school-student-records.html","Guardians, registration history, released grades and registrar requests.")
      ]),
      group("Teachers & Access",[
        live("staff-directory","Teachers & Staff","people-access.html?kind=staff#people","Staff identities and profile management."),
        live("school-access","Roles & Accounts","people-access.html?view=access#access","Memberships and school access."),
        live("school-invites","Invitations","people-access.html?view=invites#invites","Verified account invitations."),
        live("school-import","Roster Import","people-access.html?view=import#import","Reviewed directory import.")
      ]),
      group("Classes & Curriculum",[
        live("classes-scheduling","Classes & Subject Teachers","school-classes.html?view=classes","Course offerings, subject teachers and rosters."),
        live("section-management","Sections & Advisers","school-classes.html?view=sections","Section coverage and year-specific adviser assignments."),
        live("faculty-load","Teacher Workload","school-classes.html?view=teachers","Derived from teaching assignments."),
        live("school-timetable","Timetable","school-classes.html?view=schedule","Official class meetings."),
        live("academic-config","Academic Setup","school-academic-configuration.html","Create and review years, periods, subjects, sections and offerings."),
        live("academic-structure","Edit Academic Records","school-academic-structure.html","Edit existing academic records.")
      ]),
      group("Academic Oversight",[
        live("attendance-oversight","Attendance","school-attendance.html","Daily advisory attendance completion."),
        live("class-record-oversight","Class Records","school-class-records.html","Finalization, release and audit oversight."),
        live("grading-policies","Grading Policies","school-grading-schemes.html","School-controlled weights and policy applicability.")
      ]),
      group("School Settings",[
        live("school-operations","Operations Dashboard","school-admin.html"),
        live("school-profile","School Profile & Campuses","school-profile.html"),
        needs("school-calendar-admin","Academic Calendar","school-academic-structure.html#academic-calendar"),
        live("directory-reconciliation","Directory Reconciliation","people-access.html?view=overview#overview","Advanced identity and relationship reconciliation."),
        future("departments","Departments / Faculties"),future("school-policies","Policies & Handbooks"),future("school-integrations","Integrations"),
        planned("school-approvals","School Approvals","Review school-wide requests delegated to your authority.",["View pending","Review request"]),
        planned("school-operational-reports","School Reports","Review authorized institutional indicators and report summaries.",["Choose report","Preview summary"])
      ])
    ]),
    ws("finance","Finance & Commerce","future-workspace.html?workspace=finance","Student accounts, cashiering, accounting and school commerce (planned)",[
      group("Student Finance",[
        future("fee-setup","Fee Setup"),future("billing-ledger","Billing & Student Ledgers"),
        future("cashier","Cashier / Payments"),future("receipts","Official Receipts"),
        future("refunds","Refunds / Adjustments"),future("scholarships-admin","Scholarships / Discounts"),
        planned("payment-reconciliation","Payment Reconciliation","Review verified bank and payment-provider settlements against receivables.",["Review unmatched","Reconcile payment"]),
        planned("cashier-sessions","Cashier Sessions","Open, review and close authorized cashier shifts.",["Open session","Review cash count"])
      ]),
      group("Accounting & Budget",[
        future("budget","Budgeting"),future("expenses","Expenses / Disbursements"),
        future("accounting","Accounting / General Ledger"),future("collections","Collections"),
        future("finance-reports","Financial Reports")
      ]),
      group("Payroll Settlement",[
        future("payroll","Payroll Disbursement")
      ]),
      group("School Commerce",[
        future("cafeteria","Cafeteria / Canteen"),future("school-store","Uniforms / School Store"),
        planned("commerce-pos","Point of Sale","Process school-service sales within the assigned outlet.",["Select items","Review checkout"]),
        planned("commerce-catalog","Products & Price Lists","Manage authorized outlet catalog and prices.",["View products","Review price list"]),
        planned("commerce-stock","Outlet Stock & Orders","Review stock movements and orders for the assigned outlet.",["View stock","Review orders"])
      ])
    ]),
    ws("hr","HR & Personnel","future-workspace.html?workspace=hr","Employment records, documents and staff services",[
      group("Personnel",[
        planned("staff-directory-hr","Staff Directory","Find authorized personnel records and appointments.",["Find employee","Open personnel file"]),future("personnel-appointments","Employment & Appointments"),
        future("employment-files","Personnel 201 Files"),future("contracts","Contracts & Appointments"),
        future("hr-documents","Personnel Documents"),future("staff-clearance-admin","Staff Clearance")
      ]),
      group("Time & Performance",[
        future("staff-dtr","Attendance / DTR"),future("leave-admin","Leave Management"),
        planned("hr-requests","Personnel Requests","Review employee service requests and approvals.",["View queue","Review request"]),
        future("performance-admin","Performance Appraisal"),
        future("training-admin","Training & Development")
      ]),
      group("Compensation & Benefits",[
        future("compensation","Compensation & Benefits"),future("payroll-preparation","Payroll Preparation")
      ]),
      group("Recruitment",[
        future("recruitment","Recruitment / Applicants"),future("onboarding","Staff Onboarding"),
        future("offboarding","Separation / Offboarding")
      ])
    ]),
    ws("health-services","Health & Student Services","future-workspace.html?workspace=health-services","Clinic, guidance, discipline and learner welfare",[
      group("Clinic",[
        future("clinic-dashboard","Clinic Dashboard"),future("health-records","Health Records"),
        future("consultations","Consultations / Visits"),future("medications","Medication Log"),
        future("incidents","Accidents / Incidents"),future("medical-clearance","Medical Clearance"),
        planned("clinic-appointments","Clinic Appointments","Manage authorized clinic visits and follow-up appointments.",["View queue","Schedule visit"]),
        planned("clinic-supplies","Medication & Supplies","Track clinic-owned supply and medication stock.",["View stock","Review movements"])
      ]),
      group("Student Welfare",[
        future("guidance-admin","Guidance & Counseling"),future("discipline","Discipline / Case Records"),
        future("special-needs","Learning Support / Special Needs"),future("emergency","Emergency Contacts"),
        planned("guidance-referrals","Guidance Referrals","Review referrals within separately authorized guidance scopes.",["Review referrals","Schedule follow-up"]),
        planned("conduct-interventions","Conduct Interventions","Track authorized conduct cases and interventions.",["View assigned cases","Review follow-up"])
      ])
    ]),
    ws("operations","Campus Operations","future-workspace.html?workspace=operations","Facilities, procurement, assets, inventory and campus services",[
      group("Facilities",[
        future("rooms","Rooms & Facilities"),future("reservations","Facility Reservations"),
        future("maintenance","Maintenance Requests"),future("utilities","Utilities")
      ]),
      group("Assets & Inventory",[
        future("inventory","Inventory"),future("assets","Asset Management"),
        future("procurement","Procurement / Purchasing"),future("suppliers","Suppliers"),
        planned("purchase-requests","Purchase Requests","Review procurement requests and approval status.",["New request","View approvals"]),
        planned("stock-movements","Stock Movements","Track item receipts, issues and transfers.",["View movements","Review stock"])
      ]),
      group("Campus Services",[
        future("library-system","Library System"),
        future("transport-admin","Transportation"),future("security","Security / Visitor Management"),
        future("lost-found","Lost & Found"),
        planned("library-catalog","Library Catalog & Circulation","Manage books, borrowers, loans and returns within library authority.",["Find title","Review circulation"]),
        planned("transport-routes","Routes & Passenger Assignments","Plan routes and authorized passenger assignments.",["View routes","Review assignments"])
      ])
    ]),
    ws("communications","Communications","school-announcements.html","School announcements, messaging, forms and community communications",[
      group("School Communications",[
        needs("school-announcements","School Announcements","school-announcements.html","Publish and read authorized school notices."),future("class-bulletins","Class Bulletin Management"),
        future("messaging","Messaging"),future("email-sms","Email / SMS Broadcast"),
        future("emergency-broadcast","Emergency Broadcast"),
        planned("communications-scheduled","Scheduled Publications","Review scheduled announcements and publication windows.",["View schedule","Review publication"]),
        planned("communications-audiences","Audience & Delivery Review","Preview authorized recipient groups and delivery status.",["Review audience","View delivery"])
      ]),
      group("Engagement",[
        future("forms-surveys","Forms & Surveys"),future("events","Events"),
        future("family-communications","Family Communications"),future("website-content","School Website Content")
      ])
    ]),
    ws("documents-compliance","Documents & Compliance","future-workspace.html?workspace=documents-compliance","Institutional documents, governance, compliance and audit",[
      group("Documents",[
        future("school-documents","School Document Repository"),future("department-documents","Department Files"),
        future("templates","Document Templates"),future("letters-admin","Letters / Memoranda"),
        future("approvals","Document Approval / Routing"),
        planned("document-requests-admin","Institutional Requests","Review institutional document workflows without copying registrar files.",["Review queue","Open request"])
      ]),
      group("Compliance",[
        future("permits","Permits / Accreditation"),future("government-reports","Government / Regulatory Reports"),
        future("privacy","Data Privacy"),future("audit","Audit Trail / Compliance Review"),
        future("retention","Records Retention"),
        planned("compliance-calendar","Compliance Calendar","Review institutional reporting deadlines and assigned obligations.",["View deadlines","Review obligation"])
      ])
    ])
  ];

  const teacher=scope=>{
    const out=[
      ws("department","Academic Department","future-workspace.html?workspace=department","Faculty coordination, curriculum review and delegated academic tasks (planned)",[
        group("Communication",[future("department-announcements","Announcements")]),
        group("Compliance & Checklist",[future("department-curriculum","Curriculum Map Submission"),future("department-lesson","Lesson Plan Submission"),future("department-attendance","Advisory Attendance Submission"),future("department-class-record","Class Record Monitoring")]),
        group("Task Delegation",[future("department-my-tasks","My Tasks"),planned("department-review-queue","Review Queue","Review curriculum and teacher submissions only when assigned coordinator authority.",["View assigned reviews","Open submission"]),planned("department-progress","Department Progress","Review authorized department checklist completion.",["Choose period","View summary"])])
      ]),
      ws("classroom","Classes","teacher-classroom.html","Shared class spaces for communication, classwork, learners, grading and records",[
        group("My Classes",[
          needs("classroom-stream","Classrooms","teacher-classroom.html","Open an assigned class and manage its shared stream, classwork and roster."),
          needs("schedule","Teaching Schedule","schedule.html","Weekly schedule derived from verified teaching assignments."),
          planned("class-subject-attendance","Subject Attendance","Record attendance for an assigned class when the subject-attendance workflow is implemented.",["Choose meeting","Review attendance"]),
          planned("class-materials","Class Materials","Publish or reuse learning materials for the selected class.",["Browse resources","Preview publication"])
        ]),
        group("Assessment & Grading",[
          needs("assessment-submissions","Submissions","school-gradebook.html?view=submissions","Submission inbox for the classes you teach."),
          needs("assessment-review","Review & Grade","school-gradebook.html?view=review","Review student work, provide feedback and publish results."),
          needs("class-record","Class Record","class-record.html","Official teacher class record for assessment results and manual scores.")
        ]),
        group("Class Insights",[
          needs("assessment-results","Assessment Results","school-gradebook.html?view=results","Per-assessment outcomes and published results."),
          needs("class-analytics","Class Progress","teacher-analytics.html","Published class results and assessment outcomes."),
          needs("practice-progress","Practice Progress","teacher-analytics.html#practice","Practice results are separate from assessment grades."),
          planned("class-learning-support","Learning Follow-up","Review learners requiring academic follow-up in assigned classes.",["View class indicators","Review follow-up"])
        ])
      ]),
      ...(scope.hasAdvisory===true?[ws("advisory","Advisory / Homeroom","teacher-advisory.html","Official advisory section, attendance and classroom display",[
        group("Overview",[live("advisory-overview","Advisory Overview","teacher-advisory.html","Official advisory section roster and subject-teacher coverage, separate from instructional class authority.")]),
        group("Attendance",[live("advisory-attendance","Attendance","teacher-advisory.html#attendance","School-authoritative daily advisory attendance, revisioned and independent from Classroom activity.")]),
        group("Class TV",[live("advisory-tv","Class TV","teacher-advisory.html#class-tv","Open classroom display management. Controls require separate server-verified Class TV access.")]),
        group("Advisory Services",[planned("advisory-officers","Class Officers","Review delegated classroom responsibilities and appointments.",["View officers","Review delegation"]),planned("advisory-family","Family Coordination","Review authorized family contacts and advisory communication.",["View contacts","Review communication"])])
      ])]:[]),
      ws("preparation","Teaching Resources","lesson-planner.html","Reusable teaching plans, learning materials and assessment design before deployment to a class",[
        group("Plan & Prepare",[
          needs("learning-plan","Curriculum / Lesson Planner","lesson-planner.html","Plan curriculum and lessons before attaching or using them in a class."),
          needs("slides","Slides Editor","presentation.html","Prepare reusable presentation materials."),
          needs("library","Reference Library","library.html","Store reusable teaching references and materials."),
          future("scope-sequence","Scope and Sequence"),
          planned("curriculum-mapping","Curriculum Maps","Prepare and review curriculum maps and competencies.",["Open map","Review alignment"]),
          planned("lesson-review","Lesson Plan Review","Track authorized lesson submissions and review feedback.",["View submissions","Review feedback"])
        ]),
        group("Assessment Design",[
          needs("assessment-library","Assessment Studio","assessment-studio.html","Create and reuse assessment blueprints, then deploy them into an assigned class."),
          ...(scope.platformTestMode?[]:[
            old("repo-investigation","Repository Investigation","repobank.html","Specialized repository evidence utility retained for programming assessments."),
            old("repo-reclaims","Commit Attribution","reclaim-inbox.html","Resolve programming contribution attribution when required.")
          ])
        ])
      ]),
      personnelWorkspace(scope),
      ws("staff-other","Help & Support","issues.html","Staff support and reserved non-teaching modules",[
        group("Staff & Support",[
          future("staff-concerns","Faculty / Staff Concerns"),live("support","Bug Report / Support","issues.html"),
          live("wiki","Help / Wiki","wiki.html"),live("settings","Account & Integrations","settings.html")
        ])
      ])
    ];
    if(scope.isSchoolAdmin)out.push(...schoolAdminWorkspaces());
    else if(scope.isRegistrar)out.push(registrarWorkspace());
    return out;
  };

  const system=()=>[
    ws("platform-admin","Platform Administration","platform-operations.html","Institution fleet, configuration, resources and releases",[
      group("Operations overview",[
        live("operations-center","Operations Center","platform-operations.html","Visual platform health, costs, diagnostic patterns and incident investigation.")
      ]),
      group("Institutions & Access",[
        live("system-schools","School Registry","owner-schools.html","Provision, activate, suspend, recover and assist verified school tenants."),
        live("system-users","Platform Users","system-users.html","Complete global login directory with audited account and Platform Administrator lifecycle controls."),
        needs("school-provisioning","School Provisioning Wizard","owner-schools.html?view=provisioning","Open existing neutral draft onboarding and resume standard setup."),
        needs("school-readiness","Institution Readiness Scorecard","platform-governance.html?view=readiness","Review existing bounded required setup checks, not release certification."),
        needs("school-health","School Health Overview","platform-governance.html?view=school-health","Review setup evidence and a bounded incident sample, not live school health."),
        needs("school-module-config","Module Configuration","platform-governance.html?view=module-config","Review recorded registry flags and support attachment policy without activation."),
        needs("school-quotas","Institutional Quotas","platform-governance.html?view=institution-quotas","Review selected school’s existing attachment policy and display media limits; no provider enforcement."),
        needs("school-templates","School Configuration Templates","owner-schools.html?view=templates","Preview the neutral standard draft; no copying or applying another school policy."),
        needs("school-migration","School Migration","owner-schools.html?view=migration","Select an institution and open its existing legacy cutover or standard setup controls."),
        needs("school-offboarding","School Offboarding","owner-schools.html?view=offboarding","Select an institution and review existing suspension, retirement and recovery controls."),
        needs("school-assist","School Assistance","owner-schools.html?view=assistance","Select a school and use existing audited Assist controls."),
        needs("school-comparison","Institution Comparison","platform-governance.html?view=school-comparison","Compare two exact school setup checklists without ranking.")
      ]),
      group("Feature Management & Configuration",[
        needs("feature-flags","Feature Controls","platform-governance.html?view=controls","Review existing operational monitoring configuration; broader flags remain planned."),
        needs("school-rollouts","School Rollouts","platform-governance.html?view=rollout","Inspect the selected institution registry configuration; no rollout mutation."),
        planned("pilot-groups","Pilot Groups","Planned platform-only capability; no operational action is available yet."),
        needs("feature-dependencies","Service Dependencies","platform-governance.html?view=dependencies","Registered operational dependencies and recorded probe evidence; no live topology."),
        needs("kill-switch","Emergency Monitoring Pause","platform-governance.html?view=pause","Revision-checked disable-only scheduled monitoring control; not a platform shutdown."),
        needs("config-history","Configuration History","platform-governance.html?view=history","Review recorded monitoring policy changes in the bounded audit sample."),
        needs("config-rollback","Configuration Rollback Preview","platform-governance.html?view=rollback","Revision-checked comparison with historical monitoring flags; no execution."),
        needs("usage-limits","Usage Limits","platform-governance.html?view=limits","Review known diagnostic and attachment limits; no provider quota changes."),
        needs("maintenance-mode","Maintenance Readiness","platform-governance.html?view=maintenance-mode","Review safeguards before maintenance; no access gate or activation."),
        planned("minimum-app-version","Minimum App Version","Planned platform-only capability; no operational action is available yet.")
      ]),
      group("Platform Operations",[
        live("runtime-lab","Runtime Lab","platform-runtime-lab.html","Platform-only local and browser Java compatibility tests."),
        live("agency-headquarters","AI Agency Headquarters","agency-headquarters.html","Supervised development tasks, manual provider handoffs and executive decisions."),
        live("platform-logs","User Action & System Logs","platform-logs.html","Platform-only read-only log viewing with normal, warning and failure flags across user accounts."),
        needs("platform-monitoring","Maintenance & Research","admin-analytics.html","Explicit legacy maintenance, retention, monitoring assignments and research aggregates; current health is in Operations Center."),
        live("updates","Updates & Releases","patch-notes.html","Published source-controlled release history. Release entries are reviewed through repository release authority rather than edited as CRUD records."),
        needs("deployment-history","Deployment History","platform-governance.html?view=deployments","Bounded successful frontend and backend workflow evidence."),
        needs("release-readiness","Release Evidence","platform-governance.html?view=release","Compare recent workflow observations and open published release notes; not certification."),
        needs("scheduled-jobs","Scheduled Jobs","platform-governance.html?view=jobs","Inspect existing job receipts and expected intervals; no scheduler mutations."),
        needs("environment-versions","Environment Versions","platform-governance.html?view=environment-versions","Review current site manifest, successful workflow source SHAs and official native listing."),
        needs("migration-status","Migration Status","platform-governance.html?view=migration-status","Review existing institution cutover and continuity evidence."),
        needs("app-distribution","Application Distribution","platform-governance.html?view=app-distribution","Review official native listing and open canonical Downloads for pilot and preview channels."),
        needs("version-compatibility","Version Compatibility","platform-governance.html?view=version-compatibility","Review version evidence and unverified compatibility boundaries; no enforcement."),
        needs("deployment-verification","Deployment Verification","platform-governance.html?view=deployment-verification","Inspect recognized deployment steps for latest successful frontend and backend workflow receipts."),
        needs("rollback-readiness","Rollback Readiness","platform-governance.html?view=rollback-readiness","Review prior distinct source and deployment receipts; no rollback execution."),
        needs("release-impact","Release Impact Analysis","platform-governance.html?view=release-impact","Review bounded before/after diagnostic observations; no causal certification.")
      ]),
      group("Business & Resources",[
        planned("institution-plans","Institution Plans","Planned platform-only capability; no operational action is available yet."),
        planned("subscriptions","Subscription Management","Planned platform-only capability; no operational action is available yet."),
        needs("resource-allocation","Resource Allocation","platform-governance.html?view=resources","Review existing project-scoped resource observations; not tenant allocation."),
        planned("cost-allocation","Cost Allocation","Planned platform-only capability; no operational action is available yet."),
        needs("institution-usage","Institutional Usage Reports","platform-governance.html?view=institution-usage","Review exact-school registered media counts and logical bytes; not total infrastructure use."),
        needs("usage-warnings","Usage Warnings","platform-governance.html?view=usage-warnings","On-demand media slot and file-policy warnings; no automated alerts or enforcement."),
        needs("budget-monitoring","Budget Monitoring","platform-governance.html?view=budget","Compare reported month-to-date PHP costs with existing budget when comparable."),
        planned("license-management","License Management","Planned platform-only capability; no operational action is available yet."),
        needs("capacity-planning","Capacity Planning","platform-governance.html?view=capacity","Review utilization evidence, not verified quota headroom or forecasts."),
        needs("resource-trends","Resource Trends & Demand","platform-governance.html?view=trends","Compare complete reported weeks and a repeat-week demand scenario; not a predictive forecast.")
      ]),
      group("AI Agency Operations",[
        planned("agency-engineering","Software Engineering","Planned platform-only capability; no operational action is available yet."),
        planned("agency-qa","Quality Assurance","Planned platform-only capability; no operational action is available yet."),
        planned("agency-security","Security Analysis","Planned platform-only capability; no operational action is available yet."),
        planned("agency-integrity","Database Integrity Analysis","Planned platform-only capability; no operational action is available yet."),
        planned("agency-infrastructure","Infrastructure Analysis","Planned platform-only capability; no operational action is available yet."),
        planned("agency-support","Support Analysis","Planned platform-only capability; no operational action is available yet."),
        planned("agency-documentation","Documentation","Planned platform-only capability; no operational action is available yet."),
        planned("agency-research","Research Analytics","Planned platform-only capability; no operational action is available yet."),
        planned("agency-architecture","Product Architecture","Planned platform-only capability; no operational action is available yet.")
      ])
    ]),
    ws("platform-governance","Governance & Security","platform-governance.html?view=audit","Privileged access, administrative audit, privacy and compliance",[
      group("Access & Security",[
        live("platform-admin-access","Platform Administrator Access","system-users.html?workspace=platform-governance","Grant, retire and restore Platform Administrator authority without deleting login identity."),
        live("governance-roles","School Governance Roles","owner-schools.html?workspace=platform-governance#owner-audit-section","Create, edit, archive, restore and assign platform-defined school governance roles."),
        needs("audit-log","Platform Audit Log","platform-governance.html?view=audit","Read bounded audited administrative history."),
        needs("platform-access-review","Privileged Access Review","platform-governance.html?view=access","Review explicit administrator grants and identity status."),
        needs("security-events","Security Events","platform-governance.html?view=security","Audited access and account changes in the bounded administrative audit sample."),
        needs("sessions","Session Review","platform-governance.html?view=session","Review recorded authentication metadata; active sessions are not enumerated."),
        planned("online-presence","Online Presence","Planned platform-only capability; no operational action is available yet."),
        needs("permission-inspector","Permission Inspector","platform-governance.html?view=permission","Inspect explicit account and school membership records; not a resource permission simulator."),
        needs("account-recovery","Account Recovery","platform-governance.html?view=account-recovery","Review exact login identity and hand off to canonical recovery controls."),
        planned("security-alerts","Security Alerts","Planned platform-only capability; no operational action is available yet."),
        planned("access-approval","Access Approval","Planned platform-only capability; no operational action is available yet."),
        planned("emergency-access","Emergency Access","Planned platform-only capability; no operational action is available yet.")
      ]),
      group("Privacy & Compliance",[
        planned("privacy-governance","Privacy & Data Governance","Planned platform-only capability; no operational action is available yet."),
        planned("retention-governance","Retention Policies","Planned platform-only capability; no operational action is available yet."),
        planned("compliance","Compliance","Planned platform-only capability; no operational action is available yet."),
        planned("consent-management","Consent Management","Planned platform-only capability; no operational action is available yet."),
        planned("data-access-requests","Data Access Requests","Planned platform-only capability; no operational action is available yet."),
        planned("data-export-requests","Data Export Requests","Planned platform-only capability; no operational action is available yet."),
        planned("data-deletion-requests","Data Deletion Requests","Planned platform-only capability; no operational action is available yet."),
        planned("privacy-incidents","Privacy Incident Register","Planned platform-only capability; no operational action is available yet."),
        planned("institution-agreements","Institutional Agreements","Planned platform-only capability; no operational action is available yet."),
        planned("research-authorization","Research Authorization","Planned platform-only capability; no operational action is available yet."),
        planned("compliance-evidence","Compliance Evidence","Planned platform-only capability; no operational action is available yet."),
        planned("sensitive-data-inventory","Sensitive Data Inventory","Planned platform-only capability; no operational action is available yet.")
      ])
    ]),
    ws("platform-integrations","Integrations","future-workspace.html?workspace=platform-integrations","External services, data integrity and recovery",[
      group("Core Integrations",[
        planned("identity","Identity / SSO","Planned platform-only capability; no operational action is available yet."),
        planned("firestore","Firestore","Planned platform-only capability; no operational action is available yet."),
        planned("google-cloud","Google Cloud","Planned platform-only capability; no operational action is available yet."),
        planned("github","GitHub","Planned platform-only capability; no operational action is available yet."),
        planned("cloudflare","Cloudflare","Planned platform-only capability; no operational action is available yet."),
        planned("ai","AI Providers","Planned platform-only capability; no operational action is available yet."),
        planned("gemini","Gemini","Planned platform-only capability; no operational action is available yet."),
        planned("judge0","Judge0","Planned platform-only capability; no operational action is available yet."),
        planned("companion","Adminerva Companion","Planned platform-only capability; no operational action is available yet."),
        planned("google-drive","Google Drive","Planned platform-only capability; no operational action is available yet."),
        planned("email-sms-platform","Email / SMS","Planned platform-only capability; no operational action is available yet."),
        planned("payments","Payment Gateways","Planned platform-only capability; no operational action is available yet."),
        planned("push-notifications","Push Notifications","Planned platform-only capability; no operational action is available yet."),
        planned("api","API / Webhooks","Planned platform-only capability; no operational action is available yet."),
        planned("integration-health","Integration Health","Planned platform-only capability; no operational action is available yet.")
      ]),
      group("Data Integrity & Recovery",[
        needs("integrity-scanner","Data Integrity Review","platform-governance.html?view=integrity","Bounded school setup relationship review; no repair or academic evidence changes."),
        needs("orphan-inspector","Orphan Record Inspector","platform-governance.html?view=orphan","Categorized directory relationship findings; no raw identity records."),
        needs("duplicate-identities","Duplicate Identity Review","platform-governance.html?view=identity","Review repeated current account links and role conflicts; no identity merging."),
        needs("enrollment-integrity","Enrollment Integrity","platform-governance.html?view=enrollment","Review canonical registration and course relationship findings."),
        needs("academic-reconciliation","Academic Record Review","platform-governance.html?view=academic","Bounded Class Record policy and layout revision checks; no score or evidence reconciliation."),
        needs("database-migrations","Database Migration Review","platform-governance.html?view=migration","Review recorded provisioning, continuity and cutover attestations; no migration."),
        needs("schema-inspector","Data Schema Review","platform-governance.html?view=schema","Review known file policy, export receipt and cutover decision contracts."),
        needs("storage-inspector","Storage Policy Review","platform-governance.html?view=storage","Inspect school file policy metadata; object inventory remains planned."),
        planned("storage","Storage / Backup","Planned platform-only capability; no operational action is available yet."),
        needs("backup-management","Backup Receipt Review","platform-governance.html?view=backup","Inspect continuity receipt metadata; no backup artifact or restore verification."),
        needs("recovery-center","Recovery Center","platform-governance.html?view=cases","Review recent school-scoped incidents through the existing case lifecycle."),
        needs("dry-run-repair","Repair Review Preview","platform-governance.html?view=repair","Read-only categorized review guidance; executable repair simulation remains planned.")
      ])
    ]),
    ws("platform-communications","Communications","platform-announcements.html","Platform notices and reviewed public editorial publishing",[
      group("Broadcasts",[
        needs("platform-announcements","Platform Announcements","platform-announcements.html","Manage platform notices and access the reviewed public website channel."),
        planned("targeted-broadcasts","Targeted Broadcasts","Planned platform-only capability; no operational action is available yet."),
        planned("maintenance-notices","Maintenance Notices","Planned platform-only capability; no operational action is available yet."),
        planned("incident-notifications","Incident Notifications","Planned platform-only capability; no operational action is available yet."),
        planned("release-announcements","Release Announcements","Planned platform-only capability; no operational action is available yet."),
        planned("notification-templates","Notification Templates","Planned platform-only capability; no operational action is available yet."),
        planned("delivery-reports","Delivery Reports","Planned platform-only capability; no operational action is available yet."),
        planned("announcement-scheduling","Announcement Scheduling","Planned platform-only capability; no operational action is available yet.")
      ])
    ]),
    ws("platform-support","Support","issues.html","Support, incident management and documentation",[
      group("Support",[
        live("reports","Reports & Support","issues.html"),
        live("wiki","Help / Wiki","wiki.html"),
        planned("knowledge-base","Knowledge Base Management","Planned platform-only capability; no operational action is available yet."),
        needs("support-queue","Support Queue","platform-governance.html?view=support-queue","Review unresolved platform incident sample; no private school reports."),
        needs("support-analytics","Support Analytics","platform-governance.html?view=support-analytics","Visualize status and severity of the bounded platform incident sample."),
        planned("incident-response","Incident Management","Planned platform-only capability; no operational action is available yet."),
        planned("known-issues","Known Issues","Planned platform-only capability; no operational action is available yet."),
        planned("problem-management","Problem Management","Planned platform-only capability; no operational action is available yet."),
        planned("service-status","Service Status","Planned platform-only capability; no operational action is available yet."),
        planned("support-assignment","Support Assignment","Planned platform-only capability; no operational action is available yet."),
        planned("resolution-history","Resolution History","Planned platform-only capability; no operational action is available yet."),
        planned("notification-rules","Notification Rules","Planned platform-only capability; no operational action is available yet.")
      ])
    ])
  ];

  let viewRole="";
  const platformAdmin=ctx.isPlatformOwner||ctx.isSuperAdmin;
  // Only the verified guard can select a platform school preview/assist view.
  // Stale local/session preferences must not override the admitted context.
  if(platformAdmin&&ctx.platformViewSchool&&(ctx.platformTestMode||ctx.platformAssistMode)&&
    ["student","teacher","registrar","schooladmin"].includes(ctx.verifiedRole))viewRole=ctx.verifiedRole;
  const systemDefault=platformAdmin&&!viewRole;
  const studentView=ctx.isStudent||viewRole==="student";
  const schoolAdminView=ctx.isSchoolAdmin||viewRole==="schooladmin";
  const registrarView=ctx.isRegistrar||viewRole==="registrar";
  const teacherView=ctx.hasSchoolTeacher||viewRole==="teacher"||schoolAdminView;
  const registrarOnly=registrarView&&!teacherView&&!schoolAdminView;
  const modelCtx={...ctx,isSchoolAdmin:schoolAdminView,isRegistrar:registrarView,
    hasSchoolTeacher:teacherView,hasSchoolStudent:ctx.hasSchoolStudent===true};

  const workspaces=systemDefault?system():studentView?student(modelCtx):
    registrarOnly?[registrarWorkspace()]:teacher(modelCtx).filter(w=>
      !schoolAdminView||ctx.hasSchoolTeacher||viewRole==="teacher"||!["department","classroom","advisory","preparation"].includes(w.id));
  if(!platformAdmin&&!schoolAdminView&&(modelCtx.hasSchoolStudent||ctx.hasSchoolTeacher||registrarView)){
    workspaces.push(ws("communications","Communications","school-announcements.html","Official school notices",[
      group("School Communications",[needs("school-announcements","School Announcements","school-announcements.html","Read official notices for your school roles.")])
    ]));
  }
  if(!systemDefault&&!platformAdmin){
    const communications=workspaces.find(w=>w.id==="communications");
    if(communications)communications.groups.push(group("Platform",[live("platform-announcements","Platform Announcements","platform-announcements.html","Read official platform-wide notices.")]));
  }
  // Show the full planned catalog in ordinary verified navigation. This
  // exposes informational destinations only; the admitted role set is unchanged.
  const plannedCatalog=Boolean(ctx.verifiedRole);
  for(const workspace of workspaces){
    if(!plannedCatalog){
      const quiet=studentView||["classroom","preparation","personnel-self-service","staff-other"].includes(workspace.id);
      workspace.groups=workspace.groups.map(g=>({...g,items:g.items.filter(item=>!item[3]?.catalogOnly&&(!quiet||!item[3]?.future))})).filter(g=>g.items.length);
    }
  }
  const route=(location.pathname.split("/").pop()||"").toLowerCase();
  const rawRequestedWorkspace=new URLSearchParams(location.search).get("workspace")||"";
  const requestedWorkspace=systemDefault&&["system-analytics","directory","system"].includes(rawRequestedWorkspace)?
    "platform-admin":!systemDefault&&!studentView&&rawRequestedWorkspace==="analytics"?"classroom":rawRequestedWorkspace;
  const routePath=value=>String(value||"").split("#")[0].split("?")[0].toLowerCase();
  const routeQueryMatches=value=>{
    const raw=String(value||""),query=raw.includes("?")?raw.split("?")[1].split("#")[0]:"";
    if(!query)return true;
    const expected=new URLSearchParams(query),actual=new URLSearchParams(location.search);
    for(const [key,value] of expected){
      if(["offering","offeringId"].includes(key)&&!actual.has(key))continue;
      if(key==="view"&&!actual.has("view")&&["review","classes"].includes(value))continue;
      if(actual.get(key)!==value)return false;
    }
    return true;
  };
  const alias=studentView?new Map([["school-student-assessments.html","student-assessments.html"],["student-dashboard.html",modelCtx.hasSchoolStudent?"school-student-projects.html":"student-dashboard.html"],["student-settings.html",modelCtx.hasSchoolStudent?"school-student-settings.html":"student-settings.html"]]):new Map();
  const comparableRoute=alias.get(route)||route;
  const itemMatches=item=>item[2]&&routePath(item[2])===comparableRoute&&routeQueryMatches(item[2]);
  const workspaceMatches=w=>
    (routePath(w.route)===route&&routeQueryMatches(w.route))||w.groups.some(g=>g.items.some(itemMatches));
  // Existing administrator/registrar landing pages also serve operational
  // workspaces. An explicit Home context keeps those ordinary operational
  // routes and deep links intact while reusing their dashboard content.
  const sharedLanding=systemDefault||(!studentView&&(schoolAdminView||registrarView));
  const landingRoute=systemDefault?"platform-operations.html":studentView?"student-home.html":
    schoolAdminView?"school-admin.html":registrarView?"school-enrollment.html":"teacher-home.html";
  let homeRoute=landingRoute+(sharedLanding?"?workspace=home":"");
  const home=ws("home","Home",homeRoute,"Your dashboard, opportunities, platform news and applications",[
    group("Dashboard",[live("home-overview","Overview",homeRoute,"Open your role-specific dashboard.")]),
    group("Discover",[
      live("opportunities","Opportunity Hunter","opportunities.html?workspace=home"),
      live("pulse","Adminerva Pulse","pulse.html?workspace=home")
    ]),
    group("Apps & Updates",[
      live("downloads","Apps & Downloads","downloads.html?workspace=home"),
      live("home-updates","What's New","patch-notes.html?workspace=home")
    ])
  ]);
  if(plannedCatalog){
    home.groups.push(group("My Day",[planned("home-action-center","Action Center","Bring assigned tasks, deadlines and approvals into one place.",["Review tasks","Open next action"]),planned("home-calendar","School Calendar","Review relevant events, deadlines and scheduled activities.",["View today","View calendar"])]));
    for(const workspace of [home,...workspaces])for(const g of workspace.groups)for(const item of g.items)if(item[3]?.future){
      item[2]="future-workspace.html?workspace="+encodeURIComponent(workspace.id)+"&feature="+encodeURIComponent(item[0]);
      item[3]={...item[3],plannedPage:true};
    }
  }
  workspaces.unshift(home);
  const isHome=routePath(landingRoute)===route&&
    (requestedWorkspace==="home"||(!sharedLanding&&!requestedWorkspace));
  const adminRoutes=new Set(["people-access.html","school-enrollment.html","school-student-records.html","school-classes.html","school-academic-structure.html","school-academic-configuration.html","school-profile.html","school-grading-schemes.html","school-attendance.html","school-class-records.html","school-admin.html"]);
  const adminWorkspace=schoolAdminView&&adminRoutes.has(route)?workspaces.find(w=>w.id==="school-admin"):null;
  const requestedFeature=new URLSearchParams(location.search).get("feature")||"";
  const reservedWorkspace=route==="future-workspace.html"?workspaces.find(w=>w.id===requestedWorkspace):null;
  const reservedFeature=plannedCatalog&&reservedWorkspace&&requestedFeature?reservedWorkspace.groups.flatMap(g=>g.items).find(i=>i[0]===requestedFeature&&i[3]?.future):null;
  const activeWorkspace=route==="future-workspace.html"?(reservedWorkspace&&(!requestedFeature||reservedFeature)?reservedWorkspace:null):isHome?home:(adminWorkspace||workspaces.find(w=>w.id===requestedWorkspace&&workspaceMatches(w))||
    workspaces.find(w=>w.id!=="home"&&workspaceMatches(w))||
    (route!==routePath(landingRoute)&&workspaceMatches(home)?home:null));
  const groups=activeWorkspace?.groups||[];
  if(!studentView&&activeWorkspace?.id==="classroom"){
    const query=new URLSearchParams(location.search);
    const offering=query.get("offeringId")||(route==="class-record.html"?query.get("offering"):"");
    if(offering&&/^[A-Za-z0-9_-]{1,330}$/.test(offering)){
      activeWorkspace.route="teacher-classroom.html?offeringId="+encodeURIComponent(offering);
      for(const g of groups)for(const item of g.items){
        const path=String(item[2]||"").split(/[?#]/)[0];
        if(!["teacher-classroom.html","school-gradebook.html","class-record.html","teacher-analytics.html"].includes(path))continue;
        const [url,hash]=item[2].split("#");
        item[2]=url+(url.includes("?")?"&":"?")+(path==="class-record.html"?"offering":"offeringId")+"="+encodeURIComponent(offering)+(hash?"#"+hash:"");
      }
    }
  }
  const sectionize=definitions=>{
    const byId=new Map(workspaces.map(item=>[item.id,item]));
    const used=new Set(["home"]),sections=[{id:"home",label:"Home",items:[home]}];
    for(const definition of definitions){
      const items=definition.ids.map(id=>byId.get(id)).filter(Boolean);
      items.forEach(item=>used.add(item.id));
      if(items.length)sections.push({id:definition.id,label:definition.label,items});
    }
    const remaining=workspaces.filter(item=>!used.has(item.id));
    if(remaining.length)sections.push({id:"other",label:"Other",items:remaining});
    return sections;
  };
  const workspaceSections=systemDefault?sectionize([
      {id:"administration",label:"Platform Administration",ids:["platform-admin"]},
      {id:"governance",label:"Governance & Ecosystem",ids:["platform-governance","platform-integrations","platform-communications"]},
      {id:"support",label:"Support",ids:["platform-support"]}
    ]):studentView?sectionize([
      {id:"learning",label:"Learning",ids:["classroom","student-progress","games","laboratory"]},
      {id:"services",label:"Student Services",ids:["student-services","communications"]},
      {id:"support",label:"Support & Information",ids:["student-other"]}
    ]):registrarOnly?sectionize([
      {id:"registrar",label:"Registrar & SIS",ids:["registrar","communications"]}
    ]):sectionize([
      {id:"teaching",label:"Academics & Teaching",ids:["department","classroom","advisory","preparation"]},
      {id:"technology",label:"Technology",ids:["repository"]},
      {id:"personnel",label:"Personal & Employment",ids:["personnel-self-service"]},
      {id:"support",label:"Support",ids:["staff-other"]},
      {id:"school-core",label:"School Administration & SIS",ids:["school-admin","registrar"]},
      {id:"business",label:"Finance & Personnel Operations",ids:["finance","hr"]},
      {id:"school-services",label:"Student Welfare & Campus Operations",ids:["health-services","operations"]},
      {id:"institutional",label:"Institutional Services",ids:["communications","documents-compliance"]}
    ]);
  const allItems=workspaces.flatMap(w=>w.groups.flatMap(g=>g.items));
  const matchingItems=groups.flatMap(g=>g.items).filter(itemMatches);
  const hash=location.hash||"";
  const currentItem=route==="future-workspace.html"?(reservedFeature||null):(route==="owner-schools.html"?matchingItems.find(item=>String(item[2]).startsWith("owner-schools.html?view=")):null)||matchingItems.find(item=>hash&&String(item[2]).endsWith(hash))||
    matchingItems.find(item=>!String(item[2]).includes("#"))||matchingItems[0]||allItems.find(itemMatches)||null;
  // Decorate only after route ownership is resolved. An explicit verified school
  // is a navigation hint, never a grant; private pages still validate access.
  const schoolId=!systemDefault&&!platformAdmin?ctx.verifiedSchoolId:"";
  if(schoolId){
    homeRoute=schoolScopedRoute(homeRoute,schoolId);
    for(const workspace of workspaces){
      workspace.route=schoolScopedRoute(workspace.route,schoolId);
      for(const group of workspace.groups)for(const item of group.items){if(item[2])item[2]=schoolScopedRoute(item[2],schoolId);}
    }
  }
  const currentPage=isHome?"Overview":currentItem?.[1]||activeWorkspace?.label||"Adminerva";
  const currentArea=isHome?"Home":activeWorkspace?.label||"Adminerva";
  const currentGroup=groups.find(group=>group.items.includes(currentItem));
  const breadcrumbs=activeWorkspace?[{label:currentArea,route:activeWorkspace.route},
    ...(currentGroup&&currentGroup.name!==currentPage&&currentGroup.name!==currentArea?[{label:currentGroup.name,route:null}]:[]),
    ...(currentPage!==currentArea?[{label:currentPage,route:null}]:[])]:[];

  return {
    workspaces,workspaceSections,activeWorkspaceId:activeWorkspace?.id||null,groups,currentItem,
    currentPage,currentArea,breadcrumbs,plannedCatalog,
    plannedWorkspace:route==="future-workspace.html"&&activeWorkspace?activeWorkspace:null,
    plannedFeature:reservedFeature||null,
    currentRoute:isHome?homeRoute:(currentItem?.[2]||activeWorkspace?.route||null),
    workspaceRoute:activeWorkspace?.route||null,
    homeRoute,
    homeLabel:"Home",
    roleLabel:systemDefault?"System administrator":studentView?"Student":
      schoolAdminView?(ctx.hasSchoolTeacher?"School administrator · Teacher":"School administrator"):
      registrarView?(teacherView?"Registrar · Teacher":"Registrar"):"Teacher",
    systemDefault,studentView,schoolAdminView,registrarView,platformAdmin
  };
}

/** Number of leading context groups that fit while reserving the overflow trigger. */
export function contextualGroupLimit(widths,available,moreWidth,gap=4){
  if(widths.reduce((sum,width)=>sum+width,0)+gap*Math.max(0,widths.length-1)<=available)return widths.length;
  let used=moreWidth,count=0;
  for(const width of widths){if(used+gap+width>available)break;used+=gap+width;count++;}
  return count;
}

/** Preserve the selected school only on known authenticated academic/operations
 * destinations. Never forward private context to public content or external URLs. */
export function schoolScopedRoute(route,schoolId){
  if(typeof route!=="string"||typeof schoolId!=="string"||!/^[A-Za-z0-9_-]{1,330}$/.test(schoolId))return route;
  const [pathQuery,hash]=route.split("#"),[page,query=""]=pathQuery.split("?");
  if(!/^(school-(?:admin|enrollment|student-records|classes|academic-structure|academic-configuration|profile|grading-schemes|attendance|class-records|gradebook|student-projects|student-assessments|student-grades|student-settings)|people-access|teacher-(?:home|classroom|advisory|analytics|assessment-library)|student-(?:home|classroom|subject|assessments|attendance-officer)|class-record|schedule|future-workspace)\.html$/.test(page))return route;
  const params=new URLSearchParams(query);
  params.set("schoolId",schoolId);
  return page+"?"+params.toString()+(hash?"#"+hash:"");
}
