"use strict";

const PREFIX = "adminerva-tv-offline-";
const CACHE = PREFIX + "v2";
const OFFLINE = "/tv-offline.html";

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const proof = await fetch("/", {method: "HEAD", cache: "no-store", credentials: "omit", redirect: "error"});
    if (!proof.ok || proof.headers.get("X-Adminerva-TV-Origin") !== self.location.origin) throw new Error("Not a dedicated TV origin");
    const page = await fetch(OFFLINE, {cache: "no-store", credentials: "omit", redirect: "error"});
    if (!page.ok || !page.headers.get("Content-Type")?.startsWith("text/html")) throw new Error("No offline shell");
    await (await caches.open(CACHE)).put(OFFLINE, page);
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith(PREFIX) && key !== CACHE) await caches.delete(key);
    }
  })());
});

self.addEventListener("fetch", event => {
  const {request} = event;
  const url = new URL(request.url);
  // Never intercept or cache API calls, credential traffic, schedule data,
  // notices, or arbitrary routes (even if they become available on this host).
  if (request.method !== "GET" || request.mode !== "navigate" || url.origin !== self.location.origin ||
      url.pathname !== "/" || url.search) return;
  const offline = async () => (await (await caches.open(CACHE)).match(OFFLINE)) || Response.error();
  // A temporary gateway error can occur even while the device has network.
  // Never substitute the retry page for an explicit authorization denial.
  event.respondWith((async () => {
    try {
      const response = await fetch(request);
      return response.status >= 500 ? offline() : response;
    } catch { return offline(); }
  })());
});
