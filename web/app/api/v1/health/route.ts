import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

// GET /api/v1/health: lets a phone or a monitor check the API is up, and read server time.
export function GET() {
  return NextResponse.json({ ok: true, api: "v1", server_time: new Date().toISOString() });
}
