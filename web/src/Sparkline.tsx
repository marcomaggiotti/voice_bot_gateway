import { useRef, useState } from "react";

export type SparkPoint = { ts: number; value: number };
const W = 300, H = 56, PAD = 5;

/** One small line without axes. Pointing at it (or the arrow keys) reads the exact values; the line
 * breaks where readings are missing. It starts at zero, or with `span` it shows at least that much
 * around the values. */
export default function Sparkline({ points, since, until, unit, label, span, digits = 1 }: {
  points: SparkPoint[]; since: number; until: number; unit: string; label: string; span?: number; digits?: number;
}) {
  const [at, setAt] = useState<number | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  if (points.length < 2) return null;

  const highest = Math.max(...points.map((p) => p.value)), lowest = Math.min(...points.map((p) => p.value));
  const spare = span ? Math.max(0, span - (highest - lowest)) / 2 : 0;
  const max = span ? highest + spare : Math.max(highest, 1), min = span ? lowest - spare : 0;
  const x = (ts: number) => ((ts - since) / Math.max(1, until - since)) * W;
  const y = (v: number) => H - PAD - ((v - min) / (max - min)) * (H - 2 * PAD);
  const steps = points.slice(1).map((p, i) => p.ts - points[i].ts).sort((a, b) => a - b);
  const gap = Math.max(900, steps[Math.floor(steps.length / 2)] * 3);
  const path = points.map((p, i) => `${i === 0 || p.ts - points[i - 1].ts > gap ? "M" : "L"}${x(p.ts).toFixed(1)} ${y(p.value).toFixed(1)}`).join("");

  function pick(clientX: number) {
    const box = ref.current!.getBoundingClientRect();
    const ts = since + ((clientX - box.left) / box.width) * (until - since);
    let best = 0;
    points.forEach((p, i) => { if (Math.abs(p.ts - ts) < Math.abs(points[best].ts - ts)) best = i; });
    setAt(best);
  }
  const move = (by: number) => setAt((i) => Math.min(points.length - 1, Math.max(0, (i ?? points.length - 1) + by)));
  const shown = at != null ? points[Math.min(at, points.length - 1)] : null;
  const left = shown ? (x(shown.ts) / W) * 100 : 0;
  const time = (ts: number) => new Date(ts * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

  return (
    <div className="spark" ref={ref} tabIndex={0} role="img"
         aria-label={`${label}: highest ${highest.toFixed(digits)}, latest ${points[points.length - 1].value.toFixed(digits)} ${unit}`}
         onPointerMove={(e) => pick(e.clientX)} onPointerDown={(e) => pick(e.clientX)} onPointerLeave={() => setAt(null)}
         onBlur={() => setAt(null)}
         onKeyDown={(e) => { if (e.key === "ArrowLeft") move(-1); else if (e.key === "ArrowRight") move(1); }}>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
        <line className="base" x1="0" x2={W} y1={H - PAD} y2={H - PAD} />
        <path d={path} />
      </svg>
      {shown && (
        <>
          <span className="spark-dot" style={{ left: `${left}%`, top: `${(y(shown.value) / H) * 100}%` }} />
          <span className="spark-tip" style={left > 50 ? { right: `${100 - left}%` } : { left: `${left}%` }} aria-live="polite">
            <strong>{shown.value.toFixed(digits)}</strong> {unit} · {time(shown.ts)}
          </span>
        </>
      )}
    </div>
  );
}
