import { useState } from "react";
import type { ViewProps } from "./App";
import { MicBar, MicData, MicEvent, MicPoint, MicState } from "./api";
import { duration, usePoll, when } from "./hooks";

const RANGES = [{ hours: 24, label: "24 h" }, { hours: 168, label: "7 days" }, { hours: 720, label: "30 days" }];
const SHORT_LIST = 15;
const SILENT_AFTER = 180; // seconds without a report; one comes every minute
const QUIETEST = -90; // where the level bars and the loudness chart start, in dB

/** What the assistant calls its commands (drago_bot, voice/commands.py), in words. */
const KINDS: Record<string, string> = {
  play: "Play music", radio: "Play radio", pause: "Pause", resume: "Resume", stop: "Stop", next: "Next", previous: "Previous",
  volume_up: "Louder", volume_down: "Quieter", now_playing: "What's playing", audio: "Audio settings", status: "Status",
  services: "Services", scan: "Scan the network", security: "Security check", time: "What time is it", help: "Help",
  light: "Lights", ask: "Question", record: "Record", stop_recording: "Stop recording", custom: "Custom command",
  not_understood: "Not understood", alert_on: "Alert mode on", alert_off: "Alert mode off", alerts: "Any alerts",
  scene: "How many people", alert_voice: "Voice heard", alert_loud: "Loud sound",
};
const kindName = (kind: string, label?: string | null) =>
  label || KINDS[kind] || kind.charAt(0).toUpperCase() + kind.slice(1).replace(/_/g, " ");
export const isAlert = (e: { kind: string }) => e.kind === "alert_voice" || e.kind === "alert_loud";

export const micPath = (hours: number) =>
  `/v1/admin/microphones?hours=${hours}&tz=${encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC")}`;
const db = (v: number | null | undefined) => (v == null ? "—" : `${Math.round(v)} dB`.replace("-", "−"));
const time = (seconds: number) => (seconds > 0 && seconds < 60 ? "under 1 min"
  : duration(seconds < 36_000 ? seconds / 60 : Math.round(seconds / 3600) * 60)); // from 10 h on, whole hours
const share = (part: number, all: number) => (all ? `${Math.round((100 * part) / all)}%` : "—");
const people = (n: number) => `${n} ${n === 1 ? "person" : "people"}`;

/** What the microphones are doing: one word and its colour. */
export function micState(d: MicData): { text: string; cls: string } {
  const { now } = d;
  if (!now || d.now_ts == null) return { text: "No report", cls: "info" };
  if (Date.now() / 1000 - d.now_ts > SILENT_AFTER) return { text: "Not reporting", cls: "critical" };
  if (now.error) return { text: "Problem", cls: "high" };
  if (now.dead_mics?.length || now.clipping_mics?.length) return { text: "Needs a check", cls: "medium" };
  return { text: now.recording ? "Recording" : "Listening", cls: "good" };
}

/** An event in words. What was said never leaves the device. */
export function describe(e: MicEvent): { title: string; detail: string | null } {
  if (isAlert(e)) {
    return { title: kindName(e.kind), detail: [e.where, e.people ? people(e.people) : null].filter(Boolean).join(" · ") || null };
  }
  const detail = e.kind === "ask" ? (e.ok === false ? "no answer" : "answered") : e.ok === false ? "did not work" : e.station ?? null;
  return { title: kindName(e.kind, e.label), detail };
}

export default function Microphones({ session, onAuthError }: ViewProps) {
  const [hours, setHours] = useState(24);
  const poll = usePoll<MicData>(session, micPath(hours), 30_000, onAuthError);
  const d = poll.data;
  if (!d) return poll.error ? <p className="error">{poll.error}</p> : <p className="muted">Loading…</p>;
  const label = RANGES.find((r) => r.hours === d.hours)?.label ?? `${d.hours} h`;
  return (
    <div className="stack">
      {poll.error && <p className="error">Could not refresh: {poll.error}</p>}
      <Status d={d} />
      <div className="row ranges" role="group" aria-label="Period">
        {RANGES.map((r) => (
          <button key={r.hours} className={r.hours === hours ? "tab active" : "tab"} aria-pressed={r.hours === hours}
                  onClick={() => setHours(r.hours)}>{r.label}</button>
        ))}
      </div>
      <div className={poll.stale ? "stack refreshing" : "stack"}>
        <Tiles d={d} label={label} />
        <div className="split">
          <div className="stack">
            <Loudness d={d} />
            <Commands d={d} />
          </div>
          <Activity key={d.hours} d={d} label={label} />
        </div>
        <div className="split even">
          <Kinds d={d} />
          <Hours d={d} />
        </div>
      </div>
      <p className="muted small">
        The device sends only how loud it was and what kind of command or alert there was. Sound and spoken words
        are not sent. A question for the assistant goes to the gateway as text, as before, and is listed under Activity.
      </p>
    </div>
  );
}

// ------------------------------------------------------------------------------ status

function Status({ d }: { d: MicData }) {
  const { now } = d;
  const s = micState(d);
  return (
    <section className="card" aria-live="polite">
      <h2>Status <span className={`badge sev ${s.cls}`}>{s.text}</span>
        {d.now_ts != null && <span className="muted small">reported {when(d.now_ts)}</span>}</h2>
      {!now ? (
        <p className="muted">
          Nothing from the microphones of {d.device_id} since the gateway started. A report comes every minute
          once the updated voice assistant runs on it.
        </p>
      ) : (
        <div className="split even">
          <div>
            {now.error && <p className="error">{now.error}</p>}
            <Levels now={now} />
          </div>
          <div>
            <dl className="facts">
              <div><dt>Microphones</dt><dd>{now.channels}</dd></div>
              {now.beamforming != null && <div><dt>Beamforming</dt><dd>{now.beamforming ? "on, follows the voice" : "off"}</dd></div>}
              <div><dt>Recording to a file</dt><dd>{now.recording ? "yes" : "no"}</dd></div>
              <div><dt>Alert mode</dt><dd>{alertMode(now)}</dd></div>
              {now.alert_mode.enabled && now.alert_mode.people != null && (
                <div><dt>Speaking now</dt><dd>{now.alert_mode.people ? people(now.alert_mode.people) : "nobody"}</dd></div>
              )}
            </dl>
            {now.alert_mode.enabled && now.alert_mode.sources.length > 0 && (
              <p className="small">Hears now: {now.alert_mode.sources.map((x) => `${x.kind} ${x.where}`).join(", ")}</p>
            )}
            {now.alert_mode.available && !now.alert_mode.enabled && (
              <p className="muted small">Alert mode reports voices and loud sounds. To turn it on, say “dragon, alert mode on”.</p>
            )}
            {!now.alert_mode.available && now.alert_mode.reason && <p className="muted small">Alert mode: {now.alert_mode.reason}</p>}
          </div>
        </div>
      )}
    </section>
  );
}

const alertMode = ({ alert_mode: a }: MicState) => (!a.available ? "not available" : a.enabled ? "on" : "off");

function Levels({ now }: { now: MicState }) {
  if (!now.levels_db?.length) return <p className="muted small">This device does not report the level of each microphone.</p>;
  return (
    <>
      <h3>Level of each microphone</h3>
      <div className="bars mic-levels" role="table" aria-label="Level of each microphone">
        {now.levels_db.map((v, i) => {
          const bad = now.dead_mics?.includes(i) ? "no sound" : now.clipping_mics?.includes(i) ? "too loud" : null;
          return (
            <div className="bar-row" role="row" key={i}>
              <span role="cell">Mic {i}{bad && <span className="badge warning">{bad}</span>}</span>
              <span className="bar-track" role="cell">
                <span className="bar" style={{ width: `${Math.min(100, Math.max(0, (1 - v / QUIETEST) * 100))}%` }} />
              </span>
              <span className="bar-value" role="cell">{db(v)}</span>
            </div>
          );
        })}
      </div>
      <p className="muted small">0 dB is the loudest a microphone can record; lower is quieter.</p>
    </>
  );
}

// -------------------------------------------------------------------------- statistics

function Tiles({ d, label }: { d: MicData; label: string }) {
  const s = d.summary;
  const understood = s.commands - s.not_understood;
  const tiles: [string, string, string][] = [
    ["Commands", String(s.commands), s.commands ? `${share(understood, s.commands)} understood` : `none in the last ${label}`],
    ["Questions", String(s.questions), !s.questions ? "for the assistant" : s.questions_failed ? `${s.questions_failed} without an answer` : "all answered"],
    ["Alerts", String(s.alerts), "voices and loud sounds"],
    ["Listened", s.listened ? time(s.listened) : "—", s.listened ? `sound for ${time(s.sound)} (${share(s.sound, s.listened)})` : "nothing measured yet"],
    ["Average loudness", db(s.level), s.loudest ? `loudest ${db(s.loudest.peak)}, ${when(s.loudest.ts)}` : "nothing measured yet"],
  ];
  return (
    <div className="tiles">
      {tiles.map(([name, value, note]) => (
        <div className="tile" key={name}>
          <div className="tile-label">{name}</div>
          <div className="tile-value">{value}</div>
          <div className="muted small">{note}</div>
        </div>
      ))}
    </div>
  );
}

const W = 760, H = 230, M = { left: 40, right: 62, top: 12, bottom: 28 };
const LINES = [
  { key: "peak", name: "Loudest", color: "var(--series-2)" }, { key: "level", name: "Average", color: "var(--series-1)" },
] as const;
const stamp = (ts: number) => new Date(ts * 1000).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const day = (ts: number) => new Date(ts * 1000).toLocaleDateString([], { day: "numeric", month: "short" });
const clock = (ts: number) => new Date(ts * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

function tipSide(x: number) {
  return x / W > 0.6 ? { right: `${(1 - x / W) * 100 + 1.5}%` } : { left: `${(x / W) * 100 + 1.5}%` };
}

function Loudness({ d }: { d: MicData }) {
  const pts = d.points;
  return (
    <section className="card">
      <h2>Loudness</h2>
      {pts.length < 2 ? <p className="muted">Not enough measurements yet. They come every 5 minutes.</p> : (
        <>
          <Legend items={LINES} />
          <LoudnessChart points={pts} />
          <details>
            <summary>Show as a table</summary>
            <div className="table-scroll">
              <table>
                <thead><tr><th>From</th><th className="num">Average</th><th className="num">Loudest</th><th className="num">With sound</th></tr></thead>
                <tbody>{[...pts].reverse().map((p) => (
                  <tr key={p.ts}><td>{stamp(p.ts)}</td><td className="num">{db(p.level)}</td><td className="num">{db(p.peak)}</td><td className="num">{Math.round(p.sound)}%</td></tr>
                ))}</tbody>
              </table>
            </div>
          </details>
          <p className="muted small">“With sound” is clearly louder than the room usually is, music from the device itself included. While
            the assistant speaks it does not listen, and nothing is measured.</p>
        </>
      )}
    </section>
  );
}

function Legend({ items }: { items: readonly { name: string; color: string }[] }) {
  return <div className="legend">{items.map((i) => <span key={i.name}><span className="key" style={{ background: i.color }} />{i.name}</span>)}</div>;
}

function LoudnessChart({ points: pts }: { points: MicPoint[] }) {
  const [at, setAt] = useState<number | null>(null);
  const x0 = pts[0].ts, x1 = pts[pts.length - 1].ts;
  const X = (ts: number) => M.left + ((ts - x0) / Math.max(1, x1 - x0)) * (W - M.left - M.right);
  const Y = (v: number) => M.top + (Math.min(0, Math.max(QUIETEST, v)) / QUIETEST) * (H - M.top - M.bottom);
  const step = Math.min(...pts.slice(1).map((p, i) => p.ts - pts[i].ts));
  const path = (key: "level" | "peak") => pts.map((p, i) =>
    `${i && p.ts - pts[i - 1].ts <= step * 3 ? "L" : "M"}${X(p.ts).toFixed(1)} ${Y(p[key]).toFixed(1)}`).join("");
  const label = x1 - x0 > 48 * 3600 ? day : clock;
  const last = pts[pts.length - 1];
  const close = Math.abs(Y(last.level) - Y(last.peak)) < 14;
  const p = at == null ? null : pts[Math.min(at, pts.length - 1)];

  function move(e: React.PointerEvent<SVGRectElement>) {
    const box = e.currentTarget.ownerSVGElement!.getBoundingClientRect();
    const ts = x0 + (((e.clientX - box.left) / box.width) * W - M.left) / (W - M.left - M.right) * (x1 - x0);
    let best = 0;
    pts.forEach((q, i) => { if (Math.abs(q.ts - ts) < Math.abs(pts[best].ts - ts)) best = i; });
    setAt(best);
  }
  return (
    <div className="chart-wrap">
      <svg viewBox={`0 0 ${W} ${H}`} className="chart" role="img" aria-label="Average and loudest level over time, in dB">
        {[0, -30, -60, -90].map((v) => (
          <g key={v}>
            <line x1={M.left} x2={W - M.right} y1={Y(v)} y2={Y(v)} className="grid" />
            <text x={M.left - 6} y={Y(v) + 4} textAnchor="end">{db(v).replace(" dB", v ? "" : " dB")}</text>
          </g>
        ))}
        {[0, 1, 2, 3, 4].map((i) => {
          const ts = x0 + ((x1 - x0) * i) / 4;
          return <text key={i} x={X(ts)} y={H - 8} textAnchor={i === 0 ? "start" : i === 4 ? "end" : "middle"}>{label(ts)}</text>;
        })}
        {LINES.map((s) => <path key={s.key} d={path(s.key)} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />)}
        {LINES.map((s, i) => (
          <g key={s.key}>
            <circle cx={X(last.ts)} cy={Y(last[s.key])} r={4} fill={s.color} className="ring" />
            <text x={X(last.ts) + 8} y={Y(last[s.key]) + 4 + (close ? (i ? 7 : -7) : 0)} className="end-label">{s.name}</text>
          </g>
        ))}
        {p && (
          <g>
            <line x1={X(p.ts)} x2={X(p.ts)} y1={M.top} y2={H - M.bottom} className="hair" />
            {LINES.map((s) => <circle key={s.key} cx={X(p.ts)} cy={Y(p[s.key])} r={4} fill={s.color} className="ring" />)}
          </g>
        )}
        <rect x={M.left} y={0} width={W - M.left - M.right} height={H} fill="transparent" tabIndex={0} aria-label="Read the values with the arrow keys"
              onPointerMove={move} onPointerDown={move} onPointerLeave={() => setAt(null)} onFocus={() => setAt(pts.length - 1)} onBlur={() => setAt(null)}
              onKeyDown={(e) => {
                if (e.key === "ArrowLeft") setAt((i) => Math.max(0, (i ?? pts.length) - 1));
                if (e.key === "ArrowRight") setAt((i) => Math.min(pts.length - 1, (i ?? -1) + 1));
              }} />
      </svg>
      {p && (
        <div className="chart-tip" style={tipSide(X(p.ts))}>
          <div className="muted">{stamp(p.ts)}</div>
          {LINES.map((s) => (
            <div key={s.key} className="tip-row"><strong>{db(p[s.key])}</strong><span className="key" style={{ background: s.color }} /><span className="muted">{s.name}</span></div>
          ))}
          <div className="muted">sound {Math.round(p.sound)}% of the time</div>
        </div>
      )}
    </div>
  );
}

const STACK = [
  { key: "understood", name: "Understood", color: "var(--series-1)" }, { key: "missed", name: "Not understood", color: "var(--series-2)" },
] as const;

function Commands({ d }: { d: MicData }) {
  const { bars, hourly } = d.timeline;
  const name = (b: MicBar) => (hourly ? `${day(b.ts)}, ${clock(b.ts)}` : day(b.ts));
  return (
    <section className="card">
      <h2>Commands per {hourly ? "hour" : "day"}</h2>
      {!d.summary.commands ? <p className="muted">No commands in this period.</p> : (
        <>
          <Legend items={STACK} />
          <Columns series={STACK} rows={bars.map((b) => ({ id: b.ts, name: name(b), axis: hourly ? clock(b.ts) : day(b.ts), values: [b.understood, b.missed] }))}
                   label={`Commands per ${hourly ? "hour" : "day"}`} />
        </>
      )}
      <details>
        <summary>Show as a table</summary>
        <div className="table-scroll">
          <table>
            <thead><tr><th>{hourly ? "Hour" : "Day"}</th><th className="num">Understood</th><th className="num">Not understood</th><th className="num">Alerts</th></tr></thead>
            <tbody>{[...bars].reverse().map((b) => (
              <tr key={b.ts}><td>{name(b)}</td><td className="num">{b.understood}</td><td className="num">{b.missed}</td><td className="num">{b.alerts}</td></tr>
            ))}</tbody>
          </table>
        </div>
      </details>
    </section>
  );
}

type Column = { id: number; name: string; axis: string; values: number[] };

/** Stacked columns from zero, with the exact numbers on pointing at one (or the arrow keys). */
function Columns({ series, rows, label }: { series: readonly { name: string; color: string }[]; rows: Column[]; label: string }) {
  const [at, setAt] = useState<number | null>(null);
  const right = 8, base = H - M.bottom;
  const highest = Math.max(...rows.map((r) => r.values.reduce((a, b) => a + b, 0)), 1);
  const tick = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000].find((t) => highest / t <= 4) ?? Math.ceil(highest / 4);
  const top = Math.ceil(highest / tick) * tick;
  const slot = (W - M.left - right) / rows.length, bar = Math.min(24, slot - 2);
  const Y = (v: number) => base - (v / top) * (base - M.top);
  const every = Math.ceil(rows.length / 8);
  const r = at == null ? null : rows[Math.min(at, rows.length - 1)];
  const middle = (i: number) => M.left + slot * (i + 0.5);

  function pick(e: React.PointerEvent<SVGRectElement>) {
    const box = e.currentTarget.ownerSVGElement!.getBoundingClientRect();
    setAt(Math.min(rows.length - 1, Math.max(0, Math.floor((((e.clientX - box.left) / box.width) * W - M.left) / slot))));
  }
  return (
    <div className="chart-wrap">
      <svg viewBox={`0 0 ${W} ${H}`} className="chart" role="img" aria-label={label}>
        {Array.from({ length: Math.round(top / tick) + 1 }, (_, i) => i * tick).map((v) => (
          <g key={v}>
            <line x1={M.left} x2={W - right} y1={Y(v)} y2={Y(v)} className="grid" />
            <text x={M.left - 6} y={Y(v) + 4} textAnchor="end">{v}</text>
          </g>
        ))}
        {r && <rect x={middle(rows.indexOf(r)) - slot / 2} y={M.top} width={slot} height={base - M.top} className="band" />}
        {rows.map((row, i) => {
          let from = 0;
          const highestPart = row.values.reduce((last, v, k) => (v ? k : last), -1);
          return (
            <g key={row.id}>
              {row.values.map((v, k) => {
                if (!v) return null;
                const y = Y(from + v), bottom = Y(from) - (from ? 2 : 0); // a 2 px gap between the parts
                from += v;
                const x = middle(i) - bar / 2, h = Math.max(1, bottom - y), c = k === highestPart ? Math.min(4, bar / 2, h) : 0;
                return <path key={k} fill={series[k].color} d={`M${x} ${bottom}V${bottom - h + c}q0 ${-c} ${c} ${-c}h${bar - 2 * c}q${c} 0 ${c} ${c}V${bottom}z`} />;
              })}
              {i % every === 0 && <text x={middle(i)} y={H - 8} textAnchor="middle">{row.axis}</text>}
            </g>
          );
        })}
        <rect x={M.left} y={0} width={W - M.left - right} height={H} fill="transparent" tabIndex={0} aria-label="Read the values with the arrow keys"
              onPointerMove={pick} onPointerDown={pick} onPointerLeave={() => setAt(null)} onFocus={() => setAt(rows.length - 1)} onBlur={() => setAt(null)}
              onKeyDown={(e) => {
                if (e.key === "ArrowLeft") setAt((i) => Math.max(0, (i ?? rows.length) - 1));
                if (e.key === "ArrowRight") setAt((i) => Math.min(rows.length - 1, (i ?? -1) + 1));
              }} />
      </svg>
      {r && (
        <div className="chart-tip" style={tipSide(middle(rows.indexOf(r)))}>
          <div className="muted">{r.name}</div>
          {series.map((s, k) => (
            <div key={s.name} className="tip-row"><strong>{r.values[k]}</strong><span className="key" style={{ background: s.color }} /><span className="muted">{s.name}</span></div>
          ))}
        </div>
      )}
    </div>
  );
}

function Kinds({ d }: { d: MicData }) {
  const most = Math.max(...d.kinds.map((k) => k.count), 1);
  return (
    <section className="card">
      <h2>What was asked for</h2>
      {!d.kinds.length && <p className="muted">No commands in this period.</p>}
      <div className="bars mic-kinds" role="table" aria-label="Commands by kind">
        {d.kinds.map((k) => (
          <div className="bar-row" role="row" key={`${k.kind}-${k.label}`}>
            <span role="cell">{kindName(k.kind, k.label)}</span>
            <span className="bar-track" role="cell"><span className="bar" style={{ width: `${(k.count / most) * 100}%` }} /></span>
            <span className="bar-value" role="cell">{k.count}</span>
          </div>
        ))}
      </div>
    </section>
  );
}

function Hours({ d }: { d: MicData }) {
  const hour = (h: number) => `${String(h).padStart(2, "0")}:00`;
  return (
    <section className="card">
      <h2>Time of day</h2>
      {!d.summary.commands ? <p className="muted">No commands in this period.</p> : (
        <Columns series={[{ name: "Commands", color: "var(--series-1)" }]} label="Commands by hour of the day"
                 rows={d.by_hour.map((n, h) => ({ id: h, name: `${hour(h)} to ${hour((h + 1) % 24)}`, axis: hour(h), values: [n] }))} />
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------- activity

function Activity({ d, label }: { d: MicData; label: string }) {
  const [all, setAll] = useState(false);
  const shown = all ? d.events : d.events.slice(0, SHORT_LIST);
  return (
    <section className="card">
      <h2>Activity <span className="muted small">last {label}</span></h2>
      {!d.events.length && <p className="muted">No commands or alerts in this period.</p>}
      <ul className="mic-events">
        {shown.map((e, i) => {
          const { title, detail } = describe(e);
          const cls = isAlert(e) ? "high" : e.kind === "not_understood" || e.ok === false ? "medium" : "good";
          return (
            <li key={`${e.t}-${i}`}>
              <span className="muted small">{when(e.t)}</span>
              <span>{title}{detail && <span className="muted"> · {detail}</span>}</span>
              <span className={`badge sev ${cls}`}>{isAlert(e) ? "Alert" : e.kind === "not_understood" ? "Missed" : e.ok === false ? "Failed" : "Done"}</span>
            </li>
          );
        })}
      </ul>
      {d.events.length > SHORT_LIST && (
        <button className="ghost" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${d.events.length}`}</button>
      )}
      {all && d.events_total > d.events.length && <p className="muted small">The newest {d.events.length} of {d.events_total}.</p>}
    </section>
  );
}
