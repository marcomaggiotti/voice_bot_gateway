import { PointerEvent, RefObject, useLayoutEffect, useRef, useState } from "react";

export type LinePoint = { ts: number; value: number };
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

/** Round numbers from below the lowest value to above the highest. */
function ticksOf(lowest: number, highest: number, span: number): number[] {
  const spare = Math.max(0, span - (highest - lowest)) / 2;
  const [from, to] = [lowest - spare, highest + spare];
  const raw = (to - from) / 4, size = 10 ** Math.floor(Math.log10(raw));
  const step = size * [1, 2, 5, 10].find((m) => m * size >= raw)!;
  const first = Math.floor(from / step + 1e-9), last = Math.ceil(to / step - 1e-9);
  return Array.from({ length: last - first + 1 }, (_, i) => Number(((first + i) * step).toFixed(6)));
}

/** One line over time. Pointing at it (or the arrow keys) reads the exact values, and it breaks where
 * readings are missing. `span`: the axis covers at least this much, so that noise looks like noise. */
export default function LineChart({ points: pts, since, until, unit, digits, span, label }: {
  points: LinePoint[]; since: number; until: number; unit: string; digits: number; span: number; label: string;
}) {
  const [box, W] = useWidth();
  const [at, setAt] = useState<number | null>(null);
  const values = pts.map((p) => p.value);
  const ticks = ticksOf(Math.min(...values), Math.max(...values), span);
  const bottom = ticks[0], top = ticks[ticks.length - 1];
  const X = (ts: number) => M.left + ((ts - since) / Math.max(1, until - since)) * (W - M.left - M.right);
  const Y = (v: number) => H - M.bottom - ((v - bottom) / (top - bottom)) * (H - M.top - M.bottom);
  const text = (v: number) => `${v.toFixed(digits)} ${unit}`.replace("-", "−");
  const gap = 3 * Math.min(...pts.slice(1).map((p, i) => p.ts - pts[i].ts));
  const alone = (i: number) => (i === 0 || pts[i].ts - pts[i - 1].ts > gap) && (i === pts.length - 1 || pts[i + 1].ts - pts[i].ts > gap);
  const path = pts.map((p, i) => `${i && p.ts - pts[i - 1].ts <= gap ? "L" : "M"}${X(p.ts).toFixed(1)} ${Y(p.value).toFixed(1)}`).join("");
  const axis = until - since > 48 * 3600 ? day : clock;
  const p = at == null ? null : pts[Math.min(at, pts.length - 1)];

  function move(e: PointerEvent<SVGRectElement>) {
    const { left } = e.currentTarget.ownerSVGElement!.getBoundingClientRect();
    const ts = since + (e.clientX - left - M.left) / (W - M.left - M.right) * (until - since);
    let best = 0;
    pts.forEach((q, i) => { if (Math.abs(q.ts - ts) < Math.abs(pts[best].ts - ts)) best = i; });
    setAt(best);
  }
  const side = p && (X(p.ts) / W > 0.6 ? { right: `${(1 - X(p.ts) / W) * 100 + 1.5}%` } : { left: `${(X(p.ts) / W) * 100 + 1.5}%` });
  return (
    <div className="chart-wrap" ref={box}>
      <svg viewBox={`0 0 ${W} ${H}`} className="chart sized" role="img" aria-label={label}>
        {ticks.map((v) => (
          <g key={v}>
            <line x1={M.left} x2={W - M.right} y1={Y(v)} y2={Y(v)} className="grid" />
            <text x={M.left - 6} y={Y(v) + 4} textAnchor="end">{String(v).replace("-", "−")}</text>
          </g>
        ))}
        {[0, 1, 2, 3, 4].map((i) => {
          const ts = since + ((until - since) * i) / 4;
          return <text key={i} x={X(ts)} y={H - 8} textAnchor={i === 0 ? "start" : i === 4 ? "end" : "middle"}>{axis(ts)}</text>;
        })}
        <path d={path} fill="none" stroke="var(--series-1)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        {pts.map((q, i) => alone(i) && <circle key={q.ts} cx={X(q.ts)} cy={Y(q.value)} r={2} fill="var(--series-1)" />)}
        {p && (
          <g>
            <line x1={X(p.ts)} x2={X(p.ts)} y1={M.top} y2={H - M.bottom} className="hair" />
            <circle cx={X(p.ts)} cy={Y(p.value)} r={4} fill="var(--series-1)" className="ring" />
          </g>
        )}
        <rect x={M.left} y={0} width={W - M.left - M.right} height={H} fill="transparent" tabIndex={0} aria-label="Read the values with the arrow keys"
              onPointerMove={move} onPointerDown={move} onBlur={() => setAt(null)}
              onPointerLeave={(e) => e.pointerType !== "touch" && setAt(null)} // after a tap, the value stays
              onFocus={() => setAt((i) => i ?? pts.length - 1)}
              onKeyDown={(e) => {
                if (e.key === "ArrowLeft") setAt((i) => Math.max(0, (i ?? pts.length) - 1));
                if (e.key === "ArrowRight") setAt((i) => Math.min(pts.length - 1, (i ?? -1) + 1));
              }} />
      </svg>
      {p && <div className="chart-tip" style={side!} aria-live="polite"><strong>{text(p.value)}</strong><div className="muted">{stamp(p.ts)}</div></div>}
    </div>
  );
}
