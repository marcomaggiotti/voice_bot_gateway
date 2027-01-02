// The camera's pictures in one gallery, whatever they were taken for: a tag says why. They can be filtered,
// and selected to download them or to put them in a PDF. Each has an address (#camera/<device>/<alert id>): every
// photo elsewhere in the dashboard leads to it, and the arrows of the large view go on from there.
// The Tagging page has the same gallery, with something of its own in some places (Extra).
import { ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { Access, Tab, href } from "./App";
import AlertDialog, { Clip } from "./AlertDialog";
import { AuthError, Picture, PicturePage, PictureTag, Session, call, gatewayUrl } from "./api";
import Description, { Descriptions, useDescriptions } from "./Description";
import Icon from "./Icon";
import { Choice, Dates, PERIODS, Period, dayOf, duringText, periodText, spanOf, today, wrongDates } from "./controls";
import { usePoll } from "./hooks";
import { useKept } from "./kept";
import type { Steps } from "./LargeView";
import Pager from "./Pager";
import type { PerPage } from "./pdf";
import { Job, Saved, TAGS, alertOf, clipNote, details, download, inGallery, makePdf, pictureName, shortStamp, stamp, tagOf } from "./pictures";

const SIZES = [6, 12, 24, 48]; // pictures on a page
const STORE = "voicebot.gallery-size"; // in this browser
const LIST_SIZE = 500; // the most that the gateway lists at once
const MOST = 1000; // in one file, so that it is ready within minutes

/** What another page makes of the gallery. */
export type Extra = {
  tab: Tab; // the addresses of its pictures
  kinds: PictureTag[];
  upsideDown: boolean; // how the camera hangs: then its small pictures are turned here
  /** Goes with each question to the gateway; `all`: the one that no picture is left out with, and `onAll` chooses it. */
  query: string; all: string; onAll: () => void;
  /** Beside the other filters. It calls `changed` after `query` became another one. */
  filter: (changed: () => void) => ReactNode;
  below: (p: Picture) => ReactNode;
  large: (p: Picture, steps: Steps, about: { clip: Clip | null; note: string; playing: boolean }) => ReactNode;
  /** In the bar of the selected pictures. */
  many: (pictures: Picture[], reload: () => Promise<unknown>) => ReactNode;
};

/** With `from`, a date, the days from there to `to` count; without it, the last `hours`. An empty `to` is that one day. */
type Search = { tag: PictureTag | null; hours: number; from: string; to: string };

const count = (n: number) => `${n.toLocaleString()} ${n === 1 ? "picture" : "pictures"}`;
/** Where the clip of a movement is, if it can be played here. */
const clipOf = (p: Picture): Clip | null => p.tag === "movement" && p.clip_url ? { url: p.clip_url, download: p.clip_download_url ?? p.clip_url } : null;

const queryOf = ({ tag, hours, from, to }: Search) =>
  `${from ? spanOf({ from, to }) : `hours=${hours}`}${tag ? `&tag=${tag}` : ""}`;
/** All pictures from then until now. */
const since = (ts: number): Search => {
  const period = PERIODS.find((p) => p.hours >= 168 && ts > Date.now() / 1000 - p.hours * 3600);
  return { tag: null, hours: period?.hours ?? 168, from: period ? "" : dayOf(ts), to: period ? "" : today() };
};

function savedSize(): number {
  try { const size = Number(localStorage.getItem(STORE)); return SIZES.includes(size) ? size : SIZES[0]; } catch { return SIZES[0]; }
}

/** `picture`: the one that the address names. */
export default function Gallery({ session, onAuthError, picture, extra }: Access & { picture: string | null; extra?: Extra }) {
  const kept = (what: string) => extra ? `${extra.tab} gallery of ${session.device}: ${what}` : null; // who goes through many photos comes back to the same place
  const [search, setSearch] = useKept<Search>(kept("search"), { tag: null, hours: 168, from: "", to: "" });
  const [page, setPage] = useKept(kept("page"), 0), [size, setSize] = useState(savedSize);
  const { tag, hours, from, to } = search;
  const { typing, wrong } = wrongDates(search), badDates = typing || wrong;
  const [sought, setSought] = useState(picture); // its page is being looked for
  const query = `/v1/admin/sentinel/pictures?${queryOf(search)}${extra?.query ?? ""}`;
  const { data, error, stale, reload } = usePoll<PicturePage>(session, badDates || sought ? null : `${query}&limit=${size}&offset=${page * size}`, 30_000, onAuthError);
  const list = data?.pictures ?? [], counts = data?.counts;
  const all = counts && Object.values(counts).reduce((a, b) => a + b, 0);
  const total = (tag ? counts?.[tag] : all) ?? 0;
  const pages = Math.max(1, Math.ceil(total / size));
  useEffect(() => { if (data && !stale && page >= pages) setPage(pages - 1); }, [data, stale, page, pages]);

  // The open one is tracked by its id, so a new picture arriving does not swap it for another.
  const [opened, setOpened] = useState<{ id: string; playing: boolean; picture?: Picture } | null>(null);
  const open = opened ? list.findIndex((p) => p.alert_id === opened.id) : -1;
  const show = (p: Picture, playing = false) => setOpened({ id: p.alert_id, playing, picture: p });
  const shown = open >= 0 ? list[open] : opened?.picture;
  const searches = useRef(0);
  const [missing, setMissing] = useState<string | null>(null);
  const seek = (id: string) => { searches.current++; setMissing(null); setSought(id); };
  useEffect(() => {
    if (!sought) return;
    let left = false;
    find(session, sought, search, extra).then((found) => {
      if (left) return;
      if (found) {
        if (found.all) extra?.onAll();
        setSearch(found.search);
        setPage(Math.floor(found.newer / size));
        setOpened((o) => (o?.id === sought ? o : { id: sought, playing: false }));
      } else setMissing("This picture is not in the gallery: it may have been deleted.");
    }).catch((e) => {
      if (left) return;
      if (e instanceof AuthError) onAuthError();
      else setMissing(`The picture could not be looked for: ${(e as Error).message}`);
    }).finally(() => { if (!left) setSought(null); });
    return () => { left = true; };
  }, [sought]);
  useEffect(() => {
    if (picture) seek(picture); else setOpened(null);
  }, [picture]);
  useEffect(() => { // new pictures moved it to another page
    if (open >= 0) searches.current = 0;
    else if (opened && data && !stale && !sought && !turning && searches.current < 3) seek(opened.id);
  }, [opened, open, data, stale, sought]);
  const named = opened?.id ?? sought;
  useEffect(() => {
    history.replaceState(null, "", named && !extra ? inGallery(session.device, named) : href(extra?.tab ?? "Camera", session.device, named ?? undefined));
  }, [named, session.device]);

  // In the large view, the arrows go on to the pictures of the next page.
  const [turning, setTurning] = useState<"newer" | "older" | null>(null);
  const turn = (to: "newer" | "older") => { setTurning(to); setPage(page + (to === "older" ? 1 : -1)); };
  useEffect(() => {
    if (!turning || stale || !list.length) return;
    show(list[turning === "older" ? 0 : list.length - 1]);
    setTurning(null);
  }, [turning, stale, data]);
  const descriptions = useDescriptions({ session, onAuthError }, list.map((p) => p.alert_id));
  const selection = useSelection(list);
  const [gathering, setGathering] = useState<{ busy: boolean; error?: string }>({ busy: false });

  function choose(change: Partial<Search>) {
    setSearch({ ...search, ...change });
    setPage(0);
    setTurning(null);
    setOpened(null);
    setMissing(null);
  }
  /** The first picture on the page stays on it. */
  function resize(next: number) {
    setSize(next);
    setPage(Math.floor(page * size / next));
    try { localStorage.setItem(STORE, String(next)); } catch { /* then only until the page is closed */ }
  }
  function close() {
    setTurning(null);
    setOpened(null);
    document.getElementById(`picture-${opened?.id}`)?.focus(); // also when the user came here from another page
  }
  const newer = open > 0 ? () => show(list[open - 1]) : open === 0 && page > 0 && !turning && !stale ? () => turn("newer") : undefined;
  const older = open < 0 || stale ? undefined : open < list.length - 1 ? () => show(list[open + 1]) : page < pages - 1 && !turning ? () => turn("older") : undefined;

  async function selectAll() {
    setGathering({ busy: true });
    try {
      for (let offset = 0; offset < Math.min(total, MOST); offset += LIST_SIZE) {
        selection.add((await call<PicturePage>(session, `${query}&limit=${LIST_SIZE}&offset=${offset}`)).pictures);
      }
      setGathering({ busy: false });
    } catch (e) {
      if (e instanceof AuthError) onAuthError();
      setGathering({ busy: false, error: (e as Error).message });
    }
  }

  const during = from ? duringText(search) : `in the last ${periodText(hours)}`;
  const kinds = [{ value: "", label: `All${all == null ? "" : ` ${all}`}` },
    ...(extra?.kinds ?? Object.keys(TAGS) as PictureTag[]).map((t) => ({ value: t as string, label: `${TAGS[t]}${counts ? ` ${counts[t] ?? 0}` : ""}` }))];
  const steps = { position: open >= 0 && !stale ? `${page * size + open + 1} of ${total}` : undefined, onNewer: newer, onOlder: older, onClose: close };
  return (
    <section className="card">
      <h2>
        Pictures <span className="muted small">{data && !stale ? `${total} ${during}` : badDates || error ? "" : "loading…"}</span>
        {total > 0 && (
          <button className="ghost small" disabled={gathering.busy || stale} onClick={selectAll}>
            {gathering.busy ? "Selecting…" : total > MOST ? `Select the newest ${MOST}` : `Select all ${total}`}
          </button>
        )}
      </h2>
      <div className="gallery-search">
        <div role="group" aria-label="Why it was taken">
          <Choice options={kinds} value={tag ?? ""} onChange={(t) => choose({ tag: (t || null) as PictureTag | null })} />
        </div>
        {extra?.filter(() => choose({}))}
        <div className="row">
          <Period hours={from ? 0 : hours} onChange={(h) => choose({ hours: h, from: "", to: "" })} />
          <Dates days={{ from, to }} onChange={choose} />
          <label>Pictures per page <select value={size} disabled={!!sought} onChange={(e) => resize(Number(e.target.value))}>
            {SIZES.map((n) => <option key={n}>{n}</option>)}
          </select></label>
        </div>
      </div>
      {wrong && !typing && <p className="error">"To" is before "From".</p>}
      {sought && !opened && <p className="muted" role="status">Looking for the picture…</p>}
      {missing && <p className="error" role="alert">{missing}</p>}
      {(error || gathering.error) && <p className="error">{error ?? gathering.error}</p>}
      {data && !list.length && (
        <p className="muted">
          No pictures{tag ? ` with the tag ${TAGS[tag]}` : ""}{extra && extra.query !== extra.all ? " with what you chose" : ""} in this period.
          {tag === "air" && <> The limits of the alarms are on the <a href={href("Alerts")}>Alerts page</a>.</>}
        </p>
      )}
      <ul className={`gallery ${stale ? "refreshing" : ""} ${extra?.upsideDown ? "upside-down" : ""}`}>
        {list.map((p) => (
          <Shot key={p.alert_id} session={session} picture={p} descriptions={descriptions} selected={selection.has(p)} onOpen={() => show(p)} onPlay={() => show(p, true)}
                onSelect={(on, range) => selection.toggle(p, on, range)}>{extra?.below(p)}</Shot>
        ))}
      </ul>
      {pages > 1 && <Pager of="pictures" page={page} pages={pages} onPage={setPage} />}
      <SelectionBar session={session} onAuthError={onAuthError} pictures={selection.pictures} onClear={selection.clear}>
        {extra?.many(selection.pictures, reload)}
      </SelectionBar>
      {opened && shown && (extra ? extra.large(shown, steps, { clip: clipOf(shown), note: clipNote(shown), playing: opened.playing }) : (
        <AlertDialog session={session} onAuthError={onAuthError} alert={alertOf(shown, session.device ?? "")} {...steps}
                     photo={{ clip: clipOf(shown), note: clipNote(shown), playing: opened.playing, actions: (
                       <Actions session={session} onAuthError={onAuthError} picture={shown} selected={selection.has(shown)} onSelect={(on) => selection.toggle(shown, on)} />
                     ) }} />
      ))}
    </section>
  );
}

/** On which page of the gallery a picture is: with the search of now, or if it is not in that, among all since then. `all`: also without the filter of `extra`. */
async function find(session: Session, id: string, search: Search, extra?: Extra): Promise<{ search: Search; newer: number; all?: boolean } | null> {
  const place = (s: Search, more = extra?.query ?? "") =>
    call<{ ts: number; newer: number | null }>(session, `/v1/admin/sentinel/pictures/${encodeURIComponent(id)}/place?${queryOf(s)}${more}`);
  try {
    const { ts, newer } = await place(search);
    if (newer != null) return { search, newer };
    const wider = since(ts), there = await place(wider);
    if (there.newer != null) return { search: wider, newer: there.newer };
    const anyhow = extra && extra.query !== extra.all ? await place(wider, extra.all) : null;
    return anyhow?.newer == null ? null : { search: wider, newer: anyhow.newer, all: true };
  } catch (e) {
    if (e instanceof Error && e.message.includes("no such picture")) return null;
    throw e;
  }
}

/** The pictures chosen, also those of other pages and filters. `list`: those on the screen now. */
function useSelection(list: Picture[]) {
  const [chosen, setChosen] = useState<ReadonlyMap<string, Picture>>(new Map());
  const previous = useRef<string | null>(null); // where a range starts
  const change = (some: Picture[], on: boolean) => setChosen((old) => {
    const next = new Map(old);
    for (const p of some) if (on) next.set(p.alert_id, p); else next.delete(p.alert_id);
    return next;
  });
  return {
    pictures: [...chosen.values()],
    has: (p: Picture) => chosen.has(p.alert_id),
    add: (some: Picture[]) => change(some, true),
    clear: () => setChosen(new Map()),
    toggle(p: Picture, on: boolean, range = false) {
      const at = list.indexOf(p), from = range ? list.findIndex((q) => q.alert_id === previous.current) : -1;
      change(from < 0 ? [p] : list.slice(Math.min(from, at), Math.max(from, at) + 1), on);
      previous.current = p.alert_id;
    },
  };
}

function Tag({ picture }: { picture: Picture }) {
  const { text, level } = tagOf(picture);
  return <span className={`badge sev photo-tag ${level}`}>{text}</span>;
}

function Shot({ session, picture: p, descriptions, selected, onOpen, onPlay, onSelect, children }: {
  session: Session; picture: Picture; descriptions: Descriptions; selected: boolean; onOpen: () => void; onPlay: () => void; onSelect: (on: boolean, range: boolean) => void;
  children: ReactNode;
}) {
  return (
    <li className={selected ? "selected" : ""}>
      <button className="shot" id={`picture-${p.alert_id}`} onClick={onOpen} aria-label={`Open: ${pictureName(p)}, ${tagOf(p).text}`}>
        <span className="shot-photo"><Photo src={p.thumb_url ? gatewayUrl(session, p.thumb_url) : null} /><Tag picture={p} /></span>
        <strong className="alert-name">{pictureName(p)}</strong>
        <span className="muted small">{shortStamp(p.ts)} · {details(p)}</span>
      </button>
      <Description id={p.alert_id} all={descriptions} />
      {children}
      <div className="shot-over">
        <label className="pick" title="Select. With Shift: all up to here">
          <input type="checkbox" checked={selected} aria-label={`Select: ${pictureName(p)}, ${tagOf(p).text}`}
                 onChange={(e) => onSelect(e.target.checked, (e.nativeEvent as MouseEvent).shiftKey)} />
        </label>
        {clipOf(p) && <button className="shot-clip" onClick={onPlay} aria-label={`Play the clip of ${stamp(p.ts)}`}><Icon name="play" />Clip</button>}
      </div>
    </li>
  );
}

// ------------------------------------------------------------------------- to files

type Work = { done: number; total: number; cancel: () => void };
type Result = { text: string; bad: boolean };

function resultOf({ count: made, notUploaded, failed }: Saved): Result {
  const missing = [notUploaded && `${notUploaded} not uploaded yet`, failed && `${failed} could not be loaded`].filter(Boolean).join(", ");
  if (!made) return { bad: true, text: notUploaded && !failed ? "Not uploaded by the Pi yet." : "Could not be loaded. Try again in a minute." };
  return { bad: !!failed, text: `${count(made)} saved.${missing ? ` Left out: ${missing}.` : ""}` };
}

/** Makes a file of some pictures, one at a time, with its progress and how it went. */
function useFiles({ session, onAuthError }: Access) {
  const [work, setWork] = useState<Work | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const running = useRef<AbortController | null>(null);
  useEffect(() => () => running.current?.abort(), []);

  async function run(pictures: Picture[], make: (job: Job) => Promise<Saved>) {
    const { signal } = running.current = new AbortController();
    setResult(null);
    setWork({ done: 0, total: pictures.length, cancel: () => running.current?.abort() });
    try {
      setResult(resultOf(await make({ session, pictures, signal, onProgress: (done) => setWork((w) => w && { ...w, done }) })));
    } catch (e) {
      if (e instanceof AuthError) onAuthError();
      else if (!signal.aborted) setResult({ bad: true, text: (e as Error).message });
    } finally {
      setWork(null);
    }
  }
  return { work, result, run, forget: useCallback(() => setResult(null), []) };
}

function SelectionBar({ session, onAuthError, pictures, onClear, children }: Access & { pictures: Picture[]; onClear: () => void; children: ReactNode }) {
  const { work, result, run, forget } = useFiles({ session, onAuthError });
  const [perPage, setPerPage] = useState<PerPage>(6);
  const n = pictures.length, second = children ? "ghost" : undefined; // what the page adds comes first
  useEffect(forget, [n, forget]); // it was about another selection
  if (work) {
    return (
      <div className="selection">
        <span role="status">Loading {work.done} of {work.total}</span>
        <progress max={work.total} value={work.done} />
        <button className="ghost" onClick={work.cancel}>Cancel</button>
      </div>
    );
  }
  if (!n) return null;
  return (
    <div className="selection">
      <strong role="status">{n} selected</strong>
      {children}
      <button className={second} disabled={n > MOST} onClick={() => run(pictures, download)}>{n === 1 ? "Download" : "Download ZIP"}</button>
      <span className="selection-pdf">
        <button className={second} disabled={n > MOST} onClick={() => run(pictures, (job) => makePdf(job, perPage))}>Create PDF</button>
        <select aria-label="Pictures per page of the PDF" value={perPage} onChange={(e) => setPerPage(Number(e.target.value) as PerPage)}>
          {[2, 6, 12].map((p) => <option key={p} value={p}>{p} per page</option>)}
        </select>
      </span>
      <button className="ghost" onClick={onClear}>Clear</button>
      {n > MOST && <span className="error small">At most {MOST} at a time.</span>}
      {result && <span className={result.bad ? "error small" : "small"} role="status">{result.text}</span>}
    </div>
  );
}

// ------------------------------------------------------------------------- one picture

/** A photo that may not be uploaded yet: the alert reaches Cosmos DB and the photo the gateway separately. */
export function Photo({ src, full = false }: { src: string | null; full?: boolean }) {
  const [failed, setFailed] = useState<string | null>(null);
  if (!src || failed === src) return <span className="nophoto">{src ? "Photo not uploaded yet" : "No photo"}</span>;
  return <img src={src} alt={full ? "The picture in full size" : ""} loading={full ? "eager" : "lazy"} onError={() => setFailed(src)} />;
}

/** What the large view offers beside the photo. */
function Actions({ session, onAuthError, picture: p, selected, onSelect }: Access & { picture: Picture; selected: boolean; onSelect: (on: boolean) => void }) {
  const { work, result, run, forget } = useFiles({ session, onAuthError });
  useEffect(forget, [p.alert_id, forget]);
  return (
    <>
      <label><input type="checkbox" checked={selected} onChange={(e) => onSelect(e.target.checked)} />Select</label>
      <button className="ghost" disabled={!!work} onClick={() => run([p], download)}>{work ? "Loading…" : "Download photo"}</button>
      {p.tag !== "combined" && <a className="button ghost" href={href("Tagging", session.device, p.alert_id)}>Tag this photo</a>}
      {result?.bad && <span className="error small" role="status">{result.text}</span>}
    </>
  );
}
