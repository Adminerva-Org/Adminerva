// Route only before submitting student source; never replay a submitted job.
export function automaticJavaRoute({eligible,direct,health}={}){
 return eligible===true&&!(direct===true&&health==="available")?"cheerpj":"judge0";
}
export function compilerUnavailableStatus(status){
 return Number.isInteger(status)&&(status===401||status===403||status===429||status>=500&&status<=599);
}
