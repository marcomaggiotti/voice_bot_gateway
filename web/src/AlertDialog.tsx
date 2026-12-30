// One alert: its photo with the objects that were found in it, and all that is known about that moment.
import { ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Access, href } from "./App";
import { AlertDetails, Detection, HomeAlert, Part, PhotoResult, gatewayUrl } from "./api";
import { duration, usePoll } from "./hooks";
import CheckMovement from "./CheckMovement";
import Icon from "./Icon";
import { nameOf, shortStamp } from "./pictures";
import Sparkline from "./Sparkline";

export const PAGE_OF = { movement: "Camera", combined: "Camera", air: "Air", sensor: "Air", device: "Devices", network: "Network" } as const;

export function lasted({ active, ts, end }: HomeAlert): string {
  const until = active ? Date.now() / 1000 : end;
  return until && until > ts ? duration((until - ts) / 60) : "";
}

export function AlertBadge({ alert: a }: { alert: HomeAlert }) {
  if (a.active) return <span className={`badge sev ${a.level}`}>going on</span>;
  return a.level !== "info" && a.kind === "network" ? <span className={`badge sev ${a.level}`}>{a.level}</span> : null;
}

/** What kind of alert it is, in words. */
export const KindTag = ({ alert: a }: { alert: Pick<HomeAlert, "title" | "level" | "code"> }) =>
  a.code ? <span className={`badge sev ${a.level === "info" ? "" : a.level}`}>{a.title}</span> : null; // without a code, the title is the name

export type Clip = { url: string; download: string };

/** Without `onNewer` or `onOlder` there is none in that direction. `photo`: what the gallery knows about it. */
export default function AlertDialog({ session, onAuthError, alert, position, onNewer, onOlder, onClose, photo }: Access & {
  alert: HomeAlert; position?: string; onNewer?: () => void; onOlder?: () => void; onClose: () => void;
  photo?: { clip: Clip | null; note: string; playing: boolean; actions: ReactNode };
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => { dialog.current?.showModal(); }, []); // before a clip in it takes the focus
  useLayoutEffect(() => { // at once, so that no key is lost right after a picture appears
    const key = (e: KeyboardEvent) => { // not on the dialog: a button that gets disabled loses the focus
      if (e.target instanceof HTMLVideoElement || (e.target instanceof Element && e.target.closest(".spark"))) return; // there the arrows have another use
      if (e.key === "ArrowLeft") onNewer?.();
      if (e.key === "ArrowRight") onOlder?.();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onNewer, onOlder]);
  const query = new URLSearchParams({ device: alert.device, alert_id: alert.alert_id });
  const { data, error, stale } = usePoll<AlertDetails>(session, `/v1/admin/alerts/details?${query}`, alert.active ? 60_000 : 0, onAuthError);
  const details = stale ? null : data;

  return (
    <dialog ref={dialog} className={alert.image_url ? "alert-dialog" : "alert-dialog no-photo"} aria-label={`${nameOf(alert)}, ${alert.title}`} onClose={onClose}
            onMouseDown={(e) => { if (e.target === dialog.current) dialog.current.close(); }}>
      <header>
        <h2><span className="alert-name">{nameOf(alert)}</span> <KindTag alert={alert} /> <AlertBadge alert={alert} />{position && <span className="muted small"> {position}</span>}</h2>
        <button className="ghost" disabled={!onNewer} onClick={onNewer} aria-label="Newer">←</button>
        <button className="ghost" disabled={!onOlder} onClick={onOlder} aria-label="Older">→</button>
        <button onClick={() => dialog.current?.close()}>Close</button>
      </header>
      <div className="alert-body">
        {alert.image_url && <PhotoOf key={alert.id} src={gatewayUrl(session, alert.image_url)} details={details} waiting={!details && !error} {...photo} />}
        <div className="alert-about" aria-busy={!details && !error}>
          <When alert={alert} details={details} />
          {alert.kind === "movement" && <CheckMovement key={alert.id} session={session} onAuthError={onAuthError} device={alert.device} alertId={alert.alert_id} />}
          {error && !details && <p className="error" role="alert">{error}</p>}
          {!details && !error && <p className="muted small" role="status">Reading the photo's description, the air and the weather…</p>}
          {details && (
            <>
              {alert.image_url && <InThePhoto part={details.photo} />}
              <Dust details={details} />
              <Outside part={details.weather} />
            </>
          )}
        </div>
      </div>
    </dialog>
  );
}

// ------------------------------------------------------------------------------ the photo

const COLOURS: Record<Detection["category"], string> = { person: "#c62828", pet: "#1b7a3a", other: "#1f63b0" }; // white text is readable on each
const percent = (part: number) => `${part * 100}%`;
const sure = (d: { confidence: number }) => `${Math.round(d.confidence * 100)}%`;

function PhotoOf({ src, details, waiting, clip, note, playing: from, actions }: {
  src: string; details: AlertDetails | null; waiting: boolean; clip?: Clip | null; note?: string; playing?: boolean; actions?: ReactNode;
}) {
  const [playing, setPlaying] = useState<string | null>(from && clip ? clip.url : null); // the link that it started with: a later one would start it again
  const [clipFailed, setClipFailed] = useState(false);
  const [marked, setMarked] = useState(true);
  const result = details?.photo.data;
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => { video.current?.focus(); }, [playing]); // so that the space bar and the arrow keys are for the clip
  return (
    <div className="alert-photo">
      {playing && !clipFailed
        ? <video ref={video} src={playing} controls autoPlay playsInline onError={() => setClipFailed(true)} aria-label="Clip of the movement" />
        : (
          <Turned src={src} result={result ?? null} marked={marked} waiting={waiting}>
            {clip && !clipFailed && <button className="play" onClick={() => setPlaying(clip.url)} aria-label="Play the clip"><Icon name="play" /></button>}
          </Turned>
        )}
      <div className="row pager-start">
        {!!result?.detections.length && !playing && (
          <label><input type="checkbox" checked={marked} onChange={(e) => setMarked(e.target.checked)} />Show the objects</label>
        )}
        {actions}
        {clip && <a className="button ghost" href={clip.download}>Download clip</a>}
        {playing && !clipFailed && <button className="ghost" onClick={() => setPlaying(null)}>Show the photo</button>}
        {clipFailed && <span className="small" role="alert">The clip cannot be played here. Download it instead.</span>}
        {note && <span className="muted small">{note}</span>}
        <a className="small" href={src} target="_blank" rel="noopener">Open the photo alone</a>
      </div>
    </div>
  );
}

/** Upright, as the detection program saw it: the outlines only fit then. */
function Turned({ src, result, marked, waiting, children }: { src: string; result: PhotoResult | null; marked: boolean; waiting: boolean; children: ReactNode }) {
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [failed, setFailed] = useState(false);
  if (failed) return <span className="nophoto">Photo not uploaded yet</span>;
  const { w, h } = size ?? { w: 4, h: 3 }, rotate = result?.rotate ?? 0, sideways = rotate % 180 !== 0;
  const ratio = sideways ? h / w : w / h;
  return (
    <div className={waiting || !size ? "photo-frame waiting" : "photo-frame"} style={{ aspectRatio: ratio, width: `min(100%, ${72 * ratio}vh)` }}>
      <img src={src} alt={result?.description || "Photo of the alert"} onError={() => setFailed(true)}
           onLoad={(e) => setSize({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
           style={{ width: sideways ? percent(w / h) : "100%", height: sideways ? percent(h / w) : "100%", transform: `translate(-50%, -50%) rotate(${rotate}deg)` }} />
      {marked && size && result && <Objects found={result.detections} />}
      {children}
    </div>
  );
}

function Objects({ found }: { found: Detection[] }) {
  return (
    <>
      <svg viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">
        {found.map(({ category, box: [l, t, r, b], outline }, i) => (
          <polygon key={i} points={(outline.length ? outline : [[l, t], [r, t], [r, b], [l, b]]).map((p) => p.join()).join(" ")}
                   stroke={COLOURS[category]} fill={COLOURS[category]} fillOpacity={outline.length ? .3 : 0} />
        ))}
      </svg>
      {found.map((d, i) => { // to the left of the box's right side when there is little room on its right
        const [l, t, r] = d.box, late = l > .7;
        return <span key={i} className={late ? "photo-label left" : "photo-label"} aria-hidden="true"
                     style={{ left: percent(late ? r : l), top: percent(Math.min(t, .95)), background: COLOURS[d.category] }}>{d.label} {sure(d)}</span>;
      })}
    </>
  );
}

// ------------------------------------------------------------------------ what is known

/** [name, value]; one without a value is left out. */
function Facts({ rows }: { rows: [string, ReactNode][] }) {
  const known = rows.filter(([, value]) => value != null && value !== "" && value !== false);
  return known.length ? <dl>{known.map(([name, value]) => <div key={name} style={{ display: "contents" }}><dt>{name}</dt><dd>{value}</dd></div>)}</dl> : null;
}
const unit = (value: number | null | undefined, name: string, digits = 1) => value == null ? null : `${value.toFixed(digits)}\u00a0${name}`;
const clock = (ts: number) => new Date(ts * 1000).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });

function When({ alert: a, details: d }: { alert: HomeAlert; details: AlertDetails | null }) {
  const long = lasted(a);
  return (
    <section>
      <h3>Alert <span className="alert-name">{nameOf(a)}</span></h3>
      <Facts rows={[
        ["Time", new Date(a.ts * 1000).toLocaleString(undefined, { dateStyle: "full", timeStyle: "medium" })],
        [a.active ? "Going on for" : "Lasted", long && (a.end && !a.active ? `${long}, until ${shortStamp(a.end)}` : long)],
        ["Device", <a href={href(a.kind === "movement" || a.kind === "combined" ? "Devices" : PAGE_OF[a.kind], a.device)}>{a.device}</a>],
        ["What", a.detail],
        ["Highest at", d?.peak_ts ? shortStamp(d.peak_ts) : null],
        ["Clip", d?.clip_url && d.duration ? `${Math.round(d.duration)} s` : null],
      ]} />
    </section>
  );
}

function InThePhoto({ part: { data: r, error } }: { part: Part<PhotoResult> }) {
  if (!r) {
    return (
      <section>
        <h3>In the photo</h3>
        <p className={error ? "error small" : "muted small"}>
          {error ? `No description: ${error}.` : "Not described yet. Process this photo in the gallery of the detection program on your PC (detect-local web); its description then shows here."}
        </p>
      </section>
    );
  }
  const missing = r.wish.objects.filter((name) => !r.detections.some((d) => d.label.toLowerCase() === name.toLowerCase()));
  return (
    <section>
      <h3>In the photo</h3>
      {r.finding && <p className="answer">{r.finding}</p>}
      {r.description && <p>{r.description}</p>}
      <Facts rows={[
        ["Objects", r.detections.length + missing.length ? (
          <ul>
            {r.detections.map((d, i) => <li key={i}><span className="swatch" style={{ background: COLOURS[d.category] }} />{d.label} <span className="muted">{sure(d)} sure</span></li>)}
            {missing.map((name) => <li key={name} className="muted">{name}: not found</li>)}
          </ul>
        ) : "None found"],
        ["Action", r.action && <>{r.action} <span className="muted">(chosen, not carried out)</span></>],
        ["Why", r.reason],
        ["Your prompt", r.wish.instructions],
        ["Asked to outline", r.wish.objects.join(", ")],
        ["Processed", r.processed && <>{shortStamp(new Date(r.processed).getTime() / 1000)}<br /><span className="muted small">{[r.detector, r.vision, r.wish.closely && "closer look"].filter(Boolean).join(", ")}</span></>],
      ]} />
    </section>
  );
}

const PM = { pm25: "PM2.5", pm10: "PM10" } as const;

function Dust({ details: { air: { data, error }, room, metric } }: { details: AlertDetails }) {
  const shown = metric ?? "pm25", at = data?.at, r = room.data;
  return (
    <section>
      <h3>Inside{at ? `, at ${clock(at.ts)}` : ""}</h3>
      {error && <p className="error small">Fine dust: {error}.</p>}
      {!error && !at && <p className="muted small">This device has no fine dust reading of that moment.</p>}
      <Facts rows={[
        ["PM2.5", unit(at?.pm25, "µg/m³")], ["PM10", unit(at?.pm10, "µg/m³")],
        ["Temperature", unit(r?.temperature, "°C")], ["Humidity", unit(r?.humidity, "%", 0)], ["Air pressure", unit(r?.pressure, "hPa", 0)],
      ]} />
      {data && data.points.length > 1 && (
        <>
          <Sparkline points={data.points.map((p) => ({ ts: p.ts, value: p[shown] }))} since={data.since} until={data.until} unit="µg/m³" label={`${PM[shown]} around the alert`} />
          <p className="muted small">{PM[shown]} from {shortStamp(data.since)} to {data.until - data.since < 43200 ? clock(data.until) : shortStamp(data.until)}, highest {unit(data.highest[shown], "µg/m³")}</p>
        </>
      )}
    </section>
  );
}

function Outside({ part: { data: w, error } }: { part: AlertDetails["weather"] }) {
  return (
    <section>
      <h3>Weather outside{w ? `, ${w.town}, ${clock(w.ts)} to ${clock(w.ts + 3600)}` : ""}</h3>
      {w ? (
        <>
          <Facts rows={[
            ["Temperature", unit(w.temperature, "°C")], ["Humidity", unit(w.humidity, "%", 0)], ["Rain", unit(w.rain, "mm")], ["Wind", unit(w.wind, "km/h", 0)],
            ["Air pressure", unit(w.pressure, "hPa", 0)], ["PM2.5", unit(w.pm25, "µg/m³")], ["PM10", unit(w.pm10, "µg/m³")],
          ]} />
          <p className="muted small">From the weather models of <a href="https://open-meteo.com/" target="_blank" rel="noopener">Open-Meteo</a>, not measured at your home.</p>
        </>
      ) : <p className="muted small">{error ? `Not known: ${error}.` : "Not known for that hour."}</p>}
    </section>
  );
}
