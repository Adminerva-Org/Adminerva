import {configureDisplayPwa, verifyDisplayOrigin} from "./pwa.mjs";
import {pairingInput, receivedFeed} from "./protocol.mjs";

const byId = id => document.getElementById(id);
const form = byId("pair"), board = byId("board"), status = byId("status");
const start = form.querySelector("button"), disconnect = byId("disconnect"), fullscreen = byId("fullscreen");
let connected = false, requestVersion = 0, pending = null;
let refreshTimer = 0, expiryTimer = 0, expiresAt = null, timeZone = "";
let ready = false;

function clearBoard() {
  clearTimeout(expiryTimer);
  expiresAt = null;
  timeZone = "";
  board.hidden = true;
  byId("display-title").textContent = "Classroom display";
  byId("school-date").textContent = "";
  byId("schedule").replaceChildren();
  byId("items").replaceChildren();
}

function reset(message) {
  requestVersion++;
  pending?.abort();
  pending = null;
  clearTimeout(refreshTimer);
  clearBoard();
  connected = false;
  byId("pin").value = "";
  start.disabled = false;
  disconnect.hidden = true;
  form.hidden = !ready;
  status.textContent = message;
}

function listRow(list, label, title, body) {
  const row = document.createElement("li");
  const heading = document.createElement("b");
  heading.textContent = label;
  row.append(heading, document.createTextNode(" " + title));
  if (body) {
    const paragraph = document.createElement("p");
    paragraph.textContent = body;
    row.append(paragraph);
  }
  list.append(row);
}

function show(feed) {
  clearBoard();
  byId("display-title").textContent = feed.label;
  byId("school-date").textContent = feed.date;
  timeZone = feed.timeZone;
  const schedule = byId("schedule"), items = byId("items");
  for (const row of feed.schedule) listRow(schedule, row.startTime + "–" + row.endTime, row.subject, "");
  for (const item of feed.items) listRow(items, ({announcement: "Announcement", reminder: "Reminder", event: "Event"})[item.kind],
    item.title, item.body);
  byId("schedule-empty").textContent = feed.schedule.length ? "" :
    feed.scheduleState === "ready" ? "No official classes listed for today." : "Today’s timetable could not be verified.";
  byId("items-empty").textContent = feed.items.length ? "" :
    feed.itemState === "ready" ? "No approved notices right now." : "Notices are temporarily unavailable.";
  expiresAt = {wall: Date.now() + feed.ttlMs, monotonic: performance.now() + feed.ttlMs};
  board.hidden = false;
  status.textContent = "Display connected";
  expiryTimer = setTimeout(expireIfNeeded, feed.ttlMs);
}

function expireIfNeeded() {
  if (!expiresAt) return;
  const remaining = Math.min(expiresAt.wall - Date.now(), expiresAt.monotonic - performance.now());
  if (remaining > 0 && !document.hidden) {
    clearTimeout(expiryTimer);
    expiryTimer = setTimeout(expireIfNeeded, remaining);
    return;
  }
  clearBoard();
  if (connected) status.textContent = "Waiting for an updated classroom feed.";
}

async function api(action, data, controller) {
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch("/api/class-tv/" + action, {
      method: "POST", body: JSON.stringify(data), headers: {"Content-Type": "application/json"},
      credentials: "same-origin", redirect: "error", cache: "no-store", referrerPolicy: "no-referrer",
      signal: controller.signal
    });
    if ([401, 403].includes(response.status)) return null;
    if (!response.ok || !response.headers.get("content-type")?.startsWith("application/json")) {
      throw new Error("Display service unavailable");
    }
    return await response.json();
  } finally {
    clearTimeout(timeout);
  }
}

async function refresh() {
  if (!connected || pending || document.hidden) return;
  clearTimeout(refreshTimer);
  const version = requestVersion;
  const beganAt = performance.now();
  const controller = new AbortController();
  pending = controller;
  let delay = 10_000;
  try {
    const result = await api("feed", {}, controller);
    if (version !== requestVersion || document.hidden) return;
    if (result === null) return reset("Enter your classroom’s locator and current TV PIN.");
    const feed = receivedFeed(result, performance.now() - beganAt);
    if (!feed) {
      clearBoard();
      status.textContent = "Waiting for a verified classroom feed.";
      return;
    }
    show(feed);
    delay = Math.min(15_000, Math.max(7000, Math.floor(feed.ttlMs / 2)));
  } catch {
    if (version !== requestVersion) return;
    expireIfNeeded();
    status.textContent = board.hidden ? "Reconnecting. Classroom content is hidden." : "Reconnecting. Last verified feed shown temporarily.";
  } finally {
    if (version === requestVersion) {
      pending = null;
      if (!document.hidden) refreshTimer = setTimeout(refresh, delay);
    }
  }
}

form.addEventListener("submit", async event => {
  event.preventDefault();
  if (!ready || pending || connected) return;
  const input = pairingInput(byId("locator").value, byId("pin").value);
  if (!input) {
    status.textContent = "Enter the class locator and your 10-digit TV PIN.";
    return;
  }
  const version = requestVersion;
  const controller = new AbortController();
  pending = controller;
  start.disabled = true;
  byId("pin").value = "";
  status.textContent = "Connecting to your classroom…";
  try {
    const reply = await api("pair", input, controller);
    if (version !== requestVersion) return;
    if (reply?.paired !== true) {
      status.textContent = "Could not pair this display. Check the locator and PIN, or ask your adviser.";
      return;
    }
    connected = true;  // The gateway holds a protected display-only cookie.
    form.hidden = true;
    disconnect.hidden = false;
    status.textContent = "Loading classroom timetable and notices…";
    disconnect.focus();
  } catch {
    if (version === requestVersion) status.textContent = "The display service is unavailable. Try again shortly.";
  } finally {
    if (version === requestVersion) {
      pending = null;
      start.disabled = false;
      if (connected) void refresh();
    }
  }
});

disconnect.addEventListener("click", async () => {
  if (!connected) return;
  reset("Disconnecting this classroom display…");
  const version = requestVersion;
  const controller = new AbortController();
  pending = controller;
  start.disabled = true;
  try {
    const result = await api("release", {}, controller);
    if (version === requestVersion) status.textContent = result?.released === true || result === null ?
      "Disconnected from this classroom." : "Screen cleared. The server couldn’t confirm release of the device slot.";
  } catch {
    if (version === requestVersion) status.textContent =
      "Screen cleared. Disconnect wasn’t confirmed. Reopen the TV when online to retry, or ask your adviser to revoke it.";
  } finally {
    if (version === requestVersion) {
      pending = null;
      start.disabled = false;
      if (!document.hidden) byId("locator").focus();
    }
  }
});
fullscreen.addEventListener("click", async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  } catch { status.textContent = "Full screen isn’t available on this browser."; }
});
document.addEventListener("fullscreenchange", () => {
  fullscreen.textContent = document.fullscreenElement ? "Exit full screen" : "Full screen";
});
document.addEventListener("visibilitychange", () => {
  expireIfNeeded();
  if (document.hidden) clearTimeout(refreshTimer);
  else void refresh();
});
window.addEventListener("online", () => void refresh());
window.addEventListener("pagehide", () => reset("This classroom display is disconnected."));

function clock() {
  expireIfNeeded();
  byId("clock").textContent = new Intl.DateTimeFormat("en-PH", {hour: "numeric", minute: "2-digit",
    ...(timeZone ? {timeZone} : {})}).format(new Date());
}
function resume() {
  reset("Checking for a paired classroom display…");
  connected = true;
  form.hidden = true;
  disconnect.hidden = false;
  void refresh();
}
window.addEventListener("pageshow", event => {
  if (event.persisted && ready) resume();
});

if (await verifyDisplayOrigin({location, fetch})) {
  ready = true;
  fullscreen.hidden = !document.fullscreenEnabled;
  resume();
  clock();
  setInterval(clock, 1000);
  void configureDisplayPwa({location, navigator, document, fetch});
} else {
  reset("Open Adminerva TV on the school’s dedicated secure display site.");
}
