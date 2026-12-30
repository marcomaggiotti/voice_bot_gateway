// What a page keeps while the user looks at another one, such as a photo in the gallery: going back finds it as it was.
// Only in memory, until the user locks the dashboard.
import { Dispatch, SetStateAction, useEffect, useState } from "react";

const HOUR = 3_600_000;
const kept = new Map<string, { value: unknown; at: number }>();
export const forgetAll = () => kept.clear();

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
