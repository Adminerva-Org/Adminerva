"use strict";
/**
 * Read-only school-administrator oversight for Class Record.
 * Teachers remain the owners of score corrections and finalization changes.
 */
const {getSchoolContext,TenantAccessError}=require("./tenant-access.js");
const {checkId,rowKey}=require("./school-academics.js");
const {resolveHistoricalRoster,validOrigin}=require("./school-class-record-historical.js");
const {custodyRef,originalSections,normalized,historicalCustodianRecord,originalOwnerUid,custodySourceDigest,verifiedOriginalMaximum,validCustody,verifiedSelfApprovalSource,historicalTeacherLead}=require("./school-legacy-custody.js");
const {FieldValue}=require("firebase-admin/firestore");
const {schemeMatchesOffering,schemeSpecificity}=require("./school-class-record.js");

const MAX_RECORDS=200;
const MAX_AUDIT_EVENTS=500;
const MAX_ASSIGNMENTS=500;
const MAX_SCHEMES=50;

function deny(code,message){throw new TenantAccessError(code,message)}
function millis(value){
  if(!value)return null;
  if(typeof value.toMillis==="function")return value.toMillis();
  if(value instanceof Date)return value.getTime();
  const numeric=Number(value);
  return Number.isFinite(numeric)?numeric:null;
}
function cleanVisibility(value){return value==="released"?"released":"hidden"}
function originalSavedGradeProof(row,assessmentId,schoolId,originalMaximum){
  if(row?.taskId!==assessmentId||typeof row.studentId!=="string"||
     row.schoolId&&row.schoolId!==schoolId||
     row.score===undefined||row.score===null||row.score===""||
     typeof row.score==="boolean")return false;
  const rawMaximum=row.maxScore===undefined||row.maxScore===null||row.maxScore===""?
    originalMaximum:row.maxScore;
  if(typeof rawMaximum==="boolean")return false;
  const value=Number(row.score),maximum=Number(rawMaximum);
  return Number.isFinite(value)&&value>=0&&Number.isFinite(maximum)&&maximum>0&&value<=maximum;
}
async function docsById(db,prefix,collection,ids){
  const unique=[...new Set(ids.filter(Boolean))];
  const docs=await Promise.all(unique.map(id=>db.doc(prefix+collection+"/"+id).get()));
  return new Map(docs.filter(doc=>doc.exists).map(doc=>[doc.id,doc.data()]));
}
function catalogName(map,id,fallback){
  const row=map.get(id);
  return row&&typeof row.name==="string"&&row.name.trim()?row.name.trim():fallback;
}
function actionLabel(action){
  return ({
    class_record_layout_saved:"Layout / student visibility changed",
    class_record_manual_scores_saved:"Manual scores changed",
    class_record_cell_status_saved:"Learner score status changed",
    class_record_period_finalized:"Period grade finalized",
    class_record_final_grade_released:"Final Grade released",
    class_record_final_grade_withdrawn:"Final Grade release withdrawn"
  })[action]||String(action||"Class Record activity");
}

// Candidate class membership is constrained by the explicitly selected
// academic period, subject and Primary Teacher; never infer a term from titles.
function sameRecoveryCohort(anchor,offering,schoolId){
  return !!anchor?.yearId&&!!anchor.termId&&!!anchor.subjectId&&!!anchor.primaryTeacherUid&&
    offering?.schoolId===schoolId&&offering.yearId===anchor.yearId&&
    offering.termId===anchor.termId&&offering.subjectId===anchor.subjectId&&
    offering.primaryTeacherUid===anchor.primaryTeacherUid&&offering.status!=="archived";
}
function markRecoveryOverlaps(rows){
  const seen=new Map(),conflicts=new Set();
  for(const row of rows){
    if(!row.eligible)continue;
    for(const person of new Set(row.matchedPersonIds||[])){
      if(seen.has(person)&&seen.get(person)!==row.offeringId){
        conflicts.add(seen.get(person));conflicts.add(row.offeringId);
      }else seen.set(person,row.offeringId);
    }
  }
  return rows.map(({matchedPersonIds,...row})=>conflicts.has(row.offeringId)?
    {...row,eligible:false,status:"overlapping_class_rosters"}:row);
}
const {originalReceipt,originalActivityGrade}=require("./school-legacy-recovery-sources.js");
const {findGradeBackedOriginalSources}=require("./school-legacy-source-discovery.js");
function createSchoolClassRecordAdminService({db,resolveUsers=null}){
  async function handle(request,recoverySource=null){
    const input=request.data||{};
    const ctx=await getSchoolContext({db,request,schoolId:input.schoolId,roles:["school_admin"]});
    const prefix="schools/"+ctx.schoolId+"/";

    if(ctx.compatibilityMode==="v4_only"&&["discover_legacy_custody_classes","preview_legacy_custody","approve_legacy_custody"].includes(input.action))
      deny("failed-precondition","Historical assessment recovery is not available in V4-only schools.");
    if(input.action==="inspect_legacy_custody_source"){
      // Exact-ID source verification is independent of V4 staffing. It is
      // read-only and returns only source metadata and aggregate evidence counts.
      if(ctx.platformOverride||ctx.compatibilityMode==="v4_only")
        deny("permission-denied","Only the originating school's active School Administrator may inspect original sources.");
      const assessmentId=checkId(String(input.assessmentId||""),"Original assessment ID",128);
      custodyRef(db,ctx.schoolId,assessmentId,"source-inspection");
      const original=await db.doc("assessments/"+assessmentId).get();
      if(!original.exists||!validOrigin(original.data(),ctx.schoolId))
        deny("not-found","No original assessment with this ID exists in the verified originating school.");
      const data=original.data(),owner=originalOwnerUid(data);
      if(owner===null)
        deny("failed-precondition","Conflicting legacy ownership fields require provenance review.");
      const [grades,evidence,receipts,activities]=await Promise.all([
        db.collection("student_grades").where("taskId","==",assessmentId).limit(501).get(),
        db.collection("assessment_evidence").where("assessmentId","==",assessmentId).limit(501).get(),
        db.collection("student_submissions").where("assessmentId","==",assessmentId).limit(501).get(),
        db.collection("activity_grades").where("taskId","==",assessmentId).limit(501).get()
      ]);
      const oversized=[grades,evidence,receipts,activities].some(page=>page.size===501);
      const validGrades=grades.docs.filter(doc=>{
        const row=doc.data();
        return row.taskId===assessmentId&&typeof row.studentId==="string"&&
          row.score!==undefined&&row.score!==null&&row.score!==""&&
          Number.isFinite(Number(row.score))&&(!row.schoolId||row.schoolId===ctx.schoolId);
      });
      return {assessmentId,title:String(data.title||data.name||"").slice(0,160),
        originalOwnerUid:owner,ownerMatchesSignedInAdmin:!!owner&&owner===ctx.uid,
        ownerField:typeof data.ownerUid==="string"&&data.ownerUid.trim()?"ownerUid":
          typeof data.ownerUID==="string"&&data.ownerUID.trim()?"ownerUID":"not_recorded",
        subject:String(data.subject||"").slice(0,120),
        originalSections:originalSections(data).slice(0,40),
        originalMaxScore:Number.isFinite(Number(data.maxScore))&&Number(data.maxScore)>0?Number(data.maxScore):null,
        gradeCount:validGrades.length,publishedCount:validGrades.filter(doc=>doc.data().published===true).length,
        unpublishedCount:validGrades.filter(doc=>doc.data().published!==true).length,
        evidenceCount:evidence.size,originalReceiptCount:receipts.size,activityGradeCount:activities.size,
        countsTruncated:oversized,
        originalOwnerNeedsReconciliation:!!owner&&owner!==ctx.uid&&!historicalCustodianRecord(data),
        message:oversized?"Source found; records exceed this bounded preview. Verify using paginated source inspection.":
          "Exact original assessment found. Source grades remain unchanged."};
    }
    if(input.action==="find_legacy_custody_sources"){
      // Discovery is not approval. Only a real School Administrator in the
      // original school can inspect original grade-backed source references.
      if(ctx.platformOverride)
        deny("permission-denied","An active School Administrator membership is required.");
      if(ctx.compatibilityMode==="v4_only")
        deny("failed-precondition","V4-only schools cannot search the original archive.");
      const offeringId=checkId(String(input.offeringId||""),"Official class offering",330);
      custodyRef(db,ctx.schoolId,"original_discovery",offeringId);
      const offering=await db.doc(prefix+"course_offerings/"+offeringId).get();
      if(!offering.exists||offering.data().schoolId!==ctx.schoolId)
        deny("not-found","Choose an official class in this school.");
      // Read-only source finding requires an official roster, not a V4 Primary
      // Teacher appointment. That is verified only when a class is linked.
      const teacherUid=String(offering.data().primaryTeacherUid||"");
      const enrollments=await db.collection(prefix+"enrollments").where("offeringId","==",offeringId).limit(101).get();
      if(enrollments.size>=101)
        deny("resource-exhausted","The official roster needs pagination before historical recovery.");
      const active=enrollments.docs.filter(doc=>doc.data().schoolId===ctx.schoolId&&
        doc.data().offeringId===offeringId&&doc.data().status==="active");
      if(!active.length)return {candidates:[],message:"This class has no active verified learners."};
      const people=await Promise.all(active.map(doc=>db.doc(prefix+"people/"+doc.data().personId).get()));
      const roster=active.map((doc,index)=>{
        const person=people[index].exists&&people[index].data().schoolId===ctx.schoolId?
          people[index].data():null;
        return {personId:doc.data().personId,authUid:person?.authUid||"",
          legacyStudentIds:Array.isArray(person?.legacyStudentIds)?person.legacyStudentIds:[]};
      });
      const identities=await resolveHistoricalRoster({db,schoolId:ctx.schoolId,roster,resolveUsers});
      const found=await findGradeBackedOriginalSources({db,schoolId:ctx.schoolId,
        titleQuery:String(input.query||""),identities,rosterSize:roster.length,
        currentTeacherUid:"",allowVerifiedTeacherOwned:true});
      return {candidates:found.candidates.map(({task,...row})=>row),
        missingOriginalCount:found.missingOriginalCount,
        message:found.candidates.length?"Source candidates require original custody verification.":
          found.missingOriginalCount?"Historical grade groups have missing original metadata. Do not recreate the assessment or scores.":
          "No original source has enough verified student-grade evidence for this class and title."};
    }
    if(input.action==="discover_legacy_custody_classes"){
      if(ctx.platformOverride)
        deny("permission-denied","Use an active school administrator membership.");
      const assessmentId=checkId(String(input.assessmentId||""),"Original assessment ID",128);
      const anchorId=checkId(String(input.offeringId||""),"Destination class",330);
      // Restrict the root legacy collection to its verified originating school.
      custodyRef(db,ctx.schoolId,assessmentId,anchorId);
      const [original,anchorDoc]=await Promise.all([
        db.doc("assessments/"+assessmentId).get(),
        db.doc(prefix+"course_offerings/"+anchorId).get()
      ]);
      if(!original.exists||!validOrigin(original.data(),ctx.schoolId)||originalOwnerUid(original.data())===null||
         !anchorDoc.exists||anchorDoc.data().schoolId!==ctx.schoolId||
         !anchorDoc.data().yearId||!anchorDoc.data().termId||!anchorDoc.data().subjectId||
         anchorDoc.data().status==="archived")
        deny("not-found","Original assessment or destination class is unavailable for historical recovery.");
      const anchor=anchorDoc.data(),data=original.data();
      const lead=await historicalTeacherLead({db,schoolId:ctx.schoolId,offeringId:anchorId,offering:anchor});
      const teacherUid=lead.primaryTeacherUid;
      if(!teacherUid)
        deny("failed-precondition","This class has no uniquely verified Primary Teacher. Resolve its active teacher appointments in Classes & Scheduling.");
      if(originalOwnerUid(data)===teacherUid)
        deny("failed-precondition","The current class teacher already owns this assessment. Import the original source into My Assessments instead of requesting delegated custody.");
      const [offeringPage,receiptPage,gradePage,grants,earlierReceipts,activityPage]=await Promise.all([
        db.collection(prefix+"course_offerings").where("primaryTeacherUid","==",teacherUid).limit(101).get(),
        db.collection("assessment_evidence").where("assessmentId","==",assessmentId).limit(501).get(),
        db.collection("student_grades").where("taskId","==",assessmentId).limit(501).get(),
        db.collection(prefix+"legacy_assessment_custody").where("assessmentId","==",assessmentId).limit(101).get(),
        db.collection("student_submissions").where("assessmentId","==",assessmentId).limit(501).get(),
        db.collection("activity_grades").where("taskId","==",assessmentId).limit(501).get()
      ]);
      if(offeringPage.size>=101||receiptPage.size>=501||gradePage.size>=501||grants.size>=101||earlierReceipts.size>=501||activityPage.size>=501)
        deny("resource-exhausted","Historical recovery requires pagination for this source or teacher.");
      // Older offerings have a sole active teacher but no explicit lead field.
      // Include the already selected anchor without rewriting its staffing data.
      const selectedSnapshot={id:anchorId,data:()=>({...anchor,primaryTeacherUid:teacherUid})};
      const candidates=new Map([...offeringPage.docs,selectedSnapshot].map(doc=>[doc.id,doc]));
      const verifiedAnchor={...anchor,primaryTeacherUid:teacherUid};
      const offerings=[...candidates.values()].filter(doc=>sameRecoveryCohort(verifiedAnchor,doc.data(),ctx.schoolId));
      if(offerings.length>12)deny("resource-exhausted","More than 12 matching classes. Verify individual classes instead.");
      const sections=originalSections(data);
      const sectionNames=await docsById(db,prefix,"sections",offerings.map(doc=>doc.data().sectionId));
      const schoolGrants=grants.docs.map(doc=>doc.data()).filter(row=>row.schoolId===ctx.schoolId);
      const existing=new Map(schoolGrants.filter(row=>row.status==="active").map(row=>[row.offeringId,row]));
      const rows=[];
      // Bounded concurrency and shared immutable source snapshots for preview.
      for(let offset=0;offset<offerings.length;offset+=3){
        const batch=offerings.slice(offset,offset+3);
        rows.push(...await Promise.all(batch.map(async doc=>{
          const offering=doc.data(),sectionName=catalogName(sectionNames,offering.sectionId,offering.sectionId);
          const selected=doc.id===anchorId?String(input.originalSection||"").trim():"";
          const originalSection=sections.find(section=>normalized(section)===normalized(selected||sectionName))||"";
          const label={offeringId:doc.id,sectionName,originalSection};
          if(sections.length&&!originalSection)return {...label,eligible:false,status:"original_section_review_required"};
          try{
            const preview=await handle({...request,data:{schoolId:ctx.schoolId,action:"preview_legacy_custody",
              assessmentId,offeringId:doc.id,originalSection}},{assessmentId,original,receiptPage,gradePage,earlierReceipts,activityPage});
            const prior=existing.get(doc.id);
            if(prior)return {...preview,...label,eligible:false,status:validCustody(prior,{
              schoolId:ctx.schoolId,assessmentId,offeringId:doc.id,teacherUid:offering.primaryTeacherUid,task:data
            })?"already_approved":"existing_custody_review_required"};
            const matched=new Set(preview.matchedPersonIds||[]);
            const legacy=new Set(preview.matchedLegacyIds||[]);
            const overlaps=schoolGrants.some(grant=>grant.offeringId!==doc.id&&
              (!sections.length||grant.sectionProof==="assessment_student_identity"||grant.status==="active")&&
              ((grant.verifiedPersonIds||[]).some(id=>matched.has(id))||
               (grant.verifiedLegacyStudentIds||[]).some(id=>legacy.has(id))));
            return {...preview,...label,...(overlaps?{eligible:false,status:"overlapping_class_rosters"}:{})};
          }catch(error){
            if(!(error instanceof TenantAccessError))throw error;
            return {...label,eligible:false,status:"verification_required",message:error.message};
          }
        })));
      }
      return {assessmentId,originalTitle:String(data.title||""),originalSections:sections,
        candidates:markRecoveryOverlaps(rows).map(({matchedLegacyIds,originalOwnerUid,teacherUid,...row})=>row)
          .sort((a,b)=>a.sectionName.localeCompare(b.sectionName))};
    }
    if(["preview_legacy_custody","approve_legacy_custody","revoke_legacy_custody"].includes(input.action)){
      // School Admin verifies original provenance; Platform/System Admin never
      // silently acquires School Admin authority over historical grading.
      if(ctx.platformOverride)
        deny("permission-denied","Use an active school-administrator membership to approve historical academic custody.");
      const assessmentId=checkId(String(input.assessmentId||""),"Original assessment ID",128),
        offeringId=checkId(String(input.offeringId||""),"Official class offering",330);
      const originalRef=db.doc("assessments/"+assessmentId),
        offeringRef=db.doc(prefix+"course_offerings/"+offeringId),
        grantRef=custodyRef(db,ctx.schoolId,assessmentId,offeringId);
      if(input.action==="revoke_legacy_custody"){
        const reason=String(input.reason||"").trim();
        if(reason.length<20||reason.length>500)
          deny("invalid-argument","Explain the historical custody revocation (20–500 characters).");
        await db.runTransaction(async tx=>{
          const [grant,original,approver]=await Promise.all([
            tx.get(grantRef),tx.get(originalRef),tx.get(db.doc(prefix+"memberships/"+ctx.uid))
          ]);
          if(!approver.exists||approver.data().schoolId!==ctx.schoolId||
             approver.data().status!=="active"||
             !approver.data().roles?.includes("school_admin"))
            deny("permission-denied","A current active School Administrator must authorize custody changes.");
          if(!grant.exists||grant.data().schoolId!==ctx.schoolId||
            grant.data().assessmentId!==assessmentId||grant.data().offeringId!==offeringId||
            grant.data().status!=="active")
            deny("failed-precondition","No active historical custody grant exists for this class and assessment.");
          tx.update(grantRef,{status:"revoked",revokedAt:FieldValue.serverTimestamp(),
            revokedBySchoolAdminUid:ctx.uid,revokedReason:reason});
          tx.create(db.collection(prefix+"class_record_audit").doc(),{
            schoolId:ctx.schoolId,offeringId,assessmentId,actorUid:ctx.uid,
            action:"legacy_assessment_custody_revoked",reason,
            priorTeacherUid:grant.data().teacherUid,createdAt:FieldValue.serverTimestamp()
          });
        });
        return {status:"revoked",assessmentId,offeringId};
      }
      const cached=input.action==="preview_legacy_custody"&&recoverySource?.assessmentId===assessmentId?recoverySource:null;
      const [original,offering]=await Promise.all([cached?Promise.resolve(cached.original):originalRef.get(),offeringRef.get()]);
      if(!original.exists||!validOrigin(original.data(),ctx.schoolId)||
         !offering.exists||offering.data().schoolId!==ctx.schoolId)
        deny("not-found","Original assessment and official class must belong to the verified legacy school.");
      if(originalOwnerUid(original.data())===null)
        deny("failed-precondition","Conflicting original owner fields require an explicit provenance review.");
      const data=original.data(),classData=offering.data(),
        lead=await historicalTeacherLead({db,schoolId:ctx.schoolId,offeringId,offering:classData}),
        teacherUid=lead.primaryTeacherUid;
      if(!teacherUid)
        deny("failed-precondition","This class has no uniquely verified Primary Teacher. Check its active teacher appointments in Classes & Scheduling.");
      if(originalOwnerUid(data)===teacherUid)
        deny("failed-precondition","The class Primary Teacher already owns this original assessment. Use the original-owner import workflow.");
      // School Admin authority is independent of being the class teacher.
      // When the only School Admin also teaches, verified original graded
      // evidence can justify a scoped, audited self-approved historical grant.
      // No assertion of original ownership is made and no grades are copied.
      const sections=originalSections(data),identityOnly=sections.length===0;
      const section=identityOnly?"":String(input.originalSection||"").trim();
      if(!identityOnly&&!sections.some(value=>normalized(value)===normalized(section)))
        deny("failed-precondition","Choose an original section: "+sections.slice(0,12).join(", "));
      if(identityOnly&&(data.schemaVersion===3||data.submissionSource==="studio"||data.assessmentFormat==="studio_code"))
        deny("failed-precondition","Sectionless custody currently supports original Repository Management GitHub assessments only.");
      const [assignment,membership,enrollments]=await Promise.all([
        db.doc(prefix+"staff_assignments/"+rowKey(teacherUid,offeringId)).get(),
        db.doc(prefix+"memberships/"+teacherUid).get(),
        db.collection(prefix+"enrollments").where("offeringId","==",offeringId).limit(101).get()
      ]);
      if(!assignment.exists||assignment.data().schoolId!==ctx.schoolId||
         assignment.data().teacherUid!==teacherUid||assignment.data().offeringId!==offeringId||
         assignment.data().status!=="active"||
         !membership.exists||membership.data().schoolId!==ctx.schoolId||
         membership.data().status!=="active"||!membership.data().roles?.includes("teacher"))
        deny("permission-denied","The current Primary Teacher must have an active school appointment to this class.");
      if(enrollments.size>=101)
        deny("resource-exhausted","This class roster needs pagination before historical custody can be approved.");
      const active=enrollments.docs.filter(doc=>doc.data().schoolId===ctx.schoolId&&
        doc.data().status==="active"&&doc.data().offeringId===offeringId);
      const people=await Promise.all(active.map(doc=>db.doc(prefix+"people/"+doc.data().personId).get()));
      const roster=active.map((row,i)=>{
        const person=people[i].exists&&people[i].data().schoolId===ctx.schoolId?people[i].data():null;
        return {personId:row.data().personId,authUid:person?.authUid||"",
          legacyStudentIds:Array.isArray(person?.legacyStudentIds)?person.legacyStudentIds:[]};
      });
      if(!roster.length)deny("failed-precondition","The selected class has no official active student roster.");
      const identities=await resolveHistoricalRoster({db,schoolId:ctx.schoolId,roster,resolveUsers});
      const ids=[...identities.keys()];
      if(ids.length>350)deny("resource-exhausted","Historic identity reconciliation exceeds safe class size.");
      const validStudentIds=[];
      if(identityOnly)validStudentIds.push(...ids);
      else for(let offset=0;offset<ids.length;offset+=100){
        const chunk=ids.slice(offset,offset+100);
        const snapshots=await db.getAll(...chunk.map(id=>db.doc("students/"+id)));
        for(let i=0;i<chunk.length;i++){
          const record=snapshots[i].exists?snapshots[i].data():null;
          if(normalized(record?.section||record?.sectionName||record?.classSection)===normalized(section))
            validStudentIds.push(chunk[i]);
        }
      }
      let verifiedPeople=new Set(validStudentIds.map(id=>identities.get(id)));
      // A targetSections list could be only a teacher's unpublished
      // preparation. Require assessment-specific original student evidence
      // (a real submission receipt, or an existing grade) before delegation.
      const verifiedIds=new Set(validStudentIds);
      const [receiptPage,gradePage,earlierReceipts,activityPage]=cached?[cached.receiptPage,cached.gradePage,cached.earlierReceipts,cached.activityPage]:await Promise.all([
        db.collection("assessment_evidence").where("assessmentId","==",assessmentId).limit(501).get(),
        db.collection("student_grades").where("taskId","==",assessmentId).limit(501).get(),
        db.collection("student_submissions").where("assessmentId","==",assessmentId).limit(501).get(),
        db.collection("activity_grades").where("taskId","==",assessmentId).limit(501).get()
      ]);
      if([receiptPage,gradePage,earlierReceipts,activityPage].some(page=>page.size>=501))
        deny("resource-exhausted","Historical assessment source evidence requires paginated verification.");
      const sourceProof=new Set();
      for(const receipt of receiptPage.docs){
        const evidence=receipt.data();
        if(evidence.assessmentId===assessmentId&&verifiedIds.has(evidence.studentId)&&
           (!evidence.schoolId||evidence.schoolId===ctx.schoolId)&&
           evidence.submittedAt)sourceProof.add(evidence.studentId);
      }
      for(const row of gradePage.docs){
        const grade=row.data();
        if(verifiedIds.has(grade.studentId)&&
           originalSavedGradeProof(grade,assessmentId,ctx.schoolId,data.maxScore))
          sourceProof.add(grade.studentId);
      }
      for(const doc of earlierReceipts.docs){const row=originalReceipt(doc,assessmentId);if(row&&
        (!doc.data().schoolId||doc.data().schoolId===ctx.schoolId)&&
        verifiedIds.has(row.studentId)&&(identityOnly||normalized(row.section)===normalized(section)))sourceProof.add(row.studentId);}
      for(const doc of activityPage.docs){const row=originalActivityGrade(doc,assessmentId);if(row&&
        (!row.schoolId||row.schoolId===ctx.schoolId)&&
        verifiedIds.has(row.studentId)&&(identityOnly||normalized(row.section)===normalized(section)))sourceProof.add(row.studentId);
      }
      if(identityOnly){
        validStudentIds.splice(0,validStudentIds.length,...validStudentIds.filter(id=>sourceProof.has(id)));
        verifiedPeople=new Set(validStudentIds.map(id=>identities.get(id)));
      }
      const scoreBasis=verifiedOriginalMaximum(data,gradePage.docs.map(row=>row.data()),assessmentId,validStudentIds);
      const maximum=scoreBasis?.maximum??null;
      const required=roster.length===1?1:Math.max(2,Math.ceil(roster.length/3));
      const ownershipProof=historicalCustodianRecord(data)?"legacy_custodian":"verified_original_roster_grades";
      // A teacher-owned private preparation cannot be claimed through School
      // Admin custody merely because two students share the same old section.
      // For original teacher-owned issued work require assessment-specific
      // saved grades for the required number of DISTINCT verified people.
      const issuedGradePeople=new Set(gradePage.docs.map(doc=>doc.data())
        .filter(grade=>verifiedIds.has(grade.studentId)&&
          originalSavedGradeProof(grade,assessmentId,ctx.schoolId,data.maxScore))
        .map(grade=>identities.get(grade.studentId)).filter(Boolean));
      const issuanceVerified=ownershipProof==="legacy_custodian"||issuedGradePeople.size>=required;
      const selfApproval=teacherUid===ctx.uid;
      // Original submitted checkpoints establish issuance for both older
      // administrator-held and teacher-owned originals. Reuse the custody
      // validator's threshold so 26 verified learners out of 35 (minimum 12)
      // cannot be rejected by an unrelated ownership-classification test.
      const issuedSourcePeople=new Set([...sourceProof].map(id=>identities.get(id)).filter(Boolean));
      const selfApprovalSourceReady=verifiedSelfApprovalSource(ownershipProof,
        issuedSourcePeople.size,roster.length);
      const preview={assessmentId,offeringId,originalTitle:String(data.title||""),ownershipProof,
        originalSubject:String(data.subject||""),originalSection:section,teacherAssignmentSource:lead.primarySource,
        sectionProof:identityOnly?"assessment_student_identity":"original_deployed_section",
        originalMaxScore:maximum,maximumProof:scoreBasis?.proof||"unresolved",teacherUid,originalOwnerUid:String(originalOwnerUid(data)||""),
        verifiedStudentCount:verifiedPeople.size,requiredStudentCount:required,
        rosterCount:roster.length,originalSourceRecordCount:sourceProof.size,
        verifiedOriginalGradeStudentCount:issuedGradePeople.size,
        verifiedOriginalSourceStudentCount:issuedSourcePeople.size,
        eligible:!!scoreBasis&&verifiedPeople.size>=required&&sourceProof.size>0&&
          (selfApproval?selfApprovalSourceReady:issuanceVerified),
        approvalAllowed:!selfApproval||selfApprovalSourceReady,
        approvalMode:selfApproval?"school_admin_verified_own_class":"school_admin_verified_class",
        status:!scoreBasis?"maximum_reconciliation_required":verifiedPeople.size<required?"identity_reconciliation_required":
          sourceProof.size===0?"original_submission_or_grade_not_found":
          selfApproval&&!selfApprovalSourceReady?"self_approval_source_evidence_required":
          !issuanceVerified&&!selfApproval?"historical_issuance_not_verified":"ready_for_school_admin_approval"};
      if(input.action==="preview_legacy_custody")return cached?{...preview,matchedPersonIds:[...verifiedPeople],matchedLegacyIds:validStudentIds}:preview;
      if(!preview.eligible)
        deny("failed-precondition",!scoreBasis?"Original score maximum is missing, inconsistent or invalid. Verify it from original records before approving.":"Verify original roster identities AND at least one assessment-specific student submission or saved original grade before approving custody.");
      // The selected action is the administrator's approval. All custody
      // evidence is server-verified; demanding a repeated title and an
      // administrator-written explanation does not strengthen provenance.
      // Keep a useful, deterministic audit reason derived from source facts.
      const reason="Verified historical source "+assessmentId+" for official class "+offeringId+
        "; original owner "+String(originalOwnerUid(data)||"unrecorded")+
        "; "+verifiedPeople.size+" of "+roster.length+" learners matched"+
        "; "+sourceProof.size+" matching source records; original grades unchanged.";
      await db.runTransaction(async tx=>{
        const [current,task,classRecord,appointment,member,approver,priorCustody,freshGrades,
          freshEvidence,freshReceipts,freshActivities]=await Promise.all([
          tx.get(grantRef),tx.get(originalRef),tx.get(offeringRef),
          tx.get(db.doc(prefix+"staff_assignments/"+rowKey(teacherUid,offeringId))),
          tx.get(db.doc(prefix+"memberships/"+teacherUid)),
          tx.get(db.doc(prefix+"memberships/"+ctx.uid)),
          tx.get(db.collection(prefix+"legacy_assessment_custody").where("assessmentId","==",assessmentId).limit(101)),
          tx.get(db.collection("student_grades").where("taskId","==",assessmentId).limit(501)),
          tx.get(db.collection("assessment_evidence").where("assessmentId","==",assessmentId).limit(501)),
          tx.get(db.collection("student_submissions").where("assessmentId","==",assessmentId).limit(501)),
          tx.get(db.collection("activity_grades").where("taskId","==",assessmentId).limit(501))
        ]);
        if(!approver.exists||approver.data().schoolId!==ctx.schoolId||
           approver.data().status!=="active"||
           !approver.data().roles?.includes("school_admin"))
          deny("permission-denied","A current active School Administrator must authorize custody changes.");
        if(current.exists&&current.data().status==="active")
          deny("already-exists","This legacy source is already verified for this offering.");
        if(priorCustody.size>=101)deny("resource-exhausted","Historical custody needs paginated reconciliation.");
        const selected=new Set(validStudentIds);
        if(priorCustody.docs.some(doc=>{
          const other=doc.data();
          return other.schoolId===ctx.schoolId&&other.offeringId!==offeringId&&
            (identityOnly||other.sectionProof==="assessment_student_identity")&&
            ((other.verifiedLegacyStudentIds||[]).some(id=>selected.has(id))||
             (other.verifiedPersonIds||[]).some(id=>verifiedPeople.has(id)));
        }))deny("failed-precondition","An original student record is already reserved for another official class. Reconcile the earlier custody before linking.");
        const freshBasis=task.exists&&freshGrades.size<501?
          verifiedOriginalMaximum(task.data(),freshGrades.docs.map(row=>row.data()),assessmentId,validStudentIds):null;
        if(!freshBasis||freshBasis.maximum!==maximum||freshBasis.proof!==scoreBasis.proof)
          deny("failed-precondition","The verified original score maximum changed. Preview again.");
        if([freshEvidence,freshReceipts,freshActivities].some(page=>page.size>=501))
          deny("resource-exhausted","Historical submission evidence needs paginated verification.");
        if(ownershipProof==="verified_original_roster_grades"){
          const currentIssuerPeople=new Set(freshGrades.docs.map(doc=>doc.data())
            .filter(grade=>verifiedIds.has(grade.studentId)&&
              originalSavedGradeProof(grade,assessmentId,ctx.schoolId,task.data().maxScore))
            .map(grade=>identities.get(grade.studentId)).filter(Boolean));
          if((!selfApproval&&currentIssuerPeople.size<required)||
             currentIssuerPeople.size!==issuedGradePeople.size)
            deny("failed-precondition","The original issued assessment grade evidence changed. Verify again.");
        }
        if(selfApproval){
          // Recheck the exact verified source identities in the grant
          // transaction; submission evidence never creates a grade.
          const freshProof=new Set();
          for(const doc of freshEvidence.docs){
            const row=doc.data();
            if(row.assessmentId===assessmentId&&verifiedIds.has(row.studentId)&&
               (!row.schoolId||row.schoolId===ctx.schoolId)&&row.submittedAt)
              freshProof.add(row.studentId);
          }
          for(const doc of freshGrades.docs){
            const row=doc.data();
            if(verifiedIds.has(row.studentId)&&
               originalSavedGradeProof(row,assessmentId,ctx.schoolId,task.data().maxScore))
              freshProof.add(row.studentId);
          }
          for(const doc of freshReceipts.docs){
            const row=originalReceipt(doc,assessmentId);
            if(row&&(!doc.data().schoolId||doc.data().schoolId===ctx.schoolId)&&
               verifiedIds.has(row.studentId)&&
               (identityOnly||normalized(row.section)===normalized(section)))
              freshProof.add(row.studentId);
          }
          for(const doc of freshActivities.docs){
            const row=originalActivityGrade(doc,assessmentId);
            if(row&&(!row.schoolId||row.schoolId===ctx.schoolId)&&
               verifiedIds.has(row.studentId)&&
               (identityOnly||normalized(row.section)===normalized(section)))
              freshProof.add(row.studentId);
          }
          const freshSourcePeople=new Set([...freshProof].map(id=>identities.get(id)).filter(Boolean));
          if(!verifiedSelfApprovalSource(ownershipProof,freshSourcePeople.size,roster.length)||
             freshProof.size!==sourceProof.size||
             [...sourceProof].some(id=>!freshProof.has(id)))
            deny("failed-precondition","The original student submission/grade evidence changed. Verify this class again.");
        }
        const verifiedLead=classRecord.exists?
          await historicalTeacherLead({db,schoolId:ctx.schoolId,offeringId,offering:classRecord.data(),tx}):null;
        if(!task.exists||originalOwnerUid(task.data())===null||
           task.data().schoolId&&task.data().schoolId!==ctx.schoolId||
           String(task.data().title||"")!==preview.originalTitle||
           String(originalOwnerUid(task.data())||"")!==preview.originalOwnerUid||
           String(task.data().subject||"")!==preview.originalSubject||
           custodySourceDigest(task.data())!==custodySourceDigest(data)||

           (identityOnly?originalSections(task.data()).length!==0:
             !originalSections(task.data()).some(x=>normalized(x)===normalized(section)))||
           !classRecord.exists||classRecord.data().schoolId!==ctx.schoolId||
           !verifiedLead||verifiedLead.primaryTeacherUid!==teacherUid||
           !appointment.exists||appointment.data().status!=="active"||
           appointment.data().teacherUid!==teacherUid||appointment.data().offeringId!==offeringId||
           !member.exists||member.data().status!=="active"||
           !member.data().roles?.includes("teacher"))
          deny("failed-precondition","Original assessment or official teacher assignment changed during custody review.");
        tx.set(grantRef,{schoolId:ctx.schoolId,assessmentId,offeringId,teacherUid,ownershipProof,teacherAssignmentSource:verifiedLead.primarySource,
          selfApprovedBySchoolAdmin:selfApproval,
          selfApprovalGradePersonCount:selfApproval?issuedGradePeople.size:null,
          selfApprovalSourcePersonCount:selfApproval?issuedSourcePeople.size:null,
          selfApprovalSourceProof:selfApproval?"original_submissions_or_grades":null,
          originalOwnerUid:preview.originalOwnerUid,originalTitle:preview.originalTitle,
          originalSubject:preview.originalSubject,originalSection:section,sectionProof:preview.sectionProof,
          originalMaxScore:maximum,maximumProof:scoreBasis.proof,sourceDigest:custodySourceDigest(data),
          verifiedLegacyStudentIds:[...new Set(validStudentIds)].sort(),
          verifiedPersonIds:[...verifiedPeople].sort(),
          verifiedPersonCount:verifiedPeople.size,rosterCount:roster.length,
          status:"active",reviewReason:reason,reviewedBySchoolAdminUid:ctx.uid,
          reviewedAt:FieldValue.serverTimestamp(),revision:Number(current.data()?.revision||0)+1});
        tx.create(db.collection(prefix+"class_record_audit").doc(),{
          schoolId:ctx.schoolId,offeringId,assessmentId,actorUid:ctx.uid,
          action:"legacy_assessment_custody_approved",teacherUid,
          approvalMode:preview.approvalMode,selfApprovedBySchoolAdmin:selfApproval,
          selfApprovalGradePersonCount:selfApproval?issuedGradePeople.size:null,
          selfApprovalSourcePersonCount:selfApproval?issuedSourcePeople.size:null,
          selfApprovalSourceProof:selfApproval?"original_submissions_or_grades":null,
          originalSection:section,sectionProof:preview.sectionProof,originalMaxScore:maximum,maximumProof:scoreBasis.proof,verifiedPersonCount:verifiedPeople.size,reason,
          createdAt:FieldValue.serverTimestamp()
        });
      });
      return {...preview,status:"active",approved:true};
    }

    if(input.action==="overview"){
      const records=await db.collection(prefix+"class_records").limit(MAX_RECORDS+1).get();
      if(records.size>MAX_RECORDS)
        deny("resource-exhausted","Class Record oversight requires pagination for more than "+MAX_RECORDS+" records.");
      const rows=records.docs.filter(doc=>doc.data().schoolId===ctx.schoolId);
      const offeringIds=rows.map(doc=>doc.id);
      const [offeringDocs,finalizationDocs,assignments,schemes]=await Promise.all([
        Promise.all(offeringIds.map(id=>db.doc(prefix+"course_offerings/"+id).get())),
        Promise.all(offeringIds.map(id=>db.doc(prefix+"class_record_finalizations/"+id).get())),
        db.collection(prefix+"staff_assignments").where("status","==","active").limit(MAX_ASSIGNMENTS+1).get(),
        db.collection(prefix+"grading_schemes").where("status","==","active").limit(MAX_SCHEMES+1).get()
      ]);
      if(assignments.size>MAX_ASSIGNMENTS)
        deny("resource-exhausted","Active teacher assignments require pagination before Class Record oversight can load.");
      if(schemes.size>MAX_SCHEMES)
        deny("resource-exhausted","Active grading policies require pagination before Class Record oversight can load.");
      const activeSchemes=schemes.docs.filter(doc=>doc.data().schoolId===ctx.schoolId&&doc.data().status==="active");

      const offerings=new Map(offeringDocs.filter(doc=>doc.exists&&doc.data().schoolId===ctx.schoolId)
        .map(doc=>[doc.id,doc.data()]));
      const finalizations=new Map(finalizationDocs.filter(doc=>doc.exists&&doc.data().schoolId===ctx.schoolId)
        .map(doc=>[doc.id,doc.data()]));
      const assignmentRows=assignments.docs.map(doc=>doc.data()).filter(data=>
        data.schoolId===ctx.schoolId&&offeringIds.includes(data.offeringId)&&
        data.status==="active"&&typeof data.teacherUid==="string");
      const teacherUids=[...new Set(assignmentRows.map(row=>row.teacherUid))];
      const teacherDocs=await Promise.all(teacherUids.map(uid=>db.doc(prefix+"memberships/"+uid).get()));
      const teachers=new Map(teacherDocs.filter(doc=>doc.exists&&doc.data().schoolId===ctx.schoolId)
        .map(doc=>[doc.id,String(doc.data().displayName||"Teacher")]));

      const offeringRows=[...offerings.values()];
      const [programs,years,terms,sections,subjects]=await Promise.all([
        docsById(db,prefix,"academic_programs",offeringRows.map(row=>row.programId)),
        docsById(db,prefix,"academic_years",offeringRows.map(row=>row.yearId)),
        docsById(db,prefix,"terms",offeringRows.map(row=>row.termId)),
        docsById(db,prefix,"sections",offeringRows.map(row=>row.sectionId)),
        docsById(db,prefix,"subjects",offeringRows.map(row=>row.subjectId))
      ]);

      function gradingPolicyStatus(offering){
        if(!offering?.termId)return {state:"missing",label:"No grading policy",schemeId:null,schemeName:null};
        const periodType=String(terms.get(offering.termId)?.periodType||"term").trim().toLowerCase();
        const matches=activeSchemes.filter(doc=>
          schemeMatchesOffering(doc.data().applicability||{},offering,periodType))
          .map(doc=>({
            schemeId:doc.id,name:String(doc.data().name||"School grading policy"),
            revision:Number(doc.data().revision)||1,
            score:schemeSpecificity(doc.data().applicability||{})
          }))
          .sort((a,b)=>b.score-a.score||a.name.localeCompare(b.name,undefined,{sensitivity:"base"}));
        if(!matches.length)return {state:"missing",label:"No grading policy",schemeId:null,schemeName:null};
        const topScore=matches[0].score,top=matches.filter(row=>row.score===topScore);
        if(top.length>1)return {
          state:"ambiguous",label:"Policy conflict",schemeId:null,schemeName:null,
          conflicts:top.map(row=>({schemeId:row.schemeId,name:row.name,revision:row.revision}))
        };
        return {state:"resolved",label:top[0].name,schemeId:top[0].schemeId,
          schemeName:top[0].name,revision:top[0].revision,specificity:top[0].score};
      }

      const result=rows.map(doc=>{
        const sheet=doc.data(),offering=offerings.get(doc.id)||{},finalization=finalizations.get(doc.id)||null;
        const columns=Array.isArray(sheet.columns)?sheet.columns:[];
        const active=columns.filter(column=>column.archived!==true);
        const teacherNames=assignmentRows.filter(row=>row.offeringId===doc.id)
          .map(row=>teachers.get(row.teacherUid)||"Teacher")
          .sort((a,b)=>a.localeCompare(b,undefined,{sensitivity:"base"}));
        return {
          offeringId:doc.id,offeringStatus:String(offering.status||"historical"),
          programName:catalogName(programs,offering.programId,"Program"),
          yearName:catalogName(years,offering.yearId,"School year"),
          termName:catalogName(terms,offering.termId,"Academic period"),
          sectionName:catalogName(sections,offering.sectionId,"Section"),
          subjectName:catalogName(subjects,offering.subjectId,"Subject"),
          teacherNames,
          gradingPolicy:gradingPolicyStatus(offering),
          sheetRevision:Number(sheet.revision)||0,
          updatedAt:millis(sheet.updatedAt),
          activeColumnCount:active.length,
          archivedColumnCount:columns.filter(column=>column.archived===true).length,
          manualColumnCount:active.filter(column=>column.kind==="manual").length,
          assessmentColumnCount:active.filter(column=>column.kind==="assessment").length,
          releasedColumnCount:active.filter(column=>cleanVisibility(column.studentVisibility)==="released").length,
          finalization:finalization?{
            revision:Number(finalization.revision)||0,
            sheetRevision:Number(finalization.sheetRevision)||0,
            finalizedAt:millis(finalization.finalizedAt),
            releasedRevision:Number(finalization.releasedRevision)||0,
            releasedAt:millis(finalization.releasedAt),
            layoutChangedSinceFinalization:(Number(finalization.sheetRevision)||0)!==(Number(sheet.revision)||0)
          }:null
        };
      }).sort((a,b)=>
        (a.subjectName+" "+a.sectionName+" "+a.termName).localeCompare(
          b.subjectName+" "+b.sectionName+" "+b.termName,undefined,{sensitivity:"base"}));
      return {records:result,historicalRecoveryAllowed:ctx.compatibilityMode!=="v4_only"&&validOrigin({},ctx.schoolId)};
    }

    if(input.action==="audit"){
      const offeringId=checkId(String(input.offeringId||""),"Course offering ID",330);
      const [sheet,offering,audits]=await Promise.all([
        db.doc(prefix+"class_records/"+offeringId).get(),
        db.doc(prefix+"course_offerings/"+offeringId).get(),
        db.collection(prefix+"class_record_audit").where("offeringId","==",offeringId)
          .limit(MAX_AUDIT_EVENTS+1).get()
      ]);
      if(!sheet.exists||sheet.data().schoolId!==ctx.schoolId)
        deny("not-found","This Class Record is unavailable.");
      if(audits.size>MAX_AUDIT_EVENTS)
        deny("resource-exhausted","This Class Record has more than "+MAX_AUDIT_EVENTS+" audit events and requires pagination.");

      const offeringData=offering.exists&&offering.data().schoolId===ctx.schoolId?offering.data():{};
      const [programs,years,terms,sections,subjects]=await Promise.all([
        docsById(db,prefix,"academic_programs",[offeringData.programId]),
        docsById(db,prefix,"academic_years",[offeringData.yearId]),
        docsById(db,prefix,"terms",[offeringData.termId]),
        docsById(db,prefix,"sections",[offeringData.sectionId]),
        docsById(db,prefix,"subjects",[offeringData.subjectId])
      ]);

      const raw=audits.docs.map(doc=>({auditId:doc.id,...doc.data()}))
        .filter(row=>row.schoolId===ctx.schoolId&&row.offeringId===offeringId)
        .sort((a,b)=>(millis(b.createdAt)||0)-(millis(a.createdAt)||0));
      const actorUids=[...new Set(raw.map(row=>row.actorUid).filter(Boolean))];
      const actorDocs=await Promise.all(actorUids.map(uid=>db.doc(prefix+"memberships/"+uid).get()));
      const actorNames=new Map(actorDocs.filter(doc=>doc.exists&&doc.data().schoolId===ctx.schoolId)
        .map(doc=>[doc.id,String(doc.data().displayName||"School user")]));

      const personIds=[...new Set(raw.flatMap(row=>[
        row.personId,
        ...(Array.isArray(row.changes)?row.changes.map(change=>change?.personId):[])
      ]).filter(Boolean))];
      const peopleDocs=await Promise.all(personIds.map(id=>db.doc(prefix+"people/"+id).get()));
      const people=new Map(peopleDocs.filter(doc=>doc.exists&&doc.data().schoolId===ctx.schoolId)
        .map(doc=>[doc.id,String(doc.data().displayName||"Student")]));
      const columns=new Map((Array.isArray(sheet.data().columns)?sheet.data().columns:[])
        .map(column=>[column.columnId,column]));

      const events=raw.map(row=>({
        auditId:row.auditId,
        action:String(row.action||""),
        actionLabel:actionLabel(row.action),
        actorUid:row.actorUid||null,
        actorName:actorNames.get(row.actorUid)||"School user",
        createdAt:millis(row.createdAt),
        revision:Number(row.revision)||null,
        sheetRevision:Number(row.sheetRevision)||null,
        studentCount:Number(row.studentCount)||null,
        columnId:row.columnId||null,
        columnLabel:row.columnId?String(columns.get(row.columnId)?.label||"Class Record column"):null,
        personId:row.personId||null,
        personName:row.personId?people.get(row.personId)||"Student":null,
        beforeStatus:row.beforeStatus||null,
        afterStatus:row.afterStatus||null,
        gradeComputation:row.gradeComputation||null,
        categoryWeights:Array.isArray(row.categoryWeights)?row.categoryWeights:[],
        activeColumnCount:Number(row.activeColumnCount)||null,
        archivedColumnCount:Number(row.archivedColumnCount)||0,
        releasedColumnCount:Number(row.releasedColumnCount)||0,
        changes:Array.isArray(row.changes)?row.changes.map(change=>({
          personId:change.personId||null,
          personName:people.get(change.personId)||"Student",
          before:change.before===null||change.before===undefined?null:Number(change.before),
          after:change.after===null||change.after===undefined?null:Number(change.after)
        })):[],
        columnChanges:Array.isArray(row.columnChanges)?row.columnChanges.map(change=>({
          columnId:change.columnId||null,
          columnLabel:String(columns.get(change.columnId)?.label||change.after?.label||change.before?.label||"Class Record column"),
          type:change.type||"updated",
          before:change.before||null,after:change.after||null
        })):[]
      }));
      return {
        offering:{
          offeringId,
          programName:catalogName(programs,offeringData.programId,"Program"),
          yearName:catalogName(years,offeringData.yearId,"School year"),
          termName:catalogName(terms,offeringData.termId,"Academic period"),
          sectionName:catalogName(sections,offeringData.sectionId,"Section"),
          subjectName:catalogName(subjects,offeringData.subjectId,"Subject")
        },
        events
      };
    }

    deny("invalid-argument","Unknown Class Record administration operation.");
  }
  return request=>handle(request);
}

module.exports={createSchoolClassRecordAdminService,sameRecoveryCohort,markRecoveryOverlaps};
