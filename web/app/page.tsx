import { FLAG_MEANINGS } from "@/lib/rules";

const PAGES = [
  "Today",
  "Review queue",
  "Staff",
  "Phones",
  "Reports",
  "Settings",
  "Gate QR poster",
  "Phone enrolment",
  "Releases",
  "Audit log",
];

export default function Home() {
  return (
    <main className="mx-auto flex min-h-screen max-w-4xl flex-col gap-8 px-6 py-12">
      <header className="flex items-center gap-4">
        <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-emerald-700 text-2xl font-bold text-white">O</div>
        <div>
          <h1 className="text-2xl font-semibold">Oakdale Staff Clock-In</h1>
          <p className="text-slate-600">Office dashboard · Oakdale Nursery &amp; Primary School</p>
        </div>
      </header>

      <section className="rounded-2xl border border-amber-300 bg-amber-50 p-5">
        <h2 className="font-semibold text-amber-900">Being built</h2>
        <p className="mt-1 text-amber-900">
          The database is ready and the phone rules are in place. Sign-in and the office pages arrive in the next phases.
        </p>
      </section>

      <section className="grid gap-6 md:grid-cols-2">
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <h2 className="mb-3 font-semibold">Office pages</h2>
          <ul className="grid grid-cols-2 gap-2 text-sm">
            {PAGES.map((p) => (
              <li key={p} className="rounded-lg bg-slate-100 px-3 py-2 text-slate-700">
                {p}
              </li>
            ))}
          </ul>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <h2 className="mb-3 font-semibold">What a flag means</h2>
          <dl className="space-y-1.5 text-sm">
            {Object.entries(FLAG_MEANINGS).map(([code, meaning]) => (
              <div key={code} className="flex justify-between gap-3">
                <dt className="font-mono text-xs text-slate-500">{code}</dt>
                <dd className="text-right text-slate-700">{meaning}</dd>
              </div>
            ))}
          </dl>
        </div>
      </section>

      <footer className="text-sm text-slate-500">Flags never block saving. People decide in the review queue.</footer>
    </main>
  );
}
