// What a page keeps while the user looks at another one, such as a photo in the gallery: going back finds it as it was.
// Only in memory, until the user locks the dashboard.
import { Dispatch, SetStateAction, useCallback, useEffect, useState, useSyncExternalStore } from "react";

const HOUR = 3_600_000;
const kept = new Map<string, { value: unknown; at: number }>();
const running = new Map<string, { value: unknown; at: number }>(), listeners = new Set<() => void>();
let unlocked = 0; // counts the times that the dashboard was locked
export const forgetAll = () => { kept.clear(); running.clear(); unlocked += 1; listeners.forEach((l) => l()); };

/** Before going to a page, how it shall open. */
export const keep = (name: string, value: unknown) => { kept.set(name, { value, at: Date.now() }); };

/** Like useState, under a name that is used only once in the dashboard. For an hour: links to photos do not work much longer. */
export function useKept<T>(name: string, initial: T): [T, Dispatch<SetStateAction<T>>] {
  const [value, setValue] = useState<T>(() => {
    const old = kept.get(name);
    return old && Date.now() - old.at < HOUR ? old.value as T : initial;
  });
  useEffect(() => {
    const old = kept.get(name);
    if (!old || old.value !== value) kept.set(name, { value, at: Date.now() });
  }, [name, value]);
  return [value, setValue];
}

const listen = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

/** Like useKept, for work that takes a while, such as the answer of an agent: what is set after the user left the page is there
 *  when they come back. What comes after the dashboard was locked is dropped. */
export function useWork<T>(name: string, initial: T): [T, (value: T | ((old: T) => T)) => void] {
  const [first] = useState(initial); // the same object each time
  useState(() => { const old = running.get(name); if (old && Date.now() - old.at >= HOUR) running.delete(name); });
  const read = () => { const now = running.get(name); return now ? now.value as T : first; };
  const value = useSyncExternalStore(listen, read);
  const since = unlocked;
  const set = useCallback((next: T | ((old: T) => T)) => {
    if (since !== unlocked) return;
    const old = running.get(name);
    running.set(name, { value: typeof next === "function" ? (next as (old: T) => T)(old ? old.value as T : first) : next, at: Date.now() });
    listeners.forEach((l) => l());
  }, [name, first, since]);
  return [value, set];
}
