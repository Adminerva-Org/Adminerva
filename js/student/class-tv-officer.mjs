import {createClassTvNoticeManager} from "../class-tv/notice-manager.mjs?v=20261211-1";

const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;
export function officerSections(result, schoolId) {
  if (!Array.isArray(result?.sections) || result.sections.length > 2) return [];
  const unique = new Map();
  for (const row of result.sections) {
    if (row?.schoolId !== schoolId || !ID.test(row.schoolId) ||
        typeof row.sectionId !== "string" || !ID.test(row.sectionId) ||
        typeof row.yearId !== "string" || !ID.test(row.yearId) ||
        typeof row.name !== "string" || !row.name.trim()) continue;
    unique.set(row.yearId + "/" + row.sectionId, {
      schoolId, sectionId: row.sectionId, yearId: row.yearId, name: row.name.trim().slice(0, 100)
    });
  }
  return [...unique.values()];
}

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
