import { randomBytes } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { deviceSecretHex, sha256Hex } from "./crypto";
import { computeFlags, hmacOk, trustedTime, type RecordPayload } from "./rules";

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const digest = /^[0-9a-f]{64}$/;
const maxInt = 2147483647;
const integer = (v: unknown, max = maxInt): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= max;

class Problem extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}
function fail(status: number, message: string): never { throw new Problem(status, message); }
function response(data: unknown, status: number) {
  return Response.json(data, { status, headers: { "Cache-Control": "private, no-store",
    ...(status === 429 ? { "Retry-After": "60" } : {}) } });
}
function api(handler: (req: Request, db: SupabaseClient, version: number) => Promise<unknown>) {
  return async (req: Request) => {
    try {
      const raw = req.headers.get("X-App-Version-Code") ?? "";
      const version = Number(raw);
      if (!/^\d+$/.test(raw) || !integer(version) || !version) fail(400, "Invalid X-App-Version-Code");
      const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.SUPABASE_SECRET_KEY;
      if (!url || !key) fail(503, "Phone service is not configured");
      const db = createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false}});
      return response(await handler(req,db,version),200);
    } catch (error) {
      return error instanceof Problem ? response({error:error.message},error.status)
        : response({error:"Phone service unavailable"},503);
    }
  };
}
async function rpc(db: SupabaseClient, name: string, args: Record<string,unknown>) {
  const {data,error} = await db.rpc(name,args);
  if (error || !data) fail(503,"Phone service unavailable");
  const statuses: Record<string,number> = {unauthorized:401,rate_limited:429,record_not_found:404,SHA256_MISMATCH:422};
  if (data.error) fail(statuses[data.error] ?? 400,data.error);
  return data;
}
function tokenHash(req: Request) {
  const token = /^Bearer ([^\s]{1,256})$/i.exec(req.headers.get("authorization") ?? "");
  return token ? sha256Hex(token[1]) : fail(401,"unauthorized");
}
async function bytes(req: Request, limit: number) {
  if (Number(req.headers.get("content-length")) > limit) fail(413,"Payload too large");
  const reader = req.body?.getReader();
  if (!reader) fail(400,"Empty body");
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.length;
      if (size > limit) { await reader.cancel(); fail(413,"Payload too large"); }
      parts.push(chunk.value);
    }
  } finally { reader.releaseLock(); }
  return Buffer.concat(parts);
}
async function json(req: Request, limit: number) {
  const data = await bytes(req,limit);
  try {
    const body = JSON.parse(data.toString("utf8"));
    if (body && typeof body === "object" && !Array.isArray(body)) return body;
  } catch { /* Malformed JSON uses the same response as a non-object. */ }
  return fail(400,"Expected a JSON object");
}
function masterKey() {
  const key = process.env.HMAC_MASTER_SECRET;
  if (!key || !digest.test(key.toLowerCase())) fail(503,"Phone signing is not configured");
  return key;
}
function phoneKey(master: string, school: number, device: string, version: number) {
  return deviceSecretHex(master,school + ":" + device,version);
}

export const enrol = api(async (req,db,version) => {
  const body = await json(req,8192);
  const model = body.android_model ?? body.model;
  const name = body.app_version ?? body.version ?? "";
  if (typeof body.device_uuid !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(body.device_uuid) ||
      typeof model !== "string" || !model.trim() || model.length > 160 ||
      typeof name !== "string" || name.length > 100) fail(400,"Invalid phone details");
  const master = masterKey();
  let admin: string | null = null, code: string | null = null;
  if (body.code !== undefined) {
    if (typeof body.code !== "string" || body.email !== undefined || body.password !== undefined)
      fail(400,"Supply either an enrolment code or an admin login");
    code = body.code.trim().toUpperCase();
    if (!/^ENR-[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(code!)) fail(401,"unauthorized");
  } else {
    if (typeof body.email !== "string" || typeof body.password !== "string" || !body.password)
      fail(400,"Admin email and password required");
    const publicKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    if (!publicKey) fail(503,"Admin sign-in is not configured");
    // A password session must never replace the server client's credentials.
    const auth = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!,publicKey,{auth:{persistSession:false,autoRefreshToken:false}});
    const {data,error} = await auth.auth.signInWithPassword({email:body.email.trim(),password:body.password});
    if (error?.status === 429) fail(429,"rate_limited");
    if (error && (!error.status || error.status >= 500)) fail(503,"Admin sign-in unavailable");
    if (error || !data.user) fail(401,"unauthorized");
    admin = data.user.id;
  }
  const token = randomBytes(32).toString("hex");
  const {key_version,...out} = await rpc(db,"enrol_phone",{p_admin:admin,p_code:code,p_uuid:body.device_uuid,
    p_model:model.trim(),p_version_name:name,p_version:version,p_hash:sha256Hex(token)});
  return {...out,token,hmac_secret:phoneKey(master,out.school_id,body.device_uuid,key_version)};
});

function timestamp(v: unknown): number {
  const t = typeof v === "string" && /^\d{4}-\d\d-\d\dT.*(Z|[+-]\d\d:\d\d)$/i.test(v)
    ? Date.parse(v) : typeof v === "number" ? v : NaN;
  if (!Number.isSafeInteger(t) || t < -62135596800000 || t > 253402300799999)
    fail(400,"Invalid record timestamp");
  return t;
}
function parseRecord(raw: Record<string,unknown>): RecordPayload {
  const numberOrNull = (v: unknown, min: number, max: number) => v == null ||
    (typeof v === "number" && Number.isFinite(v) && v >= min && v <= max);
  if (!raw || typeof raw !== "object" || typeof raw.client_uuid !== "string" || !uuid.test(raw.client_uuid) ||
      !integer(raw.school_id,Number.MAX_SAFE_INTEGER) || !integer(raw.staff_id,Number.MAX_SAFE_INTEGER) ||
      typeof raw.device_uuid !== "string" || !["IN","OUT"].includes(String(raw.event_type)) ||
      !integer(raw.elapsed_realtime_ms,Number.MAX_SAFE_INTEGER) || !integer(raw.boot_count) ||
      (raw.sync_anchor_elapsed_ms != null && !integer(raw.sync_anchor_elapsed_ms,Number.MAX_SAFE_INTEGER)) ||
      (raw.sync_anchor_boot_count != null && !integer(raw.sync_anchor_boot_count)) ||
      !numberOrNull(raw.lat,-90,90) || !numberOrNull(raw.lng,-180,180) || !numberOrNull(raw.accuracy_m,0,1e7) ||
      typeof raw.is_mock_location !== "boolean" || typeof raw.selfie_sha256 !== "string" || !digest.test(raw.selfie_sha256) ||
      !integer(raw.qr_payload_id,Number.MAX_SAFE_INTEGER) || typeof raw.hmac !== "string" || !digest.test(raw.hmac))
    fail(400,"Invalid record fields");
  return {client_uuid:raw.client_uuid,school_id:raw.school_id,staff_id:raw.staff_id,device_uuid:raw.device_uuid,
    event_type:raw.event_type as RecordPayload["event_type"],device_wall_time:timestamp(raw.device_wall_time),
    created_offline_at:timestamp(raw.created_offline_at),gnss_time:raw.gnss_time == null ? null : timestamp(raw.gnss_time),
    sync_anchor_server_time:raw.sync_anchor_server_time == null ? null : timestamp(raw.sync_anchor_server_time),
    elapsed_realtime_ms:raw.elapsed_realtime_ms,boot_count:raw.boot_count,sync_anchor_elapsed_ms:raw.sync_anchor_elapsed_ms ?? null,
    sync_anchor_boot_count:raw.sync_anchor_boot_count ?? null,lat:(raw.lat ?? null) as number|null,lng:(raw.lng ?? null) as number|null,
    accuracy_m:(raw.accuracy_m ?? null) as number|null,is_mock_location:raw.is_mock_location,selfie_sha256:raw.selfie_sha256,
    qr_payload_id:raw.qr_payload_id,hmac:raw.hmac};
}
export const uploadRecords = api(async (req,db,version) => {
  const hash = tokenHash(req);
  const ctx = await rpc(db,"upload_context",{p_hash:hash});
  const key = phoneKey(masterKey(),ctx.school_id,ctx.device_uuid,ctx.key_version);
  const body = await json(req,256*1024);
  const records = body.records ?? body.batch, pending = body.pending_count ?? body.pending ?? null;
  if (!Array.isArray(records) || records.length>50 || (pending !== null && !integer(pending)))
    fail(400,"Expected up to 50 records and a nonnegative pending count");
  const items = [], rejected: [string,string][] = [];
  const iso = (t: number|null) => t === null ? null : new Date(t).toISOString();
  for (const raw of records) {
    try {
      const p = parseRecord(raw);
      if (p.school_id !== ctx.school_id || p.device_uuid !== ctx.device_uuid) fail(400,"Wrong phone or school");
      if (!hmacOk(p,key)) fail(400,"HMAC_INVALID");
      const {time,source} = trustedTime(p);
      timestamp(time);
      const {flags,distance} = computeFlags({p,trusted:time,source,gateLat:ctx.lat,gateLng:ctx.lng,radiusM:ctx.radius,
        deviceOwner:ctx.owner,uploadedAt:Date.now(),maxSyncDelayHours:ctx.delay});
      items.push({payload:{...p,device_wall_time:iso(p.device_wall_time),created_offline_at:iso(p.created_offline_at),
        gnss_time:iso(p.gnss_time),sync_anchor_server_time:iso(p.sync_anchor_server_time)},trusted:iso(time),source,flags,distance});
    } catch (e) {
      if (!(e instanceof Problem)) throw e;
      rejected.push([typeof raw?.client_uuid === "string" ? raw.client_uuid : "",e.message]);
    }
  }
  const saved = await rpc(db,"save_phone_batch",{p_hash:hash,p_version:version,p_pending:pending,p_items:items});
  const accepted: string[] = [], needs_photo: string[] = [], flags: [string,string[]][] = [];
  for (const row of saved.results) {
    if (row.reason) { rejected.push([row.uuid,row.reason]); continue; }
    accepted.push(row.uuid);
    if (row.needs_photo) needs_photo.push(row.uuid);
    flags.push([row.uuid,row.flags]);
  }
  return {accepted,rejected,needs_photo,flags,server_time:saved.server_time};
});

export function uploadSelfie(req: Request, id: string) {
  return api(async (request,db) => {
    const hash = tokenHash(request);
    if (!uuid.test(id)) fail(400,"Invalid record UUID");
    if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "image/jpeg")
      fail(415,"Expected image/jpeg");
    const photo = await bytes(request,2*1024*1024);
    if (photo.length < 5 || photo.readUIntBE(0,3) !== 0xffd8ff || photo.readUInt16BE(photo.length-2) !== 0xffd9)
      fail(422,"Expected JPEG data");
    const args = {p_hash:hash,p_uuid:id,p_digest:sha256Hex(photo)};
    const current = await rpc(db,"phone_selfie",{...args,p_finish:false});
    if (!current.uploaded) {
      const {error} = await db.storage.from("selfies").upload(current.path,photo,{contentType:"image/jpeg",upsert:true});
      if (error) fail(503,"Photo storage unavailable; retry the upload");
      await rpc(db,"phone_selfie",{...args,p_finish:true});
    }
    return {client_uuid:id,uploaded:true};
  })(req);
}
