// Internal exception report only. Keep one allowlisted table for Excel and print;
// never include private LRN, name evidence, address, contacts or attendance marks.
export const rosterReviewLabel=state=>({eligible:"Verified enrolled on date",not_enrolled_on_date:"Verified not enrolled on date",review_required:"Official date review required",unavailable:"Verification unavailable"})[state]||"Verification unavailable";
export const preparationIssueLabel=code=>({identity_ownership:"Student identity ownership",identity_details:"Name or birth date",student_number_missing:"Student number",legal_name_review:"Structured legal name",registrar_profile_missing_or_conflicting:"Registrar profile",lrn_review:"LRN verification",demographic_details:"Sex or birthplace",address_details:"Address details",grade_placement_review:"Grade/section placement",guardian_contact_review:"Guardian relationship or contact"})[code]||"Record review";
export const attendanceComparisonLabel=state=>({eligible_row_saved:"Eligible; saved row exists",eligible_row_missing:"Eligible; saved row missing",saved_row_needs_period_review:"Saved row; placement needs period review",no_saved_row_for_candidate:"No saved row for this candidate",no_saved_day:"No saved attendance day",saved_non_instruction:"Saved non-instruction day",unavailable:"Attendance comparison unavailable"})[state]||"Attendance comparison unavailable";
export function preparationLabel(preparation){
 return preparation?.state==="core_fields_available"?"Core fields available (not official form-ready)":preparation?.state==="review_required"?"Review: "+(preparation.issues||[]).map(preparationIssueLabel).join(", "):"Core-field verification unavailable";
}
const movementTypes={registration_opened:"Registration opened",registration_restored:"Registration restored",withdrawal:"Withdrawal",transfer_out:"Transfer out",registration_cancelled:"Registration cancelled",other:"Other recorded ending",section_change_in:"Section change in",section_change_out:"Section change out",section_return_in:"Section return in",section_return_out:"Section return out",promotion_in:"Promotion placement opened",promotion_out:"Promotion placement ended",retention_in:"Retention placement opened",retention_out:"Retention placement ended",graduation_out:"Graduation placement ended"};
export function movementLabels(review){
 if(!review||!Array.isArray(review.events)||review.state==="review_required")return ["Movement evidence requires review"];
 const rows=review.events.map(event=>{
  const type=movementTypes[event.type]||"Unclassified movement";
  const date=typeof event.enrollmentDate==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(event.enrollmentDate)?event.enrollmentDate:null;
  const boundary=event.dateBasis==="first_enrolled_day"?"First enrolled day":event.dateBasis==="last_enrolled_day"?"Last enrolled day":"Enrollment boundary";
  const recorded=Number.isFinite(event.recordedAt)?new Date(event.recordedAt).toISOString():"unavailable";
  return type+" · "+(date?boundary+": "+date:"Official enrollment date unverified; recorded UTC: "+recorded);
 });
 if(!rows.length)return [review.complete?"No verified movement boundary through selected date":"Movement dates require review"];
 return rows;
}
export function appendCandidatePage(prior,result,scope){
 if(!result||result.schoolId!==scope.schoolId||["yearId","termId","sectionId","date"].some(key=>result[key]!==scope[key])||
    result.officialRosterVerified!==false||result.attendanceDenominatorAvailable!==false||!Array.isArray(result.items)||
    !Number.isSafeInteger(result.invalidRecords)||result.invalidRecords<0||!Number.isFinite(result.asOf))throw Error("Historical roster response scope or coverage is invalid.");
 const records=prior?.records||[],ids=new Set(records.map(row=>row.registrationId)),next=[];
 if(prior&&(!prior.nextCursor||JSON.stringify(prior.scope)!==JSON.stringify(scope)))throw Error("Reload the report before changing its scope.");
 for(const row of result.items){
  if(typeof row.registrationId!=="string"||!row.registrationId||ids.has(row.registrationId))throw Error("Candidate pages changed. Reload the review.");
  ids.add(row.registrationId);
  next.push({registrationId:row.registrationId,personId:row.personId,displayName:String(row.displayName||"Student record requires review"),studentNumber:String(row.studentNumber||""),
    placement:rosterReviewLabel(row.state),preparation:preparationLabel(row.registerPreparation),attendance:attendanceComparisonLabel(row.attendanceComparison),attendanceRevision:Number.isSafeInteger(result.attendanceComparison?.revision)?result.attendanceComparison.revision:"",movement:movementLabels(row.movement).join("; "),reviewedAt:result.asOf});
 }
 if(result.nextCursor!==null&&(typeof result.nextCursor!=="string"||!result.nextCursor||result.nextCursor===prior?.nextCursor))throw Error("Candidate cursor did not advance. Reload the review.");
 return {scope:{...scope},records:[...records,...next],invalidRecords:(prior?.invalidRecords||0)+result.invalidRecords,pages:(prior?.pages||0)+1,
   nextCursor:result.nextCursor,firstRead:prior?.firstRead??result.asOf,lastRead:result.asOf,
   reverseReview:prior?.reverseReview?.attendanceRevision===result.attendanceComparison?.revision?prior?.reverseReview:null};
}
export function attachReverseReview(report,result){
 if(!report||!result||["schoolId","yearId","termId","sectionId","date"].some(key=>report.scope[key]!==result[key])||
    result.officialRosterVerified!==false||result.attendanceDenominatorAvailable!==false||!Array.isArray(result.items)||!Number.isFinite(result.asOf))
    throw Error("Saved roster response scope could not be verified.");
 const states=["reviewed","not_saved","saved_non_instruction","unavailable","candidate_limit","candidate_conflict"];
 if(!states.includes(result.state))throw Error("Saved roster review state is invalid.");
 if(result.state==="reviewed"){
  const counts=[result.savedRowCount,result.matchedSavedCount,result.unmatchedSavedCount,result.unresolvedIdentityCount,result.omittedDetailCount,result.candidateRecordCount];
  if(result.candidateScanComplete!==true||counts.some(n=>!Number.isSafeInteger(n)||n<0)||result.matchedSavedCount+result.unmatchedSavedCount!==result.savedRowCount||
     result.items.length+result.unresolvedIdentityCount+result.omittedDetailCount!==result.unmatchedSavedCount||result.items.length>50)
    throw Error("Saved roster coverage could not be verified.");
 }else if(result.items.length)throw Error("Unverified saved roster cannot contain detail rows.");
 const ids=new Set(),items=result.items.map(row=>{
  if(typeof row.personId!=="string"||!row.personId||ids.has(row.personId)||row.state!=="saved_row_without_selected_period_candidate")throw Error("Saved roster identity detail is invalid.");
  ids.add(row.personId);
  return {personId:row.personId,displayName:String(row.displayName||"Student"),studentNumber:String(row.studentNumber||"")};
 });
 return {...report,reverseReview:{state:result.state,attendanceRevision:result.attendanceRevision,asOf:result.asOf,
    savedRowCount:result.savedRowCount,matchedSavedCount:result.matchedSavedCount,unmatchedSavedCount:result.unmatchedSavedCount,
    unresolvedIdentityCount:result.unresolvedIdentityCount,omittedDetailCount:result.omittedDetailCount,items}};
}
export function reverseReviewLabel(report){
 const review=report?.reverseReview;
 if(!review)return "Reverse saved-row review unavailable or not loaded.";
 if(review.state==="reviewed")return review.savedRowCount+" saved rows; "+review.matchedSavedCount+" with a selected-period candidate; "+review.unmatchedSavedCount+" without a selected-period candidate; "+review.unresolvedIdentityCount+" unresolved identities; "+review.omittedDetailCount+" details beyond limit. Candidate presence is not enrollment eligibility.";
 return ({not_saved:"No saved attendance day.",saved_non_instruction:"Saved non-instruction day.",unavailable:"Saved attendance unavailable.",candidate_limit:"Registration scan exceeds 500 records; no reverse classification.",candidate_conflict:"Registration ownership or scope conflict; no reverse classification."})[review.state]||"Reverse review unavailable.";
}
export function registerWorkingRows(report,labels={}){
 if(!report||!report.pages)throw Error("Review candidates before exporting.");
 const scope=report.scope,stamp=value=>new Date(value).toISOString();
 return [
 ["ADMINERVA — INTERNAL WORKING COPY — NOT AN OFFICIAL DEPED FORM"],
 ["Confidential school records. Use for reconciliation only; do not submit as SF1, SF2 or SF4."],
 ["School",labels.school||scope.schoolId,"Academic year",labels.year||scope.yearId,"Period",labels.term||scope.termId],
 ["Section",labels.section||scope.sectionId,"School date",scope.date],
 ["Coverage",report.nextCursor?"PARTIAL — more candidate pages available":"Last candidate page reached; population completeness NOT verified",
 "Pages: "+report.pages,"Loaded rows: "+report.records.length,"Invalid rows: "+report.invalidRecords],
 ["Review window (UTC)",stamp(report.firstRead),stamp(report.lastRead)],
 ["Reverse comparison",reverseReviewLabel(report),...(report.reverseReview?["Saved day revision",report.reverseReview.attendanceRevision??"","Reviewed UTC",stamp(report.reverseReview.asOf)]:[]),"Current profile checks; pages are not a single snapshot. Attendance comparison is row presence only, not marks or an official denominator. Movement uses selected registration first/last enrolled days; unverified events are not date-filtered."],
 ["Student number","Student display name","Registration reference","Historical enrollment","SF1 core-field preparation","Saved attendance row comparison","Saved day revision","Learner movement evidence","Reviewed at (UTC)"],
 ...report.records.map(row=>[row.studentNumber,row.displayName,row.registrationId,row.placement,row.preparation,row.attendance,row.attendanceRevision,row.movement,stamp(row.reviewedAt)]),
 ...(report.reverseReview?.items||[]).map(row=>[row.studentNumber,row.displayName,"Saved row only","No selected-period candidate; eligibility unresolved","Not evaluated","Saved row without selected-period candidate",report.reverseReview.attendanceRevision,"Not evaluated",stamp(report.reverseReview.asOf)])
 ];
}
