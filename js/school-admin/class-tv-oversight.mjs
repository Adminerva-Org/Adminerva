import {scopedTvSections,tvReleaseObservation} from "../class-tv/scope.mjs?v=20261214-release1";
import {createClassTvNoticeManager} from "../class-tv/notice-manager.mjs?v=20261214-schedule1";

// A recent verified feed is evidence of past access, not live connectivity.
export function leaseFreshness(result, now=Date.now()) {
  const count=result?.leaseCount;
  if(!Number.isSafeInteger(count)||count<0||count>3)return null;
  const totals={recent:0,older:0,unknown:count};
  if(!Array.isArray(result.devices)||result.devices.length!==count)return totals;
  for(const device of result.devices){
    const seen=device?.lastVerifiedFeedAtMs;
    if(!Number.isSafeInteger(seen)||seen<=0||seen>now)continue;
    totals.unknown--;totals[now-seen<=600000?"recent":"older"]++;
  }
  return totals;
}

export function createClassTvOversight({host, launch, dialog, sectionSelect, noticeHost, status, disable, lookup, call}) {
  let sections = [], selected = null, generation = 0, busy = false, reviewed = null;
  const notices = createClassTvNoticeManager({host: noticeHost, call: scope => call(scope, "admin_notices")});
  const isBusy = () => busy || notices.isBusy();
  const directory = document.createElement("ul");
  directory.className="divide-y text-sm";
  directory.setAttribute("aria-label","Authorized classroom devices");
  directory.hidden=true;
  status.after(directory);
  const overview=document.createElement("section");overview.className="my-3 space-y-2";
  const overviewTitle=document.createElement("h3");overviewTitle.className="font-semibold";overviewTitle.textContent="Classroom display overview";
  const coverage=document.createElement("p");coverage.className="text-sm";coverage.setAttribute("role","status");
  const check=document.createElement("button");check.type="button";check.className="min-h-[44px] rounded-lg border px-3 py-2 text-sm font-semibold";check.textContent="Check devices";
  const results=document.createElement("ul");results.className="divide-y text-sm";
  const metrics=document.createElement("div");metrics.className="space-y-1";metrics.hidden=true;
  overview.append(overviewTitle,coverage,metrics,check,results);directory.after(overview);
  let overviewTurn=0, offset=0;
  function resetOverview(){overviewTurn++;offset=0;results.replaceChildren();metrics.replaceChildren();metrics.hidden=true;check.disabled=false;check.textContent="Check devices";coverage.textContent=sections.length?`${sections.length} discovered enabled classroom sections. Check up to 10 at a time; this is not live connectivity.`:"";}
  check.addEventListener("click",async()=>{
    if(!dialog.open||check.disabled||!sections.length)return;
    const turn=++overviewTurn,start=offset,batch=sections.slice(start,start+10);
    check.disabled=true;results.replaceChildren();metrics.replaceChildren();metrics.hidden=true;coverage.textContent="Checking authorized display leases…";
    let verified=0,leases=0;const totals={recent:0,older:0,unknown:0};
    const releases={matching:0,different:0,unknown:0};
    for(const row of batch){
      let label="Could not verify";
      try{
        const result=await call({schoolId:row.schoolId,sectionId:row.sectionId,yearId:row.yearId},"admin_display_view");
        if(turn!==overviewTurn||!dialog.open)return;
        if(typeof result?.enabled==="boolean"&&Number.isSafeInteger(result.leaseCount)&&result.leaseCount>=0&&result.leaseCount<=3){
          verified++;leases+=result.leaseCount;
          const freshness=leaseFreshness(result);for(const key of Object.keys(totals))totals[key]+=freshness[key];
          if(Array.isArray(result.devices)&&result.devices.length===result.leaseCount){
            for(const device of result.devices)releases[tvReleaseObservation(device).state]++;
          }else releases.unknown+=result.leaseCount;
          label=(result.enabled?"Enabled":"Off")+" · "+result.leaseCount+" authorized lease(s)";
        }
      }catch{if(turn!==overviewTurn||!dialog.open)return;}
      const li=document.createElement("li");li.className="py-2";li.textContent=row.name+" — "+label;results.append(li);
    }
    if(turn!==overviewTurn||!dialog.open)return;
    coverage.textContent=`Sections ${start+1}–${start+batch.length} of ${sections.length}: ${verified}/${batch.length} verified, ${leases} authorized leases in this batch. Snapshot only; unknown sections excluded from counts.`;
    for(const [key,label] of [["recent","Verified within 10 min"],["older","Older verified feed"],["unknown","No reliable last-seen record"]]){
      const line=document.createElement("div");line.className="flex items-center gap-2 text-sm";
      const caption=document.createElement("span");caption.className="flex-1";caption.textContent=label+" · "+totals[key];
      const bar=document.createElement("progress");bar.max=Math.max(1,leases);bar.value=totals[key];bar.setAttribute("aria-label",label);bar.className="w-24";line.append(caption,bar);metrics.append(line);
    }
    const releaseSummary=document.createElement("p");releaseSummary.className="text-sm";
    releaseSummary.textContent=`Last observed release: ${releases.matching} matching, ${releases.different} differing, ${releases.unknown} unknown. Browser claims are not installation proof.`;
    metrics.append(releaseSummary);metrics.hidden=false;
    offset=start+batch.length<sections.length?start+batch.length:0;
    check.textContent=offset?"Check next sections":"Check again";check.disabled=false;
  });
  function clearDirectory(){directory.replaceChildren();directory.hidden=true;}
  function renderDirectory(result){
    clearDirectory();
    if (!Array.isArray(result.devices)) return; // Compatible with older backend during rollout.
    if (result.devices.length!==result.leaseCount || result.devices.length>3) throw new Error();
    for(const device of result.devices){
      if (typeof device?.deviceId!=="string" || !/^[A-Za-z0-9_-]{22}$/.test(device.deviceId) || !Number.isSafeInteger(device.expiresAtMs)) throw new Error();
      const row=document.createElement("li");row.className="py-2";
      const label=document.createElement("p");label.className="font-semibold";label.textContent="Device "+device.deviceId.slice(-5)+" · Authorized";
      const seen=document.createElement("p");seen.className="text-xs";seen.textContent="Last verified feed: "+(Number.isSafeInteger(device.lastVerifiedFeedAtMs)?new Date(device.lastVerifiedFeedAtMs).toLocaleString("en-PH",{timeZone:"Asia/Manila"})+" PHT":"Not yet recorded");
      const version=document.createElement("p");version.className="text-xs";version.textContent="Last observed release: "+tvReleaseObservation(device).label;
      row.append(label,seen,version);directory.append(row);
    }
    directory.hidden=!result.devices.length;
  }
  function clear() {
    generation++;
    clearDirectory();
    busy = false;
    sections = [];
    resetOverview();
    selected = null;
    reviewed = null;
    sectionSelect.disabled = false;
    sectionSelect.replaceChildren();
    disable.hidden = true;
    disable.disabled = false;
    host.hidden = true;
    launch.disabled = true;
    notices.setScope(null);
    if (dialog.open) dialog.close();
  }
  async function discover(schoolId) {
    if (dialog.open || isBusy()) return;
    clear();
    if (!schoolId) return;
    const turn = generation;
    try {
      const result = await lookup(schoolId);
      if (turn !== generation) return;
      sections = scopedTvSections(result, schoolId, {schoolAdmin:true});
      for (const [index, row] of sections.entries()) sectionSelect.add(new Option(row.name, String(index)));
      resetOverview();
      host.hidden = sections.length === 0;
      launch.disabled = host.hidden;
    } catch { /* Hide the panel when the server cannot verify actual authority. */ }
  }
  async function loadDisplay(turn, message = "") {
    const scope = selected;
    reviewed = null;
    clearDirectory();
    disable.hidden = true;
    if (!scope || !dialog.open) return;
    status.textContent = "Checking classroom displays…";
    try {
      const result = await call(scope, "admin_display_view");
      if (turn !== generation || !dialog.open) return;
      if (typeof result?.enabled !== "boolean" || !Number.isSafeInteger(result.revision) ||
          !Number.isSafeInteger(result.leaseCount) || result.leaseCount < 0) throw new Error();
      renderDirectory(result);
      reviewed = result;
      status.textContent = [message, result.enabled ? "Display is enabled. " + result.leaseCount +
        " active device lease(s)." : "Display is off."].filter(Boolean).join(" ");
      disable.hidden = !result.enabled || result.canDisable !== true;
    } catch {
      if (turn === generation && dialog.open) {clearDirectory();status.textContent = "Display status could not be verified. Refresh and try again.";}
    }
  }
  function selectSection() {
    const row = sections[Number(sectionSelect.value)];
    const turn = ++generation;
    selected = row ? {schoolId: row.schoolId, sectionId: row.sectionId, yearId: row.yearId} : null;
    notices.setScope(selected, "school_admin");
    void loadDisplay(turn);
  }
  sectionSelect.addEventListener("change", selectSection);
  launch.addEventListener("click", () => {
    if (!sections.length || isBusy() || dialog.open) return;
    dialog.showModal();
    resetOverview();
    selectSection();
  });
  disable.addEventListener("click", async () => {
    if (!dialog.open || !selected || isBusy() || reviewed?.enabled !== true || reviewed.canDisable !== true) return;
    if (!window.confirm("Turn off every Class TV display for this section? Only its adviser can restart them with a new PIN.")) return;
    const turn = generation, scope = selected;
    resetOverview();
    busy = true;
    disable.disabled = true;
    sectionSelect.disabled = true;
    status.textContent = "Turning off the selected classroom displays…";
    try {
      const result = await call(scope, "admin_display_disable", {expectedRevision: reviewed.revision});
      if (turn !== generation) return;
      if (result?.enabled !== false) throw new Error();
      await loadDisplay(turn, "Shutdown recorded.");
    } catch {
      if (turn === generation) await loadDisplay(turn, "Shutdown could not be confirmed. Review before retrying.");
    } finally {
      if (turn === generation) {
        busy = false;
        disable.disabled = false;
        sectionSelect.disabled = false;
      }
    }
  });
  function refresh() {
    if (!isBusy() && dialog.open) selectSection();
  }
  dialog.addEventListener("cancel", event => {if (isBusy()) event.preventDefault();});
  dialog.addEventListener("close", () => {
    generation++;
    resetOverview();
    clearDirectory();
    selected = null;
    reviewed = null;
    notices.setScope(null);
  });
  return {discover, clear, refresh, isBusy, isOpen: () => dialog.open};
}
