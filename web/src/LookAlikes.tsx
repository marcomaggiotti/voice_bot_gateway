// Things that look alike in many photos, to name them all at once (alike.ts). The detection program has to have found them before.
import { useState } from "react";
import { Access, href } from "./App";
import { AllTags, AuthError, FoundPhoto, FoundThings, MoreTags, Session, call, callRaw } from "./api";
import { Item, groupsOf, lookOf, pictureOf, upright } from "./alike";
import { Choice, Dates, Days, NO_DATES, PERIODS, Period, duringText, periodText, spanOf, wrongDates } from "./controls";
import { useKept, useWork } from "./kept";
import NameForm, { knownNames } from "./Naming";
import { usePeople } from "./people";
import { shortStamp } from "./pictures";
import { Named, nameOfThing, tagMany } from "./tagging";

const AT_ONCE = 6; // photos that are loaded at the same time
const GROUPS = 8, SHOWN = 14; // groups at first, and pictures of each
const NORMAL = 0.78; // how much alike
const LEASTS = [{ value: 0.68, label: "Few large groups" }, { value: NORMAL, label: "Normal" }, { value: 0.87, label: "Many small ones" }];
type Found = Omit<FoundThings, "photos"> & { failed: number; groups: Item[][] };
type Work = { done: number; total: number; stop: () => void };
type Props = Access & { all: AllTags; onTagged: (alertIds: string[]) => void };

/** What is in one photo. Null: it could not be loaded. */
async function itemsIn(session: Session, photo: FoundPhoto): Promise<Item[] | null> {
  try {
    const res = await callRaw(session, `/v1/admin/sentinel/alerts/${encodeURIComponent(photo.alert_id)}/image?variant=thumb`);
    if (!res.ok) return null;
    const image = await createImageBitmap(await res.blob()), turned = upright(image, photo.rotate);
    image.close();
    return photo.things.map((thing, i) => ({ id: `${photo.alert_id} ${i}`, photo, thing, look: lookOf(turned, thing.box), picture: pictureOf(turned, thing.box) }));
  } catch (e) {
    if (e instanceof AuthError) throw e;
    return null;
  }
}

export default function LookAlikes({ session, onAuthError, all, onTagged }: Props) {
  const mine = (what: string) => `look-alikes of ${session.device}: ${what}`;
  const [hours, setHours] = useKept(mine("hours"), 168), [dates, setDates] = useKept<Days>(mine("dates"), NO_DATES);
  const [least, setLeast] = useKept(mine("least"), NORMAL);
  const [found, setFound] = useWork<Found | null>(mine("found"), null); // it goes on when the user looks at another page
  const [work, setWork] = useWork<Work | null>(mine("work"), null);
  const [error, setError] = useWork<string | null>(mine("error"), null);
  const { typing, wrong } = wrongDates(dates);

  async function look() {
    const stopped = new AbortController(), stop = () => stopped.abort();
    setError(null);
    setWork({ done: 0, total: 0, stop });
    try {
      const { photos, ...numbers } = await call<FoundThings>(session, `/v1/admin/tagging/found?${dates.from ? spanOf(dates) : `hours=${hours}`}`, { signal: stopped.signal });
      const items: Item[] = [];
      let next = 0, done = 0, failed = 0;
      await Promise.all(Array.from({ length: AT_ONCE }, async () => {
        while (next < photos.length && !stopped.signal.aborted) {
          const some = await itemsIn(session, photos[next++]);
          if (some) items.push(...some); else failed++;
          setWork({ done: ++done, total: photos.length, stop });
        }
      }));
      stopped.signal.throwIfAborted();
      setFound({ ...numbers, failed, groups: groupsOf(items, least) });
    } catch (e) {
      if (e instanceof AuthError) onAuthError();
      else if (!stopped.signal.aborted) setError((e as Error).message);
    } finally {
      setWork(null);
    }
  }
  function regroup(next: number) {
    setLeast(next);
    setFound((old) => old && { ...old, groups: groupsOf(old.groups.flat(), next) });
  }

  return (
    <>
      <section className="card panel">
        <h2>Name what looks alike, all at once</h2>
        <p className="muted small">
          It puts together what your detection program outlined in these photos, by colours, shape and place. It knows nobody: look through a group
          before you name it, and click what does not belong there. By day and at night the same cat is in two groups.
        </p>
        <div className="row tag-search">
          <Period hours={dates.from ? 0 : hours} onChange={(h) => { setHours(h); setDates(NO_DATES); }} />
          <Dates days={dates} onChange={setDates} />
          {work ? <button className="ghost" onClick={work.stop}>Stop</button>
            : <button disabled={typing || wrong} onClick={look}>{found ? "Look again" : "Find what looks alike"}</button>}
        </div>
        {wrong && !typing && <p className="error">"To" is before "From".</p>}
        {work && (
          <div className="row tag-search" role="status">
            {work.total ? <>Comparing {work.done} of {work.total} photos <progress max={work.total} value={work.done} /></> : "Reading what was found in the photos…"}
          </div>
        )}
        {error && <p className="error" role="alert">{error}</p>}
      </section>
      {found && <Groups key={found.groups.length ? "some" : "none"} {...{ session, onAuthError, all, onTagged, found, least }} onFound={setFound} onLeast={regroup}
                        during={dates.from ? duringText(dates) : `in the last ${periodText(hours)}`} />}
    </>
  );
}

const isOpen = (i: Item) => !i.thing.name;

function Groups({ session, onAuthError, all, onTagged, found, least, onFound, onLeast, during }: Props & {
  found: Found; least: number; during: string; onFound: (next: (old: Found | null) => Found | null) => void; onLeast: (least: number) => void;
}) {
  const [shown, setShown] = useState(GROUPS);
  const unnamed = found.groups.filter((g) => g.some(isOpen)), many = unnamed.filter((g) => g.length > 1), alone = unnamed.filter((g) => g.length === 1).flat();
  const named = found.groups.flat().filter((i) => !isOpen(i)).length;

  /** These now have a name. What was left out is a group of its own. */
  function onNamed(group: Item[], some: Item[], as: Named) {
    onFound((old) => old && { ...old, groups: old.groups.flatMap((g) => {
      if (g !== group) return [g];
      const left = g.filter((i) => isOpen(i) && !some.includes(i));
      return [g.filter((i) => !left.includes(i)).map((i) => some.includes(i) ? { ...i, thing: { ...i.thing, ...as } } : i), ...(left.length ? [left] : [])];
    }) });
    onTagged([...new Set(some.map((i) => i.photo.alert_id))]);
  }
  if (!found.processed || !found.groups.length) {
    return (
      <section className="card">
        <p className="muted">
          {!found.pictures ? `The camera took no picture ${during}.`
            : !found.processed ? `Your detection program did not look at any of the ${found.pictures} photos ${during}, so nothing in them is outlined. Process them in its gallery (detect-local web), or draw boxes yourself in the photos.`
            : `Nothing was found in the ${found.processed} photos that your detection program looked at.`}
        </p>
      </section>
    );
  }
  return (
    <>
      <section className="card panel">
        <h2>{unnamed.length ? `${unnamed.flat().filter(isOpen).length} things without a name` : "Everything here has a name"}
          <span className="muted small"> in {found.processed} of {found.pictures} photos {during}{named > 0 && `, ${named} with a name`}</span></h2>
        <div role="group" aria-label="How to group them"><Choice options={LEASTS} value={least} onChange={onLeast} /></div>
        {found.processed < found.pictures && <p className="muted small">{found.pictures - found.processed} photos are not processed yet: what is in them is missing here.</p>}
        {(found.failed > 0 || found.unreadable > 0) && <p className="error small">{found.failed + found.unreadable} photos could not be read.</p>}
      </section>
      {many.slice(0, shown).map((g) => <Group key={g[0].id} {...{ session, onAuthError, all }} items={g} onNamed={(some, as) => onNamed(g, some, as)} />)}
      {many.length > shown && <button className="ghost" onClick={() => setShown(shown + GROUPS)}>Show more of the {many.length} groups</button>}
      {alone.length > 0 && (
        <section className="card">
          <h2>Like nothing else here <span className="muted small">{alone.length}, to name in the photo</span></h2>
          <div className="crops">
            {alone.slice(0, SHOWN * 2).map((i) => (
              <a key={i.id} className="crop" href={href("Tagging", session.device, i.photo.alert_id)}>
                <img src={i.picture} alt={i.thing.label} /><span className="muted">{i.thing.label}, {shortStamp(i.photo.ts)}</span>
              </a>
            ))}
          </div>
        </section>
      )}
    </>
  );
}

/** What most of them are called. */
function most(names: string[]): [string, number] | null {
  const counts = new Map<string, number>();
  for (const n of names) counts.set(n, (counts.get(n) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0] ?? null;
}

function Group({ session, onAuthError, all, items, onNamed }: Access & { all: AllTags; items: Item[]; onNamed: (some: Item[], as: Named) => void }) {
  const people = usePeople();
  const [out, setOut] = useState<ReadonlySet<string>>(new Set()), [whole, setWhole] = useState(false), [progress, setProgress] = useState("");
  const chosen = items.filter((i) => isOpen(i) && !out.has(i.id)), already = items.filter((i) => !isOpen(i));
  const called = (i: Item) => nameOfThing(people, { kind: i.thing.kind!, name: i.thing.name! });
  const known = most(already.map(called)), like = known && already.find((i) => called(i) === known[0]);
  const labels = [...new Set(items.map((i) => i.thing.label))].map((l) => `${l} ${items.filter((i) => i.thing.label === l).length}`).join(", ");
  const toggle = (id: string) => setOut((old) => { const next = new Set(old); if (!next.delete(id)) next.add(id); return next; });

  async function name(as: Named) {
    const photos = new Map<string, MoreTags & { things: NonNullable<MoreTags["things"]> }>();
    for (const { photo, thing } of chosen) {
      const more = photos.get(photo.alert_id) ?? { things: [], rotate: photo.rotate };
      more.things.push({ ...as, box: thing.box });
      photos.set(photo.alert_id, more);
    }
    await tagMany(session, [...photos], (done) => setProgress(photos.size > 50 ? `${done} of ${photos.size} photos` : ""));
    setProgress("");
    setOut(new Set());
    onNamed(chosen, as);
  }
  return (
    <section className="card look-alikes">
      <div>
        <h2>{items.length} alike <span className="muted small">{labels}{known && `, ${known[1]} of them already named ${known[0]}`}</span></h2>
        <div className="crops">
          {(whole ? items : items.slice(0, SHOWN)).map((i) => {
            const left = out.has(i.id), when = shortStamp(i.photo.ts);
            return (
              <div key={i.id} className={left ? "crop left-out" : "crop"}>
                <button type="button" aria-pressed={!left} disabled={!isOpen(i)} onClick={() => toggle(i.id)} aria-label={`${i.thing.label}, ${when}${isOpen(i) ? "" : `, ${called(i)}`}`}
                        title={isOpen(i) ? left ? "Left out. Click to put it back" : "Click to leave it out" : called(i)}><img src={i.picture} alt="" /></button>
                <a href={href("Tagging", session.device, i.photo.alert_id)}>{isOpen(i) ? when : called(i)}</a>
              </div>
            );
          })}
        </div>
        {items.length > SHOWN && <button className="link small" onClick={() => setWhole(!whole)}>{whole ? "Show fewer" : `Show all ${items.length}: they all get the name`}</button>}
      </div>
      <NameForm session={session} onAuthError={onAuthError} names={knownNames(all.names)} disabled={!chosen.length} onName={name}
                kind={like?.thing.kind ?? items[0].thing.category} guess={known?.[0] ?? most(items.map((i) => i.thing.label))![0]}
                label={items[0].thing.category === "person" ? "Who is it?" : "What is it called?"} button={chosen.length === 1 ? "Name this one" : `Name all ${chosen.length}`}>
        {out.size > 0 && <span className="muted small">{out.size} left out</span>}
        {progress && <span className="muted small" role="status">{progress}</span>}
      </NameForm>
    </section>
  );
}
