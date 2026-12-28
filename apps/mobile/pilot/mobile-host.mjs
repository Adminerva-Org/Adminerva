/** Native-only pilot host adapter. No browser or default shared-store fallback.
 * The native bridge must attest its own private-workspace implementation;
 * platform profile API availability alone never enables account pairing.
 */
export function createMobileHost({capacitor,app,host}={}){
 const kind=capacitor?.getPlatform?.();
 if(capacitor?.isNativePlatform?.()!==true||!["android","ios"].includes(kind)||
  !capacitor.isPluginAvailable?.("AdminervaPilotHost")||typeof app?.addListener!=="function"||
  typeof host?.capabilities!=="function"||typeof host?.openAuthorization!=="function")
  throw Error("Native pilot host unavailable");
 async function capabilities(){
  const result=await host.capabilities();
  if(result?.platform!==kind||result?.protocol!==1)throw Error("Incompatible native pilot host");
  return Object.freeze({kind,profileSupported:result.profileSupported===true,
   privateSessionReady:false}); // This diagnostic bridge never admits private accounts.
 }
 async function openAuthorization(url){
  if(typeof url!=="string"||!/^https:\/\/adminerva-org\.github\.io\/Adminerva\/native-connect\.html\?flow=[A-Za-z0-9_-]{43}$/.test(url))
   throw Error("Invalid authorization URL");
  const result=await host.openAuthorization({url});
  if(result?.completed!==true)throw Error("Unable to open authorization");
 }
 async function openBrowserTest(){
  const result=await host.openBrowserTest();
  if(result?.completed!==true)throw Error("Unable to open browser");
 }
 async function testIsolation(){
  if(typeof host.testIsolation!=="function")throw Error("Native isolation test unavailable");
  const result=await host.testIsolation();
  if(!["passed","failed","unsupported"].includes(result?.state))throw Error("Invalid isolation test response");
  return Object.freeze({state:result.state});
 }
 async function testGrantBridge(){
  if(typeof host.testGrantBridge!=="function")throw Error("Native grant test unavailable");
  const result=await host.testGrantBridge();
  if(!["passed","failed","unsupported"].includes(result?.state))throw Error("Invalid grant test response");
  return Object.freeze({state:result.state});
 }
 return Object.freeze({kind,app,capabilities,openAuthorization,openBrowserTest,testIsolation,testGrantBridge});
}
