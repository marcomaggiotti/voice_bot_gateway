// From the photos of a period to the numbers of a chart, and to the statistics of the report.
import type { CatData } from "../api";
import { By, Chart, MEASURES, Measure, styleOf } from "./catalogue";

export type Moment = CatData["moments"][number];
/** Null: nothing is known, because no photo was checked. */
export type Row = { name: string; short: string; values: (number | null)[]; color: string };
export type Series = { name: string; color: string };
export type Table = { rows: Row[]; series: Series[]; moments: Moment[]; days: string[]; note: string };

const two = (n: number) => String(n).padStart(2, "0");
export const hourName = (h: number) => `${two(h % 24)}:00`;
const dayOf = (ts: number) => { const d = new Date(ts * 1000); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`; };
const date = (day: string) => new Date(`${day}T12:00`);
const inWords = (day: string, options: Intl.DateTimeFormatOptions) => date(day).toLocaleDateString(undefined, options);
export const shortDay = (day: string) => inWords(day, { day: "numeric", month: "short" });
const weekday = (d: Date) => (d.getDay() + 6) % 7; // Monday first
const MONDAY = "2024-01-01";
const weekdayName = (i: number, how: "short" | "long") => { const d = date(MONDAY); d.setDate(d.getDate() + i); return d.toLocaleDateString(undefined, { weekday: how }); };
const PARTS = [["Night", "0 to 6"], ["Morning", "6 to 12"], ["Afternoon", "12 to 18"], ["Evening", "18 to 24"]];
const RESULTS: Measure[] = ["cat", "other", "unchecked"];

export function counts(m: Moment, what: Measure): boolean {
  if (what === "movement") return true;
  if (what === "unchecked") return m.what === "unknown";
  return what === "cat" ? m.what === "cat" : m.what === "none" || m.what === "perhaps";
}
/** These say something only where photos were checked. */
const needsCheck = (what: Measure) => what === "cat" || what === "other";
export const slot = (i: number) => `var(--c${(i % 8) + 1})`;
const rounded = (n: number) => Math.round(n * 100) / 100;

type Group = { name: string; short: string; has: (m: Moment) => boolean; days: string[]; color?: string };

export function tableOf(c: Chart, d: CatData): Table {
  const moments = d.moments, days = d.days.map((x) => x.day), most = styleOf(c.type)?.most ?? 31;
  const { groups, note } = grouped(c.by, moments, days, most);
  const measures: Measure[] = c.by === "result" ? ["movement"] : c.measures;
  const checked = new Set(d.days.filter((x) => x.checked).map((x) => x.day));
  const value = (g: Group, what: Measure): number | null => {
    const mine = moments.filter(g.has), of = needsCheck(what) ? g.days.filter((day) => checked.has(day)) : g.days;
    if (needsCheck(what) && !mine.some((m) => m.what !== "unknown") && (c.by === "day" || !of.length)) return null;
    const n = mine.filter((m) => counts(m, what)).length;
    return c.average && c.by !== "day" ? (of.length ? rounded(n / of.length) : null) : n;
  };
  return {
    rows: groups.map((g, i) => ({ name: g.name, short: g.short, color: g.color ?? slot(i), values: measures.map((m) => value(g, m)) })),
    series: measures.map((m) => MEASURES[m]), moments, days, note,
  };
}

function grouped(by: By, moments: Moment[], days: string[], most: number): { groups: Group[]; note: string } {
  const hour = (m: Moment) => new Date(m.ts * 1000).getHours();
  const plain = (groups: Group[]) => ({ groups, note: "" });
  switch (by) {
    case "hour": return plain(Array.from({ length: 24 }, (_, h) => ({ name: `${hourName(h)} to ${hourName(h + 1)}`, short: hourName(h), days, has: (m) => hour(m) === h })));
    case "part": return plain(PARTS.map(([name, hours], i) => ({ name: `${name}, ${hours}`, short: name, days, has: (m) => Math.floor(hour(m) / 6) === i })));
    case "weekday": return plain(Array.from({ length: 7 }, (_, i) => ({
      name: weekdayName(i, "long"), short: weekdayName(i, "short"), days: days.filter((day) => weekday(date(day)) === i), has: (m) => weekday(new Date(m.ts * 1000)) === i })));
    case "result": return plain(RESULTS.map((r) => ({ name: MEASURES[r].name, short: MEASURES[r].name, color: MEASURES[r].color, days, has: (m) => counts(m, r) })));
    case "camera": {
      const often = new Map<string, number>();
      for (const m of moments) often.set(m.device, (often.get(m.device) ?? 0) + 1);
      const names = [...often].sort((a, b) => b[1] - a[1]).map(([name]) => name), own = names.length > most ? names.slice(0, most - 1) : names, rest = new Set(names.slice(own.length));
      const groups: Group[] = own.map((name) => ({ name, short: name, days, has: (m) => m.device === name }));
      return plain(rest.size ? [...groups, { name: `${rest.size} others`, short: "Others", days, has: (m) => rest.has(m.device) }] : groups);
    }
    case "day": {
      const together = Math.ceil(days.length / most), groups: Group[] = [];
      for (let end = days.length; end > 0; end -= together) { // the newest is complete; the first can have fewer days
        const of = days.slice(Math.max(0, end - together), end), set = new Set(of), [a, b] = [of[0], of[of.length - 1]];
        groups.unshift({ days: of, has: (m) => set.has(dayOf(m.ts)), short: shortDay(a),
                         name: a === b ? inWords(a, { weekday: "short", day: "numeric", month: "short" }) : `${shortDay(a)} to ${shortDay(b)}` });
      }
      return { groups, note: together > 1 ? `Each is ${together} days together.` : "" };
    }
  }
}

// ---------------------------------------------------------------- statistics

/** Two-sided 95% of Student's t. */
const T95 = [12.71, 4.3, 3.18, 2.78, 2.57, 2.45, 2.36, 2.31, 2.26, 2.23, 2.2, 2.18, 2.16, 2.14, 2.13, 2.12, 2.11, 2.1, 2.09, 2.09, 2.08, 2.07, 2.07, 2.06, 2.06, 2.06, 2.05, 2.05, 2.05, 2.04];
export type Stats = {
  total: number; days: number; mean: number; sd: number | null; median: number; least: number; most: number; ci: [number, number] | null;
  busiest: number[]; time: { hour: number; strength: number; p: number } | null;
};

/** Per day, over the days about which something is known. */
export function statsOf(d: CatData, what: Measure): Stats | null {
  const known = d.days.filter((x) => !needsCheck(what) || x.checked);
  const mine = d.moments.filter((m) => counts(m, what));
  if (!known.length) return null;
  const often = new Map(known.map((x) => [x.day, 0]));
  for (const m of mine) { const day = dayOf(m.ts); if (often.has(day)) often.set(day, often.get(day)! + 1); }
  const v = [...often.values()].sort((a, b) => a - b), n = v.length, mean = v.reduce((a, b) => a + b, 0) / n;
  const sd = n > 1 ? Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1)) : null;
  const half = sd == null ? 0 : ((T95[n - 2] ?? 1.98) * sd) / Math.sqrt(n);
  const hours = Array<number>(24).fill(0);
  for (const m of mine) hours[new Date(m.ts * 1000).getHours()]++;
  const top = Math.max(...hours);
  return { total: mine.length, days: n, mean, sd, median: (v[(n - 1) >> 1] + v[n >> 1]) / 2, least: v[0], most: v[n - 1],
           ci: sd == null ? null : [Math.max(0, mean - half), mean + half], busiest: top > 1 ? hours.flatMap((x, h) => (x === top ? [h] : [])) : [], time: around(mine) };
}

/** The mean time on the clock, how close to it the times are (0: spread evenly, 1: always the same), and the Rayleigh test: how
 * probable such a gathering is if the times were random. */
function around(moments: Moment[]): Stats["time"] {
  const n = moments.length;
  if (n < 10) return null;
  let x = 0, y = 0;
  for (const m of moments) {
    const t = new Date(m.ts * 1000), a = ((t.getHours() + t.getMinutes() / 60) / 24) * 2 * Math.PI;
    x += Math.cos(a);
    y += Math.sin(a);
  }
  const R = Math.hypot(x, y);
  return { hour: ((Math.atan2(y, x) / (2 * Math.PI)) * 24 + 24) % 24, strength: R / n, p: Math.min(1, Math.exp(Math.sqrt(1 + 4 * n + 4 * (n * n - R * R)) - (1 + 2 * n))) };
}

/** Minutes from each to the next one of the same camera. */
export function gaps(moments: Moment[], what: Measure): number[] {
  const last = new Map<string, number>(), found: number[] = [];
  for (const m of moments) {
    if (!counts(m, what)) continue;
    const before = last.get(m.device);
    if (before != null) found.push((m.ts - before) / 60);
    last.set(m.device, m.ts);
  }
  return found;
}

export function csv(d: CatData): string {
  const cell = (s: string) => (/^[=+\-@]/.test(s) ? `'${s}` : s).replace(/^(.*[",\n].*)$/s, (t) => `"${t.replace(/"/g, '""')}"`);
  const says = { cat: "cat", none: "no cat found", perhaps: "only in the description", unknown: "not checked" };
  return ["date,time,camera,alert,cat", ...d.moments.map((m) => [dayOf(m.ts), new Date(m.ts * 1000).toTimeString().slice(0, 8), cell(m.device), m.alert_id, says[m.what]].join(","))].join("\r\n");
}
