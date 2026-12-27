// Whether the devices of a page answer: asked by a button, and again and again while the page is open.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Access } from "./App";
import { AuthError, Device, call } from "./api";
import { ago } from "./hooks";

const STORE = "voicebot.check-seconds";
const PERIODS = [{ value: 15, label: "15 seconds" }, { value: 30, label: "30 seconds" }, { value: 60, label: "minute" }, { value: 300, label: "5 minutes" }];
const USUAL = 30;
const TRIES = 6, PAUSE_MS = 2500; // a sentinel looks for requests every 5 seconds

let chosen = stored();
const followers = new Set<() => void>();

function stored(): number {
  try {
    const value = Number(localStorage.getItem(STORE));
    return PERIODS.some((p) => p.value === value) ? value : USUAL;
  } catch { return USUAL; }
}
function choose(seconds: number) {
  chosen = seconds;
  try { localStorage.setItem(STORE, String(seconds)); } catch { /* then only until the page is closed */ }
  followers.forEach((f) => f());
}
/** How often the connection is checked, in seconds: one setting for all pages, kept in this browser. */
export function useCheckSeconds(): number {
  return useSyncExternalStore((f) => { followers.add(f); return () => followers.delete(f); }, () => chosen);
}

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

export default function Connection({ devices, reload, session, onAuthError }: Access & { devices: Device[]; reload: () => Promise<void> }) {
  const every = useCheckSeconds();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [silent, setSilent] = useState<string[]>([]); // those that did not answer the last check
  const now = useRef({ devices, reload, session, onAuthError });
  now.current = { devices, reload, session, onAuthError };
  const running = useRef(false), here = useRef(true);
  useEffect(() => { here.current = true; return () => { here.current = false; }; }, []);

  const check = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      const before = new Map(now.current.devices.filter((d) => d.ts).map((d) => [d.name, d.reported ?? 0]));
      const asked = await Promise.all([...before.keys()].map(async (name) =>
        (await call<{ asked: boolean }>(now.current.session, `/v1/admin/devices/${encodeURIComponent(name)}/check`, { method: "POST" })).asked ? [name] : []));
      let waiting = asked.flat();
      await now.current.reload();
      for (let i = 0; i < TRIES && waiting.length && here.current; i++) {
        await pause(PAUSE_MS);
        await now.current.reload();
        await pause(50); // until the new list is here
        waiting = waiting.filter((name) => (now.current.devices.find((d) => d.name === name)?.reported ?? 0) <= before.get(name)!);
      }
      if (here.current) { setSilent(waiting); setError(null); }
    } catch (e) {
      if (e instanceof AuthError) now.current.onAuthError();
      else if (here.current) setError((e as Error).message);
    } finally {
      running.current = false;
      if (here.current) setBusy(false);
    }
  }, []);

  useEffect(() => {
    const id = setInterval(() => { if (document.visibilityState === "visible") void check(); }, every * 1000);
    return () => clearInterval(id);
  }, [check, every]);

  const [only] = devices.length === 1 ? devices : [];
  const last = only?.reported ? `Last report ${ago(new Date(only.reported * 1000).toISOString())}.` : "";
  const unanswered = silent.filter((name) => devices.some((d) => d.name === name));
  return (
    <div className="connection">
      <button type="button" className="ghost" onClick={check} disabled={busy}>{busy ? "Checking…" : "Refresh"}</button>
      <label>Check the connection every{" "}
        <select value={every} onChange={(e) => choose(Number(e.target.value))}>
          {PERIODS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
        </select>
      </label>
      <span className={error ? "error small" : "muted small"} role="status">
        {error ?? [last, !busy && unanswered.length > 0 && `${only ? "It" : unanswered.join(", ")} did not answer the last check.`].filter(Boolean).join(" ")}
      </span>
    </div>
  );
}
