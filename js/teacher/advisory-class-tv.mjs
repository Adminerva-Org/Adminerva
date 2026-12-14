import {tvReleaseObservation} from "../class-tv/scope.mjs?v=20261214-release1";
import {createClassTvNoticeManager} from "../class-tv/notice-manager.mjs?v=20261214-poster1";
// Mounted only after the server confirms this selected section's active adviser.
const buttonClass = "min-h-[44px] rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-bold focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-700 disabled:opacity-50";
const inputClass = "min-h-[44px] min-w-0 max-w-full w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-base";

function node(tag, text, classes) {
  const element = document.createElement(tag);
  if (text) element.textContent = text;
  if (classes) element.className = classes;
  return element;
}

export function appointmentOptions(data) {
  if (!Array.isArray(data?.candidates) || !Array.isArray(data?.appointments)) return {choices: [], active: []};
  const candidates = new Map(data.candidates.map(row => [row.personId, row.name]));
  const current = new Map();
  for (const item of data.appointments) {
    if (!current.has(item.personId) || current.get(item.personId).revision < item.revision) current.set(item.personId, item);
  }
  return {
    choices: data.candidates.filter(row => {
      const item = current.get(row.personId);
      return !item?.active || !item.currentAdviser;
    }).map(row => ({personId: row.personId, name: row.name, revision: current.get(row.personId)?.revision ?? 0})),
    active: data.appointments.filter(row => row.active).map(row => ({
      appointmentId: row.appointmentId, revision: row.revision,
      label: (row.onRoster ? candidates.get(row.personId) : "Former or unlinked learner") || "Learner",
      previousAdviser: !row.currentAdviser
    }))
  };
}

export function createAdvisoryClassTv({host, launch, dialog, status, body, pinOutput, noticeHost, availability, call}) {
  const notices = createClassTvNoticeManager({host: noticeHost, call});
  let selected, generation = 0, busy = false;
  const clearPin = () => {
    pinOutput.textContent = "";
    pinOutput.hidden = true;
  };
  function setBusy(value) {
    busy = value;
    dialog.setAttribute("aria-busy", String(value));
    for (const element of body.querySelectorAll("button,select")) {
      element.disabled = value || element.dataset.unavailable === "true";
    }
  }
  function setScope(scope) {
    const turn = ++generation;
    notices.setScope(null);
    selected = null;
    host.hidden = true;
    launch.disabled = true;
    if (dialog.open) dialog.close();
    setBusy(false);
    clearPin();
    body.replaceChildren();
    if (availability) {
      availability.hidden = !scope;
      availability.textContent = "Checking Class TV availability…";
    }
    if (!scope) return;
    const unavailable = () => {
      if (turn === generation && availability) availability.textContent = "Class TV is currently unavailable for this advisory. Refresh to check again.";
    };
    void call(scope, "access").then(result => {
      if (turn !== generation) return;
      if (result?.permissions?.adviser !== true ||
          ["schoolId", "sectionId", "yearId"].some(key => result[key] !== scope[key])) return unavailable();
      selected = scope;
      launch.disabled = false;
      host.hidden = false;
      if (availability) availability.hidden = true;
    }).catch(unavailable);
  }

  function action(label, handler) {
    const button = node("button", label, buttonClass);
    button.type = "button";
    button.addEventListener("click", () => {if (!busy) void handler();});
    return button;
  }

  async function mutate(actionName, payload, message, prompt) {
    const scope = selected, turn = generation;
    if (!scope || !dialog.open || busy || (prompt && !window.confirm(prompt))) return;
    clearPin();
    setBusy(true);
    try {
      const result = await call(scope, actionName, payload);
      if (turn !== generation || !dialog.open) return;
      await load(turn, message);
      if (actionName === "display_rotate_code" && turn === generation && dialog.open && !document.hidden &&
          typeof result?.code === "string" && /^(?:[0-9]{12}|[0-9A-HJKMNP-TV-Z]{8})$/.test(result.code)) {
        pinOutput.textContent = result.code.match(/.{4}/g).join("-");
        pinOutput.hidden = false;
      }
    } catch (error) {
      if (turn === generation && dialog.open) {
        status.textContent = error?.code === "functions/failed-precondition" ?
          "This setting changed. Refresh and review before trying again." :
          "The change could not be confirmed. Refresh to check the current settings.";
      }
    } finally {
      if (turn === generation) setBusy(false);
    }
  }

  function controls(settings, devices, directory) {
    const displays = node("section", "", "space-y-3");
    displays.append(node("h3", "Classroom displays", "font-extrabold"));
    const current=settings.enabled && settings.configuredByCurrentAdviser;
    displays.append(node("p", current ? "Display is enabled. Your classroom access code is reusable." :
      settings.enabled ? "A previous adviser configured the display. Create your own access code before use." : "Display is off.",
      "text-sm text-slate-700"));
    const buttons=node("div","","flex flex-wrap gap-2");
    const codeStatus=node("p","","text-sm text-slate-700");
    codeStatus.setAttribute("role","status");
    async function reveal(copy=false){
      if(!selected||busy||!dialog.open)return;
      const scope=selected,turn=generation;
      if(!copy&&!pinOutput.hidden){clearPin();return;}
      setBusy(true);
      try{
        const result=await call(scope,"display_access_code");
        if(turn!==generation||!dialog.open||document.hidden)return;
        if(typeof result?.code!=="string"||!(/^(?:[0-9]{12}|[0-9A-HJKMNP-TV-Z]{8})$/).test(result.code))throw Error("Invalid code");
        if(!settings.hasAccessCode)await load(turn,"Access code ready. Existing devices are unchanged.");
        if(turn!==generation||!dialog.open||document.hidden)return;
        pinOutput.textContent=result.code.match(/.{4}/g).join("-");
        pinOutput.hidden=false;
        if(copy){
          try{await navigator.clipboard.writeText(result.code);status.textContent="Access code copied.";}
          catch{status.textContent="Access code shown. Copy the code manually.";}
        }else status.textContent="Your existing classroom access code.";
      }catch{if(turn===generation&&dialog.open)status.textContent="Could not retrieve access code. Try again; do not rotate it for a connection error.";}
      finally{if(turn===generation)setBusy(false);}
    }
    if(current){
      buttons.append(action("Show / hide access code",()=>reveal()),action("Copy access code",()=>reveal(true)));
    }
    const open=node("a","Open TV display",buttonClass);
    open.href="https://adminerva-tv-gateway-902176956124.asia-southeast1.run.app/";
    open.target="_blank";open.rel="noopener noreferrer";
    buttons.append(open);
    if(settings.canRotate)buttons.append(action(current ? "Regenerate access code" : "Enable classroom TV",()=>
      mutate("display_rotate_code",{expectedRevision:settings.revision},
        "Classroom access code ready. It can be retrieved any time.",
        settings.enabled ? "Replace the classroom access code? This disconnects all currently paired screens." : null)));
    if(settings.canDisable&&settings.enabled)buttons.append(action("Turn off displays",()=>
      mutate("display_disable",{expectedRevision:settings.revision},"Displays turned off.",
        "Turn off every display for this section? A new access code will be needed to restart.")));
    displays.append(buttons,codeStatus);
    if(current){
      const appearance=node("div","","flex flex-wrap items-end gap-2");
      const label=node("label","Classroom theme","text-sm font-semibold");
      label.htmlFor="class-tv-theme";
      const theme=node("select","","av-input min-h-[44px]");
      theme.id="class-tv-theme";
      for(const [value,name] of [["midnight","Midnight"],["ocean","Ocean"],["forest","Forest"],["burgundy","Burgundy"]])theme.add(new Option(name,value));
      theme.value=["midnight","ocean","forest","burgundy"].includes(settings.classroomTheme)?settings.classroomTheme:"midnight";
      const layoutLabel=node("label","Default layout","text-sm font-semibold");layoutLabel.htmlFor="class-tv-layout";
      const layout=node("select","","av-input min-h-[44px]");layout.id="class-tv-layout";
      layout.add(new Option("Standard","standard"));layout.add(new Option("Timetable focus","timetable"));layout.add(new Option("Bulletin focus","bulletin"));
      layout.value=["timetable","bulletin"].includes(settings.classroomLayout)?settings.classroomLayout:"standard";
      const effectsLabel=node("label","Default effects","text-sm font-semibold");effectsLabel.htmlFor="class-tv-effects";
      const effects=node("select","","av-input min-h-[44px]");effects.id="class-tv-effects";
      effects.add(new Option("Off","off"));effects.add(new Option("On (respects reduced motion)","on"));
      effects.value=settings.classroomEffects===true?"on":"off";
      const sizeLabel=node("label","Default text size","text-sm font-semibold");sizeLabel.htmlFor="class-tv-reading-size";
      const size=node("select","","av-input min-h-[44px]");size.id="class-tv-reading-size";
      size.add(new Option("Standard","standard"));size.add(new Option("Large text","large"));
      size.value=settings.classroomReadingSize==="large"?"large":"standard";
      const attendanceLabel=node("label","Attendance panel and recitation picker","text-sm font-semibold");attendanceLabel.htmlFor="class-tv-show-attendance";
      const attendanceVisibility=node("select","","av-input min-h-[44px]");attendanceVisibility.id="class-tv-show-attendance";
      attendanceVisibility.add(new Option("Show aggregate attendance","show"));attendanceVisibility.add(new Option("Hide attendance and picker","hide"));
      attendanceVisibility.value=settings.classroomShowAttendance===false?"hide":"show";
      const posterLabel=node("label","Poster rotation","text-sm font-semibold");posterLabel.htmlFor="class-tv-poster-seconds";
      const posterSeconds=node("select","","av-input min-h-[44px]");posterSeconds.id="class-tv-poster-seconds";
      for(const seconds of [0,15,30,45,60])posterSeconds.add(new Option(seconds?seconds+" seconds (approx.)":"Text only",String(seconds)));
      posterSeconds.value=String([0,15,30,45,60].includes(settings.classroomPosterSeconds)?settings.classroomPosterSeconds:15);
      const preview=node("section","","w-full rounded-lg border border-slate-300 p-3 space-y-2");
      preview.setAttribute("aria-label","Sample display layout preview");
      const previewTitle=node("p","Sample layout preview · not a live display","text-xs font-bold");
      const sample=node("div","","grid grid-cols-2 gap-1 rounded-lg p-2 text-white");
      const summary=node("p","","text-xs text-slate-600");
      const paintPreview=()=>{
        const palettes={midnight:"#15263a",ocean:"#15384d",forest:"#183f35",burgundy:"#50273d"};
        sample.style.backgroundColor=palettes[theme.value]||palettes.midnight;
        const panels=layout.value==="timetable"?["Timetable","Class bulletin","Reminders"]:layout.value==="bulletin"?["Class bulletin","Reminders","Timetable"]:["Class bulletin","Timetable","Reminders"];
        if(attendanceVisibility.value==="show")panels.push("Attendance");
        if(posterSeconds.value!=="0")panels.push("Reviewed poster (when available)");
        sample.replaceChildren(...panels.map((name,index)=>node("div",name,"rounded border border-white/40 p-2 "+(index===0&&layout.value!=="standard"?"col-span-2 ":"")+(size.value==="large"?"text-sm font-bold":"text-xs"))));
        summary.textContent="Illustrative preview only. "+(effects.value==="on"?"Effects enabled (respect reduced motion). ":"Effects disabled. ")+(attendanceVisibility.value==="hide"?"Attendance and picker hidden.":"Aggregate attendance visible.");
      };
      for(const field of [theme,layout,effects,size,attendanceVisibility,posterSeconds])field.addEventListener("change",paintPreview);
      preview.append(previewTitle,sample,summary);paintPreview();
      appearance.append(label,theme,layoutLabel,layout,effectsLabel,effects,sizeLabel,size,attendanceLabel,attendanceVisibility,posterLabel,posterSeconds,node("p","Poster timing follows verified feed refreshes; playback requires school media availability.","w-full text-xs text-slate-600"),preview,
        action("Save appearance",()=>mutate("display_classroom_theme",{expectedRevision:settings.revision,theme:theme.value,layout:layout.value,effects:effects.value==="on",readingSize:size.value,showAttendance:attendanceVisibility.value==="show",posterSeconds:Number(posterSeconds.value)},"Classroom appearance saved. Existing access code and devices are unchanged.")));
      displays.append(appearance);
    }
    const deviceList = node("ul", "", "divide-y");
    for (const [index, device] of devices.devices.entries()) {
      const row = node("li", "", "flex flex-wrap items-center justify-between gap-2 py-2 text-sm");
      const expiry = new Date(device.expiresAtMs).toLocaleString("en-PH", {timeZone: "Asia/Manila"});
      const seen=Number.isSafeInteger(device.lastVerifiedFeedAtMs)?new Date(device.lastVerifiedFeedAtMs).toLocaleString("en-PH",{timeZone:"Asia/Manila"})+" PHT":"Not yet recorded";
      const detail=node("div","","space-y-1");
      detail.append(node("p","Device "+(index+1)+" · "+device.deviceId.slice(-5)+" · Authorized","font-semibold"),
        node("p","Last verified feed: "+seen,"text-xs text-slate-600"),
        node("p","Last observed release: "+tvReleaseObservation(device).label,"text-xs text-slate-600"),
        node("p","Lease expires "+expiry+" PHT","text-xs text-slate-600"));
      row.append(detail);
      if (devices.canRevoke) row.append(action("Revoke device " + (index + 1), () =>
        mutate("display_device_revoke", {expectedRevision: devices.revision, deviceId: device.deviceId},
          "Device revoked. Other displays are unchanged.", "Revoke this device? Someone with the current access code can pair it again.")));
      deviceList.append(row);
    }
    if (deviceList.childElementCount) displays.append(deviceList);
    else displays.append(node("p", "No active device leases.", "text-sm text-slate-600"));

    const officers = node("section", "", "space-y-3 border-t pt-4");
    officers.append(node("h3", "Class TV officers", "font-extrabold"),
      node("p", "TV officers can draft classroom notices. This does not grant attendance or publishing access.", "text-sm text-slate-700"));
    const {choices, active} = appointmentOptions(directory);
    const label = node("label", "Learner to appoint", "block text-sm font-bold");
    const picker = node("select", "", inputClass);
    picker.append(new Option(choices.length ? "Choose a linked learner" : "No eligible learners to appoint", ""));
    for (const option of choices) picker.append(new Option(option.name, option.personId));
    label.append(picker);
    const appoint = action("Appoint TV officer", () => {
      const chosen = choices.find(option => option.personId === picker.value);
      if (chosen) return mutate("officer_set", {personId: chosen.personId, enabled: true, expectedRevision: chosen.revision},
        "TV officer appointed.", "Appoint " + chosen.name + " as a Class TV officer?");
    });
    for (const element of [picker, appoint]) if (!choices.length) element.dataset.unavailable = "true";
    officers.append(label, appoint);
    const officerList = node("ul", "", "divide-y");
    for (const row of active) {
      const item = node("li", "", "flex flex-wrap items-center justify-between gap-2 py-2 text-sm");
      item.append(node("span", row.label + (row.previousAdviser ? " · Prior adviser appointment" : "")),
        action("Revoke TV officer: " + row.label, () =>
          mutate("officer_set", {appointmentId: row.appointmentId, enabled: false, expectedRevision: row.revision},
            "TV officer appointment revoked.", "Revoke the Class TV officer appointment for " + row.label + "?")));
      officerList.append(item);
    }
    if (officerList.childElementCount) officers.append(officerList);
    else officers.append(node("p", "No TV officers appointed.", "text-sm text-slate-600"));
    body.replaceChildren(displays, officers);
  }

  async function load(turn, message = "Class TV settings loaded.") {
    const scope = selected;
    if (!scope) return;
    try {
      const [settings, devices, directory] = await Promise.all([call(scope, "display_settings"),
        call(scope, "display_device_list"), call(scope, "officer_list")]);
      if (turn !== generation || !dialog.open) return;
      if (!Array.isArray(devices?.devices) || !Array.isArray(directory?.candidates) ||
          !Array.isArray(directory?.appointments) || !Number.isSafeInteger(settings?.revision)) throw new Error();
      controls(settings, devices, directory);
      status.textContent = message;
    } catch {
      if (turn !== generation || !dialog.open) return;
      body.replaceChildren();
      status.textContent = "Class TV settings couldn’t load. Refresh to try again.";
    }
  }

  function refresh() {
    if (!selected || busy || !dialog.open) return;
    const turn = generation;
    clearPin();
    status.textContent = "Loading Class TV settings…";
    setBusy(true);
    void load(turn).finally(() => {if (turn === generation) setBusy(false);});
  }

  launch.addEventListener("click", () => {
    if (!selected || busy) return;
    dialog.showModal();
    notices.setScope(selected, "adviser");
    refresh();
  });
  document.addEventListener("visibilitychange", () => {if (document.hidden) clearPin();});
  window.addEventListener("pagehide", clearPin);
  dialog.addEventListener("close", () => {
    notices.setScope(null);
    clearPin();
    body.replaceChildren();
  });
  return {setScope, refresh, isBusy: () => busy || notices.isBusy()};
}
