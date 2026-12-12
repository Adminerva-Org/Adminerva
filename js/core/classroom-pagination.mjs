/** Presentation helpers for the existing scoped classroom stream API.
 * No persistence, authority or network access. Keep the first observed version
 * of duplicate entries until a full refresh resets the page sequence. */
export function appendClassroomPosts(current,incoming){
  const seen=new Set(current.map(row=>row.postId));
  return [...current,...incoming.filter(row=>row?.postId&&!seen.has(row.postId)&&(seen.add(row.postId),true))];
}
export function prependClassroomComments(current,incoming){
  const seen=new Set(current.map(row=>row.commentId));
  return [...incoming.filter(row=>row?.commentId&&!seen.has(row.commentId)&&(seen.add(row.commentId),true)),...current];
}
export function classroomPageCursor(response,offeringId,prior=null,postId=""){
  if(response?.offeringId!==offeringId||(postId&&response.postId!==postId))
    throw Error("Classroom page context changed. Refresh the classroom.");
  if(!postId&&response.pageVersion!==1){
    if(prior)throw Error("Classroom pagination is temporarily unavailable. Refresh the classroom.");
    return null; // older deployed service ignored pageVersion; keep its complete list
  }
  const cursor=postId?response.nextCommentCursor:response.nextPostCursor;
  if(cursor==null)return null;
  if(cursor.version!==1||cursor.offeringId!==offeringId||(cursor.postId||"")!==postId||
      typeof cursor.id!=="string"||!cursor.id||!Number.isInteger(cursor.seconds)||!Number.isInteger(cursor.nanoseconds)||
      (prior&&cursor.id===prior.id&&cursor.seconds===prior.seconds&&cursor.nanoseconds===prior.nanoseconds))
    throw Error("Classroom page did not advance. Refresh the classroom.");
  return cursor;
}
export function classroomReadRevoked(error){
  return /(?:^|\/)(permission-denied|unauthenticated|not-found)$/.test(String(error?.code||""));
}
