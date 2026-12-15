import {createClassTvNoticeManager} from "../class-tv/notice-manager.mjs?v=20261211-1";

import {scopedTvSections as officerSections} from "../class-tv/scope.mjs?v=20261211-1";
export {officerSections};

export function createClassTvOfficerPanel({host, launch, dialog, select, noticeHost, lookup, call}) {
  let sections = [], version = 0;
  const manager = createClassTvNoticeManager({host: noticeHost, call});

  function clear() {
    version++;
    sections = [];
    host.hidden = true;
    launch.disabled = true;
    manager.setScope(null);
    if (dialog.open) dialog.close();
    select.replaceChildren();
  }

  async function discover(schoolId) {
    if (manager.isBusy() || dialog.open) return;
    clear();
    if (!schoolId) return;
    const turn = version;
    try {
      const result = await lookup(schoolId);
      if (turn !== version) return;
      sections = officerSections(result, schoolId);
      for (const [index, section] of sections.entries()) select.add(new Option(section.name, String(index)));
      host.hidden = sections.length === 0;
      launch.disabled = host.hidden;
    } catch { /* Never display a guessed, stale or unverified officer role. */ }
  }

  function selectNoticeScope() {
    const row = sections[Number(select.value)];
    manager.setScope(row ? {schoolId: row.schoolId, sectionId: row.sectionId, yearId: row.yearId} : null, "officer");
  }
  select.addEventListener("change", () => {
    if (manager.isBusy()) {
      select.value = select.dataset.previousValue || "0";
      return;
    }
    select.dataset.previousValue = select.value;
    selectNoticeScope();
  });
  launch.addEventListener("click", () => {
    if (sections.length && !dialog.open) {
      dialog.showModal();
      select.dataset.previousValue = select.value;
      selectNoticeScope();
    }
  });
  dialog.addEventListener("cancel", event => {if (manager.isBusy()) event.preventDefault();});
  dialog.addEventListener("close", () => manager.setScope(null));
  return {discover, clear, isBusy: manager.isBusy, isOpen: () => dialog.open};
}
