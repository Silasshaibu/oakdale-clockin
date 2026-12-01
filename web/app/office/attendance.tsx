"use client";
import { useEffect, useState } from "react";
import { csv, daily, monthly, stamp, time } from "@/lib/office-data";
import { useOffice, Table, Card, Form, val } from "./shared";
import { GateMap } from "./map";
function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob),
    a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function Attendance({ reports = false }: { reports?: boolean }) {
  const { data, date, setDate } = useOffice();
  const [mode, setMode] = useState("daily"),
    [filter, setFilter] = useState("");
  const days = daily(data, date),
    month = reports && mode === "monthly",
    zone = data.school.timezone;
  const columns = month
    ? [
        "Staff",
        "Days",
        "Present",
        "Absent",
        "Late",
        "Late min",
        "Missing out",
        "Flags",
      ]
    : ["Staff", "Status", "Clock in", "Clock out", "Flags"];
  const lines = month
    ? monthly(data, date.slice(0, 7)).map((r) => [
        r.person.full_name,
        r.days,
        r.present,
        r.absent,
        r.late,
        r.minutes,
        r.missingOut,
        r.flags,
      ])
    : days.map((r) => [
        r.person.full_name,
        r.status,
        time(r.start?.trusted_time ?? null, zone),
        time(r.end?.trusted_time ?? null, zone),
        [...new Set(r.flags.map((f) => f.code))].join(", ") || "—",
      ]);
  const visible = lines.filter((r) =>
    String(r[0]).toLowerCase().includes(filter.toLowerCase()),
  );
  const title = month
    ? "Monthly summary · " + date.slice(0, 7)
    : "Daily register · " + date;
  async function pdf() {
    const { jsPDF } = await import("jspdf");
    const doc = new jsPDF({ orientation: "landscape" });
    const widths = month
      ? [66, 24, 28, 28, 24, 28, 36, 28]
      : [65, 38, 30, 30, 110];
    let y = 0;
    const heading = () => {
      doc.setFontSize(16);
      doc.text(data.school.name, 12, 16);
      doc.setFontSize(11);
      doc.text(title, 12, 24);
      let x = 12;
      columns.forEach((h, i) => {
        doc.text(h, x, 35);
        x += widths[i];
      });
      y = 44;
    };
    heading();
    for (const row of visible) {
      const cells = row.map(
        (v, i) => doc.splitTextToSize(String(v), widths[i] - 4) as string[],
      );
      const height = Math.max(...cells.map((c) => c.length)) * 5 + 4;
      if (y + height > 200) {
        doc.addPage();
        heading();
      }
      let x = 12;
      cells.forEach((cell, i) => {
        doc.text(cell, x, y);
        x += widths[i];
      });
      y += height;
    }
    doc.save(title + ".pdf");
  }
  return (
    <>
      <div className="toolbar">
        {reports && (
          <label>
            Report
            <select value={mode} onChange={(e) => setMode(e.target.value)}>
              <option value="daily">Daily register</option>
              <option value="monthly">Monthly summary</option>
            </select>
          </label>
        )}
        <label>
          {month ? "Month" : "Register date"}
          <input
            type={month ? "month" : "date"}
            value={month ? date.slice(0, 7) : date}
            onChange={(e) => {
              if (e.target.value)
                setDate(e.target.value + (month ? "-01" : ""));
            }}
          />
        </label>
        {reports && (
          <div className="actions">
            <button
              className="secondary"
              onClick={() =>
                download(
                  new Blob([csv([columns, ...visible])], {
                    type: "text/csv;charset=utf-8",
                  }),
                  title + ".csv",
                )
              }
            >
              Export CSV
            </button>
            <button onClick={pdf}>Export PDF</button>
          </div>
        )}
      </div>
      {!reports && (
        <div className="stats">
          {[
            ["Clocked in", days.filter((r) => r.start).length],
            ["Late arrivals", days.filter((r) => r.start?.is_late).length],
            [
              "Awaiting clock-in",
              days.filter((r) => ["Absent", "Not in yet"].includes(r.status))
                .length,
            ],
            [
              "Pending on phones",
              data.phones.reduce((a, p) => a + p.pending_count, 0),
            ],
          ].map(([label, n]) => (
            <div key={label}>
              <span>{label}</span>
              <strong>{n}</strong>
            </div>
          ))}
        </div>
      )}
      <Card title={month ? "Monthly summary" : "Daily register"}>
        <label className="search">
          Find staff
          <input
            type="search"
            placeholder="Search by name"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
        </label>
        <Table
          headers={columns}
          rows={visible.map((row) =>
            row.map((c, i) =>
              !month && i === 1 ? (
                <span className={"pill " + String(c).toLowerCase()}>{c}</span>
              ) : (
                c
              ),
            ),
          )}
        />
      </Card>
    </>
  );
}
function Photo({
  bucket,
  path,
  label,
}: {
  bucket: string;
  path: string | null;
  label: string;
}) {
  const { db } = useOffice();
  const [url, setUrl] = useState("");
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      if (!path) return;
      const { data } = await db.storage.from(bucket).createSignedUrl(path, 300);
      if (live) {
        setUrl(data?.signedUrl ?? "");
        timer = setTimeout(load, 240000);
      }
    }
    setUrl("");
    void load();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [db, path, bucket]);
  return (
    <figure>
      {url ? (
        <img src={url} alt={label} />
      ) : (
        <div className="photo-empty">
          {path ? "Photo unavailable" : "No photo"}
        </div>
      )}
      <figcaption>{label}</figcaption>
    </figure>
  );
}
export function Review() {
  const { db, data, edit } = useOffice();
  if (!data.records.length)
    return (
      <Card title="Pending decisions">
        <p className="empty">No attendance records are waiting for review.</p>
      </Card>
    );
  return (
    <>
      {data.records.map((r) => {
        const staff = data.staff.find((s) => s.id === r.staff_id);
        return (
          <Card key={r.id} title={staff?.full_name ?? "Staff " + r.staff_id}>
            <p>
              {r.event_type === "IN" ? "Clock in" : "Clock out"} ·{" "}
              {r.local_date}
            </p>
            <div className="photos">
              <Photo
                bucket="selfies"
                path={r.selfie_path}
                label="Clock-in selfie"
              />
              <Photo
                bucket="reference-photos"
                path={staff?.reference_photo_path ?? null}
                label="Reference photo"
              />
            </div>
            <p>
              Trusted time · {stamp(r.trusted_time)} ({r.time_source})<br />
              Phone time · {stamp(r.device_wall_time)}
            </p>
            <ul>
              {r.attendance_flags.map((f) => (
                <li key={f.code}>
                  {f.code.replaceAll("_", " ")} · {f.detail}
                </li>
              ))}
            </ul>
            <p>
              {r.distance_from_gate_m == null
                ? "No GPS fix"
                : Math.round(r.distance_from_gate_m) + " m from the gate"}
            </p>
            <GateMap
              lat={data.school.geofence_lat}
              lng={data.school.geofence_lng}
              radius={data.school.geofence_radius_m}
              point={
                r.lat != null && r.lng != null ? [r.lat, r.lng] : undefined
              }
            />
            {edit && (
              <Form
                submit={async (f) => {
                  await db
                    .rpc("review_record", {
                      p_record_id: r.id,
                      p_approve: val(f, "decision") === "approve",
                      p_note: val(f, "note"),
                    })
                    .throwOnError();
                  return "Review recorded.";
                }}
              >
                <label>
                  Decision
                  <select name="decision">
                    <option value="approve">Approve</option>
                    <option value="reject">Reject</option>
                  </select>
                </label>
                <label>
                  Review note
                  <input name="note" required />
                </label>
                <button>Save decision</button>
              </Form>
            )}
          </Card>
        );
      })}
    </>
  );
}
