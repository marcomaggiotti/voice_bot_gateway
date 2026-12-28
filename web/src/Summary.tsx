// What the descriptions of the photos of a period say together. An AI writes it when the user asks for it.
import { useEffect, useRef, useState } from "react";
import { ViewProps, href } from "./App";
import AlertDialog from "./AlertDialog";
import { zone } from "./AgentChat";
import { AuthError, DescribedPhoto, PhotoSummary, call, gatewayUrl } from "./api";
import { Period } from "./controls";
import { Photo } from "./Gallery";
import { shortStamp } from "./pictures";
import { withSensor } from "./sensors";

const DAY = 86400, LONGEST = 90 * DAY;
const two = (n: number) => String(n).padStart(2, "0");
/** As a date and time field writes it, in this browser's time zone. */
const field = (ts: number) => {
  const d = new Date(ts * 1000);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`;
};
const count = (n: number, one: string) => `${n.toLocaleString()} ${n === 1 ? one : `${one}s`}`;

export default function Summary({ session, onAuthError, devices }: ViewProps) {
  const cameras = withSensor(devices.data, "camera") ?? [];
  const [camera, setCamera] = useState("");
  const [hours, setHours] = useState(24); // 0: from and to count
  const [from, setFrom] = useState(""), [to, setTo] = useState("");
  const [result, setResult] = useState<PhotoSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const here = useRef(true);
  useEffect(() => { here.current = true; return () => { here.current = false; }; }, []);

  function choose(which: "from" | "to", value: string) {
    if (hours) { // the other end is the one that was chosen until now
      const now = Date.now() / 1000;
      setFrom(field(now - hours * 3600));
      setTo(field(now));
      setHours(0);
    }
    (which === "from" ? setFrom : setTo)(value);
  }
  const a = new Date(from).getTime() / 1000, b = new Date(to).getTime() / 1000;
  const wrong = hours ? null : !a || !b ? "Enter both dates and times." : a >= b ? "“To” must be after “From”." : b - a > LONGEST ? "At most 90 days." : null;

  async function ask() {
    const now = Math.ceil(Date.now() / 1000), [start, end] = hours ? [now - hours * 3600, now + 60] : [a, b];
    setBusy(true);
    setError(null);
    try {
      const r = await call<PhotoSummary>(session, "/v1/admin/photos/summary", { method: "POST", body: JSON.stringify({ start, end, tz: zone, device: camera || null }) });
      if (here.current) setResult(r);
    } catch (e) {
      if (e instanceof AuthError) onAuthError();
      else if (here.current) setError((e as Error).message);
    } finally {
      if (here.current) setBusy(false);
    }
  }

  return (
    <div className="stack">
      <section className="card panel">
        <h2>What did the cameras see?</h2>
        <div className="gallery-search">
          <div className="row">
            <Period hours={hours} onChange={setHours} />
            <label>From <input type="datetime-local" value={hours ? "" : from} onChange={(e) => choose("from", e.target.value)} /></label>
            <label>To <input type="datetime-local" value={hours ? "" : to} onChange={(e) => choose("to", e.target.value)} /></label>
            {cameras.length > 1 && (
              <select aria-label="Camera" value={camera} onChange={(e) => setCamera(e.target.value)}>
                <option value="">All cameras</option>
                {cameras.map((d) => <option key={d.name}>{d.name}</option>)}
              </select>
            )}
          </div>
        </div>
        {wrong && <p className="error small">{wrong}</p>}
        <div className="row pager-start">
          <button onClick={ask} disabled={busy || !!wrong}>{busy ? "Summarising…" : "Summarise the descriptions"}</button>
          {busy && <span className="muted small" role="status">It reads the description of each photo. With many photos this can take a minute.</span>}
        </div>
        {error && <p className="error" role="alert">{error}</p>}
        <p className="muted small">
          It uses the descriptions that your detection program wrote; photos that it has not processed are left out. The descriptions go to
          OpenAI with their time and camera, the photos do not.
        </p>
      </section>
      {result && <Result key={`${result.start}-${result.end}-${result.device}`} session={session} onAuthError={onAuthError} result={result} />}
    </div>
  );
}

function Result({ session, onAuthError, result: r }: Pick<ViewProps, "session" | "onAuthError"> & { result: PhotoSummary }) {
  const [open, setOpen] = useState<{ photos: DescribedPhoto[]; id: string } | null>(null);
  const newest = [...r.photos].reverse(), s = r.summary;
  return (
    <>
      {open && <AlertDialog session={session} onAuthError={onAuthError} alerts={open.photos} id={open.id} onOpen={(id) => setOpen({ ...open, id })} onClose={() => setOpen(null)} />}
      <section className="card panel summary">
        <h2>{s ? s.headline : "Nothing to summarise"}</h2>
        <p className="muted small">
          {shortStamp(r.start)} to {shortStamp(r.end)}{r.device && ` · ${r.device}`} · {count(r.pictures, "photo")}, {r.photos.length.toLocaleString()} with a description
          {r.looked < r.pictures && ` (of the newest ${r.looked.toLocaleString()})`}{r.unreadable > 0 && ` · ${r.unreadable} could not be read`}
        </p>
        {!s && (
          <p>{r.pictures ? <>None of these photos has a description yet. Process them with the detection program on your PC, or see them in the <a href={href("Camera", r.device)}>gallery</a>.</>
            : "There are no photos in this period."}</p>
        )}
        {s && <p>{s.summary}</p>}
        {s && s.moments.length > 0 && (
          <ul className="agent-findings">
            {s.moments.map((m, i) => (
              <li key={i}>
                <strong>{m.title}</strong>
                <div className="small">{m.text}</div>
                {m.photos.length > 0 && (
                  <div className="finding-photos">
                    {m.photos.map((p) => (
                      <button key={p.id} aria-haspopup="dialog" aria-label={`Open: ${p.title}, ${shortStamp(p.ts)}`} onClick={() => setOpen({ photos: m.photos, id: p.id })}>
                        <Photo src={p.thumb_url ? gatewayUrl(session, p.thumb_url) : null} /><span className="muted small">{shortStamp(p.ts)}</span>
                      </button>
                    ))}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        {s && s.unusual.length > 0 && <div className="setting"><span className="label">Unusual</span><ul className="advice">{s.unusual.map((u, i) => <li key={i}>{u}</li>)}</ul></div>}
        {s && <p className="muted small">Written by AI from the descriptions, which can be wrong.</p>}
        {newest.length > 0 && (
          <details>
            <summary className="small">All {count(newest.length, "description")}</summary>
            <ul className="described">
              {newest.map((p) => (
                <li key={p.id}>
                  <button aria-haspopup="dialog" onClick={() => setOpen({ photos: newest, id: p.id })}>{shortStamp(p.ts)}</button>{" "}
                  <span className="muted small">{p.title} · {p.device}</span>
                  <div className="small">{p.description}</div>
                </li>
              ))}
            </ul>
          </details>
        )}
      </section>
    </>
  );
}
