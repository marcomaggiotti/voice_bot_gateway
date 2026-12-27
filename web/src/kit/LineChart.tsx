import { PointerEvent, RefObject, useLayoutEffect, useRef, useState } from "react";
import { fixed } from "./format";
import type { Mark } from "./types";

/** `also`: said next to the value, such as the highest one that the point stands for. */
export type LinePoint = { ts: number; value: number; also?: string };
/** `short`: what stands at the end of the line when there are several. `slot`: which of the four colours
 * it has, so that it keeps it when another line is left out; otherwise by its place in the list. */
export type Line = { name: string; short?: string; slot?: number; points: LinePoint[] };
const colorOf = (l: Line, i: number) => `var(--k-s${(l.slot ?? i) + 1})`;
const H = 240, M = { left: 44, right: 12, top: 10, bottom: 26 };
const stamp = (ts: number) => new Date(ts * 1000).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const day = (ts: number) => new Date(ts * 1000).toLocaleDateString([], { day: "numeric", month: "short" });
const clock = (ts: number) => new Date(ts * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/** An element and its width in pixels: a chart drawn at its real size has readable text on a phone too. */
function useWidth(): [RefObject<HTMLDivElement | null>, number] {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(600);
  useLayoutEffect(() => {
    const measure = () => setWidth(Math.max(200, box.current?.clientWidth ?? 0));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box.current!);
    return () => observer.disconnect();
  }, []);
  return [box, width];
}

/** Round numbers from below the lowest value to above the highest. What cannot be negative starts at zero. */
function ticksOf(lowest: number, highest: number, span: number, zero?: boolean): number[] {
  const spare = Math.max(0, span - (highest - lowest));
  const grounded = zero && lowest === 0;
  const from = grounded ? 0 : lowest - spare / 2, to = highest + (grounded ? spare : spare / 2);
  const raw = (to - from) / 4, size = 10 ** Math.floor(Math.log10(raw));
  const step = size * [1, 2, 5, 10].find((m) => m * size >= raw)!;
  const first = Math.floor(from / step + 1e-9), last = Math.ceil(to / step - 1e-9);
  return Array.from({ length: last - first + 1 }, (_, i) => Number(((first + i) * step).toFixed(6)));
}

const STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 180, 240, 360, 720, 1440, 2880, 4320, 10080]; // minutes
/** Round times for the axis: about ten at most, and at least 60 pixels apart. */
function timesOf(since: number, until: number, width: number): number[] {
  const least = (until - since) / 60 / Math.min(10, width / 60);
  const step = STEPS.find((m) => m >= least) ?? STEPS[STEPS.length - 1];
  const found: number[] = [];
  const at = new Date(since * 1000);
  at.setHours(0, 0, 0, 0);
  // By the clock on the wall, so that a day starts at midnight also after the clocks change.
  for (; at.getTime() / 1000 <= until; at.setMinutes(at.getMinutes() + step)) if (at.getTime() / 1000 >= since) found.push(at.getTime() / 1000);
  return found;
}
/** The time of day; where a day starts, its date. */
const timeText = (ts: number) => (new Date(ts * 1000).getHours() || new Date(ts * 1000).getMinutes() ? clock(ts) : day(ts));

/** Lines over time, up to four, with at least two moments. Pointing at them (or the arrow keys) reads the
 * exact values, and they break where readings are missing. `span`: the axis covers at least this much, so
 * that noise looks like noise. `zero`: it also shows zero. `marks`: values to compare with, dashed; one that
 * is above everything shown is left out. */
export default function LineChart({ lines, since, until, unit, digits, span, zero, marks = [], label }: {
  lines: Line[]; since: number; until: number; unit: string; digits: number; span: number; zero?: boolean; marks?: Mark[]; label: string;
}) {
  const [box, W] = useWidth();
  const [at, setAt] = useState<number | null>(null);
  const several = lines.length > 1;
  const right = several ? M.right + 7 * Math.max(...lines.map((l) => l.short?.length ?? 0)) : M.right; // room for the names at the ends
  const times = [...new Set(lines.flatMap((l) => l.points.map((p) => p.ts)))].sort((a, b) => a - b);
  const values = [...lines.flatMap((l) => l.points.map((p) => p.value)), ...(zero ? [0] : [])];
  const ticks = ticksOf(Math.min(...values), Math.max(...values), span, zero);
  const bottom = ticks[0], top = ticks[ticks.length - 1];
  const X = (ts: number) => M.left + ((ts - since) / Math.max(1, until - since)) * (W - M.left - right);
  const Y = (v: number) => H - M.bottom - ((v - bottom) / (top - bottom)) * (H - M.top - M.bottom);
  const text = (v: number) => `${fixed(v, digits)} ${unit}`.trim();
  const gap = 3 * Math.min(...times.slice(1).map((ts, i) => ts - times[i]));
  const guides = markLines(marks, bottom, top, Y), way = guides.length ? wayOf(lines, gap, X, Y) : [];
  const time = at == null ? null : times[Math.min(at, times.length - 1)];
  const read = time == null ? [] : lines.flatMap((l, i) => l.points.filter((p) => p.ts === time).map((p) => ({ name: l.name, value: p.value, also: p.also, color: colorOf(l, i) })));

  function move(e: PointerEvent<SVGRectElement>) {
    const { left } = e.currentTarget.ownerSVGElement!.getBoundingClientRect();
    const ts = since + (e.clientX - left - M.left) / (W - M.left - right) * (until - since);
    let best = 0;
    times.forEach((t, i) => { if (Math.abs(t - ts) < Math.abs(times[best] - ts)) best = i; });
    setAt(best);
  }
  const side = time != null && (X(time) / W > 0.6 ? { right: `${(1 - X(time) / W) * 100 + 1.5}%` } : { left: `${(X(time) / W) * 100 + 1.5}%` });
  return (
    <div className="k-plot" ref={box}>
      {several && <div className="k-legend">{lines.map((l, i) => <span key={l.name}><span className="k-key" style={{ background: colorOf(l, i) }} />{l.name}</span>)}</div>}
      <svg viewBox={`0 0 ${W} ${H}`} className="k-chart" role="img" aria-label={label}>
        {ticks.map((v) => (
          <g key={v}>
            <line x1={M.left} x2={W - right} y1={Y(v)} y2={Y(v)} className="k-gridline" />
            <text x={M.left - 6} y={Y(v) + 4} textAnchor="end">{String(v).replace("-", "−")}</text>
          </g>
        ))}
        {timesOf(since, until, W - M.left - right).map((ts) => (
          <text key={ts} x={X(ts)} y={H - 8} textAnchor={X(ts) > W - 24 ? "end" : "middle"}>{timeText(ts)}</text>
        ))}
        {guides.map((m) => <line key={m.label} x1={M.left} x2={W - right} y1={m.y} y2={m.y} className="k-guide" />)}
        {lines.map((l, i) => <Drawn key={l.name} points={l.points} color={colorOf(l, i)} gap={gap} X={X} Y={Y} />)}
        {guides.map((m) => m.named && <text key={m.label} x={roomiest(m.label, m.y, way, W - right)} y={m.y - 5} className="k-ref">{m.label}</text>)}
        {several && endLabels(lines, Y).map((l) => <text key={l.text} x={W - right + 6} y={l.y + 4} className="k-end">{l.text}</text>)}
        {time != null && (
          <g>
            <line x1={X(time)} x2={X(time)} y1={M.top} y2={H - M.bottom} className="k-hair" />
            {read.map((l) => <circle key={l.name} cx={X(time)} cy={Y(l.value)} r={4} fill={l.color} className="k-ring" />)}
          </g>
        )}
        <rect x={M.left} y={0} width={W - M.left - right} height={H} fill="transparent" tabIndex={0} aria-label="Read the values with the arrow keys"
              onPointerMove={move} onPointerDown={move} onBlur={() => setAt(null)}
              onPointerLeave={(e) => e.pointerType !== "touch" && setAt(null)} // after a tap, the value stays
              onFocus={() => setAt((i) => i ?? times.length - 1)}
              onKeyDown={(e) => {
                if (e.key === "ArrowLeft") setAt((i) => Math.max(0, (i ?? times.length) - 1));
                if (e.key === "ArrowRight") setAt((i) => Math.min(times.length - 1, (i ?? -1) + 1));
              }} />
      </svg>
      {time != null && (
        <div className="k-tip" style={side || undefined} aria-live="polite">
          {read.map((l) => (several
            ? <div key={l.name} className="k-tip-row"><span className="k-key" style={{ background: l.color }} /><strong>{text(l.value)}</strong><span>{l.name}{l.also && `, ${l.also}`}</span></div>
            : <div key={l.name}><strong>{text(l.value)}</strong>{l.also && <span>, {l.also}</span>}</div>))}
          <div>{stamp(time)}</div>
        </div>
      )}
    </div>
  );
}

/** One line, broken where readings are missing; a reading between two breaks is a dot. */
function Drawn({ points: pts, color, gap, X, Y }: {
  points: LinePoint[]; color: string; gap: number; X: (ts: number) => number; Y: (v: number) => number;
}) {
  const breaks = (i: number) => i === 0 || i === pts.length || pts[i].ts - pts[i - 1].ts > gap;
  return (
    <>
      <path d={pts.map((p, i) => `${breaks(i) ? "M" : "L"}${X(p.ts).toFixed(1)} ${Y(p.value).toFixed(1)}`).join("")}
            fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
      {pts.map((p, i) => breaks(i) && breaks(i + 1) && <circle key={p.ts} cx={X(p.ts)} cy={Y(p.value)} r={2} fill={color} />)}
    </>
  );
}

/** The short names at the ends of the lines. Where two would overlap, the legend has to do. */
function endLabels(lines: Line[], Y: (v: number) => number): { text: string; y: number }[] {
  const ends = lines.flatMap((l) => (l.short && l.points.length ? [{ text: l.short, y: Y(l.points[l.points.length - 1].value) }] : []));
  return ends.filter((a) => ends.every((b) => a === b || Math.abs(a.y - b.y) >= 14));
}

/** The reference lines that are in sight; where two names would overlap, only the first one is written. */
function markLines(marks: Mark[], bottom: number, top: number, Y: (v: number) => number) {
  const seen = marks.filter((m) => m.value > bottom && m.value <= top).map((m) => ({ ...m, y: Y(m.value) }));
  return seen.map((m, i) => ({ ...m, named: m.y > M.top + 12 && seen.slice(0, i).every((b) => Math.abs(b.y - m.y) >= 14) }));
}

/** Where the lines run: a spot at least every 6 pixels. */
function wayOf(lines: Line[], gap: number, X: (ts: number) => number, Y: (v: number) => number): [number, number][] {
  return lines.flatMap(({ points }) => points.flatMap((p, i) => {
    const from = i && p.ts - points[i - 1].ts <= gap ? points[i - 1] : p;
    const steps = Math.max(1, Math.ceil((X(p.ts) - X(from.ts)) / 6));
    return Array.from({ length: steps }, (_, k): [number, number] => {
      const share = (k + 1) / steps;
      return [X(from.ts + share * (p.ts - from.ts)), Y(from.value + share * (p.value - from.value))];
    });
  }));
}

/** Of five places along a reference line at `y`, the first one where its name covers the least of the lines. */
function roomiest(name: string, y: number, way: [number, number][], end: number): number {
  const width = 6.2 * name.length, first = M.left + 6, room = Math.max(0, end - 6 - width - first);
  const covered = (x: number) => way.filter(([px, py]) => px > x - 4 && px < x + width + 4 && py > y - 19 && py < y - 1).length;
  return [0, .25, .5, .75, 1].map((share) => first + share * room).reduce((best, x) => (covered(x) < covered(best) ? x : best));
}
