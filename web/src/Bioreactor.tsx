// A Pioreactor: what it does now, from the report of its device, and what it measured, by experiment.
// It is only shown here; the experiment is controlled on the Pioreactor's own page.
import { useState } from "react";
import { ViewProps, href } from "./App";
import { BioActivity, BioData, BioQuantity, BioReport, BioValues, Device } from "./api";
import { sentence } from "./checks";
import { Period, periodText } from "./controls";
import { Command } from "./DeviceSetup";
import { duration, fixed, usePoll, when } from "./hooks";
import LineChart, { Line, LinePoint } from "./kit/LineChart";

export const bioPath = (hours: number) => `/v1/admin/bioreactor?hours=${hours}`;

/** The activities that go on until they are stopped, as the Pioreactor calls them (`pio run <name>`). */
const ACTIVITIES: Record<string, string> = {
  stirring: "Stirring", od_reading: "Optical density", growth_rate_calculating: "Growth rate",
  temperature_automation: "Temperature control", dosing_automation: "Dosing", led_automation: "LED control",
};
const words = (name: string) => sentence(name.replace(/_/g, " "));
const STATES: Record<string, { cls: string; text: string }> = {
  running: { cls: "good", text: "Running" }, starting: { cls: "info", text: "Starting" }, stopping: { cls: "info", text: "Stopping" },
  paused: { cls: "medium", text: "Paused" }, waiting: { cls: "info", text: "Waits for the optical density" },
  silent: { cls: "high", text: "No new values" }, crashed: { cls: "high", text: "Crashed" },
};

const reportOf = (d?: Device) => d?.agents.find((a) => a.agent === "bioreactor") as BioReport | undefined;
const faultOf = (d?: Device) => (d?.online ? d.problems.find((p) => p.part === "bioreactor" && p.kind === "fault") : undefined);

/** What the Pioreactor is doing: one word and its colour. */
export function bioState(d?: Device): { text: string; cls: string } {
  const now = reportOf(d);
  if (!d?.ts || !now) return { text: "No report", cls: "info" };
  if (!d.online) return { text: "Offline", cls: "critical" };
  if (faultOf(d)) return { text: "Problem", cls: "high" };
  if (now.state === "off") return { text: "Switched off", cls: "info" };
  if (!now.activities) return { text: "Starting", cls: "info" };
  if (!now.activities.length) return { text: "Nothing running", cls: "info" };
  return now.activities.every((a) => a.state === "paused") ? { text: "Paused", cls: "medium" } : { text: "Running", cls: "good" };
}

type Values = BioValues & { ts: number; experiment?: string | null; calibrated?: boolean; target_temperature?: number; target_rpm?: number };
/** The values of this moment; when there are none, those stored last. */
export function bioValues(d: Device | undefined, stored: BioData["latest"]): Values | null {
  const now = reportOf(d);
  return d?.online && d.ts && now?.state !== "off" && now?.latest ? { ...now.latest, ts: d.ts } : stored;
}

// Some models combine their light sensors into one value, "fused". It has a scale of its own.
const FUSED = "fused";
/** The light sensor that stands for the density: all of them combined, or else the first one. */
export function mainSensor(points: BioValues[]): string | undefined {
  const all = points.flatMap((p) => Object.keys(p.od ?? {}));
  return all.includes(FUSED) ? FUSED : [...new Set(all)].sort()[0];
}

/** An optical density: without a calibration it can be as small as 0.003. */
const densityDigits = (v: number) => (Math.abs(v) < 0.1 ? 4 : Math.abs(v) < 1 ? 3 : 2);
export const densityText = (v: number) => fixed(v, densityDigits(v));
/** What a growth rate, per hour, means. */
export const growthText = (rate: number) =>
  (rate >= 0.01 ? `doubles every ${duration((Math.LN2 / rate) * 60)}` : rate > -0.01 ? "hardly growing" : "getting less");

type Kind = { key: BioQuantity; name: string; unit: string; digits: number; span: number; zero?: boolean };
/** `span`: what each chart covers at least. */
const KINDS: Kind[] = [
  { key: "growth_rate", name: "Growth rate", unit: "per hour", digits: 3, span: 0.1, zero: true },
  { key: "od_filtered", name: "Density compared with the start", unit: "times", digits: 2, span: 0.2 },
  { key: "temperature", name: "Temperature", unit: "°C", digits: 1, span: 2 },
  { key: "rpm", name: "Stirring", unit: "rpm", digits: 0, span: 50 },
];

export default function Bioreactor({ session, onAuthError, devices, device }: ViewProps) {
  const [hours, setHours] = useState(24);
  const [chosen, setChosen] = useState<string | null>(null); // an experiment; before that, the latest
  const poll = usePoll<BioData>(session, bioPath(hours), 60_000, onAuthError);
  const mine = devices.data?.devices.find((d) => d.name === device);
  const d = poll.data;
  const values = bioValues(mine, d?.latest ?? null);
  const experiment = d?.experiments.find((e) => nameOf(e) === chosen) ?? d?.experiments[0];
  return (
    <div className="stack">
      {poll.error && <p className="error">{d ? `Could not refresh: ${poll.error}` : poll.error}</p>}
      <Now device={mine} />
      {values && <Tiles values={values} live={values !== d?.latest} />}
      <div className="bio-filters">
        <Period hours={hours} onChange={setHours} />
        {d && d.experiments.length > 1 && (
          <label>Experiment{" "}
            <select value={nameOf(experiment!)} onChange={(e) => setChosen(e.target.value)}>
              {d.experiments.map((e) => <option key={nameOf(e)}>{nameOf(e)}</option>)}
            </select>
          </label>
        )}
      </div>
      {!d ? !poll.error && <p className="muted">Loading…</p> : (
        <div className={poll.stale ? "stack refreshing" : "stack"}>
          {experiment ? <History d={d} experiment={experiment} /> : (
            <section className="card"><p className="muted">Nothing was measured in the last {periodText(d.hours)}.</p></section>
          )}
        </div>
      )}
    </div>
  );
}

const nameOf = (e: { name: string | null }) => e.name ?? "Without a name";
const stamp = (ts: number) => new Date(ts * 1000).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

// ------------------------------------------------------------------------------ now

function Now({ device: d }: { device?: Device }) {
  const now = reportOf(d), state = bioState(d), fault = faultOf(d);
  const activities = d?.online && now?.state !== "off" ? now?.activities ?? [] : [];
  const crashed = activities.filter((a) => a.state === "crashed" && a.name in ACTIVITIES);
  return (
    <section className="card" aria-live="polite">
      <h2>{(activities.length > 0 && now?.experiment) || "Status"} <span className={`badge sev ${state.cls}`}>{state.text}</span>
        {d?.ts && <span className="muted small">reported {when(d.ts)}</span>}</h2>
      {crashed.length > 0 ? <Crashed activities={crashed} /> : fault && <p className="error">{sentence(fault.text)}.</p>}
      {d && (state.text === "Offline" || (fault && !crashed.length)) && <p><a href={href("Devices", d.name)}>What to do about it</a></p>}
      {activities.length > 0 && <ul className="agents">{activities.map((a) => <Activity key={a.name} activity={a} />)}</ul>}
      {state.text === "Nothing running" && <p className="muted">Start an activity on the Pioreactor's own page, and what it measures appears here.</p>}
      {(now?.model || now?.software) && (
        <p className="muted small">
          {[now.model, now.software && `Pioreactor software ${now.software}`, "controlled on its own page"].filter(Boolean).join(" · ")}
        </p>
      )}
    </section>
  );
}

function Activity({ activity: a }: { activity: BioActivity }) {
  const state = STATES[a.state] ?? { cls: "info", text: words(a.state) };
  const since = a.state === "crashed" ? null : a.since;
  const facts = [a.automation && a.automation.replace(/_/g, " "), since && `for ${duration(Math.max(1, (Date.now() / 1000 - since) / 60))}`];
  return (
    <li>
      <strong>{ACTIVITIES[a.name] ?? words(a.name)}</strong>
      <span className={`badge sev ${state.cls}`}>{state.text}</span>
      <span className="muted small">{facts.filter(Boolean).join(" · ")}</span>
    </li>
  );
}

/** The Pioreactor does not notice a crash: it refuses to start the activity again until its record is removed. */
function Crashed({ activities }: { activities: BioActivity[] }) {
  return (
    <div className="why">
      <p className="error">{sentence(activities.map((a) => ACTIVITIES[a.name].toLowerCase()).join(" and "))} crashed.</p>
      <p className="small">Run this on its Pi, then start it again on the Pioreactor's own page:</p>
      {activities.map((a) => <Command key={a.name}>{`pio jobs purge --job-name ${a.name}`}</Command>)}
      <p className="small">This shows there why it crashed:</p>
      <Command>pio logs -n 40</Command>
    </div>
  );
}

/** `live`: they are part of the report above. Otherwise they are from the last experiment. */
function Tiles({ values: v, live }: { values: Values; live: boolean }) {
  const sensor = mainSensor([v]);
  const density = sensor ? v.od?.[sensor] : null;
  const target = (value: number | undefined, unit: string) => value != null && `target ${value} ${unit}`;
  const tiles: { name: string; value: string; unit?: string; note?: string | false }[] = [];
  if (density != null) tiles.push({ name: "Optical density", value: densityText(density), note: v.calibrated === false && "not calibrated: it shows changes, not a number of cells" });
  if (v.growth_rate != null) tiles.push({ name: "Growth rate", value: fixed(v.growth_rate, 3), unit: "per hour", note: growthText(v.growth_rate) });
  if (v.temperature != null) tiles.push({ name: "Temperature", value: fixed(v.temperature, 1), unit: "°C", note: target(v.target_temperature, "°C") });
  if (v.rpm != null) tiles.push({ name: "Stirring", value: fixed(v.rpm, 0), unit: "rpm", note: target(v.target_rpm, "rpm") });
  return (
    <div className="tiles">
      {tiles.map((t) => (
        <div className="tile" key={t.name}>
          <div className="tile-label">{t.name}</div>
          <div className="tile-value">{t.value} {t.unit && <span className="unit">{t.unit}</span>}</div>
          {!live && <div className="muted small">Last measured {when(v.ts)}</div>}
          {t.note && <div className="muted small">{sentence(t.note)}</div>}
        </div>
      ))}
    </div>
  );
}

// -------------------------------------------------------------------------- one experiment

function History({ d, experiment }: { d: BioData; experiment: BioData["experiments"][number] }) {
  const points = d.points.filter((p) => p.experiment === experiment.name);
  const first = points[0]?.ts ?? experiment.start;
  const goesOn = d.until - experiment.end < 900; // one is stored every five minutes
  const time = { since: first, until: goesOn ? d.until : experiment.end };
  const lineOf = (value: (p: BioValues) => number | null | undefined): LinePoint[] =>
    points.flatMap((p) => { const v = value(p); return v == null ? [] : [{ ts: p.ts, value: v }]; });

  const channels = Object.keys(d.angles).sort(); // of all experiments, so that each keeps its colour
  const sensors: Line[] = channels.map((c, slot) => ({ name: `Sensor ${c}, at ${d.angles[c]}°`, short: `${d.angles[c]}°`, slot, points: lineOf((p) => p.od?.[c]) }))
    .filter((l) => l.points.length);
  const combined = lineOf((p) => p.od?.[FUSED]);
  const kinds = KINDS.map((k) => ({ ...k, points: lineOf((p) => p[k.key]) })).filter((k) => k.points.length);
  // A point stands for up to 10 seconds of every hour asked for: two of them are no late start.
  const period = !goesOn ? `${stamp(first)} to ${stamp(experiment.end)}`
    : first - d.since < 20 * d.hours + 600 ? `last ${periodText(d.hours)}` : `since ${stamp(first)}`;
  const about = `${nameOf(experiment)} · ${period}`;
  return (
    <>
      {combined.length > 0 && <Density title="Optical density" about={`light sensors combined · ${about}`} lines={[{ name: "Combined", points: combined }]} {...time} />}
      {sensors.length > 0 && <Density title={combined.length ? "Each light sensor" : "Optical density"} about={combined.length ? period : about} lines={sensors} {...time} />}
      <div className="bio-charts">
        {kinds.map((k) => (
          <Chart key={k.key} title={k.name} about={k.unit} lines={[{ name: k.name, points: k.points }]} unit={k.unit} digits={k.digits} span={k.span}
                 zero={k.zero} {...time} />
        ))}
      </div>
      <Table points={points} channels={[...(combined.length ? [FUSED] : []), ...channels]} angles={d.angles} kinds={kinds} />
    </>
  );
}

type ChartProps = { title: string; about: string; lines: Line[]; since: number; until: number };

/** Its digits and range follow the values: with a calibration they are about a hundred times larger. */
function Density(props: ChartProps) {
  const values = props.lines.flatMap((l) => l.points.map((p) => p.value));
  const highest = Math.max(...values.map(Math.abs));
  return <Chart {...props} unit="" digits={densityDigits(highest)} span={Math.max(highest * 0.2, 0.001)} />;
}

function Chart({ title, about, lines, ...chart }: ChartProps & { unit: string; digits: number; span: number; zero?: boolean }) {
  const moments = new Set(lines.flatMap((l) => l.points.map((p) => p.ts))).size;
  return (
    <section className="card">
      <h2>{title} <span className="muted small">{about}</span></h2>
      {moments < 2 ? <p className="muted">The line starts with the second reading. One is stored every 5 minutes.</p>
        : <LineChart lines={lines} {...chart} label={`${title}, ${about}`} />}
    </section>
  );
}

function Table({ points, channels, angles, kinds }: { points: BioData["points"]; channels: string[]; angles: Record<string, string>; kinds: Kind[] }) {
  const cell = (v: number | null | undefined, digits?: number) => (v == null ? "—" : digits == null ? densityText(v) : fixed(v, digits));
  return (
    <details className="card">
      <summary>Show as a table</summary>
      <div className="table-scroll">
        <table>
          <thead><tr>
            <th>Time</th>
            {channels.map((c) => <th key={c} className="num">Optical density{c === FUSED ? " (combined)" : ` (${angles[c]}°)`}</th>)}
            {kinds.map((k) => <th key={k.key} className="num">{k.name} ({k.unit})</th>)}
          </tr></thead>
          <tbody>{[...points].reverse().map((p) => (
            <tr key={p.ts}>
              <td>{new Date(p.ts * 1000).toLocaleString()}</td>
              {channels.map((c) => <td key={c} className="num">{cell(p.od?.[c])}</td>)}
              {kinds.map((k) => <td key={k.key} className="num">{cell(p[k.key], k.digits)}</td>)}
            </tr>
          ))}</tbody>
        </table>
      </div>
    </details>
  );
}
