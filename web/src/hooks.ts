import { useCallback, useEffect, useRef, useState } from "react";
import { AuthError, Session, call } from "./api";

/** Fetch `path`, optionally re-fetching every `everyMs`. A rejected key logs out.
 * `stale` is true while the data shown still belongs to a previous `path`. */
export function usePoll<T>(session: Session, path: string | null, everyMs: number, onAuthError: () => void) {
  const [state, setState] = useState<{ data: T | null; path: string | null }>({ data: null, path: null });
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const authRef = useRef(onAuthError);
  authRef.current = onAuthError;
  const latest = useRef(0);

  const load = useCallback(async () => {
    if (!path) return;
    const id = ++latest.current;
    setLoading(true);
    try {
      const data = await call<T>(session, path);
      if (id !== latest.current) return; // a newer request (another path) is on its way
      setState({ data, path });
      setError(null);
    } catch (e) {
      if (id !== latest.current) return;
      if (e instanceof AuthError) authRef.current();
      else setError((e as Error).message);
    } finally {
      if (id === latest.current) setLoading(false);
    }
  }, [session, path]);

  useEffect(() => {
    load();
    if (!everyMs) return;
    const id = setInterval(load, everyMs);
    return () => clearInterval(id);
  }, [load, everyMs]);

  const { data } = state;
  return { data, error, loading, stale: data !== null && state.path !== path, reload: load };
}
export type Poll<T> = ReturnType<typeof usePoll<T>>;

export function ago(iso: string): string {
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(iso).toLocaleString();
}

/** "5 min ago" today, the date and time for anything older. */
export function when(ts: number): string {
  const s = Math.max(0, Date.now() / 1000 - ts);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(ts * 1000).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

export function compact(n: number): string {
  return new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 }).format(n);
}

/** With a real minus sign, and zero without one. */
export function fixed(n: number, digits: number): string {
  return (Number(n.toFixed(digits)) || 0).toFixed(digits).replace("-", "−");
}

export function seconds(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${ms} ms`;
}

export function duration(minutes: number): string {
  if (minutes < 60) return `${Math.round(minutes)} min`;
  const h = Math.floor(minutes / 60), m = Math.round(minutes % 60);
  if (h < 48) return m ? `${h} h ${m} min` : `${h} h`;
  return `${Math.round(h / 24)} days`;
}
