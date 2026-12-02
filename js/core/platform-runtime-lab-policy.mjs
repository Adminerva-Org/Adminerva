// Lab-only UI admission after a server-verified Platform Administrator status call.
// This is not an authorization boundary for the public external runner.
export function evaluateLabBrowserAccess({approval,mode,runnerReady}={}){
 if(approval?.enabled!==true||approval.browserMode!=="existing_developer_evaluation")return {enabled:false,reason:"Platform Administrator developer evaluation is not authorized."};
 if(mode!=="developer_evaluation")return {enabled:false,reason:"Browser Java developer evaluation is not active."};
 if(!runnerReady)return {enabled:false,reason:"Isolated browser runtime is not configured."};
 return {enabled:true,reason:"Platform Administrator technical evaluation only."};
}
