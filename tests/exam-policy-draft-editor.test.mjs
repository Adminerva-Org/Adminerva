import test from "node:test";
import assert from "node:assert/strict";
import {createExamPolicyDraftEditor} from "../js/school-admin/exam-policy-draft-editor.mjs";
function target(value={}){
 const listeners={};return {...value,addEventListener:(type,fn)=>{listeners[type]=fn;},fire:type=>listeners[type]?.({preventDefault(){}})};
}
const flush=()=>new Promise(resolve=>setImmediate(resolve));
function fixture(call){
 const notice=target({value:""}),retention=target({value:"7"}),save=target(),reload=target(),status=target();
 const panel=target({open:false,hidden:true});
 const form=target({elements:{notice,retentionDays:retention},querySelector:()=>save,reportValidity:()=>true,reset(){notice.value="";retention.value="7";}});
 const editor=createExamPolicyDraftEditor({panel,form,status,reload,call,confirmDiscard:()=>true});
 return {editor,panel,form,notice,retention,save,reload,status};
}
const draft=(schoolId,revision=0)=>({schoolId,revision,notice:revision?"Notice":"",retentionDays:7,status:"draft",enabled:false});
test("lazy load and revision-safe save without activation or extra prompts",async()=>{
 const calls=[];const x=fixture(async(action,payload)=>{calls.push({action,payload});return draft("school-a",action.endsWith("_save")?1:0);});
 x.editor.show("school-a");assert.equal(calls.length,0);assert.equal(x.save.disabled,true);
 x.panel.open=true;x.panel.fire("toggle");await flush();
 assert.equal(x.save.disabled,false);
 x.notice.value="Notice";x.form.fire("input");x.form.fire("submit");await flush();
 assert.deepEqual(calls[1],{action:"exam_policy_draft_save",payload:{notice:"Notice",retentionDays:7,observationProfile:"none",expectedRevision:0}});
 assert.match(x.status.textContent,/Draft saved/);
});
test("stale school responses never populate a different school's form",async()=>{
 let resolve;const x=fixture(()=>new Promise(r=>{resolve=r;}));
 x.editor.show("school-a");x.panel.open=true;x.panel.fire("toggle");
 x.editor.show("school-b");resolve(draft("school-a",1));await flush();
 assert.equal(x.notice.value,"");assert.equal(x.save.disabled,true);
});
test("save failure preserves edits and does not imply activation",async()=>{
 const x=fixture(async(action)=>{if(action.endsWith("_save"))throw Error("Conflict");return draft("school-a");});
 x.editor.show("school-a");x.panel.open=true;x.panel.fire("toggle");await flush();
 x.notice.value="Unsaved";x.form.fire("input");x.form.fire("submit");await flush();
 assert.equal(x.notice.value,"Unsaved");assert.match(x.status.textContent,/Conflict.*retained/);
});
