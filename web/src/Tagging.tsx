// The user says what is in the photos of a camera, what happens there, and whether that is normal. Another program, on the user's PC,
// trains a model with it: here it is only collected (app/tools/photo_tags.py), and no alert depends on it.
import { useEffect, useMemo, useState } from "react";
import { Access, ViewProps, href } from "./App";
import { AllTags, AuthError, Behaviour, MoreTags, NamedKind, Picture, PictureTag, TagsShown } from "./api";
import { Choice } from "./controls";
import Gallery, { Extra } from "./Gallery";
import { usePoll } from "./hooks";
import { useKept } from "./kept";
import LookAlikes from "./LookAlikes";
import { People, usePeople } from "./people";
import TagOverview from "./TagOverview";
import TagPhoto from "./TagPhoto";
import { Desk, nameOfThing, namesIn, saysAnything, tagMany, useDesk } from "./tagging";
import { zone } from "./AgentChat";

const PARTS = { photos: "Photos", "look-alikes": "Look-alikes", tagged: "What is tagged" } as const;
type PartName = keyof typeof PARTS;
const KINDS: PictureTag[] = ["movement", "air", "sensor"]; // those of one camera
const WANTED = [{ value: "all", label: "Tagged or not" }, { value: "none", label: "Not tagged yet" }, { value: "any", label: "Tagged" }, { value: "secure", label: "Secure" }, { value: "insecure", label: "Not secure" }];
const GROUPS: [NamedKind, string][] = [["behaviour", "What happens"], ["person", "People"], ["pet", "Pets"], ["other", "Things"]];
/** What the gallery shows. `as_of`, in the time of the gateway: what is tagged later stays in the list, or it would move on below the user. */
type Filter = { wanted: string; as_of: number };
const EVERYTHING: Filter = { wanted: "all", as_of: 0 };
const queryOf = ({ wanted, as_of }: Filter) => `&tagged=${wanted}${wanted === "all" ? "" : `&as_of=${as_of}`}`;

/** `page`: one of PARTS, or the photo that is open. */
export default function Tagging({ session, onAuthError, device, page }: ViewProps) {
  const part: PartName = page && page in PARTS ? page as PartName : "photos";
  const { data, error, reload } = usePoll<AllTags>(session, `/v1/admin/tagging?tz=${encodeURIComponent(zone)}`, 0, onAuthError);
  const [list, setList] = useState<Pick<AllTags, "behaviours" | "version"> | null>(null); // changed since
  const all = useMemo(() => data && { ...data, ...(list && list.version > data.version && { behaviours: list.behaviours, version: list.version }) }, [data, list]);
  const [late, setLate] = useState(0); // of this browser's clock against the gateway's
  useEffect(() => { if (data) setLate(data.now - Date.now() / 1000); }, [data]);
  const known = (kind: NamedKind, name: string) => !!data?.names.some((n) => n.what === kind && n.name === name);
  const desk = useDesk({ session, onAuthError }, (tags) => {
    const named = tags.things.some((t) => !known(t.kind, t.name)) || tags.behaviours.some((b) => !known("behaviour", b));
    if (named || (tags.rotate && data?.rotate == null)) reload(); // for the others: it can be chosen, and they are turned the same way
  });
  useEffect(() => { if (data && part === "tagged") reload(); }, [part]);
  const props = { session, onAuthError, all: all!, onList: setList };

  return (
    <div className="stack">
      <section className="card panel">
        <nav className="options" aria-label="Parts of this page">
          {(Object.keys(PARTS) as PartName[]).map((p) => (
            <a key={p} className={p === part ? "choice active" : "choice"} aria-current={p === part ? "page" : undefined} href={href("Tagging", device, p === "photos" ? undefined : p)}>{PARTS[p]}</a>
          ))}
        </nav>
        <p className="muted small">
          Say what is in your photos, what happens there, and whether that is normal. Your program on the PC learns from it. Here it is only collected, and no alert changes because of it.
        </p>
        <Unsaved desk={desk} />
        {error && !data && <p className="error" role="alert">{error} <button className="ghost" onClick={reload}>Try again</button></p>}
      </section>
      {!all ? !error && <p className="muted" role="status">Loading…</p>
        : part === "tagged" ? <TagOverview {...props} device={device} onChanged={() => { desk.forget(stored(desk)); reload(); }} />
        : part === "look-alikes" ? <LookAlikes {...props} onTagged={(ids) => { desk.forget(ids); reload(); }} />
        : <Photos {...props} desk={desk} picture={page} now={() => Math.floor(Date.now() / 1000 + late)} reload={reload} />}
    </div>
  );
}

const stored = ({ drafts }: Desk) => Object.keys(drafts).filter((id) => drafts[id].state === "saved");

/** Changes of photos that the user does not look at any more. */
function Unsaved({ desk }: { desk: Desk }) {
  const failed = Object.entries(desk.drafts).filter(([, d]) => d.state === "failed");
  if (!failed.length) return null;
  return (
    <p className="error" role="alert">
      The tags of {failed.length === 1 ? "one photo" : `${failed.length} photos`} are not saved: {failed[0][1].error}{" "}
      <button className="ghost" onClick={() => failed.forEach(([id, d]) => desk.store(id, d.tags))}>Try again</button>
    </p>
  );
}

function Photos({ session, onAuthError, all, onList, desk, picture, now, reload }: Access & {
  all: AllTags; onList: (list: Pick<AllTags, "behaviours" | "version">) => void; desk: Desk; picture: string | null; now: () => number; reload: () => unknown;
}) {
  const people = usePeople();
  const [filter, setFilter] = useKept<Filter>(`photos to tag of ${session.device}`, EVERYTHING);
  const tagsOf = (p: Picture): TagsShown | null => desk.drafts[p.alert_id]?.tags ?? p.tags ?? null;
  const extra: Extra = {
    tab: "Tagging", kinds: KINDS, upsideDown: all.rotate === 180, query: queryOf(filter), all: queryOf(EVERYTHING), onAll: () => setFilter(EVERYTHING),
    filter: (changed) => <Wanted all={all} people={people} wanted={filter.wanted} onChange={(wanted) => { setFilter({ wanted, as_of: now() }); changed(); }} />,
    below: (p) => <TagLine tags={tagsOf(p)} people={people} />,
    large: (p, steps, about) => <TagPhoto session={session} onAuthError={onAuthError} picture={p} steps={steps} about={about} desk={desk} all={all} onList={onList} />,
    many: (pictures, again) => (
      <Many session={session} onAuthError={onAuthError} pictures={pictures} behaviours={all.behaviours}
            onStored={async (ids) => { reload(); await again(); desk.forget(ids); }} />
    ),
  };
  return <Gallery session={session} onAuthError={onAuthError} picture={picture} extra={extra} />;
}

function Wanted({ all, people, wanted, onChange }: { all: AllTags; people: People; wanted: string; onChange: (wanted: string) => void }) {
  const named = !WANTED.some((w) => w.value === wanted);
  return (
    <div role="group" aria-label="What is tagged">
      <Choice options={WANTED} value={wanted} onChange={onChange}>
        {(all.names.length > 0 || named) && (
          <select aria-label="Photos with" className={named ? "active" : undefined} value={named ? wanted : ""} onChange={(e) => onChange(e.target.value || "all")}>
            <option value="">With…</option>
            {named && !all.names.some((n) => n.key === wanted) && <option value={wanted}>(nothing any more)</option>}
            {GROUPS.map(([what, title]) => {
              const some = all.names.filter((n) => n.what === what);
              return some.length > 0 && <optgroup key={what} label={title}>{some.map((n) => <option key={n.key} value={n.key}>{nameOfThing(people, { kind: what, name: n.name })} ({n.photos})</option>)}</optgroup>;
            })}
          </select>
        )}
      </Choice>
    </div>
  );
}

/** Below a picture: what the user said about it. */
function TagLine({ tags, people }: { tags: TagsShown | null; people: People }) {
  if (!tags || !saysAnything(tags)) return <div className="tag-line muted">not tagged yet</div>;
  const words = [...namesIn(people, tags), ...tags.behaviours, ...(tags.note.trim() ? [`“${tags.note.trim()}”`] : [])];
  return (
    <div className="tag-line">
      {tags.secure !== null && <span className={tags.secure ? "badge good" : "badge critical"}>{tags.secure ? "Secure" : "Not secure"}</span>}
      {words.length > 0 && <span className="tag-words" title={words.join(", ")}>{words.join(", ")}</span>}
    </div>
  );
}

/** The same for all selected pictures. What the user said about one of them before stays, unless they ask for it. */
function Many({ session, onAuthError, pictures, behaviours, onStored }: Access & { pictures: Picture[]; behaviours: Behaviour[]; onStored: (ids: string[]) => void }) {
  const [busy, setBusy] = useState<string | null>(null), [failed, setFailed] = useState<string | null>(null);
  const [result, setResult] = useState<{ text: string; secure: boolean; kept: number } | null>(null);
  useEffect(() => { setFailed(null); setResult(null); }, [pictures.length]);

  async function add(secure: boolean, more: MoreTags = {}) {
    const ids = pictures.map((p) => p.alert_id), say = (done: number) => setBusy(ids.length > 50 ? `Saving ${done} of ${ids.length}…` : "Saving…");
    setFailed(null);
    setResult(null);
    try {
      const { stored, missing, kept } = await tagMany(session, ids.map((id) => [id, { secure, only_unsaid: true, ...more }]), say);
      const changed = more.behaviours ? stored : stored - kept;
      setResult({ secure, kept, text: `${changed ? `Saved for ${changed === 1 ? "one picture" : `${changed} pictures`}.` : ""}${missing ? ` ${missing} cannot be tagged or ${missing === 1 ? "is" : "are"} gone.` : ""}` });
    } catch (e) {
      if (e instanceof AuthError) onAuthError();
      else setFailed(`Not all are saved: ${(e as Error).message}. Try it again.`);
    } finally {
      setBusy(null);
      onStored(ids); // also after an error: some of them can be saved
    }
  }
  if (busy) return <span role="status">{busy}</span>;
  return (
    <span className="many">
      <button onClick={() => add(true)}>Secure</button>
      <button onClick={() => add(false)}>Not secure</button>
      {behaviours.length > 0 && (
        <select aria-label="What happens in them" value="" onChange={(e) => {
          const b = behaviours.find((x) => x.name === e.target.value);
          if (b) add(b.secure, { behaviours: [b.name] });
        }}>
          <option value="">What happens…</option>
          {behaviours.map((b) => <option key={b.name}>{b.name}</option>)}
        </select>
      )}
      {failed && <span className="error small" role="alert">{failed}</span>}
      {result && (
        <span className="small" role="status">
          {result.text}{" "}
          {result.kept > 0 && (
            <>
              {result.kept === 1 ? "One stays" : `${result.kept} stay`} “{result.secure ? "Not secure" : "Secure"}”, as you marked {result.kept === 1 ? "it" : "them"} before.{" "}
              <button className="link" onClick={() => add(result.secure, { only_unsaid: false })}>Change {result.kept === 1 ? "it" : "them"} too</button>
            </>
          )}
        </span>
      )}
    </span>
  );
}
