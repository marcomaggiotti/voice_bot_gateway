// What the Tagging page works with: places in a photo, names, and what is on its way to the gateway (app/tools/photo_tags.py).
import type { Access } from "./App";
import { AllTags, AuthError, Behaviour, Box, Detection, MoreTags, NamedKind, Point, Session, Tags, TagsShown, Thing, ThingKind, call } from "./api";
import { useWork } from "./kept";
import { People, nameOfPerson } from "./people";

export const KINDS: Record<ThingKind, string> = { person: "Person", pet: "Pet", other: "Thing" };
export const MOST_BEHAVIOURS = 40, LONGEST_NAME = 60;

// ------------------------------------------------------------------------- places in a photo

const SAME = 0.8; // so much of two boxes in common: they are around the same thing
const rounded = (n: number) => Math.round(n * 1e4) / 1e4;
const quarters = (degrees: number) => (((degrees % 360) + 360) % 360) / 90;

/** Where it is after the photo was turned further, clockwise. */
export function turned<T extends { box: Box; outline: Point[] }>(thing: T, degrees: number): T {
  let [l, t, r, b] = thing.box, outline = thing.outline;
  for (let n = quarters(degrees); n > 0; n--) {
    [l, t, r, b] = [1 - b, l, 1 - t, r];
    outline = outline.map(([x, y]) => [rounded(1 - y), x]);
  }
  return { ...thing, box: [l, t, r, b].map(rounded) as Box, outline };
}

const size = ([l, t, r, b]: Box) => (r - l) * (b - t);
/** What two boxes have in common, as a part of both together. */
export function overlap(a: Box, b: Box): number {
  const common = Math.max(Math.min(a[2], b[2]) - Math.max(a[0], b[0]), 0) * Math.max(Math.min(a[3], b[3]) - Math.max(a[1], b[1]), 0);
  return common && common / (size(a) + size(b) - common);
}

/** Something in the photo: what the user named (`thing`, with its place in the list), or what the program found and is not named yet. */
export type Shape = { key: string; box: Box; outline: Point[]; kind: ThingKind; thing: Thing | null; at: number; found: Detection | null };

/** `found`: turned as the tags are. Large ones first, so that what is in front of them is on top. */
export function shapesOf(things: Thing[], found: Detection[]): Shape[] {
  const open = found.filter((d) => size(d.box) > 0 && !things.some((t) => overlap(t.box, d.box) >= SAME));
  return [
    ...things.map((t, i): Shape => ({ key: `thing ${i}`, box: t.box, outline: t.outline, kind: t.kind, thing: t, at: i, found: null })),
    ...open.map((d): Shape => ({ key: `found ${d.box.join()}`, box: d.box, outline: d.outline, kind: d.category, thing: null, at: -1, found: d })),
  ].sort((a, b) => size(b.box) - size(a.box));
}

// ------------------------------------------------------------------------- names and behaviours

export type Named = { name: string; kind: ThingKind };
export const nameOfThing = (people: People, { kind, name }: { kind: NamedKind; name: string }) => kind === "person" ? nameOfPerson(people, name) : name;
/** What is tagged in a photo, each name once. */
export const namesIn = (people: People, tags: TagsShown) => [...new Set(tags.things.map((t) => nameOfThing(people, t)))];

/** What behaviours say about a photo, as long as the user says nothing else. Null: nothing. */
export function secureBy(names: string[], behaviours: Behaviour[]): boolean | null {
  const known = behaviours.filter((b) => names.includes(b.name));
  return known.length ? known.every((b) => b.secure) : null;
}

/** With or without this behaviour. What the user said about the photo themselves stays. */
export function withBehaviour(tags: Tags, { name }: Behaviour, behaviours: Behaviour[]): Tags {
  const next = tags.behaviours.includes(name) ? tags.behaviours.filter((b) => b !== name) : [...tags.behaviours, name];
  const unsaid = tags.secure === secureBy(tags.behaviours, behaviours);
  return { ...tags, behaviours: next, secure: unsaid ? secureBy(next, behaviours) : tags.secure };
}

export const saysAnything = (t: TagsShown) => t.things.length > 0 || t.behaviours.length > 0 || t.secure !== null || t.note.trim() !== "";

// ------------------------------------------------------------------------- on the way to the gateway

const AT_ONCE = 50; // photos in one request
const TYPING = 800; // ms without a key

/** The tags of a photo that were changed here. They count before those that the gateway sent, which can be older. */
export type Draft = { tags: Tags; state: "saving" | "saved" | "failed"; error?: string };
type Way = { timer?: number; busy: boolean; next: Tags | null };
const ways = new Map<string, Way>(); // by camera and photo: a change goes on its way also when the user leaves the page

export type Desk = {
  drafts: Record<string, Draft>;
  /** `typing`: more will follow in a moment. */
  store: (alertId: string, tags: Tags, typing?: boolean) => void;
  /** They were changed in another way: what the gateway says counts again. */
  forget: (alertIds: string[]) => void;
};

/** Stores each change by itself, those of one photo one after the other. `stored`: the gateway has it. */
export function useDesk({ session, onAuthError }: Access, stored: (tags: Tags) => void): Desk {
  const [drafts, setDrafts] = useWork<Record<string, Draft>>(`tags of ${session.device}`, {});
  const say = (id: string, draft: Draft) => setDrafts((old) => ({ ...old, [id]: draft }));

  async function send(id: string, way: Way) {
    way.busy = true;
    let tags: Tags | null, last: Draft | null = null;
    while ((tags = way.next)) {
      way.next = null;
      try {
        await call(session, `/v1/admin/tagging/photos/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify(tags) });
        last = { tags, state: "saved" };
        stored(tags);
      } catch (e) {
        if (e instanceof AuthError) onAuthError();
        last = { tags, state: "failed", error: (e as Error).message };
      }
    }
    way.busy = false;
    if (last && way.timer === undefined) say(id, last);
  }

  function store(id: string, tags: Tags, typing = false) {
    const key = `${session.device}/${id}`, way = ways.get(key) ?? { busy: false, next: null };
    ways.set(key, way);
    clearTimeout(way.timer);
    say(id, { tags, state: "saving" });
    const go = () => { way.timer = undefined; way.next = tags; if (!way.busy) send(id, way); };
    if (typing) way.timer = window.setTimeout(go, TYPING); else go();
  }
  const forget = (ids: string[]) => setDrafts((old) => Object.fromEntries(Object.entries(old).filter(([id]) => !ids.includes(id))));
  return { drafts, store, forget };
}

/** Adds to the tags of many photos, some at a time. `kept`: marked the other way, and left so because of `only_unsaid`. */
export async function tagMany(session: Session, photos: [string, MoreTags][], progress: (done: number) => void): Promise<{ stored: number; missing: number; kept: number }> {
  const sum = { stored: 0, missing: 0, kept: 0 };
  for (let i = 0; i < photos.length; i += AT_ONCE) {
    progress(i);
    const part = photos.slice(i, i + AT_ONCE);
    const { stored, missing, kept } = await call<typeof sum>(session, "/v1/admin/tagging/photos", { method: "POST", body: JSON.stringify({ photos: Object.fromEntries(part) }) });
    sum.stored += stored;
    sum.missing += missing;
    sum.kept += kept;
  }
  return sum;
}

/** Another list of what can happen. It fails when somebody changed it in another window. */
export const storeBehaviours = (session: Session, all: AllTags, behaviours: Behaviour[]) =>
  call<Pick<AllTags, "behaviours" | "version">>(session, "/v1/admin/tagging/behaviours", { method: "PUT", body: JSON.stringify({ behaviours, version: all.version }) });
