import {createServer} from "node:http";
import {createHash, createHmac} from "node:crypto";
import {isIP} from "node:net";
import {readFile} from "node:fs/promises";
import {fileURLToPath} from "node:url";

import {clearDeviceCookie, issueDeviceCookie, readDeviceCookie} from "./device-session.mjs";
import {isClassroomChannel, isInformationChannel, informationScope, receivedLobbyFeed, accessCodeInput} from "../protocol.mjs";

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
const API = new Set(["/api/class-tv/pair", "/api/class-tv/feed", "/api/class-tv/release", "/api/class-tv/media"]);
const KEY = /^[A-Za-z0-9_-]{43}$/;
const LIMIT = 1024;
const MAX_RESPONSE_BYTES = 96 * 1024;
const MAX_MEDIA_BYTES=128*1024;
const MEDIA_ITEM=/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;
const MEDIA_DIGEST=/^[a-f0-9]{64}$/;
function mediaRequest(value){
  return value&&Object.getPrototypeOf(value)===Object.prototype&&Object.keys(value).length===3&&
    typeof value.itemId==="string"&&MEDIA_ITEM.test(value.itemId)&&Number.isSafeInteger(value.revision)&&value.revision>0&&
    typeof value.assetId==="string"&&MEDIA_DIGEST.test(value.assetId)?{itemId:value.itemId,revision:value.revision,assetId:value.assetId}:null;
}
const DISALLOWED_SEC_FETCH = new Set(["cross-site", "same-site"]);
// Both the legacy service URL and deterministic Cloud Run service URL are supported.
const RUN_HOST = /^[a-z0-9-]+(?:\.[a-z0-9-]+)?\.run\.app$/;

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
  const transport = env.ADMINERVA_TV_TRANSPORT ?? "load-balancer";
  const proxy = secret(env.ADMINERVA_CLASS_TV_PROXY_TOKEN);
  const sourceKey = secret(env.ADMINERVA_TV_SOURCE_HMAC_KEY);
  const sessionKey = secret(env.ADMINERVA_TV_SESSION_KEY);
  if (env.ADMINERVA_TV_GATEWAY_ENABLED !== "true" || !origin || !upstream || !proxy || !sourceKey || !sessionKey ||
      origin.origin === upstream.origin || !RUN_HOST.test(upstream.hostname) ||
      !["load-balancer","cloud-run-direct"].includes(transport) ||
      (transport === "cloud-run-direct" && (!RUN_HOST.test(origin.hostname) || origin.port)) ||
      (transport === "load-balancer" && RUN_HOST.test(origin.hostname)) ||
      upstream.port || proxy.equals(sourceKey) || sessionKey.equals(proxy) || sessionKey.equals(sourceKey)) return null;
  return {origin:origin.origin, host:origin.host, upstream:upstream.origin, proxyToken:env.ADMINERVA_CLASS_TV_PROXY_TOKEN, sourceKey, sessionKey,
    transport, criticalUpdate:env.ADMINERVA_TV_CRITICAL_UPDATE === "true",mediaEnabled:env.ADMINERVA_TV_GATEWAY_MEDIA_ENABLED==="true"};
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
function failure(response, code, extraHeaders) {
  respond(response, code, "application/json; charset=utf-8", '{"error":"Display unavailable"}',extraHeaders);
}

export function createGateway({
  config, assetsRoot = new URL("../", import.meta.url), requestUpstream = fetch, now = Date.now,
  invokeToken = config ? getIdToken(config.upstream) : async () => {throw new Error("Disabled");}
}) {
  // Each immutable gateway revision fingerprints its actual packaged shell.
  // No student data, secrets or deployment environment values enter the digest.
  let release;
  // Direct Cloud Run has no verified per-client IP contract. Charge every pair
  // attempt to one opaque source bucket per section, never a browser header.
  // Keep the existing durable eight-attempt source quota and a small process-
  // local admission budget before any upstream call. The latter is not a
  // distributed edge rate limiter and resets when an instance restarts.
  const direct = config?.transport === "cloud-run-direct";
  const sharedSource = direct ? createHmac("sha256", config.sourceKey)
    .update("adminerva-tv-direct-shared-v1").digest("base64url") : null;
  let pairWindow = -1, pairCount = 0;
  function admitPair() {
    const window = Math.floor(now() / 60_000);
    if (window !== pairWindow) {pairWindow = window; pairCount = 0;}
    if (pairCount >= 12) return false;
    pairCount++;
    return true;
  }
  // Fixed-size, process-local admission budget; not a distributed edge limiter.
  // Charge all attempts after cookie validation, including upstream denials.
  // Never evict an active bucket to make room for a new device in the window.
  let mediaWindow=-1,mediaCount=0,mediaInFlight=0;
  const mediaDevices=new Map();
  function admitMedia(session){
    const window=Math.floor(now()/60000);
    if(window>mediaWindow){mediaWindow=window;mediaCount=0;mediaDevices.clear();}
    if(window!==mediaWindow||mediaCount>=120||mediaInFlight>=4)return false;
    const key=createHmac("sha256",config.sourceKey).update(JSON.stringify([session.schoolId,session.yearId,session.sectionId,session.deviceId])).digest("base64url");
    const count=mediaDevices.get(key)??0;
    if(count>=12||(!count&&mediaDevices.size>=120))return false;
    mediaDevices.set(key,count+1);mediaCount++;mediaInFlight++;
    return true;
  }
  function releaseId() {
    if (!release) release = (async () => {
      const hash = createHash("sha256");
      for (const [route,[name]] of ASSETS) {
        hash.update(route + "\0");
        hash.update(await readFile(new URL(name,assetsRoot)));
        hash.update("\0");
      }
      return hash.digest("hex");
    })().catch(error => { release = undefined; throw error; });
    return release;
  }
  return async (request, response) => {
    const path = request.url;
    // Production perimeter must disable the default gateway URL and replace
    // this LB header. Never trust a request-supplied forwarded chain.
    const identity = config && (direct ? sharedSource : networkSource(oneHeader(request,"x-adminerva-tv-client-ip"), config.sourceKey));
    if (!config || !identity || oneHeader(request,"host") !== config.host) return failure(response,404);
    const asset = ASSETS.get(path);
    if (asset && ["GET","HEAD"].includes(request.method)) {
      try {
        const [name,type] = asset;
        let bytes = await readFile(new URL(name,assetsRoot));
        const version = await releaseId();
        if (path === "/") bytes = Buffer.from(bytes.toString("utf8").replace("</head>",
          '<meta name="adminerva-tv-release" content="' + version + '">\n</head>'));
        return respond(response,200,type,request.method === "HEAD" ? undefined : bytes,
          {"X-Adminerva-TV-Origin":config.origin,"X-Adminerva-TV-Release":version,
            "X-Adminerva-TV-Critical":config.criticalUpdate ? "true" : "false","Content-Length":String(bytes.length)});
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
    const pairing=path==="/api/class-tv/pair";
    const media=path==="/api/class-tv/media";
    if(media&&config.mediaEnabled!==true)return failure(response,404);
    let admittedMedia=false,posterRequest=null,mediaStart=0;
    const releasing=path==="/api/class-tv/release";
    const cleared={"Set-Cookie":clearDeviceCookie};
    let stage="request";
    try {
      let body = await readBounded(request,LIMIT);
      if (body.length !== Number(size)) return failure(response,400);
      const current=readDeviceCookie(oneHeader(request,"cookie"),config,now(),true);
      let pairingScope;
      if (pairing) {
        if (current) return failure(response,409);
        try {
          const input=JSON.parse(body.toString("utf8"));
          if(input && Object.keys(input).length===1 && accessCodeInput(input.code)?.code===input.code && typeof input.code==="string") pairingScope=null;
          else {const {schoolId,sectionId,yearId}=input; pairingScope={schoolId,sectionId,yearId};}
        } catch {return failure(response,400);}
      } else {
        if(media){
          try{posterRequest=mediaRequest(JSON.parse(body.toString("utf8")));}catch{return failure(response,400);}
          if(!posterRequest)return failure(response,400);
        }else if (body.toString("utf8")!=="{}") return failure(response,400);
        if (!current) return failure(response,403,media?{}:cleared);
        if(media&&informationScope(current))return failure(response,404);
        const {expiresAtMs:_expiresAtMs,channelType:_channelType,displayMode:_displayMode,...credential}=current;
        const {expiresAtMs:_expiry,...typedCredential}=current;
        body=Buffer.from(JSON.stringify(media?{...credential,...posterRequest}:informationScope(current)?typedCredential:credential));
      }
      if (direct && pairing && !admitPair()) return failure(response,429,{"Retry-After":"60"});
      if(media){
        if(!admitMedia(current))return failure(response,429,{"Retry-After":"60"});
        admittedMedia=true;mediaStart=performance.now();
      }
      stage="identity";
      const identityToken=await invokeToken();
      // Only classroom feeds carry an optional release observation. The gateway
      // digest is server-generated; the loaded shell digest is a browser claim.
      const releaseHeaders={};
      if(!pairing&&!releasing&&!media&&!informationScope(current)){
        const serving=await releaseId().catch(()=>null);
        const loaded=oneHeader(request,"x-adminerva-tv-loaded-release");
        if(serving){
          releaseHeaders["X-Adminerva-TV-Gateway-Release"]=serving;
          if(typeof loaded==="string"&&/^[a-f0-9]{64}$/.test(loaded))releaseHeaders["X-Adminerva-TV-Shell-Release"]=loaded;
        }
      }
      stage="upstream";
      const upstream = await requestUpstream(config.upstream + path,{
        method:"POST",body,redirect:"error",signal:AbortSignal.timeout(pairing ? 11000 : 7000),
        headers:{"Authorization":"Bearer " + identityToken,"Content-Type":"application/json",
          "Origin":config.origin,"X-Adminerva-TV-Proxy":config.proxyToken,"X-Adminerva-TV-Source":identity,...releaseHeaders}
      });
      // A media denial may be a disabled feature rather than revoked pairing.
      // Only the ordinary feed/release path may clear a valid browser cookie.
      const extra=!pairing&&!media&&upstream.status===403?cleared:{};
      if(media){
        if(upstream.status!==200){
          await upstream.body?.cancel().catch(()=>{});
          return failure(response,[400,403,404,503].includes(upstream.status)?upstream.status:503);
        }
        const type=upstream.headers.get("content-type"),digest=upstream.headers.get("x-adminerva-tv-media-digest");
        const ttl=upstream.headers.get("x-adminerva-tv-media-ttl-ms"),length=upstream.headers.get("content-length");
        if(type?.toLowerCase()!=="image/jpeg"||digest!==posterRequest.assetId||!/^\d{1,5}$/.test(ttl??"")||Number(ttl)<1||Number(ttl)>30000||
           !/^\d{1,6}$/.test(length??"")||Number(length)<4||Number(length)>MAX_MEDIA_BYTES||!upstream.body||upstream.headers.has("content-encoding")){
          await upstream.body?.cancel().catch(()=>{});return failure(response,503);
        }
        const bytes=await readBounded(upstream.body,MAX_MEDIA_BYTES);
        const remaining=Math.min(Number(ttl)-Math.ceil(performance.now()-mediaStart),current.expiresAtMs-now());
        if(bytes.length!==Number(length)||bytes[0]!==255||bytes[1]!==216||bytes.at(-2)!==255||bytes.at(-1)!==217||
           createHash("sha256").update(bytes).digest("hex")!==digest||!Number.isSafeInteger(remaining)||remaining<=0)return failure(response,503);
        return respond(response,200,"image/jpeg",bytes,{"Content-Length":String(bytes.length),"X-Adminerva-TV-Media-Digest":digest,"X-Adminerva-TV-Media-Ttl-Ms":String(remaining)});
      }
      if (![200,400,403,404,503].includes(upstream.status) || !upstream.body ||
          !upstream.headers.get("content-type")?.startsWith("application/json")) {
        console.warn("class-tv upstream transport failure",{operation:path.split("/").at(-1),status:upstream.status});
        return failure(response,503,extra);
      }
      if (upstream.status !== 200) {
        if (upstream.status >= 500 || upstream.status === 404) console.warn("class-tv upstream rejected request",{operation:path.split("/").at(-1),status:upstream.status});
        return failure(response,upstream.status,extra);
      }
      stage="response";
      const result=await readBounded(upstream.body,MAX_RESPONSE_BYTES);
      if (pairing) {
        const data=JSON.parse(result.toString("utf8"));
        if (data?.paired===false) return respond(response,200,"application/json; charset=utf-8",'{"paired":false}');
        const cookie=data?.paired===true&&((pairingScope===null&&informationScope(data))||isClassroomChannel(data))?issueDeviceCookie({...data,...pairingScope},config,now()):null;
        if (!cookie) {console.warn("class-tv invalid pairing credential");return failure(response,503);}
        return respond(response,200,"application/json; charset=utf-8",'{"paired":true}',{"Set-Cookie":cookie});
      }
      if (releasing) {
        if (JSON.parse(result.toString("utf8"))?.released !== true) return failure(response,503);
        return respond(response,200,"application/json; charset=utf-8",'{"released":true}',cleared);
      }
      const data=JSON.parse(result.toString("utf8"));
      if (!data || typeof data !== "object" || Array.isArray(data)) return failure(response,503);
      const lobby=Boolean(informationScope(current));
      if(lobby?(!isInformationChannel(data)||data.channelType!==current.channelType):!isClassroomChannel(data))return failure(response,503);
      const {leaseExpiresAtMs,...rawDisplay}=data;
      let display=rawDisplay;
      if(!lobby&&config.mediaEnabled!==true){const {poster:_poster,...textDisplay}=rawDisplay;display=textDisplay;}
      if(lobby){
        const projected=receivedLobbyFeed(rawDisplay,0);
        if(!projected)return failure(response,503);
        const {channelType,displayMode,label,schoolName,schoolShortName,timeZone,date,serverNow,validUntil,itemState}=rawDisplay;
        display={channelType,displayMode,label,schoolName,schoolShortName,timeZone,date,serverNow,validUntil,itemState,items:projected.items,presentation:projected.presentation,schoolLogo:projected.schoolLogo,serviceInfo:projected.serviceInfo,queue:projected.queue};
      }
      // Older gateway fixtures/upstreams can serve a feed without extending a
      // cookie. New backend responses always include the server-owned expiry.
      if (leaseExpiresAtMs !== undefined) {
        if (!Number.isSafeInteger(leaseExpiresAtMs) || leaseExpiresAtMs < current.expiresAtMs ||
            leaseExpiresAtMs <= now()) return failure(response,503);
        if (leaseExpiresAtMs > current.expiresAtMs) {
          const renewed=issueDeviceCookie({...current,expiresAtMs:leaseExpiresAtMs},config,now());
          if (!renewed) return failure(response,503);
          return respond(response,200,"application/json; charset=utf-8",JSON.stringify(display),{"Set-Cookie":renewed});
        }
      }
      return respond(response,200,"application/json; charset=utf-8",JSON.stringify(display),extra);
    } catch (error) {
      const reason = ["TimeoutError","AbortError"].includes(error?.name) ? "timeout" : "failure";
      console.warn("class-tv gateway failure",{stage,operation:path.split("/").at(-1),reason});
      return failure(response,503);
    } finally {if(admittedMedia)mediaInFlight--;}
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const server=createServer(createGateway({config:gatewayConfig(process.env)}));
  server.requestTimeout=15_000;
  server.headersTimeout=8000;
  server.listen(Number(process.env.PORT) || 8080,"0.0.0.0");
}
