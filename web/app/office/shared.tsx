"use client";
import {
  createContext,
  useContext,
  type FormEvent,
  type ReactNode,
} from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Admin, Office } from "@/lib/office-data";
export const Context = createContext<{
  db: SupabaseClient;
  admin: Admin;
  data: Office;
  edit: boolean;
  busy: boolean;
  date: string;
  setDate: (s: string) => void;
  run: (fn: () => Promise<string | void>) => Promise<void>;
} | null>(null);
export function useOffice() {
  const ctx = useContext(Context);
  if (!ctx) throw Error("Missing office context");
  return ctx;
}
export function Form({
  submit,
  children,
}: {
  submit: (f: FormData) => Promise<string | void>;
  children: ReactNode;
}) {
  const { run, busy } = useOffice();
  function send(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    void run(() => submit(f));
  }
  return (
    <form onSubmit={send}>
      <fieldset disabled={busy}>{children}</fieldset>
    </form>
  );
}
export const val = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
export function Field({
  name,
  label,
  defaultValue = "",
  type = "text",
  required = true,
  min,
  max,
  step,
}: {
  name: string;
  label: string;
  defaultValue?: string | number;
  type?: string;
  required?: boolean;
  min?: number;
  max?: number;
  step?: string;
}) {
  return (
    <label>
      {label}
      <input {...{ name, defaultValue, type, required, min, max, step }} />
    </label>
  );
}
export function Table({
  headers,
  rows,
  empty = "No entries to show.",
}: {
  headers: string[];
  rows: ReactNode[][];
  empty?: string;
}) {
  return (
    <div className="tablewrap">
      <table>
        <thead>
          <tr>
            {headers.map((h) => (
              <th key={h}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {r.map((c, j) => (
                <td key={j}>{c}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {!rows.length && <p className="empty">{empty}</p>}
    </div>
  );
}
export function Card({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <section className="card">
      <h2>{title}</h2>
      {children}
    </section>
  );
}
export async function officeAction(
  db: SupabaseClient,
  body: Record<string, unknown>,
) {
  const { data } = await db.auth.getSession();
  const r = await fetch("/api/office", {
    method: "POST",
    headers: {
      authorization: "Bearer " + data.session?.access_token,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const result = await r.json();
  if (!r.ok) throw Error(result.error);
  return result;
}
