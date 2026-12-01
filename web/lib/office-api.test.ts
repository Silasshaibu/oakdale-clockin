import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { POST } from "../app/api/office/route";
import { verifyQr } from "./crypto";

const pin="3cf392784c206f3e23569f47b76435588b3253ed2aea67d5215b3046177983ac";
const apk=Buffer.from(readFileSync(new URL("./fixtures/office-test-apk.base64",import.meta.url),"utf8"),"base64");
const repo="https://github.com/example/oakdale",url=repo+"/releases/download/v1/test.apk";
let role:string, cert:string, file:Buffer, writes:{name:string;args:Record<string,unknown>}[];
const call=(body:object)=>POST(new Request("http://localhost/api/office",{method:"POST",headers:{authorization:"Bearer local-user"},body:JSON.stringify(body)}));
beforeEach(()=>{
 role="OWNER";cert=pin;file=Buffer.from(apk);writes=[];
 vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL","http://localhost:8000");vi.stubEnv("SUPABASE_SECRET_KEY","fixture");vi.stubEnv("QR_SIGNING_PRIVATE_KEY","12".repeat(32));
 vi.stubGlobal("fetch",async(input:RequestInfo|URL,init?:RequestInit)=>{
 const path=typeof input==="string"?input:input instanceof URL?input.href:input.url;
 if(path===url)return new Response(new Uint8Array(file));
 if(path.includes("api.github.com"))return Response.json([{draft:false,tag_name:"v1",assets:[{name:"test.apk",browser_download_url:url}]}]);
 if(path.includes("/auth/v1/user"))return Response.json({id:"11111111-1111-4111-8111-111111111111",aud:"authenticated",email:"test@example.test",app_metadata:{},user_metadata:{}});
 if(path.includes("/rest/v1/admins?"))return Response.json([{school_id:1,role,active:true,must_change_password:false}]);
 if(path.includes("/rest/v1/update_policies?"))return Response.json({apk_repo_url:repo,signing_cert_sha256:cert});
 if(path.includes("/rest/v1/rpc/")){writes.push({name:path.split("/").pop()!,args:JSON.parse(String(init?.body))});return new Response(null,{status:204});}
 throw Error("Unexpected request: "+path);
 });});
afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs();});
describe("office server actions against fixture services",()=>{
 it("lists APKs and publishes metadata obtained from the verified APK",async()=>{
 expect((await (await call({action:"list"})).json()).assets[0].url).toBe(url);
 const r=await call({action:"publish",url,notes:"Fixture release",version_code:99});expect(await r.json()).toEqual({ok:true,version:10001});
 expect(writes[0]).toMatchObject({name:"office_publish",args:{p_name:"1.0.1",p_version:10001,p_size:apk.length,p_sha:createHash("sha256").update(apk).digest("hex"),p_cert:pin}});});
 it("rejects an incorrect signer, tampering and a bursar without publishing",async()=>{
 cert="0".repeat(64);expect((await call({action:"publish",url})).status).toBe(400);cert=pin;file[25]^=1;
 expect((await call({action:"publish",url})).status).toBe(400);role="BURSAR";expect((await call({action:"publish",url})).status).toBe(403);expect(writes).toHaveLength(0);});
 it("issues a school-bound QR verifiable by the existing phone protocol",async()=>{
 const result=await call({action:"gate",label:"Main gate"});expect(await result.json()).toEqual({ok:true});
 const args=writes[0].args;expect(verifyQr(String(args.p_key),String(args.p_payload),1,[])).toMatchObject({ok:true,payload:{school_id:1,qr_id:args.p_id}});
 });
});
