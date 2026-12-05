/**
 * "Update" in the title bar when GitHub has a newer release (src-tauri/src/update.rs).
 * Clicking it shows the release notes; "Install" downloads the matching
 * installer, starts it and closes Focus. Checked at start and every 6 hours.
 */
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ArrowDownToLine } from "lucide-react";
import { Button, Kbd, Panel } from "./ui";

type Release = { version: string; name: string; notes: string; url: string };

const CHECK_EVERY_MS = 6 * 3_600_000;

export default function UpdateNotice() {
  const [release, setRelease] = useState<Release | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    // Offline or GitHub down: just no notice.
    const check = () => invoke<Release | null>("check_update").then(setRelease, () => {});
    check();
    const timer = setInterval(check, CHECK_EVERY_MS);
    return () => clearInterval(timer);
  }, []);

  if (!release) return null;
  return (
    <>
      <button
        onClick={() => setOpen(true)}
        className="my-2 mr-2 flex items-center gap-1.5 rounded-md bg-accent px-2.5 text-[12px] font-medium text-accent-ink transition hover:brightness-110"
      >
        <ArrowDownToLine size={13} strokeWidth={2} />
        Update {release.version}
      </button>
      {open && <UpdateDialog release={release} onClose={() => setOpen(false)} />}
    </>
  );
}

function UpdateDialog({ release, onClose }: { release: Release; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !busy && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const install = async () => {
    setBusy(true);
    setError(null);
    try {
      await invoke("install_update", { version: release.version }); // Focus closes on success
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--overlay)] backdrop-blur-[2px]" onClick={() => !busy && onClose()}>
      <div onClick={(e) => e.stopPropagation()} className="w-[520px]">
        <Panel className="p-5 shadow-2xl">
          <div className="label">Update · {release.version}</div>
          <h3 className="mt-2 text-[16px] font-semibold">{release.name || `Focus ${release.version}`}</h3>
          {release.notes && (
            <div className="mt-3 max-h-[45vh] overflow-auto whitespace-pre-wrap border-y border-line py-3 text-[13px] text-muted">{release.notes}</div>
          )}
          <p className="mt-3 text-[12.5px] text-muted">Installing downloads the installer from GitHub, opens it and closes Focus. Your sessions, rules and settings stay.</p>
          {error && <p className="mt-2 text-[12.5px] text-danger">{error}</p>}
          <div className="mt-6 flex justify-end gap-2">
            <Button variant="ghost" onClick={onClose} disabled={busy}>
              Later <Kbd>Esc</Kbd>
            </Button>
            <Button variant="primary" icon={ArrowDownToLine} onClick={install} disabled={busy} autoFocus>
              {busy ? "Downloading…" : "Install"}
            </Button>
          </div>
        </Panel>
      </div>
    </div>
  );
}
