"use strict";

// Shared server-owned channel policy, independent of credential storage or UI.
const modes=Object.freeze(["information_tv","operational_tv","interactive_kiosk"]);
const definitions=Object.freeze({
 classroom:["operational_tv"],finance:modes,registrar:modes,clinic:modes,guidance:modes,canteen:modes,
 library:modes,school_store:modes,faculty:["information_tv","operational_tv"],
 lobby:["information_tv","interactive_kiosk"],school_admin:["information_tv","operational_tv"],custom:["information_tv"]
});
const names=Object.freeze({classroom:"Classroom",finance:"Finance",registrar:"Registrar",clinic:"Clinic",
 guidance:"Guidance",canteen:"Canteen",library:"Library",school_store:"School Store",faculty:"Faculty Room",
 lobby:"School Lobby",school_admin:"School Administration",custom:"Custom"});
const validMode=(type,mode)=>typeof type==="string"&&Object.hasOwn(definitions,type)&&definitions[type].includes(mode);
function channelCatalog(){
 return Object.keys(definitions).map(type=>({channelType:type,label:names[type],modes:[...definitions[type]],
  available:type==="classroom",draftOnly:type!=="classroom"}));
}
function departmentalScope(row){
 if(!row||typeof row.schoolId!=="string"||! /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(row.schoolId)||
    typeof row.channelId!=="string"||! /^[a-f0-9]{32}$/.test(row.channelId)||
    row.channelType==="classroom"||!validMode(row.channelType,row.displayMode)||
    row.sectionId!==undefined||row.yearId!==undefined)return null;
 return {schoolId:row.schoolId,channelId:row.channelId,channelType:row.channelType,displayMode:row.displayMode};
}
const PUBLIC_INFORMATION_TYPES=new Set(["lobby","faculty","registrar","finance","canteen","library","school_store","school_admin"]);
function informationTarget(row){
 const target=departmentalScope(row);
 return target?.displayMode==="information_tv"&&PUBLIC_INFORMATION_TYPES.has(target.channelType)?target:null;
}
function sameInformationScope(row,scope){
 const left=informationTarget(row),right=informationTarget(scope);
 return Boolean(left&&right&&Object.keys(right).every(key=>left[key]===right[key]));
}
function informationRuntimeAllowed(row,lobbyEnabled,departmentEnabled){
 const target=informationTarget(row);
 return Boolean(target&&(target.channelType==="lobby"?lobbyEnabled===true:departmentEnabled===true));
}
function lobbyTarget(row){
 const target=departmentalScope(row);
 return target?.channelType==="lobby"&&target.displayMode==="information_tv"?target:null;
}
function sameLobbyScope(row,scope){
 const left=lobbyTarget(row),right=lobbyTarget(scope);
 return Boolean(left&&right&&Object.keys(right).every(key=>left[key]===right[key]));
}
module.exports={validMode,channelCatalog,departmentalScope,lobbyTarget,sameLobbyScope,informationTarget,sameInformationScope,informationRuntimeAllowed};
