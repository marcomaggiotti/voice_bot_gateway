// The numbers of the air table: columns that need the rows around a row, and the statistics of many rows.
import type { AirRow, Metric } from "./api";
import { fmt, NAMES } from "./Air";

export type Column = "mean" | "min" | "max" | "median" | "p95" | "sd" | "moving" | "change";
export const COLUMNS: Record<Column, { name: string; what: string }> = {
  mean: { name: "Average", what: "Average of the readings of the row" },
  min: { name: "Lowest", what: "Lowest reading" },
  max: { name: "Highest", what: "Highest measurement" },
  median: { name: "Median", what: "Half of the readings are below it" },
  p95: { name: "95th percentile", what: "95% of the readings are below it" },
  sd: { name: "Standard deviation", what: "How much the readings differ" },
  moving: { name: "Moving average", what: "Of this row and the 4 before it" },
  change: { name: "Change", what: "Compared with the row before" },
};
export const METRICS: Metric[] = ["pm25", "pm10"];
const WINDOW = 5;

/** The usual time between two rows. */
export function stepOf(rows: AirRow[]): number {
  const gaps = rows.slice(1).map((r, i) => r.ts - rows[i].ts).sort((a, b) => a - b);
  return gaps[gaps.length >> 1] ?? 0;
}

/** `i`: the place of the row in `rows`, which are sorted by time. Where the Pi was offline, rows are missing: nothing is compared over such a gap. */
export function cell(rows: AirRow[], i: number, metric: Metric, column: Column, step: number): number | null {
  const r = rows[i];
  if (column === "change") return i && r.ts - rows[i - 1].ts <= step * 1.5 ? r[metric].mean - rows[i - 1][metric].mean : null;
  if (column === "moving") {
    const near = rows.slice(Math.max(0, i - WINDOW + 1), i + 1).filter((o) => r.ts - o.ts <= step * (WINDOW - 0.5));
    return near.length === WINDOW ? mean(near.map((o) => o[metric].mean)) : null;
  }
  return r[metric][column];
}

const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
const spread = (v: number[]) => { const m = mean(v); return Math.sqrt(v.reduce((s, x) => s + (x - m) ** 2, 0) / (v.length - 1)); };
export function percentile(values: number[], part: number): number {
  const v = [...values].sort((a, b) => a - b), at = (v.length - 1) * part, low = Math.floor(at);
  return v[low] + (v[Math.min(low + 1, v.length - 1)] - v[low]) * (at - low);
}
/** How much two series go together: 1 the same way, -1 opposite, 0 not at all. */
export function correlation(a: number[], b: number[]): number | null {
  if (a.length < 3) return null;
  const x = mean(a), y = mean(b);
  const top = a.reduce((s, v, i) => s + (v - x) * (b[i] - y), 0), under = Math.sqrt(a.reduce((s, v) => s + (v - x) ** 2, 0) * b.reduce((s, v) => s + (v - y) ** 2, 0));
  return under ? top / under : null;
}

const DAY = 86400;
const time = (ts: number) => new Date(ts * 1000).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const µ = (v: number) => `${fmt(v)} µg/m³`;
export const GUIDE: Record<Metric, number> = { pm25: 15, pm10: 45 };

/** Each gives null when these rows do not allow it. */
export const STATISTICS: Record<string, { name: string; what: string; of: (rows: AirRow[], metric: Metric) => string | null }> = {
  mean: { name: "Average", what: "Of all readings in the rows", of: (rows, m) => µ(rows.reduce((s, r) => s + r[m].mean * r.n, 0) / rows.reduce((s, r) => s + r.n, 0)) },
  median: { name: "Median", what: "Half of the rows are below it", of: (rows, m) => µ(percentile(averages(rows, m), 0.5)) },
  min: { name: "Lowest", what: "With the time of its row", of: (rows, m) => extreme(rows, m, "min") },
  max: { name: "Highest", what: "With the time of its row", of: (rows, m) => extreme(rows, m, "max") },
  sd: { name: "Standard deviation", what: "How much the rows differ", of: (rows, m) => rows.length < 2 ? null : µ(spread(averages(rows, m))) },
  p5: { name: "5th percentile", what: "5% of the rows are below it", of: (rows, m) => µ(percentile(averages(rows, m), 0.05)) },
  p95: { name: "95th percentile", what: "95% of the rows are below it", of: (rows, m) => µ(percentile(averages(rows, m), 0.95)) },
  trend: { name: "Trend", what: "Straight line through the rows: change in a day. Needs half a day", of: trend },
  guide: { name: "Above the WHO value", what: "Rows above PM2.5 15 or PM10 45, the 24-hour guideline", of: (rows, m) => {
    const n = rows.filter((r) => r[m].mean > GUIDE[m]).length;
    return `${n} of ${rows.length} rows (${(100 * n / rows.length).toFixed(1)}%)`;
  } },
  daily: { name: "Daily rhythm", what: "Correlation with the same time a day before (autocorrelation, 24 h): 1 repeats, 0 does not. Needs more than a day", of: daily },
  together: { name: "PM2.5 with PM10", what: "Correlation of the two: 1 they rise and fall together", of: (rows) => correlation(averages(rows, "pm25"), averages(rows, "pm10"))?.toFixed(2) ?? null },
};
const averages = (rows: AirRow[], m: Metric) => rows.map((r) => r[m].mean);
function extreme(rows: AirRow[], m: Metric, which: "min" | "max"): string {
  const sign = which === "max" ? 1 : -1;
  const r = rows.reduce((best, o) => (o[m][which] - best[m][which]) * sign > 0 ? o : best);
  return `${µ(r[m][which])}, ${time(r.ts)}`;
}
function trend(rows: AirRow[], m: Metric): string | null {
  if (rows.length < 3 || rows[rows.length - 1].ts - rows[0].ts < DAY / 2) return null;
  const t = rows.map((r) => r.ts / DAY), v = averages(rows, m), x = mean(t), y = mean(v);
  const slope = t.reduce((s, a, i) => s + (a - x) * (v[i] - y), 0) / t.reduce((s, a) => s + (a - x) ** 2, 0);
  return `${slope >= 0.005 ? "+" : ""}${slope.toFixed(2)} µg/m³ a day`;
}
function daily(rows: AirRow[], m: Metric): string | null {
  if (stepOf(rows) > 3 * 3600) return null; // one row for a day has no time of the day
  const before = new Map(rows.map((r) => [r.ts, r[m].mean]));
  const pairs = rows.filter((r) => before.has(r.ts - DAY));
  return pairs.length < 12 ? null : correlation(pairs.map((r) => r[m].mean), pairs.map((r) => before.get(r.ts - DAY)!))?.toFixed(2) ?? null;
}

// ------------------------------------------------------------------------------ as a file

const two = (n: number) => String(n).padStart(2, "0");
/** 2026-12-31 15:45:00, local time, which spreadsheets read as a time. */
export function sheetTime(ts: number): string {
  const d = new Date(ts * 1000);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
}
const quoted = (v: string) => /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
const lines = (rows: string[][]) => rows.map((r) => r.map(quoted).join(",")).join("\r\n") + "\r\n";

export function rowsCsv(all: AirRow[], wanted: (ts: number) => boolean, metrics: Metric[], columns: Column[]): string {
  const step = stepOf(all), body: string[][] = [];
  all.forEach((r, i) => {
    if (wanted(r.ts)) body.push([sheetTime(r.ts), String(r.n), ...metrics.flatMap((m) => columns.map((c) => cell(all, i, m, c, step)?.toFixed(2) ?? ""))]);
  });
  return lines([["Time", "Readings", ...metrics.flatMap((m) => columns.map((c) => `${NAMES[m]} ${COLUMNS[c].name.toLowerCase()} (µg/m³)`))], ...body]);
}
export const statisticsCsv = (rows: AirRow[], metrics: Metric[], chosen: string[]) =>
  lines([["Statistic", ...metrics.map((m) => NAMES[m])], ...chosen.map((k) => [STATISTICS[k].name, ...metrics.map((m) => STATISTICS[k].of(rows, m) ?? "")])]);
