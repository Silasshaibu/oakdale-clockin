"use client";
import { useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { stamp, type Staff } from "@/lib/office-data";
import {
  useOffice,
  Card,
  Form,
  Field,
  Table,
  val,
  officeAction,
} from "./shared";
import { GateMap } from "./map";
async function photoFiles(file: File) {
  if (
    file.size > 5 * 1024 * 1024 ||
    !["image/jpeg", "image/png", "image/webp"].includes(file.type)
  )
    throw Error("Choose a JPEG, PNG or WebP under 5 MB.");
  const image = await createImageBitmap(file);
  function draw(max: number) {
    const ratio = Math.min(1, max / Math.max(image.width, image.height));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(image.width * ratio));
    c.height = Math.max(1, Math.round(image.height * ratio));
    c.getContext("2d")!.drawImage(image, 0, 0, c.width, c.height);
    return c;
  }
  try {
    const big = draw(900);
    const thumb = draw(96).toDataURL("image/jpeg", 0.72).split(",")[1];
    const blob = await new Promise<Blob>((resolve, reject) =>
      big.toBlob(
        (v) => (v ? resolve(v) : reject(Error("Cannot read picture"))),
        "image/jpeg",
        0.82,
      ),
    );
    return { blob, thumb };
  } finally {
    image.close();
  }
}
function StaffForm({ person }: { person?: Staff }) {
  const { db, admin } = useOffice();
  return (
    <Form
      submit={async (f) => {
        const fields = {
          staff_code: val(f, "code").toUpperCase(),
          full_name: val(f, "name"),
          role: val(f, "role"),
          phone: val(f, "phone"),
        };
        if (!person) {
          const { data } = await db
            .rpc("create_staff", {
              p_staff_code: fields.staff_code,
              p_full_name: fields.full_name,
              p_role: fields.role,
              p_phone: fields.phone,
            })
            .throwOnError();
          return "Staff added. One-time PIN: " + data[0].pin;
        }
        const file = f.get("photo");
        let extra = {};
        if (file instanceof File && file.size) {
          const { blob, thumb } = await photoFiles(file);
          const path =
            admin.school_id +
            "/" +
            person.id +
            "-" +
            crypto.randomUUID() +
            ".jpg";
          const uploaded = await db.storage
            .from("reference-photos")
            .upload(path, blob, { contentType: "image/jpeg" });
          if (uploaded.error) throw uploaded.error;
          extra = { reference_photo_path: path, thumb_jpeg_b64: thumb };
        }
        await db
          .from("staff")
          .update({ ...fields, ...extra, active: f.has("active") })
          .eq("id", person.id)
          .select("id")
          .single()
          .throwOnError();
        return "Staff details saved.";
      }}
    >
      <Field name="code" label="Staff code" defaultValue={person?.staff_code} />
      <Field name="name" label="Full name" defaultValue={person?.full_name} />
      <Field
        name="role"
        label="Role"
        defaultValue={person?.role}
        required={false}
      />
      <Field
        name="phone"
        label="Phone number"
        defaultValue={person?.phone}
        required={false}
      />
      {person && (
        <>
          <label>
            Reference photo
            <input
              type="file"
              name="photo"
              accept="image/jpeg,image/png,image/webp"
            />
          </label>
          <label className="check">
            <input
              name="active"
              type="checkbox"
              defaultChecked={person.active}
            />
            Active staff member
          </label>
        </>
      )}
      <button>{person ? "Save staff details" : "Add staff member"}</button>
    </Form>
  );
}
export function StaffPage() {
  const { db, data, edit, run } = useOffice();
  const [search, setSearch] = useState("");
  return (
    <>
      {edit && (
        <details className="card">
          <summary>Add a staff member</summary>
          <StaffForm />
        </details>
      )}
      <Card title="Staff directory">
        <label className="search">
          Find staff
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Name or staff code"
          />
        </label>
        <Table
          headers={[
            "Staff member",
            "Code",
            "Role",
            "Status",
            ...(edit ? ["Manage"] : []),
          ]}
          rows={data.staff
            .filter((s) =>
              (s.full_name + " " + s.staff_code)
                .toLowerCase()
                .includes(search.toLowerCase()),
            )
            .map((p) => [
              p.full_name,
              p.staff_code,
              p.role,
              p.active ? "Active" : "Inactive",
              ...(edit
                ? [
                    <details key={p.id}>
                      <summary>Edit</summary>
                      <StaffForm person={p} />
                      <button
                        className="secondary"
                        onClick={() => {
                          if (
                            confirm("Replace the PIN for " + p.full_name + "?")
                          )
                            void run(async () => {
                              const { data } = await db
                                .rpc("reset_staff_pin", { p_staff_id: p.id })
                                .throwOnError();
                              return "New one-time PIN: " + data;
                            });
                        }}
                      >
                        Reset PIN
                      </button>
                    </details>,
                  ]
                : []),
            ])}
        />
      </Card>
    </>
  );
}
export function Phones() {
  const { db, data, edit } = useOffice();
  return (
    <Card title="Enrolled phones">
      <Table
        headers={[
          "Phone",
          "Assigned to",
          "Status",
          "Last seen",
          "Pending",
          "Battery",
          "App version",
          ...(edit ? ["Manage"] : []),
        ]}
        rows={data.phones.map((p) => [
          <div key={p.id}>
            <b>{p.label}</b>
            <small>{p.android_model}</small>
          </div>,
          data.staff.find((s) => s.id === p.owner_staff_id)?.full_name ??
            "Shared (school)",
          p.status,
          stamp(p.last_seen_at),
          p.pending_count,
          p.battery + "%",
          p.app_version + " (" + p.app_version_code + ")",
          ...(edit
            ? [
                <details key="edit">
                  <summary>Edit</summary>
                  <Form
                    submit={async (f) => {
                      const status = val(f, "status"),
                        now = new Date().toISOString();
                      if (
                        status === "REMOVED" &&
                        p.status !== "REMOVED" &&
                        !confirm("Remove this phone from Oakdale?")
                      )
                        throw Error("Removal cancelled");
                      await db
                        .from("devices")
                        .update({
                          label: val(f, "label"),
                          owner_staff_id: Number(val(f, "owner")) || null,
                          status,
                          suspended_at: status === "SUSPENDED" ? now : null,
                          revoked_at: status === "REMOVED" ? now : null,
                        })
                        .eq("id", p.id)
                        .select("id")
                        .single()
                        .throwOnError();
                    }}
                  >
                    <Field
                      name="label"
                      label="Phone label"
                      defaultValue={p.label}
                    />
                    <label>
                      Assigned to
                      <select
                        name="owner"
                        defaultValue={p.owner_staff_id ?? ""}
                      >
                        <option value="">Shared (school)</option>
                        {data.staff.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.full_name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Status
                      <select name="status" defaultValue={p.status}>
                        {["ACTIVE", "SUSPENDED", "REMOVED"].map((s) => (
                          <option key={s}>{s}</option>
                        ))}
                      </select>
                    </label>
                    <button>Save phone</button>
                  </Form>
                </details>,
              ]
            : []),
        ])}
      />
    </Card>
  );
}
export function Settings() {
  const { db, data, edit, admin } = useOffice(),
    s = data.school;
  const [lat, setLat] = useState(String(s.geofence_lat)),
    [lng, setLng] = useState(String(s.geofence_lng)),
    [radius, setRadius] = useState(String(s.geofence_radius_m));
  return (
    <>
      <Card title="Attendance rules">
        <Form
          submit={async (f) => {
            await db
              .from("schools")
              .update({
                geofence_lat: Number(lat),
                geofence_lng: Number(lng),
                geofence_radius_m: Number(radius),
                resumption_time: val(f, "start"),
                closing_time: val(f, "end"),
                grace_minutes: Number(val(f, "grace")),
                max_sync_delay_hours: Number(val(f, "late")),
                clock_out_required: f.has("out"),
                working_days: f.getAll("day").map(Number),
              })
              .eq("id", s.id)
              .select("id")
              .single()
              .throwOnError();
          }}
        >
          <fieldset disabled={!edit}>
            <GateMap
              lat={Number(lat) || 0}
              lng={Number(lng) || 0}
              radius={Math.max(10, Number(radius) || 10)}
              onPick={
                edit
                  ? (a, b) => {
                      setLat(a.toFixed(6));
                      setLng(b.toFixed(6));
                    }
                  : undefined
              }
            />
            <div className="fields">
              {[
                ["Latitude", lat, setLat, -90, 90],
                ["Longitude", lng, setLng, -180, 180],
                ["Radius (metres)", radius, setRadius, 10, 5000],
              ].map(([label, v, set, min, max]) => (
                <label key={String(label)}>
                  {String(label)}
                  <input
                    type="number"
                    step="any"
                    required
                    min={Number(min)}
                    max={Number(max)}
                    value={String(v)}
                    onChange={(e) =>
                      (set as (v: string) => void)(e.target.value)
                    }
                  />
                </label>
              ))}
              <Field
                type="time"
                label="Resumption"
                name="start"
                defaultValue={s.resumption_time.slice(0, 5)}
              />
              <Field
                type="time"
                label="Closing time"
                name="end"
                defaultValue={s.closing_time.slice(0, 5)}
              />
              <Field
                type="number"
                name="grace"
                label="Grace (minutes)"
                min={0}
                max={240}
                defaultValue={s.grace_minutes}
              />
              <Field
                type="number"
                name="late"
                label="Late upload (hours)"
                min={1}
                max={720}
                defaultValue={s.max_sync_delay_hours}
              />
            </div>
            <div className="actions">
              {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map(
                (day, i) => (
                  <label className="check" key={day}>
                    <input
                      type="checkbox"
                      name="day"
                      value={i}
                      defaultChecked={s.working_days.includes(i)}
                    />
                    {day}
                  </label>
                ),
              )}
            </div>
            <label className="check">
              <input
                type="checkbox"
                name="out"
                defaultChecked={s.clock_out_required}
              />
              Require clock-out
            </label>
            {edit && <button>Save attendance rules</button>}
          </fieldset>
        </Form>
      </Card>
      <Card title="School holidays">
        <Table
          headers={["Date", "Holiday", ...(edit ? ["Manage"] : [])]}
          rows={data.holidays.map((h) => [
            h.date,
            h.label,
            ...(edit
              ? [
                  <Form
                    key={h.id}
                    submit={async () => {
                      await db
                        .from("holidays")
                        .delete()
                        .eq("id", h.id)
                        .throwOnError();
                    }}
                  >
                    <button className="secondary">Remove</button>
                  </Form>,
                ]
              : []),
          ])}
        />
        {edit && (
          <Form
            submit={async (f) => {
              await db
                .from("holidays")
                .insert({
                  school_id: admin.school_id,
                  date: val(f, "date"),
                  label: val(f, "name"),
                })
                .throwOnError();
            }}
          >
            <Field name="date" label="Holiday date" type="date" />
            <Field name="name" label="Holiday name" />
            <button>Add holiday</button>
          </Form>
        )}
      </Card>
      {edit && (
        <Card title="Phone settings PIN">
          <Form
            submit={async (f) => {
              await db
                .rpc("set_phone_settings_pin", { p_pin: val(f, "pin") })
                .throwOnError();
            }}
          >
            <label>
              New PIN
              <input
                type="password"
                inputMode="numeric"
                pattern="[0-9]{4,6}"
                required
                name="pin"
              />
            </label>
            <button>Update PIN</button>
          </Form>
        </Card>
      )}
    </>
  );
}
export function Gate() {
  const { db, data, edit } = useOffice();
  return (
    <>
      <Card title="Gate poster">
        {!data.gates.length && <p>No active gate poster.</p>}
        {data.gates.map((g) => (
          <div className="poster" key={g.id}>
            <h2>{data.school.name}</h2>
            <p>Scan to clock in or out · {g.gate_label}</p>
            <QRCodeSVG value={g.payload} size={256} marginSize={4} />
            <p>Issued {stamp(g.issued_at)}</p>
            <div className="actions noprint">
              <button onClick={() => window.print()}>Print A4 poster</button>
              {edit && (
                <Form
                  submit={async () => {
                    if (!confirm("Revoke this gate poster?"))
                      throw Error("Cancelled");
                    await db
                      .from("qr_codes")
                      .update({ revoked_at: new Date().toISOString() })
                      .eq("id", g.id)
                      .select("id")
                      .single()
                      .throwOnError();
                  }}
                >
                  <button className="secondary">Revoke poster</button>
                </Form>
              )}
            </div>
          </div>
        ))}
      </Card>
      {edit && (
        <Card title="Issue a gate poster">
          <Form
            submit={async (f) => {
              if (
                data.gates.length &&
                !confirm("Replace the active gate poster?")
              )
                throw Error("Cancelled");
              await officeAction(db, {
                action: "gate",
                label: val(f, "label"),
              });
            }}
          >
            <Field name="label" label="Gate name" defaultValue="Main gate" />
            <button>Generate poster</button>
          </Form>
        </Card>
      )}
    </>
  );
}
export function Enrolment() {
  const { db, edit } = useOffice();
  const [code, setCode] = useState<{ code: string; expires_at: string } | null>(
      null,
    ),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  return (
    <Card title="One-time phone enrolment">
      {edit ? (
        <>
          <p>
            Generate a code at the school office, then scan or enter it on the
            phone within 10 minutes.
          </p>
          <button
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setError("");
              const { data, error } = await db.rpc("issue_enrol_code");
              if (error) setError(error.message);
              else setCode(data);
              setBusy(false);
            }}
          >
            Generate enrolment code
          </button>
          {error && <p role="alert">{error}</p>}
          {code && (
            <div className="poster">
              <QRCodeSVG value={code.code} size={200} marginSize={4} />
              <h2>{code.code}</h2>
              <p>Expires {stamp(code.expires_at)}</p>
            </div>
          )}
        </>
      ) : (
        <p>Ask the owner or head teacher to enrol a phone.</p>
      )}
    </Card>
  );
}
export function Audit() {
  const { data } = useOffice();
  return (
    <Card title="School activity">
      <Table
        headers={["Time", "Actor", "Action", "Target", "Changes"]}
        rows={data.audit.map((a) => [
          stamp(a.at),
          a.actor_label ?? a.actor_id ?? a.actor_type,
          a.action,
          a.target_id ?? "—",
          <details key={a.id}>
            <summary>Details</summary>
            <pre>{JSON.stringify(a.details, null, 2)}</pre>
          </details>,
        ])}
      />
    </Card>
  );
}
