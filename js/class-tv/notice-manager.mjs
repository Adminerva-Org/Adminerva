const MEDIA_ID=/^[a-f0-9]{64}$/;
const validMedia=a=>a&&typeof a.assetId==="string"&&MEDIA_ID.test(a.assetId)&&typeof a.title==="string"&&a.title.length<=100&&a.status==="reviewed"&&Number.isSafeInteger(a.width)&&a.width>0&&a.width<=1920&&Number.isSafeInteger(a.height)&&a.height>0&&a.height<=1920&&a.width*a.height<=2073600;
const KINDS = {announcement: "Announcement", reminder: "Reminder", event: "Event"};
const DURATIONS = new Map([["hour", 3_600_000], ["day", 86_400_000], ["week", 604_800_000]]);
const BUTTON = "min-h-[44px] rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-bold focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-700 disabled:opacity-50";
const FIELD = "block w-full min-h-[44px] rounded-lg border border-slate-300 bg-white px-3 py-2 text-base";

export function noticeActions(mode, record) {
  return {
    newDraft: mode === "adviser" || mode === "officer",
    edit: (mode === "adviser" || mode === "officer") && record?.status === "draft" && record.canEdit === true,
    publish: mode === "adviser" && record?.status === "draft" && record.canPublish === true,
    withdraw: mode === "adviser" && record?.status === "published" && record.canWithdraw === true
  };
}
export function publicationWindow(choice) {
  return DURATIONS.get(choice) ?? null;
}
// Resolve local wall times by exact round trip. Reject nonexistent or ambiguous DST times.
export function verifiedNoticeZone(zone){
  if(typeof zone!=="string"||!zone||zone.length>80)return null;
  try{new Intl.DateTimeFormat("en",{timeZone:zone}).format(0);return zone;}catch{return null;}
}
function wallTime(value,zone){
  if(typeof value!=="string"||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value))return NaN;
  const naive=Date.parse(value+":00Z");
  if(!Number.isFinite(naive)||new Date(naive).toISOString().slice(0,16)!==value)return NaN;
  if(zone==="UTC")return naive;
  if(!verifiedNoticeZone(zone))return NaN;
  const fmt=new Intl.DateTimeFormat("en-CA",{timeZone:zone,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
  const local=t=>{const p=Object.fromEntries(fmt.formatToParts(t).map(x=>[x.type,x.value]));return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;};
  const offsets=new Set();
  // Collect offsets on both sides of possible civil-time transitions.
  for(let h=-36;h<=36;h+=3){const t=naive+h*3600000;offsets.add(Date.parse(local(t)+":00Z")-t);}
  const matches=[...offsets].map(offset=>naive-offset).filter(t=>Number.isFinite(t)&&local(t)===value);
  return matches.length===1?matches[0]:NaN;
}
export function scheduledNoticeWindow(start,end,now=Date.now(),zone="UTC") {
  const visibleFrom=wallTime(start,zone),visibleUntil=wallTime(end,zone);
  return Number.isSafeInteger(now)&&visibleFrom>now&&visibleUntil>visibleFrom&&visibleUntil<=now+30*86400000?{visibleFrom,visibleUntil}:null;
}

function node(tag, text, className) {
  const element = document.createElement(tag);
  if (text) element.textContent = text;
  if (className) element.className = className;
  return element;
}
function action(text, handler) {
  const button = node("button", text, BUTTON);
  button.type = "button";
  button.addEventListener("click", handler);
  return button;
}
function field(text, control) {
  const label = node("label", text, "block space-y-1 text-sm font-semibold");
  label.append(control);
  return label;
}

export function createClassTvNoticeManager({host, call}) {
  let state = null, generation = 0, busy = false;
  function setBusy(value) {
    busy = value;
    host.setAttribute("aria-busy", String(value));
    for (const control of host.querySelectorAll("button,input,select,textarea")) control.disabled = value;
  }
  const status = node("p", "", "text-sm text-slate-700");
  status.setAttribute("role", "status");
  status.tabIndex = -1;
  const editor = node("div", "", "space-y-2");
  const list = node("ul", "", "divide-y divide-slate-200");
  const actions = node("div", "", "flex flex-wrap gap-2");
  const labels = {draft: "Draft · not on TV", published: "Approved"};
  host.replaceChildren(node("h3", "Class notices", "font-extrabold"), status, actions, editor, list);

  function setScope(scope, mode = null) {
    const turn = ++generation;
    state = scope && ["adviser", "officer", "school_admin"].includes(mode) ? {scope, mode} : null;
    editor.replaceChildren();
    list.replaceChildren();
    actions.replaceChildren();
    setBusy(false);
    host.hidden = !state;
    if (!state) {
      status.textContent = "";
      return;
    }
    actions.append(action("Refresh notices", () => void reload(turn)));
    if (noticeActions(mode).newDraft) actions.append(action("New draft", () => draftEditor()));
    void reload(turn);
  }

  function draftEditor(record = null) {
    if (!state || busy || (record ? !noticeActions(state.mode, record).edit : !noticeActions(state.mode).newDraft)) return;
    const form = node("form", "", "space-y-3 rounded-lg border border-slate-300 p-3");
    const kind = node("select", "", FIELD);
    for (const [key, label] of Object.entries(KINDS)) kind.append(new Option(label, key));
    kind.value = record?.kind ?? "announcement";
    const title = node("input", "", FIELD);
    title.required = true;
    title.maxLength = 100;
    title.value = record?.title ?? "";
    const body = node("textarea", "", FIELD);
    body.rows = 3;
    body.maxLength = 300;
    body.value = record?.body ?? "";
    const save = node("button", "Save draft", BUTTON);
    save.type = "submit";
    const itemId = record?.itemId ?? crypto.randomUUID();
    const catalog=Array.isArray(state.mediaCatalog)?state.mediaCatalog:[];
    const media=state.mode==="adviser"&&(Array.isArray(state.mediaCatalog)||record?.mediaAssetId)?node("select","",FIELD):null;
    if(media){
      media.append(new Option("No poster",""));
      for(const asset of catalog)media.append(new Option(asset.title,asset.assetId));
      if(record?.mediaAssetId&&!catalog.some(a=>a.assetId===record.mediaAssetId))media.append(new Option("Unavailable poster — remove or replace",record.mediaAssetId));
      media.value=record?.mediaAssetId??"";
    }
    form.append(node("h4", record ? "Edit draft" : "Write a classroom draft", "font-bold"),
      node("p", "Do not include names, grades, attendance, contact information or private feedback.", "text-sm text-slate-700"),
      field("Notice type", kind), field("Title", title), field("Message (optional)", body),
      ...(media?[field("Reviewed school poster (optional)",media),node("p",Array.isArray(state.mediaCatalog)?"Poster attachment only; TV image playback is not yet available.":"Media publication is unavailable. Remove the attachment to save a text-only draft.","text-xs text-slate-600")]:[]),
      save, action("Cancel", () => {editor.replaceChildren(); status.focus();}));
    form.addEventListener("submit", event => {
      event.preventDefault();
      if (busy || !save.isConnected) return;
      // The display API requires plain single-line text.
      const text = body.value.replace(/[\r\n\t]+/g, " ").trim();
      if (!title.value.trim()) {
        status.textContent = "Enter a title.";
        title.focus();
        return;
      }
      void mutate("content_draft", {itemId, expectedRevision: record?.revision ?? 0,
        kind: kind.value, title: title.value.trim(), body: text,...(media?{mediaAssetId:media.value||null}:{})}, "Draft saved. It is not on the TV.", save);
    });
    editor.replaceChildren(form);
    title.focus();
  }

  function review(record) {
    if (!state || busy || !noticeActions(state.mode, record).publish) return;
    const form = node("form", "", "space-y-3 rounded-lg border border-slate-300 p-3");
    const checkbox = node("input");
    checkbox.type = "checkbox";
    checkbox.required = true;
    const checkboxLabel = node("label", "", "flex min-h-[44px] items-center gap-2 text-sm font-bold");
    checkboxLabel.append(checkbox, document.createTextNode("I reviewed this exact notice. It is safe for everyone in the classroom."));
    const duration = node("select", "", FIELD);
    for (const [key, label] of [["hour","1 hour"],["day","24 hours"],["week","7 days"]]) duration.append(new Option(label, key));
    const timing=node("select","",FIELD);
    timing.append(new Option("Immediately","now"),new Option("Schedule a future window","scheduled"));
    const start=node("input","",FIELD),end=node("input","",FIELD);start.type=end.type="datetime-local";
    const schoolZone=state.schoolTimeZone||null, zone=schoolZone||"UTC";
    const windowFields=node("div","","space-y-2");windowFields.hidden=true;
    const preview=node("p","","text-sm text-slate-700");preview.setAttribute("role","status");
    windowFields.append(node("p",schoolZone?"Enter the school’s configured local times ("+zone+"). Ambiguous or nonexistent clock times are rejected.":"School timezone unavailable. Enter UTC times explicitly.","text-sm"),field("Start ("+zone+")",start),field("End ("+zone+")",end),preview);
    const immediate=field("Show immediately for",duration);
    const update=()=>{
      const scheduled=timing.value==="scheduled";windowFields.hidden=!scheduled;immediate.hidden=scheduled;start.required=end.required=scheduled;
      const range=scheduledNoticeWindow(start.value,end.value,Date.now(),zone);
      preview.textContent=range?"UTC confirmation: "+new Date(range.visibleFrom).toISOString()+" – "+new Date(range.visibleUntil).toISOString():"Choose unambiguous future start and end times within 30 days.";
    };
    timing.addEventListener("change",update);start.addEventListener("input",update);end.addEventListener("input",update);
    const publish = node("button", "Publish to classroom TV", BUTTON);
    publish.type = "submit";
    let reviewedMedia=false;
    const poster=node("div","","space-y-2");
    if(record.mediaAssetId){
      poster.append(node("p","Attached poster: review the exact stored image. This release publishes the notice text only; image playback remains disabled.","text-sm font-bold"));
      const loadPoster=action("View reviewed poster",async()=>{
        if(busy||!form.isConnected)return;
        const turn=generation;reviewedMedia=false;checkbox.checked=false;setBusy(true);
        try{
          const reply=await call(state.scope,"content_media_preview",{mediaAssetId:record.mediaAssetId});
          if(turn!==generation||!form.isConnected)return;
          if(reply?.schoolId!==state.scope.schoolId||!validMedia(reply.asset)||reply.asset.assetId!==record.mediaAssetId||reply.image?.mime!=="image/jpeg"||typeof reply.image.base64!=="string"||reply.image.base64.length>174764||!/^[A-Za-z0-9+/]+={0,2}$/.test(reply.image.base64))throw Error("Unavailable");
          const img=node("img");img.alt=reply.asset.title;img.className="max-w-full max-h-80 object-contain rounded border";img.src="data:image/jpeg;base64,"+reply.image.base64;
          await img.decode();if(turn!==generation||!form.isConnected)return;
          if(img.naturalWidth!==reply.asset.width||img.naturalHeight!==reply.asset.height)throw Error("Invalid image");
          poster.replaceChildren(node("p",reply.asset.title,"font-bold break-words"),img,node("p","Exact image loaded for review. Image playback is not enabled.","text-xs"));reviewedMedia=true;
        }catch{if(turn===generation&&form.isConnected)status.textContent="Poster unavailable. Refresh or remove the attachment before publishing.";}
        finally{if(turn===generation)setBusy(false);}
      });poster.append(loadPoster);
    }
    form.append(node("h4", "Review before publishing", "font-bold"),
      node("p", record.title, "break-words font-bold"), node("p", record.body, "break-words text-sm"),
      poster,field("Publication timing",timing), immediate,windowFields, checkboxLabel, publish,
      action("Cancel", () => {editor.replaceChildren(); status.focus();}));
    form.addEventListener("submit", event => {
      event.preventDefault();
      if (busy || !checkbox.checked) return;
      if(record.mediaAssetId&&!reviewedMedia){status.textContent="View and review the exact poster first.";return;}
      const scheduled=timing.value==="scheduled";
      const durationMs=publicationWindow(duration.value);
      const window=scheduled?scheduledNoticeWindow(start.value,end.value,Date.now(),zone):durationMs?{durationMs}:null;
      if(!window){status.textContent="Choose a valid future display window within 30 days.";return;}
      void mutate("content_publish", {itemId: record.itemId, expectedRevision: record.revision,
        screenSafe: true,...window,...(record.mediaAssetId?{expectedMediaAssetId:record.mediaAssetId}:{}),...(scheduled&&schoolZone?{expectedSchoolTimeZone:schoolZone}:{})},scheduled?"Notice scheduled for the classroom display.":"Notice approved for the classroom display.");
    });
    editor.replaceChildren(form);
    duration.focus();
  }

  function render(records) {
    list.replaceChildren();
    for (const record of records) {
      const allowed = noticeActions(state.mode, record);
      const row = node("li", "", "space-y-2 py-3");
      row.append(node("h4", record.title, "break-words font-semibold"),
        node("p", record.body, "break-words text-sm"),
        node("p", [KINDS[record.kind], labels[record.status], record.status === "published" ?
          (record.live ? "On TV now" : "Scheduled / not currently on TV") : ""].filter(Boolean).join(" · "), "text-xs text-slate-600"));
      if(record.status==="published"&&Number.isSafeInteger(record.visibleFrom)&&Number.isSafeInteger(record.visibleUntil)){
        const zone=state.schoolTimeZone||"UTC",format=t=>new Date(t).toLocaleString(undefined,{timeZone:zone});
        row.append(node("p","Display window ("+zone+"): "+format(record.visibleFrom)+" – "+format(record.visibleUntil),"text-xs text-slate-600"));
      }
      if(record.mediaAssetId)row.append(node("p","Poster attached · TV image playback pending","text-xs font-semibold"));
      const buttons = node("div", "", "flex flex-wrap gap-2");
      if (allowed.edit) buttons.append(action("Edit draft", () => draftEditor(record)));
      if (allowed.publish) buttons.append(action("Review for TV", () => review(record)));
      if (allowed.withdraw) buttons.append(action("Withdraw notice", () => {
        if (!busy && window.confirm("Remove this notice from the classroom display?")) {
          void mutate("content_withdraw", {itemId: record.itemId, expectedRevision: record.revision}, "Notice withdrawn.");
        }
      }));
      if (buttons.childElementCount) row.append(buttons);
      list.append(row);
    }
    if (!records.length) list.append(node("li", "No notices to show.", "py-2 text-sm text-slate-600"));
  }

  async function reload(turn, message = "") {
    if (!state || busy) return;
    const {scope} = state;
    setBusy(true);
    status.textContent = "Loading class notices…";
    try {
      const result = await call(scope, "content_list");
      if (turn !== generation) return;
      if (!Array.isArray(result?.items)) throw new Error();
      state.schoolTimeZone=verifiedNoticeZone(result.schoolTimeZone);
      state.mediaCatalog=Array.isArray(result.mediaCatalog)&&result.mediaCatalog.length<=30&&result.mediaCatalog.every(validMedia)?result.mediaCatalog:null;
      render(result.items);
      status.textContent = message;
    } catch {
      if (turn === generation) {
        list.replaceChildren();
        state.mediaCatalog=null;
        status.textContent = [message, "Class notices couldn’t load. Refresh to try again."].filter(Boolean).join(" ");
      }
    } finally {if (turn === generation) setBusy(false);}
  }

  async function mutate(actionName, data, message, draftSave = null) {
    if (!state || busy) return;
    const turn = generation, {scope} = state;
    setBusy(true);
    status.textContent = "Saving…";
    try {
      const result = await call(scope, actionName, data);
      if (turn !== generation) return;
      const expected = {content_draft: "draft", content_publish: "published", content_withdraw: "withdrawn"}[actionName];
      if (result?.itemId !== data.itemId || result?.status !== expected || result?.revision !== data.expectedRevision + 1) throw new Error();
      editor.replaceChildren();
      setBusy(false);
      await reload(turn, message);
      if (turn === generation) status.focus();
    } catch (error) {
      if (turn !== generation) return;
      if (error?.code === "functions/failed-precondition") {
        let conflict = "This notice changed. Choose the current version from the refreshed list.";
        if (draftSave?.isConnected) {
          const warning = node("p", "Your unsaved text is still here to copy. Open the current draft to edit it.", "text-sm font-bold text-slate-700");
          warning.setAttribute("role", "note");
          draftSave.replaceWith(warning);
          conflict = "This draft changed while you were editing. Nothing was overwritten.";
        } else if (actionName === "content_publish") {
          editor.replaceChildren();
          conflict = "This notice changed before publication. Review the current draft and confirm it again.";
        }
        setBusy(false);
        await reload(turn, conflict);
        if (turn === generation) status.focus();
        return;
      }
      status.textContent = "The save could not be confirmed. Refresh to check before trying again.";
      status.focus();
    } finally {if (turn === generation) setBusy(false);}
  }
  return {setScope, isBusy: () => busy};
}
