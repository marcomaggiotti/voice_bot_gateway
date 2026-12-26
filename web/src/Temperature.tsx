import { useState } from "react";
import type { ViewProps } from "./App";
import { Quantity, TemperatureData } from "./api";
import { usePoll, when } from "./hooks";
import LineChart from "./LineChart";

const RANGES = [{ hours: 24, label: "24 h" }, { hours: 168, label: "7 days" }, { hours: 720, label: "30 days" }];
/** `span`: what each chart covers at least. */
const QUANTITIES: { key: Quantity; name: string; unit: string; digits: number; span: number }[] = [
  { key: "temperature", name: "Temperature", unit: "°C", digits: 1, span: 2 },
  { key: "humidity", name: "Humidity", unit: "%", digits: 0, span: 10 },
  { key: "pressure", name: "Air pressure", unit: "hPa", digits: 0, span: 4 },
];
type Kind = (typeof QUANTITIES)[number];
const text = (v: number | null | undefined, k: Kind) => (v == null ? "—" : v.toFixed(k.digits).replace("-", "−"));

/** What a temperature sensor measures; humidity and air pressure only if it can. */
export default function Temperature({ session, onAuthError }: ViewProps) {
  const [hours, setHours] = useState(24);
  const poll = usePoll<TemperatureData>(session, `/v1/admin/temperature?hours=${hours}`, 60_000, onAuthError);
  const d = poll.data;
  if (!d) return poll.error ? <p className="error">{poll.error}</p> : <p className="muted">Loading…</p>;
  const label = RANGES.find((r) => r.hours === d.hours)?.label ?? `${d.hours} h`;
  const measured = QUANTITIES.filter((q) => d.summary[q.key]);
  return (
    <div className="stack">
      {poll.error && <p className="error">Could not refresh: {poll.error}</p>}
      <div className="row ranges" role="group" aria-label="Period">
        {RANGES.map((r) => (
          <button key={r.hours} className={r.hours === hours ? "tab active" : "tab"} aria-pressed={r.hours === hours}
                  onClick={() => setHours(r.hours)}>{r.label}</button>
        ))}
      </div>
      <div className={poll.stale ? "stack refreshing" : "stack"}>
        {!measured.length ? (
          <section className="card"><p className="muted">No readings in the last {label}. The first one arrives about 5 minutes after the sensor starts.</p></section>
        ) : (
          <>
            <Tiles d={d} kinds={measured} label={label} />
            <Chart d={d} kind={measured[0]} label={label} />
            {measured.length > 1 && <div className="split even">{measured.slice(1).map((k) => <Chart key={k.key} d={d} kind={k} label={label} />)}</div>}
            <Table d={d} kinds={measured} />
          </>
        )}
      </div>
    </div>
  );
}

function Tiles({ d, kinds, label }: { d: TemperatureData; kinds: Kind[]; label: string }) {
  return (
    <div className="tiles">
      {kinds.map((k) => {
        const s = d.summary[k.key]!;
        return (
          <div className="tile" key={k.key}>
            <div className="tile-label">{k.name}</div>
            <div className="tile-value">{text(d.latest?.[k.key], k)} <span className="unit">{k.unit}</span></div>
            <div className="muted small">{d.latest ? `Measured ${when(d.latest.ts)}` : "No reading"}</div>
            <div className="muted small">{label}: {text(s.min, k)} to {text(s.max, k)} {k.unit}, average {text(s.avg, k)}</div>
          </div>
        );
      })}
    </div>
  );
}

function Chart({ d, kind: k, label }: { d: TemperatureData; kind: Kind; label: string }) {
  const points = d.points.flatMap((p) => (p[k.key] == null ? [] : [{ ts: p.ts, value: p[k.key]! }]));
  return (
    <section className="card">
      <h2>{k.name} <span className="muted small">{k.unit} · {label}</span></h2>
      {points.length < 2 ? <p className="muted">The line starts with the second reading. One is stored every 5 minutes.</p>
        : <LineChart points={points} since={d.since} until={d.until} unit={k.unit} digits={k.digits} span={k.span} label={`${k.name} in the last ${label}`} />}
    </section>
  );
}

function Table({ d, kinds }: { d: TemperatureData; kinds: Kind[] }) {
  return (
    <details className="card">
      <summary>Show as a table</summary>
      <div className="table-scroll">
        <table>
          <thead><tr><th>Time</th>{kinds.map((k) => <th key={k.key} className="num">{k.name} ({k.unit})</th>)}</tr></thead>
          <tbody>{[...d.points].reverse().map((p) => (
            <tr key={p.ts}><td>{new Date(p.ts * 1000).toLocaleString()}</td>{kinds.map((k) => <td key={k.key} className="num">{text(p[k.key], k)}</td>)}</tr>
          ))}</tbody>
        </table>
      </div>
    </details>
  );
}
