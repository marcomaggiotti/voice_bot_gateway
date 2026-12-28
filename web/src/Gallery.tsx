// The camera's pictures in one gallery, whatever they were taken for: a tag says why. They can be filtered,
// and selected to download them or to put them in a PDF. The clip of a movement plays in the large view.
import { useCallback, useEffect, useRef, useState } from "react";
import { Access, href } from "./App";
import { AuthError, Picture, PicturePage, PictureTag, Session, call, gatewayUrl } from "./api";
import Description, { Descriptions, useDescriptions } from "./Description";
import Icon from "./Icon";
import { Choice, Period, periodText } from "./controls";
import { usePoll } from "./hooks";
import type { PerPage } from "./pdf";
import { Job, Saved, TAGS, clipNote, details, download, makePdf, shortStamp, stamp, tagOf } from "./pictures";

const PAGE_SIZE = 6;
const LIST_SIZE = 500; // the most that the gateway lists at once
const MOST = 1000; // in one file, so that it is ready within minutes

/** With `from`, a date, the days from there to `to` count; without it, the last `hours`. An empty `to` is that one day. */
type Search = { tag: PictureTag | null; hours: number; from: string; to: string };

/** Midnight of a date field's day ("2026-12-19"), in this browser's time zone, as unix time. */
const midnight = (day: string, plusDays = 0) => {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, m - 1, d + plusDays).getTime() / 1000;
};
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const dayName = (day: string) => new Date(midnight(day) * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
const count = (n: number) => `${n.toLocaleString()} ${n === 1 ? "picture" : "pictures"}`;
/** Where the clip of a movement is, if it can be played here. */
const clipOf = (p: Picture) => p.tag === "movement" && p.clip_url ? { url: p.clip_url, download: p.clip_download_url ?? p.clip_url } : null;

export default function Gallery({ session, onAuthError }: Access) {
  const [search, setSearch] = useState<Search>({ tag: null, hours: 168, from: "", to: "" });
  const [page, setPage] = useState(0);
  const { tag, hours, from, to } = search;
  const last = to || from;
  const typing = [from, to].some((d) => d && d < "2020"); // the year is half typed
  const badDates = typing || (!!from && last < from);
  const query = `/v1/admin/sentinel/pictures?${from ? `start=${midnight(from)}&end=${midnight(last, 1)}` : `hours=${hours}`}${tag ? `&tag=${tag}` : ""}`;
  const { data, error, stale } = usePoll<PicturePage>(session, badDates ? null : `${query}&limit=${PAGE_SIZE}&offset=${page * PAGE_SIZE}`, 30_000, onAuthError);
  const list = data?.pictures ?? [], counts = data?.counts;
  const all = counts && Object.values(counts).reduce((a, b) => a + b, 0);
  const total = (tag ? counts?.[tag] : all) ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  useEffect(() => { if (data && !stale && page >= pages) setPage(pages - 1); }, [data, stale, page, pages]);

  // The open one is tracked by its id, so a new picture arriving does not swap it for another.
  const [opened, setOpened] = useState<{ id: string; playing: boolean } | null>(null);
  const open = opened ? list.findIndex((p) => p.alert_id === opened.id) : -1;
  const show = (p: Picture, playing = false) => setOpened({ id: p.alert_id, playing });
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
  }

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

  const during = !from ? `in the last ${periodText(hours)}` : last === from ? `on ${dayName(from)}` : `from ${dayName(from)} to ${dayName(last)}`;
  const kinds = [{ value: "", label: `All${all == null ? "" : ` ${all}`}` },
    ...(Object.keys(TAGS) as PictureTag[]).map((t) => ({ value: t as string, label: `${TAGS[t]}${counts ? ` ${counts[t]}` : ""}` }))];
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
        <div className="row">
          <Period hours={from ? 0 : hours} onChange={(h) => choose({ hours: h, from: "", to: "" })} />
          <label>From <input type="date" value={from} max={today()} onChange={(e) => choose({ from: e.target.value, to: e.target.value && to })} /></label>
          <label>To <input type="date" value={to} min={from} max={today()} disabled={!from} onChange={(e) => choose({ to: e.target.value })} /></label>
          {from && <button className="ghost" onClick={() => choose({ from: "", to: "" })}>Clear dates</button>}
        </div>
      </div>
      {badDates && !typing && <p className="error">"To" is before "From".</p>}
      {(error || gathering.error) && <p className="error">{error ?? gathering.error}</p>}
      {data && !list.length && (
        <p className="muted">
          No pictures{tag ? ` with the tag ${TAGS[tag]}` : ""} in this period.
          {tag === "air" && <> The limits of the alarms are on the <a href={href("Air", session.device)}>Air page</a>.</>}
        </p>
      )}
      <ul className={stale ? "gallery refreshing" : "gallery"}>
        {list.map((p) => (
          <Shot key={p.alert_id} session={session} picture={p} descriptions={descriptions} selected={selection.has(p)} onOpen={() => show(p)} onPlay={() => show(p, true)}
                onSelect={(on, range) => selection.toggle(p, on, range)} />
        ))}
      </ul>
      {pages > 1 && <Pager page={page} pages={pages} onPage={setPage} />}
      <SelectionBar session={session} onAuthError={onAuthError} pictures={selection.pictures} onClear={selection.clear} />
      {opened && open >= 0 && (
        <Lightbox session={session} onAuthError={onAuthError} list={list} index={open} descriptions={descriptions} playing={opened.playing} onIndex={(i) => show(list[i])}
                  onNewer={page > 0 && !turning ? () => turn("newer") : undefined} onOlder={page < pages - 1 && !turning ? () => turn("older") : undefined}
                  onClose={() => { setTurning(null); setOpened(null); }} selected={selection.has(list[open])} onSelect={(on) => selection.toggle(list[open], on)} />
      )}
    </section>
  );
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

function Shot({ session, picture: p, descriptions, selected, onOpen, onPlay, onSelect }: {
  session: Session; picture: Picture; descriptions: Descriptions; selected: boolean; onOpen: () => void; onPlay: () => void; onSelect: (on: boolean, range: boolean) => void;
}) {
  return (
    <li className={selected ? "selected" : ""}>
      <button className="shot" onClick={onOpen} aria-label={`Open: ${tagOf(p).text}, ${stamp(p.ts)}`}>
        <span className="shot-photo"><Photo src={p.thumb_url ? gatewayUrl(session, p.thumb_url) : null} /><Tag picture={p} /></span>
        <strong>{shortStamp(p.ts)}</strong>
        <span className="muted small">{details(p)}</span>
      </button>
      <Description id={p.alert_id} all={descriptions} />
      <div className="shot-over">
        <label className="pick" title="Select. With Shift: all up to here">
          <input type="checkbox" checked={selected} aria-label={`Select: ${tagOf(p).text}, ${stamp(p.ts)}`}
                 onChange={(e) => onSelect(e.target.checked, (e.nativeEvent as MouseEvent).shiftKey)} />
        </label>
        {clipOf(p) && <button className="shot-clip" onClick={onPlay} aria-label={`Play the clip of ${stamp(p.ts)}`}><Icon name="play" />Clip</button>}
      </div>
    </li>
  );
}

function Pager({ page, pages, onPage }: { page: number; pages: number; onPage: (page: number) => void }) {
  const first = page === 0, last = page >= pages - 1;
  return (
    <nav className="row pager" aria-label="Pages of pictures">
      <button className="ghost" disabled={first} onClick={() => onPage(0)}>First</button>
      <button className="ghost" disabled={first} onClick={() => onPage(page - 1)}>Newer</button>
      <span className="muted small" role="status">Page {page + 1} of {pages}</span>
      <button className="ghost" disabled={last} onClick={() => onPage(page + 1)}>Older</button>
      <button className="ghost" disabled={last} onClick={() => onPage(pages - 1)}>Last</button>
    </nav>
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

function SelectionBar({ session, onAuthError, pictures, onClear }: Access & { pictures: Picture[]; onClear: () => void }) {
  const { work, result, run, forget } = useFiles({ session, onAuthError });
  const [perPage, setPerPage] = useState<PerPage>(6);
  const n = pictures.length;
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
      <button disabled={n > MOST} onClick={() => run(pictures, download)}>{n === 1 ? "Download" : "Download ZIP"}</button>
      <span className="selection-pdf">
        <button disabled={n > MOST} onClick={() => run(pictures, (job) => makePdf(job, perPage))}>Create PDF</button>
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

/** The photo and, in its place, the clip of the movement. It comes straight from the media storage. */
function Shown({ session, picture: p, playing }: { session: Session; picture: Picture; playing: boolean }) {
  const clip = clipOf(p), photo = p.image_url ? gatewayUrl(session, p.image_url) : null;
  // The link that it started with: the list brings a new one every hour, which would start it again.
  const [source, setSource] = useState(playing && clip ? clip.url : null);
  const [failed, setFailed] = useState(false);
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => { video.current?.focus(); }, [source]); // so that the space bar and the arrow keys are for the clip
  if (source && !failed) {
    return <video ref={video} src={source} poster={photo ?? undefined} controls autoPlay playsInline onError={() => setFailed(true)}
                  aria-label={`Clip of the movement, ${stamp(p.ts)}`} />;
  }
  return (
    <div className="shown">
      <Photo src={photo} full />
      {clip && !failed && <button className="play" onClick={() => setSource(clip.url)} aria-label="Play the clip"><Icon name="play" /></button>}
      {failed && <span className="shown-note" role="alert">The clip cannot be played here. Download it instead.</span>}
    </div>
  );
}

function Lightbox({ session, onAuthError, list, index, descriptions, playing, onIndex, onNewer, onOlder, onClose, selected, onSelect }: Access & {
  list: Picture[]; index: number; descriptions: Descriptions; playing: boolean; onIndex: (i: number) => void; onNewer?: () => void; onOlder?: () => void; onClose: () => void; selected: boolean; onSelect: (on: boolean) => void;
}) {
  const p = list[index];
  const newer = index > 0 ? () => onIndex(index - 1) : onNewer, older = index < list.length - 1 ? () => onIndex(index + 1) : onOlder;
  const { work, result, run, forget } = useFiles({ session, onAuthError });
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (!playing) closeRef.current?.focus(); }, []); // a clip that plays has it
  useEffect(forget, [p.alert_id, forget]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.target instanceof HTMLVideoElement) return; // there they go back and forward in the clip
      if (e.key === "ArrowLeft") newer?.();
      if (e.key === "ArrowRight") older?.();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose, newer, older]);

  const clip = clipOf(p), note = clipNote(p);
  return (
    <div className="lightbox" role="dialog" aria-modal="true" aria-label={`${tagOf(p).text}, ${stamp(p.ts)}`}
         onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <figure>
        <Shown key={p.alert_id} session={session} picture={p} playing={playing} />
        <figcaption>
          <Tag picture={p} />
          <strong>{stamp(p.ts)}</strong>
          <span>{details(p)}</span>
          {note && <span>{note}</span>}
          <Description key={p.alert_id} id={p.alert_id} all={descriptions} open />
          {result?.bad && <span role="status">{result.text}</span>}
          <span className="nav">
            <label><input type="checkbox" checked={selected} onChange={(e) => onSelect(e.target.checked)} />Select</label>
            <button className="ghost" disabled={!!work} onClick={() => run([p], download)}>{work ? "Loading…" : clip ? "Download photo" : "Download"}</button>
            {clip && <a className="button ghost" href={clip.download}>Download clip</a>}
            <button className="ghost" disabled={!newer} onClick={newer} aria-label="Newer">←</button>
            <button className="ghost" disabled={!older} onClick={older} aria-label="Older">→</button>
            <button ref={closeRef} onClick={onClose}>Close</button>
          </span>
        </figcaption>
      </figure>
    </div>
  );
}
