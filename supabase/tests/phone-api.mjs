// Build web/ first, then run this file. Only loopback ports and an in-memory DB are used.
import { strict as assert } from "node:assert";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFileSync, readdirSync } from "node:fs";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";

const db = new PGlite({extensions:{pgcrypto}});
const sql = (s,p=[]) => db.query(s,p);
const read = file => readFileSync(new URL(file,import.meta.url),"utf8");
await db.exec(read("./supabase_stub.sql"));
for (const file of readdirSync(new URL("../migrations/",import.meta.url)).sort())
  await db.exec(read("../migrations/"+file));
await db.exec(read("../seed.sql"));
const admin = (await sql("select user_id from admins where role='OWNER'")).rows[0].user_id;
await sql("update admins set must_change_password=false where user_id=$1",[admin]);
const code = "ENR-ABCD-DEFG";
await sql("insert into enrol_codes(code,school_id) values ($1,1)",[code]);
const rpcArgs = {
  enrol_phone:["p_admin","p_code","p_uuid","p_model","p_version_name","p_version","p_hash"],
  upload_context:["p_hash"],save_phone_batch:["p_hash","p_version","p_pending","p_items"],
  phone_selfie:["p_hash","p_uuid","p_digest","p_finish"],
};
const objects = new Map();
let storageDown = false, finishDown = false;
const standin = createServer(async (req,res) => {
  const send = (status,value) => {res.writeHead(status,{"content-type":"application/json"});res.end(JSON.stringify(value));};
  try {
    const chunks=[]; for await (const part of req) chunks.push(part);
    const bytes=Buffer.concat(chunks);
    const path=new URL(req.url,"http://localhost").pathname;
    if (path === "/auth/v1/token") {
      const body=JSON.parse(bytes);
      if (body.email!=="owner@oakdale.test" || body.password!=="fixture")
        return send(400,{error:"invalid_grant",error_description:"Invalid login credentials"});
      return send(200,{access_token:"fixture-access",refresh_token:"fixture-refresh",expires_in:3600,
        token_type:"bearer",user:{id:admin,aud:"authenticated",email:body.email}});
    }
    assert.equal(req.headers.apikey,"test-server-key");
    if (path.startsWith("/storage/v1/object/selfies/")) {
      if (storageDown) return send(503,{message:"storage offline"});
      objects.set(path,bytes);
      return send(200,{Key:path});
    }
    const fn=path.split("/").pop(), names=rpcArgs[fn];
    assert.ok(names,"Unknown RPC "+path);
    const args=JSON.parse(bytes);
    if (fn==="phone_selfie" && args.p_finish && finishDown) return send(503,{message:"retry"});
    const params=names.map(k=>k==="p_items"?JSON.stringify(args[k]):args[k]);
    const result=await db.transaction(async tx=>{
      await tx.exec("set local role service_role");
      return tx.query("select public."+fn+"("+names.map((_,i)=>"$"+(i+1)).join(",")+") as body",params);
    });
    return send(200,result.rows[0].body);
  } catch(e) { console.error(e.message);send(500,{message:"Fixture service error"}); }
});
async function listen(server) { server.listen(0,"127.0.0.1"); await once(server,"listening"); return server.address().port; }
const servicePort=await listen(standin);
const probe=createServer();
const appPort=await listen(probe);
await new Promise(resolve=>probe.close(resolve));
const web=fileURLToPath(new URL("../../web/",import.meta.url));
const next=spawn(process.execPath,["node_modules/next/dist/bin/next","start","-H","127.0.0.1","-p",String(appPort)],{
  cwd:web,stdio:"inherit",windowsHide:true,env:{...process.env,NEXT_PUBLIC_SUPABASE_URL:"http://127.0.0.1:"+servicePort,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:"test-pub-key",SUPABASE_SECRET_KEY:"test-server-key",HMAC_MASTER_SECRET:"ab".repeat(32)}});
const base="http://127.0.0.1:"+appPort+"/api/v1/";
async function post(path,body,token,status=200) {
  const photo=Buffer.isBuffer(body);
  const r=await fetch(base+path,{method:"POST",headers:{"content-type":photo?"image/jpeg":"application/json",
    "X-App-Version-Code":"10000",...(token?{authorization:"Bearer "+token}:{})},body:photo?body:JSON.stringify(body)});
  const data=await r.json(); assert.equal(r.status,status,JSON.stringify(data.error)); return data;
}
try {
  let ready=false;
  for(let n=0;n<100;n++) {
    if(next.exitCode!==null) throw Error("Next.js exited");
    if(await fetch(base+"health").then(r=>r.ok).catch(()=>false)){ready=true;break;}
    await delay(150);
  }
  assert.ok(ready,"Start the suite after a successful Next.js build");
  const details={device_uuid:"test-phone",model:"Gate handset",version:"1.0.0"};
  const phone=await post("devices/enrol",{...details,code});
  assert.equal(phone.config.school_id,1); assert.match(phone.hmac_secret,/^[0-9a-f]{64}$/);
  await post("devices/enrol",{...details,code},null,401);
  await post("devices/enrol",{...details,email:"owner@oakdale.test",password:"wrong"},null,401);
  const login={...details,device_uuid:"other-phone",email:"owner@oakdale.test",password:"fixture"};
  const other=await post("devices/enrol",login);
  await sql("update admins set must_change_password=true where user_id=$1",[admin]);
  await post("devices/enrol",login,null,401);
  await sql("update admins set must_change_password=false where user_id=$1",[admin]);
  const hash=bytes=>createHash("sha256").update(bytes).digest("hex");
  const image=Buffer.from([255,216,255,224,0,2,255,217]); // Minimal marker fixture for byte integrity.
  const now=Date.now(), id=randomUUID();
  const r={client_uuid:id,school_id:1,staff_id:1,device_uuid:details.device_uuid,event_type:"IN",
    device_wall_time:new Date(now).toISOString(),elapsed_realtime_ms:1000,boot_count:1,is_mock_location:false,
    selfie_sha256:hash(image),qr_payload_id:1,created_offline_at:now};
  function sign(record,secret){
    const wall=new Date(record.device_wall_time).getTime();
    const wire=[record.client_uuid,record.school_id,record.staff_id,record.device_uuid,record.event_type,wall,"-",
      record.elapsed_realtime_ms,record.boot_count,"-","-","-","-","-","-",false,record.selfie_sha256,
      record.qr_payload_id,record.created_offline_at].join("|");
    return {...record,hmac:createHmac("sha256",Buffer.from(secret,"hex")).update(wire).digest("hex")};
  }
  const signed=sign(r,phone.hmac_secret);
  const sync=(records,token=phone.token,status=200)=>post("sync/records",{records,pending_count:2},token,status);
  const result=await sync([signed,{...signed,staff_id:2},sign({...r,client_uuid:randomUUID(),staff_id:999},phone.hmac_secret)]);
  assert.deepEqual(result.accepted,[id]); assert.equal(result.rejected.length,2);
  assert.equal(result.rejected[0][1],"HMAC_INVALID"); assert.deepEqual(result.needs_photo,[id]);
  assert.ok(result.flags[0][1].includes("NO_GPS_FIX"));
  assert.deepEqual((await sync([signed])).accepted,[id]);
  assert.equal((await sync([sign({...r,event_type:"OUT"},phone.hmac_secret)])).rejected.length,1);
  assert.equal((await sync([sign({...r,device_uuid:login.device_uuid},other.hmac_secret)],other.token)).rejected.length,1);
  await sync(Array(51).fill(signed),phone.token,400); await sync([], "bad-token",401);
  assert.equal((await sql("select count(*)::int n from attendance_records")).rows[0].n,1);
  const path="sync/records/"+id+"/selfie";
  await post(path,image,other.token,404);
  await post(path,Buffer.from([255,216,255,1,255,217]),phone.token,422);
  await post(path,Buffer.alloc(2*1024*1024+1),phone.token,413);
  storageDown=true; await post(path,image,phone.token,503); storageDown=false;
  assert.deepEqual((await sync([signed])).needs_photo,[id]);
  finishDown=true; await post(path,image,phone.token,503); finishDown=false;
  assert.deepEqual((await sync([signed])).needs_photo,[id]);
  await post(path,image,phone.token); await post(path,image,phone.token);
  assert.equal(objects.size,1); assert.deepEqual([...objects.values()][0],image);
  assert.deepEqual((await sync([signed])).needs_photo,[]);
  await sql("update devices set status='SUSPENDED' where id=$1",[phone.device_id]);
  await sync([],phone.token,401); await post(path,image,phone.token,401);
  await post("devices/enrol",{...login,device_uuid:details.device_uuid},null,401);
  const rotated=await post("devices/enrol",login);
  assert.notEqual(rotated.hmac_secret,other.hmac_secret); await sync([],other.token,401);
  console.log("PASS: enrolment, signed batch upload and retryable selfie storage through production HTTP routes");
} finally {
  next.kill(); standin.closeAllConnections(); await new Promise(resolve=>standin.close(resolve)); await db.close();
}
