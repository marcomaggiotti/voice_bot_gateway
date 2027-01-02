// Who person-1 is. The names of people stay in this browser, and in the file that the user saves (TagOverview.tsx): the gateway
// and the storages in the cloud only know the number, which also refuse a name (app/tools/photo_tags.py).
import { useSyncExternalStore } from "react";
import { Session, call } from "./api";

const STORE = "voicebot.people";
export type People = Readonly<Record<string, string>>;

function read(): People {
  try {
    const old: unknown = JSON.parse(localStorage.getItem(STORE) ?? "{}");
    return Object.fromEntries(Object.entries(old ?? {}).filter(([id, name]) => /^person-\d+$/.test(id) && typeof name === "string" && name));
  } catch { return {}; }
}
let people = read();
const listeners = new Set<() => void>();
const listen = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
window.addEventListener("storage", (e) => { if (e.key === STORE) { people = read(); listeners.forEach((l) => l()); } }); // another tab

const tidy = (name: string) => name.trim().replace(/\s+/g, " ");

/** An empty name: forget it. */
export function callPerson(id: string, name: string) {
  const { [id]: _, ...others } = people;
  people = tidy(name) ? { ...others, [id]: tidy(name) } : others;
  try { localStorage.setItem(STORE, JSON.stringify(people)); } catch { /* then only until the page is closed */ }
  listeners.forEach((l) => l());
}
export const usePeople = () => useSyncExternalStore(listen, () => people);

/** "person" is somebody. */
export const nameOfPerson = (people: People, id: string) => people[id] ?? id.replace(/^person/, "Person").replace("-", " ");

/** What is stored for a name that the user typed. Somebody new gets the next number, and this browser remembers who that is. */
export async function idOfPerson(session: Session, typed: string): Promise<string> {
  const name = tidy(typed), number = /^person(?:[ -]?([1-9]\d{0,2}))?$/i.exec(name);
  if (!name || number) return number?.[1] ? `person-${number[1]}` : "person";
  const known = Object.keys(people).find((id) => people[id].toLowerCase() === name.toLowerCase());
  if (known) return known;
  const { person } = await call<{ person: string }>(session, "/v1/admin/tagging/people", { method: "POST" });
  callPerson(person, name);
  return person;
}
