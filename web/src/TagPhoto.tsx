// The large view of a photo on the Tagging page: who and what is in it, what happens there, and whether that is normal.
// Each change is stored by itself. Outlined is what the detection program on the user's PC found; the rest gets a box by hand.
import { MutableRefObject, PointerEvent, useEffect, useRef, useState } from "react";
import type { Access } from "./App";
import type { Clip } from "./AlertDialog";
import { AllTags, Behaviour, Box, PhotoToTag, Picture, Point, Tags, Turn, gatewayUrl } from "./api";
import { BehaviourForm } from "./Behaviours";
import { usePoll } from "./hooks";
import LargeView, { COLOURS, Marks, Steps, Upright, isTyping } from "./LargeView";
import NameForm, { knownNames } from "./Naming";
import { usePeople } from "./people";
import { details, inGallery, pictureName, tagOf } from "./pictures";
import { Desk, KINDS, Named, Shape, nameOfThing, shapesOf, turned, withBehaviour } from "./tagging";

const SMALLEST = 0.01; // of the photo: less is a click and not a box
type Props = Access & {
  picture: Picture; about: { clip: Clip | null; note: string; playing: boolean }; desk: Desk; all: AllTags;
  onList: (list: Pick<AllTags, "behaviours" | "version">) => void;
};

export default function TagPhoto({ steps, ...props }: Props & { steps: Steps }) {
  const { picture: p, desk } = props, draft = desk.drafts[p.alert_id];
  const escape = useRef(() => false);
  return (
    <LargeView {...steps} className="tagging" label={`Tag the photo ${pictureName(p)}`} onEscape={() => escape.current()}
               title={<><span className="alert-name">{pictureName(p)}</span> <span className={`badge sev ${tagOf(p).level}`}>{tagOf(p).text}</span></>}>
      <Tagger key={p.alert_id} {...props} escape={escape} />
      <p className={draft?.state === "failed" ? "saved-line error" : "saved-line muted"} role="status">
        {!draft && <>Each change is saved at once<span className="keys">. Keys: ← → photos, S or N, 1 to 9, B draws a box, T turns</span></>}
        {draft?.state === "saving" && "Saving…"}
        {draft?.state === "saved" && "Saved"}
        {draft?.state === "failed" && <>Not saved: {draft.error} <button className="ghost" onClick={() => desk.store(p.alert_id, draft.tags)}>Try again</button></>}
      </p>
    </LargeView>
  );
}

function Tagger({ session, onAuthError, picture: p, about, desk, all, onList, escape }: Props & { escape: MutableRefObject<() => boolean> }) {
  const people = usePeople();
  const { data, error, reload } = usePoll<PhotoToTag>(session, `/v1/admin/tagging/photos/${encodeURIComponent(p.alert_id)}`, 0, onAuthError);
  const draft = desk.drafts[p.alert_id];
  const [before] = useState(draft?.state === "saved" ? draft : undefined); // then what the gateway says now is at least as new
  const tags = draft && !(data && draft === before) ? draft.tags : data && opened(data, all);
  const latest = useRef(tags);
  latest.current = tags;
  const change = (make: (old: Tags) => Tags, typing = false) => { if (data && latest.current) desk.store(p.alert_id, make(latest.current), typing); };

  const result = data?.found.data, rotate = tags?.rotate ?? 0;
  const shapes = tags ? shapesOf(tags.things, result?.detections.map((d) => turned(d, rotate - result.rotate)) ?? []) : [];
  const open = shapes.filter((s) => !s.thing);
  const [selected, setSelected] = useState<string | null>(null);
  const [drawing, setDrawing] = useState(false), [drawn, setDrawn] = useState<Box | null>(null); // a box without a name yet
  const [outlined, setOutlined] = useState(true);
  const [playing, setPlaying] = useState(about.playing && about.clip ? about.clip.url : null);
  const select = (key: string | null) => { setSelected(key); setDrawn(null); setDrawing(false); };
  const draw = () => { setPlaying(null); setSelected(null); setDrawn(null); setDrawing(!drawing); };
  const box = drawing ? null : drawn; // complete. The page must not change below the pointer before
  escape.current = () => { const busy = !!selected || drawing || !!drawn; select(null); return busy; };

  /** Then it is the turn of the next one that has no name yet. */
  function name({ key, at, box, outline }: Shape, named: Named) {
    change((old) => ({ ...old, things: at < 0 ? [...old.things, { ...named, box, outline, drawn: false }] : old.things.map((t, i) => i === at ? { ...t, ...named } : t) }));
    select(at < 0 ? open[open.findIndex((s) => s.key === key) + 1]?.key ?? null : null);
  }
  function nameDrawn(box: Box, named: Named) {
    change((old) => ({ ...old, things: [...old.things, { ...named, box, outline: [], drawn: true }] }));
    select(null);
  }
  const remove = (at: number) => { change((old) => ({ ...old, things: old.things.filter((_, i) => i !== at) })); select(null); };
  const turn = () => { select(null); change((old) => ({ ...old, things: old.things.map((t) => turned(t, 90)), rotate: (old.rotate + 90) % 360 as Turn })); };
  const behave = (b: Behaviour, list = all.behaviours) => change((old) => withBehaviour(old, b, list));
  const judge = (secure: boolean) => change((old) => ({ ...old, secure: old.secure === secure ? null : secure }));

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (isTyping(e) || e.ctrlKey || e.metaKey || e.altKey) return;
      const nth = all.behaviours[Number(e.key) - 1], k = e.key.toLowerCase();
      if (nth) behave(nth);
      else if (k === "s" || k === "n") judge(k === "s");
      else if (k === "b") draw();
      else if (k === "t") turn();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });

  const src = p.image_url && gatewayUrl(session, p.image_url), names = knownNames(all.names);
  const labelOf = (s: Shape) => s.thing ? nameOfThing(people, s.thing) : `${s.found?.label}?`;
  const marks = shapes.map((s) => ({ ...s, label: labelOf(s), className: `${s.thing ? "" : "unnamed"} ${s.key === selected ? "chosen" : ""}` }));
  return (
    <div className="alert-body">
      <div className="alert-photo">
        {playing ? <video src={playing} controls autoPlay playsInline onError={() => setPlaying(null)} aria-label="Clip of the movement" />
          : !src ? <span className="nophoto">No photo</span>
          : (
            <Upright src={src} rotate={rotate} alt={result?.description || "The photo"} waiting={!tags && !error}
                     over={outlined && <Marks marks={marks} onPick={select} />}>
              {(drawing || drawn) && <Drawing box={drawn} onDraw={setDrawn} onDrawn={(box) => { setDrawing(false); setDrawn(box); }} />}
            </Upright>
          )}
        <div className="row pager-start">
          <button className={drawing ? "" : "ghost"} aria-pressed={drawing} disabled={!data || !src} onClick={draw}>{drawing ? "Draw it with the mouse or a finger" : "Draw a box"}</button>
          <button className="ghost" disabled={!data || !src} onClick={turn}>Turn</button>
          {about.clip && <button className="ghost" onClick={() => { select(null); setPlaying(playing ? null : about.clip!.url); }}>{playing ? "Show the photo" : "Play the clip"}</button>}
          {shapes.length > 0 && !playing && <label><input type="checkbox" checked={outlined} onChange={(e) => setOutlined(e.target.checked)} />Show the outlines</label>}
          <a className="small" href={inGallery(session.device, p.alert_id)}>All about this photo</a>
        </div>
      </div>
      <div className="alert-about tag-form" aria-busy={!data && !error}>
        {error && !data && <p className="error" role="alert">{error} <button className="ghost" onClick={reload}>Try again</button></p>}
        <section>
          <h3>Who and what</h3>
          {box && (
            <NameForm key={box.join()} session={session} onAuthError={onAuthError} kind={null} guess="" names={names} label="What is in the new box?" button="Save" focus
                      onName={(named) => nameDrawn(box, named)}>
              <button type="button" className="ghost" onClick={() => select(null)}>Cancel</button>
            </NameForm>
          )}
          <ul className="things">
            {[...shapes.filter((s) => s.thing), ...open].map((s) => (
              <li key={s.key} className={s.key === selected ? "chosen" : undefined}>
                <button type="button" className="thing" aria-expanded={s.key === selected} disabled={!data} onClick={() => select(s.key === selected ? null : s.key)}>
                  <span className="swatch" style={{ background: COLOURS[s.kind] }} />
                  {s.thing ? <strong>{labelOf(s)}</strong> : <>{s.found?.label} <span className="muted">{Math.round((s.found?.confidence ?? 0) * 100)}% sure, no name yet</span></>}
                </button>
                {s.key === selected && (
                  <NameForm session={session} onAuthError={onAuthError} kind={s.kind} guess={s.thing ? labelOf(s) : s.found?.label ?? ""} names={names} focus
                            label={s.thing ? "Another name" : s.kind === "person" ? "Who is it?" : "What is its name?"} button="Save" onName={(named) => name(s, named)}>
                    {s.thing && <button type="button" className="ghost" onClick={() => remove(s.at)}>Remove</button>}
                  </NameForm>
                )}
              </li>
            ))}
          </ul>
          {data && !box && <p className="muted small">{hint(data, shapes.length)}</p>}
        </section>
        <section>
          <h3>What happens</h3>
          <Behaviours all={all} tags={tags} disabled={!data} onToggle={behave} session={session} onAuthError={onAuthError} onList={onList} />
        </section>
        <section>
          <h3>Is that normal here?</h3>
          <div className="options">
            <button type="button" className={tags?.secure === true ? "option active" : "option"} aria-pressed={tags?.secure === true} disabled={!data} onClick={() => judge(true)}>Secure <kbd>S</kbd></button>
            <button type="button" className={tags?.secure === false ? "option active" : "option"} aria-pressed={tags?.secure === false} disabled={!data} onClick={() => judge(false)}>Not secure <kbd>N</kbd></button>
          </div>
        </section>
        <section>
          <label>Note
            <textarea rows={2} maxLength={1000} value={tags?.note ?? ""} disabled={!data} onChange={(e) => { const note = e.target.value; change((old) => ({ ...old, note }), true); }} />
          </label>
          <p className="muted small">Notes are stored online: write no names of people here.</p>
        </section>
        <section>
          <h3>The photo</h3>
          {result?.description && <p>{result.description}</p>}
          <p className="muted small">{details(p)}{about.note && `. ${about.note}.`}</p>
        </section>
      </div>
    </div>
  );
}

/** Turned as the program saw it, or as the last photo of this camera, as long as nothing in it is named. */
function opened({ tags, found }: PhotoToTag, all: AllTags): Tags {
  return tags.things.length || tags.rotate ? tags : { ...tags, rotate: found.data?.rotate ?? all.rotate ?? 0 };
}

function hint({ found: { data, error } }: PhotoToTag, shapes: number): string {
  if (error) return `What the detection program found could not be read: ${error}. Draw a box around what you want to name.`;
  if (!data) return "Your detection program did not look at this photo yet, so nothing is outlined. Process it in its gallery (detect-local web), or draw a box around what you want to name.";
  return shapes ? "Click something in the photo or in this list to name it. Draw a box around what was missed." : "The detection program found nothing here. Draw a box around what it missed.";
}

/** On top of the photo, while the user draws a box around something. */
function Drawing({ box, onDraw, onDrawn }: { box: Box | null; onDraw: (box: Box | null) => void; onDrawn: (box: Box | null) => void }) {
  const from = useRef<Point | null>(null);
  const at = (e: PointerEvent<HTMLElement>): Point => {
    const { left, top, width, height } = e.currentTarget.getBoundingClientRect(), part = (n: number) => Math.round(Math.min(1, Math.max(0, n)) * 1e4) / 1e4;
    return [part((e.clientX - left) / width), part((e.clientY - top) / height)];
  };
  const until = (e: PointerEvent<HTMLElement>): Box | null => {
    const a = from.current, b = at(e);
    return a && [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
  };
  const big = (b: Box | null) => b && b[2] - b[0] >= SMALLEST && b[3] - b[1] >= SMALLEST ? b : null;
  return (
    <div className="draw-area" onPointerDown={(e) => { e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId); from.current = at(e); onDraw(null); }}
         onPointerMove={(e) => { if (from.current) onDraw(until(e)); }}
         onPointerUp={(e) => { const made = big(until(e)); from.current = null; if (made) onDrawn(made); else onDraw(null); }}
         onPointerCancel={() => { from.current = null; onDraw(null); }}>
      {box && <span style={{ left: `${box[0] * 100}%`, top: `${box[1] * 100}%`, width: `${(box[2] - box[0]) * 100}%`, height: `${(box[3] - box[1]) * 100}%` }} />}
    </div>
  );
}

/** The user's list to choose from, and what was in it when this photo was tagged. */
function Behaviours({ session, onAuthError, all, tags, disabled, onToggle, onList }: Access & {
  all: AllTags; tags: Tags | null | undefined; disabled: boolean; onToggle: (b: Behaviour, list?: Behaviour[]) => void; onList: Props["onList"];
}) {
  const [adding, setAdding] = useState(false);
  const old = (tags?.behaviours ?? []).filter((name) => !all.behaviours.some((b) => b.name === name)).map((name) => ({ name, secure: true }));
  return (
    <>
      <div className="options">
        {[...all.behaviours, ...old].map((b, i) => {
          const on = !!tags?.behaviours.includes(b.name);
          return <button type="button" key={b.name} className={on ? "option active" : "option"} aria-pressed={on} disabled={disabled} onClick={() => onToggle(b)}>
            {b.name}{i < Math.min(9, all.behaviours.length) && <> <kbd>{i + 1}</kbd></>}</button>;
        })}
        {!adding && <button type="button" className="option" disabled={disabled} onClick={() => setAdding(true)}>+ New</button>}
      </div>
      {adding && (
        <BehaviourForm session={session} onAuthError={onAuthError} all={all} onList={onList} onClose={() => setAdding(false)}
                       onAdded={(b, list) => { setAdding(false); onToggle(b, list.behaviours); }} />
      )}
      {!all.behaviours.length && !adding && <p className="muted small">Write your own short list, such as “sitting at the desk”, “walking past” or “cat eating”.</p>}
    </>
  );
}
