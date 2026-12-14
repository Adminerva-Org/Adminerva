"use strict";

const {timingSafeEqual} = require("node:crypto");
const {accessCodeFormat} = require("./school-class-tv-access-code.js");
const {informationTarget}=require("./school-display-channel-types.js");

const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const DEVICE = /^[A-Za-z0-9_-]{22}$/;
const PIN = /^[0-9]{10}$/;
const MAJOR_PAYLOAD_LIMIT = 1024;
const SCOPES = ["schoolId", "sectionId", "yearId"];
const ROUTES = new Map([["/api/class-tv/pair", "pair"], ["/api/class-tv/feed", "feed"], ["/api/class-tv/release", "release"], ["/api/class-tv/media", "media"]]);

function secureOrigin(value) {
  if (typeof value !== "string") return "";
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.origin === value ? value : "";
  } catch { return ""; }
}

function proxyAuthorized(actual, configured) {
  return typeof configured === "string" && TOKEN.test(configured) &&
    Buffer.from(configured, "base64url").toString("base64url") === configured &&
    typeof actual === "string" && TOKEN.test(actual) &&
    timingSafeEqual(Buffer.from(configured, "ascii"), Buffer.from(actual, "ascii"));
}

function payload(request, operation) {
  if (!Buffer.isBuffer(request.rawBody) || request.rawBody.length < 2 ||
      request.rawBody.length > MAJOR_PAYLOAD_LIMIT) return null;
  let input;
  try { input = JSON.parse(request.rawBody.toString("utf8")); }
  catch { return null; }
  if(operation==="pair" && input && Object.getPrototypeOf(input)===Object.prototype && Object.keys(input).length===1 && accessCodeFormat(input.code))return input;
  if(operation!=="pair"&&operation!=="media"&&informationTarget(input)&&Object.getPrototypeOf(input)===Object.prototype){
    const keys=["schoolId","channelId","channelType","displayMode","deviceId","token"];
    return Object.keys(input).length===keys.length&&keys.every(key=>Object.hasOwn(input,key))&&
      typeof input.deviceId==="string"&&DEVICE.test(input.deviceId)&&typeof input.token==="string"&&TOKEN.test(input.token)?input:null;
  }
  if (!input || Object.getPrototypeOf(input) !== Object.prototype ||
      !SCOPES.every(key => typeof input[key] === "string" && ID.test(input[key]))) return null;
  const keys = SCOPES.concat(operation === "pair" ? ["pin"] : ["deviceId", "token"],operation==="media"?["itemId","revision","assetId"]:[]);
  if (Object.keys(input).length !== keys.length || !keys.every(key => Object.hasOwn(input, key))) return null;
  if (operation === "pair" ? typeof input.pin !== "string" || !PIN.test(input.pin) :
      typeof input.deviceId !== "string" || !DEVICE.test(input.deviceId) ||
      typeof input.token !== "string" || !TOKEN.test(input.token)) return null;
  if(operation==="media"&&(typeof input.itemId!=="string"||!ID.test(input.itemId)||!Number.isSafeInteger(input.revision)||input.revision<1||typeof input.assetId!=="string"||! /^[a-f0-9]{64}$/.test(input.assetId)))return null;
  return input;
}

function createClassTvHttpHandler({pair, feed, release, media, configuredOrigin, proxySecret}) {
  return async (request, response) => {
    response.set("Cache-Control", "no-store");
    response.set("X-Content-Type-Options", "nosniff");
    response.set("Referrer-Policy", "no-referrer");
    const origin = secureOrigin(configuredOrigin());
    const source = request.get("x-adminerva-tv-source");
    const operation = ROUTES.get(request.path);
    // No authorization by browser Origin alone. The dedicated reverse proxy
    // strips incoming proof headers and injects its own authenticated ones.
    if (!origin || !operation || request.url !== request.path ||
        request.get("origin") !== origin ||
        !proxyAuthorized(request.get("x-adminerva-tv-proxy"), proxySecret()) ||
        typeof source !== "string" || !TOKEN.test(source)) {
      return response.status(404).json({error: "Unavailable"});
    }
    if (request.method !== "POST") {
      response.set("Allow", "POST");
      return response.status(405).json({error: "Unavailable"});
    }
    if (request.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json" ||
        request.get("content-encoding")) return response.status(400).json({error: "Invalid request"});
    const input = payload(request, operation);
    if (!input) return response.status(400).json({error: "Invalid request"});
    try {
      if (operation === "pair") {
        const result = await pair(input, source);
        return response.status(200).json(result);
      }
      if(operation==="media"){
        if(typeof media!=="function")return response.status(404).json({error:"Unavailable"});
        const result=await media(input);
        if(!result)return response.status(403).json({error:"Display unavailable"});
        if(result.available!==true)return response.status(404).json({error:"Unavailable"});
        if(!Buffer.isBuffer(result.bytes)||result.bytes.length<1||result.bytes.length>128*1024||result.assetId!==input.assetId||!Number.isSafeInteger(result.serverNow)||!Number.isSafeInteger(result.validUntil)||result.validUntil<=result.serverNow||result.validUntil-result.serverNow>30000)return response.status(503).json({error:"Display unavailable"});
        response.set("Content-Type","image/jpeg");
        response.set("X-Adminerva-TV-Media-Digest",result.assetId);
        response.set("X-Adminerva-TV-Media-Ttl-Ms",String(result.validUntil-result.serverNow));
        return response.status(200).send(result.bytes);
      }
      // These headers are admitted only after exact origin and private proxy
      // authentication. Browser-provided shell metadata remains unverified.
      const digest=value=>typeof value==="string"&&/^[a-f0-9]{64}$/.test(value)?value:null;
      const gatewayRelease=digest(request.get("x-adminerva-tv-gateway-release"));
      const observation=operation==="feed"&&!informationTarget(input)&&gatewayRelease?
        {gatewayRelease,shellRelease:digest(request.get("x-adminerva-tv-shell-release"))}:undefined;
      const result = await (operation === "release" ? release(input) : feed(input,observation));
      if (!result) return response.status(403).json({error: "Display unavailable"});
      return response.status(200).json(result);
    } catch (error) {
      // Emit only a bounded error category; never log credential or body data.
      const code=String(error?.code||"");
      console.warn("class-tv upstream failure",{operation,code:/^[a-z0-9_-]{1,40}$/i.test(code)?code:"unknown"});
      // Do not log raw body, credential, IP, headers or exception payload.
      return response.status(503).json({error: "Display unavailable"});
    }
  };
}

module.exports = {createClassTvHttpHandler};
