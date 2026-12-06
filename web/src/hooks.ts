import { useCallback, useEffect, useRef, useState } from "react";
import { AuthError, Session, call } from "./api";

/** Fetch `path`, optionally re-fetching every `everyMs`. A rejected key logs out. */
export function usePoll<T>(session: Session, path: string | null, everyMs: number, onAuthError: () => void) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const authRef = useRef(onAuthError);
  authRef.current = onAuthError;

  const load = useCallback(async () => {
    if (!path) return;
    setLoading(true);
    try {
      setData(await call<T>(session, path));
      setError(null);
    } catch (e) {
      if (e instanceof AuthError) authRef.current();
      else setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [session, path]);

  useEffect(() => {
    load();
    if (!everyMs) return;
    const id = setInterval(load, everyMs);
    return () => clearInterval(id);
  }, [load, everyMs]);

  return { data, error, loading, reload: load };
}

export function ago(iso: string): string {
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(iso).toLocaleString();
}

export function compact(n: number): string {
  return new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 }).format(n);
}

export function seconds(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${ms} ms`;
}
