import {createServer} from "node:http";
import {createHmac} from "node:crypto";
import {isIP} from "node:net";
import {readFile} from "node:fs/promises";
import {fileURLToPath} from "node:url";

const ASSETS = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/display.css", ["display.css", "text/css; charset=utf-8"]],
  ["/display.mjs", ["display.mjs", "text/javascript; charset=utf-8"]],
  ["/protocol.mjs", ["protocol.mjs", "text/javascript; charset=utf-8"]],
  ["/pwa.mjs", ["pwa.mjs", "text/javascript; charset=utf-8"]],
  ["/tv-sw.js", ["tv-sw.js", "text/javascript; charset=utf-8"]],
  ["/tv-offline.html", ["tv-offline.html", "text/html; charset=utf-8"]],
  ["/tv.webmanifest", ["tv.webmanifest", "application/manifest+json"]],
  ["/tv-icon-192.png", ["tv-icon-192.png", "image/png"]],
  ["/tv-icon-512.png", ["tv-icon-512.png", "image/png"]]
]);
const API = new Set(["/api/class-tv/pair", "/api/class-tv/feed", "/api/class-tv/release"]);
const KEY = /^[A-Za-z0-9_-]{43}$/;
const LIMIT = 1024;
const MAX_RESPONSE_BYTES = 96 * 1024;
const DISALLOWED_SEC_FETCH = new Set(["cross-site", "same-site"]);

function httpsOrigin(value) {
  if (typeof value !== "string") return null;
  try {const parsed = new URL(value);return parsed.origin === value && parsed.protocol === "https:" ? parsed : null;}
  catch {return null;}
}

function secret(value) {
  if (typeof value !== "string" || !KEY.test(value)) return null;
  const key = Buffer.from(value, "base64url");
  return key.length === 32 && key.toString("base64url") === value ? key : null;
}

export function gatewayConfig(env) {
  const origin = httpsOrigin(env.ADMINERVA_TV_GATEWAY_ORIGIN);
  const upstream = httpsOrigin(env.ADMINERVA_TV_DISPLAY_UPSTREAM);
  const proxy = secret(env.ADMINERVA_CLASS_TV_PROXY_TOKEN);
  const sourceKey = secret(env.ADMINERVA_TV_SOURCE_HMAC_KEY);
  if (env.ADMINERVA_TV_GATEWAY_ENABLED !== "true" || !origin || !upstream || !proxy || !sourceKey ||
      origin.origin === upstream.origin || !/^[a-z0-9-]+\.run\.app$/.test(upstream.hostname) ||
      upstream.port || proxy.equals(sourceKey)) return null;
  return {origin:origin.origin, host:origin.host, upstream:upstream.origin, proxyToken:env.ADMINERVA_CLASS_TV_PROXY_TOKEN, sourceKey};
}

export function getIdToken(audience, request = fetch, now = Date.now) {
  let token = "", refreshAt = 0, pending;
  const metadata = new URL("http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity");
  metadata.searchParams.set("audience", audience);
  return async () => {
    if (token && now() < refreshAt) return token;
    if (!pending) pending = (async () => {
      const reply = await request(metadata, {headers:{"Metadata-Flavor":"Google"},redirect:"error",
        signal:AbortSignal.timeout(2000)});
      if (!reply.ok) throw new Error("Gateway identity unavailable");
      const next = await reply.text();
      if (next.length > 8192 || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(next)) throw new Error("Invalid gateway identity");
      token = next;
      refreshAt = now() + 120_000;
      return next;
    })().finally(() => {pending = null;});
    return pending;
  };
}

function oneHeader(request, name) {
  const found = request.headersDistinct?.[name];
  return found ? found.length === 1 ? found[0] : null : request.headers[name] ?? null;
}

function networkSource(ip, key) {
  if (typeof ip !== "string" || ip.includes("%") || !isIP(ip)) return null;
  const normalized = isIP(ip) === 6 ? new URL("http://[" + ip + "]").hostname : ip;
  return createHmac("sha256", key).update("adminerva-tv-source-v1\0" + normalized).digest("base64url");
}

async function readBounded(stream, limit) {
  const chunks = [];
  let length = 0;
  for await (const chunk of stream) {
    length += chunk.length;
    if (length > limit) throw new Error("Too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, length);
}

function respond(response, code, type, body, extraHeaders = {}) {
  response.writeHead(code, {
    "Content-Type":type, "Cache-Control":"no-store", "X-Content-Type-Options":"nosniff",
    "Referrer-Policy":"no-referrer", "X-Frame-Options":"DENY", "X-Robots-Tag":"noindex, nofollow",
    ...extraHeaders
  });
  response.end(body);
}
function failure(response, code) {
  respond(response, code, "application/json; charset=utf-8", '{"error":"Display unavailable"}');
}

export function createGateway({
  config, assetsRoot = new URL("../", import.meta.url), requestUpstream = fetch,
  invokeToken = config ? getIdToken(config.upstream) : async () => {throw new Error("Disabled");}
}) {
  return async (request, response) => {
    const path = request.url;
    // Production perimeter must disable the default gateway URL and replace
    // this LB header. Never trust a request-supplied forwarded chain.
    const identity = config && networkSource(oneHeader(request,"x-adminerva-tv-client-ip"), config.sourceKey);
    if (!config || !identity || oneHeader(request,"host") !== config.host) return failure(response,404);
    const asset = ASSETS.get(path);
    if (asset && ["GET","HEAD"].includes(request.method)) {
      try {
        const [name,type] = asset;
        const bytes = await readFile(new URL(name,assetsRoot));
        return respond(response,200,type,request.method === "HEAD" ? undefined : bytes,
          {"X-Adminerva-TV-Origin":config.origin,"Content-Length":String(bytes.length)});
      } catch {return failure(response,503);}
    }
    if (!API.has(path)) return failure(response,404);
    if (request.method !== "POST") return failure(response,405);
    if (oneHeader(request,"origin") !== config.origin ||
        DISALLOWED_SEC_FETCH.has(oneHeader(request,"sec-fetch-site")) ||
        oneHeader(request,"content-type")?.split(";")[0].trim().toLowerCase() !== "application/json" ||
        oneHeader(request,"content-encoding")) return failure(response,400);
    const size = oneHeader(request,"content-length");
    if (typeof size !== "string" || !/^\d{1,4}$/.test(size) || Number(size) < 2 || Number(size) > LIMIT) {
      return failure(response,400);
    }
    try {
      const body = await readBounded(request,LIMIT);
      if (body.length !== Number(size)) return failure(response,400);
      const upstream = await requestUpstream(config.upstream + path,{
        method:"POST",body,redirect:"error",signal:AbortSignal.timeout(7000),
        headers:{"Authorization":"Bearer " + await invokeToken(),"Content-Type":"application/json",
          "Origin":config.origin,"X-Adminerva-TV-Proxy":config.proxyToken,"X-Adminerva-TV-Source":identity}
      });
      if (![200,400,403,404,503].includes(upstream.status) || !upstream.body ||
          !upstream.headers.get("content-type")?.startsWith("application/json")) return failure(response,503);
      if (upstream.status !== 200) return failure(response,upstream.status);
      return respond(response,200,"application/json; charset=utf-8",await readBounded(upstream.body,MAX_RESPONSE_BYTES));
    } catch {
      return failure(response,503);
    }
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const server=createServer(createGateway({config:gatewayConfig(process.env)}));
  server.requestTimeout=15_000;
  server.headersTimeout=8000;
  server.listen(Number(process.env.PORT) || 8080,"0.0.0.0");
}
