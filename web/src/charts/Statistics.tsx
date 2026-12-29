// The statistics of the report: numbers per day, and whether the time of day is chance.
import type { CatData } from "../api";
import { MEASURES, Measure } from "./catalogue";
import { Stats, hourName, statsOf } from "./table";

const n = (v: number | null, digits = 1) => (v == null ? "—" : v.toLocaleString(undefined, { maximumFractionDigits: digits }));
const clock = (h: number) => { const m = Math.round(h * 60) % 1440; return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`; };
const chance = (p: number) => (p < 0.001 ? "p < 0.001" : `p = ${p.toFixed(3)}`);

const ROWS: [string, (s: Stats) => string][] = [
  ["Total", (s) => n(s.total)], ["Days counted", (s) => n(s.days)], ["Mean per day", (s) => n(s.mean, 2)],
  ["95% interval of the mean", (s) => (s.ci ? `${n(s.ci[0], 2)} to ${n(s.ci[1], 2)}` : "—")], ["Standard deviation", (s) => n(s.sd, 2)],
  ["Median", (s) => n(s.median)], ["Least and most in a day", (s) => `${n(s.least)} to ${n(s.most)}`],
  ["Busiest hour", (s) => (s.busiest.length && s.busiest.length < 4 ? s.busiest.map(hourName).join(", ") : "—")],
  ["Mean time on the clock", (s) => (s.time && s.time.p < 0.05 ? clock(s.time.hour) : "—")],
  ["Gathering around it (0 to 1)", (s) => n(s.time?.strength ?? null, 2)], ["Rayleigh test", (s) => (s.time ? chance(s.time.p) : "—")],
];

export default function Statistics({ d }: { d: CatData }) {
  const columns = (["cat", "movement"] as Measure[]).map((m) => ({ m, s: statsOf(d, m) })).filter((x): x is { m: Measure; s: Stats } => !!x.s && x.s.total > 0);
  if (!columns.length) return null;
  const time = columns[0].s.time;
  return (
    <section className="card">
      <h2>Statistics</h2>
      <div className="table-scroll whole">
        <table>
          <thead><tr><th /> {columns.map(({ m }) => <th key={m} className="num">{MEASURES[m].name}</th>)}</tr></thead>
          <tbody>{ROWS.map(([name, value]) => <tr key={name}><td>{name}</td>{columns.map(({ m, s }) => <td key={m} className="num">{value(s)}</td>)}</tr>)}</tbody>
        </table>
      </div>
      {time && (
        <p className="small">
          <strong>{columns[0].m === "cat" ? "The cat's times" : "The times of the movements"}: </strong>
          {time.p < 0.05 ? `they gather around one time of the day more than chance would explain (${chance(time.p)}).`
            : `they do not gather around one time of the day (${chance(time.p)}). With two rush hours far apart this is also so: look at the chart by hour.`}
        </p>
      )}
      <p className="muted small">
        Per calendar day; today is not over yet. Days without a checked photo are left out for the cat. The interval says how exactly the mean is known, if the days are alike.
        The Rayleigh test asks whether the times are spread evenly around the clock; it needs 10 or more.
      </p>
    </section>
  );
}
