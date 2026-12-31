import { useCallback, useState } from "react";
import { Access, ViewProps, href } from "./App";
import { PeakCard, peakText, usePhotosAhead } from "./AirPeaks";
import {
  Air as AirData, AirPeak, AirPoint, AuthError, Metric, PiAgent, PiHealth, PmAlarm, Sentinel, SentinelSettings, SensorAlert, Session,
  gatewayUrl, noReport, saveSentinelSettings,
} from "./api";
import { NO_DATES } from "./controls";
import { Photo } from "./Gallery";
import { ago, duration, usePoll } from "./hooks";
import { keep, useKept } from "./kept";
import Pager from "./Pager";
import { inGallery, nameOf, shortStamp, stamp } from "./pictures";
import { FeatureName, sendsAlerts } from "./sensors";

const RANGES = [
  { hours: 6, label: "6 h" }, { hours: 24, label: "24 h" }, { hours: 168, label: "7 days" }, { hours: 720, label: "30 days" },
];
const MAX_RANGE_DAYS = 31;
const PEAK_FROM = 25; // µg/m³, as on a Pi where nobody chose another limit
const NAMES: Record<Metric, string> = { pm25: "PM2.5", pm10: "PM10" };

type Range = { kind: "preset"; hours: number } | { kind: "custom"; start: number; end: number };
type ValueFilter = { metric: Metric; min: number | null; max: number | null };

/** "YYYY-MM-DDTHH:MM" in local time, the format of <input type="datetime-local">. */
function localInput(ts: number): string {
  const d = new Date(ts * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
const shortDate = (ts: number) => new Date(ts * 1000).toLocaleString(undefined,
  { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

function filterText(f: ValueFilter): string {
  const name = NAMES[f.metric];
  if (f.min != null && f.max != null) return `${name} ${fmt(f.min)}–${fmt(f.max)} µg/m³`;
  if (f.min != null) return `${name} ≥ ${fmt(f.min)} µg/m³`;
  return `${name} ≤ ${fmt(f.max)} µg/m³`;
}
const parseNumber = (text: string): number | null => (text.trim() === "" ? null : Number(text));
const WHO = { pm25: 15, pm10: 45 }; // WHO 24-hour guidelines, µg/m³
const SERIES = [
  { key: "pm25", name: "PM2.5", color: "var(--series-1)" },
  { key: "pm10", name: "PM10", color: "var(--series-2)" },
] as const;

const fmt = (v: number | null | undefined) => (v == null ? "—" : v.toFixed(1));

/** European Air Quality Index bands, simplified to four states. */
export function level(key: "pm25" | "pm10", v: number | null | undefined) {
  if (v == null) return null;
  const [good, moderate, poor] = key === "pm25" ? [10, 25, 50] : [20, 50, 100];
  if (v <= good) return { label: "Good", cls: "good" };
  if (v <= moderate) return { label: "Moderate", cls: "medium" };
  if (v <= poor) return { label: "Poor", cls: "high" };
  return { label: "Very poor", cls: "critical" };
}

export default function Air({ session, onAuthError }: ViewProps) {
  const [range, setRange] = useKept<Range>(`air range ${session.device}`, { kind: "preset", hours: 24 });
  const [filter, setFilter] = useState<ValueFilter | null>(null);
  const params = new URLSearchParams();
  if (range.kind === "preset") params.set("hours", String(range.hours));
  else { params.set("start", String(range.start)); params.set("end", String(range.end)); }
  const during = params.toString(); // without the filter: the peaks do not depend on it
  if (filter) {
    params.set("metric", filter.metric);
    if (filter.min != null) params.set("min", String(filter.min));
    if (filter.max != null) params.set("max", String(filter.max));
  }
  const air = usePoll<AirData>(session, `/v1/air?${params}`, range.kind === "preset" ? 60000 : 0, onAuthError);
  const pi = usePoll<Sentinel>(session, "/v1/admin/sentinel", 60000, onAuthError);
  const settings = usePoll<SentinelSettings>(session, "/v1/admin/sentinel/settings", 30000, onAuthError);
  const effective = { ...(settings.data?.settings ?? {}), ...(settings.data?.pending ?? {}) };
  const alarms = { pm25: effective.pm25_alarm ?? null, pm10: effective.pm10_alarm ?? null };
  const photosFrom = settings.data ? effective.pm_photo : undefined, marksFrom = photosFrom ?? PEAK_FROM;
  const peaks = usePoll<{ peaks: AirPeak[] }>(session, settings.data || settings.error ? `/v1/admin/air/peaks?over=${marksFrom}&${during}` : null,
                                              range.kind === "preset" ? 60000 : 0, onAuthError);
  const marked = peaks.stale || air.stale ? [] : peaks.data?.peaks ?? [];
  usePhotosAhead({ session, onAuthError }, marked);
  const d = air.data;
  const rangeLabel = range.kind === "preset" ? RANGES.find((r) => r.hours === range.hours)!.label
    : `${shortDate(range.start)} – ${shortDate(range.end)}`;

  return (
    <div className="stack">
      <PiStatus data={pi.data} error={pi.error} />
      <Filters range={range} onRange={setRange} filter={filter} onFilter={setFilter} />
      {air.error && <p className="error">{air.error}</p>}
      <section className={air.stale ? "tiles refreshing" : "tiles"}>
        {SERIES.map((s) => {
          const v = d?.latest?.[s.key];
          const l = level(s.key, v);
          return (
            <div className="tile" key={s.key}>
              <div className="tile-label">{s.name} now</div>
              <div className="tile-value">{fmt(v)} <span className="unit">µg/m³</span></div>
              {l ? <span className={`badge sev ${l.cls}`}>{l.label}</span> : <span className="muted small">no reading</span>}
              {d?.latest && <div className="muted small">measured {ago(new Date(d.latest.ts * 1000).toISOString())}</div>}
            </div>
          );
        })}
        <div className="tile">
          <div className="tile-label">PM2.5 average, {rangeLabel}</div>
          <div className="tile-value">{fmt(d?.summary.pm25?.avg)} <span className="unit">µg/m³</span></div>
          {d?.summary.pm10 && <div className="muted small">PM10 average {fmt(d.summary.pm10.avg)} · peak PM2.5 {fmt(d.summary.pm25?.max)}</div>}
        </div>
        {d?.filter && (
          <div className="tile">
            <div className="tile-label">{filterText(d.filter)}</div>
            <div className="tile-value">{duration(d.filter.minutes)}</div>
            <div className="muted small">{d.filter.count} readings · {d.filter.share}% of the time</div>
          </div>
        )}
      </section>
      <section className={air.stale ? "card refreshing" : "card"}>
        <h2>Particulate matter <span className="muted small">µg/m³ · {rangeLabel} · from the Raspberry Pi's SDS011, via Cosmos DB</span></h2>
        <div className="legend">
          {SERIES.map((s) => <span key={s.key}><span className="key" style={{ background: s.color }} />{s.name}</span>)}
          <span><span className="key dashed" />WHO 24-hour guideline (PM2.5 15 · PM10 45)</span>
          {(alarms.pm25 != null || alarms.pm10 != null) && <span><span className="key dashed" />Your alarms (labelled)</span>}
          {marked.length > 0 && <span><span className="key peak" />Peak from {marksFrom} on, with its photo if there is one: click it for more</span>}
          {filter && <span><span className="key band" />Filter: {filterText(filter)}</span>}
        </div>
        {d && d.points.length > 0 ? <Chart session={session} onAuthError={onAuthError} data={d} band={filter} alarms={alarms} peaks={marked} photosFrom={photosFrom} />
          : <p className="muted">{d ? "No readings in this period." : "Loading…"}</p>}
        {peaks.error && <p className="error small">The peaks and their photos: {peaks.error}</p>}
        {d && d.points.length > 0 && (
          <details>
            <summary className="small">Show as table</summary>
            <div className="table-scroll">
              <table>
                <thead><tr><th>Time</th><th className="num">PM2.5</th><th className="num">PM10</th><th className="num">PM2.5 peak</th><th className="num">PM10 peak</th></tr></thead>
                <tbody>
                  {[...d.points].reverse().map((p) => (
                    <tr key={p.ts}><td>{new Date(p.ts * 1000).toLocaleString()}</td><td className="num">{fmt(p.pm25)}</td>
                      <td className="num">{fmt(p.pm10)}</td><td className="num">{fmt(p.pm25_max)}</td><td className="num">{fmt(p.pm10_max)}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        )}
      </section>
      {d?.filter && <Matches data={d} rangeLabel={rangeLabel} />}
      <Alarms key={`alarms ${session.device}`} session={session} onAuthError={onAuthError} view={settings.data} error={settings.error}
              reload={settings.reload} />
      <SensorProblems key={session.device} session={session} onAuthError={onAuthError} />
    </div>
  );
}

/** One row of filters above everything they scope: the time range first, then the µg/m³ range. */
function Filters({ range, onRange, filter, onFilter }: {
  range: Range; onRange: (r: Range) => void; filter: ValueFilter | null; onFilter: (f: ValueFilter | null) => void;
}) {
  const now = Math.floor(Date.now() / 1000);
  const [custom, setCustom] = useState(range.kind === "custom");
  const [from, setFrom] = useState(localInput(now - 86400));
  const [to, setTo] = useState(localInput(now));
  const [metric, setMetric] = useState<Metric>(filter?.metric ?? "pm25");
  const [min, setMin] = useState(filter?.min != null ? String(filter.min) : "");
  const [max, setMax] = useState(filter?.max != null ? String(filter.max) : "");
  const [problem, setProblem] = useState<string | null>(null);

  function applyRange(e: React.FormEvent) {
    e.preventDefault();
    const start = Math.floor(new Date(from).getTime() / 1000), end = Math.floor(new Date(to).getTime() / 1000);
    if (!start || !end || end <= start) return setProblem("The end must be after the start.");
    if (end - start > MAX_RANGE_DAYS * 86400) return setProblem(`Choose at most ${MAX_RANGE_DAYS} days.`);
    setProblem(null);
    onRange({ kind: "custom", start, end: Math.min(end, now) });
  }
  function applyFilter(e: React.FormEvent) {
    e.preventDefault();
    const lo = parseNumber(min), hi = parseNumber(max);
    if ((lo != null && !(lo >= 0)) || (hi != null && !(hi >= 0))) return setProblem("µg/m³ values must be numbers, 0 or more.");
    if (lo != null && hi != null && hi < lo) return setProblem("The upper µg/m³ value must not be below the lower one.");
    setProblem(null);
    onFilter(lo == null && hi == null ? null : { metric, min: lo, max: hi });
  }

  return (
    <div className="filters">
      <div className="group" role="group" aria-label="Time range">
        {RANGES.map((r) => (
          <button key={r.hours} className={!custom && range.kind === "preset" && r.hours === range.hours ? "tab active" : "tab"}
                  onClick={() => { setCustom(false); onRange({ kind: "preset", hours: r.hours }); }}>{r.label}</button>
        ))}
        <button className={custom ? "tab active" : "tab"} onClick={() => setCustom(true)}>Custom</button>
      </div>
      {custom && (
        <form className="group" onSubmit={applyRange} aria-label="Custom time range">
          <label>From<input type="datetime-local" value={from} max={to} onChange={(e) => setFrom(e.target.value)} required /></label>
          <label>To<input type="datetime-local" value={to} min={from} onChange={(e) => setTo(e.target.value)} required /></label>
          <button type="submit" className="ghost">Show</button>
        </form>
      )}
      <form className="group" onSubmit={applyFilter} aria-label="µg/m³ filter">
        <label>
          Pollutant
          <select value={metric} onChange={(e) => setMetric(e.target.value as Metric)}>
            <option value="pm25">PM2.5</option>
            <option value="pm10">PM10</option>
          </select>
        </label>
        <label>From µg/m³<input type="number" min={0} step="any" value={min} placeholder="any" onChange={(e) => setMin(e.target.value)} /></label>
        <label>To µg/m³<input type="number" min={0} step="any" value={max} placeholder="any" onChange={(e) => setMax(e.target.value)} /></label>
        <button type="submit" className="ghost">Filter</button>
        {filter && <button type="button" className="ghost" onClick={() => { setMin(""); setMax(""); setProblem(null); onFilter(null); }}>Clear</button>}
      </form>
      {problem && <p className="error small" role="alert">{problem}</p>}
    </div>
  );
}

/** The readings (not the chart's averages) within the µg/m³ filter. */
function Matches({ data, rangeLabel }: { data: AirData; rangeLabel: string }) {
  const f = data.filter!;
  return (
    <section className="card">
      <h2>{filterText(f)} <span className="muted small">{rangeLabel}</span></h2>
      <p>
        <strong>{f.count}</strong> of {data.count} readings, about <strong>{duration(f.minutes)}</strong> ({f.share}% of the time).
        {f.count > 0 && <span className="muted small"> Newest first{f.truncated ? `; the latest ${f.rows.length} are listed` : ""}.</span>}
      </p>
      {f.count > 0 && (
        <div className="table-scroll">
          <table>
            <thead><tr><th>Time</th><th className="num">PM2.5</th><th className="num">PM10</th></tr></thead>
            <tbody>
              {f.rows.map((r) => (
                <tr key={r.ts}>
                  <td>{new Date(r.ts * 1000).toLocaleString()}</td>
                  <td className="num">{f.metric === "pm25" ? <strong>{fmt(r.pm25)}</strong> : fmt(r.pm25)}</td>
                  <td className="num">{f.metric === "pm10" ? <strong>{fmt(r.pm10)}</strong> : fmt(r.pm10)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

const LIMITS = ["pm25_alarm", "pm10_alarm", "pm_photo"] as const;
type Limit = (typeof LIMITS)[number];
const LIMIT_NAMES: Record<Limit, string> = { pm25_alarm: "PM2.5 alarm at", pm10_alarm: "PM10 alarm at", pm_photo: "Photo of a peak from" };

/** Alarm thresholds (sent to the Pi, which raises the alarms) and the list of alarms. */
function Alarms({ session, onAuthError, view, error, reload }: {
  session: Session; onAuthError: () => void; view: SentinelSettings | null; error: string | null; reload: () => void;
}) {
  const list = usePoll<{ alarms: PmAlarm[] }>(session, "/v1/admin/sentinel/alarms?days=30&peaks=true", 60000, onAuthError);
  const [draft, setDraft] = useState<Partial<Record<Limit, string>>>({});
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const effective = { ...(view?.settings ?? {}), ...(view?.pending ?? {}) };
  const limits = LIMITS.filter((m) => m !== "pm_photo" || effective.pm_photo !== undefined); // an older Pi has no such limit
  const current = Object.fromEntries(LIMITS.map((m) => [m, effective[m] ?? null])) as Record<Limit, number | null>;
  const shown = (m: Limit) => draft[m] ?? (current[m] == null ? "" : String(current[m]));
  const pending = Object.keys(view?.pending ?? {}).filter((k) => (LIMITS as readonly string[]).includes(k));

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const changes: Record<string, number | null> = {};
    for (const m of LIMITS) {
      if (draft[m] === undefined) continue;
      const v = parseNumber(draft[m]!);
      if (v != null && !(v >= 1 && v <= 2000)) return setMessage(`${LIMIT_NAMES[m]}: choose 1 to 2000 µg/m³, or leave it empty for none.`);
      changes[m] = v == null ? null : Math.round(v * 10) / 10;
    }
    if (!Object.keys(changes).length) return;
    setSaving(true);
    setMessage(null);
    try {
      await saveSentinelSettings(session, changes);
      setDraft({});
      reload();
    } catch (err) {
      if (err instanceof AuthError) onAuthError();
      else setMessage((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  const alarms = list.data?.alarms ?? [], peaks = alarms.filter((a) => a.type === "pm_peak").length;
  const [chosen, setPage] = useState(0);
  const pages = Math.ceil(alarms.length / ALARMS_PER_PAGE);
  const page = Math.max(0, Math.min(chosen, pages - 1)); // the list can get shorter
  const now = Date.now() / 1000;
  return (
    <section className="card">
      <h2>PM alarms and peaks <span className="muted small">{list.data ? `${count(alarms.length - peaks, "alarm")} and ${count(peaks, "peak")} in the last 30 days` : list.error ? "" : "loading…"}</span></h2>
      <form className="filters" onSubmit={save}>
        {limits.map((m) => (
          <label key={m}>
            {LIMIT_NAMES[m]} (µg/m³)
            <input type="number" min={1} max={2000} step="any" placeholder="off" value={shown(m)} disabled={!view}
                   onChange={(e) => setDraft((d) => ({ ...d, [m]: e.target.value }))} />
          </label>
        ))}
        <button type="submit" disabled={saving || !Object.keys(draft).length}>{saving ? "Sending…" : "Save"}</button>
        {Object.keys(draft).length > 0 && <button type="button" className="ghost" onClick={() => setDraft({})}>Undo</button>}
      </form>
      <p className="muted small">
        An alarm starts when a reading reaches the value and ends when it falls below 90% of it. Empty means no alarm.
        {effective.pm_photo !== undefined && " From the photo limit on, the camera takes a photo at each peak of PM2.5 or PM10, at most every 10 minutes. A peak below the alarm value is no alarm: no message is sent."}
        {" "}For reference, the WHO 24-hour guidelines are PM2.5 15 and PM10 45 µg/m³.
      </p>
      {(error || message || list.error) && <p className="error small">{message ?? error ?? list.error}</p>}
      {pending.length > 0 && (
        <p className="muted small" role="status">
          {view?.online ? "Waiting for the Pi to apply the new alarm values." : "The Pi is offline. It applies the new alarm values when it is back."}
        </p>
      )}
      {list.data && alarms.length === 0 && <p className="muted">No alarms or peaks in the last 30 days.</p>}
      {alarms.length > 0 && (
        <div className="table-scroll whole">
          <table>
            <thead>
              <tr><th>Name</th><th>What</th><th>Started</th><th>Ended</th><th className="num">Limit</th><th className="num">Peak</th><th className="num">Lasted</th><th>Photo</th></tr>
            </thead>
            <tbody>
              {alarms.slice(page * ALARMS_PER_PAGE, (page + 1) * ALARMS_PER_PAGE).map((a) => (
                <tr key={a.id}>
                  <td>{nameOf({ ts: a.start, code: a.code, title: "—" })}</td>
                  <td><span className={a.type === "pm_peak" ? "badge sev" : "badge sev high"}>{a.label ?? NAMES[a.metric] ?? a.metric} {a.type === "pm_peak" ? "peak" : "alarm"}</span></td>
                  <td>{new Date(a.start * 1000).toLocaleString()}</td>
                  <td>{a.active ? <span className={a.type === "pm_peak" ? "badge sev" : "badge sev high"}>ongoing, now {fmt(a.value)}</span> : a.end ? new Date(a.end * 1000).toLocaleString() : "—"}</td>
                  <td className="num">{fmt(a.threshold)}</td>
                  <td className="num">{fmt(a.peak)}</td>
                  <td className="num">{duration(((a.active ? now : a.end ?? now) - a.start) / 60)}</td>
                  <td>{a.image_url && a.thumb_url
                    ? <a href={inGallery(session.device, a.alert_id)}>
                        <img className="alarm-thumb" src={gatewayUrl(session, a.thumb_url)} alt={`Photo at the start of the ${NAMES[a.metric] ?? a.metric} ${a.type === "pm_peak" ? "peak" : "alarm"}`} loading="lazy" />
                      </a>
                    : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {pages > 1 && <Pager of="PM alarms and peaks" page={page} pages={pages} onPage={setPage} />}
      <p className="small"><a href={href("Alerts")} onClick={() => { keep("alerts hours", 720); keep("alerts dates", NO_DATES); keep("alerts times", { after: "", before: "" }); keep("alerts kind", "air"); keep("alerts page", 0); }}>Show them on the Alerts page</a></p>
    </section>
  );
}

function every(seconds: number) {
  if (seconds < 60) return `${seconds} seconds`;
  if (seconds < 3600) return seconds === 60 ? "minute" : `${seconds / 60} minutes`;
  return seconds === 3600 ? "hour" : `${seconds / 3600} hours`;
}

export const STATE_CLS: Record<string, string> = { running: "good", error: "critical", stopped: "medium", starting: "medium", off: "info" };
export const AGENT_NAMES: Record<string, string> = {
  air: "Air quality (SDS011)", camera: "Camera", temperature: "Temperature", net: "Network sentinel",
  alerts: "Alerts (Telegram, gateway)", pi: "This Raspberry Pi",
};

/** `features`: those of its device. */
export function agentDetail(a: PiAgent, features?: FeatureName[]): string {
  if (a.state === "off") return "switched off in the options of this device";
  const bits: string[] = [];
  if (a.agent === "air" && a.sensor_problem) bits.push(`sensor problem: ${a.sensor_problem}`);
  if (a.agent === "temperature") {
    const latest = a.latest as { temperature?: number } | undefined;
    if (a.sensor) bits.push(String(a.sensor));
    if (latest?.temperature != null) bits.push(`${latest.temperature.toFixed(1)} °C`);
  }
  if (["air", "temperature", "pi"].includes(a.agent)) {
    if (a.cosmos) bits.push(`Cosmos DB: ${a.cosmos}`);
    if (a.outbox) bits.push(`${a.outbox} readings waiting to upload`);
  }
  if (a.agent === "camera") {
    if (a.mode) bits.push(`${a.mode} mode`);
    if (a.motion) bits.push(`movement alerts ${a.motion}`);
    if (a.last_capture) bits.push(`last image ${ago(String(a.last_capture))}`);
    if (a.last_motion) bits.push(`last movement ${ago(String(a.last_motion))}`);
  }
  if (a.agent === "alerts" && features && !sendsAlerts(features)) bits.push("reports how this Pi is doing");
  else if (a.agent === "alerts") {
    for (const k of ["telegram", "gateway"] as const) if (a[k]) bits.push(`${k === "telegram" ? "Telegram" : "gateway"}: ${a[k]}`);
    if (a.pending) bits.push(`${a.pending} deliveries waiting`);
  }
  if (a.agent === "net") {
    bits.push(a.authorized ? "scanning an authorized network" : "idle: current network not authorized");
    if (a.collector) bits.push(`${a.collector} monitor`);
    if (a.devices != null) bits.push(`${a.devices} devices`);
  }
  if (a.agent === "pi") bits.push("records its temperature, processor, memory and connection");
  if (a.detail) bits.push(a.detail);
  if (a.state === "error" && a.last_error) bits.push(String(a.last_error));
  return bits.join(" · ");
}

function healthDetail(h: PiHealth): string {
  const bits: string[] = [];
  if (h.boot) bits.push(`on since ${new Date(h.boot * 1000).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}`);
  if (h.temperature != null) bits.push(`${h.temperature} °C${h.temperature >= 80 ? " (too hot)" : ""}`);
  if (h.undervoltage) bits.push("weak power supply detected");
  if (h.disk_free_percent != null) bits.push(`${h.disk_free_percent}% of the disk free`);
  if (h.wifi_dbm != null) bits.push(`Wi-Fi ${h.wifi_dbm} dBm${h.wifi_dbm < -75 ? " (weak)" : ""}`);
  return bits.join(" · ");
}

function PiStatus({ data, error }: { data: Sentinel | null; error: string | null }) {
  const st = data?.status;
  return (
    <section className="card">
      <h2>Raspberry Pi {st && <span className="muted small">reported {ago(new Date(st.ts * 1000).toISOString())}</span>}</h2>
      {error && <p className="error">{error}</p>}
      {data && !st && <p className="muted">{noReport(data.device_id)}</p>}
      {st && (
        <>
          <p>
            <strong>Data collection:</strong> one reading stored every {every(st.collection.publish_seconds)};
            the sensor measures {st.collection.working_period_min ? `every ${st.collection.working_period_min} min (laser rests in between)` : "continuously"}.
            <span className="muted small"> Change it on the Pi's local page, Data collection.</span>
          </p>
          {st.health && <p><strong>Health:</strong> {healthDetail(st.health)}</p>}
          <ul className="agents">
            {st.agents.map((a) => (
              <li key={a.agent}>
                <strong>{AGENT_NAMES[a.agent] ?? a.agent}</strong>
                <span className={`badge sev ${STATE_CLS[a.state] ?? "info"}`}>{a.state}</span>
                <span className="muted small">{agentDetail(a)}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

const count = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;
const PROBLEMS_PER_PAGE = 6, ALARMS_PER_PAGE = 10;

/** When the sensor was unplugged, swapped, silent..., some with a photo of the moment. */
function SensorProblems({ session, onAuthError }: Access) {
  const list = usePoll<{ alerts: SensorAlert[] }>(session, "/v1/admin/sentinel/sensor-alerts?days=30", 60000, onAuthError);
  const alerts = list.data?.alerts ?? [];
  const [chosen, setPage] = useState(0);
  const pages = Math.ceil(alerts.length / PROBLEMS_PER_PAGE);
  const page = Math.max(0, Math.min(chosen, pages - 1)); // the list can get shorter
  const now = Date.now() / 1000;
  return (
    <section className="card">
      <h2>Air sensor problems <span className="muted small">{list.data ? `${alerts.length} in the last 30 days` : list.error ? "" : "loading…"}</span></h2>
      {list.error && <p className="error">{list.error}</p>}
      {list.data && alerts.length === 0 && <p className="muted">None: not unplugged, swapped or silent.</p>}
      <ul className="alarm-list">
        {alerts.slice(page * PROBLEMS_PER_PAGE, (page + 1) * PROBLEMS_PER_PAGE).map((a) => (
          <li key={a.id}>
            {a.image_url
              ? <a className="alarm-photo" href={inGallery(session.device, a.alert_id)}
                   aria-label={`Photo of the moment: ${a.label}`}>
                  <Photo src={a.thumb_url ? gatewayUrl(session, a.thumb_url) : null} />
                </a>
              : <span className="alarm-photo"><span className="nophoto">No photo</span></span>}
            <div>
              <strong>{a.label}</strong>{" "}
              {a.active ? <span className="badge sev critical">ongoing</span> : <span className="badge sev good">ended</span>}
              <div className="small">{stamp(a.start)}{a.end && !a.active ? ` → ${shortStamp(a.end)}` : ""}
                {" · "}{duration(((a.active ? now : a.end ?? now) - a.start) / 60)}</div>
              {a.detail && <div className="muted small">{a.detail}</div>}
            </div>
          </li>
        ))}
      </ul>
      {pages > 1 && <Pager of="air sensor problems" page={page} pages={pages} onPage={setPage} />}
    </section>
  );
}

const W = 900, H = 300, M = { top: 12, right: 56, bottom: 28, left: 40 };

const NEAR = 24;
type Box = { x: number; y: number; w: number; h: number };
/** Where the small photo of each peak stands: above it, or beside it where the chart has no room above. Photos do not cover each
    other: the highest peak keeps its photo, and the others get a circle, as peaks without a photo do. */
function placePhotos(peaks: AirPeak[], X: (ts: number) => number, Y: (v: number) => number, w: number): Map<number, Box> {
  const placed = new Map<number, Box>(), h = w * 0.75, right = W - M.right;
  for (const p of [...peaks].sort((a, b) => b.value - a.value)) {
    if (!p.photos[0]?.thumb_url) continue;
    const x = X(p.ts), above = Y(p.value) - h - 8 >= 2;
    const at = above ? x - w / 2 : x + 10 + w <= right ? x + 10 : x - 10 - w;
    const box = { x: Math.min(Math.max(at, M.left), right - w), y: above ? Y(p.value) - h - 8 : 2, w, h };
    if ([...placed.values()].every((o) => Math.abs(o.x - box.x) >= w + 3 || Math.abs(o.y - box.y) >= h + 3)) placed.set(p.ts, box);
  }
  return placed;
}

/** Where peaks would cover each other, the highest one. A shorter period shows the others. */
function apart(peaks: AirPeak[], X: (ts: number) => number): AirPeak[] {
  const kept: AirPeak[] = [];
  for (const p of [...peaks].sort((a, b) => b.value - a.value)) if (kept.every((k) => Math.abs(X(k.ts) - X(p.ts)) >= 14)) kept.push(p);
  return kept.sort((a, b) => a.ts - b.ts);
}

function niceMax(v: number) {
  const raw = v / 4, mag = Math.pow(10, Math.floor(Math.log10(raw)));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * mag >= raw) return Math.max(4, m * mag * 4);
  return 40 * mag;
}

/** Two lines on one µg/m³ axis, crosshair readout, gaps where the Pi was offline. The µg/m³ filter
 * is a neutral band; alarm thresholds are labelled reference lines (shown when they are not far
 * above the data, so they cannot flatten it). */
function PeakMark({ x, y, box, photo, src, onError }: { x: number; y: number; box?: Box; photo: boolean; src: string; onError: () => void }) {
  if (!box) return <><circle cx={x} cy={y} r={14} fill="transparent" /><circle cx={x} cy={y} r={5} className={photo ? "dot" : "dot none"} /></>;
  const { x: left, y: top, w: width, h: height } = box, above = top + height < y;
  return (
    <>
      <line x1={x} y1={y - 1} x2={above ? x : left > x ? left : left + width} y2={above ? top + height : y - 1} className="stem" />
      <rect x={left} y={top} width={width} height={height} className="thumb-back" />
      <image x={left} y={top} width={width} height={height} href={src} preserveAspectRatio="xMidYMid slice" onError={onError} />
      <rect x={left} y={top} width={width} height={height} rx={3} className="thumb" />
    </>
  );
}

function Chart({ data, band, alarms, peaks: all, photosFrom, ...access }: Access & {
  data: AirData; band: ValueFilter | null; alarms: Record<Metric, number | null>; peaks: AirPeak[]; photosFrom: number | null | undefined;
}) {
  const [opened, setOpened] = useState<number | null>(null); // a peak, by its time
  const close = useCallback(() => setOpened(null), []);
  const [broken, setBroken] = useState<number[]>([]); // peaks whose small photo did not load
  const [hover, setHover] = useState<number | null>(null);
  const pts = data.points;
  const x0 = data.since, x1 = data.until;
  const dataMax = Math.max(20, WHO.pm25 * 1.2, ...pts.map((p) => Math.max(p.pm25, p.pm10)), ...all.map((p) => p.value));
  const lines = SERIES.flatMap((s) => {
    const v = alarms[s.key];
    return v != null && v <= dataMax * 1.5 ? [{ key: s.key, v, label: `${s.name} alarm ${fmt(v)}` }] : [];
  });
  const maxV = niceMax(Math.max(dataMax, ...lines.map((l) => l.v)) * 1.05);
  const X = (ts: number) => M.left + ((ts - x0) / (x1 - x0)) * (W - M.left - M.right);
  const Y = (v: number) => H - M.bottom - (v / maxV) * (H - M.top - M.bottom);
  // Axis labels short enough not to run into each other: the time for a day, the weekday and time
  // for up to three days, the date beyond. The readout always shows the full date and time.
  const axis: Intl.DateTimeFormatOptions = data.hours <= 24 ? { hour: "2-digit", minute: "2-digit" }
    : data.hours <= 72 ? { weekday: "short", hour: "2-digit", minute: "2-digit" } : { month: "short", day: "numeric" };
  const label = (ts: number, full = false) => new Date(ts * 1000).toLocaleString(undefined,
    full ? { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" } : axis);
  const step = pts.length > 1 ? Math.min(...pts.slice(1).map((p, i) => p.ts - pts[i].ts)) : 60;
  const path = (key: "pm25" | "pm10") => pts.map((p, i) =>
    `${i && p.ts - pts[i - 1].ts <= step * 3 ? "L" : "M"}${X(p.ts).toFixed(1)} ${Y(p[key]).toFixed(1)}`).join("");
  const last = pts[pts.length - 1];
  let ends = SERIES.map((s) => Y(last[s.key]));
  if (Math.abs(ends[0] - ends[1]) < 14) {
    const mid = (ends[0] + ends[1]) / 2, up = ends[0] <= ends[1] ? -1 : 1;
    ends = [mid + up * 7, mid - up * 7];
  }
  const peaks = apart(all, X), chosen = peaks.find((p) => p.ts === opened) ?? null;
  const beside = (ts: number, gap = 12) => X(ts) / W > 0.6 ? { right: `${(1 - (X(ts) - gap) / W) * 100}%` } : { left: `${((X(ts) + gap) / W) * 100}%` };
  // On a phone the whole chart is drawn smaller, so the photos are larger in it.
  const thumbs = placePhotos(peaks.filter((p) => !broken.includes(p.ts)), X, Y, window.matchMedia("(max-width: 640px)").matches ? 88 : 48);
  const boxes = [...thumbs.values()], labelLeft = !boxes.some((b) => b.x < M.left + 110);
  const h: AirPoint | null = hover == null ? null : pts[hover];

  function move(e: React.PointerEvent<SVGRectElement>) {
    const box = e.currentTarget.ownerSVGElement!.getBoundingClientRect();
    const ts = x0 + (((e.clientX - box.left) / box.width) * W - M.left) / (W - M.left - M.right) * (x1 - x0);
    let best = 0;
    pts.forEach((p, i) => { if (Math.abs(p.ts - ts) < Math.abs(pts[best].ts - ts)) best = i; });
    setHover(best);
  }
  /** Anywhere near a peak: it is thinner than a finger. */
  function click(e: React.MouseEvent<SVGRectElement>) {
    const box = e.currentTarget.ownerSVGElement!.getBoundingClientRect(), x = ((e.clientX - box.left) / box.width) * W;
    const near = peaks.filter((p) => Math.abs(X(p.ts) - x) <= NEAR).sort((a, b) => Math.abs(X(a.ts) - x) - Math.abs(X(b.ts) - x))[0];
    setOpened(near?.ts ?? null);
  }
  function key(e: React.KeyboardEvent) {
    if (e.key === "ArrowLeft") setHover((i) => Math.max(0, (i ?? pts.length) - 1));
    if (e.key === "ArrowRight") setHover((i) => Math.min(pts.length - 1, (i ?? -1) + 1));
  }

  return (
    <div className="chart-wrap">
      <svg viewBox={`0 0 ${W} ${H}`} className="chart" role="img" aria-label="PM2.5 and PM10 over time">
        {[0, 1, 2, 3, 4].map((i) => {
          const v = (maxV * i) / 4;
          return (
            <g key={i}>
              <line x1={M.left} x2={W - M.right} y1={Y(v)} y2={Y(v)} className="grid" />
              <text x={M.left - 6} y={Y(v) + 4} textAnchor="end">{Math.round(v)}</text>
            </g>
          );
        })}
        {[0, 1, 2, 3, 4, 5, 6].map((i) => {
          const ts = x0 + ((x1 - x0) * i) / 6;
          return <text key={i} x={X(ts)} y={H - 8} textAnchor={i === 0 ? "start" : i === 6 ? "end" : "middle"}>{label(ts)}</text>;
        })}
        {band && (() => {
          const top = Y(Math.min(band.max ?? maxV, maxV)), bottom = Y(Math.max(band.min ?? 0, 0));
          return bottom > top && (
            <g>
              <rect x={M.left} y={top} width={W - M.left - M.right} height={bottom - top} className="band" />
              <text x={W - M.right - 4} y={top + 12} textAnchor="end" className="ref">{filterText(band)}</text>
            </g>
          );
        })()}
        {SERIES.map((s) => WHO[s.key] <= maxV && (
          <line key={s.key} x1={M.left} x2={W - M.right} y1={Y(WHO[s.key])} y2={Y(WHO[s.key])} className="guide" />
        ))}
        {lines.map((l, i) => {
          const near = lines.some((o, j) => j < i && Math.abs(Y(o.v) - Y(l.v)) < 14);
          return (
            <g key={l.key}>
              <line x1={M.left} x2={W - M.right} y1={Y(l.v)} y2={Y(l.v)} className="guide alarm" />
              <text x={labelLeft ? M.left + 4 : W - M.right - 4} y={Y(l.v) + (near ? 13 : -5)} textAnchor={labelLeft ? "start" : "end"} className="ref">{l.label}</text>
            </g>
          );
        })}
        {SERIES.map((s) => <path key={s.key} d={path(s.key)} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />)}
        {SERIES.map((s, i) => (
          <g key={s.key}>
            <circle cx={X(last.ts)} cy={Y(last[s.key])} r={4} fill={s.color} className="ring" />
            <text x={X(last.ts) + 8} y={ends[i] + 4} className="end-label">{s.name}</text>
          </g>
        ))}
        {h && (
          <g>
            <line x1={X(h.ts)} x2={X(h.ts)} y1={M.top} y2={H - M.bottom} className="hair" />
            {SERIES.map((s) => <circle key={s.key} cx={X(h.ts)} cy={Y(h[s.key])} r={4} fill={s.color} className="ring" />)}
          </g>
        )}
        <rect x={M.left} y={0} width={W - M.left - M.right} height={H} fill="transparent" tabIndex={0}
              onPointerMove={move} onPointerLeave={() => setHover(null)} onClick={click} onFocus={() => setHover(pts.length - 1)}
              onBlur={() => setHover(null)} onKeyDown={key} />
        {[...peaks].sort((a, b) => Number(thumbs.has(b.ts)) - Number(thumbs.has(a.ts)) || a.ts - b.ts).map((p) => (
          <g key={p.ts} className={p.ts === opened ? "peak open" : "peak"} role="button" tabIndex={0} aria-expanded={p.ts === opened}
             aria-label={`${peakText(p)}${p.photos.length ? ", with a photo" : ""}`} onClick={() => setOpened(p.ts === opened ? null : p.ts)}
             onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setOpened(p.ts === opened ? null : p.ts); } }}>
            <PeakMark x={X(p.ts)} y={Y(p.value)} box={thumbs.get(p.ts)} photo={p.photos.length > 0}
                      src={p.photos[0]?.thumb_url ? gatewayUrl(access.session, p.photos[0].thumb_url) : ""} onError={() => setBroken((b) => [...b, p.ts])} />
          </g>
        ))}
      </svg>
      {chosen && <PeakCard key={chosen.ts} {...access} peak={chosen} side={beside(chosen.ts, thumbs.has(chosen.ts) ? 60 : 12)} from={photosFrom} onClose={close} />}
      {h && !chosen && (
        <div className="chart-tip" style={beside(h.ts)}>
          <div className="muted">{label(h.ts, true)}</div>
          {SERIES.map((s) => (
            <div key={s.key} className="tip-row">
              <strong>{fmt(h[s.key])}</strong><span className="key" style={{ background: s.color }} />
              <span className="muted">{s.name} (peak {fmt(h[`${s.key}_max`])})</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
