// Draws a chart in each of the styles, at the size that it has on the page, so that the text is never shrunk.
import { ReactNode, useLayoutEffect, useRef, useState } from "react";
import { inGallery } from "../pictures";
import { Chart, MEASURES } from "./catalogue";
import { Row, Series, Table, counts, gaps, hourName } from "./table";

type On = (title: string, value: string) => { onPointerMove: (e: React.PointerEvent) => void; onPointerDown: (e: React.PointerEvent) => void; onPointerLeave: () => void };
type Props = { c: Chart; t: Table; w: number; on: On };
type XY = [number, number];

export const show = (v: number | null | undefined) => (v == null ? "not known" : v.toLocaleString(undefined, { maximumFractionDigits: v < 10 ? 2 : 1 }));
const sum = (v: (number | null)[]) => v.reduce<number>((a, b) => a + (b ?? 0), 0);
const first = (r: Row) => r.values[0] ?? 0;
const percent = (v: number, all: number) => `${Math.round((100 * v) / all)}%`;
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const f = (n: number) => Math.round(n * 100) / 100;

/** A chart in the place that it has, with the numbers of what the pointer is on. */
export default function Drawing({ chart, table, label }: { chart: Chart; table: Table; label: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  const [tip, setTip] = useState<{ x: number; y: number; title: string; value: string } | null>(null);
  useLayoutEffect(() => {
    const el = box.current!, measure = () => setW(Math.floor(el.clientWidth));
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  const on: On = (title, value) => {
    const tell = (e: React.PointerEvent) => { const b = box.current!.getBoundingClientRect(); setTip({ x: e.clientX - b.left, y: e.clientY - b.top, title, value }); };
    return { onPointerMove: tell, onPointerDown: tell, onPointerLeave: () => setTip(null) };
  };
  const Style = DRAWINGS[chart.type];
  return (
    <div className="drawing" ref={box} role="group" aria-label={label}>
      {w > 0 && Style && <Style c={chart} t={table} w={Math.max(240, w)} on={on} />}
      {tip && (
        <div className="chart-tip" style={{ top: Math.max(0, tip.y - 52), ...(tip.x > w / 2 ? { right: w - tip.x + 12 } : { left: tip.x + 12 }) }}>
          <div className="muted">{tip.title}</div><strong>{tip.value}</strong>
        </div>
      )}
    </div>
  );
}

const Svg = ({ w, h, children }: { w: number; h: number; children: ReactNode }) => (
  <svg viewBox={`0 0 ${w} ${h}`} width={w} height={h} className="chart drawn" aria-hidden="true">{children}</svg>
);

export function Legend({ items, line }: { items: Series[]; line?: string }) {
  return items.length + (line ? 1 : 0) < 2 ? null : (
    <div className="legend">
      {items.map((s) => <span key={s.name}><span className="key square" style={{ background: s.color }} />{s.name}</span>)}
      {line && <span><span className="key" style={{ background: "var(--text-primary)" }} />{line}</span>}
    </div>
  );
}

// ---------------------------------------------------------------- with axes

const H = 250, TOP = 12, BOTTOM = 26;

/** `whole`: things are counted, so there is no line at a half. */
function scale(w: number, highest: number, n: number, whole: boolean, h = H) {
  const steps = [...(whole ? [] : [0.1, 0.2, 0.5]), 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000], max = Math.max(highest, !whole && highest < 1 && highest > 0 ? 0 : 1);
  const tick = steps.find((s) => max / s <= 5) ?? Math.ceil(max / 5), top = Math.ceil(max / tick - 1e-9) * tick;
  const left = 14 + show(top).length * 7, base = h - BOTTOM, width = (w - left - 6) / n;
  return { left, base, width, top, ticks: Array.from({ length: Math.round(top / tick) + 1 }, (_, i) => f(i * tick)),
           x: (i: number) => left + width * (i + 0.5), y: (v: number) => base - (v / top) * (base - TOP) };
}
type Scale = ReturnType<typeof scale>;

function Axes({ s, w, rows, h = H }: { s: Scale; w: number; rows: { short: string }[]; h?: number }) {
  const every = Math.ceil((Math.max(...rows.map((r) => Math.min(r.short.length, 12))) * 6.6 + 10) / s.width);
  return (
    <>
      {s.ticks.map((v) => (
        <g key={v}><line x1={s.left} x2={w - 6} y1={s.y(v)} y2={s.y(v)} className="grid" /><text x={s.left - 6} y={s.y(v) + 4} textAnchor="end">{show(v)}</text></g>
      ))}
      {rows.map((r, i) => i % every === 0 && <text key={i} x={s.x(i)} y={h - 8} textAnchor="middle">{cut(r.short, 12)}</text>)}
    </>
  );
}

/** A column with round upper corners, from `y` down to `base`. */
function column(x: number, y: number, width: number, base: number) {
  const r = Math.max(0, Math.min(4, width / 2, base - y));
  return `M${f(x)} ${f(base)}V${f(y + r)}q0 ${-r} ${r} ${-r}h${f(width - 2 * r)}q${r} 0 ${r} ${r}V${f(base)}z`;
}
/** With more than eight, colours would repeat. */
const single = (c: Chart, t: Table, r: Row) => ((c.colourful && t.rows.length <= 8) || c.by === "result" ? r.color : t.series[0].color);

function Columns({ c, t, w, on }: Props) {
  const s = scale(w, Math.max(...t.rows.map(first)), t.rows.length, !c.average), bar = Math.min(24, s.width - 2);
  return (
    <Svg w={w} h={H}>
      <Axes s={s} w={w} rows={t.rows} />
      {t.rows.map((r, i) => (
        <g key={i} {...on(r.name, show(r.values[0]))}>
          <rect x={s.x(i) - s.width / 2} y={TOP} width={s.width} height={s.base - TOP} fill="transparent" />
          {first(r) > 0 && <path d={column(s.x(i) - bar / 2, s.y(first(r)), bar, s.base)} fill={single(c, t, r)} />}
        </g>
      ))}
    </Svg>
  );
}

function Stacked({ c, t, w, on }: Props) {
  const s = scale(w, Math.max(...t.rows.map((r) => sum(r.values))), t.rows.length, !c.average), bar = Math.min(24, s.width - 2);
  return (
    <>
      <Legend items={t.series} />
      <Svg w={w} h={H}>
        <Axes s={s} w={w} rows={t.rows} />
        {t.rows.map((r, i) => {
          let from = 0;
          const last = r.values.reduce<number>((a, v, k) => (v ? k : a), -1);
          return (
            <g key={i}>
              {r.values.map((v, k) => {
                if (!v) return null;
                const base = s.y(from) - (from ? 2 : 0), y = Math.min(base - 1, s.y(from + v));
                from += v;
                return <path key={k} d={k === last ? column(s.x(i) - bar / 2, y, bar, base) : `M${f(s.x(i) - bar / 2)} ${f(base)}V${f(y)}h${f(bar)}V${f(base)}z`}
                             fill={t.series[k].color} {...on(`${r.name}, ${t.series[k].name}`, `${show(v)} of ${show(sum(r.values))}`)} />;
              })}
            </g>
          );
        })}
      </Svg>
    </>
  );
}

function Grouped({ c, t, w, on }: Props) {
  const s = scale(w, Math.max(...t.rows.flatMap((r) => r.values.map((v) => v ?? 0))), t.rows.length, !c.average), n = t.series.length;
  const bar = Math.max(1, Math.min(24, (s.width * 0.8) / n - 2));
  return (
    <>
      <Legend items={t.series} />
      <Svg w={w} h={H}>
        <Axes s={s} w={w} rows={t.rows} />
        {t.rows.map((r, i) => r.values.map((v, k) => v ? (
          <path key={`${i}-${k}`} d={column(s.x(i) + (k - n / 2) * (bar + 2) + 1, s.y(v), bar, s.base)} fill={t.series[k].color} {...on(`${r.name}, ${t.series[k].name}`, show(v))} />
        ) : null))}
      </Svg>
    </>
  );
}

/** Hills and triangles: the height is the value, as with columns. */
const shaped = (path: (x: number, y: number, half: number, base: number) => string) => function Shaped({ c, t, w, on }: Props) {
  const s = scale(w, Math.max(...t.rows.map(first)), t.rows.length, !c.average), half = Math.min(45, s.width / 2 - 1);
  return (
    <Svg w={w} h={H}>
      <Axes s={s} w={w} rows={t.rows} />
      {t.rows.map((r, i) => first(r) > 0 && <path key={i} d={path(s.x(i), s.y(first(r)), half, s.base)} fill={single(c, t, r)} {...on(r.name, show(r.values[0]))} />)}
    </Svg>
  );
};
const Curved = shaped((x, y, h, base) => `M${f(x - h)} ${base}C${f(x - h * 0.45)} ${base} ${f(x - h * 0.5)} ${f(y)} ${f(x)} ${f(y)}S${f(x + h * 0.45)} ${base} ${f(x + h)} ${base}z`);
const Triangle = shaped((x, y, h, base) => `M${f(x - h)} ${base}L${f(x)} ${f(y)}L${f(x + h)} ${base}z`);

type Way = "line" | "stepped" | "spline";
const lines = (way: Way) => function Lines({ c, t, w, on }: Props) {
  const s = scale(w, Math.max(...t.rows.flatMap((r) => r.values.map((v) => v ?? 0))), t.rows.length, !c.average);
  return (
    <>
      <Legend items={t.series} />
      <Svg w={w} h={H}>
        <Axes s={s} w={w} rows={t.rows} />
        {t.series.map((x, k) => <Line key={x.name} s={s} way={way} values={t.rows.map((r) => r.values[k])} color={x.color} />)}
        {t.rows.map((r, i) => (
          <rect key={i} x={s.x(i) - s.width / 2} y={TOP} width={s.width} height={s.base - TOP} fill="transparent"
                {...on(r.name, t.series.map((x, k) => (t.series.length > 1 ? `${x.name}: ` : "") + show(r.values[k])).join(" · "))} />
        ))}
      </Svg>
    </>
  );
};

/** Where nothing is known the line has a gap. */
function Line({ s, values, color, way }: { s: Scale; values: (number | null)[]; color: string; way: Way }) {
  const runs: XY[][] = [[]];
  values.forEach((v, i) => { if (v == null) runs.push([]); else runs[runs.length - 1].push([s.x(i), s.y(v)]); });
  return (
    <g>
      {runs.map((p, i) => p.length > 1 && <path key={i} d={way === "stepped" ? steps(p) : way === "spline" ? spline(p) : `M${p.map(([x, y]) => `${f(x)} ${f(y)}`).join("L")}`} className="series" style={{ stroke: color }} />)}
      {runs.flat().map(([x, y], i) => (values.length <= 31 || runs.some((r) => r.length === 1 && r[0][0] === x)) && <circle key={i} cx={x} cy={y} r="4" fill={color} className="ringed" />)}
    </g>
  );
}
const steps = (p: XY[]) => p.reduce((d, [x, y], i) => (i ? `${d}H${f((p[i - 1][0] + x) / 2)}V${f(y)}H${f(x)}` : `M${f(x)} ${f(y)}`), "");
/** Monotone between the points: it never shows a peak that is not in the data. */
function spline(p: XY[]) {
  const d = p.slice(1).map(([x, y], i) => (y - p[i][1]) / (x - p[i][0]));
  const m = p.map((_, i) => { const a = d[i - 1], b = d[i]; return a == null ? b : b == null ? a : a * b <= 0 ? 0 : (2 * a * b) / (a + b); });
  return p.slice(1).reduce((s, [x, y], i) => { const [x0, y0] = p[i], h = (x - x0) / 3; return `${s}C${f(x0 + h)} ${f(y0 + m[i] * h)} ${f(x - h)} ${f(y - m[i + 1] * h)} ${f(x)} ${f(y)}`; }, `M${f(p[0][0])} ${f(p[0][1])}`);
}

function Combination({ c, t, w, on }: Props) {
  const two = t.series.length > 1;
  const line = t.rows.map((r, i) => {
    if (two) return r.values[1];
    const near = t.rows.slice(Math.max(0, i - 1), i + 2).map((x) => x.values[0]).filter((v) => v != null);
    return near.length ? sum(near) / near.length : null;
  });
  const s = scale(w, Math.max(...t.rows.map(first), ...line.map((v) => v ?? 0)), t.rows.length, !c.average), bar = Math.min(24, s.width - 2);
  const name = two ? t.series[1].name : c.by === "day" ? "Average with the day before and after" : "Average with the neighbours";
  return (
    <>
      <Legend items={[t.series[0]]} line={name} />
      <Svg w={w} h={H}>
        <Axes s={s} w={w} rows={t.rows} />
        {t.rows.map((r, i) => first(r) > 0 && <path key={i} d={column(s.x(i) - bar / 2, s.y(first(r)), bar, s.base)} fill={t.series[0].color} />)}
        <Line s={s} way="line" values={line} color="var(--text-primary)" />
        {t.rows.map((r, i) => <rect key={i} x={s.x(i) - s.width / 2} y={TOP} width={s.width} height={s.base - TOP} fill="transparent"
                                    {...on(r.name, `${t.series[0].name}: ${show(r.values[0])} · ${two ? t.series[1].name : "Average"}: ${show(line[i])}`)} />)}
      </Svg>
    </>
  );
}

const BIN = 30, BINS = 24; // minutes; half a day

function Histogram({ c, t, w, on }: Props) {
  const all = gaps(t.moments, c.measures[0]), n = Array<number>(BINS).fill(0), longer = all.filter((g) => g >= BIN * BINS).length;
  for (const g of all) if (g < BIN * BINS) n[Math.floor(g / BIN)]++;
  const s = scale(w, Math.max(...n), BINS, true), time = (i: number) => `${(i * BIN) / 60} h`, every = Math.ceil(44 / s.width / 2) * 2;
  return (
    <>
      <Svg w={w} h={H}>
        <Axes s={s} w={w} rows={[{ short: "" }]} />
        {n.map((v, i) => <path key={i} d={v ? column(s.left + s.width * i + 1, s.y(v), s.width - 2, s.base) : ""} fill={t.series[0].color} {...on(`${time(i)} to ${time(i + 1)}`, `${v} times`)} />)}
        {Array.from({ length: BINS + 1 }, (_, i) => i % every === 0 && <text key={i} x={s.left + s.width * i} y={H - 8} textAnchor={i === BINS ? "end" : "middle"}>{time(i)}</text>)}
      </Svg>
      <p className="muted small">{all.length ? `The time from one to the next, in steps of ${BIN} minutes.${longer ? ` ${longer} of ${all.length} were longer than ${(BIN * BINS) / 60} hours.` : ""}` : "There must be two or more for this chart."}</p>
    </>
  );
}

function Bars({ c, t, w, on }: Props) {
  const step = 26, h = t.rows.length * step + 6, left = Math.min(w * 0.36, Math.max(...t.rows.map((r) => r.short.length)) * 6.8 + 12), room = w - left - 48;
  const max = Math.max(...t.rows.map(first), 1e-9);
  return (
    <Svg w={w} h={h}>
      {t.rows.map((r, i) => {
        const y = i * step + 6, len = (first(r) / max) * room, q = Math.min(4, len);
        return (
          <g key={i} {...on(r.name, show(r.values[0]))}>
            <rect x="0" y={y - 3} width={w} height={step} fill="transparent" />
            <text x={left - 8} y={y + 13} textAnchor="end">{cut(r.short, Math.floor(left / 6.8))}</text>
            {len > 0 && <path d={`M${left} ${y}h${f(len - q)}q${q} 0 ${q} ${q}v${18 - 2 * q}q0 ${q} ${-q} ${q}H${left}z`} fill={single(c, t, r)} />}
            <text x={left + len + 6} y={y + 13} className="strong">{r.values[0] == null ? "—" : show(r.values[0])}</text>
          </g>
        );
      })}
      <line x1={left} x2={left} y1="0" y2={h} className="grid" />
    </Svg>
  );
}

function Tornado({ t, w, on }: Props) {
  const step = 26, h = t.rows.length * step + 6, middle = Math.min(110, Math.max(...t.rows.map((r) => r.short.length)) * 6.8 + 16), room = (w - middle) / 2 - 36;
  const max = Math.max(...t.rows.flatMap((r) => r.values.map((v) => v ?? 0)), 1e-9);
  return (
    <>
      <Legend items={t.series} />
      <Svg w={w} h={h}>
        {t.rows.map((r, i) => (
          <g key={i}>
            <text x={w / 2} y={i * step + 19} textAnchor="middle">{cut(r.short, 14)}</text>
            {[0, 1].map((k) => {
              const v = r.values[k] ?? 0, len = (v / max) * room, side = k ? 1 : -1, x = w / 2 + (side * middle) / 2, q = Math.min(4, len), y = i * step + 6;
              return (
                <g key={k} {...on(`${r.name}, ${t.series[k].name}`, show(r.values[k]))}>
                  {len > 0 && <path d={`M${x} ${y}h${f(side * (len - q))}q${side * q} 0 ${side * q} ${q}v${18 - 2 * q}q0 ${q} ${-side * q} ${q}H${x}z`} fill={t.series[k].color} />}
                  <text x={x + side * (len + 6)} y={y + 13} textAnchor={k ? "start" : "end"} className="strong">{r.values[k] == null ? "—" : show(r.values[k])}</text>
                </g>
              );
            })}
          </g>
        ))}
      </Svg>
    </>
  );
}

// ---------------------------------------------------------------- round

/** `a`: a part of the whole turn, from the top, clockwise. */
const at = (cx: number, cy: number, r: number, a: number): XY => [f(cx + r * Math.sin(2 * Math.PI * a)), f(cy - r * Math.cos(2 * Math.PI * a))];
function ring(cx: number, cy: number, r0: number, r1: number, a: number, b: number) {
  const z = Math.min(b, a + 0.9999), big = z - a > 0.5 ? 1 : 0, [p, q, r, s] = [at(cx, cy, r1, a), at(cx, cy, r1, z), at(cx, cy, r0, z), at(cx, cy, r0, a)];
  return `M${p}A${r1} ${r1} 0 ${big} 1 ${q}L${r}${r0 ? `A${r0} ${r0} 0 ${big} 0 ${s}` : ""}z`;
}

function Circular({ c, t, w, on }: Props) {
  const R = Math.min(w / 2 - 6, 130), h = 2 * R + 8, cx = w / 2, cy = h / 2, wide = Math.min(16, (R - 22) / t.rows.length - 4), max = Math.max(...t.rows.map(first), 1e-9);
  return (
    <Svg w={w} h={h}>
      {t.rows.map((r, i) => {
        const r1 = R - i * (wide + 4), part = (first(r) / max) * 0.75; // three quarters: the names are in the fourth
        return (
          <g key={i} {...on(r.name, show(r.values[0]))}>
            <path d={ring(cx, cy, r1 - wide, r1, 0, 0.75)} className="track" />
            {part > 0 && <path d={ring(cx, cy, r1 - wide, r1, 0, part)} fill={single(c, t, r)} />}
            <text x={cx - 6} y={cy - r1 + wide / 2 + 4} textAnchor="end">{cut(r.short, 12)} <tspan className="strong">{r.values[0] == null ? "—" : show(r.values[0])}</tspan></text>
          </g>
        );
      })}
    </Svg>
  );
}

function Speedometer({ t, w, on }: Props) {
  const R = Math.min(w / 2 - 24, 140), cx = w / 2, cy = R + 14, now = t.rows[t.rows.length - 1], v = now?.values[0] ?? null;
  const best = t.rows.reduce((a, b) => (first(b) > first(a) ? b : a), t.rows[0]), max = Math.max(first(best), 1), turn = (x: number) => -0.3 + 0.6 * x, parts = 6;
  const [nx, ny] = at(cx, cy, R * 0.8, turn((v ?? 0) / max)), [ax, ay] = at(cx, cy, 6, turn((v ?? 0) / max) + 0.25), [bx, by] = at(cx, cy, 6, turn((v ?? 0) / max) - 0.25);
  const low = at(cx, cy, R * 0.8, -0.32), high = at(cx, cy, R * 0.8, 0.32);
  return (
    <Svg w={w} h={cy + 66}>
      <g {...on(now?.name ?? "", `${show(v)}, the highest day had ${show(max)}`)}>
        {Array.from({ length: parts }, (_, i) => <path key={i} d={ring(cx, cy, R * 0.66, R, turn(i / parts) + 0.002, turn((i + 1) / parts) - 0.002)} style={{ fill: `color-mix(in srgb, var(--c1) ${25 + 15 * i}%, var(--surface-1))` }} />)}
        {v != null && <path d={`M${nx} ${ny}L${ax} ${ay}L${bx} ${by}z`} className="needle" />}
        <circle cx={cx} cy={cy} r="9" className="needle" />
        <text x={low[0]} y={low[1] + 14} textAnchor="middle">0</text><text x={high[0]} y={high[1] + 14} textAnchor="middle">{show(max)}</text>
        <text x={cx} y={cy + 38} textAnchor="middle" className="figure">{v == null ? "—" : show(v)}</text>
        <text x={cx} y={cy + 58} textAnchor="middle">{now?.name}{v == null ? ", nothing checked yet" : ""}</text>
      </g>
    </Svg>
  );
}

/** Names around a circle, beside what they belong to and never on top of each other. */
function Around({ cx, cy, r, w, h, items }: { cx: number; cy: number; r: number; w: number; h: number; items: { a: number; text: string; value: string }[] }) {
  const sides = [items.filter((x) => x.a < 0.5), items.filter((x) => x.a >= 0.5)];
  return (
    <>
      {sides.map((side, k) => {
        const placed = apart(side.map((x) => ({ ...x, y: at(cx, cy, r + 12, x.a)[1] })), 16, 12, h - 6);
        return placed.map((x) => {
          const [px, py] = at(cx, cy, r + 2, x.a), dy = Math.min(1, Math.abs(x.y - cy) / (r + 12)), lx = cx + (k ? -1 : 1) * ((r + 12) * Math.sqrt(1 - dy * dy) + 4);
          const size = Math.floor((k ? lx : w - lx) / 6.8) - x.value.length - 1;
          return (
            <g key={x.a}>
              <path d={`M${px} ${py}L${f(lx - (k ? -2 : 2))} ${f(x.y - 4)}`} className="leader" />
              <text x={f(lx)} y={f(x.y)} textAnchor={k ? "end" : "start"}>{cut(x.text, Math.max(3, size))} <tspan className="strong">{x.value}</tspan></text>
            </g>
          );
        });
      })}
    </>
  );
}
/** Moves labels up and down until there is room for each. */
function apart<T extends { y: number }>(items: T[], least: number, top: number, bottom: number): T[] {
  const s = [...items].sort((a, b) => a.y - b.y).map((x) => ({ ...x }));
  s.forEach((x, i) => { x.y = Math.max(x.y, i ? s[i - 1].y + least : top); });
  for (let i = s.length - 1, limit = bottom; i >= 0; i--, limit = s[i + 1].y - least) s[i].y = Math.min(s[i].y, limit);
  return s;
}

/** Those with a value, and where each begins and ends in the whole. */
function shares(t: Table) {
  const all = sum(t.rows.map(first));
  let from = 0;
  return { all, parts: t.rows.filter((r) => first(r) > 0).map((r) => { const a = from / all; from += first(r); return { r, v: first(r), a, b: from / all }; }) };
}

const slices = (hole: number) => function Slices({ t, w, on }: Props) {
  const R = Math.min(w * 0.26, 100), h = 2 * R + 60, cx = w / 2, cy = h / 2, { all, parts } = shares(t);
  return (
    <Svg w={w} h={h}>
      {parts.map(({ r, v, a, b }) => <path key={r.name} d={ring(cx, cy, R * hole, R, a, b)} fill={r.color} className="part" {...on(r.name, `${show(v)}, ${percent(v, all)}`)} />)}
      {hole > 0 && <><text x={cx} y={cy + 6} textAnchor="middle" className="figure">{show(all)}</text><text x={cx} y={cy + 22} textAnchor="middle">in all</text></>}
      <Around cx={cx} cy={cy} r={R} w={w} h={h} items={parts.map(({ r, v, a, b }) => ({ a: (a + b) / 2, text: r.short, value: percent(v, all) }))} />
    </Svg>
  );
};

function Cycle({ c, t, w, on }: Props) {
  const R = Math.min(w * 0.26, 100), r0 = R * 0.52, h = 2 * R + 60, cx = w / 2, cy = h / 2, n = t.rows.length, tip = 0.035, mid = (R + r0) / 2;
  const arrow = (a: number, b: number) => {
    const p = [at(cx, cy, R, a), at(cx, cy, R, b), at(cx, cy, mid, b + tip), at(cx, cy, r0, b), at(cx, cy, r0, a), at(cx, cy, mid, a + tip)];
    return `M${p[0]}A${R} ${R} 0 0 1 ${p[1]}L${p[2]}L${p[3]}A${r0} ${r0} 0 0 0 ${p[4]}L${p[5]}z`;
  };
  return (
    <Svg w={w} h={h}>
      {t.rows.map((r, i) => <path key={i} d={arrow(i / n, (i + 1) / n)} fill={c.colourful ? r.color : `color-mix(in srgb, ${t.series[0].color} ${f(15 + 85 * (first(r) / Math.max(...t.rows.map(first), 1e-9)))}%, var(--surface-1))`} className="part" {...on(r.name, show(r.values[0]))} />)}
      <Around cx={cx} cy={cy} r={R} w={w} h={h} items={t.rows.map((r, i) => ({ a: (i + 0.5) / n, text: r.short, value: r.values[0] == null ? "—" : show(r.values[0]) }))} />
    </Svg>
  );
}

function Radial({ t, w, on }: Props) {
  const R = Math.min(w / 2 - 20, 130), r0 = R * 0.32, h = 2 * R + 36, cx = w / 2, cy = h / 2, max = Math.max(...t.rows.map(first), 1e-9);
  return (
    <Svg w={w} h={h}>
      {[0.5, 1].map((x) => <circle key={x} cx={cx} cy={cy} r={r0 + (R - r0) * x} className="grid" fill="none" />)}
      <circle cx={cx} cy={cy} r={r0 - 2} className="grid" fill="none" />
      {t.rows.map((r, i) => (
        <g key={i} {...on(r.name, show(r.values[0]))}>
          <path d={ring(cx, cy, r0, R, i / 24, (i + 1) / 24)} fill="transparent" />
          {first(r) > 0 && <path d={ring(cx, cy, r0, r0 + ((R - r0) * first(r)) / max, (i + 0.1) / 24, (i + 0.9) / 24)} fill={t.series[0].color} />}
        </g>
      ))}
      {[0, 3, 6, 9, 12, 15, 18, 21].map((x) => { const [px, py] = at(cx, cy, R + 11, x / 24); return <text key={x} x={px} y={py + 4} textAnchor="middle">{x}</text>; })}
      <text x={cx} y={cy + 4} textAnchor="middle">hour</text>
      <text x={w - 2} y={h - 4} textAnchor="end">outer circle: {show(max)}</text>
    </Svg>
  );
}

function Half({ t, w, on }: Props) {
  const n = t.rows.length, across = Math.min(n, Math.max(2, Math.floor(w / 96))), cell = w / across, R = Math.min(cell / 2 - 6, 54), high = 2 * R + 40;
  const max = Math.max(...t.rows.flatMap((r) => r.values.map((v) => v ?? 0)), 1e-9);
  return (
    <>
      <Legend items={t.series} />
      <Svg w={w} h={Math.ceil(n / across) * high}>
        {t.rows.map((r, i) => {
          const cx = cell * ((i % across) + 0.5), cy = Math.floor(i / across) * high + R + 18;
          return (
            <g key={i}>
              <text x={cx} y={cy - R - 6} textAnchor="middle">{cut(r.short, Math.floor(cell / 7))}</text>
              {[0, 1].map((k) => { const q = R * Math.sqrt((r.values[k] ?? 0) / max), y = cy + (k ? 1 : -1); return q > 0 && <path key={k} d={`M${f(cx - q)} ${y}A${f(q)} ${f(q)} 0 0 ${k ? 0 : 1} ${f(cx + q)} ${y}z`} fill={t.series[k].color} {...on(`${r.name}, ${t.series[k].name}`, show(r.values[k]))} />; })}
              <text x={cx} y={cy + R + 14} textAnchor="middle" className="strong">{r.values.map((v) => (v == null ? "—" : show(v))).join(" / ")}</text>
            </g>
          );
        })}
      </Svg>
    </>
  );
}

function Bubbles({ t, w, on }: Props) {
  const R = Math.min(w * 0.3, 120), cx = w * 0.36, base = 2 * R + 6, max = Math.max(...t.rows.map(first), 1e-9);
  const rows = t.rows.filter((r) => first(r) > 0).sort((a, b) => first(b) - first(a)).map((r) => ({ r, q: R * Math.sqrt(first(r) / max) }));
  const names = apart(rows.map((x) => ({ ...x, y: base - 2 * x.q + 8 })), 18, 12, base);
  return (
    <Svg w={w} h={base + 6}>
      {rows.map(({ r, q }) => <circle key={r.name} cx={cx} cy={base - q} r={f(q)} fill={r.color} className="part" {...on(r.name, show(r.values[0]))} />)}
      {names.map(({ r, q, y }) => (
        <g key={r.name}><path d={`M${cx} ${f(base - 2 * q + 1)}L${f(cx + R + 8)} ${f(y - 4)}`} className="leader over" /><text x={cx + R + 12} y={f(y)}>{cut(r.short, Math.floor((w - cx - R) / 7) - 5)} <tspan className="strong">{show(r.values[0])}</tspan></text></g>
      ))}
    </Svg>
  );
}

function Pyramid({ t, w, on }: Props) {
  const h = 220, half = Math.min(w * 0.3, 130), cx = half + 4, all = sum(t.rows.map(first)), depth = (part: number) => h * Math.sqrt(part); // the area is the share
  let from = 0;
  const layers = t.rows.filter((r) => first(r) > 0).sort((a, b) => first(a) - first(b)).map((r) => { const a = depth(from / all); from += first(r); return { r, a, b: depth(from / all) }; });
  const x = (y: number) => (half * y) / h, names = apart(layers.map((l) => ({ ...l, y: (l.a + l.b) / 2 + 8 })), 17, 12, h + 6);
  return (
    <Svg w={w} h={h + 10}>
      {layers.map(({ r, a, b }) => <path key={r.name} d={`M${f(cx - x(a))} ${f(a + 4)}H${f(cx + x(a))}L${f(cx + x(b))} ${f(b + 4)}H${f(cx - x(b))}z`} fill={r.color} className="part" {...on(r.name, `${show(r.values[0])}, ${percent(first(r), all)}`)} />)}
      {names.map(({ r, a, b, y }) => (
        <g key={r.name}><path d={`M${f(cx + x((a + b) / 2) + 2)} ${f((a + b) / 2 + 4)}L${cx + half + 8} ${f(y - 4)}`} className="leader" />
          <text x={cx + half + 12} y={f(y)}>{cut(r.short, Math.floor((w - cx - half) / 7) - 6)} <tspan className="strong">{percent(first(r), all)}</tspan></text></g>
      ))}
    </Svg>
  );
}

// ---------------------------------------------------------------- cats

const HEAD_AND_BODY = "M30 6L42 19Q50 16 58 19L70 6L73 32Q73 44 63 49Q80 62 79 96L21 96Q20 62 37 49Q27 44 27 32Z";
const TAIL = "M74 96Q99 95 95 72Q92 61 85 64Q81 67 86 73Q89 84 74 85Z";
const Cat = ({ x, y, size, fill }: { x: number; y: number; size: number; fill: string }) => (
  <path d={`${HEAD_AND_BODY}${TAIL}`} transform={`translate(${f(x)} ${f(y)}) scale(${f(size) / 100})`} fill={fill} />
);

function Area({ c, t, w, on }: Props) {
  const n = t.rows.length, across = w / n >= 62 ? n : Math.ceil(n / 2), cell = w / across, size = Math.min(cell - 6, 130), high = size + 40, max = Math.max(...t.rows.map(first), 1e-9);
  return (
    <Svg w={w} h={Math.ceil(n / across) * high}>
      {t.rows.map((r, i) => {
        const s = size * Math.sqrt(first(r) / max), cx = cell * ((i % across) + 0.5), base = Math.floor(i / across) * high + size;
        return (
          <g key={i} {...on(r.name, show(r.values[0]))}>
            {s > 0 && <Cat x={cx - s / 2} y={base - s * 0.96} size={s} fill={single(c, t, r)} />}
            <text x={cx} y={base + 16} textAnchor="middle">{cut(r.short, Math.floor(cell / 7))}</text><text x={cx} y={base + 32} textAnchor="middle" className="strong">{r.values[0] == null ? "—" : show(r.values[0])}</text>
          </g>
        );
      })}
    </Svg>
  );
}

const ICONS = 20;
/** Whole cats for each part: as many as fit, the rest to those that are closest to one more. */
function icons(parts: { a: number; b: number }[]) {
  const exact = parts.map((p) => (p.b - p.a) * ICONS), n = exact.map(Math.floor);
  const next = exact.map((x, i) => [x - n[i], i]).sort((a, b) => b[0] - a[0]);
  for (let k = 0, left = ICONS - sum(n); k < left; k++) n[next[k % next.length][1]]++;
  return n;
}
function Fraction({ t, w, on }: Props) {
  const { all, parts } = shares(t), n = icons(parts), whose = parts.flatMap((p, i) => Array<typeof p>(n[i]).fill(p)), size = Math.min(56, w / 10 - 2), step = w / 10;
  return (
    <>
      <Svg w={w} h={2 * size + 16}>{whose.map((p, i) => <g key={i} {...on(p.r.name, `${show(p.v)}, ${percent(p.v, all)}`)}><Cat x={(i % 10) * step + (step - size) / 2} y={Math.floor(i / 10) * (size + 10) + 2} size={size} fill={p.r.color} /></g>)}</Svg>
      <Shares parts={parts} all={all} />
    </>
  );
}
const Shares = ({ parts, all }: { parts: { r: Row; v: number }[]; all: number }) => (
  <div className="legend">{parts.map(({ r, v }) => <span key={r.name}><span className="key square" style={{ background: r.color }} />{r.short} <strong>{percent(v, all)}</strong></span>)}</div>
);

function Figure({ t, w, on, c }: Props) {
  const { all, parts } = shares(t), size = 220, x0 = Math.max(0, w * 0.32 - size / 2), id = `cat-${c.id}-${w}`, y = (p: number) => 13 + p * (size * 0.9); // from the ears to the paws
  const names = apart(parts.map((p) => ({ ...p, y: (y(p.a) + y(p.b)) / 2 + 4 })), 17, 14, size);
  return (
    <>
      <Svg w={w} h={size}>
        <clipPath id={id}><path d={`${HEAD_AND_BODY}${TAIL}`} transform={`translate(${f(x0)} 0) scale(${size / 100})`} /></clipPath>
        <g clipPath={`url(#${id})`}>{parts.map((p) => <rect key={p.r.name} x={x0} y={f(y(p.a)) + 1} width={size} height={Math.max(1, f(y(p.b) - y(p.a)) - 2)} fill={p.r.color} {...on(p.r.name, `${show(p.v)}, ${percent(p.v, all)}`)} />)}</g>
        {names.map((p) => <g key={p.r.name}><path d={`M${f(x0 + size * 0.8)} ${f((y(p.a) + y(p.b)) / 2)}L${f(x0 + size + 4)} ${f(p.y - 4)}`} className="leader" /><text x={x0 + size + 8} y={f(p.y)}>{cut(p.r.short, Math.floor((w - x0 - size) / 7) - 5)} <tspan className="strong">{percent(p.v, all)}</tspan></text></g>)}
      </Svg>
      <p className="muted small">The height of a layer is its share.</p>
    </>
  );
}

// ---------------------------------------------------------------- time

function Timeline({ c, t, w, on }: Props) {
  const what = c.measures[0], n = Math.max(2, Math.min(12, Math.floor(w / 74))), found = t.moments.filter((m) => counts(m, what)).slice(-n), base = 170;
  if (!found.length) return null;
  const a = found[0].ts, b = found[found.length - 1].ts, x = (ts: number) => (b === a ? w / 2 : 30 + ((ts - a) / (b - a)) * (w - 60));
  const clock = (ts: number) => new Date(ts * 1000).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }), day = (ts: number) => new Date(ts * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short" });
  return (
    <Svg w={w} h={base + 26}>
      <line x1="10" x2={w - 10} y1={base} y2={base} className="axis" /><path d={`M${w - 10} ${base - 4}l8 4l-8 4z`} className="needle" />
      {found.map((m, i) => {
        const px = found.length === 1 ? w / 2 : 34 + (i * (w - 68)) / (found.length - 1), py = 34 + (i % 3) * 34; // evenly, with a line to the true time
        return (
          <a key={`${m.device}-${m.alert_id}`} href={inGallery(m.device, m.alert_id)} aria-label={`${MEASURES[what].name}, ${day(m.ts)}, ${clock(m.ts)}`} {...on(`${day(m.ts)}, ${m.device}`, clock(m.ts))}>
            <path d={`M${f(px)} ${py + 14}V${base - 34}L${f(x(m.ts))} ${base}`} className="leader" />
            <path d={`M${f(px)} ${py + 17}C${f(px - 5)} ${py + 6} ${f(px - 12)} ${py + 3} ${f(px - 12)} ${py - 6}a12 12 0 0 1 24 0C${f(px + 12)} ${py + 3} ${f(px + 5)} ${py + 6} ${f(px)} ${py + 17}z`} fill={MEASURES[what].color} />
            <circle cx={f(px)} cy={py - 6} r="4" className="hole" /><circle cx={f(x(m.ts))} cy={base} r="4" fill={MEASURES[what].color} className="ringed" />
            <text x={f(px)} y={py - 22} textAnchor="middle" className="strong">{clock(m.ts)}</text>
          </a>
        );
      })}
      <text x="10" y={base + 20}>{day(a)}, {clock(a)}</text>{b > a && <text x={w - 10} y={base + 20} textAnchor="end">{day(b)}, {clock(b)}</text>}
    </Svg>
  );
}

const LEVELS = 5, FINE = 5;
/** The hours across and the days of the week down, smoothed like the heights on a hiking map. */
function Isoline({ c, t, w, on }: Props) {
  const h = 7 * 32 + 34, left = 44, right = 8, top = 6, high = h - top - 28, cells = Array.from({ length: 7 }, () => Array<number>(24).fill(0));
  for (const m of t.moments) if (counts(m, c.measures[0])) { const d = new Date(m.ts * 1000); cells[(d.getDay() + 6) % 7][d.getHours()]++; }
  const nx = 24 * 2, ny = 7 * FINE, bell = (x: number, s: number) => Math.exp((-x * x) / (2 * s * s));
  const across = Array.from({ length: nx + 1 }, (_, i) => { const at = i / 2; const k = Array.from({ length: 24 }, (_, x) => { const far = Math.abs(at - x - 0.5); return bell(Math.min(far, 24 - far), 0.9); }), s = sum(k); return k.map((v) => v / s); });
  const down = Array.from({ length: ny + 1 }, (_, j) => { const k = Array.from({ length: 7 }, (_, y) => bell(j / FINE - y - 0.5, 0.45)), s = sum(k); return k.map((v) => v / s); });
  const rows = cells.map((row) => across.map((k) => sum(k.map((v, i) => v * row[i])))), field = down.map((k) => across.map((_, i) => sum(k.map((v, y) => v * rows[y][i]))));
  const max = Math.max(...field.flat(), 1e-9), X = (i: number) => left + (i / nx) * (w - left - right), Y = (j: number) => top + (j / ny) * high;
  const paint = (k: number) => `color-mix(in srgb, ${t.series[0].color} ${10 + 18 * k}%, var(--surface-1))`, names = weekdays();
  return (
    <>
      <Svg w={w} h={h}>
        <rect x={left} y={top} width={w - left - right} height={high} style={{ fill: paint(0) }} />
        {Array.from({ length: LEVELS - 1 }, (_, k) => { const { land, shore } = above(field, (max * (k + 1)) / LEVELS, X, Y); return <g key={k}><path d={land} style={{ fill: paint(k + 1), stroke: paint(k + 1) }} strokeWidth=".7" /><path d={shore} className="shore" /></g>; })}
        {names.map((d, y) => <text key={d} x={left - 8} y={top + (high * (y + 0.5)) / 7 + 4} textAnchor="end">{d}</text>)}
        {[0, 3, 6, 9, 12, 15, 18, 21, 24].map((x) => <text key={x} x={X(x * 2)} y={h - 8} textAnchor={x === 24 ? "end" : "middle"}>{x}</text>)}
        {cells.map((row, y) => row.map((v, x) => <rect key={`${y}-${x}`} x={X(x * 2)} y={top + (high * y) / 7} width={(w - left - right) / 24} height={high / 7} fill="transparent" {...on(`${names[y]}, ${hourName(x)} to ${hourName(x + 1)}`, `${v} in this period`)} />))}
      </Svg>
      <div className="legend"><span>few</span>{Array.from({ length: LEVELS }, (_, k) => <span key={k} className="key square" style={{ background: paint(k) }} />)}<span>many</span></div>
      <p className="muted small">Smoothed over the neighbouring hours and days. Point at a place for its exact number.</p>
    </>
  );
}
const weekdays = () => Array.from({ length: 7 }, (_, i) => new Date(2024, 0, 1 + i).toLocaleDateString(undefined, { weekday: "short" }));

/** The area where the field is at least `level`, and the line around it. */
function above(field: number[][], level: number, X: (i: number) => number, Y: (j: number) => number) {
  let land = "", shore = "";
  for (let j = 0; j + 1 < field.length; j++) {
    for (let i = 0; i + 1 < field[0].length; i++) {
      const corners = [[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]], v = corners.map(([x, y]) => field[y][x]), shape: string[] = [], edge: string[] = [];
      corners.forEach(([x, y], n) => {
        const m = (n + 1) % 4, [x2, y2] = corners[m];
        if (v[n] >= level) shape.push(`${f(X(x))} ${f(Y(y))}`);
        if (v[n] >= level !== v[m] >= level) { const k = (level - v[n]) / (v[m] - v[n]), p = `${f(X(x + (x2 - x) * k))} ${f(Y(y + (y2 - y) * k))}`; shape.push(p); edge.push(p); }
      });
      if (shape.length > 2) land += `M${shape.join("L")}z`;
      for (let n = 0; n + 1 < edge.length; n += 2) shore += `M${edge[n]}L${edge[n + 1]}`;
    }
  }
  return { land, shore };
}

const DRAWINGS: Record<string, (p: Props) => ReactNode> = {
  circular: Circular, combination: Combination, speedometer: Speedometer, stacked: Stacked, curved: Curved, triangle: Triangle, cycle: Cycle, grouped: Grouped,
  donut: slices(0.6), bar: Bars, tornado: Tornado, pyramid: Pyramid, bubbles: Bubbles, timeline: Timeline, radial: Radial, line: lines("line"), histogram: Histogram,
  stepped: lines("stepped"), pie: slices(0), spline: lines("spline"), isoline: Isoline, area: Area, fraction: Fraction, figure: Figure, half: Half, columns: Columns,
};
