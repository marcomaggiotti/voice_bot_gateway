// How often the cat moved, when, and its rush hours: from the movement photos in which the detection program found a cat.
import { useCallback, useEffect, useRef, useState } from "react";
import { zone } from "./AgentChat";
import { ViewProps } from "./App";
import { AuthError, CatData, HomeAlert, call, gatewayUrl } from "./api";
import { Columns } from "./Columns";
import { Choice } from "./controls";
import { Photo } from "./Gallery";
import { useKept } from "./kept";
import { inGallery, shortStamp } from "./pictures";
import { withSensor } from "./sensors";

const PERIODS = [{ value: 1, label: "Today" }, { value: 7, label: "7 days" }, { value: 30, label: "30 days" }, { value: 90, label: "90 days" }];
const NEWEST = 6, SHOWN_DAYS = 7;
const CAT = [{ name: "Cat", color: "var(--series-1)" }];
const times = (n: number) => `${n.toLocaleString()} ${n === 1 ? "time" : "times"}`;
const photos = (n: number) => `${n.toLocaleString()} ${n === 1 ? "photo" : "photos"}`;
const hour = (h: number) => `${String(h).padStart(2, "0")}:00`;
const span = (h: number) => `${hour(h)} to ${hour((h + 1) % 24)}`;
const dayName = (day: string) => new Date(`${day}T12:00`).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
const axisDay = (day: string) => new Date(`${day}T12:00`).toLocaleDateString(undefined, { day: "numeric", month: "short" });
const clock = (ts: number) => new Date(ts * 1000).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
const two = (n: number) => String(n).padStart(2, "0");
const dayOf = (ts: number) => { const d = new Date(ts * 1000); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`; };
/** Whole days, today included. */
const since = (days: number) => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate() - days + 1).getTime() / 1000; };

export default function Cat({ session, onAuthError, devices }: ViewProps) {
  const cameras = withSensor(devices.data, "camera") ?? [];
  const [days, setDays] = useKept("cat days", 7);
  const [camera, setCamera] = useKept("cat camera", "");
  const [kept, setKept] = useKept<{ of: string; data: CatData } | null>("cat", null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const of = `${days} ${camera}`, last = useRef(0);

  const load = useCallback(async () => {
    const mine = ++last.current;
    setBusy(true);
    setError(null);
    try {
      const q = new URLSearchParams({ start: String(since(days)), end: String(Math.ceil(Date.now() / 1000) + 1), tz: zone, ...(camera && { device: camera }) });
      const data = await call<CatData>(session, `/v1/admin/cat?${q}`);
      if (mine === last.current) setKept({ of, data });
    } catch (e) {
      if (e instanceof AuthError) onAuthError();
      else if (mine === last.current) setError((e as Error).message);
    } finally {
      if (mine === last.current) setBusy(false);
    }
  }, [session, days, camera, of, setKept, onAuthError]);
  const wanted = kept?.of !== of;
  useEffect(() => { if (wanted) load(); }, [wanted, load]);
  useEffect(() => () => { last.current++; }, []); // an answer after leaving the page is dropped

  return (
    <div className="stack">
      <section className="card panel">
        <h2>When does the cat move?</h2>
        <div className="row cat-choices">
          <Choice options={PERIODS} value={days} onChange={setDays} />
          {cameras.length > 1 && (
            <select aria-label="Camera" value={camera} onChange={(e) => setCamera(e.target.value)}>
              <option value="">All cameras</option>
              {cameras.map((d) => <option key={d.name}>{d.name}</option>)}
            </select>
          )}
          <button className="ghost" onClick={load} disabled={busy}>{busy ? "Counting…" : "Count again"}</button>
        </div>
        {error && <p className="error" role="alert">{error}</p>}
        {busy && !kept && <p className="muted" role="status">It reads what was found in each photo. With many photos this can take a minute.</p>}
      </section>
      {kept && <div className={wanted ? "stack refreshing" : "stack"}><Result session={session} d={kept.data} /></div>}
    </div>
  );
}

function Result({ session, d }: Pick<ViewProps, "session"> & { d: CatData }) {
  const open = d.photos - d.checked, blank = d.days.filter((x) => !x.checked).length;
  const newest = [...d.seen].reverse();
  return (
    <>
      {open > 0 && (
        <section className="card panel" role="note">
          <strong>{d.checked ? `${photos(open)} of ${d.photos.toLocaleString()} not checked for a cat` : "No movement photo is checked for a cat yet"}</strong>
          <p className="small">
            The cat can be in them too, so the real numbers can be higher. To count them, select them in the gallery of your detection program
            (<code>detect-local web</code> on your PC), choose <strong>Process</strong>, and then <strong>Count again</strong> here.
            {d.looked < d.photos && ` Only the newest ${d.looked.toLocaleString()} were looked at: choose a shorter period.`}
            {d.unreadable > 0 && ` The result of ${photos(d.unreadable)} could not be read.`}
          </p>
        </section>
      )}
      {!d.photos && <section className="card"><p className="muted">The camera saw no movement in this period.</p></section>}
      {d.checked > 0 && (
        <>
          <Tiles d={d} />
          {d.total > 0 && (
            <>
              {d.days.length > 1 && (
                <section className="card">
                  <h2>Per day</h2>
                  <Columns series={CAT} label="How often the cat moved, by day"
                           rows={d.days.map((x, i) => ({ id: i, axis: axisDay(x.day), values: [x.cat], name: `${dayName(x.day)}${x.checked ? "" : ", no photo checked"}` }))} />
                  {blank > 0 && <p className="muted small">{blank} {blank === 1 ? "day has" : "days have"} no checked photo: empty here does not mean that the cat did not move.</p>}
                </section>
              )}
              <section className="card">
                <h2>Rush hours</h2>
                <Columns series={CAT} label="How often the cat moved, by hour of the day"
                         rows={d.hours.map((x, h) => ({ id: h, name: span(h), axis: hour(h), values: [x.cat] }))} />
                <p className="muted small">{d.rush_hours.length ? `All days together. Busiest: ${d.rush_hours.map((h) => `${span(h)} (${times(d.hours[h].cat)})`).join(", ")}.`
                  : "All days together. Too few times yet to name rush hours."}</p>
              </section>
            </>
          )}
          {newest.length > 0 && (
            <section className="card panel">
              <h2>Last seen</h2>
              <div className="finding-photos">
                {newest.slice(0, NEWEST).map((p) => (
                  <a key={p.id} href={inGallery(p.device, p.alert_id)} aria-label={`Open in the gallery: cat, ${shortStamp(p.ts)}`}>
                    <Photo src={p.thumb_url ? gatewayUrl(session, p.thumb_url) : null} /><span className="muted small">{shortStamp(p.ts)}</span>
                  </a>
                ))}
              </div>
            </section>
          )}
          <Days d={d} />
        </>
      )}
      {d.perhaps.length > 0 && (
        <details className="card">
          <summary>{photos(d.perhaps.length)} not counted: a cat is in the text, but was not recognised</summary>
          <div>
            <p className="muted small">The text can also say that there is no cat. Look at them yourself:</p>
            <Times of={d.perhaps} withDay />
          </div>
        </details>
      )}
      <p className="muted small">
        One time is one movement photo with a cat in it. The camera takes at most one in the minutes that you set on its page (10 at first), so
        several movements close together count once. A sleeping cat also counts when something else moved. At night a cat is
        easily missed, or taken for another animal.
      </p>
    </>
  );
}

function Tiles({ d }: { d: CatData }) {
  const rush = d.rush_hours[0], best = d.busiest_day, today = d.days[d.days.length - 1];
  const tiles: [string, string, string][] = [
    ["Today", today.checked ? times(today.cat) : "—", today.checked ? `in ${photos(today.checked)} checked` : today.photos ? "no photo checked yet" : "no movement photo yet"],
    ...(d.days.length > 1 ? [
      ["In this period", times(d.total), `in ${photos(d.checked)} checked`],
      ["Average per day", d.per_day == null ? "—" : d.per_day.toLocaleString(), "over the days with checked photos"],
      ["Busiest day", best ? axisDay(best.day) : "—", best ? times(best.cat) : "no cat seen"]] as [string, string, string][] : []),
    ["Busiest hour", rush == null ? "—" : hour(rush), rush == null ? "too few times yet" : `${times(d.hours[rush].cat)} until ${hour((rush + 1) % 24)}`],
  ];
  return (
    <div className="tiles">
      {tiles.map(([name, value, note]) => (
        <div className="tile" key={name}><div className="tile-label">{name}</div><div className="tile-value">{value}</div><div className="muted small">{note}</div></div>
      ))}
    </div>
  );
}

/** Every day with the times, each a link to its photo. It is also the table of the chart. */
function Days({ d }: { d: CatData }) {
  const [all, setAll] = useState(false);
  const days = [...d.days].reverse(), of = group(d.seen);
  return (
    <section className="card">
      <h2>All times</h2>
      <div className="table-scroll">
        <table className="cat-days">
          <thead><tr><th>Day</th><th className="num">Cat</th><th className="num">Checked</th><th>Times</th></tr></thead>
          <tbody>
            {(all ? days : days.slice(0, SHOWN_DAYS)).map((x) => (
              <tr key={x.day}>
                <td>{dayName(x.day)}</td><td className="num">{x.checked ? x.cat : "—"}</td><td className="num">{x.checked} of {x.photos}</td>
                <td><Times of={of.get(x.day) ?? []} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {days.length > SHOWN_DAYS && <button className="ghost" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${days.length} days`}</button>}
    </section>
  );
}

function group(rows: HomeAlert[]) {
  const days = new Map<string, HomeAlert[]>();
  for (const p of rows) days.set(dayOf(p.ts), [...(days.get(dayOf(p.ts)) ?? []), p]);
  return days;
}

const Times = ({ of, withDay }: { of: HomeAlert[]; withDay?: boolean }) => (
  <span className="cat-times">
    {of.map((p) => <a key={p.id} href={inGallery(p.device, p.alert_id)}>{withDay ? shortStamp(p.ts) : clock(p.ts)}</a>)}
  </span>
);
