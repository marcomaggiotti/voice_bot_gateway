// The camera's pictures in one gallery, whatever they were taken for: a tag says why. They can be filtered,
// and selected to download them or to put them in a PDF. Each has an address (#camera/<device>/<alert id>): every
// photo elsewhere in the dashboard leads to it, and the arrows of the large view go on from there.
import { useCallback, useEffect, useRef, useState } from "react";
import { Access, href } from "./App";
import AlertDialog, { Clip } from "./AlertDialog";
import { AuthError, Picture, PicturePage, PictureTag, Session, call, gatewayUrl } from "./api";
import Description, { Descriptions, useDescriptions } from "./Description";
import Icon from "./Icon";
import { Choice, PERIODS, Period, periodText } from "./controls";
import { usePoll } from "./hooks";
import type { PerPage } from "./pdf";
import { Job, Saved, TAGS, alertOf, clipNote, details, download, inGallery, makePdf, pictureName, shortStamp, stamp, tagOf } from "./pictures";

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
const dayOf = (ts: number) => {
  const d = new Date(ts * 1000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const today = () => dayOf(Date.now() / 1000);
const dayName = (day: string) => new Date(midnight(day) * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
const count = (n: number) => `${n.toLocaleString()} ${n === 1 ? "picture" : "pictures"}`;
/** Where the clip of a movement is, if it can be played here. */
const clipOf = (p: Picture): Clip | null => p.tag === "movement" && p.clip_url ? { url: p.clip_url, download: p.clip_download_url ?? p.clip_url } : null;

const queryOf = ({ tag, hours, from, to }: Search) =>
  `${from ? `start=${midnight(from)}&end=${midnight(to || from, 1)}` : `hours=${hours}`}${tag ? `&tag=${tag}` : ""}`;
/** All pictures from then until now. */
const since = (ts: number): Search => {
  const period = PERIODS.find((p) => p.hours >= 168 && ts > Date.now() / 1000 - p.hours * 3600);
  return { tag: null, hours: period?.hours ?? 168, from: period ? "" : dayOf(ts), to: period ? "" : today() };
};

/** `picture`: the one that the address names. */
export default function Gallery({ session, onAuthError, picture }: Access & { picture: string | null }) {
  const [search, setSearch] = useState<Search>({ tag: null, hours: 168, from: "", to: "" });
  const [page, setPage] = useState(0);
  const { tag, hours, from, to } = search;
  const last = to || from;
  const typing = [from, to].some((d) => d && d < "2020"); // the year is half typed
  const badDates = typing || (!!from && last < from);
  const [sought, setSought] = useState(picture); // its page is being looked for
  const query = `/v1/admin/sentinel/pictures?${queryOf(search)}`;
  const { data, error, stale } = usePoll<PicturePage>(session, badDates || sought ? null : `${query}&limit=${PAGE_SIZE}&offset=${page * PAGE_SIZE}`, 30_000, onAuthError);
  const list = data?.pictures ?? [], counts = data?.counts;
  const all = counts && Object.values(counts).reduce((a, b) => a + b, 0);
  const total = (tag ? counts?.[tag] : all) ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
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
    find(session, sought, search).then((found) => {
      if (left) return;
      if (found) {
        setSearch(found.search);
        setPage(Math.floor(found.newer / PAGE_SIZE));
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
  useEffect(() => { history.replaceState(null, "", named ? inGallery(session.device, named) : href("Camera", session.device)); }, [named, session.device]);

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
      {sought && !opened && <p className="muted" role="status">Looking for the picture…</p>}
      {missing && <p className="error" role="alert">{missing}</p>}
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
      {opened && shown && (
        <AlertDialog session={session} onAuthError={onAuthError} alert={alertOf(shown, session.device ?? "")} onNewer={newer} onOlder={older} onClose={close}
                     position={open >= 0 && !stale ? `${page * PAGE_SIZE + open + 1} of ${total}` : undefined}
                     photo={{ clip: clipOf(shown), note: clipNote(shown), playing: opened.playing, actions: (
                       <Actions session={session} onAuthError={onAuthError} picture={shown} selected={selection.has(shown)} onSelect={(on) => selection.toggle(shown, on)} />
                     ) }} />
      )}
    </section>
  );
}

/** On which page of the gallery a picture is: with the search of now, or if it is not in that, among all since then. */
async function find(session: Session, id: string, search: Search): Promise<{ search: Search; newer: number } | null> {
  const place = (s: Search) => call<{ ts: number; newer: number | null }>(session, `/v1/admin/sentinel/pictures/${encodeURIComponent(id)}/place?${queryOf(s)}`);
  try {
    const { ts, newer } = await place(search);
    if (newer != null) return { search, newer };
    const wider = since(ts), there = await place(wider);
    return there.newer == null ? null : { search: wider, newer: there.newer };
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

function Shot({ session, picture: p, descriptions, selected, onOpen, onPlay, onSelect }: {
  session: Session; picture: Picture; descriptions: Descriptions; selected: boolean; onOpen: () => void; onPlay: () => void; onSelect: (on: boolean, range: boolean) => void;
}) {
  return (
    <li className={selected ? "selected" : ""}>
      <button className="shot" id={`picture-${p.alert_id}`} onClick={onOpen} aria-label={`Open: ${pictureName(p)}, ${tagOf(p).text}`}>
        <span className="shot-photo"><Photo src={p.thumb_url ? gatewayUrl(session, p.thumb_url) : null} /><Tag picture={p} /></span>
        <strong className="alert-name">{pictureName(p)}</strong>
        <span className="muted small">{shortStamp(p.ts)} · {details(p)}</span>
      </button>
      <Description id={p.alert_id} all={descriptions} />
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

/** What the large view offers beside the photo. */
function Actions({ session, onAuthError, picture: p, selected, onSelect }: Access & { picture: Picture; selected: boolean; onSelect: (on: boolean) => void }) {
  const { work, result, run, forget } = useFiles({ session, onAuthError });
  useEffect(forget, [p.alert_id, forget]);
  return (
    <>
      <label><input type="checkbox" checked={selected} onChange={(e) => onSelect(e.target.checked)} />Select</label>
      <button className="ghost" disabled={!!work} onClick={() => run([p], download)}>{work ? "Loading…" : "Download photo"}</button>
      {result?.bad && <span className="error small" role="status">{result.text}</span>}
    </>
  );
}
