// What is tagged in the photos of a camera: what there is most and at what time of day, what was unusual, the user's list of what can
// happen, and all tags as a file for the program that trains a model.
import { FormEvent, ReactNode, useState } from "react";
import { Access, href } from "./App";
import { AllTags, AuthError, Behaviour, NamedKind, TaggedName, call, gatewayUrl } from "./api";
import { BehaviourForm, useList } from "./Behaviours";
import { Switch, today } from "./controls";
import { Photo } from "./Gallery";
import { callPerson, usePeople } from "./people";
import { save, shortStamp } from "./pictures";
import { LONGEST_NAME, nameOfThing } from "./tagging";

const ENOUGH = 5, GOOD = 10; // examples of something, to recognise it by comparing
const TO_TRAIN = 300; // and of all things together, to train a detector with them
const SHOWN = 10, STEPS = 5;
const KINDS: [NamedKind, string][] = [["behaviour", "What happens"], ["person", "People"], ["pet", "Pets"], ["other", "Things"]];
const HOURS = Array.from({ length: 24 }, (_, h) => h);
type Props = Access & { all: AllTags; device: string | null; onList: (list: Pick<AllTags, "behaviours" | "version">) => void; onChanged: () => void };

export default function TagOverview({ session, onAuthError, all, device, onList, onChanged }: Props) {
  const access = { session, onAuthError };
  const things = all.names.reduce((sum, n) => sum + (n.what === "behaviour" ? 0 : n.examples), 0);
  return (
    <>
      <div className="tiles">
        <Tile name="Tagged photos" value={all.tagged} note={all.tagged ? `${all.tagged - all.secure - all.insecure} not judged yet` : "open one under Photos to begin"} />
        <Tile name="Secure" value={all.secure} note="normal in front of this camera" />
        <Tile name="Not secure" value={all.insecure} note="examples of what is not normal" />
        <Tile name="Named things" value={things} note={things < TO_TRAIN ? "a few hundred can train a detector" : "enough to train a detector"} />
      </div>
      {all.names.length > 0 && <When {...access} all={all} onChanged={onChanged} />}
      <Unusual session={session} all={all} device={device} />
      <WhatHappens {...access} all={all} onList={onList} onChanged={onChanged} />
      <ForTheProgram {...access} all={all} />
    </>
  );
}

const Tile = ({ name, value, note }: { name: string; value: number; note: string }) => (
  <div className="tile"><div className="tile-label">{name}</div><div className="tile-value">{value.toLocaleString()}</div><div className="muted small">{note}</div></div>
);

// ------------------------------------------------------------------- what there is, and when

const hourText = (h: number) => `${String(h).padStart(2, "0")}:00`;
const photosText = (n: number) => `${n} ${n === 1 ? "photo" : "photos"}`;

function When({ session, onAuthError, all, onChanged }: Access & { all: AllTags; onChanged: () => void }) {
  return (
    <section className="card">
      <h2>What is there, and at what time of day</h2>
      <div className="table-scroll whole">
        <table className="when">
          <thead>
            <tr><th>Name</th>{HOURS.map((h) => <th key={h} className="hour" aria-label={hourText(h)}>{h % 3 ? "" : h}</th>)}<th>Examples</th></tr>
          </thead>
          {KINDS.map(([kind, title]) => {
            const some = all.names.filter((n) => n.what === kind);
            return some.length > 0 && <Kind key={kind} title={title} names={some} all={all} session={session} onAuthError={onAuthError} onChanged={onChanged} />;
          })}
        </table>
      </div>
      <div className="legend when-legend"><span>few of its photos</span>{Array.from({ length: STEPS }, (_, k) => <span key={k} className="key square" style={{ background: shade(k + 1) }} />)}<span>many of them</span></div>
      <p className="muted small">
        Each row has its own scale. {ENOUGH} to {GOOD} examples are enough to begin with: then your program can compare new photos with them.
        An outlined hour is unusual: it is listed below.
      </p>
    </section>
  );
}

const shade = (step: number) => step ? `color-mix(in srgb, var(--c1) ${step * 11}%, var(--surface-1))` : "transparent"; // text is readable on all

function Kind({ title, names, all, onChanged, ...access }: Access & { title: string; names: TaggedName[]; all: AllTags; onChanged: () => void }) {
  const [whole, setWhole] = useState(false), people = usePeople();
  return (
    <tbody>
      <tr className="kind"><th colSpan={26} scope="rowgroup">{title}</th></tr>
      {(whole ? names : names.slice(0, SHOWN)).map((n) => {
        const most = Math.max(...n.hours), odd = new Set(n.rare.map((r) => r.hour)), name = nameOfThing(people, { kind: n.what, name: n.name });
        return (
          <tr key={n.key}>
            <th scope="row"><NameCell {...access} n={n} name={name} all={all} onChanged={onChanged} /></th>
            {n.hours.map((count, h) => (
              <td key={h} className={odd.has(h) ? "hour odd" : "hour"} style={{ background: shade(Math.ceil((count / most) * STEPS)) }}
                  title={`${name}, ${hourText(h)} to ${hourText((h + 1) % 24)}: ${photosText(count)}${odd.has(h) ? ", unusual" : ""}`}>{count || ""}</td>
            ))}
            <td className="examples">{n.examples < ENOUGH ? <>{n.examples} <span className="muted">{ENOUGH - n.examples} more to begin</span></> : n.examples}</td>
          </tr>
        );
      })}
      {names.length > SHOWN && <tr><td colSpan={26}><button className="link small" onClick={() => setWhole(!whole)}>{whole ? "Show fewer" : `Show all ${names.length}`}</button></td></tr>}
    </tbody>
  );
}

/** Another name for something, in all photos. Of a person only this browser knows it. */
function NameCell({ session, onAuthError, n, name, all, onChanged }: Access & { n: TaggedName; name: string; all: AllTags; onChanged: () => void }) {
  const people = usePeople();
  const [text, setText] = useState<string | null>(null), [busy, setBusy] = useState<string | null>(null), [error, setError] = useState<string | null>(null);
  const person = n.what === "person", tidy = (text ?? "").trim().replace(/\s+/g, " ");
  const same = tidy.toLowerCase() === name.toLowerCase() ? undefined : all.names.find((o) => o.what === n.what && o.key !== n.key && nameOfThing(people, { kind: o.what, name: o.name }).toLowerCase() === tidy.toLowerCase());

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (person && !same) { callPerson(n.name, tidy); setText(null); return; }
    setBusy("Saving…");
    setError(null);
    try {
      await rename(session, n.what, n.name, same?.name ?? tidy, (left) => setBusy(`${photosText(left)} left…`));
      setText(null);
    } catch (err) {
      if (err instanceof AuthError) onAuthError();
      else setError((err as Error).message);
    } finally {
      setBusy(null);
      onChanged();
    }
  }
  if (text === null) {
    return (
      <>
        <span className="when-name">{name}</span>{" "}
        {(n.what !== "behaviour" && n.name !== "person") && <button className="link small" onClick={() => setText(person && !people[n.name] ? "" : name)}>{person ? people[n.name] ? "Change" : "Who is it?" : "Rename"}</button>}
      </>
    );
  }
  return (
    <form className="rename" onSubmit={submit}>
      <input aria-label={`Another name for ${name}`} value={text} maxLength={LONGEST_NAME} autoFocus autoComplete="off" placeholder={person ? "Only in this browser" : undefined} onChange={(e) => setText(e.target.value)} />
      <button disabled={!!busy || (!tidy && !person) || tidy === name}>{busy ?? (same ? `Same as ${nameOfThing(people, { kind: same.what, name: same.name })}` : "Save")}</button>
      <button type="button" className="ghost" disabled={!!busy} onClick={() => setText(null)}>Cancel</button>
      {error && <span className="error small" role="alert">{error}</span>}
    </form>
  );
}

/** In the photos of all cameras, some at a time. */
async function rename(session: Access["session"], what: NamedKind, old: string, to: string, progress: (left: number) => void) {
  for (let left = 1; left > 0;) {
    ({ left } = await call<{ left: number }>(session, "/v1/admin/tagging/rename", { method: "POST", body: JSON.stringify({ what, old, new: to }) }));
    if (left) progress(left);
  }
}

// ------------------------------------------------------------------- what was unusual

function Unusual({ session, all, device }: { session: Access["session"]; all: AllTags; device: string | null }) {
  const people = usePeople();
  const odd = all.names.flatMap((n) => n.rare.map((r) => ({ ...r, n, newest: Math.max(...r.photos.map((p) => p.ts)) }))).sort((a, b) => b.newest - a.newest);
  const [whole, setWhole] = useState(false);
  return (
    <section className="card">
      <h2>Unusual for the time of day</h2>
      {!odd.length && <p className="muted">Nothing yet. Something is unusual when it was there at least 20 times, but hardly ever at that hour.</p>}
      <div className={all.rotate === 180 ? "odd-list upside-down" : "odd-list"}>
        {(whole ? odd : odd.slice(0, SHOWN)).map(({ n, hour, photos }) => (
          <div key={`${n.key} ${hour}`}>
            <p><strong>{nameOfThing(people, { kind: n.what, name: n.name })} at {hourText(hour)}</strong><br /><span className="muted small">{n.hours[hour]} of {photosText(n.photos)}</span></p>
            <div className="finding-photos">
              {photos.map((p) => (
                <a key={p.alert_id} href={href("Tagging", device, p.alert_id)}><Photo src={gatewayUrl(session, p.thumb_url)} /><span className="muted small">{shortStamp(p.ts)}</span></a>
              ))}
            </div>
          </div>
        ))}
      </div>
      {odd.length > SHOWN && <button className="ghost" onClick={() => setWhole(!whole)}>{whole ? "Show fewer" : `Show all ${odd.length}`}</button>}
    </section>
  );
}

// ------------------------------------------------------------------- the list of what can happen

function WhatHappens({ session, onAuthError, all, onList, onChanged }: Omit<Props, "device">) {
  const { busy, error, store } = useList({ session, onAuthError }, all, onList);
  const [adding, setAdding] = useState(false), [renaming, setRenaming] = useState<{ old: string; name: string } | null>(null), [failed, setFailed] = useState<string | null>(null);
  const list = all.behaviours, used = (name: string) => all.names.find((n) => n.what === "behaviour" && n.name === name)?.photos ?? 0;
  const tidy = renaming?.name.trim().replace(/\s+/g, " ") ?? "", taken = list.some((b) => b.name !== renaming?.old && b.name.toLowerCase() === tidy.toLowerCase());

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!renaming || !tidy || taken) return;
    setFailed(null);
    if (tidy !== renaming.old && await store(list.map((b) => b.name === renaming.old ? { ...b, name: tidy } : b))) {
      try { await rename(session, "behaviour", renaming.old, tidy, () => {}); } catch (err) {
        if (err instanceof AuthError) onAuthError();
        else setFailed(`The list is changed, but not all photos: ${(err as Error).message}`);
      }
      onChanged();
    }
    setRenaming(null);
  }
  const change = (b: Behaviour, secure: boolean) => store(list.map((x) => x === b ? { ...b, secure } : x));
  return (
    <section className="card">
      <h2>What can happen</h2>
      <p className="muted small">Your program picks one of these for each photo. The list is the same for all cameras. “Secure” also marks a photo that gets this tag, unless you say something else about it.</p>
      {list.length > 0 && (
        <ul className="happens">
          {list.map((b) => (
            <li key={b.name}>
              {renaming?.old === b.name ? (
                <form className="rename" onSubmit={submit}>
                  <input aria-label={`Another name for ${b.name}`} value={renaming.name} maxLength={LONGEST_NAME} autoFocus autoComplete="off" onChange={(e) => setRenaming({ ...renaming, name: e.target.value })} />
                  <button disabled={busy || !tidy || taken}>Save</button>
                  <button type="button" className="ghost" onClick={() => setRenaming(null)}>Cancel</button>
                  {taken && <span className="error small">That is already in the list.</span>}
                </form>
              ) : (
                <>
                  <span className="when-name">{b.name} <span className="muted small">{used(b.name) ? photosText(used(b.name)) : "no photo yet"}</span></span>
                  <Switch label="Secure" on={b.secure} disabled={busy} onChange={(on) => change(b, on)} />
                  <button className="link small" disabled={busy} onClick={() => setRenaming({ old: b.name, name: b.name })}>Rename</button>
                  <button className="link small" disabled={busy} onClick={() => store(list.filter((x) => x !== b))} title={used(b.name) ? "The photos that have it keep it" : undefined}>Remove</button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {adding ? <BehaviourForm session={session} onAuthError={onAuthError} all={all} onList={onList} onClose={() => setAdding(false)} onAdded={() => setAdding(false)} />
        : <button className="ghost" onClick={() => setAdding(true)}>Add something</button>}
      {(error || failed) && <p className="error" role="alert">{error ?? failed}</p>}
    </section>
  );
}

// ------------------------------------------------------------------- for the program that trains the model

function ForTheProgram({ session, onAuthError, all }: Access & { all: AllTags }) {
  const people = usePeople();
  const [state, setState] = useState<{ busy: boolean; text?: ReactNode; bad?: boolean }>({ busy: false });
  async function file() {
    setState({ busy: true });
    try {
      const tags = await call<{ photos: unknown[] }>(session, "/v1/admin/tagging/export");
      save(new Blob([JSON.stringify({ ...tags, people }, null, 1)], { type: "application/json" }), `${session.device}_tags_${today()}.json`);
      setState({ busy: false, text: `${photosText(tags.photos.length)} saved.` });
    } catch (e) {
      if (e instanceof AuthError) onAuthError();
      setState({ busy: false, text: (e as Error).message, bad: true });
    }
  }
  return (
    <section className="card panel">
      <h2>For your program</h2>
      <p>
        The tags of a photo are next to it in the media storage, as <code>&lt;alert id&gt;.tags.json</code>, and the list above is <code>behaviours.json</code>. Your
        program can read them there, as it reads the photos. Or take all of this camera in one file:
      </p>
      <div className="row tag-search">
        <button disabled={state.busy || !all.tagged} onClick={file}>{state.busy ? "Collecting…" : "Save all tags as a file"}</button>
        {state.text && <span className={state.bad ? "error small" : "small"} role="status">{state.text}</span>}
      </div>
      <p className="muted small">
        Who the people are is only in that file{Object.keys(people).length ? "" : ", once you named somebody here"}: the cloud knows them as person-1, person-2. Tell the people whom you tag by name.
      </p>
    </section>
  );
}
