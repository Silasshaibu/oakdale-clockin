"use client";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import Link from "next/link";
import { createClient } from "@supabase/supabase-js";
import {
  TreeDeciduous,
  CalendarDays,
  ListChecks,
  Users,
  Smartphone,
  ChartNoAxesColumn,
  SlidersHorizontal,
  QrCode,
  ScanLine,
  PackageCheck,
  History,
  LogOut,
  Menu,
  X,
} from "lucide-react";
import {
  loadOffice,
  localDate,
  sections,
  type Admin,
  type Office,
  type Section,
} from "@/lib/office-data";
import { Context, Field } from "./shared";
import { Attendance, Review } from "./attendance";
import {
  StaffPage,
  Phones,
  Settings,
  Gate,
  Enrolment,
  Audit,
} from "./management";
import { Releases } from "./releases";
const icons = [
  CalendarDays,
  ListChecks,
  Users,
  Smartphone,
  ChartNoAxesColumn,
  SlidersHorizontal,
  QrCode,
  ScanLine,
  PackageCheck,
  History,
];
function Brand() {
  return (
    <div className="brand">
      <span>
        <TreeDeciduous size={28} />
      </span>
      <div>
        Oakdale<small>School office</small>
      </div>
    </div>
  );
}
export function OfficeApp({
  section,
  url,
  apiKey,
}: {
  section: Section;
  url: string;
  apiKey: string;
}) {
  const db = useMemo(
    () => (url && apiKey ? createClient(url, apiKey) : null),
    [url, apiKey],
  );
  const [uid, setUid] = useState<string | null | undefined>(undefined),
    [admin, setAdmin] = useState<Admin | null>(null),
    [data, setData] = useState<Office | null>(null);
  const [date, setDate] = useState(() => localDate(60)),
    [rev, refresh] = useState(0),
    [error, setError] = useState(""),
    [note, setNote] = useState(""),
    [busy, setBusy] = useState(false),
    [mobile, setMobile] = useState(false);
  useEffect(() => {
    if (!db) {
      setUid(null);
      return;
    }
    const { data } = db.auth.onAuthStateChange((_, s) =>
      setUid(s?.user.id ?? null),
    );
    return () => data.subscription.unsubscribe();
  }, [db]);
  useEffect(() => {
    let active = true;
    setAdmin(null);
    setData(null);
    setError("");
    setNote("");
    if (db && uid)
      db.from("admins")
        .select("name,role,school_id,must_change_password")
        .eq("user_id", uid)
        .eq("active", true)
        .single()
        .then(({ data, error }) => {
          if (active) {
            if (error || !data)
              setError("This account has no active office access.");
            else setAdmin(data);
          }
        });
    return () => {
      active = false;
    };
  }, [db, uid]);
  useEffect(() => {
    let active = true;
    setData(null);
    if (db && admin && !admin.must_change_password)
      loadOffice(db, admin.school_id, section, date)
        .then((d) => {
          if (active) setData(d);
        })
        .catch((e) => {
          if (active) setError(e.message);
        });
    return () => {
      active = false;
    };
  }, [db, admin, section, date, rev]);
  async function run(fn: () => Promise<string | void>) {
    setBusy(true);
    setError("");
    setNote("");
    try {
      const message = await fn();
      setNote(message ?? "Saved.");
      refresh((r) => r + 1);
    } catch (e) {
      setError(
        e && typeof e === "object" && "message" in e
          ? String(e.message)
          : "Could not complete the action.",
      );
    } finally {
      setBusy(false);
    }
  }
  async function login(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setError("");
    setBusy(true);
    try {
      if (!db)
        throw Error(
          "Set the Supabase URL and publishable key to enable sign-in.",
        );
      if (admin?.must_change_password) {
        const password = String(f.get("password"));
        if (password !== f.get("repeat"))
          throw Error("Passwords do not match.");
        const changed = await db.auth.updateUser({ password });
        if (changed.error) throw changed.error;
        await db
          .from("admins")
          .update({ must_change_password: false })
          .eq("user_id", uid)
          .throwOnError();
        setAdmin({ ...admin, must_change_password: false });
      } else {
        const { error } = await db.auth.signInWithPassword({
          email: String(f.get("email")).trim(),
          password: String(f.get("password")),
        });
        if (error) throw error;
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Sign-in failed.");
    } finally {
      setBusy(false);
    }
  }
  if (!uid || !admin || admin.must_change_password)
    return (
      <main className="login">
        <div className="loginpanel">
          <Brand />
          <h1>
            {admin?.must_change_password
              ? "Choose a new password"
              : "Office sign-in"}
          </h1>
          <p>Oakdale Nursery &amp; Primary School</p>
          {uid === undefined ? (
            <p>Opening office…</p>
          ) : uid && !admin ? (
            <>
              {error && <p role="alert">{error}</p>}
              <button onClick={() => db?.auth.signOut()}>Sign out</button>
            </>
          ) : (
            <form onSubmit={login}>
              {!admin && (
                <Field name="email" label="Email address" type="email" />
              )}
              <label>
                {admin ? "New password" : "Password"}
                <input
                  name="password"
                  type="password"
                  autoComplete={admin ? "new-password" : "current-password"}
                  required
                  minLength={admin ? 10 : 1}
                />
              </label>
              {admin && (
                <Field type="password" label="Confirm password" name="repeat" />
              )}
              {error && <p role="alert">{error}</p>}
              <button disabled={busy}>
                {admin ? "Save password" : "Sign in"}
              </button>
            </form>
          )}
        </div>
      </main>
    );
  const pages = {
    today: <Attendance />,
    reports: <Attendance reports />,
    review: <Review />,
    staff: <StaffPage />,
    phones: <Phones />,
    settings: <Settings />,
    gate: <Gate />,
    enrolment: <Enrolment />,
    releases: <Releases />,
    audit: <Audit />,
  };
  return (
    <div className="shell">
      <aside className={mobile ? "open" : ""}>
        <Brand />
        <nav>
          {Object.entries(sections).map(([key, title], i) => {
            const Icon = icons[i];
            return (
              <Link
                key={key}
                aria-current={section === key ? "page" : undefined}
                href={key === "today" ? "/" : "/" + key}
                onClick={() => {
                  setMobile(false);
                  setNote("");
                  setError("");
                }}
              >
                <Icon size={17} />
                {title}
              </Link>
            );
          })}
        </nav>
        <div className="account">
          <b>{admin.name}</b>
          <small>{admin.role.replaceAll("_", " ").toLowerCase()}</small>
          <button aria-label="Sign out" onClick={() => db?.auth.signOut()}>
            <LogOut size={17} />
          </button>
        </div>
      </aside>
      <main className="desk">
        <header className="top">
          <button
            className="mobile-toggle"
            aria-label="Toggle navigation"
            onClick={() => setMobile((v) => !v)}
          >
            {mobile ? <X /> : <Menu />}
          </button>
          <span>{data?.school.name ?? "Oakdale Nursery & Primary School"}</span>
          <span>Africa/Lagos</span>
        </header>
        <article>
          <h1>{sections[section]}</h1>
          {error && (
            <div role="alert">
              {error}{" "}
              <button
                className="quiet"
                onClick={() => {
                  setError("");
                  refresh((v) => v + 1);
                }}
              >
                Retry
              </button>
            </div>
          )}
          {note && (
            <div role="status">
              {note}{" "}
              <button className="quiet" onClick={() => setNote("")}>
                Dismiss
              </button>
            </div>
          )}
          {data && db ? (
            <Context.Provider
              value={{
                db,
                admin,
                data,
                edit: admin.role !== "BURSAR",
                busy,
                date,
                setDate,
                run,
              }}
            >
              {pages[section]}
            </Context.Provider>
          ) : (
            !error && <p>Loading school records…</p>
          )}
        </article>
      </main>
    </div>
  );
}
