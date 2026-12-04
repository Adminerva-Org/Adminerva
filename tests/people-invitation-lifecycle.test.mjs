import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";

const require=createRequire(import.meta.url);
const {invitationIsActivePending}=require("../functions/people-directory.js");

test("only unexpired pending invitations block person archival",()=>{
  const now=1_000_000;
  assert.equal(invitationIsActivePending({status:"pending",expiresAt:{toMillis:()=>now+60_000}},now),true);
  assert.equal(invitationIsActivePending({status:"pending",expiresAt:{toMillis:()=>now-1}},now),false);
  assert.equal(invitationIsActivePending({status:"revoked",expiresAt:{toMillis:()=>now+60_000}},now),false);
  assert.equal(invitationIsActivePending({status:"accepted",expiresAt:{toMillis:()=>now+60_000}},now),false);
});

test("pending invitation without a readable expiry fails closed as active",()=>{
  assert.equal(invitationIsActivePending({status:"pending"},1_000_000),true);
});

test("activation preparation permits only an eligible unlinked student and never overwrites a different roster email",()=>{
 const {validateActivationPreparation}=require("../functions/people-directory.js");
 const schoolId="manila-cathedral-school",personId="p",school={state:"active",compatibilityMode:"v4_only",provisioningMode:"standard"};
 const person={schoolId,kind:"student",status:"active",revision:2},registration={schoolId,personId,status:"active",studentEmailRequired:true,accountResponsibility:"student"};
 const scope={schoolId,personId,school,person,registrations:[registration],expectedRevision:2,emailHash:"hash",matches:[]};
 assert.doesNotThrow(()=>validateActivationPreparation(scope));
 assert.throws(()=>validateActivationPreparation({...scope,registrations:[]}),/eligible active/);
 assert.throws(()=>validateActivationPreparation({...scope,person:{...person,authUid:"uid"}}),/unlinked/);
 assert.throws(()=>validateActivationPreparation({...scope,person:{...person,activationEmailHash:"old"}}),/different activation email/);
 assert.throws(()=>validateActivationPreparation({...scope,matches:[{id:"other"}]}),/another directory record/);
 assert.throws(()=>validateActivationPreparation({...scope,expectedRevision:1}),/record changed/);
});
test("invitation acceptance cannot replace a person link, use an archived person or reuse another school identity",()=>{
 const {validateInvitationPerson}=require("../functions/people-directory.js");
 const person={schoolId:"s",kind:"student",status:"active"},scope={schoolId:"s",personId:"p",person,member:null,uid:"u",role:"student",uidMatches:[]};
 assert.doesNotThrow(()=>validateInvitationPerson(scope));
 assert.throws(()=>validateInvitationPerson({...scope,person:{...person,status:"archived"}}),/person link/);
 assert.throws(()=>validateInvitationPerson({...scope,member:{schoolId:"s",status:"active",personId:"other"}}),/another person/);
 assert.throws(()=>validateInvitationPerson({...scope,uidMatches:[{id:"other"}]}),/another school person/);
 assert.throws(()=>validateInvitationPerson({...scope,member:{schoolId:"s",status:"active",personId:"p",roles:["teacher"]}}),/staff access/);
});
