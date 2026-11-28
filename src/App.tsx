import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

// Shape returned by the Rust `db_status` command (see src-tauri/src/lib.rs).
type DbStatus = { path: string; schema_version: number; tables: string[] };

export default function App() {
  const [status, setStatus] = useState<DbStatus | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    invoke<DbStatus>("db_status").then(setStatus).catch((e) => setError(String(e)));
  }, []);

  return (
    <main className="min-h-screen bg-slate-950 p-8 text-slate-100">
      <h1 className="text-3xl font-semibold">Focus</h1>
      <p className="mt-1 text-slate-400">Milestone 1: scaffold</p>

      <section className="mt-8 rounded-lg border border-slate-800 bg-slate-900 p-4">
        <h2 className="font-medium">Database</h2>
        {error && <p className="mt-2 text-red-400">{error}</p>}
        {status && (
          <dl className="mt-2 space-y-1 text-sm">
            <div>
              <dt className="inline text-slate-400">File: </dt>
              <dd className="inline font-mono">{status.path}</dd>
            </div>
            <div>
              <dt className="inline text-slate-400">Schema version: </dt>
              <dd className="inline">{status.schema_version}</dd>
            </div>
            <div>
              <dt className="inline text-slate-400">Tables: </dt>
              <dd className="inline font-mono">{status.tables.join(", ")}</dd>
            </div>
          </dl>
        )}
      </section>
    </main>
  );
}
