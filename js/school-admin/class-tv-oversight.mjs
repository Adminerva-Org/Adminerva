import {scopedTvSections} from "../class-tv/scope.mjs?v=20261211-1";
import {createClassTvNoticeManager} from "../class-tv/notice-manager.mjs?v=20261211-1";

export function createClassTvOversight({host, launch, dialog, sectionSelect, noticeHost, status, disable, lookup, call}) {
  let sections = [], selected = null, generation = 0, busy = false, reviewed = null;
  const notices = createClassTvNoticeManager({host: noticeHost, call: scope => call(scope, "admin_notices")});
  const isBusy = () => busy || notices.isBusy();
  const directory = document.createElement("ul");
  directory.className="divide-y text-sm";
  directory.setAttribute("aria-label","Authorized classroom devices");
  directory.hidden=true;
  status.after(directory);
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
      row.append(label,seen);directory.append(row);
    }
    directory.hidden=!result.devices.length;
  }
  function clear() {
    generation++;
    clearDirectory();
    busy = false;
    sections = [];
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
      sections = scopedTvSections(result, schoolId);
      for (const [index, row] of sections.entries()) sectionSelect.add(new Option(row.name, String(index)));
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
    selectSection();
  });
  disable.addEventListener("click", async () => {
    if (!dialog.open || !selected || isBusy() || reviewed?.enabled !== true || reviewed.canDisable !== true) return;
    if (!window.confirm("Turn off every Class TV display for this section? Only its adviser can restart them with a new PIN.")) return;
    const turn = generation, scope = selected;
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
    clearDirectory();
    selected = null;
    reviewed = null;
    notices.setScope(null);
  });
  return {discover, clear, refresh, isBusy, isOpen: () => dialog.open};
}
