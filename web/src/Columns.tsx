import { useState } from "react";

/** The size of the charts on the pages about a period, and the space around the plot. */
export const W = 760, H = 230, M = { left: 40, right: 62, top: 12, bottom: 28 };
export function tipSide(x: number) {
  return x / W > 0.6 ? { right: `${(1 - x / W) * 100 + 1.5}%` } : { left: `${(x / W) * 100 + 1.5}%` };
}

type Column = { id: number; name: string; axis: string; values: number[] };

/** Stacked columns from zero, with the exact numbers on pointing at one (or the arrow keys). */
export function Columns({ series, rows, label }: { series: readonly { name: string; color: string }[]; rows: Column[]; label: string }) {
  const [at, setAt] = useState<number | null>(null);
  const right = 8, base = H - M.bottom;
  const highest = Math.max(...rows.map((r) => r.values.reduce((a, b) => a + b, 0)), 1);
  const tick = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000].find((t) => highest / t <= 4) ?? Math.ceil(highest / 4);
  const top = Math.ceil(highest / tick) * tick;
  const slot = (W - M.left - right) / rows.length, bar = Math.min(24, slot - 2);
  const Y = (v: number) => base - (v / top) * (base - M.top);
  const every = Math.ceil(rows.length / 8);
  const r = at == null ? null : rows[Math.min(at, rows.length - 1)];
  const middle = (i: number) => M.left + slot * (i + 0.5);

  function pick(e: React.PointerEvent<SVGRectElement>) {
    const box = e.currentTarget.ownerSVGElement!.getBoundingClientRect();
    setAt(Math.min(rows.length - 1, Math.max(0, Math.floor((((e.clientX - box.left) / box.width) * W - M.left) / slot))));
  }
  return (
    <div className="chart-wrap">
      <svg viewBox={`0 0 ${W} ${H}`} className="chart columns" role="img" aria-label={label}>
        {Array.from({ length: Math.round(top / tick) + 1 }, (_, i) => i * tick).map((v) => (
          <g key={v}>
            <line x1={M.left} x2={W - right} y1={Y(v)} y2={Y(v)} className="grid" />
            <text x={M.left - 6} y={Y(v) + 4} textAnchor="end">{v}</text>
          </g>
        ))}
        {r && <rect x={middle(rows.indexOf(r)) - slot / 2} y={M.top} width={slot} height={base - M.top} className="band" />}
        {rows.map((row, i) => {
          let from = 0;
          const highestPart = row.values.reduce((last, v, k) => (v ? k : last), -1);
          return (
            <g key={row.id}>
              {row.values.map((v, k) => {
                if (!v) return null;
                const y = Y(from + v), bottom = Y(from) - (from ? 2 : 0); // a 2 px gap between the parts
                from += v;
                const x = middle(i) - bar / 2, h = Math.max(1, bottom - y), c = k === highestPart ? Math.min(4, bar / 2, h) : 0;
                return <path key={k} fill={series[k].color} d={`M${x} ${bottom}V${bottom - h + c}q0 ${-c} ${c} ${-c}h${bar - 2 * c}q${c} 0 ${c} ${c}V${bottom}z`} />;
              })}
              {i % every === 0 && <text x={middle(i)} y={H - 8} textAnchor="middle">{row.axis}</text>}
            </g>
          );
        })}
        <rect x={M.left} y={0} width={W - M.left - right} height={H} fill="transparent" tabIndex={0} aria-label="Read the values with the arrow keys"
              onPointerMove={pick} onPointerDown={pick} onPointerLeave={() => setAt(null)} onFocus={() => setAt(rows.length - 1)} onBlur={() => setAt(null)}
              onKeyDown={(e) => {
                if (e.key === "ArrowLeft") setAt((i) => Math.max(0, (i ?? rows.length) - 1));
                if (e.key === "ArrowRight") setAt((i) => Math.min(rows.length - 1, (i ?? -1) + 1));
              }} />
      </svg>
      {r && (
        <div className="chart-tip" style={tipSide(middle(rows.indexOf(r)))}>
          <div className="muted">{r.name}</div>
          {series.map((s, k) => (
            <div key={s.name} className="tip-row"><strong>{r.values[k]}</strong><span className="key" style={{ background: s.color }} /><span className="muted">{s.name}</span></div>
          ))}
        </div>
      )}
    </div>
  );
}
