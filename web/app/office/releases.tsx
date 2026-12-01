"use client";
import { useState } from "react";
import { stamp } from "@/lib/office-data";
import {
  useOffice,
  Card,
  Field,
  Table,
  Form,
  val,
  officeAction,
} from "./shared";
export function Releases() {
  const { db, admin, data, edit } = useOffice(),
    p = data.policy;
  const [assets, setAssets] = useState<{ name: string; url: string }[]>([]),
    [url, setUrl] = useState(""),
    [days, setDays] = useState(p?.grace_days ?? 7),
    [message, setMessage] = useState(""),
    [loading, setLoading] = useState(false);
  if (!p)
    return (
      <Card title="Update policy">
        <p>No update policy has been configured for this school.</p>
      </Card>
    );
  const affected = data.phones.filter(
    (x) => x.status === "ACTIVE" && x.app_version_code < p.latest_version_code,
  );
  const latest = data.releases.find(
    (r) =>
      r.is_active && r.version_code === p.latest_version_code && r.published_at,
  );
  const deadline = new Date(Date.now() + days * 86400000).toISOString();
  return (
    <>
      <div className="stats">
        <div>
          <span>Latest version</span>
          <strong>{latest?.version_name ?? "—"}</strong>
        </div>
        <div>
          <span>Minimum version code</span>
          <strong>{p.min_version_code}</strong>
        </div>
        <div>
          <span>Active phones below latest</span>
          <strong>{affected.length}</strong>
        </div>
      </div>
      <Card title="Release history">
        <Table
          headers={[
            "Version",
            "Code",
            "Status",
            "Published",
            "APK",
            "Release notes",
          ]}
          rows={data.releases.map((r) => [
            r.version_name,
            r.version_code,
            r.is_active ? "Active" : r.published_at ? "Previous" : "Draft",
            stamp(r.published_at),
            <details key={r.id}>
              <summary>{(r.size_bytes / 1048576).toFixed(1)} MB</summary>
              <code>{r.sha256}</code>
            </details>,
            r.release_notes || "—",
          ])}
          empty="No APK has been published yet."
        />
      </Card>
      {admin.role === "OWNER" && (
        <details className="card" open={!p.signing_cert_sha256}>
          <summary>Release settings</summary>
          <Form
            submit={async (f) => {
              await db
                .rpc("office_release_settings", {
                  p_repo: val(f, "repo").replace(/\/$/, ""),
                  p_cert: val(f, "cert").replaceAll(":", "").toLowerCase(),
                })
                .throwOnError();
            }}
          >
            <Field
              label="GitHub repository URL"
              name="repo"
              type="url"
              defaultValue={p.apk_repo_url ?? ""}
            />
            <label>
              Release signing certificate SHA-256
              <input
                name="cert"
                defaultValue={p.signing_cert_sha256 ?? ""}
                readOnly={!!p.signing_cert_sha256}
                required
              />
            </label>
            <button>Save release settings</button>
          </Form>
        </details>
      )}
      {edit && (
        <Card title="Publish a verified APK">
          <Form
            submit={async (f) => {
              const result = await officeAction(db, {
                action: "publish",
                url,
                notes: val(f, "notes"),
              });
              return "Published version code " + result.version + ".";
            }}
          >
            <button
              type="button"
              className="secondary"
              disabled={loading || !p.apk_repo_url}
              onClick={async () => {
                setLoading(true);
                setMessage("");
                try {
                  const r = await officeAction(db, { action: "list" });
                  setAssets(r.assets);
                  if (!r.assets.length) setMessage("No APK assets found.");
                } catch (e) {
                  setMessage((e as Error).message);
                } finally {
                  setLoading(false);
                }
              }}
            >
              Find GitHub releases
            </button>
            {message && <p role="status">{message}</p>}
            {!!assets.length && (
              <label>
                GitHub release asset
                <select
                  onChange={(e) => setUrl(e.target.value)}
                  defaultValue=""
                >
                  <option value="">Select an APK</option>
                  {assets.map((a) => (
                    <option key={a.url} value={a.url}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label>
              APK asset URL
              <input
                type="url"
                value={url}
                required
                onChange={(e) => setUrl(e.target.value)}
              />
            </label>
            <label>
              Release notes
              <textarea name="notes" rows={3} />
            </label>
            <button disabled={!p.apk_repo_url || !p.signing_cert_sha256}>
              Verify and publish
            </button>
          </Form>
        </Card>
      )}
      <Card title="Required update">
        <p>
          {p.block_after
            ? "Current grace deadline: " + stamp(p.block_after)
            : "No active grace deadline."}
        </p>
        {edit && latest && p.min_version_code < p.latest_version_code && (
          <Form
            submit={async () => {
              if (
                !confirm(
                  "Require " +
                    latest.version_name +
                    " for " +
                    affected.length +
                    " phones after " +
                    days +
                    " days?",
                )
              )
                throw Error("Update cancelled");
              await db
                .rpc("office_force_version", {
                  p_version: latest.version_code,
                  p_grace: days,
                })
                .throwOnError();
              return "Required version updated.";
            }}
          >
            <label>
              Grace period (days)
              <input
                type="number"
                min={0}
                max={90}
                required
                value={days}
                onChange={(e) => setDays(Number(e.target.value))}
              />
            </label>
            <p>
              {affected.length} active phones below version{" "}
              {latest.version_name}. Proposed deadline · {stamp(deadline)}
            </p>
            <button>Force update</button>
          </Form>
        )}
      </Card>
      <Card title="Phone update status">
        <Table
          headers={[
            "Phone",
            "Version code",
            "Last seen",
            "Pending records",
            "Will be blocked on",
          ]}
          rows={data.phones.map((d) => [
            d.label,
            d.app_version_code,
            stamp(d.last_seen_at),
            d.pending_count,
            d.status === "ACTIVE" && d.app_version_code < p.min_version_code
              ? stamp(p.block_after)
              : "—",
          ])}
        />
      </Card>
    </>
  );
}
