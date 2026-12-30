// Steps that follow each other, drawn like the flows of Node-RED: nodes with what they are doing now below them,
// and wires between them. A wire that goes back runs below all rows.
import Icon from "./Icon";
import { Show, safe } from "./Part";
import type { Card } from "./types";

type FlowCard = Extract<Card, { kind: "flow" }>;
const NODE = { width: 152, height: 40 }, STEP = { x: 196, y: 122 }, EDGE = 16, TITLE = 26;

export default function Flow({ card: { nodes, wires, rows = [] } }: { card: FlowCard }) {
  const place = new Map(nodes.map((n) => [n.id, { x: EDGE + n.at[0] * STEP.x, y: TITLE + n.at[1] * STEP.y }]));
  const last = Math.max(0, ...nodes.map((n) => n.at[1]));
  const width = 2 * EDGE + Math.max(0, ...nodes.map((n) => n.at[0])) * STEP.x + NODE.width;
  const below = TITLE + last * STEP.y + NODE.height + 52, height = below + 14;

  const path = (from: string, to: string) => {
    const a = place.get(from), b = place.get(to);
    if (!a || !b) return null;
    const x1 = a.x + NODE.width, y1 = a.y + NODE.height / 2, x2 = b.x, y2 = b.y + NODE.height / 2;
    if (x2 > x1) {
      const bend = Math.max(18, (x2 - x1) / 2);
      return { d: `M${x1} ${y1}C${x1 + bend} ${y1} ${x2 - bend} ${y2} ${x2} ${y2}`, x: (x1 + x2) / 2, y: (y1 + y2) / 2 - 7 };
    }
    const right = x1 + 12, left = x2 - 10, r = 8;
    return {
      d: `M${x1} ${y1}H${right - r}Q${right} ${y1} ${right} ${y1 + r}V${below - r}Q${right} ${below} ${right - r} ${below}H${left + r}Q${left} ${below} ${left} ${below - r}V${y2 + r}Q${left} ${y2} ${left + r} ${y2}H${x2}`,
      x: (left + right) / 2, y: below - 6,
    };
  };

  return (
    <div className="k-flow" tabIndex={0} role="group" aria-label="Steps">
      <div style={{ width, height }}>
        <svg width={width} height={height} aria-hidden="true">
          {wires.map((w) => {
            const line = path(w.from, w.to);
            return line && (
              <g key={`${w.from} ${w.to}`} className={w.active ? "active" : undefined}>
                <path d={line.d} />
                {w.text && <text x={line.x} y={line.y} textAnchor="middle">{w.text}</text>}
              </g>
            );
          })}
        </svg>
        {rows.map((title, i) => <span className="k-flow-row" key={title} style={{ left: EDGE, top: i * STEP.y }}>{title}</span>)}
        <ol>
          {nodes.map((n) => {
            const at = place.get(n.id)!, href = safe(n.href);
            const inner = <>{n.icon && <span className={`k-flow-icon s${n.slot ?? 1}`}><Icon name={n.icon} /></span>}<strong>{n.title}</strong></>;
            return (
              <li key={n.id} style={{ left: at.x, top: at.y, width: NODE.width }}>
                {href ? <a className="k-flow-node" href={href}>{inner}</a> : <span className="k-flow-node">{inner}</span>}
                <span className="k-flow-status">{n.tone && <span className={`k-dot ${n.tone}`} />}<span><Show part={n.text ?? ""} /></span></span>
              </li>
            );
          })}
        </ol>
      </div>
    </div>
  );
}
