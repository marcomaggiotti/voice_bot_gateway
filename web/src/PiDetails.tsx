// What a Raspberry Pi says about itself: how it is doing now, how it did over time, and when it was not connected.
import { KeyboardEvent, PointerEvent, ReactNode, useState } from "react";
import type { Access } from "./App";
import { Device, HealthHistory, Interruption, PiHealth, ScriptVersion } from "./api";
import { HOT, WIFI_WEAK } from "./checks";
import { Period, periodText } from "./controls";
import { Command } from "./DeviceSetup";
import { duration, fixed, usePoll } from "./hooks";
import LineChart from "./kit/LineChart";
import { moment } from "./kit/format";

const UPDATE_SENTINEL = "cd ~/sentinel_sensor_gear && git pull && sudo ./deploy/install.sh";
const gb = (mb: number) => `${fixed(mb / 1024, 1)} GB`;
/** Only a program that records its history also says which operating system it runs on. */
const isNew = (h: PiHealth | null) => !!h?.os;

/** "24 Dec 2026 · 8322da6": when its last change was made, and which one that is. */
export function Version({ of: v }: { of: ScriptVersion | null | undefined }) {
  if (!v) return null;
  const at = new Date(v.at * 1000);
  return <span title={`Change ${v.commit}, made on ${at.toLocaleString()}`}>{at.toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" })} · {v.commit}</span>;
}

type Stat = { label: string; value: ReactNode; note?: ReactNode };
function Stats({ of: stats }: { of: (Stat | null | false | undefined)[] }) {
  return (
    <dl className="stats">
      {stats.flatMap((s) => (s ? [<div key={s.label}><dt>{s.label}</dt><dd>{s.value}</dd>{s.note && <dd className="muted small">{s.note}</dd>}</div>] : []))}
    </dl>
  );
}

// ---------------------------------------------------------------- now

export function PiNow({ device: d }: { device: Device }) {
  const h = d.health;
  if (!h) return null;
  return (
    <Stats of={[
      h.temperature != null && { label: "Processor temperature", value: `${h.temperature} °C`, note: h.temperature >= HOT ? "Too hot: it runs slower" : `Fine: it runs slower from ${HOT} °C` },
      h.cpu_percent != null && { label: "Processor in use", value: `${h.cpu_percent}%`, note: speed(h) },
      h.memory_percent != null && { label: "Memory in use", value: `${h.memory_percent}%`, note: h.memory_mb != null && `of ${gb(h.memory_mb)}` },
      h.disk_free_percent != null && { label: "Disk", value: `${h.disk_free_percent}% free`, note: h.disk_gb != null && `of ${fixed(h.disk_gb, 0)} GB` },
      h.wifi_dbm != null ? { label: "Wi-Fi", value: `${fixed(h.wifi_dbm, 0)} dBm`, note: h.wifi_dbm < WIFI_WEAK ? "Weak: bring it closer to the router" : "Good signal" }
        : isNew(h) && { label: "Network", value: h.ip ? "Cable" : "None" },
      powerNow(h),
      d.online && h.boot != null && { label: "On for", value: duration((Date.now() / 1000 - h.boot) / 60), note: `since ${moment(h.boot)}` },
    ]} />
  );
}

const speed = (h: PiHealth) => [h.cores && `${h.cores} cores`, h.cpu_mhz && `at ${h.cpu_mhz}${h.cpu_max_mhz ? ` of ${h.cpu_max_mhz}` : ""} MHz`].filter(Boolean).join(" ");

function powerNow(h: PiHealth): Stat | null {
  if (h.undervoltage == null) return isNew(h) ? { label: "Power supply", value: "Not known", note: "This Pi does not say" } : null;
  if (h.undervoltage_now) return { label: "Power supply", value: "Too weak", note: "At this moment" };
  return { label: "Power supply", value: h.undervoltage ? "Too weak" : "Fine", note: h.undervoltage ? "At some point since it was started" : "Since it was started" };
}

/** The board and what runs on it. */
export function PiFacts({ health: h }: { health: PiHealth | null }) {
  if (!h) return null;
  const facts: [string, ReactNode][] = [
    ["Board", h.model],
    ["Operating system", h.os && `${h.os}${h.bits ? `, ${h.bits}-bit` : ""}`],
    ["Kernel", h.kernel],
    ["Python", h.python],
    ["Processor", h.cores && `${h.cores} cores${h.cpu_max_mhz ? `, up to ${fixed(h.cpu_max_mhz / 1000, 1)} GHz` : ""}`],
    ["Load in the last 1, 5 and 15 minutes", h.load && `${h.load.map((v) => fixed(v, 2)).join(" · ")}${h.cores ? ` of ${h.cores}` : ""}`],
    ["Memory", h.memory_mb && `${gb(h.memory_mb)}${h.swap_percent ? `, and ${h.swap_percent}% of the swap is in use` : ""}`],
    ["Disk", h.disk_gb && `${fixed(h.disk_gb, 0)} GB${h.disk_read_only ? ", can no longer be written" : ""}`],
    ["Written to the disk since it was started", h.written_gb != null && `${fixed(h.written_gb, 1)} GB`],
    ["Clock", h.clock_synced == null ? null : h.clock_synced ? "Set by the internet" : "Not set since it was started"],
  ];
  const known = facts.filter(([, value]) => value);
  if (!known.length) return null;
  return (
    <section className="card">
      <h2>The Raspberry Pi</h2>
      <dl className="facts">{known.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
    </section>
  );
}

// ---------------------------------------------------------------- over time

export function PiHistory({ device: d, session, onAuthError }: Access & { device: Device }) {
  const [hours, setHours] = useState(24);
  const poll = usePoll<HealthHistory>(session, `/v1/admin/devices/${encodeURIComponent(d.name)}/health?hours=${hours}`, 60_000, onAuthError);
  const history = poll.data;
  return (
    <>
      <div className="row over-time"><h2>Over time</h2><Period hours={hours} onChange={setHours} /></div>
      {poll.error && <p className="error">{history ? "Could not refresh: " : ""}{poll.error}</p>}
      {!history && !poll.error && <p className="muted">Loading…</p>}
      {history && (
        <div className={poll.stale ? "stack refreshing" : "stack"}>
          <Connected of={history} />
          <Measured of={history} />
          {history.recorded_since == null && <NotRecorded device={d} />}
        </div>
      )}
    </>
  );
}

function NotRecorded({ device: d }: { device: Device }) {
  if (isNew(d.health)) return <p className="muted">The first values come about 5 minutes after its program starts.</p>;
  return (
    <section className="card">
      <h2>Temperature, processor, memory and Wi-Fi</h2>
      {d.software.includes("sentinel") ? (
        <>
          <p>This Pi does not record them yet. That needs the new version of its program. To update it, run this on the Pi:</p>
          <Command>{UPDATE_SENTINEL}</Command>
        </>
      ) : <p>This Pi does not record them yet. That needs the new version of its program, which it gets by itself unless its automatic updates are switched off.</p>}
    </section>
  );
}

// ---- the connection

const WHY: Record<Interruption["state"], { title: string; text: string }> = {
  internet: { title: "No internet", text: "It was on and in your home network, but that had no internet." },
  home: { title: "Not in the home network", text: "It was on, but without your Wi-Fi or router." },
  connection: { title: "No connection", text: "It had kept running, so its connection was gone or its program had stopped." },
  off: { title: "Off or frozen", text: "It started again afterwards, so it was switched off, without power or frozen." },
  stopped: { title: "Its program did not run", text: "The Pi itself had kept running. An update of its program takes a moment too." },
  silent: { title: "Silent", text: "Nothing arrives from it. Once it is back, it tells why." },
};
const FIRST = 5;
const times = (n: number) => (n === 1 ? "once" : `${n} times`);
const lasted = (minutes: number) => duration(Math.max(1, minutes));

function Connected({ of: { connection: c, recorded_since: recorded, since, until, hours, weak_power_minutes: weak, slowed_minutes: slowed } }: { of: HealthHistory }) {
  const [all, setAll] = useState(false);
  const label = periodText(hours), away = c.offline_minutes + c.off_minutes;
  const shown = all ? c.interruptions : c.interruptions.slice(0, FIRST);
  return (
    <section className="card">
      <h2>Connection and power <span className="muted small">last {label}</span></h2>
      <Stats of={[
        { label: "Disconnected", value: c.times ? times(c.times) : recorded ? "Never" : "Not noticed",
          note: away >= 0.5 ? `${lasted(away)} in all` : !recorded && "The gateway notices only longer ones" },
        c.online_percent != null && { label: "Connected", value: `${fixed(c.online_percent, 1)}%`, note: recorded! > since + 600 ? `of the time since ${moment(recorded!)}` : `of the last ${label}` },
        c.restarts != null && { label: "Restarted", value: c.restarts ? times(c.restarts) : "Never" },
        weak != null && { label: "Power supply too weak", value: weak ? lasted(weak) : "Never" },
        slowed != null && { label: "Processor slowed down", value: slowed ? lasted(slowed) : "Never", note: slowed ? "Too hot, or too little power" : undefined },
      ]} />
      {c.bars.some((b) => kindOf(b) !== "none") && <ConnectionBars bars={c.bars} until={until} />}
      {shown.length > 0 && (
        <ul className="interruptions">
          {shown.map((i) => (
            <li key={i.from}>
              <strong>{WHY[i.state].title}</strong> <span className="small">{span(i, until)} · {lasted(i.minutes)}{i.times > 1 && `, lost ${times(i.times)}`}</span>
              <div className="muted small">{WHY[i.state].text}</div>
            </li>
          ))}
        </ul>
      )}
      {!all && c.interruptions.length > FIRST && <button type="button" className="ghost" onClick={() => setAll(true)}>Show {c.interruptions.length - FIRST} more</button>}
    </section>
  );
}

const clock = (ts: number) => new Date(ts * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
function span({ from, to }: { from: number; to: number | null }, until: number): string {
  if (to == null) return `since ${moment(from)}`;
  const sameDay = new Date(from * 1000).toDateString() === new Date(Math.min(to, until) * 1000).toDateString();
  return `${moment(from)} to ${sameDay ? clock(to) : moment(to)}`;
}

type Bar = HealthHistory["connection"]["bars"][number];
/** Each has a height of its own, so that it does not take colours to tell them apart. */
const LEGEND = [["online", "Connected"], ["offline", "On, but not connected"], ["off", "Off, or silent"], ["none", "Not recorded"]] as const;
const kindOf = (b: Bar) => (b.off >= 0.5 ? "off" : b.offline > 0 ? "offline" : b.online > 0 ? "online" : "none");
const inWords = (b: Bar) => [b.off >= 0.5 && `Off or silent for ${lasted(b.off)}`, b.offline > 0 && `Not connected for ${lasted(b.offline)}`].filter(Boolean).join(", ")
  || (b.online > 0 ? "Connected" : "Not recorded");

/** The period in equal parts. Pointing at them (or the arrow keys) tells what happened in each. */
function ConnectionBars({ bars, until }: { bars: Bar[]; until: number }) {
  const [at, setAt] = useState<number | null>(null);
  if (!bars.length) return null;
  const read = at == null ? null : bars[Math.min(at, bars.length - 1)];
  const next = read && (bars[bars.indexOf(read) + 1]?.ts ?? until);
  const place = ((bars.indexOf(read!) + 0.5) / bars.length) * 100;
  const there = LEGEND.filter(([kind]) => bars.some((b) => kindOf(b) === kind));

  function move(e: PointerEvent<HTMLDivElement>) {
    const { left, width } = e.currentTarget.getBoundingClientRect();
    setAt(Math.max(0, Math.min(bars.length - 1, Math.floor(((e.clientX - left) / width) * bars.length))));
  }
  function key(e: KeyboardEvent) {
    if (e.key === "ArrowLeft") setAt((i) => Math.max(0, (i ?? bars.length) - 1));
    if (e.key === "ArrowRight") setAt((i) => Math.min(bars.length - 1, (i ?? -1) + 1));
  }
  return (
    <div className="connection-bars">
      <div className="bars" tabIndex={0} role="img" aria-label="When it was connected. Read the parts with the arrow keys" onPointerMove={move} onPointerDown={move}
           onPointerLeave={(e) => e.pointerType !== "touch" && setAt(null)} onBlur={() => setAt(null)} onFocus={() => setAt((i) => i ?? bars.length - 1)} onKeyDown={key}>
        {bars.map((b) => <span key={b.ts} className={`${kindOf(b)}${b === read ? " read" : ""}`} />)}
      </div>
      {read && (
        <div className="k-tip" style={place > 60 ? { right: `${100 - place}%` } : { left: `${place}%` }} aria-live="polite">
          <strong>{inWords(read)}</strong><div>{span({ from: read.ts, to: next! }, until)}</div>
        </div>
      )}
      <div className="bar-ends muted small"><span>{moment(bars[0].ts)}</span><span>now</span></div>
      <div className="bar-legend small">{there.map(([kind, name]) => <span key={kind}><span className={`key ${kind}`} />{name}</span>)}</div>
    </div>
  );
}

// ---- what it measured

type Point = HealthHistory["points"][number];
type Kind = { key: "temperature" | "cpu" | "memory" | "wifi_dbm"; name: string; unit: string; digits: number; span: number; zero?: boolean; highest?: "temperature_max" | "cpu_max"; mark?: { value: number; label: string } };
const KINDS: Kind[] = [
  { key: "temperature", name: "Processor temperature", unit: "°C", digits: 1, span: 10, highest: "temperature_max", mark: { value: HOT, label: "runs slower from here" } },
  { key: "cpu", name: "Processor in use", unit: "%", digits: 0, span: 20, zero: true, highest: "cpu_max" },
  { key: "memory", name: "Memory in use", unit: "%", digits: 0, span: 20, zero: true },
  { key: "wifi_dbm", name: "Wi-Fi signal", unit: "dBm", digits: 0, span: 20, mark: { value: WIFI_WEAK, label: "weak below this" } },
];
const text = (v: number | null | undefined, k: Kind) => (v == null ? "–" : `${fixed(v, k.digits)}${k.unit === "%" ? "" : " "}${k.unit}`);

function Measured({ of: h }: { of: HealthHistory }) {
  const kinds = KINDS.filter((k) => h.summary[k.key]);
  if (!kinds.length) return null;
  return (
    <>
      <div className="charts">{kinds.map((k) => <Chart key={k.key} of={h} kind={k} />)}</div>
      <details className="card">
        <summary>Show as a table</summary>
        <div className="table-scroll">
          <table>
            <thead><tr><th>Time</th>{kinds.map((k) => <th key={k.key} className="num">{k.name}{k.highest && ", highest"}</th>)}</tr></thead>
            <tbody>{[...h.points].reverse().map((p) => (
              <tr key={p.ts}><td>{moment(p.ts)}</td>{kinds.map((k) => <td key={k.key} className="num">{text(p[k.key], k)}{k.highest && `, ${text(p[k.highest], k)}`}</td>)}</tr>
            ))}</tbody>
          </table>
        </div>
      </details>
    </>
  );
}

function Chart({ of: h, kind: k }: { of: HealthHistory; kind: Kind }) {
  const s = h.summary[k.key]!, label = periodText(h.hours);
  const also = (p: Point) => (k.highest && p[k.highest] != null ? `highest ${text(p[k.highest], k)}` : undefined);
  const points = h.points.flatMap((p) => (p[k.key] == null ? [] : [{ ts: p.ts, value: p[k.key]!, also: also(p) }]));
  return (
    <section className="card">
      <h2>{k.name} <span className="muted small">{text(s.min, k)} to {text(s.max, k)}, average {text(s.avg, k)}</span></h2>
      {points.length < 2 ? <p className="muted">The line starts with the second value. One is stored every 5 minutes.</p>
        : <LineChart lines={[{ name: k.name, points }]} since={h.since} until={h.until} unit={k.unit} digits={k.digits} span={k.span} zero={k.zero}
                     marks={k.mark && [k.mark]} label={`${k.name} in the last ${label}`} />}
    </section>
  );
}
