import { useState } from "react";
import type { ViewProps } from "./App";
import { Air as AirData, AirPoint, PiAgent, Sentinel } from "./api";
import { ago, usePoll } from "./hooks";

const RANGES = [
  { hours: 6, label: "6 h" }, { hours: 24, label: "24 h" }, { hours: 168, label: "7 days" }, { hours: 720, label: "30 days" },
];
const WHO = { pm25: 15, pm10: 45 }; // WHO 24-hour guidelines, µg/m³
const SERIES = [
  { key: "pm25", name: "PM2.5", color: "var(--series-1)" },
  { key: "pm10", name: "PM10", color: "var(--series-2)" },
] as const;

const fmt = (v: number | null | undefined) => (v == null ? "—" : v.toFixed(1));

/** European Air Quality Index bands, simplified to four states. */
function level(key: "pm25" | "pm10", v: number | null | undefined) {
  if (v == null) return null;
  const [good, moderate, poor] = key === "pm25" ? [10, 25, 50] : [20, 50, 100];
  if (v <= good) return { label: "Good", cls: "good" };
  if (v <= moderate) return { label: "Moderate", cls: "medium" };
  if (v <= poor) return { label: "Poor", cls: "high" };
  return { label: "Very poor", cls: "critical" };
}

export default function Air({ session, onAuthError }: ViewProps) {
  const [hours, setHours] = useState(24);
  const air = usePoll<AirData>(session, `/v1/air?hours=${hours}`, 60000, onAuthError);
  const pi = usePoll<Sentinel>(session, "/v1/admin/sentinel", 60000, onAuthError);
  const d = air.data;
  const range = RANGES.find((r) => r.hours === hours)!.label;

  return (
    <div className="stack">
      <div className="row ranges" role="group" aria-label="Time range">
        {RANGES.map((r) => (
          <button key={r.hours} className={r.hours === hours ? "tab active" : "tab"} onClick={() => setHours(r.hours)}>{r.label}</button>
        ))}
      </div>
      {air.error && <p className="error">{air.error}</p>}
      <section className="tiles">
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
          <div className="tile-label">PM2.5 average, {range}</div>
          <div className="tile-value">{fmt(d?.summary.pm25?.avg)} <span className="unit">µg/m³</span></div>
          {d?.summary.pm10 && <div className="muted small">PM10 average {fmt(d.summary.pm10.avg)} · peak PM2.5 {fmt(d.summary.pm25?.max)}</div>}
        </div>
      </section>
      <section className="card">
        <h2>Particulate matter <span className="muted small">µg/m³ · from the Raspberry Pi's SDS011, via Cosmos DB</span></h2>
        <div className="legend">
          {SERIES.map((s) => <span key={s.key}><span className="key" style={{ background: s.color }} />{s.name}</span>)}
          <span><span className="key dashed" />WHO 24-hour guideline (PM2.5 15 · PM10 45)</span>
        </div>
        {d && d.points.length > 0 ? <Chart data={d} /> : <p className="muted">{d ? "No readings in this period." : "Loading…"}</p>}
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
      <PiStatus data={pi.data} error={pi.error} />
    </div>
  );
}

function every(seconds: number) {
  if (seconds < 60) return `${seconds} seconds`;
  if (seconds < 3600) return seconds === 60 ? "minute" : `${seconds / 60} minutes`;
  return seconds === 3600 ? "hour" : `${seconds / 3600} hours`;
}

const STATE_CLS: Record<string, string> = { running: "good", error: "critical", stopped: "medium", starting: "medium" };
const AGENT_NAMES: Record<string, string> = { air: "Air quality (SDS011)", camera: "Camera", net: "Network sentinel" };

function agentDetail(a: PiAgent): string {
  const bits: string[] = [];
  if (a.agent === "air") {
    if (a.cosmos) bits.push(`Cosmos DB: ${a.cosmos}`);
    if (a.outbox) bits.push(`${a.outbox} readings waiting to upload`);
  }
  if (a.agent === "camera") {
    if (a.mode) bits.push(`${a.mode} mode`);
    if (a.last_capture) bits.push(`last image ${ago(String(a.last_capture))}`);
  }
  if (a.agent === "net") {
    bits.push(a.authorized ? "scanning an authorized network" : "idle: current network not authorized");
    if (a.collector) bits.push(`${a.collector} monitor`);
    if (a.devices != null) bits.push(`${a.devices} devices`);
  }
  if (a.state === "error" && a.last_error) bits.push(String(a.last_error));
  return bits.join(" · ");
}

function PiStatus({ data, error }: { data: Sentinel | null; error: string | null }) {
  const st = data?.status;
  return (
    <section className="card">
      <h2>Raspberry Pi {st && <span className="muted small">reported {ago(new Date(st.ts * 1000).toISOString())}</span>}</h2>
      {error && <p className="error">{error}</p>}
      {data && !st && <p className="muted">The Pi has not reported its status yet (it does every 5 minutes).</p>}
      {st && (
        <>
          <p>
            <strong>Data collection:</strong> one reading stored every {every(st.collection.publish_seconds)};
            the sensor measures {st.collection.working_period_min ? `every ${st.collection.working_period_min} min (laser rests in between)` : "continuously"}.
            <span className="muted small"> Change it on the Pi's local page, Data collection.</span>
          </p>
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

const W = 900, H = 300, M = { top: 12, right: 56, bottom: 28, left: 40 };

function niceMax(v: number) {
  const raw = v / 4, mag = Math.pow(10, Math.floor(Math.log10(raw)));
  for (const m of [1, 2, 5, 10]) if (m * mag >= raw) return Math.max(4, m * mag * 4);
  return 40 * mag;
}

/** Two lines on one µg/m³ axis, crosshair readout, gaps where the Pi was offline. */
function Chart({ data }: { data: AirData }) {
  const [hover, setHover] = useState<number | null>(null);
  const pts = data.points;
  const x0 = data.since, x1 = data.until;
  const maxV = niceMax(Math.max(20, WHO.pm25 * 1.2, ...pts.map((p) => Math.max(p.pm25, p.pm10))) * 1.05);
  const X = (ts: number) => M.left + ((ts - x0) / (x1 - x0)) * (W - M.left - M.right);
  const Y = (v: number) => H - M.bottom - (v / maxV) * (H - M.top - M.bottom);
  const long = data.hours > 24;
  const label = (ts: number, full = false) => new Date(ts * 1000).toLocaleString(undefined,
    full || long ? { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" } : { hour: "2-digit", minute: "2-digit" });
  const step = pts.length > 1 ? Math.min(...pts.slice(1).map((p, i) => p.ts - pts[i].ts)) : 60;
  const path = (key: "pm25" | "pm10") => pts.map((p, i) =>
    `${i && p.ts - pts[i - 1].ts <= step * 3 ? "L" : "M"}${X(p.ts).toFixed(1)} ${Y(p[key]).toFixed(1)}`).join("");
  const last = pts[pts.length - 1];
  let ends = SERIES.map((s) => Y(last[s.key]));
  if (Math.abs(ends[0] - ends[1]) < 14) {
    const mid = (ends[0] + ends[1]) / 2, up = ends[0] <= ends[1] ? -1 : 1;
    ends = [mid + up * 7, mid - up * 7];
  }
  const h: AirPoint | null = hover == null ? null : pts[hover];

  function move(e: React.PointerEvent<SVGRectElement>) {
    const box = e.currentTarget.ownerSVGElement!.getBoundingClientRect();
    const ts = x0 + (((e.clientX - box.left) / box.width) * W - M.left) / (W - M.left - M.right) * (x1 - x0);
    let best = 0;
    pts.forEach((p, i) => { if (Math.abs(p.ts - ts) < Math.abs(pts[best].ts - ts)) best = i; });
    setHover(best);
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
        {SERIES.map((s) => WHO[s.key] <= maxV && (
          <line key={s.key} x1={M.left} x2={W - M.right} y1={Y(WHO[s.key])} y2={Y(WHO[s.key])} className="guide" />
        ))}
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
              onPointerMove={move} onPointerLeave={() => setHover(null)} onFocus={() => setHover(pts.length - 1)}
              onBlur={() => setHover(null)} onKeyDown={key} />
      </svg>
      {h && (
        <div className="chart-tip" style={X(h.ts) / W > 0.6 ? { right: `${(1 - X(h.ts) / W) * 100 + 1.5}%` } : { left: `${(X(h.ts) / W) * 100 + 1.5}%` }}>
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
