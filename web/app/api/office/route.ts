import { createClient } from "@supabase/supabase-js";
import { randomBytes } from "node:crypto";
import ApkReader from "@devicefarmer/adbkit-apkreader";
import { publicKeyHex, signQr } from "@/lib/crypto";
import { downloadApk, repoName, verifyApk } from "@/lib/verified-apk";

export const maxDuration = 120;
const reply = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
export async function POST(req: Request) {
  const token = /^Bearer (\S+)$/i.exec(
    req.headers.get("authorization") ?? "",
  )?.[1];
  if (!token) return reply({ error: "Sign in to continue" }, 401);
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL,
    key = process.env.SUPABASE_SECRET_KEY;
  if (!url || !key)
    return reply({ error: "Office service credentials are missing" }, 503);
  const db = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const {
    data: { user },
    error: authError,
  } = await db.auth.getUser(token);
  if (authError || !user) return reply({ error: "Session expired" }, 401);
  const { data: admin, error } = await db
    .from("admins")
    .select("school_id,role,active,must_change_password")
    .eq("user_id", user.id)
    .maybeSingle();
  if (error) return reply({ error: "Cannot load office permissions" }, 503);
  if (
    !admin?.active ||
    admin.must_change_password ||
    !["OWNER", "HEAD_TEACHER"].includes(admin.role)
  )
    return reply({ error: "Editor access required" }, 403);
  try {
    const input = await req.json();
    const actor = { p_actor: user.id, p_school: admin.school_id };
    if (input.action === "gate") {
      const hex = process.env.QR_SIGNING_PRIVATE_KEY;
      if (!hex || !/^[a-f0-9]{64}$/i.test(hex))
        return reply({ error: "Configure the gate QR signing key first" }, 503);
      const label = String(input.label ?? "")
        .trim()
        .slice(0, 80);
      if (!label) return reply({ error: "Enter a gate name" }, 400);
      const seed = Buffer.from(hex, "hex"),
        id = randomBytes(4).readUInt32BE(0);
      const payload = signQr(seed, {
        v: 1,
        school_id: admin.school_id,
        gate_id: label,
        issued_at: Math.floor(Date.now() / 1000),
        qr_id: id,
      });
      await db
        .rpc("office_gate", {
          ...actor,
          p_id: id,
          p_key: publicKeyHex(seed),
          p_payload: payload,
          p_label: label,
        })
        .throwOnError();
      return reply({ ok: true });
    }
    const { data: policy } = await db
      .from("update_policies")
      .select("apk_repo_url,signing_cert_sha256")
      .eq("school_id", admin.school_id)
      .single()
      .throwOnError();
    const repo = String(policy?.apk_repo_url ?? "");
    const slug = repoName(repo);
    if (input.action === "list") {
      const res = await fetch(
        "https://api.github.com/repos/" + slug + "/releases?per_page=50",
        { cache: "no-store", signal: AbortSignal.timeout(15000) },
      );
      if (!res.ok)
        throw new Error(
          "GitHub could not list releases. You can paste an asset URL.",
        );
      const releases = (await res.json()) as {
        draft: boolean;
        assets: { name: string; browser_download_url: string }[];
        tag_name: string;
      }[];
      return reply({
        assets: releases
          .filter((r) => !r.draft)
          .flatMap((r) =>
            r.assets
              .filter((a) => /\.apk$/i.test(a.name))
              .map((a) => ({
                name: r.tag_name + " · " + a.name,
                url: a.browser_download_url,
              })),
          ),
      });
    }
    if (input.action !== "publish")
      return reply({ error: "Unknown office action" }, 400);
    if (!policy?.signing_cert_sha256)
      throw new Error("Pin the signing certificate before publishing");
    const file = await downloadApk(repo, String(input.url)),
      sha = verifyApk(file, policy.signing_cert_sha256);
    const manifest = await (await ApkReader.open(file)).readManifest();
    const version = Number(manifest.versionCode);
    if (
      manifest.package !== "com.oakdale.clockin" ||
      !Number.isInteger(version) ||
      version <= 0 ||
      version > 2147483647 ||
      !manifest.versionName
    )
      throw new Error("Expected a versioned com.oakdale.clockin APK");
    await db
      .rpc("office_publish", {
        ...actor,
        p_repo: repo,
        p_version: version,
        p_name: String(manifest.versionName),
        p_url: input.url,
        p_sha: sha,
        p_size: file.length,
        p_cert: policy.signing_cert_sha256,
        p_notes: String(input.notes ?? "").slice(0, 8000),
      })
      .throwOnError();
    return reply({ ok: true, version });
  } catch (e) {
    return reply(
      { error: e instanceof Error ? e.message : "Office operation failed" },
      400,
    );
  }
}
