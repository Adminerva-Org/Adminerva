// The gateway asserts that this is the dedicated display origin. Never take
// over a personal Adminerva origin or an unrelated site's service worker.
export async function verifyDisplayOrigin({location, fetch}) {
  if (location.protocol !== "https:" || location.pathname !== "/" || location.search) return false;
  try {
    const response = await fetch("/", {method: "HEAD", credentials: "omit", redirect: "error", cache: "no-store"});
    return response.ok && response.headers.get("X-Adminerva-TV-Origin") === location.origin;
  } catch {
    return false;
  }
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
