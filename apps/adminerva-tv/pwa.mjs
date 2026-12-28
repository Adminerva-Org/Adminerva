// The gateway asserts that this is the dedicated display origin. Never take
// over a personal Adminerva origin or an unrelated site's service worker.
// A temporary outage must not permanently strand a legitimate TV at startup.
// A definitive denial or missing/mismatched proof never permits pairing.
export async function checkDisplayOrigin({location, fetch}) {
  if (location.protocol !== "https:" || location.pathname !== "/" || location.search) return "rejected";
  try {
    const response = await fetch("/", {method: "HEAD", credentials: "omit", redirect: "error",
      cache: "no-store", signal: AbortSignal.timeout(5000)});
    if (response.status === 429 || response.status >= 500) return "retry";
    return response.ok && response.headers.get("X-Adminerva-TV-Origin") === location.origin ?
      "verified" : "rejected";
  } catch {
    return "retry";
  }
}

export async function verifyDisplayOrigin(options) {
  return (await checkDisplayOrigin(options)) === "verified";
}

export async function configureDisplayPwa({location, navigator, document, fetch}) {
  if (!navigator.serviceWorker || !await verifyDisplayOrigin({location, fetch})) return false;
  try {
    const workerUrl = new URL("/tv-sw.js", location.origin).href;
    const existing = await navigator.serviceWorker.getRegistration("/");
    if (existing && [existing.installing, existing.waiting, existing.active].filter(Boolean)
      .some(worker => worker.scriptURL !== workerUrl)) return false;
    await navigator.serviceWorker.register(workerUrl, {scope: "/", updateViaCache: "none"});
    if (!document.querySelector('link[rel="manifest"]')) {
      const link = document.createElement("link");
      link.rel = "manifest";
      link.href = "/tv.webmanifest";
      document.head.append(link);
    }
    return true;
  } catch {
    return false;
  }
}


const RELEASE = /^[a-f0-9]{64}$/;
export async function checkDisplayRelease({location, fetch, current}) {
  if (!RELEASE.test(current || "") || location.protocol !== "https:" ||
      location.pathname !== "/" || location.search) return null;
  try {
    const response = await fetch("/", {method:"HEAD", credentials:"omit", cache:"no-store",
      redirect:"error", signal:AbortSignal.timeout(5000)});
    if (!response.ok || response.headers.get("X-Adminerva-TV-Origin") !== location.origin) return null;
    const version = response.headers.get("X-Adminerva-TV-Release");
    if (!RELEASE.test(version || "")) return null;
    return {version, available:version !== current,
      critical:response.headers.get("X-Adminerva-TV-Critical") === "true"};
  } catch { return null; }
}

// Only a verified timetable gap or an idle, unpaired screen is safe for
// unattended routine updates. Unknown timetable state is not a break.
export function shouldApplyDisplayUpdate({critical, manual, busy, offline, visible,
  idle, verifiedGap, deferred, attempted}) {
  if (busy || offline || !visible) return false;
  if (manual) return true;
  if (attempted) return false;
  return critical || (!deferred && (idle || verifiedGap));
}


// A content-free, tab-scoped cooldown prevents repeated automatic reloads
// during a rolling release or when a refresh cannot reach the new revision.
export function displayReloadGuard(storage, now = Date.now()) {
  try {
    const last = Number(storage.getItem("adminerva-tv:last-update-at") || 0);
    return {attempted:last > 0 && (now < last || now - last < 300000),
      record:() => {try {storage.setItem("adminerva-tv:last-update-at", String(now)); return true;} catch {return false;}}};
  } catch {return {attempted:true, record:() => false};}
}

export function currentReloadGuard() {
  try {return displayReloadGuard(window.sessionStorage);}
  catch {return {attempted:true, record:() => false};}
}
