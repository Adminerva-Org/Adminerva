import http from "node:http";
import {execFile} from "node:child_process";
import {mkdtemp,writeFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {pathToFileURL} from "node:url";
const ORIGIN="https://adminerva-org.github.io",HOST="127.0.0.1:47831";
const REDEEM="https://asia-southeast1-reporeview-e7ca4.cloudfunctions.net/platformRuntimeLabRedeem";
export const FIXTURES=Object.freeze({
 hello:{files:{"Main.java":"public class Main { public static void main(String[] args) { System.out.println(42); } }"},input:"",expected:"42",compileError:false},
 scanner:{files:{"Main.java":"import java.util.Scanner; public class Main { public static void main(String[] args) { Scanner s=new Scanner(System.in); System.out.println(s.nextInt()*2); } }"},input:"21\n",expected:"42",compileError:false},
 multifile:{files:{"Main.java":"public class Main { public static void main(String[] args) { System.out.println(Helper.answer()); } }","Helper.java":"class Helper { static int answer() { return 42; } }"},input:"",expected:"42",compileError:false},
 compile_error:{files:{"Main.java":"public class Main { public static void main(String[] args) { System.out.println( } }"},input:"",expected:"",compileError:true}
});
function execute(file,args,cwd,input=""){
 return new Promise(resolve=>{
  const child=execFile(file,args,{cwd,timeout:12000,maxBuffer:65536,windowsHide:true,encoding:"utf8",shell:false},(error,stdout,stderr)=>resolve({code:error?typeof error.code==="number"?error.code:null:0,reason:error?error.killed?"timeout":typeof error.code==="string"?error.code:"nonzero":"",stdout:String(stdout||"").slice(0,65536),stderr:String(stderr||"").slice(0,65536)}));
  child.stdin?.on("error",()=>{});child.stdin?.end(input);
 });
}
export async function runFixture(id,{run=execute}={}){
 if(!Object.hasOwn(FIXTURES,id))throw Error("Unsupported test");
 const f=FIXTURES[id],cwd=await mkdtemp(join(tmpdir(),"adminerva-runtime-lab-")),start=Date.now();
 try{
  for(const [name,source] of Object.entries(f.files))await writeFile(join(cwd,name),source,{flag:"wx"});
  const compile=await run("javac",["-encoding","UTF-8",...Object.keys(f.files)],cwd);
  if(compile.code!==0||f.compileError)return {fixture:id,stage:"compile",passed:f.compileError&&Number.isInteger(compile.code)&&compile.code!==0,compile,elapsedMs:Date.now()-start};
  const execution=await run("java",["-Xmx64m","-cp",cwd,"Main"],cwd,f.input);
  return {fixture:id,stage:"execute",passed:execution.code===0&&execution.stdout.trim()===f.expected,compile,execution,elapsedMs:Date.now()-start};
 }finally{await rm(cwd,{recursive:true,force:true});}
}
async function redeem(grant){
 const response=await fetch(REDEEM,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({data:{grant}}),signal:AbortSignal.timeout(12000),redirect:"error"});
 if(!response.ok)throw Error("Grant rejected");
 const body=await response.json();const fixture=body?.result?.fixture;
 if(!Object.hasOwn(FIXTURES,fixture))throw Error("Grant rejected");
 return fixture;
}
export function createBridge({authorize=redeem,run=runFixture}={}){
 let busy=false;
 return http.createServer(async(req,res)=>{
  const send=(status,value)=>{res.writeHead(status,{"Content-Type":"application/json","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"});res.end(JSON.stringify(value));};
  if(req.headers.host!==HOST||req.headers.origin!==ORIGIN)return send(403,{error:"Origin denied"});
  res.setHeader("Access-Control-Allow-Origin",ORIGIN);res.setHeader("Vary","Origin");
  if(req.method==="OPTIONS"&&["/run","/health"].includes(req.url)){res.setHeader("Access-Control-Allow-Methods","GET, POST, OPTIONS");res.setHeader("Access-Control-Allow-Headers","Content-Type");res.setHeader("Access-Control-Allow-Private-Network","true");res.writeHead(204);return res.end();}
  if(req.method==="GET"&&req.url==="/health")return send(200,{protocol:1,mode:"fixed_synthetic_only",busy});
  if(req.method!=="POST"||req.url!=="/run"||req.headers["content-type"]!=="application/json")return send(404,{error:"Unsupported request"});
  if(busy)return send(409,{error:"Test in progress"});
  busy=true;
  try{
   let text="";for await(const chunk of req){text+=chunk;if(Buffer.byteLength(text)>1024){req.destroy();return;}}
   const body=JSON.parse(text);
   if(!body||Object.keys(body).length!==1||typeof body.grant!=="string"||body.grant.length>240)return send(400,{error:"Invalid grant"});
   const fixture=await authorize(body.grant);
   return send(200,await run(fixture));
  }catch{return send(400,{error:"Test grant or local execution failed. Issue a new grant and retry."});}
  finally{busy=false;}
 });
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const server=createBridge();server.requestTimeout=5000;server.headersTimeout=5000;
 server.listen(47831,"127.0.0.1",()=>console.log("Adminerva Runtime Lab listening on 127.0.0.1:47831. Fixed tests only. Ctrl+C to stop."));
}
