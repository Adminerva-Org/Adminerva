import {createCipheriv, createDecipheriv, randomBytes} from "node:crypto";
import {isClassroomChannel, informationScope} from "../protocol.mjs";

const NAME = "__Host-AdminervaTv";
const FLAGS = "Path=/; Secure; HttpOnly; SameSite=Strict";
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;
const DEVICE = /^[A-Za-z0-9_-]{22}$/;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const VALUE = /^[A-Za-z0-9_-]{30,1024}$/;
const MAX_LIFETIME = 30 * 24 * 60 * 60 * 1000;
export const clearDeviceCookie = NAME + "=; Max-Age=0; " + FLAGS;

const matches = (pattern, value) => typeof value === "string" && pattern.test(value);
const aad = config => Buffer.from("adminerva-tv-session-v1\0" + config.origin, "utf8");

function checkedSession(value, now) {
  const lobby=informationScope(value);
  const classroom=isClassroomChannel(value)&&![ "channelId" ].some(key=>Object.hasOwn(value,key))&&[value.schoolId,value.sectionId,value.yearId].every(id=>matches(ID,id));
  if ((!lobby&&!classroom) ||
      !matches(DEVICE,value.deviceId) || !matches(TOKEN,value.token) ||
      !Number.isSafeInteger(value.expiresAtMs) || value.expiresAtMs <= now ||
      value.expiresAtMs > now + MAX_LIFETIME) return null;
  const {schoolId,sectionId,yearId,deviceId,token,expiresAtMs}=value;
  return lobby?{...lobby,deviceId,token,expiresAtMs}:{schoolId,sectionId,yearId,deviceId,token,expiresAtMs,channelType:"classroom",displayMode:"operational_tv"};
}

export function issueDeviceCookie(value, config, now) {
  const session=checkedSession(value,now);
  if (!session) return null;
  const nonce=randomBytes(12), cipher=createCipheriv("aes-256-gcm",config.sessionKey,nonce);
  cipher.setAAD(aad(config));
  const payload=Buffer.concat([cipher.update(JSON.stringify(session),"utf8"),cipher.final()]);
  const seconds=Math.floor((session.expiresAtMs-now)/1000);
  if (seconds < 1) return null;
  return NAME+"="+Buffer.concat([nonce,cipher.getAuthTag(),payload]).toString("base64url")+"; Max-Age="+seconds+"; "+FLAGS;
}

export function readDeviceCookie(cookieHeader, config, now, includeExpiry = false) {
  if (typeof cookieHeader !== "string" || cookieHeader.length > 8192) return null;
  const values=cookieHeader.split(";").map(item=>item.trim()).filter(item=>item.startsWith(NAME+"="));
  if (values.length!==1) return null;
  const value=values[0].slice(NAME.length+1);
  if (!VALUE.test(value)) return null;
  try {
    const bytes=Buffer.from(value,"base64url");
    if (bytes.length<=28 || bytes.toString("base64url")!==value) return null;
    const decipher=createDecipheriv("aes-256-gcm",config.sessionKey,bytes.subarray(0,12));
    decipher.setAAD(aad(config));
    decipher.setAuthTag(bytes.subarray(12,28));
    const session=checkedSession(JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)),decipher.final()]).toString("utf8")),now);
    if (!session) return null;
    if (includeExpiry) return session;
    if(informationScope(session)){const {expiresAtMs:_expiresAtMs,...credential}=session;return credential;}
    const {expiresAtMs:_expiresAtMs,channelType:_channelType,displayMode:_displayMode,...credential}=session;
    return credential;
  } catch { return null; }
}
