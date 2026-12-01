import { createClient } from "@supabase/supabase-js";
import { sha256Hex } from "./crypto";

type Operation = "bootstrap" | "heartbeat";
const maxInteger = 2147483647;
function integer(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
}

function reply(body: unknown, status = 200) {
  return Response.json(body, { status, headers: {
    "Cache-Control": "private, no-store",
    ...(status === 429 ? { "Retry-After": "60" } : {}),
  } });
}

export async function phoneStatus(request: Request, operation: Operation) {
  const bearer = /^Bearer ([^\s]{1,256})$/i.exec(request.headers.get("authorization") ?? "");
  if (!bearer) return reply({ error: "unauthorized" }, 401);
  const version = request.headers.get("X-App-Version-Code") ?? "";
  if (!/^\d+$/.test(version) || !integer(Number(version), 1, maxInteger))
    return reply({ error: "Invalid X-App-Version-Code" }, 400);

  const since = new URL(request.url).searchParams.get("since");
  if (since !== null && (!/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/i.test(since) || !Number.isFinite(Date.parse(since))))
    return reply({ error: "Expected an ISO timestamp with a timezone for since" }, 400);

  let pending: number | null = null;
  let battery: number | null = null;
  let versionName: string | null = null;
  if (operation === "heartbeat") {
    const body = await request.json().catch(() => null);
    if (!body || !integer(body.pending_count, 0, maxInteger) || !integer(body.battery, 0, 100) ||
      (body.app_version !== undefined && (typeof body.app_version !== "string" || body.app_version.length > 100)))
      return reply({ error: "Invalid heartbeat" }, 400);
    pending = body.pending_count;
    battery = body.battery;
    versionName = body.app_version ?? null;
  }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const secret = process.env.SUPABASE_SECRET_KEY;
  if (!url || !secret) return reply({ error: "Phone service is not configured" }, 503);
  const db = createClient(url, secret, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await db.rpc("phone_status", {
    p_token_hash: sha256Hex(bearer[1]), p_version: Number(version), p_operation: operation,
    p_since: since, p_pending: pending, p_battery: battery, p_version_name: versionName,
  });
  if (error || !data) return reply({ error: "Phone service unavailable" }, 503);
  if (data.error === "unauthorized") return reply(data, 401);
  if (data.error === "rate_limited") return reply(data, 429);
  if (data.error) return reply(data, 400);
  return reply(data);
}
